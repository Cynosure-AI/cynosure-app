import type { ChatMessage, ToolDefinition } from '../gateway/providers/base.provider.js'
import type { ReasoningEffort } from '@shared/types'

/**
 * Context window management strategy.
 * - 'sliding-window': Keep most recent messages (default)
 * - 'truncate-middle': Keep first + last messages, drop the middle
 * - 'compact': Summarize the conversation and continue from the summary
 * - 'none': No trimming — send everything, let the provider reject if too long
 */
export type ContextStrategy = 'sliding-window' | 'truncate-middle' | 'compact' | 'none'

export const DEFAULT_MAX_OUTPUT_TOKENS = 16_384
const MIN_OUTPUT_RESERVE = 512
const OUTPUT_RESERVE_CONTEXT_RATIO = 0.25
const MIN_SAFETY_MARGIN = 256
const SAFETY_MARGIN_CONTEXT_RATIO = 0.02
const MAX_REASONING_RESERVE = 32_768

const REASONING_RESERVE_RATIOS: Record<ReasoningEffort, number> = {
    minimal: 0.01,
    low: 0.025,
    medium: 0.05,
    high: 0.10,
    xhigh: 0.15,
    max: 0.20,
}

export interface ContextBudgetOptions {
    contextWindow: number
    messages: ChatMessage[]
    tools?: ToolDefinition[]
    requestedOutputTokens?: number
    thinkingEnabled?: boolean
    reasoningEffort?: ReasoningEffort
    safetyMargin?: number
    /** Real tokens per estimated token, when a provider's count showed that the estimate is too low. */
    tokenScale?: number
}

export interface ContextBudget {
    contextWindow: number
    /** Estimated tokens the whole input may use. */
    inputBudget: number
    estimatedSystemTokens: number
    estimatedToolDefinitionTokens: number
    outputReserve: number
    reasoningReserve: number
    safetyMargin: number
    availableHistory: number
}

export class ContextBudgetExceededError extends Error {
    readonly budget: ContextBudget

    constructor(message: string, budget: ContextBudget) {
        super(message)
        this.name = 'ContextBudgetExceededError'
        this.budget = budget
    }
}

/**
 * Rough token estimate for a single message.
 * Uses ~4 chars per token + per-message framing overhead.
 */
export function estimateTokens(msg: ChatMessage): number {
    let textLen = 0
    if (typeof msg.content === 'string') {
        textLen = msg.content.length
    } else if (Array.isArray(msg.content)) {
        for (const part of msg.content) {
            if (part.type === 'text') textLen += part.text.length
            else if (part.type === 'image_url') textLen += 4000 // 4000 chars ÷ 4 = ~1000 tokens
            else if (part.type === 'audio_url') textLen += 4000
        }
    }
    const textTokens = Math.ceil(textLen / 4)
    const toolCallTokens = msg.toolCalls
        ? Math.ceil(JSON.stringify(msg.toolCalls).length / 4)
        : 0
    const reasoningTokens = msg.reasoning
        ? Math.ceil(JSON.stringify(msg.reasoning.parts.filter((part) => part.type === 'reasoning')).length / 4)
        : 0
    return textTokens + toolCallTokens + reasoningTokens + 20
}

/** Sum estimated tokens for an array of messages. */
export function estimateTotalTokens(messages: ChatMessage[]): number {
    return messages.reduce((sum, m) => sum + estimateTokens(m), 0)
}

/** Estimate the provider-visible function declarations, including JSON Schemas. */
export function estimateToolDefinitionTokens(tools: ToolDefinition[] = []): number {
    if (!tools.length) return 0
    const providerDefinitions = tools.map(({ name, description, parameters }) => ({
        name,
        description,
        parameters,
    }))
    return Math.ceil(JSON.stringify(providerDefinitions).length / 4) + tools.length * 8
}

export function resolveOutputReserve(contextWindow: number, requestedOutputTokens?: number): number {
    if (requestedOutputTokens != null && Number.isFinite(requestedOutputTokens)) {
        return Math.max(1, Math.floor(requestedOutputTokens))
    }
    return Math.min(
        DEFAULT_MAX_OUTPUT_TOKENS,
        Math.max(MIN_OUTPUT_RESERVE, Math.floor(contextWindow * OUTPUT_RESERVE_CONTEXT_RATIO)),
    )
}

export function resolveReasoningReserve(
    contextWindow: number,
    thinkingEnabled = true,
    reasoningEffort: ReasoningEffort = 'medium',
): number {
    if (!thinkingEnabled) return 0
    return Math.min(
        MAX_REASONING_RESERVE,
        Math.floor(contextWindow * REASONING_RESERVE_RATIOS[reasoningEffort]),
    )
}

/**
 * Calculate the single source of truth for model input space.
 *
 * inputBudget = contextWindow - output - reasoning - safety
 * availableHistory = inputBudget - system - tools
 */
export function calculateContextBudget(options: ContextBudgetOptions): ContextBudget {
    const systemMessages = options.messages.filter((message) => message.role === 'system')
    const estimatedSystemTokens = estimateTotalTokens(systemMessages)
    const estimatedToolDefinitionTokens = estimateToolDefinitionTokens(options.tools)
    const outputReserve = resolveOutputReserve(options.contextWindow, options.requestedOutputTokens)
    const reasoningReserve = resolveReasoningReserve(
        options.contextWindow,
        options.thinkingEnabled,
        options.reasoningEffort,
    )
    const safetyMargin = options.safetyMargin ?? Math.max(
        MIN_SAFETY_MARGIN,
        Math.floor(options.contextWindow * SAFETY_MARGIN_CONTEXT_RATIO),
    )

    const inputBudget = Math.floor(
        (options.contextWindow - outputReserve - reasoningReserve - safetyMargin) / (options.tokenScale ?? 1),
    )

    return {
        contextWindow: options.contextWindow,
        inputBudget,
        estimatedSystemTokens,
        estimatedToolDefinitionTokens,
        outputReserve,
        reasoningReserve,
        safetyMargin,
        availableHistory: inputBudget - estimatedSystemTokens - estimatedToolDefinitionTokens,
    }
}

export function assertHistoryBudget(budget: ContextBudget): void {
    if (budget.availableHistory > 0) return
    const { inputBudget } = budget
    const detail = budget.estimatedSystemTokens > inputBudget
        ? `System messages alone require ~${budget.estimatedSystemTokens} tokens, but only ${Math.max(0, inputBudget)} input tokens remain after output, reasoning, and safety reserves.`
        : `System messages and tool definitions require ~${budget.estimatedSystemTokens + budget.estimatedToolDefinitionTokens} tokens, leaving no room for the current request.`
    throw new ContextBudgetExceededError(
        `Context budget configuration error: ${detail} Reduce the system prompt or available tools, increase the model context window, or lower the configured reserves.`,
        budget,
    )
}

export interface TrimContextOptions {
    tools?: ToolDefinition[]
    requestedOutputTokens?: number
    thinkingEnabled?: boolean
    reasoningEffort?: ReasoningEffort
    safetyMargin?: number
    strategy?: ContextStrategy
    tokenScale?: number
}

/**
 * Trimming changes the prompt, so the provider reads it again without its
 * cache. Going down to this share of the budget leaves room for the next rounds,
 * instead of trimming a little before each of them.
 */
export const TRIM_TARGET_RATIO = 0.7

const HISTORY_TRIMMED_KIND = 'history-trimmed'

/** Stands where messages were dropped. Its text never changes, and the system prompt stays as it is. */
const HISTORY_TRIMMED_NOTE: ChatMessage = {
    role: 'user',
    content: '[Note: earlier messages were left out here to fit the context window. Continue from the messages that remain.]',
    // `replayed`: it describes this request, so it is not saved with the user's message.
    metadata: { contextKind: HISTORY_TRIMMED_KIND, replayed: true },
}

/**
 * Trim messages so the complete request (messages + tool declarations + output
 * and reasoning headroom) fits within the model's context window.
 */
export function trimMessagesToContextLimit(
    messages: ChatMessage[],
    contextWindow: number,
    options: TrimContextOptions = {},
): ChatMessage[] {
    let strategy = options.strategy ?? 'sliding-window'
    if (strategy === 'none') return messages
    // Summaries are made before this point; what is still too long is cut like 'sliding-window'.
    if (strategy === 'compact') strategy = 'sliding-window'

    const budget = calculateContextBudget({
        contextWindow,
        messages,
        tools: options.tools,
        requestedOutputTokens: options.requestedOutputTokens,
        thinkingEnabled: options.thinkingEnabled,
        reasoningEffort: options.reasoningEffort,
        safetyMargin: options.safetyMargin,
        tokenScale: options.tokenScale,
    })
    assertHistoryBudget(budget)

    const systemMsgs = messages.filter((message) => message.role === 'system')
    const history = messages.filter((message) => message.role !== 'system')
    if (estimateTotalTokens(history) <= budget.availableHistory) return messages
    const isNote = (message: ChatMessage) => message.metadata?.contextKind === HISTORY_TRIMMED_KIND
    const earlierNoteIndex = history.findIndex(isNote)
    const nonSystemMsgs = history.filter((message) => !isNote(message))

    const requestIndex = activeRequestIndex(nonSystemMsgs)
    const request = requestIndex >= 0 ? nonSystemMsgs[requestIndex] : undefined
    if (request && estimateTokens(request) > budget.availableHistory) {
        throw new ContextBudgetExceededError(
            `Context budget configuration error: the current user request requires ~${estimateTokens(request)} tokens, but only ${budget.availableHistory} history tokens are available after system messages, tools, output, reasoning, and safety reserves.`,
            budget,
        )
    }

    const target = Math.floor(budget.availableHistory * TRIM_TARGET_RATIO)
    let keptMsgs = strategy === 'truncate-middle'
        ? truncateMiddle(nonSystemMsgs, target, requestIndex)
        : slidingWindow(nonSystemMsgs, target, requestIndex)

    if (request && !keptMsgs.includes(request)) {
        throw new ContextBudgetExceededError(
            'Context budget configuration error: trimming would remove the current user request. The model call was stopped instead of sending an amnesic request.',
            budget,
        )
    }
    // The note goes where the first message is missing, now or since an earlier trim.
    const firstGap = keptMsgs.length < nonSystemMsgs.length
        ? nonSystemMsgs.findIndex((message, index) => keptMsgs[index] !== message)
        : -1
    const gaps = [firstGap, earlierNoteIndex].filter((index) => index >= 0)
    const noteIndex = gaps.length ? Math.min(...gaps) : -1
    const limit = budget.availableHistory - (noteIndex >= 0 ? estimateTokens(HISTORY_TRIMMED_NOTE) : 0)

    // A tool can legitimately return more data than the remaining context can
    // hold. Keep the call/result structure intact, but compact textual tool
    // output as a last resort so one large result cannot strand the run. The
    // newest round gives up only what it has to.
    keptMsgs = compactToolResultsToBudget(keptMsgs, target, newestRoundStart(keptMsgs))
    keptMsgs = compactToolResultsToBudget(keptMsgs, limit)
    const keptHistoryTokens = estimateTotalTokens(keptMsgs)
    if (keptHistoryTokens > limit) {
        throw new ContextBudgetExceededError(
            `Context budget configuration error: the latest indivisible request/tool-result group requires ~${keptHistoryTokens} tokens, but only ${limit} history tokens are available.`,
            budget,
        )
    }

    return noteIndex < 0
        ? [...systemMsgs, ...keptMsgs]
        : [...systemMsgs, ...keptMsgs.slice(0, noteIndex), HISTORY_TRIMMED_NOTE, ...keptMsgs.slice(noteIndex)]
}

/** Index of the last assistant message, which its tool results follow. */
export function newestRoundStart(messages: ChatMessage[]): number {
    let index = messages.length - 1
    while (index >= 0 && messages[index].role !== 'assistant') index--
    return index
}

const TOOL_RESULT_TRUNCATION_NOTE = '\n\n[Tool result truncated to fit the model context window.]'

/** Shorten tool results before index `end`, oldest first, until the messages fit. */
function compactToolResultsToBudget(messages: ChatMessage[], budget: number, end = messages.length): ChatMessage[] {
    let excess = estimateTotalTokens(messages) - budget
    if (excess <= 0) return messages

    const compacted = [...messages]
    // Prefer trimming older results first while retaining a useful tail from
    // the newest result. Token estimates use four characters per token.
    for (let i = 0; i < end && excess > 0; i++) {
        const message = compacted[i]
        if (message.role !== 'tool' || typeof message.content !== 'string') continue

        const minimumLength = TOOL_RESULT_TRUNCATION_NOTE.length
        const removableChars = Math.max(0, message.content.length - minimumLength)
        if (removableChars === 0) continue

        const targetLength = Math.max(minimumLength, message.content.length - excess * 4)
        const keepChars = targetLength - minimumLength
        compacted[i] = {
            ...message,
            content: message.content.slice(0, keepChars) + TOOL_RESULT_TRUNCATION_NOTE,
        }
        excess = estimateTotalTokens(compacted) - budget
    }

    return compacted
}

/**
 * The user message the run answers. Later user messages can be steering or
 * prompts of the harness (`metadata.followUp`), and none of them says what
 * the work is about.
 */
export function activeRequestIndex(msgs: ChatMessage[]): number {
    let lastUserIndex = -1
    for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].role !== 'user') continue
        if (!msgs[i].metadata?.followUp && !msgs[i].metadata?.contextKind) return i
        if (lastUserIndex === -1) lastUserIndex = i
    }
    return lastUserIndex
}

function slidingWindow(
    msgs: ChatMessage[],
    budget: number,
    requestIndex: number,
): ChatMessage[] {
    let cutIndex = fittingTailStart(msgs, budget)
    while (cutIndex < requestIndex && msgs[cutIndex].role !== 'user') cutIndex++
    if (requestIndex < 0 || cutIndex <= requestIndex) return msgs.slice(cutIndex)

    // Even the active turn alone is too long.
    return fitActiveTurn(msgs.slice(requestIndex), budget)
}

/** Index of the first message of the longest tail within the budget. */
function fittingTailStart(msgs: ChatMessage[], budget: number, minIndex = 0): number {
    let running = 0
    for (let i = msgs.length - 1; i >= minIndex; i--) {
        running += estimateTokens(msgs[i])
        if (running > budget) return i + 1
    }
    return minIndex
}

/**
 * Fit the turn that starts with the active request. Shortening tool results is
 * enough as a rule and is left to the caller. When it is not, the oldest rounds
 * go, while the request, a summary of earlier work and the user's steering stay.
 */
function fitActiveTurn(turn: ChatMessage[], budget: number): ChatMessage[] {
    if (estimateTotalTokens(compactToolResultsToBudget(turn, budget)) <= budget) return turn

    const isPinned = (message: ChatMessage, index: number) => index === 0
        || message.metadata?.followUp === 'steering' || message.metadata?.contextKind === 'conversation-summary'
    let remaining = budget - estimateTotalTokens(turn.filter(isPinned))
    let start = turn.length
    for (let end = turn.length; end > 0;) {
        // A round is an assistant message with everything up to the next one.
        let roundStart = end - 1
        while (roundStart > 0 && turn[roundStart].role !== 'assistant') roundStart--
        if (turn[roundStart].role !== 'assistant') break
        const round = turn.slice(roundStart, end).filter((message, offset) => !isPinned(message, roundStart + offset))
        // The newest round always stays; its results can still be shortened.
        const newest = end === turn.length
        const cost = estimateTotalTokens(round)
        if (!newest && cost > remaining) break
        remaining -= cost
        start = roundStart
        end = roundStart
    }
    return turn.filter((message, index) => index >= start || isPinned(message, index))
}

function truncateMiddle(
    msgs: ChatMessage[],
    budget: number,
    requestIndex: number,
): ChatMessage[] {
    const headBudget = Math.floor(budget * 0.4)
    const tailBudget = budget - headBudget

    let headTokens = 0
    let headEnd = 0
    for (let i = 0; i < msgs.length; i++) {
        const cost = estimateTokens(msgs[i])
        if (headTokens + cost > headBudget) break
        headTokens += cost
        headEnd = i + 1
    }

    while (headEnd > 0 && msgs[headEnd - 1].role === 'tool') headEnd--
    if (headEnd > 0 && headEnd < msgs.length && msgs[headEnd - 1].toolCalls?.length) headEnd--
    // The active turn belongs to the tail as a whole.
    if (requestIndex >= 0) headEnd = Math.min(headEnd, requestIndex)

    let tailStart = fittingTailStart(msgs, tailBudget, headEnd)
    while (tailStart < requestIndex && msgs[tailStart].role !== 'user') tailStart++

    const head = msgs.slice(0, headEnd)
    const tail = requestIndex >= 0 && tailStart > requestIndex
        ? fitActiveTurn(msgs.slice(requestIndex), budget - estimateTotalTokens(head))
        : msgs.slice(tailStart)
    return [...head, ...tail]
}
