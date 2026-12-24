import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { UserQuestion } from '@shared/types'
import type { ApprovalResult } from '../../agent/hitl-gate.js'
import { AgentExecutor } from '../../agent/agent-executor.js'
import { WorkTimeout } from '../../agent/work-timeout.js'
import type { LLMGateway } from '../../gateway/gateway.js'
import type { ChatMessage, CompletionRequest, StreamChunk } from '../../gateway/providers/base.provider.js'
import { getEventBus } from '../../telemetry/event-bus.js'
import { validateToolArguments } from '../tool-argument-validator.js'
import { answerQuestionsByMessage, makeAskUserTool } from './ask-user.js'

vi.mock('../../chat/permission-mode.js', () => ({ getPermissionMode: () => 'read-only' }))
vi.mock('../../../db/database.js', () => ({ getDb: () => ({ prepare: () => ({ get: () => undefined, all: () => [], run: () => {} }) }) }))

interface Request { taskId: string; conversationId: string; toolCalls: { questions: UserQuestion[] }[]; resolve: (answer: ApprovalResult) => void }

const questions: UserQuestion[] = [
    { question: 'Which database?', header: 'Database', options: [{ label: 'Postgres' }, { label: 'SQLite' }] },
    { question: 'What name?' },
]

describe('ask_user', () => {
    let requests: Request[]
    let withdrawn: unknown[]
    beforeEach(() => {
        requests = []
        withdrawn = []
        getEventBus().on('hitl:request', (request) => { requests.push(request as Request) })
        getEventBus().on('hitl:cancel-request', (request) => { withdrawn.push(request) })
    })
    afterEach(() => {
        getEventBus().removeAllListeners()
        vi.useRealTimers()
    })

    const ask = (asked = questions, signal?: AbortSignal) => makeAskUserTool('chat').execute({ questions: asked }, signal)
    const answer = (result: ApprovalResult) => requests[0].resolve(result)

    test('shows the questions and returns each answer with its question', async () => {
        const result = ask()
        expect(requests[0]).toMatchObject({ conversationId: 'chat', toolCalls: [{ questions }] })
        answer({ approved: true, content: { answers: [['SQLite', 'or DuckDB'], []] } })
        expect(await result).toEqual({
            success: true,
            output: 'Question: Which database?\nAnswer: SQLite; or DuckDB\n\nQuestion: What name?\nAnswer: (no answer; use your best judgement)',
        })
    })

    test('takes the option tapped in a channel', async () => {
        const result = ask([questions[0]])
        answer({ approved: true, content: { option: 1 } })
        expect((await result).output).toBe('Question: Which database?\nAnswer: SQLite')
    })

    test.each<[string, ApprovalResult]>([
        ['a skip', { approved: false }],
        ['no content', { approved: true }],
        ['malformed answers', { approved: true, content: { answers: ['SQLite', [1, ' ']] } }],
        ['an unknown option', { approved: true, content: { option: 9 } }],
    ])('continues without an answer after %s', async (_label, result) => {
        const asked = ask()
        answer(result)
        expect((await asked).output).toContain('skipped the questions')
    })

    test('a message in the same conversation answers the question', async () => {
        const result = ask()
        answerQuestionsByMessage('other')
        expect(withdrawn).toEqual([])
        answerQuestionsByMessage('chat')
        expect((await result).output).toContain('replied with a message')
        expect(withdrawn).toEqual([{ taskId: requests[0].taskId, conversationId: 'chat' }])
        answerQuestionsByMessage('chat')
        expect(withdrawn).toHaveLength(1)
    })

    test('a Stop withdraws the question', async () => {
        const controller = new AbortController()
        const result = ask(questions, controller.signal)
        controller.abort()
        await expect(result).rejects.toMatchObject({ name: 'AbortError' })
        expect(withdrawn).toHaveLength(1)
        await expect(ask(questions, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
        expect(requests).toHaveLength(1)
    })

    test('waiting does not use up the time limit', async () => {
        vi.useFakeTimers()
        const tool = makeAskUserTool('chat')
        const limit = new WorkTimeout(tool.timeout)
        const result = limit.run(() => tool.execute({ questions }, limit.signal))
        await vi.advanceTimersByTimeAsync(60 * 60_000)
        expect(limit.signal.aborted).toBe(false)
        answer({ approved: true, content: { answers: [['SQLite']] } })
        expect((await result).output).toContain('SQLite')
        limit.clear()
    })

    test('accepts one to four questions with at least two options each', () => {
        const valid = (value: unknown) => validateToolArguments({ questions: value }, makeAskUserTool('chat').parameters).valid
        expect(valid(questions)).toBe(true)
        expect(valid([])).toBe(false)
        expect(valid(Array(5).fill({ question: 'Which?' }))).toBe(false)
        expect(valid([{ question: 'Which?', options: [{ label: 'Only one' }] }])).toBe(false)
    })

    test('an agent run asks without an approval, also in Read Only, and continues with the answer', async () => {
        const sent: ChatMessage[][] = []
        const streamComplete = (request: CompletionRequest) => (async function* (): AsyncIterable<StreamChunk> {
            sent.push([...request.messages])
            if (sent.length > 1) yield { content: 'Using SQLite', done: true }
            else yield { toolCalls: [{ id: 'ask', type: 'function' as const, function: { name: 'ask_user', arguments: JSON.stringify({ questions }) } }], done: true }
        })()
        const run = new AgentExecutor({
            gateway: { streamComplete } as unknown as LLMGateway, tools: [makeAskUserTool('chat')],
            conversationId: 'chat', broadcast: vi.fn(), model: 'test', hitl: true, saveMessages: false, emitEvents: false,
        }).run([{ role: 'user', content: 'Set up a database' }])
        await vi.waitFor(() => expect(requests).toHaveLength(1))
        expect(requests[0].toolCalls[0].questions).toEqual(questions)
        answer({ approved: true, content: { answers: [['SQLite']] } })
        expect((await run).content).toBe('Using SQLite')
        expect(sent[1].at(-1)).toMatchObject({ role: 'tool', toolCallId: 'ask', content: expect.stringContaining('Answer: SQLite') })
    })
})
