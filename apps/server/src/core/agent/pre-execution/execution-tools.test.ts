import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { closeDb, getDb } from '../../../db/database.js'
import { createArtifact, getArtifactVersion } from '../../artifacts/artifact-store.js'
import { getBuiltInMemoryReadToolKeys, getBuiltInMemoryToolKeys, registerBuiltInTools } from '../../tools/built-in-tools.js'
import { TOOL_SEARCH_TOOL_NAME } from '../../tools/builtin/expand-available-toolset.js'
import { getToolRegistry } from '../../tools/tool-registry.js'
import { resetStickyToolsets } from './conversation-toolset.js'
import { resolveExecutionTools } from './execution-tools.js'

vi.mock('../../memory/memory-folder-watcher.js', () => ({ watchMemoryFolder: vi.fn(), stopWatchingMemoryFolder: vi.fn() }))
// Without embeddings, search ranks lexically and needs no provider.
vi.mock('../../memory/embedding.js', async (importOriginal) => ({
    ...await importOriginal<typeof import('../../memory/embedding.js')>(),
    getEmbeddingService: () => { throw new Error('no embedding provider') },
}))

describe('built-in memory tool keys', () => {
    test('includes the unified memory mutation tool by default', () => {
        expect(getBuiltInMemoryReadToolKeys()).toEqual([
            'builtin:memory::memory_search',
            'builtin:memory::memory_list',
        ])
        expect(getBuiltInMemoryToolKeys()).toEqual([
            ...getBuiltInMemoryReadToolKeys(),
            'builtin:memory::memory_create',
            'builtin:memory::memory_patch',
            'builtin:memory::memory_move',
            'builtin:memory::memory_delete',
            'builtin:memory::memory_folder',
        ])
    })
})

describe('tool search over built-in tools', () => {
    const registry = getToolRegistry()
    let dataDir = ''
    let previousDataDir: string | undefined

    beforeEach(() => {
        closeDb()
        previousDataDir = process.env.CYNOSURE_DATA_DIR
        dataDir = mkdtempSync(join(tmpdir(), 'cynosure-tool-search-'))
        process.env.CYNOSURE_DATA_DIR = dataDir
        getDb().prepare('INSERT INTO conversations (id, title, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
            .run('chat', 'CV', 'chat', Date.now(), Date.now())
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        registerBuiltInTools()
    })

    afterEach(() => {
        for (const { namespace } of registry.getAllWithNamespaces()) registry.unregisterByNamespace(namespace.id)
        vi.restoreAllMocks()
        closeDb()
        if (previousDataDir === undefined) delete process.env.CYNOSURE_DATA_DIR
        else process.env.CYNOSURE_DATA_DIR = previousDataDir
        rmSync(dataDir, { recursive: true, force: true })
    })

    /** A follow-up turn after a restart: only the tool used earlier is still pinned. */
    async function search(requested_capability: string) {
        resetStickyToolsets()
        const { tools } = await resolveExecutionTools({
            preset: { id: '__agentless__', tools: [], subAgents: [], autoToolRouting: true },
            conversationId: 'chat',
            broadcast: vi.fn(),
            toolRegistry: registry,
            gateway: {},
            resolvedProviderId: 'provider',
            resolvedModel: 'model',
            autoToolRouting: true,
            autoMemory: false,
            preferredToolKeys: ['builtin:artifacts::artifact_create'],
            suppressAutoTools: true,
        } as unknown as Parameters<typeof resolveExecutionTools>[0])
        expect(tools.map(({ name }) => name)).toEqual(['artifact_create', TOOL_SEARCH_TOOL_NAME])
        return tools[1].execute({ requested_capability })
    }

    test('finds the other artifact tools, which then change the artifact', async () => {
        const created = createArtifact({ title: 'CV', type: 'markdown', content: '# Old title', conversationId: 'chat', projectId: null })

        const { loadedTools = [] } = await search('artifact update edit rewrite existing artifact source')
        const names = loadedTools.map(({ name }) => name)
        expect(names).toEqual(expect.arrayContaining(['artifact_update', 'artifact_rewrite', 'artifact_read']))
        expect(names).not.toContain('artifact_create')

        const updated = await loadedTools.find(({ name }) => name === 'artifact_update')!
            .execute({ id: created.artifactId, edits: [{ oldText: 'Old', newText: 'New' }] })
        expect(updated).toMatchObject({ success: true })
        expect(getArtifactVersion(created.artifactId)).toMatchObject({ version: 2, content: '# New title' })
    })

    test('leaves out memory tools while memory is off, and notifications without a channel', async () => {
        const memory = await search('memory_search memory_create persistent memory')
        expect(memory.loadedTools?.filter(({ name }) => name.startsWith('memory_')) ?? []).toEqual([])
        const notification = await search('notify_user send notification')
        expect(notification.loadedTools?.map(({ name }) => name) ?? []).not.toContain('notify_user')
    })
})
