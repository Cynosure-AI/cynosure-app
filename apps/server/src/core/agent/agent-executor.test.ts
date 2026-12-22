import { describe, expect, test, vi } from 'vitest'
import { AgentExecutor, MaxToolRoundsExceededError } from './agent-executor.js'
import type { LLMGateway } from '../gateway/gateway.js'
import { IncompleteModelResponseError, type ChatMessage, type CompletionRequest, type StreamChunk, type ToolDefinition } from '../gateway/providers/base.provider.js'
import { getEventBus } from '../telemetry/event-bus.js'
import type { ChatEventDraft } from '@shared/types'

vi.mock('../chat/permission-mode.js', () => ({ getPermissionMode: () => 'ask' }))

describe('AgentExecutor cancellation', () => {
  test('passes cancellation to an in-flight tool and stops before another model round', async () => {
    let toolSignal: AbortSignal | undefined
    let markToolStarted: (() => void) | undefined
    const toolStarted = new Promise<void>((resolve) => { markToolStarted = resolve })

    const tool: ToolDefinition = {
      name: 'slow_tool',
      description: 'Waits until cancelled',
      parameters: { type: 'object', properties: {} },
      timeout: 60_000,
      execute: async (_params, signal) => {
        toolSignal = signal
        markToolStarted?.()
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
        return { success: true, output: 'unexpected' }
      },
    }
    const laterTool = vi.fn(async () => ({ success: true, output: 'must not run' }))
    const secondTool: ToolDefinition = {
      name: 'later_tool',
      description: 'Must remain behind the cancellation gate',
      parameters: { type: 'object', properties: {} },
      timeout: 60_000,
      execution: { readOnly: true },
      execute: laterTool,
    }

    const streamComplete = vi.fn(() => (async function* (): AsyncIterable<StreamChunk> {
      yield {
        toolCalls: [
          { id: 'call-1', type: 'function', function: { name: 'slow_tool', arguments: '{}' } },
          { id: 'call-2', type: 'function', function: { name: 'later_tool', arguments: '{}' } },
        ],
        done: true,
      }
    })())
    const controller = new AbortController()
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [tool, secondTool],
      conversationId: 'conversation-1',
      broadcast: vi.fn(),
      model: 'test-model',
      signal: controller.signal,
      saveMessages: false,
      emitEvents: false,
    })

    const run = executor.run([{ role: 'user', content: 'start' }])
    await toolStarted
    controller.abort()

    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    expect(toolSignal?.aborted).toBe(true)
    expect(laterTool).not.toHaveBeenCalled()
    expect(streamComplete).toHaveBeenCalledTimes(1)
  })
})

describe('AgentExecutor interrupted replies', () => {
  function streamingExecutor(rounds: Array<(signal?: AbortSignal) => AsyncIterable<StreamChunk>>) {
    let round = 0
    const controller = new AbortController()
    const streamComplete = vi.fn((request: { signal?: AbortSignal }) => rounds[round++](request.signal))
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [{
        name: 'lookup', description: 'looks up', parameters: { type: 'object', properties: {} }, timeout: 1_000,
        execute: async () => ({ success: true, output: 'found' }),
      }],
      conversationId: 'conversation-1',
      broadcast: vi.fn(),
      model: 'test-model',
      signal: controller.signal,
      saveMessages: false,
      emitEvents: false,
    })
    return { executor, controller }
  }

  function untilAborted(signal?: AbortSignal): Promise<never> {
    return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }))
  }

  test('keeps the text that was streaming when the run is stopped', async () => {
    let streamed: (() => void) | undefined
    const textStreamed = new Promise<void>((resolve) => { streamed = resolve })
    const { executor, controller } = streamingExecutor([
      async function* (signal) {
        yield { content: 'Partial ', done: false }
        yield { content: 'answer', thinking: 'reasoning', done: false }
        streamed?.()
        await untilAborted(signal)
      },
    ])

    const run = executor.run([{ role: 'user', content: 'start' }])
    await textStreamed
    controller.abort()

    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    expect(executor.interruptedReply()).toEqual({ content: 'Partial answer', thinking: 'reasoning', images: [] })
  })

  test('keeps the reasoning when the run is stopped before any text', async () => {
    let streamed: (() => void) | undefined
    const reasoningStreamed = new Promise<void>((resolve) => { streamed = resolve })
    const { executor, controller } = streamingExecutor([
      async function* (signal) {
        yield { thinking: 'Still weighing the layout', done: false }
        streamed?.()
        await untilAborted(signal)
      },
    ])

    const run = executor.run([{ role: 'user', content: 'start' }])
    await reasoningStreamed
    controller.abort()

    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    expect(executor.interruptedReply()).toEqual({ content: '', thinking: 'Still weighing the layout', images: [] })
  })

  test('does not report an earlier completed round as interrupted', async () => {
    let toolRoundDone: (() => void) | undefined
    const secondRoundStarted = new Promise<void>((resolve) => { toolRoundDone = resolve })
    const { executor, controller } = streamingExecutor([
      async function* () {
        yield { content: 'Let me check.', done: false }
        yield { toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'lookup', arguments: '{}' } }], done: true }
      },
      async function* (signal) {
        toolRoundDone?.()
        await untilAborted(signal)
      },
    ])

    const run = executor.run([{ role: 'user', content: 'start' }])
    await secondRoundStarted
    controller.abort()

    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    // The first round's text was saved with its tool call; the second round produced nothing yet.
    expect(executor.interruptedReply()).toBeNull()
  })
})

describe('AgentExecutor tool result normalization', () => {
  test('sends a failed tool error to the model when output is empty', async () => {
    let round = 0
    const streamComplete = vi.fn((request: { messages: Array<{ role: string; content: unknown }> }) => (async function* (): AsyncIterable<StreamChunk> {
      if (round++ === 0) {
        yield {
          toolCalls: [{ id: 'failed-call', type: 'function', function: { name: 'failing_tool', arguments: '{}' } }],
          done: true,
        }
        return
      }
      expect(request.messages.at(-1)).toMatchObject({
        role: 'tool',
        content: 'Error: delegated operation failed',
      })
      yield { content: 'failure explained', done: true }
    })())
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [{
        name: 'failing_tool', description: 'fails', parameters: { type: 'object', properties: {} }, timeout: 1_000,
        execute: async () => ({ success: false, output: '', error: 'delegated operation failed' }),
      }],
      conversationId: 'tool-error', broadcast: vi.fn(), model: 'test',
      saveMessages: false, emitEvents: false,
    })

    await expect(executor.run([{ role: 'user', content: 'run it' }])).resolves.toMatchObject({ content: 'failure explained' })
  })
})

describe('AgentExecutor steering', () => {
  test('discards an in-flight model response and restarts with the steering message', async () => {
    let firstChunk!: () => void
    const chunkSeen = new Promise<void>((resolve) => { firstChunk = resolve })
    let call = 0
    const streamComplete = vi.fn((request: { messages: Array<{ role: string; content: unknown }>; signal?: AbortSignal }) => (async function* (): AsyncIterable<StreamChunk> {
      call++
      if (call === 1) {
        yield { content: 'discard me', done: false }
        firstChunk()
        await new Promise<void>((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => reject(request.signal?.reason), { once: true })
        })
        return
      }
      expect(request.messages.at(-1)).toMatchObject({ role: 'user', content: 'change direction' })
      yield { content: 'steered answer', done: true }
    })())
    const broadcast = vi.fn()
    const takeSteeringMessages = vi.fn(async () => [{ role: 'user' as const, content: 'change direction' }])
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [], conversationId: 'steering', broadcast, model: 'test',
      saveMessages: false, emitEvents: false, takeSteeringMessages,
    })

    const run = executor.run([{ role: 'user', content: 'start' }])
    await chunkSeen
    executor.requestSteering()

    await expect(run).resolves.toMatchObject({ content: 'steered answer' })
    expect(streamComplete).toHaveBeenCalledTimes(2)
    expect(broadcast).toHaveBeenCalledWith('chat:event', expect.objectContaining({
      conversationId: 'steering', payload: expect.objectContaining({ type: 'stream-discard', scope: 'main' }),
    }))
  })

  test('finishes the in-flight tool, skips later tools, then applies steering', async () => {
    let toolStarted!: () => void
    let finishTool!: () => void
    const started = new Promise<void>((resolve) => { toolStarted = resolve })
    const release = new Promise<void>((resolve) => { finishTool = resolve })
    const firstTool = vi.fn(async () => {
      toolStarted()
      await release
      return { success: true, output: 'first complete' }
    })
    const secondTool = vi.fn(async () => ({ success: true, output: 'must not execute' }))
    let call = 0
    const streamComplete = vi.fn(() => (async function* (): AsyncIterable<StreamChunk> {
      if (call++ === 0) {
        yield { toolCalls: [
          { id: 'one', type: 'function', function: { name: 'one', arguments: '{}' } },
          { id: 'two', type: 'function', function: { name: 'two', arguments: '{}' } },
        ], done: true }
        return
      }
      yield { content: 'changed', done: true }
    })())
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [
        { name: 'one', description: 'one', parameters: { type: 'object', properties: {} }, timeout: 1_000, execute: firstTool },
        { name: 'two', description: 'two', parameters: { type: 'object', properties: {} }, timeout: 1_000, execute: secondTool },
      ],
      conversationId: 'tool-steering', broadcast: vi.fn(), model: 'test',
      saveMessages: false, emitEvents: false,
      takeSteeringMessages: async () => [{ role: 'user', content: 'stop after this tool' }],
    })

    const run = executor.run([{ role: 'user', content: 'start' }])
    await started
    executor.requestSteering()
    finishTool()

    await expect(run).resolves.toMatchObject({ content: 'changed' })
    expect(firstTool).toHaveBeenCalledOnce()
    expect(secondTool).not.toHaveBeenCalled()
  })
})

describe('AgentExecutor tool-loop safety', () => {
  test('keeps the completed placeholder for a successful empty post-tool response', async () => {
    const tool: ToolDefinition = {
      name: 'check', description: 'check', parameters: { type: 'object', properties: {} }, timeout: 1_000,
      execute: async () => ({ success: true, output: 'no notification needed' }),
    }
    let call = 0
    const streamComplete = vi.fn(() => (async function* (): AsyncIterable<StreamChunk> {
      if (call++ === 0) {
        yield { toolCalls: [{ id: 'check-1', type: 'function', function: { name: 'check', arguments: '{}' } }], done: true }
        return
      }
      yield { done: true }
    })())
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [tool], conversationId: 'empty-success', broadcast: vi.fn(), model: 'test',
      saveMessages: false, emitEvents: false,
    })

    const result = await executor.run([{ role: 'user', content: 'check quietly' }])

    expect(result.content).toBe('(completed)')
  })

  test('retries an interrupted post-tool model round without repeating the tool', async () => {
    const execute = vi.fn(async () => ({ success: true, output: 'tool result' }))
    const tool: ToolDefinition = {
      name: 'lookup', description: 'lookup', parameters: { type: 'object', properties: {} }, timeout: 1_000,
      execute,
    }
    let call = 0
    const streamComplete = vi.fn(() => (async function* (): AsyncIterable<StreamChunk> {
      call++
      if (call === 1) {
        yield { toolCalls: [{ id: 'lookup-1', type: 'function', function: { name: 'lookup', arguments: '{}' } }], done: true }
        return
      }
      if (call === 2) {
        yield { content: 'partial response', done: false }
        throw new Error('Upstream idle timeout exceeded')
      }
      yield { content: 'finished after retry', done: true }
    })())
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [tool], conversationId: 'retry-round', broadcast: vi.fn(), model: 'test',
      saveMessages: false, emitEvents: false,
    })

    const result = await executor.run([{ role: 'user', content: 'go' }])

    expect(result.content).toBe('finished after retry')
    expect(execute).toHaveBeenCalledTimes(1)
    expect(streamComplete).toHaveBeenCalledTimes(3)
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })

  test('retries an interrupted first round, clearing what it had streamed', async () => {
    let call = 0
    const streamComplete = vi.fn(() => (async function* (): AsyncIterable<StreamChunk> {
      call++
      if (call === 1) {
        yield { content: 'partial', done: false }
        throw new Error('Upstream idle timeout exceeded')
      }
      yield { content: 'complete answer', done: true }
    })())
    const broadcast = vi.fn()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [], conversationId: 'retry-first', broadcast, model: 'test',
      saveMessages: false, emitEvents: false,
    })

    const result = await executor.run([{ role: 'user', content: 'go' }])

    expect(result.content).toBe('complete answer')
    expect(streamComplete).toHaveBeenCalledTimes(2)
    const types = broadcast.mock.calls.map(([, draft]) => (draft as { payload: { type: string } }).payload.type)
    // One stream: the partial text is reset before the retry, and the stream ends once.
    expect(types.filter(type => type === 'stream-start')).toHaveLength(1)
    expect(types.indexOf('stream-reset')).toBeGreaterThan(types.indexOf('content-delta'))
    expect(types.filter(type => type === 'stream-end')).toHaveLength(1)
    warn.mockRestore()
  })

  test('announces an image the model has started on before it arrives', async () => {
    const streamComplete = vi.fn(() => (async function* (): AsyncIterable<StreamChunk> {
      yield { imagePending: true, done: false }
      yield { content: 'Painted it.', done: true }
    })())
    const broadcast = vi.fn()
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [], conversationId: 'pending-image', broadcast, model: 'test',
      saveMessages: false, emitEvents: false,
    })

    await executor.run([{ role: 'user', content: 'paint a cat' }])

    const payloads = broadcast.mock.calls.map(([, draft]) => (draft as { payload: { type: string } }).payload)
    expect(payloads).toContainEqual(expect.objectContaining({ type: 'media-pending', scope: 'main', media: { kind: 'image' } }))
  })

  test('fails after repeated post-tool stream interruption instead of completing', async () => {
    const execute = vi.fn(async () => ({ success: true, output: 'tool result' }))
    const tool: ToolDefinition = {
      name: 'lookup', description: 'lookup', parameters: { type: 'object', properties: {} }, timeout: 1_000,
      execute,
    }
    let call = 0
    const streamComplete = vi.fn(() => (async function* (): AsyncIterable<StreamChunk> {
      if (call++ === 0) {
        yield { toolCalls: [{ id: 'lookup-1', type: 'function', function: { name: 'lookup', arguments: '{}' } }], done: true }
        return
      }
      throw new Error('Upstream idle timeout exceeded')
    })())
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [tool], conversationId: 'failed-retry', broadcast: vi.fn(), model: 'test',
      saveMessages: false, emitEvents: false,
    })

    await expect(executor.run([{ role: 'user', content: 'go' }]))
      .rejects.toThrow('Upstream idle timeout exceeded')
    expect(execute).toHaveBeenCalledTimes(1)
    expect(streamComplete).toHaveBeenCalledTimes(3)
    warn.mockRestore()
  })

  test('does not retry a deterministic incomplete provider response', async () => {
    const execute = vi.fn(async () => ({ success: true, output: 'tool result' }))
    const tool: ToolDefinition = {
      name: 'lookup', description: 'lookup', parameters: { type: 'object', properties: {} }, timeout: 1_000,
      execute,
    }
    let call = 0
    const streamComplete = vi.fn(() => (async function* (): AsyncIterable<StreamChunk> {
      if (call++ === 0) {
        yield { toolCalls: [{ id: 'lookup-1', type: 'function', function: { name: 'lookup', arguments: '{}' } }], done: true }
        return
      }
      throw new IncompleteModelResponseError('max_tokens')
    })())
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [tool], conversationId: 'incomplete', broadcast: vi.fn(), model: 'test',
      saveMessages: false, emitEvents: false,
    })

    await expect(executor.run([{ role: 'user', content: 'go' }]))
      .rejects.toBeInstanceOf(IncompleteModelResponseError)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(streamComplete).toHaveBeenCalledTimes(2)
  })

  test('requests the visible output budget plus the reasoning reserve', async () => {
    const budgets: Array<number | undefined> = []
    const streamComplete = vi.fn((request: { maxTokens?: number }) => {
      budgets.push(request.maxTokens)
      return (async function* (): AsyncIterable<StreamChunk> {
        yield { content: 'answer', done: true }
      })()
    })
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [], conversationId: 'output-budget', broadcast: vi.fn(), model: 'test',
      contextWindow: 100_000, reasoningEffort: 'medium',
      saveMessages: false, emitEvents: false,
    })

    await executor.run([{ role: 'user', content: 'go' }])

    // 16,384 visible output + 5,000 medium reasoning reserve.
    expect(budgets).toEqual([21_384])
  })

  test('retries an initial stream that ends without a terminal event once, then rejects', async () => {
    const streamComplete = vi.fn(() => (async function* (): AsyncIterable<StreamChunk> {
      yield { content: 'partial', done: false }
    })())
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [], conversationId: 'unexpected-eof', broadcast: vi.fn(), model: 'test',
      saveMessages: false, emitEvents: false,
    })

    await expect(executor.run([{ role: 'user', content: 'go' }]))
      .rejects.toThrow('before a terminal completion event')
    expect(streamComplete).toHaveBeenCalledTimes(2)
  })

  test('validates tool arguments before execution', async () => {
    const execute = vi.fn(async () => ({ success: true, output: 'unexpected' }))
    const tool: ToolDefinition = {
      name: 'strict_tool',
      description: 'Requires a value',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { value: { type: 'string' } },
        required: ['value'],
      },
      timeout: 1_000,
      execute,
    }
    let call = 0
    const streamComplete = vi.fn(() => (async function* (): AsyncIterable<StreamChunk> {
      if (call++ === 0) {
        yield { toolCalls: [{ id: 'bad', type: 'function', function: { name: 'strict_tool', arguments: '{"extra":true}' } }], done: true }
      } else {
        yield { content: 'recovered', done: true }
      }
    })())
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [tool], conversationId: 'validation', broadcast: vi.fn(), model: 'test',
      saveMessages: false, emitEvents: false,
    })

    const result = await executor.run([{ role: 'user', content: 'go' }])
    expect(result.content).toBe('recovered')
    expect(execute).not.toHaveBeenCalled()
  })

  test('runs neighbouring read-only calls together and everything else alone, in order', async () => {
    const events: string[] = []
    const makeRead = (name: string): ToolDefinition => ({
      name, description: name, parameters: { type: 'object', properties: {} }, timeout: 1_000,
      execution: { readOnly: true },
      execute: async () => {
        events.push(`${name}:start`)
        await new Promise((resolve) => setTimeout(resolve, 5))
        events.push(`${name}:end`)
        return { success: true, output: name }
      },
    })
    const write: ToolDefinition = {
      name: 'write', description: 'write', parameters: { type: 'object', properties: {} }, timeout: 1_000,
      execution: { readOnly: false },
      execute: async () => { events.push('write:start'); return { success: true, output: 'written' } },
    }
    let call = 0
    const streamComplete = vi.fn((_request: CompletionRequest) => (async function* (): AsyncIterable<StreamChunk> {
      if (call++ === 0) {
        yield {
          toolCalls: ['read_a', 'read_b', 'write', 'read_c'].map((name) => ({ id: name, type: 'function' as const, function: { name, arguments: '{}' } })),
          done: true,
        }
      } else yield { content: 'done', done: true }
    })())
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [makeRead('read_a'), makeRead('read_b'), makeRead('read_c'), write], conversationId: 'schedule', broadcast: vi.fn(), model: 'test',
      saveMessages: false, emitEvents: false,
    })

    await executor.run([{ role: 'user', content: 'go' }])
    expect(events.slice(0, 2)).toEqual(['read_a:start', 'read_b:start'])
    expect(events.slice(2, 4).sort()).toEqual(['read_a:end', 'read_b:end'])
    expect(events.slice(4)).toEqual(['write:start', 'read_c:start', 'read_c:end'])
    expect(streamComplete.mock.calls[1]?.[0].messages.filter(({ role }) => role === 'tool').map(({ toolCallId }) => toolCallId))
      .toEqual(['read_a', 'read_b', 'write', 'read_c'])
  })

  test('answers with what it has once its time is up, without running more tools', async () => {
    const execute = vi.fn(async () => ({ success: true, output: 'found' }))
    const requests: CompletionRequest[] = []
    const streamComplete = vi.fn((request: CompletionRequest) => {
      requests.push({ ...request, messages: [...request.messages] })
      return (async function* (): AsyncIterable<StreamChunk> {
        if (request.toolChoice?.type === 'none') yield { content: 'This is what I found.', done: true }
        else yield { toolCalls: [{ id: `call-${requests.length}`, type: 'function', function: { name: 'lookup', arguments: '{}' } }], done: true }
      })()
    })
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [{ name: 'lookup', description: 'lookup', parameters: { type: 'object', properties: {} }, timeout: 1_000, execute }],
      conversationId: 'out-of-time', broadcast: vi.fn(), model: 'test', saveMessages: false, emitEvents: false,
      outOfTime: () => execute.mock.calls.length >= 2,
    })

    const result = await executor.run([{ role: 'user', content: 'go' }])

    expect(result).toMatchObject({ content: 'This is what I found.', limitReached: 'time' })
    expect(execute).toHaveBeenCalledTimes(2)
    expect(requests.at(-1)?.messages.at(-1)?.content).toContain('used all its time')
  })

  describe('a request the provider refuses as too long', () => {
    const overflow = () => Object.assign(new Error("This model's maximum context length is 64000 tokens."), { status: 400, code: 'context_length_exceeded' })
    const longChat = (): ChatMessage[] => [
      { role: 'system', content: 'instructions' },
      ...Array.from({ length: 20 }, (_, index): ChatMessage => ({ role: index % 2 ? 'assistant' : 'user', content: `${index}:${'x'.repeat(8_000)}` })),
      { role: 'user', content: 'the current request' },
    ]
    async function run(contextWindow: number | undefined, alwaysTooLong = false) {
      const requests: ChatMessage[][] = []
      const streamComplete = vi.fn((request: CompletionRequest) => (async function* (): AsyncIterable<StreamChunk> {
        requests.push([...request.messages])
        if (alwaysTooLong || requests.length === 1) throw overflow()
        yield { content: 'answer', done: true }
      })())
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const executor = new AgentExecutor({
        gateway: { streamComplete } as unknown as LLMGateway, tools: [], conversationId: 'overflow', broadcast: vi.fn(),
        model: 'test', saveMessages: false, emitEvents: false, contextWindow,
      })
      return { requests, result: executor.run(longChat()) }
    }

    test.each([['known', 100_000], ['unknown', undefined]])('is shortened and sent once more (%s window)', async (_name, contextWindow) => {
      const { requests, result } = await run(contextWindow)
      await expect(result).resolves.toMatchObject({ content: 'answer' })
      expect(requests).toHaveLength(2)
      expect(JSON.stringify(requests[1]).length).toBeLessThan(JSON.stringify(requests[0]).length * 0.8)
      expect(requests[1][0]).toEqual({ role: 'system', content: 'instructions' })
      expect(requests[1].at(-1)?.content).toBe('the current request')
    })

    test('fails with the message of the provider when it is still too long', async () => {
      const { requests, result } = await run(100_000, true)
      await expect(result).rejects.toThrow('maximum context length is 64000')
      expect(requests).toHaveLength(2)
    })
  })

  describe('sub-agent delegations', () => {
    /** Runs one round of `calls`; a delegation stays open until its name is passed to `finish`. */
    function delegationRun(calls: Array<{ id: string; name: string; args?: Record<string, unknown> }>, options: { signal?: AbortSignal } = {}) {
      const events: string[] = []
      const open = new Map<string, () => void>()
      const delegate = (name: string): ToolDefinition => ({
        name, description: name, parameters: { type: 'object', properties: {} }, timeout: 5_000,
        execute: async (params) => {
          const { key } = params as { key: string }
          events.push(`${key}:start`)
          await new Promise<void>((resolve) => open.set(key, resolve))
          events.push(`${key}:end`)
          return { success: true, output: key }
        },
      })
      const ordinary: ToolDefinition = {
        name: 'ordinary', description: 'ordinary', parameters: { type: 'object', properties: {} }, timeout: 1_000,
        execute: async () => { events.push('ordinary'); return { success: true, output: 'ordinary' } },
      }
      const requests: CompletionRequest[] = []
      const streamComplete = vi.fn((request: CompletionRequest) => {
        requests.push({ ...request, messages: [...request.messages] })
        return (async function* (): AsyncIterable<StreamChunk> {
          if (requests.length === 1) {
            yield { toolCalls: calls.map(({ id, name, args }) => ({ id, type: 'function' as const,
              function: { name, arguments: JSON.stringify({ key: id, ...args }) } })), done: true }
          } else yield { content: 'done', done: true }
        })()
      })
      const executor = new AgentExecutor({
        gateway: { streamComplete } as unknown as LLMGateway,
        tools: [delegate('spawn_subagent'), delegate('continue_subagent'), ordinary],
        conversationId: 'delegations', broadcast: vi.fn(), model: 'test',
        saveMessages: false, emitEvents: true, signal: options.signal,
      })
      const published: string[][] = []
      const unsubscribe = getEventBus().on('chat:event', (...args: unknown[]) => {
        const { conversationId, payload } = args[0] as ChatEventDraft
        if (conversationId === 'delegations' && payload.type === 'tool-results') published.push(payload.items.map((item) => item.callId))
      })
      const result = executor.run([{ role: 'user', content: 'go' }]).finally(unsubscribe)
      const finish = async (key: string) => {
        await vi.waitFor(() => expect(open.has(key)).toBe(true))
        open.get(key)!()
        await vi.waitFor(() => expect(events).toContain(`${key}:end`))
      }
      return { events, published, requests, result, finish, executor }
    }

    test('run at the same time, report as they return, and reach the model in call order', async () => {
      const run = delegationRun([
        { id: 'a', name: 'spawn_subagent' }, { id: 'b', name: 'spawn_subagent' }, { id: 'c', name: 'ordinary' },
      ])
      await vi.waitFor(() => expect(run.events).toEqual(['a:start', 'b:start']))

      await run.finish('b')
      await vi.waitFor(() => expect(run.published).toEqual([['b']]))
      expect(run.events).not.toContain('ordinary')

      await run.finish('a')
      await run.result
      expect(run.events).toEqual(['a:start', 'b:start', 'b:end', 'a:end', 'ordinary'])
      expect(run.published).toEqual([['b'], ['a'], ['c']])
      expect(run.requests[1].messages.filter(({ role }) => role === 'tool').map(({ toolCallId }) => toolCallId)).toEqual(['a', 'b', 'c'])
    })

    test('continue the same session one after another', async () => {
      const run = delegationRun([
        { id: 'a', name: 'continue_subagent', args: { invocationId: 'session-1' } },
        { id: 'b', name: 'continue_subagent', args: { invocationId: 'session-2' } },
        { id: 'c', name: 'continue_subagent', args: { invocationId: 'session-1' } },
      ])
      await vi.waitFor(() => expect(run.events).toEqual(['a:start', 'b:start']))
      await run.finish('b')
      await run.finish('a')
      await run.finish('c')
      await run.result
      expect(run.events).toEqual(['a:start', 'b:start', 'b:end', 'a:end', 'c:start', 'c:end'])
    })

    test('Stop ends every running delegation and starts nothing after them', async () => {
      const controller = new AbortController()
      const run = delegationRun([
        { id: 'a', name: 'spawn_subagent' }, { id: 'b', name: 'spawn_subagent' }, { id: 'c', name: 'ordinary' },
      ], { signal: controller.signal })
      const rejected = expect(run.result).rejects.toThrow()
      await vi.waitFor(() => expect(run.events).toEqual(['a:start', 'b:start']))
      controller.abort(new DOMException('Cancelled', 'AbortError'))
      await rejected
      expect(run.events).toEqual(['a:start', 'b:start'])
      expect(run.requests).toHaveLength(1)
    })
  })

  test('does not promote media returned by a read-only viewer into generated output', async () => {
    const viewer: ToolDefinition = {
      name: 'view_image', description: 'View an existing image', parameters: { type: 'object', properties: {} }, timeout: 1_000,
      execute: async () => ({ success: true, output: 'Viewed image', images: ['/missing/reference.png'] }),
    }
    const generator: ToolDefinition = {
      name: 'generate_image', description: 'Generate an image', parameters: { type: 'object', properties: {} }, timeout: 1_000,
      execution: { readOnly: false },
      execute: async () => ({ success: true, output: 'Generated image', images: ['/missing/generated.png'] }),
    }
    let call = 0
    const streamComplete = vi.fn(() => (async function* (): AsyncIterable<StreamChunk> {
      if (call++ === 0) {
        yield {
          toolCalls: [viewer, generator].map((tool) => ({
            id: tool.name,
            type: 'function' as const,
            function: { name: tool.name, arguments: '{}' },
          })),
          done: true,
        }
      } else yield { content: 'done', done: true }
    })())
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [viewer, generator], conversationId: 'media-origin', broadcast: vi.fn(), model: 'test',
      saveMessages: false, emitEvents: false,
    })

    const result = await executor.run([{ role: 'user', content: 'go' }])

    expect(result.images).toEqual(['/missing/generated.png'])
    warn.mockRestore()
  })

  test('throws a distinct error when tool rounds are exhausted', async () => {
    const tool: ToolDefinition = {
      name: 'again', description: 'again', parameters: { type: 'object', properties: {} }, timeout: 1_000,
      execute: async () => ({ success: true, output: 'again' }),
    }
    const streamComplete = vi.fn(() => (async function* (): AsyncIterable<StreamChunk> {
      yield { toolCalls: [{ id: String(Math.random()), type: 'function', function: { name: 'again', arguments: '{}' } }], done: true }
    })())
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [tool], conversationId: 'max-rounds', broadcast: vi.fn(), model: 'test', maxRounds: 1,
      saveMessages: false, emitEvents: false,
    })

    await expect(executor.run([{ role: 'user', content: 'loop' }])).rejects.toBeInstanceOf(MaxToolRoundsExceededError)
  })
})

describe('AgentExecutor loaded tools', () => {
  const tool = (name: string, execute: ToolDefinition['execute'] = async () => ({ success: true, output: '' })): ToolDefinition => ({
    name, description: name, parameters: { type: 'object', properties: {} }, timeout: 1_000, execute,
  })

  async function toolsAfterLoading(loadedToolsAfter?: string): Promise<string[] | undefined> {
    const requests: CompletionRequest[] = []
    const streamComplete = vi.fn((request: CompletionRequest) => {
      requests.push(request)
      return (async function* (): AsyncIterable<StreamChunk> {
        if (requests.length === 1) {
          yield { toolCalls: [{ id: 'load-1', type: 'function', function: { name: 'search', arguments: '{}' } }], done: true }
          return
        }
        yield { content: 'done', done: true }
      })()
    })
    const search = tool('search', async () => ({ success: true, output: 'Loaded', loadedTools: [tool('loaded')], loadedToolsAfter }))
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [tool('routed'), search, tool('planning')],
      conversationId: 'loaded-tools',
      broadcast: vi.fn(),
      model: 'test-model',
      saveMessages: false,
      emitEvents: false,
    })
    await executor.run([{ role: 'user', content: 'load a tool' }])
    return requests[1]?.tools?.map(({ name }) => name)
  }

  test('inserts loaded tools after the named tool', async () => {
    expect(await toolsAfterLoading('search')).toEqual(['routed', 'search', 'loaded', 'planning'])
  })

  test('appends loaded tools without a known position', async () => {
    expect(await toolsAfterLoading()).toEqual(['routed', 'search', 'planning', 'loaded'])
    expect(await toolsAfterLoading('missing')).toEqual(['routed', 'search', 'planning', 'loaded'])
  })
})

describe('AgentExecutor context usage', () => {
  test('reports the next request input from the provider prompt size, without replayed thinking', async () => {
    const tool: ToolDefinition = {
      name: 'lookup',
      description: 'Returns data',
      parameters: { type: 'object', properties: {} },
      timeout: 1_000,
      execute: async () => ({ success: true, output: 'x'.repeat(400) }),
    }
    const streamComplete = vi.fn(() => (async function* (): AsyncIterable<StreamChunk> {
      if (streamComplete.mock.calls.length === 1) {
        yield {
          thinking: 'long reasoning',
          toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'lookup', arguments: '{}' } }],
          usage: { promptTokens: 10_000, completionTokens: 5_000, totalTokens: 15_000 },
          done: true,
        }
      } else {
        yield {
          thinking: 'more reasoning',
          content: 'done',
          usage: { promptTokens: 10_150, completionTokens: 3_000, totalTokens: 13_150 },
          done: true,
        }
      }
    })())
    const executor = new AgentExecutor({
      gateway: { streamComplete } as unknown as LLMGateway,
      tools: [tool],
      conversationId: 'conversation-1',
      broadcast: vi.fn(),
      model: 'test-model',
      saveMessages: false,
      emitEvents: false,
    })

    const result = await executor.run([{ role: 'user', content: 'start' }])

    // Last prompt plus the visible reply the next request appends (1 text token + 20 framing).
    expect(result.contextTokens).toBe(10_171)
  })
})
