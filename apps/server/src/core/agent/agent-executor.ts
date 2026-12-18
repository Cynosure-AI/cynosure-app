import { nanoid } from 'nanoid'
import { getHITLGate } from './hitl-gate.js'
import { reviewToolCalls } from './approval-review.js'
import { EMPTY_REPLY } from './agent-reply.js'
import type { ChatMessage, ToolCall } from '../gateway/providers/base.provider.js'
import { publishExecutionMarker, publishToolCalls } from '../chat/execution-events.js'
import { makeSessionContentTools } from '../tools/builtin/session-content-tools.js'
import { listSessionContent } from '../tools/session-content.js'
import { accumulateUsage, assistantTurn, orchestratorMessage, toolResultMessage } from './execution/context-messages.js'
import { ModelRounds, type InterruptedReply } from './execution/model-rounds.js'
import { OpenPlan, OPEN_PLAN_MAX_TOOL_ROUND_CONTINUATIONS } from './execution/open-plan.js'
import { RunContext } from './execution/run-context.js'
import { RunEvents } from './execution/run-events.js'
import { RunTranscript } from './execution/run-transcript.js'
import { Steering } from './execution/steering.js'
import { skipToolCalls, ToolRunner } from './execution/tool-runner.js'
import type { AgentExecutorConfig, AgentExecutorResult, ResolvedExecutorConfig, RoundResult, RunState, ToolCallResult } from './execution/types.js'

export type { AgentExecutorConfig, AgentExecutorResult } from './execution/types.js'

/** Maximum tool-use rounds for the main agent before a planning continuation is needed. */
export const MAIN_AGENT_MAX_ROUNDS = 50

/** Consecutive prompts to continue a `/goal` whose task list still has open work. */
const GOAL_RECOVERY_MAX_ATTEMPTS = 3
/** In an ordinary chat the list is only a progress display: one reminder per turn, then the reply stands. */
const TODO_REMINDER_MAX_ATTEMPTS = 1

const ROUND_LIMIT_TOOL_RESULT = 'Not run: the tool-round limit of this turn was reached.'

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

/**
 * Shared agent execution engine.
 * Implements a direct tool-calling loop with streaming, optional HITL approval,
 * DB persistence, and EventBus emissions for the agent timeline.
 *
 * Used by chat, cron, and future trigger types. This file holds the loop; the
 * parts it works with are in `execution/`.
 */
export class AgentExecutor {
    private readonly config: ResolvedExecutorConfig
    private readonly events: RunEvents
    private readonly transcript: RunTranscript
    private readonly context: RunContext
    private readonly steering: Steering
    private readonly tools: ToolRunner
    private readonly plan: OpenPlan
    private readonly model: ModelRounds

    private _lastStreamId?: string
    get lastStreamId(): string { return this._lastStreamId || this.streamId }

    /** The primary streamId (useful for callers that need it for cancel/error handling). */
    readonly streamId: string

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
        this.streamId = config.streamId ?? nanoid()
        this.events = new RunEvents(this.config, this.streamId)
        this.transcript = new RunTranscript(this.config, this.events, this.streamId)
        this.context = new RunContext(this.config, this.events)
        this.steering = new Steering(this.config, this.events)
        this.tools = new ToolRunner(this.config, this.steering)
        this.plan = new OpenPlan(this.config, this.tools)
        this.model = new ModelRounds(this.config, this.events, this.context, this.steering, this.plan)
    }

    /** The visible output of the model round that was still streaming when the run stopped. */
    interruptedReply(): InterruptedReply | null {
        return this.model.interruptedReply()
    }

    /** Interrupt only the current model request. In-flight tools keep the global signal. */
    requestSteering(): void {
        this.steering.request()
    }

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
            this.tools.addLoadedTools(makeSessionContentTools(conversationId))
        }

        let currentMessages = this.context.trim([...messages])
        const state: RunState = {
            taskId,
            content: '', thinking: '', lastRoundThinking: '', images: [], pendingToolCalls: undefined,
            reasoning: undefined, earlierReplies: [], limitReached: undefined,
            usage: undefined, answeredModel: this.config.model, contextTokens: this.context.project(currentMessages),
            streamId: this.streamId, recoveryAttempts: 0,
            toolRounds: 0, toolRoundLimit: this.config.maxRounds, toolRoundContinuations: 0,
        }

        // --- Phase 1: the first answer, and any recovery while planned tasks are still open ---
        this.events.streamStart(state.streamId)
        try {
            this.absorbRound(state, currentMessages, await this.model.stream(currentMessages, state, { first: true }))
        } catch (err) {
            // Close the stream before re-throwing so the frontend's streaming
            // message isn't left open for the next stream to reuse. In
            // 'per-round' mode the failed attempt already closed its own stream.
            if (this.config.streamMode === 'single') this.events.streamEnd(state.streamId, { cancelled: this.config.signal?.aborted })
            throw err
        }
        try {
            currentMessages = await this.recoverOpenPlan(state, currentMessages, 1)
        } catch (err) {
            this.events.streamEnd(state.streamId, this.endFields(state))
            throw err
        }

        // No tool calls → done
        if (!state.pendingToolCalls?.length) {
            this.events.streamEnd(state.streamId, this.endFields(state))
            const content = state.content || (state.earlierReplies.length ? EMPTY_REPLY : '')
            return this.buildResult(state, content, state.thinking)
        }

        // --- Phase 2: Tool-calling loop ---
        if (this.config.streamMode === 'per-round') {
            this.events.streamEnd(state.streamId)
        }

        this.events.execution((scope) => publishExecutionMarker(scope, 'started', { taskId }))

        let loopCompleted = false
        try {
            await this.runToolRounds(state, currentMessages)
            this.config.signal?.throwIfAborted()
            loopCompleted = true
        } finally {
            this._lastStreamId = state.streamId
            // Guarantee stream-end is always sent even if an error escapes the loop
            this.events.streamEnd(state.streamId, {
                ...this.endFields(state),
                images: state.images.length ? state.images : undefined,
                cancelled: this.config.signal?.aborted,
            })
            if (loopCompleted) this.events.execution((scope) => publishExecutionMarker(scope, 'completed', { taskId }))
        }

        return this.buildResult(state, state.content || EMPTY_REPLY, state.lastRoundThinking)
    }

    /** Run the pending tool calls and ask the model again, until it stops calling tools or runs out of rounds. */
    private async runToolRounds(state: RunState, currentMessages: ChatMessage[]): Promise<void> {
        const hitlGate = getHITLGate()

        for (let round = 0; state.pendingToolCalls?.length; round++) {
            if (this.config.signal?.aborted) break
            // Out of rounds: the pending calls are not run, and the model answers with what it has.
            const wrapUp = round >= state.toolRoundLimit && (
                state.toolRoundContinuations >= OPEN_PLAN_MAX_TOOL_ROUND_CONTINUATIONS
                || !this.plan.hasOpenItems({ requireTaskList: true }))
            if (round >= state.toolRoundLimit && !wrapUp) {
                state.toolRoundContinuations++
                state.toolRoundLimit += this.config.maxRounds
                this.emitContinuation(state, round + 1, state.toolRoundContinuations, true)
                // Keep pending tool calls and their context: the model has
                // already chosen how to continue, so no recovery prompt is needed.
            }
            if (await this.steering.apply(currentMessages, state.streamId)) {
                this.absorbRound(state, currentMessages, await this.model.stream(currentMessages, state))
                if (!state.pendingToolCalls?.length) break
            }
            const pendingToolCalls: ToolCall[] = state.pendingToolCalls ?? []
            if (!wrapUp) state.toolRounds = round + 1
            // A tool call proves the continuation succeeded. A goal's next
            // premature stop gets a fresh consecutive-recovery budget.
            if (this.config.planningGoal) state.recoveryAttempts = 0

            this.events.step(state.taskId, round + 1, 'choosing-tools', 'Selecting tools...')
            this.events.execution((scope) => publishToolCalls(scope, state.taskId, round + 1,
                pendingToolCalls.map(tc => ({ id: tc.id, name: tc.function.name, arguments: tc.function.arguments }))))

            // Tool approval: a denial gets the model's next answer instead of running the tools.
            if (!wrapUp) {
                const denied = await this.askApproval(hitlGate, pendingToolCalls, currentMessages, state, round + 1)
                if (denied) {
                    this.absorbRound(state, currentMessages, denied)
                    continue
                }
            }

            await this.answerToolCalls(state, currentMessages, pendingToolCalls, round + 1, wrapUp)

            if (wrapUp) {
                currentMessages.push(orchestratorMessage([
                    '[Orchestrator tool-round limit]',
                    'This turn has used all its tool rounds. Your last tool calls were not run, and no more can be made.',
                    'Answer the user now with what you have, and say plainly what is unfinished.',
                ]))
            }
            currentMessages = this.context.trim(currentMessages)
            this.absorbRound(state, currentMessages, await this.model.stream(currentMessages, state, { finalAnswer: wrapUp }))
            if (wrapUp) {
                state.pendingToolCalls = undefined
                if (!state.content.trim()) throw new MaxToolRoundsExceededError(state.toolRoundLimit)
                state.limitReached ??= 'tool-rounds'
                break
            }
            currentMessages = await this.recoverOpenPlan(state, currentMessages, round + 2)
        }
    }

    /**
     * Run a round's tool calls, or skip them when the run is out of rounds.
     * Saves and shows the calls and their results, and adds both to the context.
     */
    private async answerToolCalls(
        state: RunState,
        messages: ChatMessage[],
        toolCalls: ToolCall[],
        iteration: number,
        outOfRounds: boolean,
    ): Promise<void> {
        const { taskId } = state
        const turn = assistantTurn({ content: state.content, toolCalls, reasoning: state.reasoning })

        // Save assistant message (thinking + tool calls) before executing tools
        // so timestamps precede any sub-agent messages produced during execution.
        this.transcript.assistant(state, toolCalls)
        this.context.update(state, [...messages, turn])

        this.events.step(taskId, iteration, 'executing', outOfRounds
            ? 'Tool-round limit reached — asking for a final answer.'
            : `Executing ${toolCalls.length} tool(s)...`)

        // Sub-agents report as each one returns; everything else once the round is done.
        const reported = new Set<ToolCallResult>()
        const results = outOfRounds
            ? skipToolCalls(toolCalls, ROUND_LIMIT_TOOL_RESULT)
            : await this.tools.run(toolCalls, (result) => {
                reported.add(result)
                this.events.toolResults(taskId, iteration, [result])
            })
        this.config.signal?.throwIfAborted()

        for (const tr of results) {
            if (tr.generatedMedia && tr.images?.length) state.images.push(...tr.images)
        }
        this.events.toolResults(taskId, iteration, results.filter((tr) => !reported.has(tr)))
        this.transcript.toolResults(results)

        // Append tool results to context (with multimodal content for LLM vision)
        messages.push(turn)
        for (const tr of results) {
            messages.push(toolResultMessage(tr))
            this.context.update(state, messages)
        }
    }

    /** Take a finished model round into the run's state and report the new context size. */
    private absorbRound(state: RunState, messages: ChatMessage[], round: RoundResult): void {
        state.content = round.content
        state.thinking += round.thinking
        state.lastRoundThinking = round.thinking
        state.images.push(...round.images)
        state.pendingToolCalls = round.toolCalls
        state.reasoning = round.reasoning
        state.answeredModel = round.model ?? this.config.model
        state.limitReached = round.truncated ? 'output' : undefined
        state.usage = accumulateUsage(state.usage, round.usage)
        if (this.config.streamMode === 'per-round' && round.streamId) state.streamId = round.streamId
        this.context.update(state, [...messages, assistantTurn(round)])
    }

    /**
     * The model stopped calling tools while planned tasks are still open. Its
     * reply is kept, and it is prompted to continue. A `/goal` must finish its
     * list, so it is prompted several times in a row and then fails; any other
     * run is reminded once and then ends normally. Returns the context with
     * the prompts added.
     */
    private async recoverOpenPlan(state: RunState, messages: ChatMessage[], iteration: number): Promise<ChatMessage[]> {
        const strict = this.config.planningGoal === true
        const maxAttempts = strict ? GOAL_RECOVERY_MAX_ATTEMPTS : TODO_REMINDER_MAX_ATTEMPTS
        while (!state.pendingToolCalls?.length && this.plan.hasOpenItems()) {
            if (!strict && (state.recoveryAttempts >= maxAttempts || state.limitReached)) break
            this.keepReply(state)
            if (state.recoveryAttempts >= maxAttempts) throw new IncompletePlanningRunError()
            state.recoveryAttempts++
            this.emitContinuation(state, iteration, state.recoveryAttempts)
            messages = this.context.trim([
                ...messages, assistantTurn({ content: state.content, reasoning: state.reasoning }), this.plan.prompt(),
            ])
            this.absorbRound(state, messages, await this.model.stream(messages, state))
        }
        return messages
    }

    /** Save a reply that another round follows, so it is neither lost nor replaced by the next one. */
    private keepReply(state: RunState): void {
        if (!state.content.trim()) return
        state.earlierReplies.push(state.content)
        this.transcript.assistant(state)
    }

    /**
     * Ask for approval of a round's pending tool calls. Returns null when they
     * are approved; on a denial, tells the model and returns its next round.
     */
    private async askApproval(
        hitlGate: ReturnType<typeof getHITLGate>,
        pendingToolCalls: ToolCall[],
        currentMessages: ChatMessage[],
        state: RunState,
        iteration: number,
    ): Promise<RoundResult | null> {
        const { conversationId, signal, gateway, providerId, model } = this.config
        const { taskId } = state

        if (this.config.hitl) this.events.step(taskId, iteration, 'awaiting-approval', 'Checking tool approvals...')

        const approval = await hitlGate.requestApproval(taskId, pendingToolCalls, signal, conversationId, this.config.tools, {
            autoApprove: !this.config.hitl,
            review: (calls) => reviewToolCalls({ gateway, chatModel: { providerId, model }, conversationId, calls, signal }),
        })
        if (approval.approved) return null

        const reason = approval.reason?.trim()
        this.events.step(taskId, iteration, 'denied', reason || 'Tool call denied')

        currentMessages.push(
            assistantTurn({ content: state.content, toolCalls: pendingToolCalls, reasoning: state.reasoning }),
            ...pendingToolCalls.map(tc => ({
                role: 'tool' as const,
                content: reason
                    ? `[DENIED] User rejected this tool call. Reason: "${reason}"`
                    : `[DENIED] User rejected this tool call.`,
                toolCallId: tc.id,
            })),
            orchestratorMessage([reason
                ? `I denied that action because: ${reason}. Please take a completely different approach that respects this constraint, or answer directly from what you already know.`
                : `I denied that tool call. Please take a different approach or answer directly. Do not retry the denied tool(s).`]),
        )

        return this.model.stream(this.context.trim(currentMessages), state)
    }

    private emitContinuation(state: RunState, iteration: number, attempt: number, toolLimitReached = false): void {
        this.events.step(state.taskId, iteration, 'continuing', toolLimitReached
            ? `Open tasks remain — tool-round limit reached, starting continuation round ${attempt}/${OPEN_PLAN_MAX_TOOL_ROUND_CONTINUATIONS}.`
            : `Open tasks remain — starting continuation round ${attempt}.`)
    }

    private endFields(state: RunState) {
        return { usage: state.usage, model: state.answeredModel, contextTokens: state.contextTokens }
    }

    private buildResult(state: RunState, content: string, thinking: string): AgentExecutorResult {
        return {
            content, thinking, usage: state.usage, contextTokens: state.contextTokens, toolRounds: state.toolRounds,
            images: state.images, provider: this.config.providerId, model: this.config.model, answeredModel: state.answeredModel,
            ...(state.reasoning ? { reasoning: state.reasoning } : {}),
            ...(state.earlierReplies.length ? { earlierReplies: state.earlierReplies } : {}),
            ...(state.limitReached ? { limitReached: state.limitReached } : {}),
        }
    }
}
