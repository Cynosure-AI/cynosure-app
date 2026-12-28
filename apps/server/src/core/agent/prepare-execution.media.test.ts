import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { ExecutionPreset } from './execution-preset.js'

const mocks = vi.hoisted(() => ({
    outputModalities: ['text'] as string[],
    complete: vi.fn(),
    publishExecutionStep: vi.fn(),
    applyAutoToolRouting: vi.fn(async () => []),
    applyAutoMemoryRouting: vi.fn(async () => null),
    tools: [] as Array<{ name: string; description: string; annotations?: { readOnlyHint: boolean } }>,
    permissionMode: 'default',
    resolveSystemPromptMessages: vi.fn(async (_input: { suffix?: string }) => []),
}))

vi.mock('../gateway/gateway.js', () => {
    const provider = { config: { id: 'p', type: 'openrouter', defaultModel: 'm' } }
    return {
        getGateway: () => ({
            getProvider: () => provider,
            getLastUsedProvider: () => provider,
            getModelInfo: async () => ({ id: 'm', outputModalities: mocks.outputModalities }),
            listImageGenerationModels: async () => [{ id: 'm' }],
            complete: mocks.complete,
        }),
    }
})
vi.mock('../tools/tool-registry.js', () => ({
    getToolRegistry: () => ({
        listRegisteredTools: () => [],
        resolveForExecution: () => mocks.tools,
        getNamespaceMetadataForTools: () => new Map(),
    }),
}))
vi.mock('../chat/execution-events.js', async (importOriginal) => ({
    ...await importOriginal<typeof import('../chat/execution-events.js')>(),
    publishExecutionStep: mocks.publishExecutionStep,
}))
vi.mock('./pre-execution/auto-tool-routing.js', () => ({
    applyAutoToolRouting: mocks.applyAutoToolRouting,
    buildToolsetCandidates: () => [],
    formatToolsetCandidate: () => '',
}))
vi.mock('./pre-execution/auto-memory-routing.js', () => ({
    applyAutoMemoryRoutingWithEvidence: mocks.applyAutoMemoryRouting,
}))
vi.mock('./pre-execution/execution-prompts.js', () => ({ resolveSystemPromptMessages: mocks.resolveSystemPromptMessages }))
vi.mock('../projects/project-context.js', () => ({
    resolveProjectExecutionContext: () => null,
    mergeProjectMemoryScope: () => undefined,
}))
vi.mock('../chat/permission-mode.js', () => ({ getPermissionMode: () => mocks.permissionMode }))
vi.mock('../chat/chat-run-settings.js', () => ({ getChatRunSettings: () => ({ helperProviderId: '', helperModel: '' }) }))
vi.mock('../user-settings.js', () => ({ getUserSettings: () => ({ name: '', instructions: '' }) }))
vi.mock('../memory/memory-folder-scope.js', () => ({ getAssignedMemoryFolders: () => [] }))
vi.mock('../memory/memory-folder-directories.js', () => ({ userMemoryFolder: () => '' }))
vi.mock('../tools/built-in-tools.js', async (importOriginal) => ({
    ...await importOriginal<typeof import('../tools/built-in-tools.js')>(),
    hydrateBuiltInTools: (tools: unknown[]) => tools,
}))
vi.mock('../tools/builtin/conversation-history-tools.js', async (importOriginal) => ({
    ...await importOriginal<typeof import('../tools/builtin/conversation-history-tools.js')>(),
    isConversationHistoryAvailable: () => false,
}))

import { getScratchpadDir } from '../tools/conversation-folders.js'
import { prepareAgentExecution } from './prepare-execution.js'

const prepare = () => prepareAgentExecution({
    preset: {
        id: 'agent', name: 'Agent', internalName: 'agent', tools: [], subAgents: [],
        providerId: 'p', model: 'm', autoToolRouting: true, autoMemory: true,
    } as unknown as ExecutionPreset,
    conversationId: 'c1',
    broadcast: () => {},
    userQuery: 'A model in pink on Broadway',
    autoToolRouting: true,
    autoMemory: true,
})

describe('automatic routing by model output', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        mocks.complete.mockRejectedValue(new Error('no router'))
    })

    test.each(['image', 'video', 'transcription'])('skips tool and memory routing for %s models', async (output) => {
        mocks.outputModalities = [output]
        const prepared = await prepare()
        expect(prepared.model).toBe('m')
        expect(mocks.complete).not.toHaveBeenCalled()
        expect(mocks.applyAutoToolRouting).not.toHaveBeenCalled()
        expect(mocks.applyAutoMemoryRouting).not.toHaveBeenCalled()
        expect(mocks.publishExecutionStep).not.toHaveBeenCalled()
    })

    test('still routes tools and memory for text models', async () => {
        mocks.outputModalities = ['text']
        await prepare()
        expect(mocks.complete).toHaveBeenCalled()
        expect(mocks.applyAutoToolRouting).toHaveBeenCalledOnce()
        expect(mocks.applyAutoMemoryRouting).toHaveBeenCalledOnce()
    })
})

describe('scratchpad prompt', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        mocks.outputModalities = ['text']
        mocks.complete.mockRejectedValue(new Error('no router'))
    })

    test.each([
        ['a run with file work', 'file_write', 'default', true],
        ['a run without', 'web_fetch', 'default', false],
        ['a Read Only run', 'shell_execute', 'read-only', false],
    ])('is decided for %s', async (_case, name, permissionMode, expected) => {
        mocks.tools = [{ name, description: name, annotations: { readOnlyHint: true } }]
        mocks.permissionMode = permissionMode
        try {
            const prepared = await prepare()
            expect(prepared.tools.map((tool) => tool.name)).toContain(name)
            const suffix = mocks.resolveSystemPromptMessages.mock.calls.at(-1)![0].suffix ?? ''
            expect(suffix.includes(getScratchpadDir('c1'))).toBe(expected)
        } finally {
            mocks.tools = []
            mocks.permissionMode = 'default'
        }
    })
})
