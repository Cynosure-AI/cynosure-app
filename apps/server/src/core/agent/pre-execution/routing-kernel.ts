import { getEventBus } from '../../telemetry/event-bus.js'
import { recordAuxiliaryModelUsage, type AuxiliaryUsageKind } from '../../usage-metering.js'
import { MIN_DECISION_PROBABILITY, type DecisionModel } from '../../chat/configured-model.js'
import type { DecisionsNoulQuestion } from '../../gateway/providers/openrouter.provider.js'
import type { LLMGateway } from '../../gateway/gateway.js'
import { isTurnLocalContextMessage, type ChatMessage } from '../../gateway/providers/base.provider.js'
import type { ChatEventDraft } from '@shared/types'

export interface RoutingContext {
    query: string
    recentMessages: ChatMessage[]
}

export function messageContentForRouter(content: ChatMessage['content']): string {
    if (typeof content === 'string') return content
    const text = content.filter((part) => part.type === 'text').map((part) => part.text).join('\n').trim()
    return text || '[multipart content]'
}

/** Characters per earlier turn that every LLM routing call reads, so all routers see the same history. */
export const ROUTER_TURN_CHAR_LIMIT = 500

export function recentConversationBlock(messages: ChatMessage[], turnCharLimit: number, windowSize = 5): string {
    if (windowSize <= 0) return ''
    const recent = messages.filter(({ role }) => role === 'user' || role === 'assistant').slice(-windowSize)
    if (!recent.length) return ''
    const context = recent.map(({ role, content }) => `${role}: ${messageContentForRouter(content).slice(0, turnCharLimit)}`).join('\n')
    return `Recent conversation:\n${context}`
}

export function routerQuery(context: RoutingContext, turnCharLimit: number, windowSize = 5): string {
    const history = recentConversationBlock(context.recentMessages, turnCharLimit, windowSize)
    return history ? `${history}\n\nCurrent request: ${context.query}` : context.query
}

/**
 * Tools called within the last few user turns. Older calls stay offered
 * through the conversation's sticky toolset; pinning every tool a long
 * conversation ever called would only grow the list past that cap.
 */
export function recentToolCallNames(messages: ChatMessage[], turns = 5): Set<string> {
    const names = new Set<string>()
    let userTurns = 0
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i]
        for (const call of message.toolCalls || []) names.add(call.function.name)
        if (message.role === 'user' && !isTurnLocalContextMessage(message) && ++userTurns >= turns) break
    }
    return names
}

/** An explicit empty list is valid; a list containing only unknown IDs is not. */
export function parseCandidateIds(value: unknown, candidates: readonly string[], limit: number): string[] | null {
    if (!Array.isArray(value)) return null
    const requested = value.filter((id): id is string => typeof id === 'string')
    const allowed = new Set(candidates)
    const selected = [...new Set(requested.filter((id) => allowed.has(id)))].slice(0, limit)
    return requested.length && !selected.length ? null : selected
}

export async function selectRoutingCandidates<T>(input: {
    conversationId: string
    gateway: LLMGateway
    providerId?: string
    model?: string
    signal?: AbortSignal
    usageKind: Extract<AuxiliaryUsageKind, 'task-context' | 'tool-router' | 'memory-router' | 'approval-review'>
    toolName: string
    request: Parameters<LLMGateway['complete']>[0]
    parse: (raw: string) => T | null
}): Promise<T | null> {
    // Router prompts start with the same instructions in every conversation.
    const request = { ...input.request, promptCacheKey: input.request.promptCacheKey ?? `router:${input.usageKind}` }
    const result = await input.gateway.complete(request, input.providerId)
    input.signal?.throwIfAborted()
    recordAuxiliaryModelUsage({
        kind: input.usageKind,
        provider: input.providerId || '',
        model: result.model || input.model || '',
        inputTokens: result.usage?.promptTokens,
        outputTokens: result.usage?.completionTokens,
    })
    const call = result.toolCalls?.find((item) => item.function.name === input.toolName)
    return call ? input.parse(call.function.arguments) : null
}

/**
 * Decision models cannot call a selection tool, so each candidate becomes one
 * yes/no question answered in a single request. Returns the candidates answered
 * with yes, most likely first, or null when nothing was answered. Candidates
 * come in rank order, which settles ties. Some models allow only letters,
 * digits, `_` and `-` in candidate IDs.
 */
export async function decideRoutingCandidates(input: DecisionModel & {
    candidateIds: readonly string[]
    state: Record<string, unknown>
    question: (id: string) => Omit<DecisionsNoulQuestion, 'type'>
    limit: number
    usageKind: Extract<AuxiliaryUsageKind, 'tool-router' | 'memory-router'>
    signal?: AbortSignal
}): Promise<string[] | null> {
    const { provider, model, candidateIds, signal } = input
    const response = await provider.decide({
        model,
        state: input.state,
        questions: Object.fromEntries(candidateIds.map((id) => [id, { type: 'noul' as const, ...input.question(id) }])),
    }, signal)
    signal?.throwIfAborted()
    recordAuxiliaryModelUsage({
        kind: input.usageKind,
        provider: provider.config.type,
        model: response.model || model,
        inputTokens: response.usage?.input_tokens,
        outputTokens: response.usage?.output_tokens,
    })

    const answers = response.answers || {}
    if (!candidateIds.some((id) => typeof answers[id]?.noul === 'number')) return null
    return candidateIds
        .map((id, rank) => ({ id, rank, yes: answers[id]?.noul ?? 0 }))
        .filter(({ yes }) => yes >= MIN_DECISION_PROBABILITY)
        .sort((a, b) => b.yes - a.yes || a.rank - b.rank)
        .slice(0, input.limit)
        .map(({ id }) => id)
}

export async function runRoutingPhase<T>(input: {
    signal?: AbortSignal
    label: string
    run: () => Promise<T>
    fallback: (error: unknown) => T | Promise<T>
}): Promise<T> {
    try {
        input.signal?.throwIfAborted()
        return await input.run()
    } catch (error) {
        if ((error as Error).name === 'AbortError' || input.signal?.aborted) throw error
        console.warn(`[${input.label}] Routing failed:`, error)
        return input.fallback(error)
    }
}

export interface RoutingDecision {
    conversationId: string
    taskId: string
    phase: 'task-context' | 'toolsets' | 'tools' | 'memory-candidates' | 'memory-context'
    eventMeta?: Record<string, unknown>
    entries: Array<{ name: string; details: Record<string, unknown> }>
    empty: { name: string; details: Record<string, unknown> }
}

/** Emit one typed decision for each routing stage into the versioned chat event stream. */
export function emitRoutingDecision(decision: RoutingDecision): void {
    getEventBus().emit('chat:event', {
        conversationId: decision.conversationId,
        executionId: typeof decision.eventMeta?.executionId === 'string' ? decision.eventMeta.executionId : decision.taskId,
        payload: {
            type: 'routing-decision',
            taskId: decision.taskId,
            phase: decision.phase,
            entries: decision.entries.length ? decision.entries : [decision.empty],
            maCodename: typeof decision.eventMeta?.maCodename === 'string' ? decision.eventMeta.maCodename : undefined,
            maAgentName: typeof decision.eventMeta?.maAgentName === 'string' ? decision.eventMeta.maAgentName : undefined,
            parentInvocationId: typeof decision.eventMeta?.maInvocationId === 'string' ? decision.eventMeta.maInvocationId : undefined,
        },
    } satisfies ChatEventDraft)
}
