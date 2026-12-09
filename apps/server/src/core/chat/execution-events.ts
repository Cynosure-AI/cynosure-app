import type { ChatEventDraft, ChatEventPayload, ContentBlock } from '@shared/types'
import { getEventBus } from '../telemetry/event-bus.js'

/**
 * Who an execution event belongs to: the conversation, the execution the web
 * tracks for it, and for a sub-agent the agent and invocation that produced it.
 */
export interface ExecutionScope {
  conversationId: string
  executionId: string
  maCodename?: string
  maAgentName?: string
  maInvocationId?: string
}

/**
 * The scope for events of a run. `eventMeta` is the executor's event metadata:
 * its executionId names the root execution (a sub-agent shares its parent's),
 * and its ma* fields name a sub-agent.
 */
export function executionScope(conversationId: string, fallbackExecutionId: string, eventMeta?: Record<string, unknown>): ExecutionScope {
  return {
    conversationId,
    executionId: str(eventMeta?.executionId) || fallbackExecutionId,
    maCodename: str(eventMeta?.maCodename),
    maAgentName: str(eventMeta?.maAgentName),
    maInvocationId: str(eventMeta?.maInvocationId),
  }
}

/** Publish a chat event on the event bus; the server persists and broadcasts it. */
export function publishExecutionEvent(scope: ExecutionScope, payload: ChatEventPayload): void {
  getEventBus().emit('chat:event', { conversationId: scope.conversationId, executionId: scope.executionId, payload } satisfies ChatEventDraft)
}

export type ExecutionMarkerStatus = 'started' | 'completed' | 'cancelled' | 'failed'

/** Mark where a run's tool loop started or ended. */
export function publishExecutionMarker(scope: ExecutionScope, status: ExecutionMarkerStatus, options: { taskId?: string; detail?: string } = {}): void {
  const createdAt = Date.now()
  publishExecutionEvent(scope, { type: 'transcript-item', item: {
    type: 'execution-marker', id: `${options.taskId || 'task'}:${status}:${createdAt}`, executionId: scope.executionId,
    taskId: options.taskId || undefined, status, createdAt, parentInvocationId: scope.maInvocationId,
    maCodename: scope.maCodename, detail: options.detail,
  } })
}

/** Mark the end of a run that failed or was stopped. */
export function publishExecutionFailure(scope: ExecutionScope, error: string, taskId?: string): void {
  publishExecutionMarker(scope, error === 'Cancelled' ? 'cancelled' : 'failed', { taskId, detail: error })
}

/** Report what a run is doing right now (routing, awaiting approval, executing...). */
export function publishExecutionStep(scope: ExecutionScope, step: { taskId: string; iteration: number; status: string; message?: string }): void {
  publishExecutionEvent(scope, { type: 'execution-step', ...step,
    maCodename: scope.maCodename, maAgentName: scope.maAgentName, invocationId: scope.maInvocationId })
}

export interface ExecutionToolCall { id: string; name: string; arguments: string }

export function publishToolCalls(scope: ExecutionScope, taskId: string, iteration: number, calls: ExecutionToolCall[]): void {
  const createdAt = Date.now()
  publishExecutionEvent(scope, { type: 'tool-calls', items: calls.map((call, index) => {
    const callId = call.id || `${taskId}:${iteration}:${index}`
    const args = call.arguments || '{}'
    return { type: 'tool-call', id: `call:${callId}`, executionId: scope.executionId, taskId, iteration, callId,
      name: call.name, arguments: args, parentInvocationId: scope.maInvocationId,
      invocationId: delegatedInvocationId(call.name, args), createdAt }
  }) })
}

export interface ExecutionToolResult {
  toolCallId: string
  name: string
  success: boolean
  output?: string
  images?: string[]
  audioDataUrls?: string[]
  structuredContent?: unknown
}

export function publishToolResults(scope: ExecutionScope, taskId: string, iteration: number, results: ExecutionToolResult[]): void {
  const createdAt = Date.now()
  publishExecutionEvent(scope, { type: 'tool-results', items: results.map((result, index) => {
    const callId = result.toolCallId || `${taskId}:${iteration}:${index}`
    const content: ContentBlock[] = []
    if (typeof result.output === 'string') content.push({ type: 'text', text: result.output })
    for (const url of result.images ?? []) content.push({ type: 'image', mediaId: url, url })
    for (const url of result.audioDataUrls ?? []) content.push({ type: 'audio', mediaId: url, url })
    if (result.structuredContent !== undefined) content.push({ type: 'structured', value: result.structuredContent })
    const structured = result.structuredContent && typeof result.structuredContent === 'object'
      ? result.structuredContent as Record<string, unknown> : null
    return { type: 'tool-result', id: `result:${callId}`, executionId: scope.executionId, taskId, iteration, callId,
      name: result.name, invocationId: str(structured?.invocationId), content, success: result.success, createdAt }
  }) })
}

function str(value: unknown): string | undefined { return typeof value === 'string' && value ? value : undefined }

function delegatedInvocationId(name: string, args: string): string | undefined {
  if (name !== 'spawn_subagent' && name !== 'continue_subagent') return undefined
  try {
    return str((JSON.parse(args) as Record<string, unknown>).invocationId)
  } catch { return undefined }
}
