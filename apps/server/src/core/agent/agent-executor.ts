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
import { isReadOnlyTool, skipToolCalls, ToolRunner } from './execution/tool-runner.js'
import type { AgentExecutorConfig, AgentExecutorResult, ResolvedExecutorConfig, RoundResult, RunState, ToolCallResult } from './execution/types.js'

export type { AgentExecutorConfig, AgentExecutorResult } from './execution/types.js'

/** Maximum tool-use rounds for the main agent before a planning continuation is needed. */
export const MAIN_AGENT_MAX_ROUNDS = 50

/** Consecutive prompts to continue a `/goal` whose task list still has open work. */
const GOAL_RECOVERY_MAX_ATTEMPTS = 3
/** In an ordinary chat the list is only a progress display: one reminder per turn, then the reply stands. */
const TODO_REMINDER_MAX_ATTEMPTS = 1

const ROUND_LIMIT_TOOL_RESULT = 'Not run: the tool-round limit of this turn was reached.'
const TIME_LIMIT_TOOL_RESULT = 'Not run: the time limit of this run was reached.'

/** The calls of a round that may not run, with what the model is told about each. */
interface RefusedCalls {
    results: Map<string, string>
    byUser: boolean
    reason?: string
}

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

    /** The text of every finished round, for a run that ends without a reply. */
    private readonly roundTexts: string[] = []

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
        this.context = new RunContext(this.config, this.events, (tools) => this.tools.addLoadedTools(tools))
        this.steering = new Steering(this.config, this.events)
        this.tools = new ToolRunner(this.config, this.steering)
        this.plan = new OpenPlan(this.config, this.tools)
        this.model = new ModelRounds(this.config, this.events, this.context, this.steering, this.plan)
    }

    /** The visible output of the model round that was still streaming when the run stopped. */
    interruptedReply(): InterruptedReply | null {
        return this.model.interruptedReply()
    }

    /** Everything the run has written so far, for a caller that has to end it early. */
    textSoFar(): string {
        return [...this.roundTexts, this.interruptedReply()?.content ?? '']
            .map((text) => text.trim()).filter(Boolean).join('\n\n')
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

        let currentMessages = [...messages]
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
            // Out of rounds or time: the pending calls are not run, and the model answers with what it has.
            const outOfTime = this.config.outOfTime?.() === true
            const wrapUp = outOfTime || (round >= state.toolRoundLimit && (
                state.toolRoundContinuations >= OPEN_PLAN_MAX_TOOL_ROUND_CONTINUATIONS
                || !this.plan.hasOpenItems({ requireTaskList: true })))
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

            // Tool approval: when no call may run, the model answers next. Otherwise the others run.
            const refused = wrapUp ? null : await this.askApproval(hitlGate, pendingToolCalls, state, round + 1)
            if (refused && refused.results.size === pendingToolCalls.length) {
                this.events.step(state.taskId, round + 1, 'denied', refused.reason || 'Tool call denied')
                currentMessages.push(
                    assistantTurn({ content: state.content, toolCalls: pendingToolCalls, reasoning: state.reasoning }),
                    ...pendingToolCalls.map(tc => ({ role: 'tool' as const, content: refused.results.get(tc.id)!, toolCallId: tc.id })),
                    ...denialPrompt(refused),
                )
                this.absorbRound(state, currentMessages, await this.model.stream(currentMessages, state))
                continue
            }

            const skipped = wrapUp ? (outOfTime ? TIME_LIMIT_TOOL_RESULT : ROUND_LIMIT_TOOL_RESULT) : undefined
            await this.answerToolCalls(state, currentMessages, pendingToolCalls, round + 1, { skipped, refused: refused?.results })
            if (refused) currentMessages.push(...denialPrompt(refused))

            if (wrapUp) {
                currentMessages.push(orchestratorMessage([
                    outOfTime ? '[Orchestrator time limit]' : '[Orchestrator tool-round limit]',
                    `This turn has used all its ${outOfTime ? 'time' : 'tool rounds'}. Your last tool calls were not run, and no more can be made.`,
                    'Answer the user now with what you have, and say plainly what is unfinished.',
                ]))
            }
            this.absorbRound(state, currentMessages, await this.model.stream(currentMessages, state, { finalAnswer: wrapUp }))
            if (wrapUp) {
                state.pendingToolCalls = undefined
                if (!state.content.trim()) {
                    throw outOfTime
                        ? new Error('Agent reached its time limit before producing a final response.')
                        : new MaxToolRoundsExceededError(state.toolRoundLimit)
                }
                state.limitReached ??= outOfTime ? 'time' : 'tool-rounds'
                break
            }
            currentMessages = await this.recoverOpenPlan(state, currentMessages, round + 2)
        }
    }

    /**
     * Run a round's tool calls except the refused ones, or skip all of them
     * when the run is at a limit, with `skipped` as their result.
     * Saves and shows the calls and their results, and adds both to the context.
     */
    private async answerToolCalls(
        state: RunState,
        messages: ChatMessage[],
        toolCalls: ToolCall[],
        iteration: number,
        { skipped, refused }: { skipped?: string; refused?: ReadonlyMap<string, string> },
    ): Promise<void> {
        const { taskId } = state

        // Save assistant message (thinking + tool calls) before executing tools
        // so timestamps precede any sub-agent messages produced during execution.
        const row = this.transcript.assistant(state, toolCalls)
        const turn = assistantTurn({ content: state.content, toolCalls, reasoning: state.reasoning }, row)
        this.context.update(state, [...messages, turn])

        this.events.step(taskId, iteration, 'executing', skipped
            ? 'Limit reached — asking for a final answer.'
            : `Executing ${toolCalls.length} tool(s)...`)

        // Sub-agents report as each one returns; everything else once the round is done.
        const reported = new Set<ToolCallResult>()
        const results = skipped
            ? skipToolCalls(toolCalls, skipped)
            : await this.tools.run(toolCalls, (result) => {
                reported.add(result)
                this.events.toolResults(taskId, iteration, [result])
            }, refused)
        this.config.signal?.throwIfAborted()

        for (const tr of results) {
            if (tr.generatedMedia && tr.images?.length) state.images.push(...tr.images)
        }
        this.events.toolResults(taskId, iteration, results.filter((tr) => !reported.has(tr)))
        const resultRows = this.transcript.toolResults(results)

        // Append tool results to context (with multimodal content for LLM vision)
        messages.push(turn)
        for (const [index, tr] of results.entries()) {
            messages.push(toolResultMessage(tr, resultRows[index]))
            this.context.update(state, messages)
        }
    }

    /** Take a finished model round into the run's state and report the new context size. */
    private absorbRound(state: RunState, messages: ChatMessage[], round: RoundResult): void {
        state.content = round.content
        this.roundTexts.push(round.content)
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
            messages = [
                ...messages, assistantTurn({ content: state.content, reasoning: state.reasoning }), this.plan.prompt(),
            ]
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
     * Ask for approval of a round's pending tool calls. Returns null when all
     * may run, otherwise the ones that may not. After the user denies a call,
     * only read-only calls of the same round still run: the others were planned
     * together with what the user just turned down.
     */
    private async askApproval(
        hitlGate: ReturnType<typeof getHITLGate>,
        pendingToolCalls: ToolCall[],
        state: RunState,
        iteration: number,
    ): Promise<RefusedCalls | null> {
        const { conversationId, signal, gateway, providerId, model } = this.config
        const { taskId } = state

        if (this.config.hitl) this.events.step(taskId, iteration, 'awaiting-approval', 'Checking tool approvals...')

        const approval = await hitlGate.requestApproval(taskId, pendingToolCalls, signal, conversationId, this.config.tools, {
            autoApprove: !this.config.hitl,
            review: (calls) => reviewToolCalls({ gateway, chatModel: { providerId, model }, conversationId, calls, signal }),
        })
        if (approval.approved) return null

        const reason = approval.reason?.trim()
        const refusals = new Map((approval.refusals ?? pendingToolCalls.map((tc) => ({ callId: tc.id, by: 'user' as const })))
            .map(({ callId, by }) => [callId, by]))
        const byUser = [...refusals.values()].includes('user')
        const results = new Map<string, string>()
        for (const tc of pendingToolCalls) {
            const by = refusals.get(tc.id)
            if (by === 'user') {
                results.set(tc.id, reason
                    ? `[DENIED] User rejected this tool call. Reason: "${reason}"`
                    : '[DENIED] User rejected this tool call.')
            } else if (by) {
                // Next to a denial, `reason` is what the user said.
                results.set(tc.id, `[BLOCKED] Not run. ${byUser || !reason ? 'The permission mode of this chat does not allow it' : reason}. Do not retry it; the user can change the mode.`)
            } else if (byUser && !isReadOnlyTool(this.tools.findTool(tc.function.name))) {
                results.set(tc.id, 'Not run, because the user denied another call of the same round. Call it again only if it still makes sense without that one.')
            }
        }
        return { results, byUser, reason }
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

/** Tells the model how to go on after the user denied a call. A blocked call's result says enough. */
function denialPrompt({ byUser, reason }: RefusedCalls): ChatMessage[] {
    if (!byUser) return []
    return [orchestratorMessage([reason
        ? `I denied that action because: ${reason}. Please take a completely different approach that respects this constraint, or answer directly from what you already know.`
        : 'I denied that tool call. Please take a different approach or answer directly. Do not retry the denied tool(s).'])]
}
