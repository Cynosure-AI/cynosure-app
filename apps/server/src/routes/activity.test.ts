import Fastify from 'fastify'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb, getDb } from '../db/database.js'
import { registerActivityRoutes } from './activity.js'
import { registerActiveExecution, unregisterActiveExecution } from '../core/chat/active-executions.js'
import { messageContentJson, toolContentPreview } from '../core/chat/transcript.js'
import type Database from 'better-sqlite3'

function insertMediaMessage(db: Database.Database, id: string, conversationId: string, role: string,
    content: string, createdAt: number, images: string[] = [], audio: string[] = [], generatedMedia = 0): void {
    db.prepare(`INSERT INTO messages (id, conversation_id, role, content, content_blocks_json, generated_media, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, conversationId, role, content,
        messageContentJson({ id, content, imageDataUrls: images, audioDataUrls: audio }), generatedMedia, createdAt)
}

describe('activity media discovery', () => {
    let directory = ''

    beforeEach(async () => {
        directory = await mkdtemp(join(tmpdir(), 'cynosure-activity-'))
        process.env.CYNOSURE_DATA_DIR = directory
    })

    afterEach(async () => {
        closeDb()
        delete process.env.CYNOSURE_DATA_DIR
        await rm(directory, { recursive: true, force: true })
    })

    /** A real file: the Library leaves out local files that no longer exist. */
    async function makeFile(name: string): Promise<{ path: string; href: string }> {
        const path = join(directory, name)
        await writeFile(path, 'x')
        return { path, href: `/api/files?path=${encodeURIComponent(path)}` }
    }

    test('includes completed tool embedding jobs in activity history', async () => {
        const now = Date.now()
        getDb().prepare(`INSERT INTO memory_index_jobs (id, kind, category_id, file_name, status, progress_current, progress_total, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run('warmup', 'tool-embeddings', 'tool-registry', 'Tool capabilities', 'completed', 12, 12, now, now)
        const app = Fastify()
        await app.register(registerActivityRoutes, { prefix: '/api/activity' })
        try {
            const response = await app.inject({ method: 'GET', url: '/api/activity' })
            expect(response.statusCode).toBe(200)
            expect(response.json().items).toEqual(expect.arrayContaining([
                expect.objectContaining({ title: 'Indexed tool capabilities', description: '12/12 embeddings', status: 'completed', sourceLabel: 'Tool indexing' }),
            ]))
        } finally {
            await app.close()
        }
    })

    test('only includes generated assistant media, not uploads or tool-viewed media', async () => {
        const now = Date.now()
        const db = getDb()
        db.prepare(
            `INSERT INTO conversations (id, title, origin, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
        ).run('conversation-1', 'Organize disk files', 'chat', now, now)
        insertMediaMessage(db, 'message-1', 'conversation-1', 'assistant', 'Generated an image.', now + 1,
            ['https://example.com/generated.png'])
        insertMediaMessage(db, 'tool-message-1', 'conversation-1', 'tool', 'Viewed existing audio.', now + 2,
            [], ['/api/files?path=%2Ftmp%2Fexisting.mp3'])
        db.prepare(
            `INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES (?, ?, ?, ?, ?)`,
        ).run(
            'assistant-view-intent',
            'conversation-1',
            'assistant',
            'I will inspect /tmp/existing-image.jpg now.',
            now + 2,
        )
        insertMediaMessage(db, 'user-message-1', 'conversation-1', 'user', 'Use this upload.', now + 3,
            ['/api/files?path=%2Ftmp%2Fuploaded.png'])
        insertMediaMessage(db, 'assistant-message-2', 'conversation-1', 'assistant', 'I inspected the supplied media.', now + 4,
            ['/api/files?path=%2Ftmp%2Fuploaded.png'], ['/api/files?path=%2Ftmp%2Fexisting.mp3'])
        insertMediaMessage(db, 'generated-tool-message', 'conversation-1', 'tool', 'Synthesized speech.', now + 5,
            [], [(await makeFile('speech.wav')).href], 1)
        db.prepare(
            `INSERT INTO messages (id, conversation_id, role, content, tool_call_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
            'created-document-tool-message',
            'conversation-1',
            'tool',
            `Created DOCX document: ${(await makeFile('project-estimate.docx')).path}`,
            'create-docx-call',
            now + 6,
        )
        db.prepare(
            `INSERT INTO messages (id, conversation_id, role, content, tool_call_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
            'parsed-document-tool-message',
            'conversation-1',
            'tool',
            `Parsed DOCX document: ${(await makeFile('source-material.docx')).path}`,
            'parse-docx-call',
            now + 7,
        )

        const app = Fastify()
        await app.register(registerActivityRoutes, { prefix: '/api/activity' })
        const response = await app.inject({
            method: 'GET',
            url: '/api/activity?types=artifact',
        })
        await app.close()

        expect(response.statusCode).toBe(200)
        const body = response.json() as { items: { sourceId?: string; mediaItems?: { label: string }[] }[] }
        expect(body.items).toHaveLength(3)
        expect(body.items[0].sourceId).toBe('created-document-tool-message')
        expect(body.items[0].mediaItems).toEqual([
            expect.objectContaining({ label: 'project-estimate.docx' }),
        ])
        expect(body.items[1].sourceId).toBe('generated-tool-message')
        expect(body.items[1].mediaItems).toEqual([
            expect.objectContaining({ label: 'speech.wav' }),
        ])
        expect(body.items[2].sourceId).toBe('message-1')
        expect(body.items[2].mediaItems).toEqual([
            expect.objectContaining({ label: 'generated.png' }),
        ])
    })

    test('finds documents named past the stored preview of a long tool output', async () => {
        const now = Date.now()
        const db = getDb()
        db.prepare("INSERT INTO conversations (id, title, origin, created_at, updated_at) VALUES ('conversation-1', 'Report', 'chat', ?, ?)").run(now, now)
        const output = `${'Collected sources. '.repeat(60)}\nCreated DOCX document: ${(await makeFile('late-report.docx')).path}`
        db.prepare(`INSERT INTO messages (id, conversation_id, role, content, content_blocks_json, tool_call_id, created_at)
            VALUES ('tool-message', 'conversation-1', 'tool', ?, ?, 'create-docx-call', ?)`)
            .run(toolContentPreview(output), messageContentJson({ id: 'tool-message', content: output }), now)

        const app = Fastify()
        await app.register(registerActivityRoutes, { prefix: '/api/activity' })
        const response = await app.inject({ method: 'GET', url: '/api/activity?types=media' })
        await app.close()

        const body = response.json() as { items: { sourceId?: string; mediaItems?: { label: string }[] }[] }
        expect(body.items.map((item) => item.sourceId)).toEqual(['tool-message'])
        expect(body.items[0].mediaItems).toEqual([expect.objectContaining({ label: 'late-report.docx' })])
    })

    test('leaves out fetched, viewed and merely mentioned files, whatever words surround them', async () => {
        const now = Date.now()
        const db = getDb()
        db.prepare("INSERT INTO conversations (id, title, origin, created_at, updated_at) VALUES ('c', 'Trip', 'chat', ?, ?)").run(now, now)
        let clock = now
        const toolResult = (name: string, text: string, images: string[] = []) => {
            const callId = `call-${++clock}`
            db.prepare(`INSERT INTO messages (id, conversation_id, role, content, tool_calls_json, created_at) VALUES (?, 'c', 'assistant', '', ?, ?)`)
                .run(`ask-${callId}`, JSON.stringify([{ id: callId, type: 'function', function: { name, arguments: '{}' } }]), clock)
            insertMediaMessage(db, name, 'c', 'tool', text, ++clock, images)
            db.prepare('UPDATE messages SET tool_call_id = ? WHERE id = ?').run(callId, name)
        }
        const timetable = await makeFile('timetable.pdf')
        const screenshot = await makeFile('screenshot.png')
        const agents = await makeFile('AGENTS.md')
        const made = await makeFile('made.png')
        const report = await makeFile('report.pdf')

        toolResult('web_fetch', `Downloaded it.\nSaved at: ${timetable.path}\nLink: ${timetable.href}`)
        toolResult('browser_take_screenshot', "Saved with page.screenshot({ type: 'png' })", [screenshot.href])
        toolResult('codex_start', `Saved the plan. The command was: cat ${agents.path}`)
        toolResult('memory_search', `The full output is saved read-only at ${agents.path}`)
        toolResult('build_report', `Saved to: ${join(directory, 'deleted.pdf')}`)
        insertMediaMessage(db, 'reply', 'c', 'assistant', `I will write ${agents.path} next. Here is the [timetable](${timetable.href}).`, ++clock)
        // Made by tools, even where the stored mark or a read-only hint says otherwise.
        toolResult('generate_image', 'Image generated and saved.', [made.href])
        toolResult('shell_execute', `Saved to ${report.path}`)

        const app = Fastify()
        await app.register(registerActivityRoutes, { prefix: '/api/activity' })
        const body = (await app.inject({ method: 'GET', url: '/api/activity?types=media' })).json() as { items: { sourceId: string; mediaItems: { label: string }[] }[] }
        await app.close()

        expect(body.items.map((item) => [item.sourceId, item.mediaItems.map((media) => media.label)])).toEqual([
            ['shell_execute', ['report.pdf']],
            ['generate_image', ['made.png']],
        ])
    })

    test('reuses the media scan until messages change, and builds only listed kinds without totals', async () => {
        const now = Date.now()
        const db = getDb()
        db.prepare("INSERT INTO conversations (id, title, origin, created_at, updated_at) VALUES ('conversation-1', 'Images', 'chat', ?, ?)").run(now, now)
        insertMediaMessage(db, 'first', 'conversation-1', 'assistant', 'One.', now + 1, ['https://example.com/one.png'])
        const app = Fastify()
        await app.register(registerActivityRoutes, { prefix: '/api/activity' })
        const mediaIds = async () => ((await app.inject({ method: 'GET', url: '/api/activity?types=media' })).json() as { items: { sourceId: string }[] })
            .items.map((item) => item.sourceId)

        expect(await mediaIds()).toEqual(['first'])
        insertMediaMessage(db, 'second', 'conversation-1', 'assistant', 'Two.', now + 2, ['https://example.com/two.png'])
        expect(await mediaIds()).toEqual(['second', 'first'])
        // A retry truncates and rewrites the newest messages; the cached scan must follow.
        db.prepare("DELETE FROM messages WHERE id = 'second'").run()
        expect(await mediaIds()).toEqual(['first'])
        insertMediaMessage(db, 'second', 'conversation-1', 'assistant', 'Two again.', now + 2, ['https://example.com/two.png'])
        expect(await mediaIds()).toEqual(['second', 'first'])
        db.prepare("UPDATE conversations SET title = 'Renamed' WHERE id = 'conversation-1'").run()
        const renamed = (await app.inject({ method: 'GET', url: '/api/activity?types=media' })).json() as { items: { description: string }[] }
        expect(renamed.items[0].description).toBe('Renamed')

        const withoutTotals = (await app.inject({ method: 'GET', url: '/api/activity?types=chat&totals=0' })).json() as { items: { kind: string }[]; totalsByKind?: unknown }
        expect(withoutTotals.items.map((item) => item.kind)).toEqual(['chat'])
        expect(withoutTotals.totalsByKind).toBeUndefined()
        const withTotals = (await app.inject({ method: 'GET', url: '/api/activity?types=chat' })).json() as { totalsByKind: Record<string, number> }
        expect(withTotals.totalsByKind).toMatchObject({ chat: 1, media: 2 })
        await app.close()
    })

    test('keeps older media discoverable and paginated as ordinary messages accumulate', async () => {
        const db = getDb()
        const now = Date.now()
        db.prepare(`INSERT INTO conversations (id, title, origin, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?)`).run('history', 'Media history', 'chat', now, now)
        const insert = db.prepare(`INSERT INTO messages
            (id, conversation_id, role, content, content_blocks_json, created_at)
            VALUES (?, 'history', 'assistant', ?, ?, ?)`)
        db.transaction(() => {
            for (let index = 0; index < 65; index++) {
                insert.run(`artifact-${index}`, 'Generated an image.',
                    messageContentJson({ id: `artifact-${index}`, content: 'Generated an image.',
                        imageDataUrls: [`https://example.com/generated-${index}.png`] }), now + index)
            }
        })()
        const app = Fastify()
        await app.register(registerActivityRoutes, { prefix: '/api/activity' })
        try {
            const url = '/api/activity?types=media&limit=60'
            const before = (await app.inject({ method: 'GET', url })).json()
            expect(before.items).toHaveLength(60)
            expect(before.hasMore).toBe(true)

            db.transaction(() => {
                for (let index = 0; index < 250; index++) {
                    insert.run(`reply-${index}`, 'An ordinary reply without media.', null, now + 100 + index)
                }
            })()
            const after = (await app.inject({ method: 'GET', url })).json()
            expect(after).toEqual(before)
            expect(after.total).toBe(65)
            const lastPage = (await app.inject({ method: 'GET', url: `${url}&offset=60` })).json()
            expect(lastPage.items).toHaveLength(5)
            expect(lastPage.hasMore).toBe(false)
            expect(lastPage.items.map((item: { sourceId: string }) => item.sourceId))
                .toEqual(['artifact-4', 'artifact-3', 'artifact-2', 'artifact-1', 'artifact-0'])

            const search = (await app.inject({ method: 'GET', url: `${url}&search=generated-0.png` })).json()
            expect(search.items).toHaveLength(1)
            expect(search.items[0].sourceId).toBe('artifact-0')
        } finally {
            await app.close()
        }
    })

    test('pages through a single kind and counts everything, not just the rows read so far', async () => {
        const db = getDb()
        const now = Date.now()
        const insert = db.prepare(`INSERT INTO conversations (id, title, origin, created_at, updated_at) VALUES (?, ?, 'chat', ?, ?)`)
        // All from the same moment: only the id can keep the pages from overlapping.
        db.transaction(() => {
            for (let index = 0; index < 75; index++) insert.run(`chat-${index}`, `Chat ${index}`, now, now)
        })()
        const controller = new AbortController()
        registerActiveExecution({
            origin: 'chat', id: 'running-chat', conversationId: 'chat-0', agentId: null, model: null, startedAt: now,
        }, controller)
        const app = Fastify()
        await app.register(registerActivityRoutes, { prefix: '/api/activity' })
        try {
            const page = async (offset: number) => (await app.inject({ method: 'GET', url: `/api/activity?types=chat&limit=30&offset=${offset}` })).json() as
                { items: { id: string }[]; hasMore: boolean; total: number; totalsByKind: Record<string, number> }
            const pages = [await page(0), await page(30), await page(60)]
            expect(pages.map((entry) => [entry.items.length, entry.hasMore])).toEqual([[30, true], [30, true], [14, false]])
            expect(pages.map((entry) => [entry.total, entry.totalsByKind.chat])).toEqual([[74, 74], [74, 74], [74, 74]])
            expect(new Set(pages.flatMap((entry) => entry.items.map((item) => item.id))).size).toBe(74)

            const whole = (await app.inject({ method: 'GET', url: '/api/activity?types=chat&limit=200' })).json() as { items: unknown[] }
            expect(whole.items).toHaveLength(74)
        } finally {
            unregisterActiveExecution('running-chat')
            await app.close()
        }
    })

    test('stops active server work through one endpoint', async () => {
        const controller = new AbortController()
        registerActiveExecution({
            origin: 'chat', id: 'stop-all-chat',
            conversationId: 'stop-all-conversation',
            agentId: null,
            model: null,
            startedAt: Date.now(),
        }, controller)

        const app = Fastify()
        await app.register(registerActivityRoutes, { prefix: '/api/activity' })
        const response = await app.inject({ method: 'POST', url: '/api/activity/stop-all' })
        await app.close()
        unregisterActiveExecution('stop-all-chat')

        expect(response.statusCode).toBe(200)
        expect(response.json()).toMatchObject({
            success: true,
            total: 1,
            counts: { chats: 1 },
        })
        expect(controller.signal.aborted).toBe(true)
    })
})
