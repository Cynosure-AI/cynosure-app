import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb, getDb } from '../../../src/db/database.js'
import { registerMemoryRoutes } from '../../../src/routes/memory.js'
import { registerActivityRoutes } from '../../../src/routes/activity.js'
import { getGateway } from '../../../src/core/gateway/gateway.js'
import { getDreamConfig } from '../../../src/core/memory/dream-store.js'

let directory: string
let app: ReturnType<typeof Fastify>
beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'cynosure-dream-routes-'))
    process.env.CYNOSURE_DATA_DIR = directory
    app = Fastify()
    await app.register((instance: FastifyInstance) => registerMemoryRoutes(instance, () => undefined), { prefix: '/api/memory' })
    await app.register(registerActivityRoutes, { prefix: '/api/activity' })
    getGateway().registerProvider({ id: 'dream-test', name: 'Dream test', type: 'ollama', baseUrl: 'http://localhost:11434', defaultModel: 'model', availableModels: ['model'], supportsStreaming: true, supportsToolCalls: true, supportsVision: false })
})
afterEach(async () => {
    await app.close()
    getGateway().removeProvider('dream-test')
    closeDb()
    delete process.env.CYNOSURE_DATA_DIR
    rmSync(directory, { recursive: true, force: true })
})
test('Dream config defaults off and validates the model selection', async () => {
    expect((await app.inject('/api/memory/dream/config')).json()).toMatchObject({ providerId: '' })
    for (const payload of [{}, { providerId: 1, model: 'model' }, { providerId: 'missing', model: 'model' }]) {
        expect((await app.inject({ method: 'POST', url: '/api/memory/dream/configure', payload })).statusCode).toBe(400)
    }
    const defaultModel = await app.inject({ method: 'POST', url: '/api/memory/dream/configure', payload: { providerId: 'dream-test', model: ' ' } })
    expect(defaultModel.json()).toMatchObject({ providerId: 'dream-test', model: '' })
    const response = await app.inject({ method: 'POST', url: '/api/memory/dream/configure', payload: { providerId: ' dream-test ', model: ' model ' } })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ providerId: 'dream-test', model: 'model' })
    expect(response.json()).not.toHaveProperty('enabled')
    expect((await app.inject('/api/memory/dream/config')).json()).toEqual(response.json())
})
async function seedRun(status = 'completed') {
    await app.inject({ method: 'POST', url: '/api/memory/dream/configure', payload: { providerId: 'dream-test', model: 'model' } })
    const now = Date.now()
    getDb().prepare("INSERT INTO conversations(id, title, origin, created_at, updated_at) VALUES ('chat', 'My preferences', 'chat', ?, ?)").run(now, now)
    getDb().prepare(`INSERT INTO memory_documents
        (document_id, document_ref, category_id, file_name, current_hash, status, indexing_status, created_at, updated_at)
        VALUES ('doc', 'preferences#abc', 'uncategorized', 'preferences.md', 'hash', 'active', 'indexed', ?, ?)`)
        .run(now, now)
    getDb().prepare(`INSERT INTO memory_document_revisions
        (id, document_id, revision_number, content_hash, content, source, conversation_id, agent_id, message_ids_json, created_at)
        VALUES (?, 'doc', ?, ?, ?, 'dream', 'chat', NULL, '[]', ?)`)
        .run('revision-1', 1, 'hash-1', 'Favorite color: blue\n', now - 1)
    getDb().prepare(`INSERT INTO memory_document_revisions
        (id, document_id, revision_number, content_hash, content, source, conversation_id, agent_id, message_ids_json, created_at)
        VALUES (?, 'doc', ?, ?, ?, 'dream', 'chat', NULL, '[]', ?)`)
        .run('revision-2', 2, 'hash-2', 'Favorite color: green\n', now)
    getDb().prepare(`INSERT INTO dream_runs(id, conversation_id, window_id, status, provider_id, model, input_json, reviewed_count, changes_json, created_at, updated_at)
        VALUES ('run', 'chat', ?, ?, 'dream-test', 'model', '{}', 2, ?, ?, ?)`)
        .run(getDreamConfig().windowId, status, JSON.stringify([{ key: 'change', tool: 'memory_patch', output: JSON.stringify({ status: 'success', fileRef: 'preferences#abc', previousRevision: 1, revision: 2 }) }]), now, now)
}
test('activity exposes a single filterable Dream entry with memory changes and a conversation link', async () => {
    await seedRun()
    const response = await app.inject('/api/activity?types=dream&search=Dream')
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ total: 1, totalsByKind: { dream: 1 }, items: [{ id: 'dream:run', kind: 'dream', sourceId: 'run', conversationId: 'chat', conversationTitle: 'My preferences', status: 'completed', dreamChanges: [{ tool: 'memory_patch', memoryFolderId: 'uncategorized', memoryFileName: 'preferences.md' }] }] })
    expect(response.json().items[0].dreamChanges[0]).toMatchObject({
        status: 'success',
        summary: 'Updated preferences.md · revision 1 → 2',
        diffSegments: [
            { type: 'unchanged', text: 'Favorite color: ' },
            { type: 'removed', text: 'blue' },
            { type: 'added', text: 'green' },
            { type: 'unchanged', text: '\n' },
        ],
    })
    expect(response.json().items[0].description).toContain('2 message excerpts reviewed')
    expect((await app.inject('/api/activity?types=memory')).json().items).toEqual([])
})
test('activity says when a review was skipped, and which model decided it', async () => {
    await seedRun()
    getDb().prepare("UPDATE dream_runs SET input_json = ?, changes_json = '[]' WHERE id = 'run'").run(JSON.stringify({ skippedBy: 'decider' }))
    expect((await app.inject('/api/activity?types=dream')).json().items[0]).toMatchObject({
        description: '2 message excerpts checked · Nothing to remember, review skipped', model: 'decider', status: 'completed',
    })
})
test('individual cancellation and Stop All cancel Dream runs', async () => {
    await seedRun('running')
    expect((await app.inject({ method: 'POST', url: '/api/memory/dream/runs/run/cancel' })).statusCode).toBe(200)
    expect((await app.inject('/api/activity?types=dream')).json().items[0].status).toBe('cancelled')
    expect((await app.inject({ method: 'POST', url: '/api/memory/dream/runs/run/cancel' })).statusCode).toBe(409)
    getDb().prepare("UPDATE dream_runs SET status = 'running' WHERE id = 'run'").run()
    const stopped = (await app.inject({ method: 'POST', url: '/api/activity/stop-all' })).json()
    expect(stopped.counts.dreamRuns).toBe(1)
    expect(stopped.total).toBe(1)
})
test('clearing the Dream model cancels pending retries and persists the cleared state', async () => {
    await seedRun('failed')
    const response = await app.inject({ method: 'POST', url: '/api/memory/dream/configure', payload: { providerId: '', model: 'model' } })
    expect(response.json()).toMatchObject({ providerId: '', model: '' })
    expect((await app.inject('/api/activity?types=dream')).json().items[0].status).toBe('cancelled')
})
