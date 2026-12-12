import { nanoid } from 'nanoid'
import { getDb } from '../../db/database.js'
import { getHITLGate } from './hitl-gate.js'
import {
    trimMessagesToContextLimit,
    estimateTotalTokens,
    estimateToolDefinitionTokens,
    resolveOutputReserve,
    resolveReasoningReserve,
    type ContextStrategy,
} from './context-trimmer.js'
import type { LLMGateway } from '../gateway/gateway.js'
import { IncompleteModelResponseError, type ChatMessage, type CompletionResponse, type ToolCall, type ToolDefinition, type RegistryAwareToolDefinition, type ToolResult, type ToolResultContent } from '../gateway/providers/base.provider.js'
import type { ChatEventPayload, ReasoningEffort } from '@shared/types'
import { messageContentJson, messageToTranscriptItem, publishChatEvent, toolContentPreview } from '../chat/transcript.js'
import { executionScope, publishExecutionMarker, publishExecutionStep, publishToolCalls, publishToolResults, type ExecutionScope } from '../chat/execution-events.js'
import {
    mediaFileUrlToDataUrl,
    materializeAudioFiles,
    materializeImageFiles,
} from '../media/media-files.js'
import { isSubAgentDelegationTool, isVisibleExecutionTool } from '../tools/tool-policy.js'
import { getPlanningState } from './planning-state.js'
import { validateToolArguments } from '../tools/tool-argument-validator.js'
import { preflightFileToolAccess, runInFileAccessScope } from '../tools/builtin/file-access-policy.js'
import { makeSessionContentTools } from '../tools/builtin/session-content-tools.js'
import { limitToolOutput, listSessionContent } from '../tools/session-content.js'

/** Maximum tool-use rounds for the main agent before a planning continuation is needed. */
export const MAIN_AGENT_MAX_ROUNDS = 50

/** Additional tool-round budgets allowed for an unfinished task list in one turn. */
export const OPEN_PLAN_MAX_TOOL_ROUND_CONTINUATIONS = 3

/** One retry for model-only continuation rounds after tools have already run. */
const MODEL_ROUND_MAX_ATTEMPTS = 2
/** Consecutive model-only nudges allowed when a durable plan still has open work. */
const OPEN_PLAN_RECOVERY_MAX_ATTEMPTS = 3

export class MaxToolRoundsExceededError extends Error {
    constructor(maxRounds: number) {
        super(`Agent exceeded the maximum of ${maxRounds} tool-calling rounds before producing a final response.`)
        this.name = 'MaxToolRoundsExceededError'
    }
}

export class IncompletePlanningRunError extends Error {
    constructor() {
        super('Agent stopped while its planning task list still contained unfinished work.')
        this.name = 'IncompletePlanningRunError'
    }
}

type BroadcastFn = (event: string, data: unknown) => void

export interface AgentExecutorConfig {
    /** LLM gateway instance */
    gateway: LLMGateway
    /** Tools available for the agent */
    tools: ToolDefinition[]
    /** Conversation ID to save messages and emit events for */
    conversationId: string
    /** WebSocket broadcast function for streaming to UI */
    broadcast: BroadcastFn
    /** Provider ID override */
    providerId?: string
    /** Model override */
    model?: string
    /** Whether to require HITL approval for tool calls (default: false) */
    hitl?: boolean
    /** Tool-calling rounds per budget; unfinished task lists may continue (default: 50). */
    maxRounds?: number
    /** LLM temperature (default: provider default) */
    temperature?: number
    /** Enable reasoning/thinking tokens (default: true) */
    thinkingEnabled?: boolean
    /** Amount of model reasoning work requested when thinking is enabled. */
    reasoningEffort?: ReasoningEffort
    /** AbortSignal for cancellation */
    signal?: AbortSignal
    /** Whether to save messages to the database (default: true) */
    saveMessages?: boolean
    /**
     * Stream mode for multi-round tool calls:
     * - 'single': Keeps one streamId across all rounds, uses stream-reset between rounds (chat-style)
     * - 'per-round': Creates a new streamId per round (cron-style)
     * Default: 'single'
     */
    streamMode?: 'single' | 'per-round'
    /** Caller-provided streamId (used in single mode so the caller can reference it for cancel/error handling). Generated internally if not provided. */
    streamId?: string
    /** Agent identity — attached to stream events and saved messages for attribution (e.g. MA sub-agents) */
    agentId?: string
    agentName?: string
    agentIconUrl?: string | null
    /** Whether to emit EventBus execution step events (default: true). Set to false for sub-agent executors to avoid polluting the parent timeline. */
    emitEvents?: boolean
    /** Extra metadata to merge into all emitted EventBus events (e.g. { maCodename, maAgentName } for sub-agent attribution) */
    eventMeta?: Record<string, unknown>
    /** Explicit stream ownership keeps sub-agent events separate from the main response. */
    streamScope?: 'main' | 'subagent'
    /** Context window size (max tokens) for the model being used.
     *  Included in stream-end events so the UI can display context usage. */
    contextWindow?: number
    /** Context window management strategy. Compaction runs before the executor; within a run it trims like 'sliding-window' (the default). */
    contextStrategy?: ContextStrategy
    /** Maximum completion tokens requested from the provider and reserved in the context budget. */
    maxOutputTokens?: number
    /** Mutable set populated with tool names invoked during this execution turn. */
    usedToolNames?: Set<string>
    /** Durable planning run for the top-level chat executor. */
    planningRunId?: string
    /** The run was started with `/goal`: an empty todo list counts as open work. */
    planningGoal?: boolean
    /** True only for the top-level chat executor that owns conversation-level progress persistence. */
    isPrimaryExecutor?: boolean
    /** Promote durable steering messages into this run at model boundaries. */
    takeSteeringMessages?: () => Promise<ChatMessage[]>
}

export interface AgentExecutorResult {
    /** Final text response from the LLM */
    content: string
    /** Token usage from the last LLM call */
    usage?: CompletionResponse['usage']
    /** Projected input tokens of the next model request (context window usage) */
    contextTokens?: number
    /** Number of tool-calling rounds executed */
    toolRounds: number
    /** Images generated by the model or by non-read-only media tools. */
    images: string[]
    /** Thinking content from the LLM */
    thinking: string
    /** Provider ID used for the LLM call */
    provider?: string
    /** Model name used for the LLM call */
    model?: string
}

interface ToolCallResult {
    toolCallId: string
    name: string
    output: string
    success: boolean
    /** Media URLs for UI display */
    images?: string[]
    /** Base64 data-URL images for LLM vision */
    imageDataUrls?: string[]
    /** Base64 data-URL audio for multimodal models and UI playback. */
    audioDataUrls?: string[]
    /** Local media URLs used for persistence and UI playback. */
    audioFileUrls?: string[]
    /** Whether returned media is newly generated output rather than reference context. */
    generatedMedia?: boolean
    /** Original MCP result values retained for structured consumers. */
    structuredContent?: unknown
    content?: ToolResultContent[]
}

type Usage = AgentExecutorResult['usage']

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function accumulateUsage(prev: Usage, next: Usage): Usage {
    if (!next) return prev
    if (!prev) return next
    const cacheReadTokens = (prev.cacheReadTokens ?? 0) + (next.cacheReadTokens ?? 0)
    const cacheWriteTokens = (prev.cacheWriteTokens ?? 0) + (next.cacheWriteTokens ?? 0)
    return {
        promptTokens: prev.promptTokens + next.promptTokens,
        completionTokens: prev.completionTokens + next.completionTokens,
        totalTokens: prev.totalTokens + next.totalTokens,
        ...(cacheReadTokens ? { cacheReadTokens } : {}),
        ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    }
}

/** The assistant turn a model round appends to the context. Thinking is not replayed. */
function assistantTurn(round: { content: string; toolCalls?: ToolCall[] }): ChatMessage {
    return { role: 'assistant', content: round.content || '', toolCalls: round.toolCalls }
}

/** What one model round produced. */
interface RoundResult {
    content: string
    thinking: string
    images: string[]
    toolCalls: ToolCall[] | undefined
    usage: Usage
    /** Set when the round streamed under its own id ('per-round' mode). */
    streamId?: string
}

/** Everything a run accumulates across its model rounds. */
interface RunState {
    /** The latest round's reply; earlier rounds' text was shown and saved with their tool calls. */
    content: string
    /** Reasoning of every round, in order. */
    thinking: string
    lastRoundThinking: string
    images: string[]
    pendingToolCalls: ToolCall[] | undefined
    usage: Usage
    contextTokens: number
    /** The stream the run currently writes to. */
    streamId: string
    /** Open-plan recoveries since the last tool call. */
    recoveryAttempts: number
    toolRounds: number
    toolRoundLimit: number
    toolRoundContinuations: number
}

/** The sub-agent session a delegation call continues, if any. */
function continuedSessionId(tc: ToolCall): string | undefined {
    try {
        const { invocationId } = JSON.parse(tc.function.arguments) as { invocationId?: unknown }
        return typeof invocationId === 'string' ? invocationId : undefined
    } catch {
        return undefined // The call itself reports invalid arguments.
    }
}

function toolReturnsGeneratedMedia(tool: ToolDefinition): boolean {
    if (tool.execution?.readOnly === true) return false

    // Some MCP servers omit behavior annotations. Keep common inspection and
    // retrieval tools out of generated files even when they return rich
    // media, while recognizing explicit media-generation names first.
    const originalName = (tool as ToolDefinition & { originalName?: string }).originalName || tool.name
    const normalizedName = originalName.toLowerCase()
    if (/(?:generate|create|render|synthesi[sz]e|imagegen|text[_-]to[_-](?:image|speech|audio|video))/.test(normalizedName)) {
        return true
    }
    if (/(?:^|[_-])(?:view|read|inspect|open|get|fetch|download|search|list|retrieve|screenshot|capture)(?:[_-]|$)/.test(normalizedName)) {
        return false
    }
    return true
}

// ---------------------------------------------------------------------------
// AgentExecutor
// ---------------------------------------------------------------------------

/**
 * Shared agent execution engine.
 * Implements a direct tool-calling loop with streaming, optional HITL approval,
 * DB persistence, and EventBus emissions for the agent timeline.
 *
 * Used by chat, cron, and future trigger types.
 */
export class AgentExecutor {
    private config: Required<Pick<AgentExecutorConfig, 'hitl' | 'maxRounds' | 'saveMessages' | 'streamMode' | 'emitEvents'>> & AgentExecutorConfig
    private _lastStreamId?: string
    get lastStreamId(): string { return this._lastStreamId || this._streamId }

    private _streamId: string
    private _scope: 'main' | 'subagent'
    private steeringRequested = false
    private modelAbortController: AbortController | null = null
    /** Output of the model round currently streaming; cleared once the round completes. */
    private roundInProgress: { content: string; thinking: string; images: string[] } | null = null
    /** A schedule_wait succeeded: open tasks continue when the wait resumes the conversation. */
    private waitScheduled = false
    /** Estimate of the request most recently sent to the model. */
    private lastRequestEstimate = 0
    /** Provider-reported prompt size of the last completed model call, paired with our estimate of that request. */
    private contextAnchor: { promptTokens: number; estimate: number } | null = null

    /** The primary streamId (useful for callers that need it for cancel/error handling). */
    get streamId(): string { return this._streamId }

    /**
     * The visible output of the model round that was still streaming when the
     * run stopped, so a cancelled turn can keep what the user already saw.
     * Completed rounds are excluded: they are saved through the normal paths.
     */
    interruptedReply(): { content: string; thinking: string; images: string[] } | null {
        const round = this.roundInProgress
        // Reasoning counts too: a Stop during a long thinking phase must not discard what the user watched stream.
        if (!round || (!round.content.trim() && !round.thinking.trim() && round.images.length === 0)) return null
        return { content: round.content, thinking: round.thinking, images: [...round.images] }
    }

    /** Interrupt only the current model request. In-flight tools keep the global signal. */
    requestSteering(): void {
        this.steeringRequested = true
        this.modelAbortController?.abort(new DOMException('Steering requested', 'AbortError'))
    }

    constructor(config: AgentExecutorConfig) {
        this.config = {
            hitl: false,
            maxRounds: MAIN_AGENT_MAX_ROUNDS,
            saveMessages: true,
            streamMode: 'single',
            emitEvents: true,
            isPrimaryExecutor: false,
            ...config,
        }
        this._streamId = config.streamId ?? nanoid()
        this._scope = config.streamScope ?? 'main'
    }

    // -------------------------------------------------------------------------
    // Public entry point
    // -------------------------------------------------------------------------

    /**
     * Run the agent execution loop.
     * Streams the initial LLM response, then executes tool calls in a loop
     * until the LLM finishes its plan or the bounded tool-round budgets are exhausted.
     */
    async run(messages: ChatMessage[]): Promise<AgentExecutorResult> {
        const { conversationId } = this.config
        const taskId = nanoid()

        this.config.signal?.throwIfAborted()

        // Earlier turns may refer to saved outputs (out-N) or attachments (att-N).
        if (this.config.tools.length && listSessionContent(conversationId).length) {
            this.addLoadedTools(makeSessionContentTools(conversationId))
        }

        let currentMessages = this.maybeTrimContext([...messages])
        const state: RunState = {
            content: '', thinking: '', lastRoundThinking: '', images: [], pendingToolCalls: undefined,
            usage: undefined, contextTokens: this.projectContextTokens(currentMessages),
            streamId: this._streamId, recoveryAttempts: 0,
            toolRounds: 0, toolRoundLimit: this.config.maxRounds, toolRoundContinuations: 0,
        }
        const endFields = () => ({ usage: state.usage, model: this.config.model, contextTokens: state.contextTokens })

        // --- Phase 1: the first answer, and any recovery while planned tasks are still open ---
        this.broadcastStreamStart(state.streamId)
        try {
            this.absorbRound(state, currentMessages, await this.streamRound(currentMessages, state, { first: true }))
        } catch (err) {
            // Close the stream before re-throwing so the frontend's streaming
            // message isn't left open for the next stream to reuse. In
            // 'per-round' mode the failed attempt already closed its own stream.
            if (this.config.streamMode === 'single') this.broadcastStreamEnd(state.streamId, { cancelled: this.config.signal?.aborted })
            throw err
        }
        try {
            currentMessages = await this.recoverOpenPlan(state, currentMessages, taskId, 1)
        } catch (err) {
            this.broadcastStreamEnd(state.streamId, endFields())
            throw err
        }

        // No tool calls → done
        if (!state.pendingToolCalls?.length) {
            this.broadcastStreamEnd(state.streamId, endFields())
            return this.buildResult(state.content, state.thinking, state.usage, state.contextTokens, 0, state.images)
        }

        // --- Phase 2: Tool-calling loop ---
        if (this.config.streamMode === 'per-round') {
            this.broadcastStreamEnd(state.streamId)
        }

        this.ifEmitting((scope) => publishExecutionMarker(scope, 'started', { taskId }))

        const hitlGate = this.config.hitl ? getHITLGate() : null
        let loopCompleted = false

        try {
            for (let round = 0; state.pendingToolCalls?.length; round++) {
                if (this.config.signal?.aborted) break
                if (round >= state.toolRoundLimit) {
                    if (state.toolRoundContinuations >= OPEN_PLAN_MAX_TOOL_ROUND_CONTINUATIONS
                        || !this.hasOpenPlanningItems({ requireTaskList: true })) break
                    state.toolRoundContinuations++
                    state.toolRoundLimit += this.config.maxRounds
                    this.emitPlanningContinuation(taskId, round + 1, state.toolRoundContinuations, true)
                    // Keep pending tool calls and their context: the model has
                    // already chosen how to continue, so no recovery prompt is needed.
                }
                if (await this.applyPendingSteering(currentMessages, state.streamId)) {
                    this.absorbRound(state, currentMessages, await this.streamRound(currentMessages, state))
                    if (!state.pendingToolCalls?.length) break
                }
                const pendingToolCalls: ToolCall[] = state.pendingToolCalls ?? []
                state.toolRounds = round + 1
                // A tool call proves the continuation succeeded. A future
                // premature stop gets a fresh consecutive-recovery budget.
                state.recoveryAttempts = 0
                const visibleToolCalls = pendingToolCalls.filter((tc) => isVisibleExecutionTool(tc.function.name))

                if (visibleToolCalls.length) {
                    this.emitStep(taskId, round + 1, 'choosing-tools', 'Selecting tools...')
                    this.ifEmitting((scope) => publishToolCalls(scope, taskId, round + 1,
                        visibleToolCalls.map(tc => ({ id: tc.id, name: tc.function.name, arguments: tc.function.arguments }))))
                }

                // HITL approval: a denial gets the model's next answer instead of running the tools.
                if (hitlGate && visibleToolCalls.length) {
                    const denied = await this.handleHITL(hitlGate, taskId, pendingToolCalls, currentMessages, state, round + 1)
                    if (denied) {
                        this.absorbRound(state, currentMessages, denied)
                        continue
                    }
                }

                // Save assistant message (thinking + tool calls) before executing tools
                // so timestamps precede any sub-agent messages produced during execution.
                if (this.config.saveMessages) {
                    this.saveAssistantToolCallMessage(conversationId, state.content, state.lastRoundThinking, pendingToolCalls, state.streamId)
                }
                state.contextTokens = this.projectContextTokens([
                    ...currentMessages,
                    assistantTurn({ content: state.content, toolCalls: pendingToolCalls }),
                ])
                this.publishContextUsage(conversationId, state.usage, state.contextTokens)

                if (visibleToolCalls.length) {
                    this.emitStep(taskId, round + 1, 'executing', `Executing ${visibleToolCalls.length} tool(s)...`)
                }

                const publishResults = (results: ToolCallResult[]) => {
                    const visible = results.filter((tr) => isVisibleExecutionTool(tr.name))
                    if (!visible.length) return
                    this.ifEmitting((scope) => publishToolResults(scope, taskId, round + 1, visible.map(tr => ({
                        toolCallId: tr.toolCallId,
                        name: tr.name,
                        success: tr.success,
                        output: tr.output,
                        images: tr.images,
                        audioDataUrls: tr.audioFileUrls || tr.audioDataUrls,
                        structuredContent: tr.structuredContent,
                    }))))
                }
                // Sub-agents report as each one returns; everything else once the round is done.
                const reported = new Set<ToolCallResult>()
                const toolResults = await this.executeToolCalls(pendingToolCalls, (result) => {
                    reported.add(result)
                    publishResults([result])
                })
                this.config.signal?.throwIfAborted()

                for (const tr of toolResults) {
                    if (tr.generatedMedia && tr.images?.length) state.images.push(...tr.images)
                }

                publishResults(toolResults.filter((tr) => !reported.has(tr)))

                if (this.config.saveMessages) {
                    this.saveToolResultMessages(conversationId, toolResults)
                }

                // Append tool results to context (with multimodal content for LLM vision)
                currentMessages.push({ role: 'assistant', content: state.content || '', toolCalls: pendingToolCalls })
                for (const tr of toolResults) {
                    currentMessages.push({
                        role: 'tool' as const,
                        content: tr.imageDataUrls?.length || tr.audioDataUrls?.length
                            ? [
                                { type: 'text' as const, text: tr.output },
                                ...(tr.imageDataUrls || []).map(url => ({ type: 'image_url' as const, image_url: { url } })),
                                ...(tr.audioDataUrls || []).map(url => ({ type: 'audio_url' as const, audio_url: { url } })),
                            ]
                            : tr.output,
                        toolCallId: tr.toolCallId,
                    })
                    state.contextTokens = this.projectContextTokens(currentMessages)
                    this.publishContextUsage(conversationId, state.usage, state.contextTokens)
                }

                currentMessages = this.maybeTrimContext(currentMessages)
                this.absorbRound(state, currentMessages, await this.streamRound(currentMessages, state))
                currentMessages = await this.recoverOpenPlan(state, currentMessages, taskId, round + 2)
            }
            this.config.signal?.throwIfAborted()
            if (state.pendingToolCalls?.length) {
                throw new MaxToolRoundsExceededError(state.toolRoundLimit)
            }
            loopCompleted = true
        } finally {
            this._lastStreamId = state.streamId
            // Guarantee stream-end is always sent even if an error escapes the loop
            this.broadcastStreamEnd(state.streamId, {
                ...endFields(),
                images: state.images.length ? state.images : undefined,
                cancelled: this.config.signal?.aborted,
            })
            if (loopCompleted) this.ifEmitting((scope) => publishExecutionMarker(scope, 'completed', { taskId }))
        }

        return this.buildResult(state.content || '(completed)', state.lastRoundThinking, state.usage, state.contextTokens, state.toolRounds, state.images)
    }

    /** Take a finished model round into the run's state and report the new context size. */
    private absorbRound(state: RunState, messages: ChatMessage[], round: RoundResult): void {
        state.content = round.content
        state.thinking += round.thinking
        state.lastRoundThinking = round.thinking
        state.images.push(...round.images)
        state.pendingToolCalls = round.toolCalls
        state.usage = accumulateUsage(state.usage, round.usage)
        state.contextTokens = this.projectContextTokens([...messages, assistantTurn(round)])
        if (this.config.streamMode === 'per-round' && round.streamId) state.streamId = round.streamId
        this.publishContextUsage(this.config.conversationId, state.usage, state.contextTokens)
    }

    /**
     * The model stopped calling tools while planned tasks are still open: prompt
     * it to continue, a bounded number of times in a row. Returns the context
     * with the recovery prompts added.
     */
    private async recoverOpenPlan(state: RunState, messages: ChatMessage[], taskId: string, iteration: number): Promise<ChatMessage[]> {
        while (!state.pendingToolCalls?.length && this.hasOpenPlanningItems()) {
            if (state.recoveryAttempts >= OPEN_PLAN_RECOVERY_MAX_ATTEMPTS) throw new IncompletePlanningRunError()
            state.recoveryAttempts++
            this.emitPlanningContinuation(taskId, iteration, state.recoveryAttempts)
            messages = this.withOpenPlanRecoveryPrompt(messages, state.content)
            this.absorbRound(state, messages, await this.streamRound(messages, state))
        }
        return messages
    }

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private buildResult(
        content: string,
        thinking: string,
        usage: Usage,
        contextTokens: number | undefined,
        toolRounds: number,
        images: string[],
    ): AgentExecutorResult {
        return { content, usage, contextTokens, toolRounds, images, thinking, provider: this.config.providerId, model: this.config.model }
    }

    /**
     * Publish an execution event if emission is enabled. Events belong to the
     * execution named in eventMeta (a sub-agent shares its parent's), else to
     * this run's stream.
     */
    private ifEmitting(publish: (scope: ExecutionScope) => void): void {
        if (!this.config.emitEvents) return
        // Once killed, the caller reports the terminal state. Late tool/model
        // events must never resurrect frontend state.
        if (this.config.signal?.aborted) return
        publish(executionScope(this.config.conversationId, this._streamId, this.config.eventMeta))
    }

    private emitStep(taskId: string, iteration: number, status: string, message: string): void {
        this.ifEmitting((scope) => publishExecutionStep(scope, { taskId, iteration, status, message }))
    }

    private emitChat(payload: ChatEventPayload): void {
        publishChatEvent(this.config.broadcast, {
            conversationId: this.config.conversationId,
            executionId: this._streamId,
            payload,
        })
    }

    private broadcastStreamStart(streamId: string): void {
        const meta = this.config.eventMeta
        this.emitChat({ type: 'stream-start', streamId, scope: this._scope,
            agentId: this.config.agentId,
            agentName: this.config.agentName,
            agentIconUrl: this.config.agentIconUrl,
            maCodename: meta?.maCodename as string | undefined,
            maAgentName: meta?.maAgentName as string | undefined,
            invocationId: meta?.maInvocationId as string | undefined,
        })
    }

    private broadcastStreamEnd(streamId: string, extra: Record<string, unknown> = {}): void {
        this.emitChat({ type: 'stream-end', streamId, scope: this._scope,
            contextWindow: this.config.contextWindow,
            cancelled: extra.cancelled === true,
            model: typeof extra.model === 'string' ? extra.model : undefined,
            usage: extra.usage as { promptTokens: number; completionTokens: number; totalTokens: number } | undefined,
            contextTokens: typeof extra.contextTokens === 'number' ? extra.contextTokens : undefined,
            images: Array.isArray(extra.images) ? extra.images as string[] : undefined,
        })
    }

    /**
     * Persist the current context token count on the conversation row so it
     * survives chat switches and page reloads mid-execution.
     * Only the main-agent executor persists — sub-agents share the conversationId
     * but should not overwrite the main agent's context usage.
     */
    private maybeUpdateContextTokens(conversationId: string, tokens: number | undefined): void {
        if (tokens == null || !this.config.isPrimaryExecutor) return
        try {
            getDb().prepare('UPDATE conversations SET last_context_tokens = ? WHERE id = ?').run(tokens, conversationId)
        } catch { /* best-effort — don't crash the execution loop */ }
    }

    /**
     * Publish context usage to both live clients and persistent conversation
     * metadata so the Context Ring updates during long tool-running turns.
     */
    private publishContextUsage(conversationId: string, usage: Usage, contextTokens: number | undefined): void {
        if (this.config.signal?.aborted) return
        if (contextTokens == null) return

        if (usage) {
            this.emitChat({ type: 'usage', scope: this._scope,
                promptTokens: usage.promptTokens, completionTokens: usage.completionTokens,
                totalTokens: usage.totalTokens,
                model: this.config.model,
                contextWindow: this.config.contextWindow,
                contextTokens,
            })
        }
        this.maybeUpdateContextTokens(conversationId, contextTokens)
    }

    /**
     * Trim context messages if a context window limit is configured.
     */
    private maybeTrimContext(messages: ChatMessage[]): ChatMessage[] {
        if (!this.config.contextWindow) return messages
        return trimMessagesToContextLimit(messages, this.config.contextWindow, {
            tools: this.config.tools,
            requestedOutputTokens: this.outputReserve(),
            thinkingEnabled: this.config.thinkingEnabled !== false,
            reasoningEffort: this.config.reasoningEffort,
            strategy: this.config.contextStrategy,
        })
    }

    /** Tokens reserved for the visible answer (and tool-call arguments). */
    private outputReserve(): number | undefined {
        if (!this.config.contextWindow) return this.config.maxOutputTokens
        return resolveOutputReserve(this.config.contextWindow, this.config.maxOutputTokens)
    }

    /**
     * Completion cap sent to the provider. Reasoning models (OpenAI-compatible,
     * OpenRouter, Gemini, ...) bill thinking tokens against `max_tokens`, so the
     * reasoning reserve the context budget already sets aside must be part of the
     * cap — otherwise thinking alone exhausts it and the round ends with `length`.
     */
    private requestedOutputTokens(): number | undefined {
        const output = this.outputReserve()
        const { contextWindow, thinkingEnabled, reasoningEffort } = this.config
        if (output == null || !contextWindow) return output
        return output + resolveReasoningReserve(contextWindow, thinkingEnabled !== false, reasoningEffort)
    }

    private estimateContextTokens(messages: ChatMessage[]): number {
        return estimateTotalTokens(messages) + estimateToolDefinitionTokens(this.config.tools)
    }

    /** The messages a model request built from `messages` actually sends. */
    private requestMessages(messages: ChatMessage[]): ChatMessage[] {
        return this.maybeTrimContext(AgentExecutor.trimOldImages(messages))
    }

    /**
     * Input tokens the next model request built from `messages` will use.
     * Once a call has completed, its provider-reported prompt size is the anchor
     * and only the change since that request is estimated, so the heuristic's
     * error does not accumulate. Trimming lowers the projection.
     */
    private projectContextTokens(messages: ChatMessage[]): number {
        const estimate = this.estimateContextTokens(this.requestMessages(messages))
        if (!this.contextAnchor) return estimate
        return Math.max(0, this.contextAnchor.promptTokens + estimate - this.contextAnchor.estimate)
    }

    /**
     * Create a gateway stream from the current messages, with old images trimmed.
     */
    private createStream(messages: ChatMessage[], state: RunState, modelSignal?: AbortSignal): {
        stream: AsyncIterable<import('../gateway/providers/base.provider.js').StreamChunk>
    } {
        this.config.signal?.throwIfAborted()
        const { gateway, tools, model, temperature, thinkingEnabled, reasoningEffort, providerId, conversationId, agentId } = this.config
        const signal = modelSignal || this.config.signal
        const maxTokens = this.requestedOutputTokens()
        const requestMessages = this.requestMessages(messages)
        const budget = this.toolRoundBudgetMessage(state)
        // Add this short note within the context safety margin. Keeping it out
        // of history preserves the active user request during trimming.
        const modelMessages = budget ? [...requestMessages, budget] : requestMessages
        this.lastRequestEstimate = this.estimateContextTokens(modelMessages)
        const request = {
            messages: modelMessages,
            model,
            tools: tools.length ? tools : undefined,
            temperature,
            maxTokens,
            thinkingEnabled,
            reasoningEffort,
            signal,
            // Sub-agents share the conversation id but not its prompt prefix.
            promptCacheKey: agentId ? `${conversationId}:${agentId}` : conversationId,
        }
        return {
            stream: gateway.streamComplete(request, providerId),
        }
    }

    /**
     * Ask for approval of a round's pending tool calls. Returns null when they
     * are approved; on a denial, tells the model and returns its next round.
     */
    private async handleHITL(
        hitlGate: ReturnType<typeof getHITLGate>,
        taskId: string,
        pendingToolCalls: ToolCall[],
        currentMessages: ChatMessage[],
        state: RunState,
        iteration: number,
    ): Promise<RoundResult | null> {
        const { conversationId, signal } = this.config

        this.emitStep(taskId, iteration, 'awaiting-approval', 'Checking tool approvals...')

        const approval = await hitlGate.requestApproval(taskId, pendingToolCalls, signal, conversationId, this.config.tools)
        if (approval.approved) return null

        const reason = approval.reason?.trim()
        this.emitStep(taskId, iteration, 'denied', reason || 'Tool call denied')

        currentMessages.push(
            { role: 'assistant', content: state.content || '', toolCalls: pendingToolCalls },
            ...pendingToolCalls.map(tc => ({
                role: 'tool' as const,
                content: reason
                    ? `[DENIED] User rejected this tool call. Reason: "${reason}"`
                    : `[DENIED] User rejected this tool call.`,
                toolCallId: tc.id,
            })),
            {
                role: 'user' as const,
                content: reason
                    ? `I denied that action because: ${reason}. Please take a completely different approach that respects this constraint, or answer directly from what you already know.`
                    : `I denied that tool call. Please take a different approach or answer directly. Do not retry the denied tool(s).`,
            }
        )

        return this.streamRound(this.maybeTrimContext(currentMessages), state)
    }

    /**
     * Consume a streaming LLM response, broadcasting chunks and accumulating results.
     * Returns partial state on error (via `error` field) so callers can close the
     * active stream and either retry a model-only continuation or fail the run.
     */
    private async consumeStream(
        stream: AsyncIterable<import('../gateway/providers/base.provider.js').StreamChunk>,
        streamId: string,
        signal?: AbortSignal,
    ): Promise<{
        content: string
        thinking: string
        images: string[]
        toolCalls: ToolCall[] | undefined
        usage: Usage
        error?: Error
    }> {
        const { conversationId } = this.config
        let content = ''
        let thinking = ''
        const images: string[] = []
        let toolCalls: ToolCall[] | undefined
        let usage: Usage
        let completed = false
        const round = { content: '', thinking: '', images }
        this.roundInProgress = round

        try {
            for await (const chunk of stream) {
                signal?.throwIfAborted()
                if (chunk.content) {
                    content += chunk.content
                    round.content = content
                    this.emitChat({ type: 'content-delta', streamId, scope: this._scope, block: { type: 'text', text: chunk.content } })
                }
                if (chunk.thinking) {
                    thinking += chunk.thinking
                    round.thinking = thinking
                    this.emitChat({ type: 'content-delta', streamId, scope: this._scope, block: { type: 'reasoning', text: chunk.thinking } })
                }
                if (chunk.images?.length) {
                    let imageUrls = chunk.images
                    try {
                        const files = await materializeImageFiles(chunk.images, conversationId)
                        imageUrls = files.map((file) => file.url)
                    } catch (err) {
                        console.warn('[media] Failed to materialize generated image:', err instanceof Error ? err.message : err)
                    }
                    images.push(...imageUrls)
                    this.emitChat({ type: 'media-added', streamId, scope: this._scope,
                        blocks: imageUrls.map((url) => ({ type: 'image', mediaId: url, url })) })
                }
                if (chunk.toolCalls?.length) toolCalls = chunk.toolCalls
                if (chunk.usage) usage = chunk.usage
                if (chunk.done) {
                    completed = true
                    break
                }
            }
        } catch (err) {
            return { content, thinking, images, toolCalls, usage, error: err as Error }
        }

        if (!completed) {
            const error = new Error('Model stream ended before a terminal completion event.')
            return {
                content,
                thinking,
                images,
                toolCalls,
                usage,
                error,
            }
        }

        this.roundInProgress = null
        if (usage?.promptTokens) {
            this.contextAnchor = { promptTokens: usage.promptTokens, estimate: this.lastRequestEstimate }
        }
        return { content, thinking, images, toolCalls, usage }
    }

    private modelSignal(): AbortSignal {
        this.modelAbortController = new AbortController()
        if (this.steeringRequested) {
            this.modelAbortController.abort(new DOMException('Steering requested', 'AbortError'))
        }
        return this.config.signal
            ? AbortSignal.any([this.config.signal, this.modelAbortController.signal])
            : this.modelAbortController.signal
    }

    private async applyPendingSteering(messages: ChatMessage[], streamId: string): Promise<boolean> {
        if (!this.steeringRequested || !this.config.takeSteeringMessages) return false
        this.steeringRequested = false
        const steering = await this.config.takeSteeringMessages()
        if (!steering.length) return false
        messages.push(...steering)
        this.emitChat({ type: 'stream-discard', streamId, scope: this._scope })
        this.emitChat({ type: 'stream-reset', streamId, scope: this._scope })
        return true
    }

    /**
     * Stream one model round. In 'single' mode every round writes to the run's
     * stream, reset first; in 'per-round' mode each round gets its own stream.
     * The first round writes to the stream run() opened, and run() closes it.
     * A transport failure is retried once with a fresh request; tools already
     * executed are not repeated.
     */
    private async streamRound(
        messages: ChatMessage[],
        state: RunState,
        { first = false }: { first?: boolean } = {},
    ): Promise<RoundResult> {
        let streamId = state.streamId
        let lastError: Error | undefined

        for (let attempt = 1; attempt <= MODEL_ROUND_MAX_ATTEMPTS; attempt++) {
            this.config.signal?.throwIfAborted()
            await this.applyPendingSteering(messages, streamId)
            // The first attempt of the first round streams into the stream run() opened.
            const ownsStream = !first || attempt > 1
            if (ownsStream) {
                if (this.config.streamMode === 'per-round') {
                    streamId = nanoid()
                    this.broadcastStreamStart(streamId)
                } else {
                    this.emitChat({ type: 'stream-reset', streamId, scope: this._scope })
                }
            }

            const signal = this.modelSignal()
            const result = await this.consumeStream(this.createStream(messages, state, signal).stream, streamId, signal)
            this.modelAbortController = null
            this.config.signal?.throwIfAborted()

            if (this.steeringRequested) {
                await this.applyPendingSteering(messages, streamId)
                attempt--
                continue
            }

            if (!result.error) {
                if (this.config.streamMode === 'per-round' && !first) this.broadcastStreamEnd(streamId)
                return {
                    content: result.content,
                    thinking: result.thinking,
                    images: result.images,
                    toolCalls: result.toolCalls,
                    usage: result.usage,
                    streamId,
                }
            }

            lastError = result.error
            const cancelled = this.config.signal?.aborted === true
            if (this.config.streamMode === 'per-round') this.broadcastStreamEnd(streamId, { cancelled })
            if (cancelled) throw result.error

            // Deterministic provider terminal states will not improve if the exact
            // request is repeated. Transport failures may be routed successfully on
            // one fresh model-only attempt.
            if (result.error instanceof IncompleteModelResponseError) {
                throw result.error
            }
            if (attempt < MODEL_ROUND_MAX_ATTEMPTS) {
                console.warn(
                    `[agent] Model round interrupted; retrying (${attempt}/${MODEL_ROUND_MAX_ATTEMPTS - 1}):`,
                    result.error.message,
                )
            }
        }

        throw lastError ?? new Error('Model round failed without an error.')
    }

    /**
     * Limit images in the conversation context to only the last N occurrences.
     * Older `image_url` parts are replaced with a short text placeholder so the
     * LLM still knows an image was present. This keeps token usage manageable
     * while preserving recent visual context.
     *
     * BUG FIX: The original walked messages in reverse but counted `kept` from the
     * end, which caused the *earliest* images to be kept rather than the latest.
     * The fix is a simple forward pass: collect all image positions, then replace
     * any that fall outside the last `keep` slots.
     */
    private static trimOldImages(messages: ChatMessage[], keep = 3): ChatMessage[] {
        // Collect all (messageIndex, partIndex) positions of image_url parts
        type ImagePos = { msgIdx: number; partIdx: number }
        const positions: ImagePos[] = []
        for (let i = 0; i < messages.length; i++) {
            const msg = messages[i]
            if (!Array.isArray(msg.content)) continue
            for (let j = 0; j < msg.content.length; j++) {
                if (msg.content[j].type === 'image_url') positions.push({ msgIdx: i, partIdx: j })
            }
        }

        if (positions.length <= keep) return messages

        // The positions to replace are all but the last `keep`
        const toReplace = new Set(positions.slice(0, positions.length - keep).map(p => `${p.msgIdx}:${p.partIdx}`))

        return messages.map((msg, i) => {
            if (!Array.isArray(msg.content)) return msg
            const newParts = msg.content.map((part, j) =>
                toReplace.has(`${i}:${j}`) ? { type: 'text' as const, text: '[image omitted from context]' } : part
            )
            // Avoid allocating a new message object if nothing changed
            return newParts === msg.content ? msg : { ...msg, content: newParts }
        })
    }

    /** Execute tool calls in model order; neighbouring sub-agent delegations run at the same time.
     *
     * A conversational Stop is an ultimate kill switch. Starting a concurrent
     * read batch made later calls impossible to prevent once the batch had been
     * launched. Sequential dispatch gives the abort signal a hard gate before
     * every individual external action. Delegations keep that gate when they
     * overlap: a sub-agent acts only through its own executor, which checks the
     * same signal before each of its calls.
     */
    private async executeToolCalls(
        toolCalls: ToolCall[],
        onDelegationResult: (result: ToolCallResult) => void,
    ): Promise<ToolCallResult[]> {
        const results: ToolCallResult[] = []
        for (let index = 0; index < toolCalls.length;) {
            this.config.signal?.throwIfAborted()
            const batch = this.nextToolCallBatch(toolCalls, index)
            index += batch.length
            // Wait for every call to settle, so none is still running when a Stop unwinds the turn.
            const settled = await Promise.allSettled(batch.map(async (tc) => {
                if (isVisibleExecutionTool(tc.function.name)) {
                    this.config.usedToolNames?.add(tc.function.name)
                }
                const result = await this.limitResultOutput(await this.executeSingleToolCall(tc))
                if (result.success && this.isWaitToolCall(tc)) this.waitScheduled = true
                if (isSubAgentDelegationTool(tc.function.name)) onDelegationResult(result)
                return result
            }))
            for (const outcome of settled) {
                if (outcome.status === 'rejected') throw outcome.reason
                results.push(outcome.value)
            }
            this.config.signal?.throwIfAborted()
            if (this.steeringRequested) {
                for (const skipped of toolCalls.slice(index)) {
                    results.push({
                        toolCallId: skipped.id,
                        name: skipped.function.name,
                        output: 'Skipped because the user supplied a steering instruction.',
                        success: false,
                    })
                }
                break
            }
        }
        return results
    }

    /** The calls to run next: one ordinary call, or a run of delegations to different sub-agent sessions. */
    private nextToolCallBatch(toolCalls: ToolCall[], start: number): ToolCall[] {
        const batch: ToolCall[] = []
        const continuedSessions = new Set<string>()
        for (const tc of toolCalls.slice(start)) {
            if (!isSubAgentDelegationTool(tc.function.name)) break
            // Follow-ups to one session build on each other's saved transcript.
            const sessionId = continuedSessionId(tc)
            if (sessionId && continuedSessions.has(sessionId)) break
            if (sessionId) continuedSessions.add(sessionId)
            batch.push(tc)
        }
        return batch.length ? batch : [toolCalls[start]]
    }

    private async executeSingleToolCall(tc: ToolCall): Promise<ToolCallResult> {
        const { signal } = this.config
        try {
            signal?.throwIfAborted()
            const args = JSON.parse(tc.function.arguments)
            const tool = this.findToolForCall(tc.function.name)

            if (!tool) {
                return { toolCallId: tc.id, name: tc.function.name, output: `Error: Unknown tool "${tc.function.name}"`, success: false }
            }

            const validation = validateToolArguments(args, tool.parameters)
            if (!validation.valid) {
                return {
                    toolCallId: tc.id,
                    name: tc.function.name,
                    output: `Invalid tool arguments: ${validation.errors.join('; ')}`,
                    success: false,
                }
            }

            const registryTool = tool as RegistryAwareToolDefinition
            if (registryTool.namespaceId === 'builtin:files') {
                await runInFileAccessScope(this.config.conversationId, () => preflightFileToolAccess({
                    toolName: registryTool.originalName || tool.name,
                    arguments: args as Record<string, unknown>,
                    conversationId: this.config.conversationId,
                    signal,
                }))
            }

            const timeoutSignal = AbortSignal.timeout(tool.timeout)
            const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
            signal?.throwIfAborted()
            // File tools resolve the conversation's project directory from this scope.
            let execPromise = runInFileAccessScope(this.config.conversationId, () => tool.execute(args, combined))
            execPromise = Promise.race([
                execPromise,
                new Promise<never>((_, reject) => {
                    const onAbort = () => reject(signal?.aborted
                        ? signal.reason || new DOMException('Cancelled', 'AbortError')
                        : new Error(`Tool "${tc.function.name}" timed out after ${Math.round(tool.timeout / 1000)}s`))
                    if (combined.aborted) { onAbort(); return }
                    combined.addEventListener('abort', onAbort, { once: true })
                })
            ])

            const res = await execPromise
            signal?.throwIfAborted()
            if (typeof res === 'string') {
                return { toolCallId: tc.id, name: tc.function.name, output: res, success: true }
            }
            if (res?.loadedTools?.length) {
                this.addLoadedTools(res.loadedTools, res.loadedToolsAfter)
            }
            const images = await this.materializeToolImages(res)
            const imageDataUrls = res?.imageDataUrls?.length
                ? res.imageDataUrls
                : this.imageFileUrlsToDataUrls(images)
            const audioFileUrls = await this.materializeToolAudio(res)
            const hasReturnedMedia = Boolean(images?.length || audioFileUrls?.length || res?.audioDataUrls?.length)
            const serializedResult = JSON.stringify(res)
            const output = res?.output?.trim()
                ? res.output
                : res?.error
                    ? `Error: ${res.error}`
                    : serializedResult === undefined ? '(tool returned no output)' : serializedResult
            return {
                toolCallId: tc.id,
                name: tc.function.name,
                output,
                success: res?.success !== false,
                images,
                imageDataUrls,
                audioDataUrls: res?.audioDataUrls,
                audioFileUrls,
                generatedMedia: hasReturnedMedia && toolReturnsGeneratedMedia(tool),
                structuredContent: res?.structuredContent,
                content: res?.content,
            }
        } catch (err) {
            if (signal?.aborted || (err as Error).name === 'AbortError') throw err
            return { toolCallId: tc.id, name: tc.function.name, output: `Error: ${(err as Error).message}`, success: false }
        }
    }

    /** Save an output too large for the context as session content and offer the tools that read it. */
    private async limitResultOutput(result: ToolCallResult): Promise<ToolCallResult> {
        const tool = this.findToolForCall(result.name)
        const limited = await limitToolOutput({
            conversationId: this.config.conversationId,
            toolName: (tool as RegistryAwareToolDefinition | undefined)?.originalName ?? result.name,
            output: result.output,
        })
        if (limited.output === result.output) return result
        if (limited.ref) this.addLoadedTools(makeSessionContentTools(this.config.conversationId))
        return { ...result, output: limited.output }
    }

    private findToolForCall(name: string): ToolDefinition | undefined {
        const direct = this.config.tools.find(tool => tool.name === name)
        if (direct) return direct

        const originalNameMatches = this.config.tools.filter((tool) => {
            const originalName = (tool as ToolDefinition & { originalName?: string }).originalName
            return originalName === name
        })
        return originalNameMatches.length === 1 ? originalNameMatches[0] : undefined
    }

    private async materializeToolImages(res: ToolResult | undefined): Promise<string[] | undefined> {
        const sources = res?.images?.length ? res.images : res?.imageDataUrls
        if (!sources?.length) return undefined

        try {
            const files = await materializeImageFiles(sources, this.config.conversationId)
            return files.map((file) => file.url)
        } catch (err) {
            console.warn('[media] Failed to materialize tool image:', err instanceof Error ? err.message : err)
            const nonInlineImages = res?.images?.filter((source) => !source.startsWith('data:'))
            return nonInlineImages?.length ? nonInlineImages : undefined
        }
    }

    private async materializeToolAudio(res: ToolResult | undefined): Promise<string[] | undefined> {
        if (!res?.audioDataUrls?.length) return undefined
        try {
            const files = await materializeAudioFiles(res.audioDataUrls, this.config.conversationId)
            return files.map((file) => file.url)
        } catch (err) {
            console.warn('[media] Failed to materialize tool audio:', err instanceof Error ? err.message : err)
            return undefined
        }
    }

    private imageFileUrlsToDataUrls(images: string[] | undefined): string[] | undefined {
        if (!images?.length) return undefined
        const dataUrls: string[] = []
        for (const image of images) {
            const dataUrl = mediaFileUrlToDataUrl(image)
            if (dataUrl) dataUrls.push(dataUrl)
        }
        return dataUrls.length ? dataUrls : undefined
    }

    private addLoadedTools(tools: ToolDefinition[], after?: string): void {
        const existingNames = new Set(this.config.tools.map(tool => tool.name))
        const added: ToolDefinition[] = []
        for (const tool of tools) {
            if (existingNames.has(tool.name)) continue
            added.push(tool)
            existingNames.add(tool.name)
        }
        // Tool definitions lead the cached prompt. Insert loaded tools where the
        // next turn will offer them, so that turn reuses this round's prefix.
        const anchor = after ? this.config.tools.findIndex(tool => tool.name === after) : -1
        if (anchor === -1) this.config.tools.push(...added)
        else this.config.tools.splice(anchor + 1, 0, ...added)
    }

    private isWaitToolCall(tc: ToolCall): boolean {
        const tool = this.findToolForCall(tc.function.name)
        const name = tool ? (tool as ToolDefinition & { originalName?: string }).originalName || tool.name : tc.function.name
        return name === 'schedule_wait'
    }

    private toolRoundBudgetMessage(state: RunState): ChatMessage | undefined {
        const { maxRounds } = this.config
        const remaining = state.toolRoundLimit - state.toolRounds
        // A pending tool batch starts the continuation. Normally the model
        // first sees the new budget just after that batch has run.
        const startingContinuation = state.toolRoundContinuations > 0 && remaining >= maxRounds - 1
        if (!startingContinuation && remaining > Math.ceil(maxRounds / 5)) return

        const continuationsLeft = OPEN_PLAN_MAX_TOOL_ROUND_CONTINUATIONS - state.toolRoundContinuations
        const continuation = state.toolRoundContinuations > 0
            ? `Continuation round ${state.toolRoundContinuations}/${OPEN_PLAN_MAX_TOOL_ROUND_CONTINUATIONS}. `
            : ''
        const current = `${remaining} tool ${remaining === 1 ? 'round remains' : 'rounds remain'} in the current budget.`
        const allowance = continuationsLeft > 0 && this.hasOpenPlanningItems({ requireTaskList: true })
            ? ` Up to ${remaining + continuationsLeft * maxRounds} tool rounds remain in this turn, including continuations if the task list stays open.`
            : ''

        return {
            role: 'user',
            content: `[Orchestrator tool-round budget]\n${continuation}${current}${allowance}`,
            metadata: { contextKind: 'tool-round-budget' },
        }
    }

    private emitPlanningContinuation(taskId: string, iteration: number, attempt: number, toolLimitReached = false): void {
        this.emitStep(taskId, iteration, 'continuing', toolLimitReached
            ? `Open tasks remain — tool-round limit reached, starting continuation round ${attempt}/${OPEN_PLAN_MAX_TOOL_ROUND_CONTINUATIONS}.`
            : `Open tasks remain — starting continuation round ${attempt}.`)
    }

    private hasOpenPlanningItems({ requireTaskList = false }: { requireTaskList?: boolean } = {}): boolean {
        const runId = this.config.planningRunId
        if (!runId || !this.config.isPrimaryExecutor) return false
        // Ending the turn is how a wait starts; the open tasks are still being worked on.
        if (this.waitScheduled) return false
        const state = getPlanningState(runId)
        if (!state || state.status !== 'running') return false
        if (this.config.planningGoal && state.items.length === 0) return !requireTaskList
        return state.items.some((item) => item.status === 'pending' || item.status === 'in_progress')
    }

    private withOpenPlanRecoveryPrompt(messages: ChatMessage[], assistantContent: string): ChatMessage[] {
        const runId = this.config.planningRunId
        const listMissing = this.config.planningGoal && runId && getPlanningState(runId)?.items.length === 0
        return this.maybeTrimContext([
            ...messages,
            { role: 'assistant', content: assistantContent || '' },
            {
                role: 'user',
                content: (listMissing
                    ? [
                        '[Orchestrator recovery]',
                        'This run is a /goal and has no task list yet.',
                        'Call todo_update now with tasks that together cover the whole goal, then work through them.',
                        'Do not merely describe what you will do next.',
                    ]
                    : [
                        '[Orchestrator recovery]',
                        'Your durable task list still contains pending or in-progress work.',
                        'Continue the task now. Use the available tools for any remaining work.',
                        'Before giving the final response, mark every task completed, blocked, or cancelled.',
                        'Do not merely describe what you will do next.',
                    ]).join('\n'),
            },
        ])
    }

    /** Save the assistant's tool-calling message (thinking + content + tool_calls) to DB. */
    private saveAssistantToolCallMessage(
        conversationId: string,
        assistantContent: string,
        thinking: string,
        toolCalls: ToolCall[],
        streamId: string,
    ): void {
        const { agentId, providerId, model } = this.config
        const meta = this.config.eventMeta
        const visibleToolCalls = toolCalls.filter((tc) => isVisibleExecutionTool(tc.function.name))
        if (!visibleToolCalls.length) return
        const id = nanoid()
        const createdAt = Date.now()
        getDb().prepare(
            `INSERT INTO messages (
                id, conversation_id, role, content, content_blocks_json, tool_calls_json, agent_id,
                ma_codename, ma_agent_name, ma_invocation_id,
                provider, model, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
            id, conversationId, 'assistant', assistantContent || '',
            messageContentJson({ id, content: assistantContent || '', thinking }),
            JSON.stringify(visibleToolCalls), agentId || null,
            (meta?.maCodename as string) || null,
            (meta?.maAgentName as string) || null,
            (meta?.maInvocationId as string) || null,
            providerId || null, model || null, createdAt
        )
        publishChatEvent(this.config.broadcast, { conversationId, executionId: this._streamId, payload: {
            type: 'transcript-item', item: messageToTranscriptItem({ id, role: 'assistant', content: assistantContent || '',
                thinking, createdAt, agentId, toolCallIds: visibleToolCalls.map((call) => call.id),
                toolCalls: visibleToolCalls.map((call) => ({ id: call.id, name: call.function.name, arguments: call.function.arguments })),
                maCodename: meta?.maCodename as string | undefined,
                maAgentName: meta?.maAgentName as string | undefined, maInvocationId: meta?.maInvocationId as string | undefined,
                provider: providerId, model }, streamId),
        } })
    }

    /** Save tool result messages to DB and broadcast them to the UI. */
    private saveToolResultMessages(conversationId: string, results: ToolCallResult[]): void {
        const { broadcast, agentId, agentName, agentIconUrl } = this.config
        const meta = this.config.eventMeta
        const db = getDb()
        for (const tr of results) {
            if (!isVisibleExecutionTool(tr.name)) continue
            const toolMsgId = nanoid()
            const now = Date.now()
            db.prepare(
                `INSERT INTO messages (
                    id, conversation_id, role, content, tool_call_id, content_blocks_json, generated_media,
                    agent_id,
                    ma_codename, ma_agent_name, ma_invocation_id,
                    created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
                toolMsgId, conversationId, 'tool', toolContentPreview(tr.output), tr.toolCallId,
                messageContentJson({ id: toolMsgId, content: tr.output, imageDataUrls: tr.images,
                    audioDataUrls: tr.audioFileUrls || tr.audioDataUrls, structuredContent: tr.structuredContent }),
                tr.generatedMedia ? 1 : 0,
                agentId || null,
                (meta?.maCodename as string) || null,
                (meta?.maAgentName as string) || null,
                (meta?.maInvocationId as string) || null,
                now
            )

            publishChatEvent(broadcast, { conversationId, executionId: this._streamId, payload: {
                type: 'transcript-item', item: messageToTranscriptItem({
                    id: toolMsgId, role: 'tool', content: tr.output,
                    toolCallId: tr.toolCallId, toolSuccess: tr.success,
                    agentId, agentName, agentIconUrl,
                    maCodename: meta?.maCodename as string | undefined,
                    maAgentName: meta?.maAgentName as string | undefined,
                    maInvocationId: meta?.maInvocationId as string | undefined,
                    imageDataUrls: tr.images,
                    audioDataUrls: tr.audioFileUrls || tr.audioDataUrls,
                    structuredContent: tr.structuredContent,
                    createdAt: now,
                }, this._streamId),
            } })
        }
    }
}
