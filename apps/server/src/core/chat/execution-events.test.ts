import { afterEach, describe, expect, test, vi } from 'vitest'
import type { ChatEventDraft } from '@shared/types'
import { getEventBus } from '../telemetry/event-bus.js'
import { executionScope, publishExecutionFailure, publishExecutionStep, publishToolCalls, publishToolResults } from './execution-events.js'

function captureEvents(): () => ChatEventDraft[] {
  const emit = vi.spyOn(getEventBus(), 'emit')
  return () => emit.mock.calls.filter(([event]) => event === 'chat:event').map(([, draft]) => draft as ChatEventDraft)
}

describe('execution events', () => {
  afterEach(() => { vi.restoreAllMocks() })

  test('belong to the root execution and name the sub-agent invocation', () => {
    const scope = executionScope('c1', 'stream-1', { executionId: 'exec1', maCodename: 'helper', maAgentName: 'Helper', maInvocationId: 'child' })
    expect(scope).toEqual({ conversationId: 'c1', executionId: 'exec1', maCodename: 'helper', maAgentName: 'Helper', maInvocationId: 'child' })
    expect(executionScope('c1', 'stream-1')).toMatchObject({ conversationId: 'c1', executionId: 'stream-1' })
  })

  test('link delegated tool results to calls by stable IDs', () => {
    const events = captureEvents()
    const scope = executionScope('c1', 'stream-1', { executionId: 'exec1', maInvocationId: 'parent' })
    publishToolCalls(scope, 'task1', 2, [{ id: 'call1', name: 'spawn_subagent', arguments: '{"invocationId":"child"}' }])
    publishToolResults(scope, 'task1', 2, [{ toolCallId: 'call1', name: 'spawn_subagent', success: true, output: 'done', structuredContent: { invocationId: 'child' } }])
    const [calls, results] = events().map((event) => event.payload)
    expect(events()[0]).toMatchObject({ conversationId: 'c1', executionId: 'exec1' })
    expect(calls).toMatchObject({ type: 'tool-calls', items: [{ callId: 'call1', invocationId: 'child', parentInvocationId: 'parent' }] })
    expect(results).toMatchObject({ type: 'tool-results', items: [{ callId: 'call1', invocationId: 'child', success: true,
      content: [{ type: 'text', text: 'done' }, { type: 'structured', value: { invocationId: 'child' } }] }] })
  })

  test('record steps and the end of a run with its task identity', () => {
    const events = captureEvents()
    const scope = executionScope('c1', 'exec1', { maInvocationId: 'child' })
    publishExecutionStep(scope, { taskId: 'task1', iteration: 2, status: 'executing' })
    publishExecutionFailure(scope, 'Cancelled', 'task1')
    publishExecutionFailure(scope, 'boom')
    const [step, cancelled, failed] = events().map((event) => event.payload)
    expect(step).toMatchObject({ type: 'execution-step', taskId: 'task1', iteration: 2, invocationId: 'child' })
    expect(cancelled).toMatchObject({ type: 'transcript-item', item: { type: 'execution-marker', taskId: 'task1', status: 'cancelled' } })
    expect(failed).toMatchObject({ type: 'transcript-item', item: { type: 'execution-marker', status: 'failed', detail: 'boom' } })
  })
})
