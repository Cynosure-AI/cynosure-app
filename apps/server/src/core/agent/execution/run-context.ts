import { getDb } from '../../../db/database.js'
import type { ChatMessage } from '../../gateway/providers/base.provider.js'
import {
    trimMessagesToContextLimit,
    estimateTotalTokens,
    estimateToolDefinitionTokens,
    resolveOutputReserve,
    resolveReasoningReserve,
} from '../context-trimmer.js'
import { trimOldImages } from './context-messages.js'
import type { RunEvents } from './run-events.js'
import type { ResolvedExecutorConfig, RunState, Usage } from './types.js'

/** Fits a run's messages into the context window and reports how much of it is used. */
export class RunContext {
    /** Estimate of the request most recently sent to the model. */
    private lastRequestEstimate = 0
    /** Provider-reported prompt size of the last completed model call, paired with our estimate of that request. */
    private anchor: { promptTokens: number; estimate: number } | null = null

    constructor(
        private readonly config: ResolvedExecutorConfig,
        private readonly events: RunEvents,
    ) {}

    /** Measure the context as it is now, and report it. */
    update(state: RunState, messages: ChatMessage[]): void {
        state.contextTokens = this.project(messages)
        this.publish(state)
    }

    /** Note the request about to be sent, so its reported size can be compared with the estimate. */
    requestSent(messages: ChatMessage[]): void {
        this.lastRequestEstimate = this.estimate(messages)
    }

    requestCompleted(usage: Usage): void {
        if (usage?.promptTokens) {
            this.anchor = { promptTokens: usage.promptTokens, estimate: this.lastRequestEstimate }
        }
    }

    /**
     * Trim context messages if a context window limit is configured.
     */
    trim(messages: ChatMessage[]): ChatMessage[] {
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
    requestedOutputTokens(): number | undefined {
        const output = this.outputReserve()
        const { contextWindow, thinkingEnabled, reasoningEffort } = this.config
        if (output == null || !contextWindow) return output
        return output + resolveReasoningReserve(contextWindow, thinkingEnabled !== false, reasoningEffort)
    }

    private estimate(messages: ChatMessage[]): number {
        return estimateTotalTokens(messages) + estimateToolDefinitionTokens(this.config.tools)
    }

    /** The messages a model request built from `messages` actually sends. */
    requestMessages(messages: ChatMessage[]): ChatMessage[] {
        return this.trim(trimOldImages(messages))
    }

    /**
     * Input tokens the next model request built from `messages` will use.
     * Once a call has completed, its provider-reported prompt size is the anchor
     * and only the change since that request is estimated, so the heuristic's
     * error does not accumulate. Trimming lowers the projection.
     */
    project(messages: ChatMessage[]): number {
        const estimate = this.estimate(this.requestMessages(messages))
        if (!this.anchor) return estimate
        return Math.max(0, this.anchor.promptTokens + estimate - this.anchor.estimate)
    }

    /**
     * Publish context usage to both live clients and persistent conversation
     * metadata so the Context Ring updates during long tool-running turns.
     */
    private publish({ usage, contextTokens, answeredModel }: RunState): void {
        if (this.config.signal?.aborted) return

        if (usage) {
            this.events.chat({ type: 'usage', scope: this.events.scope,
                promptTokens: usage.promptTokens, completionTokens: usage.completionTokens,
                totalTokens: usage.totalTokens,
                cacheReadTokens: usage.cacheReadTokens,
                model: answeredModel,
                contextWindow: this.config.contextWindow,
                contextTokens,
            })
        }
        this.save(contextTokens)
    }

    /**
     * Persist the current context token count on the conversation row so it
     * survives chat switches and page reloads mid-execution.
     * Only the main-agent executor persists — sub-agents share the conversationId
     * but should not overwrite the main agent's context usage.
     */
    private save(tokens: number): void {
        if (!this.config.isPrimaryExecutor) return
        try {
            getDb().prepare('UPDATE conversations SET last_context_tokens = ? WHERE id = ?').run(tokens, this.config.conversationId)
        } catch { /* best-effort — don't crash the execution loop */ }
    }
}
