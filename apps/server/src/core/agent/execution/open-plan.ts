import type { ChatMessage } from '../../gateway/providers/base.provider.js'
import { getPlanningState } from '../planning-state.js'
import { orchestratorMessage } from './context-messages.js'
import type { ToolRunner } from './tool-runner.js'
import type { ResolvedExecutorConfig, RunState } from './types.js'

/** Additional tool-round budgets allowed for an unfinished task list in one turn. */
export const OPEN_PLAN_MAX_TOOL_ROUND_CONTINUATIONS = 3

/** The run's task list, as far as it decides whether the run goes on. */
export class OpenPlan {
    constructor(
        private readonly config: ResolvedExecutorConfig,
        private readonly tools: ToolRunner,
    ) {}

    /** Tells the model how many tool rounds it has left, once that matters. */
    roundBudgetMessage(state: RunState): ChatMessage | undefined {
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
        const allowance = continuationsLeft > 0 && this.hasOpenItems({ requireTaskList: true })
            ? ` Up to ${remaining + continuationsLeft * maxRounds} tool rounds remain in this turn, including continuations if the task list stays open.`
            : ''

        return {
            role: 'user',
            content: `[Orchestrator tool-round budget]\n${continuation}${current}${allowance}`,
            metadata: { contextKind: 'tool-round-budget', ephemeral: true },
        }
    }

    /** Whether planned work is still open. A `/goal` without a list counts too, unless `requireTaskList` is set. */
    hasOpenItems({ requireTaskList = false }: { requireTaskList?: boolean } = {}): boolean {
        const runId = this.config.planningRunId
        if (!runId || !this.config.isPrimaryExecutor) return false
        // Ending the turn is how a wait starts; the open tasks are still being worked on.
        if (this.tools.waitScheduled) return false
        const state = getPlanningState(runId)
        if (!state || state.status !== 'running') return false
        if (this.config.planningGoal && state.items.length === 0) return !requireTaskList
        return state.items.some((item) => item.status === 'pending' || item.status === 'in_progress')
    }

    /** Ask the model to deal with its open tasks, naming them: it cannot see the list itself. */
    prompt(): ChatMessage {
        const items = this.config.planningRunId ? getPlanningState(this.config.planningRunId)?.items ?? [] : []
        const openItems = items
            .filter((item) => item.status === 'pending' || item.status === 'in_progress')
            .map((item) => `- ${item.title} (${item.status})`)

        if (!this.config.planningGoal) {
            return orchestratorMessage([
                '[Orchestrator reminder]',
                'Your reply above has been shown to the user, but your todo list still has open tasks:',
                ...openItems,
                'If work is left, continue it now with the available tools.',
                'If it is done, call todo_update to mark each task completed, blocked, or cancelled. If you are waiting for the user, leave the list as it is.',
                'Then close with one short sentence. Do not repeat your reply.',
            ])
        }
        if (!items.length) {
            return orchestratorMessage([
                '[Orchestrator recovery]',
                'This run is a /goal and has no task list yet.',
                'Call todo_update now with tasks that together cover the whole goal, then work through them.',
                'Do not merely describe what you will do next.',
            ])
        }
        return orchestratorMessage([
            '[Orchestrator recovery]',
            'Your task list still contains unfinished work:',
            ...openItems,
            'Continue the task now. Use the available tools for any remaining work.',
            'Before giving the final response, mark every task completed, blocked, or cancelled.',
            'Do not merely describe what you will do next.',
        ])
    }
}
