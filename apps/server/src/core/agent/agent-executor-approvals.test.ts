import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { LLMGateway } from '../gateway/gateway.js'
import type { ChatMessage, CompletionRequest, StreamChunk, ToolDefinition } from '../gateway/providers/base.provider.js'
import { getEventBus } from '../telemetry/event-bus.js'
import { AgentExecutor } from './agent-executor.js'

const { mode } = vi.hoisted(() => ({ mode: { current: 'ask' } }))
vi.mock('../chat/permission-mode.js', () => ({ getPermissionMode: () => mode.current }))
vi.mock('../../db/database.js', () => ({ getDb: () => ({ prepare: () => ({ get: () => undefined, all: () => [], run: () => {} }) }) }))

/** Runs one round with a read, a write and a deletion, and returns what the model was sent next. */
describe('a round where not every call may run', () => {
    let executed: string[]
    let unsubscribe: (() => void) | undefined
    beforeEach(() => { executed = []; mode.current = 'ask' })
    afterEach(() => unsubscribe?.())

    const tool = (name: string, readOnly: boolean): ToolDefinition => ({
        name, description: name, parameters: { type: 'object', properties: {} }, timeout: 1_000,
        execution: { readOnly }, annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly },
        execute: async () => { executed.push(name); return { success: true, output: `${name} ran` } },
    })

    async function run(calls: string[], answer?: { approved: boolean; reason?: string }) {
        const asked: string[][] = []
        unsubscribe = getEventBus().on('hitl:request', (event) => {
            const request = event as { toolCalls: Array<{ function: { name: string } }>; resolve: (result: unknown) => void }
            asked.push(request.toolCalls.map((call) => call.function.name))
            request.resolve(answer)
        })
        const requests: ChatMessage[][] = []
        const streamComplete = (request: CompletionRequest) => (async function* (): AsyncIterable<StreamChunk> {
            requests.push([...request.messages])
            if (requests.length > 1) yield { content: 'ok', done: true }
            else yield { toolCalls: calls.map((name) => ({ id: name, type: 'function' as const, function: { name, arguments: '{}' } })), done: true }
        })()
        await new AgentExecutor({
            gateway: { streamComplete } as unknown as LLMGateway,
            tools: [tool('read', true), tool('write', false), tool('remove', false)],
            conversationId: 'approvals', broadcast: vi.fn(), model: 'test', hitl: true, saveMessages: false, emitEvents: false,
        }).run([{ role: 'user', content: 'go' }])
        const next = requests[1].slice(2)
        return { asked, results: Object.fromEntries(next.filter(({ role }) => role === 'tool').map(({ toolCallId, content }) => [toolCallId, content])), last: next.at(-1)! }
    }

    test('Read Only blocks only the calls that change something, and does not blame the user', async () => {
        mode.current = 'read-only'
        const { asked, results, last } = await run(['read', 'write'])
        expect(executed).toEqual(['read'])
        expect(asked).toEqual([])
        expect(results.read).toBe('read ran')
        expect(results.write).toMatch(/^\[BLOCKED\] Not run\. This chat is in Read Only mode/)
        expect(results.write).not.toMatch(/user rejected/i)
        expect(last.role).toBe('tool')
    })

    test('says so when Read Only blocks every call', async () => {
        mode.current = 'read-only'
        const { results, last } = await run(['write', 'remove'])
        expect(executed).toEqual([])
        expect(Object.values(results).every((result) => String(result).startsWith('[BLOCKED]'))).toBe(true)
        expect(last.role).toBe('tool')
    })

    test('a denial still lets the reads of the round run, and stops its other changes', async () => {
        const { asked, results, last } = await run(['read', 'remove'], { approved: false, reason: 'keep the file' })
        expect(asked).toEqual([['remove']])
        expect(executed).toEqual(['read'])
        expect(results.read).toBe('read ran')
        expect(results.remove).toBe('[DENIED] User rejected this tool call. Reason: "keep the file"')
        expect(last).toMatchObject({ role: 'user', content: expect.stringContaining('keep the file') })
    })

    test('approved calls all run in order', async () => {
        const { results } = await run(['read', 'write', 'remove'], { approved: true })
        expect(executed).toEqual(['read', 'write', 'remove'])
        expect(Object.keys(results)).toEqual(['read', 'write', 'remove'])
    })
})
