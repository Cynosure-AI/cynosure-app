import Fastify from 'fastify'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb, getDb } from '../db/database.js'
import { materializeAudioFiles, materializeImageFiles } from '../core/media/media-files.js'
import { materializeFileAttachments } from '../core/media/file-attachments.js'
import { persistMessageFileAttachments, reuseConversationAttachment } from '../core/media/attachment-store.js'
import { registerConversationRoutes } from './conversations.js'
import { compactConversationNow } from '../core/agent/context-compactor.js'
import type { LLMGateway } from '../core/gateway/gateway.js'
import { shouldGenerateConversationTitle } from '../core/chat/conversation-title.js'

describe('conversation message attachment resolution', () => {
    let directory = ''

    beforeEach(async () => {
        directory = await mkdtemp(join(tmpdir(), 'cynosure-message-attachments-'))
        process.env.CYNOSURE_DATA_DIR = directory
    })

    afterEach(async () => {
        closeDb()
        delete process.env.CYNOSURE_DATA_DIR
        await rm(directory, { recursive: true, force: true })
    })

    test('returns saved tool-call metadata and result linkage without execution events', async () => {
        const db = getDb()
        db.prepare('INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
            .run('c1', 'Chat', 1, 1)
        db.prepare('INSERT INTO messages (id, conversation_id, role, content, tool_calls_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run('m1', 'c1', 'assistant', 'I will write it now', JSON.stringify([
                { id: 'write-1', type: 'function', function: { name: 'memory_patch', arguments: '{}' } },
            ]), 2)
        db.prepare('INSERT INTO messages (id, conversation_id, role, content, tool_call_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run('result', 'c1', 'tool', 'Saved output', 'write-1', 3)
        const app = Fastify()
        await app.register(registerConversationRoutes, { prefix: '/api/chat' })
        try {
            const response = await app.inject({ method: 'GET', url: '/api/chat/conversations/c1/messages' })
            expect(response.statusCode, response.body).toBe(200)
            expect(response.json().messages[0].toolCallIds).toEqual(['write-1'])
            expect(response.json().messages[0].toolCalls).toEqual([{ id: 'write-1', name: 'memory_patch', arguments: '{}' }])
            expect(response.json().messages[1]).toMatchObject({ toolCallId: 'write-1', content: [{ type: 'text', text: 'Saved output' }] })
            expect(response.json().messages[1].toolSuccess).toBeUndefined()
        } finally {
            await app.close()
        }
    })

    test('includes known tool outcomes in the message response for legacy result events', async () => {
        const db = getDb()
        db.prepare('INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run('c1', 'Chat', 1, 1)
        db.prepare('INSERT INTO messages (id, conversation_id, role, content, tool_call_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run('result', 'c1', 'tool', 'Failed', 'call-1', 2)
        db.prepare('INSERT INTO chat_events (conversation_id, execution_id, event_json, created_at) VALUES (?, ?, ?, ?)')
            .run('c1', 'run', JSON.stringify({ type: 'tool-results', items: [{ callId: 'call-1', success: false }] }), 2)
        const app = Fastify()
        await app.register(registerConversationRoutes, { prefix: '/api/chat' })
        try {
            const response = await app.inject({ method: 'GET', url: '/api/chat/conversations/c1/messages' })
            expect(response.statusCode, response.body).toBe(200)
            expect(response.json().messages[0].toolSuccess).toBe(false)
        } finally {
            await app.close()
        }
    })

    test('forks persisted history and configuration through the selected message', async () => {
        const db = getDb()
        db.prepare(`INSERT INTO conversations (id, title, execution_config_json, metadata_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
            .run('source', 'Original', '{"model":"selected-model"}', '{"custom":"preserved"}', 1, 4)
        const insert = db.prepare('INSERT INTO messages (id, conversation_id, role, content, context_tokens, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        insert.run('user', 'source', 'user', 'Question', null, 1)
        insert.run('answer', 'source', 'assistant', 'Answer', 42, 2)
        insert.run('later', 'source', 'user', 'Later', 99, 2)
        db.prepare('INSERT INTO chat_events (conversation_id, execution_id, event_json, created_at) VALUES (?, ?, ?, ?)')
            .run('source', 'run-1', JSON.stringify({ type: 'transcript-item', item: {
                type: 'message', id: 'answer', role: 'assistant', content: [{ type: 'text', text: 'Answer' }], createdAt: 2,
            } }), 2)
        const app = Fastify()
        await app.register(registerConversationRoutes, { prefix: '/api/chat' })
        try {
            const response = await app.inject({ method: 'POST', url: '/api/chat/conversations/source/fork', payload: { messageId: 'answer' } })
            expect(response.statusCode, response.body).toBe(200)
            const { id } = response.json()
            expect(db.prepare('SELECT content FROM messages WHERE conversation_id = ? ORDER BY created_at').all(id)).toEqual([{ content: 'Question' }, { content: 'Answer' }])
            expect(db.prepare('SELECT title, last_context_tokens, execution_config_json FROM conversations WHERE id = ?').get(id)).toEqual({ title: 'Original (fork)', last_context_tokens: 42, execution_config_json: '{"model":"selected-model"}' })
            expect(db.prepare('SELECT count(*) AS count FROM messages WHERE conversation_id = ?').get('source')).toEqual({ count: 3 })
            const clonedEvent = db.prepare('SELECT event_json FROM chat_events WHERE conversation_id = ?').get(id) as { event_json: string }
            const forkedAnswer = db.prepare("SELECT id FROM messages WHERE conversation_id = ? AND role = 'assistant'").get(id) as { id: string }
            expect(JSON.parse(clonedEvent.event_json).item.id).toBe(forkedAnswer.id)
            expect(db.prepare('SELECT metadata_json FROM conversations WHERE id = ?').get(id)).toEqual({
                metadata_json: '{"custom":"preserved","titleGenerationPending":1}',
            })
            // Copied messages do not prevent naming from the first new message.
            expect(shouldGenerateConversationTitle(db, id)).toBe(true)
            db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run('New Branch Topic', id)
            expect(shouldGenerateConversationTitle(db, id)).toBe(false)
            expect(db.prepare('SELECT metadata_json FROM conversations WHERE id = ?').get(id)).toEqual({ metadata_json: '{"custom":"preserved"}' })
            expect(shouldGenerateConversationTitle(db, 'source')).toBe(false)

            const secondFork = await app.inject({ method: 'POST', url: '/api/chat/conversations/source/fork', payload: { messageId: 'answer' } })
            const manualId = secondFork.json().id
            const rename = await app.inject({ method: 'PATCH', url: `/api/chat/conversations/${manualId}/title`, payload: { title: 'My Branch' } })
            expect(rename.statusCode).toBe(200)
            expect(shouldGenerateConversationTitle(db, manualId)).toBe(false)
            expect(db.prepare('SELECT title, metadata_json FROM conversations WHERE id = ?').get(manualId)).toEqual({ title: 'My Branch', metadata_json: '{"custom":"preserved"}' })
        } finally {
            await app.close()
        }
    })

    test('continues naming new chats while preserving existing titles', () => {
        const db = getDb()
        db.prepare('INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run('new', 'New Chat', 1, 1)
        expect(shouldGenerateConversationTitle(db, 'new')).toBe(true)
        db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run('Existing Title', 'new')
        expect(shouldGenerateConversationTitle(db, 'new')).toBe(false)
        expect(shouldGenerateConversationTitle(db, 'missing')).toBe(false)
    })

    test('returns provider-safe media and original files for an edited message', async () => {
        const now = Date.now()
        const db = getDb()
        db.prepare(
            `INSERT INTO conversations (id, title, origin, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
        ).run('conversation-1', 'Attachments', 'chat', now, now)

        const images = await materializeImageFiles(['data:image/png;base64,aW1hZ2U='], 'conversation-1')
        const audio = await materializeAudioFiles(['data:audio/wav;base64,YXVkaW8='], 'conversation-1')
        const files = await materializeFileAttachments([{ name: 'notes.txt', content: 'remember me' }], 'conversation-1')
        db.prepare(
            `INSERT INTO messages (id, conversation_id, role, content, content_blocks_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
            'message-1',
            'conversation-1',
            'user',
            'Use these.',
            JSON.stringify([
                { type: 'text', text: 'Use these.' },
                ...images.map((item) => ({ type: 'image', mediaId: item.url, url: item.url })),
                ...audio.map((item) => ({ type: 'audio', mediaId: item.url, url: item.url })),
            ]),
            now,
        )
        persistMessageFileAttachments(db, 'message-1', 'conversation-1', files, now)

        const app = Fastify()
        await app.register(registerConversationRoutes, { prefix: '/api/chat' })
        const response = await app.inject({
            method: 'GET',
            url: '/api/chat/conversations/conversation-1/messages/message-1/attachments',
        })
        await app.close()

        expect(response.statusCode).toBe(200)
        const body = response.json() as {
            imageDataUrls: string[]
            audioDataUrls: string[]
            files: { name: string; content: string }[]
        }
        expect(body.imageDataUrls[0]).toMatch(/^data:image\/png;base64,/)
        expect(body.audioDataUrls[0]).toMatch(/^data:audio\/wav;base64,/)
        expect(body.files[0].name).toBe('notes.txt')
        expect(Buffer.from(body.files[0].content.split(',')[1], 'base64').toString('utf8')).toBe('remember me')
    })

    test('returns browser links for persisted message attachments', async () => {
        const now = Date.now()
        const db = getDb()
        db.prepare(
            `INSERT INTO conversations (id, title, origin, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
        ).run('conversation-1', 'Attachments', 'chat', now, now)
        db.prepare(
            `INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES (?, ?, ?, ?, ?)`,
        ).run('message-1', 'conversation-1', 'user', 'Review this.', now)
        const files = await materializeFileAttachments([{ name: 'briefing.pdf', content: 'report contents' }], 'conversation-1')
        persistMessageFileAttachments(db, 'message-1', 'conversation-1', files, now)

        const app = Fastify()
        await app.register(registerConversationRoutes, { prefix: '/api/chat' })
        const response = await app.inject({
            method: 'GET',
            url: '/api/chat/conversations/conversation-1/messages',
        })
        await app.close()

        expect(response.statusCode).toBe(200)
        expect(response.json().messages[0].content).toContainEqual(expect.objectContaining({
            type: 'file', name: 'briefing.pdf', url: expect.stringContaining('&name=briefing.pdf'),
        }))
    })

    test('returns a message snapshot cursor and explicit execution step order', async () => {
        const db = getDb()
        db.prepare('INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run('c1', 'Chat', 1, 1)
        db.prepare('INSERT INTO messages (id, conversation_id, role, content, content_blocks_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run('m1', 'c1', 'user', 'Hello', '[{"type":"text","text":"Hello"}]', 1)
        const insertEvent = db.prepare('INSERT INTO chat_events (conversation_id, execution_id, event_json, created_at) VALUES (?, ?, ?, ?)')
        const messageEvent = insertEvent.run('c1', 'e1', JSON.stringify({ type: 'transcript-item', item: { type: 'message', id: 'm1' } }), 2)
        const stepEvent = insertEvent.run('c1', 'e1', JSON.stringify({ type: 'execution-step', taskId: 't1', iteration: 1, status: 'executing' }), 3)
        const app = Fastify()
        await app.register(registerConversationRoutes, { prefix: '/api/chat' })
        try {
            const messages = await app.inject({ method: 'GET', url: '/api/chat/conversations/c1/messages' })
            expect(messages.statusCode).toBe(200)
            expect(messages.json().latestEventSequence).toBe(Number(messageEvent.lastInsertRowid))
            expect(messages.json().messages[0]).toMatchObject({ sequence: Number(messageEvent.lastInsertRowid), content: [{ type: 'text', text: 'Hello' }] })
            const events = db.prepare('SELECT sequence FROM chat_events WHERE conversation_id = ? ORDER BY sequence').all('c1') as { sequence: number }[]
            expect(events.at(-1)?.sequence).toBe(Number(stepEvent.lastInsertRowid))
        } finally {
            await app.close()
        }
    })

    test('lists persisted document uploads with their conversation metadata', async () => {
        const now = Date.now()
        const db = getDb()
        db.prepare(
            `INSERT INTO agents (id, name, created_at, updated_at)
             VALUES (?, ?, ?, ?)`,
        ).run('agent-1', 'Researcher', now, now)
        db.prepare(
            `INSERT INTO conversations (id, title, agent_id, origin, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
        ).run('conversation-1', 'Quarterly research', 'agent-1', 'chat', now, now)
        db.prepare(
            `INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES (?, ?, ?, ?, ?)`,
        ).run('message-1', 'conversation-1', 'user', 'Review this.', now)
        const files = await materializeFileAttachments([{ name: 'briefing.pdf', content: 'report contents' }], 'conversation-1')
        persistMessageFileAttachments(db, 'message-1', 'conversation-1', files, now)

        const app = Fastify()
        await app.register(registerConversationRoutes, { prefix: '/api/chat' })
        const response = await app.inject({
            method: 'GET',
            url: '/api/chat/uploads?search=quarterly',
        })
        await app.close()

        expect(response.statusCode).toBe(200)
        expect(response.json()).toMatchObject({
            total: 1,
            items: [{
                name: 'briefing.pdf',
                ext: 'pdf',
                conversationId: 'conversation-1',
                conversationTitle: 'Quarterly research',
                agentName: 'Researcher',
                status: 'ready',
                staged: false,
            }],
        })
    })

    test('resolves selected uploads into reusable attachment payloads', async () => {
        const now = Date.now()
        const db = getDb()
        db.prepare(
            `INSERT INTO conversations (id, title, origin, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
        ).run('conversation-1', 'Source chat', 'chat', now, now)
        db.prepare(
            `INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES (?, ?, ?, ?, ?)`,
        ).run('message-1', 'conversation-1', 'user', 'Keep this.', now)
        const files = await materializeFileAttachments([
            { name: 'first.txt', content: 'first contents' },
            { name: 'second.txt', content: 'second contents' },
        ], 'conversation-1')
        persistMessageFileAttachments(db, 'message-1', 'conversation-1', files, now)

        const app = Fastify()
        await app.register(registerConversationRoutes, { prefix: '/api/chat' })
        const response = await app.inject({
            method: 'POST',
            url: '/api/chat/uploads/resolve',
            payload: { ids: [files[1].id, files[0].id] },
        })
        await app.close()

        expect(response.statusCode, response.body).toBe(200)
        const resolved = response.json().files as { id: string; name: string; existingAttachmentId: string }[]
        expect(resolved.map((file) => file.name)).toEqual(['second.txt', 'first.txt'])
        expect(resolved.map((file) => file.existingAttachmentId)).toEqual([files[1].id, files[0].id])
    })

    test('reuses one canonical asset across message attachment references', async () => {
        const db = getDb()
        const now = Date.now()
        db.prepare(`INSERT INTO conversations (id, title, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`).run('source', 'Source', 'chat', now, now)
        db.prepare(`INSERT INTO conversations (id, title, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`).run('target', 'Target', 'chat', now, now)
        db.prepare(`INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'user', '', ?)`).run('source-message', 'source', now)
        db.prepare(`INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'user', '', ?)`).run('target-message', 'target', now)
        const [source] = await materializeFileAttachments([{ name: 'shared.txt', content: 'one canonical copy' }], 'source')
        persistMessageFileAttachments(db, 'source-message', 'source', [source], now)

        const reused = await reuseConversationAttachment('target', source.id)
        expect(reused).not.toBeNull()
        persistMessageFileAttachments(db, 'target-message', 'target', [reused!], now)

        expect(db.prepare('SELECT COUNT(*) AS count FROM attachment_assets').get()).toEqual({ count: 1 })
        expect(db.prepare('SELECT DISTINCT asset_id FROM message_attachments').all()).toEqual([{ asset_id: source.id }])
        expect(reused?.originalPath).toBe(source.originalPath)
        expect(reused?.textPath).toBe(source.textPath)
    })

    test('resolves generated media into chat context payloads', async () => {
        const images = await materializeImageFiles(['data:image/png;base64,aW1hZ2U='], 'source-conversation')
        const audio = await materializeAudioFiles(['data:audio/wav;base64,YXVkaW8='], 'source-conversation')
        const files = await materializeFileAttachments([{ name: 'report.md', content: '# Findings' }], 'source-conversation')
        const app = Fastify()
        await app.register(registerConversationRoutes, { prefix: '/api/chat' })
        const response = await app.inject({
            method: 'POST',
            url: '/api/chat/media/resolve',
            payload: {
                items: [
                    { id: 'image', href: images[0].url, label: 'concept.png', kind: 'image' },
                    { id: 'audio', href: audio[0].url, label: 'narration.wav', kind: 'audio' },
                    { id: 'file', href: `/api/files?path=${encodeURIComponent(files[0].originalPath)}`, label: 'report.md', kind: 'file' },
                ],
            },
        })
        await app.close()

        expect(response.statusCode, response.body).toBe(200)
        const resolved = response.json() as {
            images: { id: string; name: string; url: string }[]
            audio: { id: string; name: string; url: string }[]
            files: { id: string; name: string; content: string }[]
        }
        expect(resolved.images[0]).toMatchObject({ id: 'image', name: 'concept.png', url: expect.stringMatching(/^data:image\/png;base64,/) })
        expect(resolved.audio[0]).toMatchObject({ id: 'audio', name: 'narration.wav', url: expect.stringMatching(/^data:audio\/wav;base64,/) })
        expect(Buffer.from(resolved.files[0].content.split(',')[1], 'base64').toString('utf8')).toBe('# Findings')
    })

    test('rejects videos because chat has no video input contract', async () => {
        const app = Fastify()
        await app.register(registerConversationRoutes, { prefix: '/api/chat' })
        const response = await app.inject({
            method: 'POST',
            url: '/api/chat/media/resolve',
            payload: { items: [{ id: 'video', href: 'https://example.com/video.mp4', label: 'video.mp4', kind: 'video' }] },
        })
        await app.close()

        expect(response.statusCode).toBe(400)
        expect(response.json()).toEqual({ error: 'Videos cannot currently be used as chat context' })
    })
})


test.each([false, true])('message snapshots expose active compaction and clear it after settlement (failure: %s)', async (failure) => {
    const directory = await mkdtemp(join(tmpdir(), 'cynosure-compaction-snapshot-'))
    process.env.CYNOSURE_DATA_DIR = directory
    const db = getDb()
    db.prepare('INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)').run('compacting', 'Chat', 1, 1, 'other', 'Other', 1, 1)
    const app = Fastify()
    await app.register(registerConversationRoutes, { prefix: '/api/chat' })
    let settle!: () => void
    const gateway = { complete: () => new Promise((resolve, reject) => {
        settle = () => failure ? reject(new Error('Provider failed')) : resolve({ content: 'Summary' })
    }) } as unknown as LLMGateway
    const run = compactConversationNow({
        messages: [{ role: 'user', content: 'Earlier request' }], historyRows: [],
        filteredRows: [{ id: 'user', role: 'user', content: 'Earlier request', tool_calls_json: null, tool_call_id: null, created_at: 1 }],
        gateway, providerId: undefined, model: 'model', conversationId: 'compacting', db, broadcast: () => {},
    })
    const outcome = run.catch(error => error)
    try {
        const active = await app.inject({ method: 'GET', url: '/api/chat/conversations/compacting/messages' })
        expect(active.statusCode, active.body).toBe(200)
        expect(active.json().compactionInProgress).toBe(true)
        const other = await app.inject({ method: 'GET', url: '/api/chat/conversations/other/messages' })
        expect(other.json().compactionInProgress).toBe(false)
        const missing = await app.inject({ method: 'GET', url: '/api/chat/conversations/missing/messages' })
        expect(missing.statusCode).toBe(404)
        settle()
        await outcome
        const finished = await app.inject({ method: 'GET', url: '/api/chat/conversations/compacting/messages' })
        expect(finished.json().compactionInProgress).toBe(false)
    } finally {
        settle()
        await outcome
        await app.close()
        closeDb()
        delete process.env.CYNOSURE_DATA_DIR
        await rm(directory, { recursive: true, force: true })
    }
})
