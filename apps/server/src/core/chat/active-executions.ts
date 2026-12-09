import { interruptPlanningRun } from '../agent/planning-state.js'
import { cancelPostActions } from '../agent/post-execution.js'
import { getEventBus } from '../telemetry/event-bus.js'
import type { ChatEventDraft } from '@shared/types'

/** Where a turn was started: the web chat, a messaging channel, or a scheduled job. */
export type ExecutionOrigin = 'chat' | 'channel' | 'cron'

/** One agent turn that is running now, whatever started it. */
export interface ActiveExecution {
    id: string
    origin: ExecutionOrigin
    conversationId: string
    /** Null for Cyno. */
    agentId: string | null
    model: string | null
    planningRunId?: string
    startedAt: number
    /** The channel a channel turn runs in. */
    channelId?: string
}

/** Clients learn about runs they did not start (and are not subscribed to yet) from this global event. */
export const RUN_STATE_EVENT = 'conversation:run-state'

const activeExecutions = new Map<string, ActiveExecution>()
const activeAbortControllers = new Map<string, AbortController>()
// Stop can arrive before the send request has registered its execution.
// Remember that intent briefly, scoped to the conversation and client execution ID.
const pendingCancellations = new Map<string, { conversationId: string; expiresAt: number }>()
const PENDING_CANCELLATION_MS = 60_000

function emitExecutionState(execution: ActiveExecution, state: 'running' | 'stopped' | 'finished'): void {
    getEventBus().emit('chat:event', {
        conversationId: execution.conversationId,
        executionId: execution.id,
        payload: { type: 'execution-state', agentId: execution.agentId, state },
    } satisfies ChatEventDraft)
}

function emitRunState(execution: ActiveExecution, running: boolean): void {
    // The web chat that started a turn already follows its conversation.
    if (execution.origin === 'chat') return
    getEventBus().emit(RUN_STATE_EVENT, { conversationId: execution.conversationId, agentId: execution.agentId, running })
}

export function listActiveExecutions(): ActiveExecution[] {
    return Array.from(activeExecutions.values()).filter((execution) =>
        activeAbortControllers.get(execution.id)?.signal.aborted !== true
    )
}

export function getExecutionIdsByConversation(conversationId: string): string[] {
    return Array.from(activeExecutions.values())
        .filter((execution) => execution.conversationId === conversationId)
        .map((execution) => execution.id)
}

export function isConversationRunning(conversationId: string): boolean {
    return listActiveExecutions().some((execution) => execution.conversationId === conversationId)
}

export function registerActiveExecution(execution: ActiveExecution, controller: AbortController): void {
    const pending = pendingCancellations.get(execution.id)
    pendingCancellations.delete(execution.id)
    activeExecutions.set(execution.id, execution)
    activeAbortControllers.set(execution.id, controller)
    emitRunState(execution, true)
    if (pending?.conversationId === execution.conversationId && pending.expiresAt > Date.now()) {
        controller.abort()
        emitExecutionState(execution, 'stopped')
    } else {
        emitExecutionState(execution, 'running')
    }
}

/** Remember a Stop for an execution the server has not registered yet. */
export function cancelPendingExecution(executionId: string, conversationId: string): void {
    const pending = { conversationId, expiresAt: Date.now() + PENDING_CANCELLATION_MS }
    pendingCancellations.set(executionId, pending)
    setTimeout(() => {
        if (pendingCancellations.get(executionId) === pending) pendingCancellations.delete(executionId)
    }, PENDING_CANCELLATION_MS).unref()
}

export function unregisterActiveExecution(executionId: string): void {
    const execution = activeExecutions.get(executionId)
    const controller = activeAbortControllers.get(executionId)
    activeAbortControllers.delete(executionId)
    activeExecutions.delete(executionId)
    if (!execution) return
    if (controller && !controller.signal.aborted) emitExecutionState(execution, 'finished')
    emitRunState(execution, false)
}

export function updateActiveExecution(executionId: string, patch: Partial<Pick<ActiveExecution, 'model' | 'planningRunId'>>): void {
    const execution = activeExecutions.get(executionId)
    if (!execution) return
    activeExecutions.set(executionId, { ...execution, ...patch })
}

/**
 * Stop a turn: its open approvals and follow-up actions end with it, and its
 * plan stays open for the next turn.
 */
export function cancelExecution(executionId: string): boolean {
    const controller = activeAbortControllers.get(executionId)
    if (!controller) return false
    if (controller.signal.aborted) return true

    const execution = activeExecutions.get(executionId)
    if (execution?.planningRunId) {
        interruptPlanningRun(execution.planningRunId, { error: 'Interrupted before completion.' })
    }
    if (execution) {
        getEventBus().emit('hitl:clear-conversation', { conversationId: execution.conversationId })
        cancelPostActions(execution.conversationId)
    }
    controller.abort()
    // Keep the aborted controller registered until the request stack has fully
    // unwound. This makes cancellation a durable execution-generation barrier:
    // repeated Stop requests remain idempotent and no continuation can lose the
    // authoritative aborted signal while asynchronous work settles.
    if (execution) {
        emitExecutionState(execution, 'stopped')
    }
    return true
}

/** Stop every running turn the predicate selects; returns how many were stopped. */
export function cancelExecutionsWhere(predicate: (execution: ActiveExecution) => boolean): number {
    let cancelled = 0
    for (const execution of listActiveExecutions()) {
        if (predicate(execution) && cancelExecution(execution.id)) cancelled++
    }
    return cancelled
}

export function cancelExecutionsByConversation(conversationId: string): boolean {
    return cancelExecutionsWhere((execution) => execution.conversationId === conversationId) > 0
}
