import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { ChatEvent } from '@shared/types'

const listTools = vi.hoisted(() => vi.fn())
vi.mock('../api/client', () => ({ api: { agent: { listTools } } }))

import { useAgentStore } from './agent-runtime.store'

describe('agent runtime hard-stop latch', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  test('ignores every late event from a stopped generation until an explicit new send', () => {
    const store = useAgentStore()
    store.setActiveViewConversation('conversation')
    store.prepareConversationExecution('conversation')
    store.handleChatExecutionState({
      executionId: 'old-execution',
      conversationId: 'conversation',
      agentId: null,
      state: 'running',
    })
    expect(store.isExecuting).toBe(true)

    store.stopConversationExecution('conversation', ['old-execution'])
    const late = { version: 1 as const, conversationId: 'conversation', executionId: 'old-execution', createdAt: 1 }
    store.handleExecutionEvent({ ...late, sequence: 1, type: 'transcript-item', item: {
      type: 'execution-marker', id: 'late-task:started', executionId: 'old-execution', taskId: 'late-task', status: 'started', createdAt: 1,
    } })
    store.handleExecutionEvent({ ...late, sequence: 2, type: 'execution-step', taskId: 'late-task', iteration: 2, status: 'executing' })
    store.handleChatExecutionState({
      executionId: 'old-execution',
      conversationId: 'conversation',
      agentId: null,
      state: 'running',
    })

    expect(store.isExecuting).toBe(false)
    expect(store.executionSteps).toEqual([])

    store.prepareConversationExecution('conversation')
    expect(store.isExecuting).toBe(true)

    store.reconcileStoppedExecution('conversation', ['old-execution'])
    expect(store.isExecuting).toBe(true)

    // A duplicated terminal event from the old request cannot kill the new,
    // user-authorized generation while it is waiting on the conversation lock.
    store.handleChatExecutionState({
      executionId: 'old-execution',
      conversationId: 'conversation',
      agentId: null,
      state: 'stopped',
    })
    expect(store.isExecuting).toBe(true)

    store.handleChatExecutionState({
      executionId: 'new-execution',
      conversationId: 'conversation',
      agentId: null,
      state: 'running',
    })
    store.handleChatExecutionState({
      executionId: 'new-execution',
      conversationId: 'conversation',
      agentId: null,
      state: 'finished',
    })
    expect(store.isExecuting).toBe(false)
  })

  test('replayed step events deduplicate and tool updates patch the matching round', () => {
    const store = useAgentStore()
    store.setActiveViewConversation('conversation')
    const base = { version: 1 as const, conversationId: 'conversation', executionId: 'task' }
    const step = (sequence: number, iteration: number) => store.handleExecutionEvent({
      ...base, type: 'execution-step', sequence, createdAt: sequence, taskId: 'task',
      iteration, status: 'choosing-tools',
    } as ChatEvent)
    step(10, 1)
    step(20, 2)
    step(10, 1)
    store.handleExecutionEvent({ ...base, type: 'tool-calls', sequence: 11, createdAt: 11,
      items: [{ type: 'tool-call', id: 'call-1', executionId: 'task', taskId: 'task', iteration: 1,
        callId: 'call-1', name: 'lookup', arguments: '{}', createdAt: 11 }],
    } as ChatEvent)
    expect(store.executionSteps).toHaveLength(2)
    expect(store.executionSteps[0].toolCalls?.[0].name).toBe('lookup')
    expect(store.executionSteps[1].toolCalls).toBeUndefined()
  })

  test('tool results keep structured content, which carries artifact cards', () => {
    const store = useAgentStore()
    store.setActiveViewConversation('conversation')
    const base = { version: 1 as const, conversationId: 'conversation', executionId: 'task' }
    store.handleExecutionEvent({ ...base, type: 'execution-step', sequence: 1, createdAt: 1, taskId: 'task',
      iteration: 1, status: 'executing' } as ChatEvent)
    store.handleExecutionEvent({ ...base, type: 'tool-calls', sequence: 1, createdAt: 1,
      items: [{ type: 'tool-call', id: 'call-1', executionId: 'task', taskId: 'task', iteration: 1,
        callId: 'call-1', name: 'artifact_create', arguments: '{}', createdAt: 1 }],
    } as ChatEvent)
    const artifact = { id: 'a1', version: 1, title: 'Weather', type: 'html' }
    store.handleExecutionEvent({ ...base, type: 'tool-results', sequence: 2, createdAt: 2,
      items: [{ type: 'tool-result', id: 'result:call-1', executionId: 'task', taskId: 'task', iteration: 1,
        callId: 'call-1', name: 'artifact_create', success: true, createdAt: 2,
        content: [{ type: 'text', text: 'Created' }, { type: 'structured', value: { artifact } }] }],
    } as ChatEvent)
    expect(store.executionSteps.find((step) => step.results?.length)?.results?.[0].structuredContent).toEqual({ artifact })
  })

  test('adds up results that arrive one by one within a tool round', () => {
    const store = useAgentStore()
    store.setActiveViewConversation('conversation')
    const base = { version: 1 as const, conversationId: 'conversation', executionId: 'task' }
    store.handleExecutionEvent({ ...base, type: 'execution-step', sequence: 1, createdAt: 1, taskId: 'task',
      iteration: 1, status: 'executing' } as ChatEvent)
    const returned = (callId: string, sequence: number, text: string) => store.handleExecutionEvent({
      ...base, type: 'tool-results', sequence, createdAt: sequence,
      items: [{ type: 'tool-result', id: `result:${callId}`, executionId: 'task', taskId: 'task', iteration: 1,
        callId, name: 'spawn_subagent', success: true, createdAt: sequence, content: [{ type: 'text', text }] }],
    } as ChatEvent)
    returned('b', 2, 'B')
    returned('a', 3, 'A')
    returned('a', 4, 'A again')
    expect(store.executionSteps[0].results?.map(({ toolCallId, output }) => [toolCallId, output])).toEqual([['b', 'B'], ['a', 'A again']])
    expect(store.executionSteps[0].resultsAt).toBe(4)
  })

  test('a routing decision reduces to the same visible timeline step', () => {
    const store = useAgentStore()
    store.setActiveViewConversation('conversation')
    store.handleExecutionEvent({
      version: 1, conversationId: 'conversation', executionId: 'execution',
      sequence: 11, createdAt: 11, type: 'execution-step', taskId: 'router-task',
      iteration: 0, status: 'routing-memory',
    })
    store.handleExecutionEvent({
      version: 1, conversationId: 'conversation', executionId: 'execution',
      sequence: 12, createdAt: 12, type: 'routing-decision', taskId: 'router-task',
      phase: 'memory-context', entries: [{ name: 'notes.md', details: { type: 'memory' } }],
    })
    expect(store.executionSteps).toEqual([expect.objectContaining({
      taskId: 'router-task',
      toolCalls: [expect.objectContaining({ name: 'notes.md', arguments: '{"type":"memory"}' })],
    })])
  })
})


test('a stale tool refresh cannot hide a newly installed MCP', async () => {
  setActivePinia(createPinia())
  const store = useAgentStore()
  let resolveOld!: (tools: []) => void
  listTools.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
  const tool = { key: 'mcp:installed::search', name: 'search', executionName: 'search', description: '',
    namespace: { id: 'mcp:installed', label: 'Installed MCP' }, autoApprove: false, parameters: {}, ambiguous: false }
  listTools.mockResolvedValueOnce([tool])
  const old = store.loadTools()
  await store.loadTools()
  resolveOld([])
  await old
  expect(store.availableTools).toEqual([tool])
  store.toggleTool(tool.key)
  expect(store.selectedToolNames).toContain(tool.key)
})
