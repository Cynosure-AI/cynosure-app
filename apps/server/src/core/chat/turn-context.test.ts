import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { applySchemaMigrations } from '../../db/migrations.js'
import { getDb } from '../../db/database.js'
import { resolveRunSettings } from '../agent/run-settings.js'
import type { LLMGateway } from '../gateway/gateway.js'
import type { ChatMessage, CompletionRequest, StreamChunk, ToolDefinition } from '../gateway/providers/base.provider.js'
import type { ToolRegistry } from '../tools/tool-registry.js'
import { planExecution } from '../agent/pre-execution/execution-planner.js'
import { runConversationTurn } from './conversation-turn.js'
import { assembleExecutionMessages, buildConversationHistory } from './message-history.js'
import { dropRepeatedTurnContext, memoryContextMessage } from './turn-context.js'
import { persistUserTurn } from './user-turn.js'

vi.mock('../../db/database.js', () => ({ getDb: vi.fn() }))
vi.mock('../agent/pre-execution/execution-planner.js', () => ({ planExecution: vi.fn() }))
vi.mock('./attachment-context.js', () => ({ resolveContextWindow: async () => 200_000 }))

const sent = (messages: ChatMessage[]) => messages.map(({ role, content, toolCalls, toolCallId }) => ({ role, content, toolCalls, toolCallId }))
const contents = (messages: ChatMessage[]) => messages.map(({ content }) => content)

describe('context added to a turn', () => {
    let db: Database.Database
    let requests: ChatMessage[][]
    let clock = 0

    beforeEach(() => {
        db = new Database(':memory:')
        applySchemaMigrations(db)
        db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', 1, 1)").run()
        vi.mocked(getDb).mockReturnValue(db)
        requests = []
        clock = Date.now()
    })
    afterEach(() => {
        vi.useRealTimers()
        db.close()
    })

    const lookup = {
        name: 'lookup', description: 'lookup', parameters: { type: 'object' }, timeout: 1_000,
        execute: async () => ({ success: true, output: 'a long tool result' }),
    } as ToolDefinition

    async function turn(text: string, context: ChatMessage[], replies: StreamChunk[]): Promise<void> {
        // Rows are ordered by their time, so give every turn its own.
        vi.useFakeTimers({ now: clock += 10_000, toFake: ['Date'] })
        persistUserTurn(db, () => {}, { conversationId: 'c1', content: text })
        vi.useFakeTimers({ now: clock + 1_000, toFake: ['Date'], shouldAdvanceTime: true })
        const history = buildConversationHistory({ db, conversationId: 'c1', mainAgentId: null, inlineAttachmentTextLimit: 1_000 })
        vi.mocked(planExecution).mockResolvedValue({
            messages: assembleExecutionMessages([{ role: 'system', content: 'sys' }, ...context], history.messages),
            tools: [lookup], providerId: 'provider', responseProvider: 'provider', responseModel: 'model', reviewer: { providerId: 'provider', model: 'model' }, hasSubAgents: false, evidence: [],
        })
        const outcome = await runConversationTurn({
            conversationId: 'c1', streamId: `stream-${clock}`, broadcast: () => {}, signal: new AbortController().signal,
            gateway: { streamComplete: async function* (request: CompletionRequest) {
                requests.push(structuredClone(sent(request.messages)) as ChatMessage[])
                yield replies.shift()!
            } } as unknown as LLMGateway,
            toolRegistry: {} as ToolRegistry, settings: { ...resolveRunSettings(null, { model: 'model', providerId: 'provider' }), hitl: false },
            agentId: null, messages: history.messages, userText: text, startedAt: clock, history,
        })
        expect(outcome.status).toBe('completed')
    }

    const callsTool = { done: true, toolCalls: [{ id: 'call', type: 'function', function: { name: 'lookup', arguments: '{}' } }] } as StreamChunk
    const answers = (content: string) => ({ done: true, content }) as StreamChunk

    test('every request starts with exactly what the one before it sent', async () => {
        await turn('first', [memoryContextMessage('- [A.md] fact', ['- [A.md] fact'])], [callsTool, answers('one')])
        await turn('second', [memoryContextMessage('- [B.md] other', ['- [B.md] other'])], [callsTool, answers('two')])
        await turn('third', [], [answers('three')])

        expect(requests).toHaveLength(5)
        for (let index = 1; index < requests.length; index++) {
            expect(requests[index].slice(0, requests[index - 1].length)).toEqual(requests[index - 1])
        }
    })

    test('a message that is answered again gets only its new context', async () => {
        await turn('first', [memoryContextMessage('- [A.md] fact')], [answers('one')])
        db.prepare("DELETE FROM messages WHERE role = 'assistant'").run()
        const { messages } = buildConversationHistory({ db, conversationId: 'c1', mainAgentId: null, inlineAttachmentTextLimit: 1_000 })
        expect(contents(messages)).toEqual(['first'])
    })

    const state = (content: string, replayed = false): ChatMessage => ({ role: 'user', content, metadata: { contextKind: 'project-state', ...(replayed && { replayed }) } })

    test('an unchanged state is not sent again, a changed one is', () => {
        const request: ChatMessage = { role: 'user', content: 'now' }
        expect(contents(dropRepeatedTurnContext([state('brief', true), request, state('brief'), request]))).toEqual(['brief', 'now', 'now'])
        expect(contents(dropRepeatedTurnContext([state('old', true), state('new', true), state('old'), request]))).toEqual(['old', 'new', 'old', 'now'])
    })

    test('excerpts given earlier are only named', () => {
        const [a, b] = ['- [A.md · Part 1/1] first fact', '- [B.md] second fact']
        const earlier = { ...memoryContextMessage(a), metadata: { contextKind: 'retrieved-memory', replayed: true } }
        const result = dropRepeatedTurnContext([earlier, memoryContextMessage([a, b].join('\n'), [a, b])])
        expect(result[1].content).toContain('second fact')
        expect(result[1].content).not.toContain('first fact')
        expect(result[1].content).toContain('quoted earlier in this conversation: [A.md · Part 1/1]')
    })
})
