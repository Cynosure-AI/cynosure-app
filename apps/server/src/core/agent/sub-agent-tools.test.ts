import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import Database from 'better-sqlite3'
import { applySchemaMigrations } from '../../db/migrations.js'

const mocks = vi.hoisted(() => ({
    executorConfig: undefined as Record<string, unknown> | undefined,
    executorMessages: undefined as unknown[] | undefined,
    prepareAgentExecution: vi.fn(),
    dbPrepare: vi.fn(),
    session: undefined as { invocation_id: string; agent_id: string; history_json: string } | undefined,
    attachmentMessages: [] as Array<{ id: string; content_blocks_json: string | null; created_at: number }>,
    attachmentFiles: [] as Array<{ id: string; message_id: string; name: string; original_path: string | null; text_path: string | null; created_at: number }>,
    realDb: undefined as Database.Database | undefined,
    executorResult: { content: '', images: [], thinking: '', toolRounds: 0 },
    executorRun: undefined as ((config: Record<string, unknown>) => Promise<unknown>) | undefined,
    contextLength: undefined as number | undefined,
    savedHistory: undefined as string | undefined,
}))

vi.mock('../agents/agent-store.js', () => ({
    getAgent: (id: string) => id === 'worker' ? {
        id: 'worker',
        internalName: 'worker',
        name: 'Worker',
        description: 'Does bounded work',
        tools: ['builtin:utility::read'],
        subAgents: [],
        autoToolRouting: true,
        autoMemory: false,
        autoApproveTools: true,
        thinkingEnabled: true,
        reasoningEffort: 'medium',
        iconUrl: null,
    } : null,
}))
vi.mock('./prepare-execution.js', () => ({
    prepareAgentExecution: mocks.prepareAgentExecution,
}))
vi.mock('../gateway/gateway.js', () => ({
    getGateway: () => ({
        getLastUsedProvider: () => ({ config: { id: 'provider' } }),
        modelSupportsToolCalls: vi.fn().mockResolvedValue(true),
        getModelInfo: async () => ({ contextLength: mocks.contextLength }),
    }),
}))
vi.mock('../tools/tool-registry.js', () => ({
    getToolRegistry: () => ({ listRegisteredTools: () => [] }),
}))
vi.mock('../memory/memory-folder-scope.js', () => ({
    getAssignedMemoryFolders: () => [],
}))
vi.mock('../../db/database.js', () => ({
    getDb: () => ({
        prepare: (sql: string) => mocks.realDb ? mocks.realDb.prepare(sql) : mocks.dbPrepare(sql),
    }),
}))
vi.mock('./agent-executor.js', () => ({
    AgentExecutor: class {
        constructor(config: Record<string, unknown>) {
            mocks.executorConfig = config
        }
        async run(messages: unknown[]) {
            mocks.executorMessages = messages
            return mocks.executorRun ? mocks.executorRun(mocks.executorConfig!) : mocks.executorResult
        }
        textSoFar() { return 'Read 3 of 5 files.' }
    },
}))

import { buildSubAgentTools } from './sub-agent-tools.js'
import { whileWaitingForUser } from './work-timeout.js'
import { getEventBus } from '../telemetry/event-bus.js'
import type { ChatEventDraft } from '@shared/types'

describe('sub-agent execution', () => {
    beforeEach(() => {
        mocks.executorConfig = undefined
        mocks.executorMessages = undefined
        mocks.session = undefined
        mocks.executorRun = undefined
        mocks.contextLength = undefined
        mocks.savedHistory = undefined
        mocks.attachmentMessages = []
        mocks.attachmentFiles = []
        mocks.realDb?.close()
        mocks.realDb = undefined
        mocks.executorResult = { content: '', images: [], thinking: '', toolRounds: 0 }
        mocks.dbPrepare.mockReset().mockImplementation((sql: string) => ({
            run: vi.fn((history: string) => { if (sql.startsWith('UPDATE subagent_sessions')) mocks.savedHistory = history }),
            get: vi.fn(() => sql.includes('SELECT invocation_id') ? mocks.session : undefined),
            all: vi.fn(() => sql.includes('FROM message_attachments') ? mocks.attachmentFiles : mocks.attachmentMessages),
        }))
        mocks.prepareAgentExecution.mockReset().mockResolvedValue({
            providerId: 'provider',
            model: 'model',
            tools: [],
            contextBundle: { messages: [], evidence: [] },
        })
    })

    test('forwards a disabled parent scope without treating unassigned folders as an override', async () => {
        const [spawn] = buildSubAgentTools({
            subAgents: [{ agentId: 'worker' }], conversationId: 'conversation', broadcast: vi.fn(), parentMemoryScope: [],
        })
        await spawn.execute({ internalName: 'worker', instructions: 'Continue' })
        const input = mocks.prepareAgentExecution.mock.calls[0][0]
        expect(input.parentMemoryScope).toEqual([])
        expect(input.memoryFolderOverrides).toBeUndefined()
    })

    test('combines the tool-scoped signal with the sub-agent execution timeout', async () => {
        const parent = new AbortController()
        const toolScope = new AbortController()
        const [tool] = buildSubAgentTools({
            subAgents: [{ agentId: 'worker' }],
            conversationId: 'conversation',
            broadcast: vi.fn(),
            signal: parent.signal,
        })

        await tool.execute({ internalName: 'worker', instructions: 'Do it' }, toolScope.signal)

        const subAgentSignal = mocks.prepareAgentExecution.mock.calls[0][0].signal as AbortSignal
        expect(subAgentSignal).not.toBe(toolScope.signal)
        expect(mocks.executorConfig).toEqual(expect.objectContaining({ signal: subAgentSignal }))
        expect(subAgentSignal.aborted).toBe(false)
        toolScope.abort(new DOMException('Timed out', 'AbortError'))
        expect(subAgentSignal.aborted).toBe(true)
    })

    test('does not let a sub-agent pause the conversation of the main agent', async () => {
        const [spawn] = buildSubAgentTools({ subAgents: [{ agentId: 'worker' }], conversationId: 'conversation', broadcast: vi.fn() })

        await spawn.execute({ internalName: 'worker', instructions: 'Do it' })

        expect(mocks.prepareAgentExecution).toHaveBeenCalledWith(expect.objectContaining({ allowWait: false }))
    })

    test('allows five minutes for delegated work, a minute for the closing answer and a shutdown grace period', () => {
        const [tool, continueTool] = buildSubAgentTools({
            subAgents: [{ agentId: 'worker' }],
            conversationId: 'conversation',
            broadcast: vi.fn(),
        })

        expect(tool.timeout).toBe(370_000)
        expect(continueTool.timeout).toBe(370_000)
    })

    test('declares conservative behavior hints for delegated execution', () => {
        const [tool, continueTool] = buildSubAgentTools({
            subAgents: [{ agentId: 'worker' }],
            conversationId: 'conversation',
            broadcast: vi.fn(),
        })

        expect(tool.execution).toEqual({ readOnly: false })
        expect(tool.annotations).toEqual({
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: true,
        })
        expect(continueTool.execution).toEqual({ readOnly: false })
        expect(continueTool.annotations).toEqual(tool.annotations)
    })

    test('declares an optional one-based attachment reference', () => {
        const [tool] = buildSubAgentTools({
            subAgents: [{ agentId: 'worker' }],
            conversationId: 'conversation',
            broadcast: vi.fn(),
        })

        expect(tool.parameters).toEqual(expect.objectContaining({
            properties: expect.objectContaining({
                attachmentIndex: expect.objectContaining({ type: 'integer', minimum: 1 }),
            }),
            required: ['internalName', 'instructions'],
        }))
    })

    test('passes a referenced conversation image to the spawned sub-agent', async () => {
        mocks.attachmentMessages = [{
            id: 'message',
            content_blocks_json: JSON.stringify([{ type: 'image', mediaId: 'image', url: 'data:image/png;base64,aW1hZ2U=' }]),
            created_at: 1,
        }]
        const [tool] = buildSubAgentTools({
            subAgents: [{ agentId: 'worker' }],
            conversationId: 'conversation',
            broadcast: vi.fn(),
        })

        const result = await tool.execute({ internalName: 'worker', instructions: 'Edit this image', attachmentIndex: 1 })

        expect(result.success).toBe(true)
        expect(mocks.executorMessages).toEqual([{
            role: 'user',
            content: [
                { type: 'text', text: 'Edit this image' },
                { type: 'image_url', image_url: { url: 'data:image/png;base64,aW1hZ2U=' } },
            ],
        }])
        expect(mocks.prepareAgentExecution).toHaveBeenCalledWith(expect.objectContaining({ userQuery: 'Edit this image' }))
    })

    test('resolves image and audio attachments from the current database schema', async () => {
        const db = new Database(':memory:')
        mocks.realDb = db
        applySchemaMigrations(db)
        db.prepare('INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)').run('conversation', 1, 1)
        db.prepare('INSERT INTO messages (id, conversation_id, role, content, content_blocks_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run('message', 'conversation', 'user', 'Attachments', JSON.stringify([
                { type: 'text', text: 'Attachments' },
                { type: 'image', mediaId: 'image', url: 'data:image/png;base64,aW1hZ2U=' },
                { type: 'audio', mediaId: 'audio', url: 'data:audio/wav;base64,YXVkaW8=' },
            ]), 1)
        const [tool] = buildSubAgentTools({
            subAgents: [{ agentId: 'worker' }],
            conversationId: 'conversation',
            broadcast: vi.fn(),
        })

        const result = await tool.execute({ internalName: 'worker', instructions: 'Listen to this', attachmentIndex: 2 })

        expect(result.success).toBe(true)
        expect(mocks.executorMessages).toEqual([{
            role: 'user',
            content: [
                { type: 'text', text: 'Listen to this' },
                { type: 'audio_url', audio_url: { url: 'data:audio/wav;base64,YXVkaW8=' } },
            ],
        }])
        db.close()
        mocks.realDb = undefined
    })

    test('ignores an attachment reference when the conversation has no attachments', async () => {
        const [tool] = buildSubAgentTools({
            subAgents: [{ agentId: 'worker' }],
            conversationId: 'conversation',
            broadcast: vi.fn(),
        })

        const result = await tool.execute({ internalName: 'worker', instructions: 'Edit it', attachmentIndex: 1 })

        expect(result.success).toBe(true)
        expect(mocks.executorMessages).toEqual([{ role: 'user', content: 'Edit it' }])
    })

    test('rejects an attachment reference beyond the available attachments', async () => {
        mocks.attachmentMessages = [{
            id: 'message',
            content_blocks_json: JSON.stringify([{ type: 'image', mediaId: 'image', url: 'data:image/png;base64,aW1hZ2U=' }]),
            created_at: 1,
        }]
        const [tool] = buildSubAgentTools({
            subAgents: [{ agentId: 'worker' }],
            conversationId: 'conversation',
            broadcast: vi.fn(),
        })

        const result = await tool.execute({ internalName: 'worker', instructions: 'Edit it', attachmentIndex: 2 })

        expect(result.success).toBe(false)
        expect(result.error).toContain('Attachment index 2 does not exist in this conversation (1 attachment available)')
        expect(mocks.prepareAgentExecution).not.toHaveBeenCalled()
    })

    test('returns a durable invocation ID from spawn', async () => {
        mocks.executorResult = { content: 'Completed work', images: [], thinking: '', toolRounds: 0 }
        const [tool] = buildSubAgentTools({
            subAgents: [{ agentId: 'worker' }],
            conversationId: 'conversation',
            broadcast: vi.fn(),
        })

        const result = await tool.execute({ internalName: 'worker', instructions: 'Do it' })

        expect(result.success).toBe(true)
        expect(result.structuredContent).toEqual({
            invocationId: expect.stringMatching(/^worker-[23456789abcdefghjkmnpqrstuvwxyz]{8}$/),
            response: 'Completed work',
        })
        expect(result.output).toContain(`Sub-agent invocation ID: ${(result.structuredContent as { invocationId: string }).invocationId}`)
    })

    test('announces parallel runs in call order before preparing them', async () => {
        const [tool] = buildSubAgentTools({
            subAgents: [{ agentId: 'worker' }],
            conversationId: 'conversation',
            broadcast: vi.fn(),
        })
        const announced: Array<string | undefined> = []
        const unsubscribe = getEventBus().on('chat:event', (...args: unknown[]) => {
            const { payload } = args[0] as ChatEventDraft
            if (payload.type === 'execution-step') announced.push(payload.invocationId)
        })

        const runs = ['First', 'Second'].map((instructions) => tool.execute({ internalName: 'worker', instructions }))
        expect(announced).toHaveLength(2)
        const results = await Promise.all(runs)
        unsubscribe()

        expect(results.map((result) => (result.structuredContent as { invocationId: string }).invocationId)).toEqual(announced)
    })

    test('continues only the durable private session transcript', async () => {
        mocks.session = {
            invocation_id: 'invocation',
            agent_id: 'worker',
            history_json: JSON.stringify([
                { role: 'user', content: 'Original private task' },
                { role: 'assistant', content: 'Original private answer' },
            ]),
        }
        const [, continueTool] = buildSubAgentTools({
            subAgents: [{ agentId: 'worker' }],
            conversationId: 'conversation',
            broadcast: vi.fn(),
        })

        await continueTool.execute({ invocationId: 'invocation', instructions: 'Follow up' })

        expect(mocks.prepareAgentExecution).toHaveBeenCalledWith(expect.objectContaining({
            userQuery: 'Follow up',
            recentMessages: [
                { role: 'user', content: 'Original private task' },
                { role: 'assistant', content: 'Original private answer' },
            ],
            autoToolRouting: true,
            preferredToolKeys: ['builtin:utility::read'],
        }))
        expect(mocks.executorMessages).toEqual([
            { role: 'user', content: 'Original private task' },
            { role: 'assistant', content: 'Original private answer' },
            { role: 'user', content: 'Follow up' },
        ])
    })

    test('fits its context to the window of its model and summarizes long runs', async () => {
        mocks.contextLength = 64_000
        const [spawn] = buildSubAgentTools({ subAgents: [{ agentId: 'worker' }], conversationId: 'conversation', broadcast: vi.fn() })

        await spawn.execute({ internalName: 'worker', instructions: 'Do it' })

        expect(mocks.executorConfig).toMatchObject({ contextWindow: 64_000, contextStrategy: 'compact', summarizeHistory: expect.any(Function) })
    })

    describe('time limit', () => {
        beforeEach(() => { vi.useFakeTimers() })
        afterEach(() => { vi.useRealTimers() })
        const spawnTool = () => buildSubAgentTools({ subAgents: [{ agentId: 'worker' }], conversationId: 'conversation', broadcast: vi.fn() })[0]
        const untilAborted = ({ signal }: Record<string, unknown>) => new Promise((_resolve, reject) => {
            (signal as AbortSignal).addEventListener('abort', () => reject((signal as AbortSignal).reason), { once: true })
        })

        test('asks for a closing answer after five minutes of work', async () => {
            let outOfTime!: () => boolean
            let finish!: () => void
            mocks.executorRun = (config) => {
                outOfTime = config.outOfTime as () => boolean
                return new Promise((resolve) => { finish = () => resolve({ ...mocks.executorResult, content: 'Half done', limitReached: 'time' }) })
            }
            const run = spawnTool().execute({ internalName: 'worker', instructions: 'Do it' })
            await vi.advanceTimersByTimeAsync(299_000)
            expect(outOfTime()).toBe(false)
            await vi.advanceTimersByTimeAsync(2_000)
            expect(outOfTime()).toBe(true)
            finish()
            const result = await run
            expect(result.success).toBe(true)
            expect(result.output).toContain('Half done')
            expect(result.output).toContain('used all its time')
        })

        test('hands over the unfinished work of an aborted run, which can be continued', async () => {
            mocks.executorRun = untilAborted
            const run = spawnTool().execute({ internalName: 'worker', instructions: 'Do it' })
            await vi.advanceTimersByTimeAsync(361_000)
            const result = await run
            expect(result.success).toBe(false)
            expect(result.output).toContain('Sub-agent invocation ID: worker-')
            expect(result.output).toContain('stopped after 6 minutes of work')
            expect(result.output).toContain('Read 3 of 5 files.')
            expect(JSON.parse(mocks.savedHistory!).at(-1)).toMatchObject({ role: 'assistant', content: expect.stringContaining('Read 3 of 5 files.') })
        })

        test('does not count the wait for an approval', async () => {
            let approve!: () => void
            mocks.executorRun = async (config) => {
                await whileWaitingForUser(new Promise<void>((resolve) => { approve = resolve }))
                return { ...mocks.executorResult, content: (config.signal as AbortSignal).aborted ? 'aborted' : 'Approved and done' }
            }
            const run = spawnTool().execute({ internalName: 'worker', instructions: 'Do it' })
            await vi.advanceTimersByTimeAsync(3_600_000)
            approve()
            expect((await run).output).toContain('Approved and done')
        })

        test('saves nothing after the user stopped the turn', async () => {
            mocks.executorRun = untilAborted
            const stop = new AbortController()
            const run = spawnTool().execute({ internalName: 'worker', instructions: 'Do it' }, stop.signal)
            await vi.advanceTimersByTimeAsync(1_000)
            stop.abort(new DOMException('Cancelled', 'AbortError'))
            expect((await run).output).toBe('')
            expect(mocks.savedHistory).toBeUndefined()
        })
    })

    test('rejects sessions outside the current conversation', async () => {
        const [, continueTool] = buildSubAgentTools({
            subAgents: [{ agentId: 'worker' }],
            conversationId: 'conversation',
            broadcast: vi.fn(),
        })

        const result = await continueTool.execute({ invocationId: 'missing', instructions: 'Follow up' })

        expect(result.success).toBe(false)
        expect(result.error).toContain('exists in this conversation')
    })
})
