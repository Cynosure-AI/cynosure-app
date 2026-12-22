import { nanoid } from 'nanoid'
import { IncompleteModelResponseError, type ChatMessage, type CompletionRequest, type ReasoningReplay, type StreamChunk, type ToolCall } from '../../gateway/providers/base.provider.js'
import { isContextOverflowError } from '../../gateway/context-overflow.js'
import { materializeImageFiles } from '../../media/media-files.js'
import type { OpenPlan } from './open-plan.js'
import type { RunContext } from './run-context.js'
import type { RunEvents } from './run-events.js'
import type { Steering } from './steering.js'
import type { ResolvedExecutorConfig, RoundResult, RunState, Usage } from './types.js'

/** One retry for model-only continuation rounds after tools have already run. */
const MODEL_ROUND_MAX_ATTEMPTS = 2
/** Added to a reply the model could not finish within its output limit. */
const OUTPUT_LIMIT_NOTE = '*(This reply was cut off: the model reached its output limit.)*'

/** What a round had streamed when the run stopped. */
export interface InterruptedReply {
    content: string
    thinking: string
    images: string[]
    /** The model that was answering, when the provider routed the request to another one. */
    model?: string
}

/** Asks the model for its next reply and streams it to the user. */
export class ModelRounds {
    /** Output of the model round currently streaming; cleared once the round completes. */
    private roundInProgress: InterruptedReply | null = null

    constructor(
        private readonly config: ResolvedExecutorConfig,
        private readonly events: RunEvents,
        private readonly context: RunContext,
        private readonly steering: Steering,
        private readonly plan: OpenPlan,
    ) {}

    /**
     * The visible output of the model round that was still streaming when the
     * run stopped, so a cancelled turn can keep what the user already saw.
     * Completed rounds are excluded: they are saved through the normal paths.
     */
    interruptedReply(): InterruptedReply | null {
        const round = this.roundInProgress
        // Reasoning counts too: a Stop during a long thinking phase must not discard what the user watched stream.
        if (!round || (!round.content.trim() && !round.thinking.trim() && round.images.length === 0)) return null
        return { content: round.content, thinking: round.thinking, images: [...round.images], ...(round.model ? { model: round.model } : {}) }
    }

    /**
     * Stream one model round. In 'single' mode every round writes to the run's
     * stream, reset first; in 'per-round' mode each round gets its own stream.
     * The first round writes to the stream run() opened, and run() closes it.
     * A transport failure is retried once with a fresh request; tools already
     * executed are not repeated. A request the provider refuses as too long is
     * shortened and sent once more. A reply cut off by the output limit is kept.
     * `messages` changes in place when it has to be shortened.
     * With `finalAnswer` the model may not call tools.
     */
    async stream(
        messages: ChatMessage[],
        state: RunState,
        { first = false, finalAnswer = false }: { first?: boolean; finalAnswer?: boolean } = {},
    ): Promise<RoundResult> {
        let streamId = state.streamId
        let lastError: Error | undefined
        let overflow: Error | undefined
        let maxAttempts = MODEL_ROUND_MAX_ATTEMPTS

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            this.config.signal?.throwIfAborted()
            await this.steering.apply(messages, streamId)
            try {
                await this.context.fit(messages)
            } catch (error) {
                this.config.signal?.throwIfAborted()
                // The provider's own message explains an overflow better than our budget does.
                throw overflow ?? error
            }
            // The first attempt of the first round streams into the stream run() opened.
            const ownsStream = !first || attempt > 1
            if (ownsStream) {
                if (this.config.streamMode === 'per-round') {
                    streamId = nanoid()
                    this.events.streamStart(streamId)
                } else {
                    this.events.chat({ type: 'stream-reset', streamId, scope: this.events.scope })
                }
            }

            const signal = this.steering.modelSignal()
            const result = await this.consumeStream(this.createStream(messages, state, signal, finalAnswer), streamId, signal)
            this.steering.modelRequestEnded()
            this.config.signal?.throwIfAborted()

            if (this.steering.requested) {
                await this.steering.apply(messages, streamId)
                attempt--
                continue
            }

            const truncated = result.error instanceof IncompleteModelResponseError
                && result.error.outputLimitReached && result.content.trim() !== ''
            if (truncated) {
                // What the user watched stream stays, marked as cut off. The round is over.
                const note = `\n\n${OUTPUT_LIMIT_NOTE}`
                result.content += note
                this.events.chat({ type: 'content-delta', streamId, scope: this.events.scope, block: { type: 'text', text: note } })
                this.roundInProgress = null
            }

            if (!result.error || truncated) {
                if (this.config.streamMode === 'per-round' && !first) this.events.streamEnd(streamId)
                return {
                    content: result.content,
                    thinking: result.thinking,
                    images: result.images,
                    toolCalls: truncated ? undefined : result.toolCalls,
                    reasoning: result.reasoning,
                    usage: result.usage,
                    model: result.model,
                    truncated,
                    streamId,
                }
            }

            lastError = result.error
            const cancelled = this.config.signal?.aborted === true
            if (this.config.streamMode === 'per-round') this.events.streamEnd(streamId, { cancelled })
            if (cancelled) throw result.error

            if (isContextOverflowError(result.error) && !result.content.trim()) {
                if (overflow || !this.context.requestOverflowed()) throw result.error
                console.warn('[agent] The request was too long for the model; shortening it:', result.error.message)
                overflow = result.error
                maxAttempts++
                continue
            }

            // Deterministic provider terminal states will not improve if the exact
            // request is repeated. Transport failures may be routed successfully on
            // one fresh model-only attempt.
            if (result.error instanceof IncompleteModelResponseError) {
                throw result.error
            }
            if (attempt < maxAttempts) {
                console.warn(
                    `[agent] Model round interrupted; retrying (${attempt}/${maxAttempts - 1}):`,
                    result.error.message,
                )
            }
        }

        throw lastError ?? new Error('Model round failed without an error.')
    }

    /**
     * Create a gateway stream from the current messages, with old images trimmed.
     */
    private createStream(messages: ChatMessage[], state: RunState, modelSignal: AbortSignal, finalAnswer: boolean): AsyncIterable<StreamChunk> {
        this.config.signal?.throwIfAborted()
        const { gateway, tools, model, temperature, thinkingEnabled, reasoningEffort, providerId, conversationId, agentId } = this.config
        const maxTokens = this.context.requestedOutputTokens()
        const requestMessages = this.context.requestMessages(messages)
        const budget = finalAnswer ? undefined : this.plan.roundBudgetMessage(state)
        // Add this short note within the context safety margin. Keeping it out
        // of history preserves the active user request during trimming.
        const modelMessages = budget ? [...requestMessages, budget] : requestMessages
        this.context.requestSent(modelMessages)
        const request: CompletionRequest = {
            messages: modelMessages,
            model,
            tools: tools.length ? tools : undefined,
            // The tools stay declared: the conversation refers to them, and removing them would lose the cached prompt.
            ...(finalAnswer && tools.length ? { toolChoice: { type: 'none' as const } } : {}),
            temperature,
            maxTokens,
            thinkingEnabled,
            reasoningEffort,
            signal: modelSignal,
            // Sub-agents share the conversation id but not its prompt prefix.
            promptCacheKey: agentId ? `${conversationId}:${agentId}` : conversationId,
        }
        return gateway.streamComplete(request, providerId)
    }

    /**
     * Consume a streaming LLM response, broadcasting chunks and accumulating results.
     * Returns partial state on error (via `error` field) so callers can close the
     * active stream and either retry a model-only continuation or fail the run.
     */
    private async consumeStream(
        stream: AsyncIterable<StreamChunk>,
        streamId: string,
        signal?: AbortSignal,
    ): Promise<{
        content: string
        thinking: string
        images: string[]
        toolCalls: ToolCall[] | undefined
        reasoning?: ReasoningReplay
        usage: Usage
        model?: string
        error?: Error
    }> {
        const { conversationId } = this.config
        let content = ''
        let thinking = ''
        const images: string[] = []
        let toolCalls: ToolCall[] | undefined
        let reasoning: ReasoningReplay | undefined
        let usage: Usage
        let completed = false
        const round: InterruptedReply = { content: '', thinking: '', images }
        this.roundInProgress = round

        try {
            for await (const chunk of stream) {
                signal?.throwIfAborted()
                if (chunk.model) round.model = chunk.model
                if (chunk.content) {
                    content += chunk.content
                    round.content = content
                    this.events.chat({ type: 'content-delta', streamId, scope: this.events.scope, block: { type: 'text', text: chunk.content } })
                }
                if (chunk.thinking) {
                    thinking += chunk.thinking
                    round.thinking = thinking
                    this.events.chat({ type: 'content-delta', streamId, scope: this.events.scope, block: { type: 'reasoning', text: chunk.thinking } })
                }
                if (chunk.imagePending) {
                    this.events.chat({ type: 'media-pending', streamId, scope: this.events.scope, media: { kind: 'image' } })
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
                    this.events.chat({ type: 'media-added', streamId, scope: this.events.scope,
                        blocks: imageUrls.map((url) => ({ type: 'image', mediaId: url, url })) })
                }
                if (chunk.toolCalls?.length) toolCalls = chunk.toolCalls
                if (chunk.reasoning) reasoning = chunk.reasoning
                if (chunk.usage) usage = chunk.usage
                if (chunk.done) {
                    completed = true
                    break
                }
            }
        } catch (err) {
            return { content, thinking, images, toolCalls, usage, model: round.model, error: err as Error }
        }

        if (!completed) {
            const error = new Error('Model stream ended before a terminal completion event.')
            return {
                content,
                thinking,
                images,
                toolCalls,
                usage,
                model: round.model,
                error,
            }
        }

        this.roundInProgress = null
        this.context.requestCompleted(usage)
        return { content, thinking, images, toolCalls, reasoning, usage, model: round.model }
    }
}
