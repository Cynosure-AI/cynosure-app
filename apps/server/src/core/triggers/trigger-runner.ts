import { nanoid } from 'nanoid'
import { getDb } from '../../db/database.js'
import { getGateway } from '../gateway/gateway.js'
import { runConversationTurn, type TurnOutcome } from '../chat/conversation-turn.js'
import { registerActiveExecution, unregisterActiveExecution, updateActiveExecution } from '../chat/active-executions.js'
import type { AgentExecutorResult } from '../agent/agent-executor.js'
import { getProject } from '../projects/project-store.js'
import { defaultMemorySelection } from '../memory/memory-folder-scope.js'
import { resolveRunSettings } from '../agent/run-settings.js'
import { getToolRegistry } from '../tools/tool-registry.js'
import type { AgentData } from '../agents/agent-store.js'
import { persistUserTurn } from '../chat/user-turn.js'
import { beginChatQueueTurn } from '../chat/message-queue.js'
import type { ConversationExecutionConfig } from '@shared/types'

type BroadcastFn = (event: string, data: unknown) => void

export interface TriggerRunConfig {
    /** Agent definition (from getAgent) */
    agent: AgentData | null
    /** Settings for a run without an agent: a job's saved chat settings, or Cyno's profile. */
    executionConfig?: ConversationExecutionConfig
    /** Project the run belongs to; its conversation is created inside the project. */
    projectId?: string | null
    /** User message content for this trigger execution */
    userContent: string
    /** Conversation origin label (e.g. 'cron') */
    origin: string
    /** Conversation title */
    title: string
    /** Suffix appended to the agent's system prompt */
    systemPromptSuffix: string
    /** WebSocket broadcast function */
    broadcast: BroadcastFn
    /** Abort signal for cancellation */
    signal: AbortSignal
    /** Log prefix for console messages (e.g. '[cron]') */
    logPrefix: string
    /** Called as soon as the conversation is created, before execution starts */
    onConversationCreated?: (conversationId: string) => void
}

export interface TriggerRunResult {
    conversationId: string
    result: AgentExecutorResult
}

function existingProjectId(projectId: string | null | undefined): string | null {
    if (!projectId) return null
    return getDb().prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId) ? projectId : null
}

/**
 * Shared orchestration for trigger-based agent executions.
 *
 * Creates a conversation, prepares the execution context, runs the agent
 * executor, saves messages, and returns the result. The caller is responsible
 * for managing abort controllers and active-run tracking.
 */
export async function runTriggerExecution(config: TriggerRunConfig): Promise<TriggerRunResult> {
    const { agent, executionConfig, projectId, userContent, origin, title, systemPromptSuffix, broadcast, signal, logPrefix, onConversationCreated } = config
    if (!agent && !executionConfig) throw new Error('Trigger execution requires an agent or an execution configuration')
    const gateway = getGateway()
    const db = getDb()

    // Create conversation
    const conversationId = nanoid()
    db.prepare(
        'INSERT INTO conversations (id, title, agent_id, project_id, origin, execution_config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(conversationId, title, agent?.id ?? null, existingProjectId(projectId), origin, JSON.stringify(executionConfig ?? {}), Date.now(), Date.now())

    // Notify the caller and persist the trigger input before any fallible
    // context preparation. Failed/cancelled pre-turn work must still leave a
    // coherent conversation that explains what was attempted.
    const finishQueueTurn = beginChatQueueTurn(conversationId)
    let completed = false
    const startMs = Date.now()
    try {
        onConversationCreated?.(conversationId)
        persistUserTurn(db, broadcast, { conversationId, content: userContent })

        // The turn is listed and stoppable like any other; stopping the job stops it too.
        const streamId = nanoid()
        const turnAbort = new AbortController()
        const stopWithJob = () => turnAbort.abort()
        signal.addEventListener('abort', stopWithJob, { once: true })
        if (signal.aborted) turnAbort.abort()
        registerActiveExecution({
            id: streamId, origin: 'cron', conversationId, agentId: agent?.id ?? null,
            model: agent?.model || executionConfig?.model || null, startedAt: startMs,
        }, turnAbort)
        let outcome: TurnOutcome
        try {
            // A job without an agent runs with its saved chat settings or Cyno's profile.
            outcome = await runConversationTurn({
                conversationId,
                streamId,
                broadcast,
                signal: turnAbort.signal,
                gateway,
                toolRegistry: getToolRegistry(),
                settings: resolveRunSettings(agent, agent && projectId && !executionConfig?.memoryFolderIds
                    ? { ...executionConfig, memoryFolderIds: defaultMemorySelection(agent.id, getProject(projectId)?.memoryFolderId) }
                    : executionConfig),
                agentId: agent?.id ?? null,
                messages: [{ role: 'user', content: userContent }],
                userText: userContent,
                startedAt: startMs,
                systemPromptSuffix,
                // Nobody watches a background run live; each round is its own message.
                streamMode: 'per-round',
                onPlanned: (planned) => updateActiveExecution(streamId, { model: planned.responseModel, planningRunId: planned.planningRunId }),
            })
        } finally {
            signal.removeEventListener('abort', stopWithJob)
            unregisterActiveExecution(streamId)
        }
        if (outcome.status === 'cancelled') throw new DOMException('Cancelled', 'AbortError')
        if (outcome.status === 'failed') {
            console.error(`${logPrefix} Error running trigger${agent ? ` for agent ${agent.id}` : ''}:`, outcome.error)
            throw new Error(outcome.error)
        }
        completed = true
        return { conversationId, result: outcome.result! }
    } finally {
        finishQueueTurn(completed)
    }
}
