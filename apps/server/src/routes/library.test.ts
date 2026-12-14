import Fastify, { type FastifyInstance } from 'fastify'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { LibraryEntry } from '@shared/types'
import { createArtifact } from '../core/artifacts/artifact-store.js'
import { messageContentJson } from '../core/chat/transcript.js'
import { closeDb, getDb } from '../db/database.js'
import { registerConversationRoutes } from './conversations.js'
import { registerLibraryRoutes } from './library.js'

let directory = ''
let app: FastifyInstance

beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'cynosure-library-'))
    process.env.CYNOSURE_DATA_DIR = directory
    app = Fastify()
    await app.register(registerLibraryRoutes, { prefix: '/api/library' })
    await app.register(registerConversationRoutes, { prefix: '/api/chat' })
    const db = getDb()
    db.prepare("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p', 'Garden', 1, 1)").run()
    const conversation = db.prepare("INSERT INTO conversations (id, title, project_id, temporary, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)")
    conversation.run('garden', 'Plan the garden', 'p', 0)
    conversation.run('other', 'Logo ideas', null, 0)
    conversation.run('secret', 'Incognito', null, 1)
})

afterEach(async () => {
    await app.close()
    closeDb()
    delete process.env.CYNOSURE_DATA_DIR
    await rm(directory, { recursive: true, force: true })
})

async function addImage(conversationId: string, name: string, createdAt: number): Promise<void> {
    const path = join(directory, name)
    await writeFile(path, 'x')
    const id = `${conversationId}-${name}`
    getDb().prepare(`INSERT INTO messages (id, conversation_id, role, content, content_blocks_json, generated_media, created_at) VALUES (?, ?, 'assistant', '', ?, 1, ?)`)
        .run(id, conversationId, messageContentJson({ id, content: '', imageDataUrls: [`/api/files?path=${encodeURIComponent(path)}`] }), createdAt)
}

function addArtifact(title: string, updatedAt: number, projectId?: string): void {
    const { artifactId } = createArtifact({ title, type: projectId ? 'react' : 'svg', content: 'x', projectId })
    getDb().prepare('UPDATE artifacts SET updated_at = ? WHERE id = ?').run(updatedAt, artifactId)
}

const name = (entry: LibraryEntry) => entry.source === 'artifact' ? entry.artifact.title : entry.media.label
async function list(query = ''): Promise<{ names: string[]; total: number }> {
    const { items, total } = (await app.inject({ url: `/api/library${query}` })).json() as { items: LibraryEntry[]; total: number }
    return { names: items.map(name), total }
}

test('lists artifacts and generated files together, newest first, without incognito chats', async () => {
    await addImage('garden', 'beds.png', 10)
    addArtifact('Planner', 20, 'p')
    await addImage('other', 'logo.png', 30)
    addArtifact('Icon', 40)
    await addImage('secret', 'secret.png', 50)

    expect(await list()).toEqual({ names: ['Icon', 'logo.png', 'Planner', 'beds.png'], total: 4 })
    // Pages continue the same order across both sources.
    expect(await list('?limit=2&offset=1')).toEqual({ names: ['logo.png', 'Planner'], total: 4 })
    expect(await list('?limit=2&offset=3')).toEqual({ names: ['beds.png'], total: 4 })
})

test('narrows by kind, artifact type, project and search', async () => {
    await addImage('garden', 'beds.png', 10)
    addArtifact('Planner', 20, 'p')
    await addImage('other', 'logo.png', 30)
    addArtifact('Icon', 40)

    expect((await list('?kind=image')).names).toEqual(['logo.png', 'beds.png'])
    expect((await list('?kind=video')).names).toEqual([])
    expect((await list('?kind=artifact')).names).toEqual(['Icon', 'Planner'])
    expect((await list('?kind=artifact&artifactType=react')).names).toEqual(['Planner'])
    expect((await list('?projectId=p')).names).toEqual(['Planner', 'beds.png'])
    // Generated names say little, so a file is found by its chat too.
    expect((await list('?search=garden')).names).toEqual(['beds.png'])
    expect((await list('?search=nothing')).total).toBe(0)
})

test('uploads can be narrowed to a project', async () => {
    const attach = getDb().prepare(`INSERT INTO staged_chat_attachments (id, conversation_id, attachment_json, status, created_at, updated_at) VALUES (?, ?, ?, 'ready', 1, 1)`)
    attach.run('a', 'garden', JSON.stringify({ name: 'seeds.pdf', originalPath: '/x/seeds.pdf' }))
    attach.run('b', 'other', JSON.stringify({ name: 'brand.pdf', originalPath: '/x/brand.pdf' }))
    const names = async (query: string) => ((await app.inject({ url: `/api/chat/uploads${query}` })).json() as { items: { name: string }[] }).items.map((item) => item.name).sort()
    expect(await names('')).toEqual(['brand.pdf', 'seeds.pdf'])
    expect(await names('?projectId=p')).toEqual(['seeds.pdf'])
})
