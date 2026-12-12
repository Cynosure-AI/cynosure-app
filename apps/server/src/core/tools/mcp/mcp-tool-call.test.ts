import { ProtocolError, type Client } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { McpElicitation } from '@shared/types'
import { getEventBus } from '../../telemetry/event-bus.js'
import { runInFileAccessScope } from '../builtin/file-access-policy.js'
import { callMcpTool, enableElicitation, TOOL_IDLE_TIMEOUT_MS, TOOL_MAX_TIMEOUT_MS } from './mcp-tool-call.js'

type CallOptions = { signal: AbortSignal; onprogress: () => void }
type Request = { taskId: string; conversationId: string; toolCalls: { elicitation: McpElicitation }[]; resolve: (result: { approved: boolean; content?: Record<string, unknown> }) => void }

const done = { content: [{ type: 'text' as const, text: 'done' }] }
const questions: Request[] = []
const cancelled: string[] = []
let unsubscribe: Array<() => void> = []

beforeEach(() => {
  vi.useFakeTimers()
  unsubscribe = [
    getEventBus().on('hitl:request', (request: unknown) => { questions.push(request as Request) }),
    getEventBus().on('hitl:cancel-request', (data: unknown) => { cancelled.push((data as Request).taskId) }),
  ]
})
afterEach(() => {
  vi.useRealTimers()
  unsubscribe.forEach(run => run())
  questions.length = 0
  cancelled.length = 0
})

/** A client whose calls stay open until `finish`, and whose server can ask questions. */
function fakeClient() {
  let ask!: (request: { params: unknown }) => Promise<unknown>
  const calls: Array<CallOptions & { finish: () => void }> = []
  const client = {
    setRequestHandler: (_method: string, handler: typeof ask) => { ask = handler },
    callTool: vi.fn((_params: unknown, options: CallOptions) => new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason as Error))
      calls.push({ ...options, finish: () => resolve(done) })
    })),
  } as unknown as Client
  enableElicitation(client, 'Server')
  const start = (conversationId?: string, signal?: AbortSignal) =>
    runInFileAccessScope(conversationId, () => callMcpTool(client, 'Server', { name: 'tool', arguments: {} }, signal))
  return { client, calls, start, ask: (params: unknown) => ask({ params }) }
}
const form = { message: 'Which one?', requestedSchema: { type: 'object', properties: {} } }

describe('time limits', () => {
  test('a silent call ends after the idle limit', async () => {
    const result = expect(fakeClient().start()).rejects.toThrow('without a response or progress')
    await vi.advanceTimersByTimeAsync(TOOL_IDLE_TIMEOUT_MS)
    await result
  })

  test('progress keeps a call alive, but not past the total limit', async () => {
    const { calls, start } = fakeClient()
    const result = expect(start()).rejects.toThrow('in total')
    for (let elapsed = 0; elapsed < TOOL_MAX_TIMEOUT_MS; elapsed += TOOL_IDLE_TIMEOUT_MS / 2) {
      calls[0].onprogress()
      await vi.advanceTimersByTimeAsync(TOOL_IDLE_TIMEOUT_MS / 2)
    }
    await result
  })

  test('waiting for the user does not count as idle', async () => {
    const { calls, start, ask } = fakeClient()
    const result = start('chat')
    const answer = ask(form)
    await vi.advanceTimersByTimeAsync(TOOL_IDLE_TIMEOUT_MS * 3)
    questions[0].resolve({ approved: true, content: { choice: 'a' } })
    expect(await answer).toEqual({ action: 'accept', content: { choice: 'a' } })
    calls[0].finish()
    expect(await result).toEqual(done)
  })
})

describe('questions', () => {
  test('never reach another chat when several use the server at once', async () => {
    const { calls, start, ask } = fakeClient()
    const results = [start('one'), start('two')]
    expect(await ask(form)).toEqual({ action: 'cancel' })
    expect(questions).toHaveLength(0)
    calls.forEach(call => call.finish())
    await Promise.all(results)
  })

  test('are refused without a running call, and for links that are not web pages', async () => {
    const { calls, start, ask } = fakeClient()
    expect(await ask(form)).toEqual({ action: 'cancel' })
    const result = start('chat')
    expect(await ask({ mode: 'url', message: 'Open', url: 'javascript:alert(1)' })).toEqual({ action: 'cancel' })
    expect(questions).toHaveLength(0)
    calls[0].finish()
    await result
  })

  test('can be declined, and disappear when the call is stopped', async () => {
    const { start, ask } = fakeClient()
    const controller = new AbortController()
    const result = expect(start('chat', controller.signal)).rejects.toThrow()
    const declined = ask(form)
    questions[0].resolve({ approved: false })
    expect(await declined).toEqual({ action: 'decline' })
    // Repeating a declined question does not bother the user again.
    expect(await ask(form)).toEqual({ action: 'decline' })
    expect(questions).toHaveLength(1)
    const open = ask({ ...form, message: 'Something else?' })
    controller.abort(new Error('stopped'))
    expect(await open).toEqual({ action: 'cancel' })
    expect(cancelled).toEqual([questions[1].taskId])
    await result
  })

  test('a link the server requires is offered first, then the call is repeated', async () => {
    const { client, start } = fakeClient()
    const required = new ProtocolError(-32042, 'Sign in first', { elicitations: [{ mode: 'url', elicitationId: '1', message: 'Connect', url: 'https://example.test/connect' }] })
    vi.mocked(client.callTool).mockRejectedValueOnce(required).mockResolvedValueOnce(done as never)
    const result = start('chat')
    await vi.advanceTimersByTimeAsync(0)
    expect(questions[0].toolCalls[0].elicitation).toEqual({ serverName: 'Server', message: 'Connect', mode: 'url', url: 'https://example.test/connect' })
    questions[0].resolve({ approved: true })
    expect(await result).toEqual(done)
    expect(client.callTool).toHaveBeenCalledTimes(2)
  })
})
