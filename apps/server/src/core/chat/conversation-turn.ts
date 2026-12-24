/**
 * One agent turn in a conversation, shared by the chat route, messaging
 * channels and scheduled runs: plan, record the settings, fit the context,
 * run the agent, and save the reply. A Stop keeps what was already streamed;
 * a failure is saved as an error reply. Each surface adds its own input
 * handling before and delivery after.
 */
import { getDb } from '../../db/database.js'
import { AgentExecutor, MAIN_AGENT_MAX_ROUNDS, type AgentExecutorResult } from '../agent/agent-executor.js'
import { completeReply } from '../agent/agent-reply.js'
import { applyContextStrategy, createHistorySummarizer } from '../agent/context-compactor.js'
import { closePlanningRun, interruptPlanningRun } from '../agent/planning-state.js'
import { planExecution, type PlannedExecution } from '../agent/pre-execution/execution-planner.js'
import type { RunSettings } from '../agent/run-settings.js'
import type { LLMGateway } from '../gateway/gateway.js'
import type { ChatMessage } from '../gateway/providers/base.provider.js'
import { answerQuestionsByMessage } from '../tools/builtin/ask-user.js'
import type { ToolRegistry } from '../tools/tool-registry.js'
import { resolveContextWindow } from './attachment-context.js'
import { getChatRunSettings } from './chat-run-settings.js'
import { publishExecutionFailure } from './execution-events.js'
import { registerChatSteeringHandler, takeSteeringMessages } from './message-queue.js'
import type { BuiltChatHistory } from './message-history.js'
import { persistAssistantTurn } from './persist-assistant.js'
import { publishChatEvent } from './transcript.js'
import { dropRepeatedTurnContext, saveTurnContext } from './turn-context.js'

type BroadcastFn = (event: string, data: unknown) => void

export interface ConversationTurn {
  conversationId: string
  /** The turn's execution: the id it streams under and the web tracks it by. */
  streamId: string
  broadcast: BroadcastFn
  signal: AbortSignal
  gateway: LLMGateway
  toolRegistry: ToolRegistry
  /** The agent (null for Cyno) and the settings the turn runs with. */
  settings: RunSettings
  /** The agent saved on the reply; null for Cyno. */
  agentId: string | null
  /** The name and icon the reply streams under; the planned chat agent's by default. */
  identity?: { name?: string; iconUrl?: string | null }
  /** The conversation so far, ending with the user's new message. */
  messages: ChatMessage[]
  userText: string
  startedAt: number
  /** The history the messages were built from. Given, earlier turns are summarized or trimmed before the run. */
  history?: BuiltChatHistory
  systemPromptSuffix?: string
  /** Collects the names of the tools the turn used. */
  usedToolNames?: Set<string>
  /** 'per-round' streams each model round as its own message, for runs nobody watches live. */
  streamMode?: 'single' | 'per-round'
  /** The user is there: follow-ups sent during the turn steer it, and the assistant can ask questions. */
  steerable?: boolean
  /** Called once the run's model and planning run are known. */
  onPlanned?(planned: PlannedExecution): void
  /**
   * Surface-specific work after planning. Returns the messages to run the agent
   * with, or a reply the surface produced and saved itself.
   */
  prepare?(planned: PlannedExecution, messages: ChatMessage[]): Promise<ChatMessage[] | TurnReply>
  /** The text saved and shown for a failure; the error's message by default. */
  describeError?(error: Error): string
}

export interface TurnReply {
  /** The turn's last saved message. */
  assistantId: string
  /** Everything the turn replied, including messages saved before the last one. */
  content: string
}

export type TurnOutcome =
  | { status: 'completed'; planned: PlannedExecution; reply: TurnReply; result?: AgentExecutorResult }
  | { status: 'cancelled'; planned?: PlannedExecution }
  | { status: 'failed'; planned?: PlannedExecution; error: string }

export async function runConversationTurn(turn: ConversationTurn): Promise<TurnOutcome> {
  const { conversationId, streamId, broadcast, signal, gateway, settings } = turn
  const db = getDb()
  let planned: PlannedExecution | undefined
  let executor: AgentExecutor | undefined
  let result: AgentExecutorResult | undefined
  // A per-round run ends in a stream of its own; the reply belongs to it.
  const replyStreamId = () => executor?.lastStreamId ?? streamId
  const publish = (payload: Parameters<typeof publishChatEvent>[1]['payload']) =>
    publishChatEvent(broadcast, { conversationId, executionId: streamId, payload })

  try {
    planned = await planExecution({
      resolvedAgent: settings.agent,
      conversationId,
      broadcast,
      abortSignal: signal,
      gateway,
      toolRegistry: turn.toolRegistry,
      messages: turn.messages,
      userText: turn.userText,
      eventMeta: { executionId: streamId },
      run: {
        ...settings.plan,
        ...(turn.systemPromptSuffix !== undefined && { systemPromptSuffix: turn.systemPromptSuffix }),
        ...(turn.usedToolNames && { usedToolNames: turn.usedToolNames }),
        canAskUser: turn.steerable === true,
      },
    })
    turn.onPlanned?.(planned)
    signal.throwIfAborted()
    // Stored with the resolved model, so returning to the chat restores it.
    db.prepare('UPDATE conversations SET execution_config_json = ? WHERE id = ?').run(
      JSON.stringify(settings.persistedConfig(planned.responseModel, planned.responseProvider)), conversationId)

    const prepared = turn.prepare ? await turn.prepare(planned, planned.messages) : planned.messages
    signal.throwIfAborted()
    if (!Array.isArray(prepared)) return { status: 'completed', planned, reply: prepared }
    let messages = prepared

    // The model's window, capped by the agent's own limit. A run without earlier
    // turns, such as a scheduled job, can outgrow it as well.
    const contextWindow = await resolveContextWindow({
      gateway, providerId: planned.responseProvider, model: planned.responseModel, maxContextTokens: settings.maxContextTokens,
    })
    const { contextStrategy } = getChatRunSettings(db)
    signal.throwIfAborted()
    if (turn.history) {
      // Without a known window, only a recorded compaction is applied.
      const fitted = await applyContextStrategy({
        messages, historyRows: turn.history.historyRows, filteredRows: turn.history.filteredRows, contextWindow,
        tools: planned.tools, thinkingEnabled: settings.thinkingEnabled, reasoningEffort: settings.reasoningEffort,
        gateway, providerId: planned.providerId, responseModel: planned.responseModel, conversationId, db, broadcast, signal,
      })
      signal.throwIfAborted()
      messages = fitted.messages
    }

    messages = dropRepeatedTurnContext(messages)
    saveTurnContext(db, conversationId, messages)

    const activeExecutor = executor = new AgentExecutor({
      gateway,
      tools: planned.tools,
      conversationId,
      broadcast,
      providerId: planned.providerId,
      model: planned.responseModel,
      hitl: settings.hitl,
      maxRounds: MAIN_AGENT_MAX_ROUNDS,
      thinkingEnabled: settings.thinkingEnabled,
      reasoningEffort: settings.reasoningEffort,
      streamMode: turn.streamMode ?? 'single',
      signal,
      streamId,
      agentId: turn.agentId ?? undefined,
      agentName: turn.identity ? turn.identity.name : planned.chatAgentName,
      agentIconUrl: turn.identity ? turn.identity.iconUrl : planned.chatAgentIconUrl,
      contextWindow,
      contextStrategy,
      summarizeHistory: contextStrategy === 'compact'
        ? createHistorySummarizer({
          gateway, providerId: planned.providerId, responseModel: planned.responseModel,
          conversationId, db, broadcast, signal, save: true,
        })
        : undefined,
      planningRunId: planned.planningRunId,
      planningGoal: planned.planningGoal,
      isPrimaryExecutor: true,
      usedToolNames: turn.usedToolNames,
      takeSteeringMessages: turn.steerable ? () => takeSteeringMessages(conversationId, streamId) : undefined,
      eventMeta: { executionId: streamId },
    })
    const unregisterSteering = turn.steerable
      ? registerChatSteeringHandler(conversationId, () => {
        activeExecutor.requestSteering()
        answerQuestionsByMessage(conversationId)
      })
      : () => {}
    try {
      result = await activeExecutor.run(messages)
    } finally {
      unregisterSteering()
    }
    signal.throwIfAborted()
    if (planned.planningRunId) {
      closePlanningRun(planned.planningRunId, 'completed', { summary: result.content.slice(0, 500) })
    }

    const assistant = persistAssistantTurn(db, broadcast, {
      conversationId, streamId: replyStreamId(), content: result.content, thinking: result.thinking, reasoning: result.reasoning,
      images: result.images, generatedMedia: result.images.length > 0, contextEvidence: planned.evidence,
      agentId: turn.agentId, provider: planned.responseProvider, model: result.answeredModel ?? planned.responseModel,
      promptTokens: result.usage?.promptTokens, completionTokens: result.usage?.completionTokens,
      cacheReadTokens: result.usage?.cacheReadTokens, cacheWriteTokens: result.usage?.cacheWriteTokens,
      contextTokens: result.contextTokens, startedAt: result.usage ? turn.startedAt : undefined,
    })
    return { status: 'completed', planned, reply: { assistantId: assistant.id, content: completeReply(result) }, result }
  } catch (err) {
    const error = err as Error
    if (error.name === 'AbortError' || signal.aborted) {
      // A stopped plan stays open, so the next turn can pick it up.
      if (planned?.planningRunId) interruptPlanningRun(planned.planningRunId, { error: 'Interrupted before completion.' })
      // Keep what the user already saw. A run that finished just before the
      // stop arrived keeps its whole reply; otherwise the round that was
      // streaming is saved as a stopped reply, so the transcript (and the
      // next turn's context) matches the screen.
      const partial = result
        ? { content: result.content, thinking: result.thinking, images: result.images, model: result.answeredModel }
        : executor?.interruptedReply()
      if (partial && (partial.content.trim() || partial.thinking.trim() || partial.images.length)) {
        persistAssistantTurn(db, broadcast, {
          conversationId, streamId: replyStreamId(), content: partial.content, thinking: partial.thinking,
          images: partial.images, generatedMedia: partial.images.length > 0, agentId: turn.agentId,
          provider: planned?.responseProvider, model: partial.model ?? planned?.responseModel, startedAt: turn.startedAt, stopped: !result,
        })
      }
      publishExecutionFailure({ conversationId, executionId: streamId }, 'Cancelled')
      publish({ type: 'stream-end', streamId: replyStreamId(), scope: 'main', cancelled: true })
      return { status: 'cancelled', planned }
    }

    if (planned?.planningRunId) closePlanningRun(planned.planningRunId, 'error', { error: error.message })
    publishExecutionFailure({ conversationId, executionId: streamId }, error.message)
    const message = turn.describeError?.(error) ?? (error.message || 'Unknown error')
    persistAssistantTurn(db, broadcast, {
      conversationId, streamId: replyStreamId(), content: message, isError: true, agentId: turn.agentId,
      provider: planned?.responseProvider, model: planned?.responseModel, startedAt: turn.startedAt,
    })
    publish({ type: 'stream-error', streamId: replyStreamId(), scope: 'main', error: message })
    return { status: 'failed', planned, error: message }
  }
}
