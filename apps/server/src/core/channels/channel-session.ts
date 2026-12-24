/**
 * Platform-independent per-channel state and conversation bookkeeping.
 *
 * A "target" is the platform's conversation address inside one configured
 * channel: a Discord text channel, a Slack channel, or a Telegram chat.
 */
import { nanoid } from 'nanoid'
import { getDb } from '../../db/database.js'
import { getAgent, listAgents } from '../agents/agent-store.js'
import { getAssignedMemoryFolders } from '../memory/memory-folder-scope.js'
import { buildInitialExecutionConfig } from '../chat/run-config.js'
import { CYNO_AGENT_ID, isCyno } from '../agent/execution-preset.js'
import { getCynoProfile } from '../cyno/cyno-profile.js'
import { cynoExecutionConfig } from '../cyno/cyno-run.js'
import { getEventBus } from '../telemetry/event-bus.js'
import { cancelExecutionsWhere, isConversationRunning } from '../chat/active-executions.js'
import type { ChannelType } from './base.channel.js'
import type { ToolBehaviorAnnotations } from '../gateway/providers/base.provider.js'
import type { McpElicitation, UserQuestion } from '@shared/types'

export type BroadcastFn = (event: string, data: unknown) => void
export type ChannelTargetId = string | number

export interface ChannelMedia {
    imageDataUrls: string[]
    audioDataUrls: string[]
}

export type ConversationSendFn = (fn: () => Promise<void>) => void

/** A running agent turn. Follow-up messages steer it instead of waiting for it to end. */
export interface ActiveChannelTurn {
    conversationId: string
    /** Hand a follow-up to the running turn; `settle` runs once the turn has ended. */
    steer(text: string, media: ChannelMedia, settle?: () => Promise<void>): Promise<void>
}

export interface ChannelSessionState<K extends ChannelTargetId> {
    readonly channelType: ChannelType
    channelId: string
    agentId: string
    broadcast: BroadcastFn
    allowedAgentIds: string[]
    /** Agent explicitly selected for a target via an agent command. */
    agentOverride: Map<K, string>
    /** Agent most recently used in a target; `new` continues with it. */
    lastUsedAgent: Map<K, string>
    /** Reverse lookup used to route HITL prompts and stop commands. */
    conversationTargets: Map<string, K>
    /** Serializes turns per target. */
    targetLocks: Map<K, Promise<void>>
    /** Media sent without text, held until the next text message. */
    pendingAttachments: Map<K, ChannelMedia>
    /** The turn currently running for a target, if any. */
    activeTurns: Map<K, ActiveChannelTurn>
    /** Ordered outbound queue of the running turn, including approval prompts and progress. */
    conversationSendQueue: Map<string, ConversationSendFn>
    /** A chat whose last user message is older than this starts over; 0 keeps chats until `new`. */
    sessionIdleMs: number
}

/** Default of the `sessionIdleHours` channel setting. */
export const DEFAULT_SESSION_IDLE_HOURS = 4

/** Idle limit from persisted channel config; a missing or invalid value uses the default. */
export function sessionIdleMsFromConfig(config: { sessionIdleHours?: unknown }): number {
    const hours = Number(config.sessionIdleHours ?? DEFAULT_SESSION_IDLE_HOURS)
    return (Number.isFinite(hours) && hours >= 0 ? hours : DEFAULT_SESSION_IDLE_HOURS) * 3_600_000
}

/** Agents usable in this channel (all agents when no allow-list is configured). */
export function getAvailableAgents<K extends ChannelTargetId>(state: ChannelSessionState<K>) {
    const all = listAgents()
    if (state.allowedAgentIds.length === 0) return all
    const allowed = new Set(state.allowedAgentIds)
    return all.filter(a => allowed.has(a.id))
}

/** Display name of the agent a channel target talks to. */
export function channelAgentName(agentId: string): string {
    return isCyno(agentId) ? getCynoProfile().name : (getAgent(agentId)?.name || 'Unknown')
}

/** Command name an agent can be switched to with, e.g. `my-agent` → `my_agent`. */
export function agentCommandName(internalName: string): string {
    return internalName.toLowerCase().replace(/[^a-z0-9_]/g, '_')
}

export function effectiveAgentId<K extends ChannelTargetId>(state: ChannelSessionState<K>, target: K): string {
    return state.agentOverride.get(target) || state.agentId
}

function channelConversationKey<K extends ChannelTargetId>(state: ChannelSessionState<K>, target: K): string {
    return `${state.channelType}:${state.channelId}:${target}`
}

interface ActiveConversation {
    id: string
    projectId: string | null
    /** Last user message, or creation when the user has not written yet. Proactive messages do not count. */
    lastActiveAt: number
}

function findActiveConversation(channelKey: string, agentId: string): ActiveConversation | undefined {
    return getDb()
        .prepare(`SELECT c.id, c.project_id AS projectId,
                COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user'), c.created_at) AS lastActiveAt
            FROM conversations c
            WHERE c.origin = 'channel' AND c.agent_id IS ? AND json_extract(c.metadata_json, '$.channelKey') = ? AND json_extract(c.metadata_json, '$.archived') IS NULL`)
        .get(isCyno(agentId) ? null : agentId, channelKey) as ActiveConversation | undefined
}

/** The chat has been idle past the channel's limit and no turn of it is still running. */
function isIdleExpired<K extends ChannelTargetId>(state: ChannelSessionState<K>, conversation: ActiveConversation): boolean {
    if (state.sessionIdleMs <= 0 || Date.now() - conversation.lastActiveAt <= state.sessionIdleMs) return false
    return !isConversationRunning(conversation.id)
}

function archiveConversation<K extends ChannelTargetId>(state: ChannelSessionState<K>, conversationId: string): void {
    getDb().prepare("UPDATE conversations SET metadata_json = json_set(COALESCE(metadata_json, '{}'), '$.archived', ?), updated_at = ? WHERE id = ?")
        .run(Date.now(), Date.now(), conversationId)
    state.conversationTargets.delete(conversationId)
}

export function getOrCreateChannelConversation<K extends ChannelTargetId>(
    state: ChannelSessionState<K>,
    target: K,
    senderName: string,
    agentId: string,
): string {
    const channelKey = channelConversationKey(state, target)
    const existing = findActiveConversation(channelKey, agentId)
    if (existing && !isIdleExpired(state, existing)) return existing.id
    // An idle chat ends on its own; the project it worked in carries over.
    if (existing) archiveConversation(state, existing.id)

    const id = nanoid()
    const now = Date.now()
    const cyno = isCyno(agentId)
    const executionConfig = cyno
        ? cynoExecutionConfig()
        : buildInitialExecutionConfig({
            agent: getAgent(agentId),
            memoryFolderIds: getAssignedMemoryFolders(agentId).map((space) => space.id),
        })
    getDb().prepare(
        'INSERT INTO conversations (id, title, agent_id, origin, execution_config_json, metadata_json, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, senderName, cyno ? null : agentId, 'channel', JSON.stringify(executionConfig), JSON.stringify({ channelKey }), existing?.projectId ?? null, now, now)
    return id
}

/** The conversation the target's next message would continue: the active one with its current agent. */
export function resolveHomeConversation<K extends ChannelTargetId>(
    state: ChannelSessionState<K>,
    target: K,
): { conversationId: string; agentId: string } {
    const agentId = effectiveAgentId(state, target)
    const conversationId = getOrCreateChannelConversation(state, target, 'Channel chat', agentId)
    state.conversationTargets.set(conversationId, target)
    return { conversationId, agentId }
}

/**
 * The target's active conversation with its current agent while it has not
 * gone idle, without starting one. Proactive messages join this chat only.
 */
export function findHomeConversation<K extends ChannelTargetId>(
    state: ChannelSessionState<K>,
    target: K,
): { conversationId: string; agentId: string } | null {
    const agentId = effectiveAgentId(state, target)
    const existing = findActiveConversation(channelConversationKey(state, target), agentId)
    if (!existing || isIdleExpired(state, existing)) return null
    state.conversationTargets.set(existing.id, target)
    return { conversationId: existing.id, agentId }
}

/** Whether a turn is running or waiting for this target, or its active conversation is running from elsewhere. */
export function isTargetBusy<K extends ChannelTargetId>(state: ChannelSessionState<K>, target: K): boolean {
    if (state.targetLocks.has(target)) return true
    const home = findHomeConversation(state, target)
    return home !== null && isConversationRunning(home.conversationId)
}

/**
 * A conversation a channel message continues explicitly, such as a scheduled
 * run the user replied to. It keeps its own agent (Cyno when it has none) when
 * that agent is usable on this channel; otherwise `agentId` is null and the
 * target's current agent takes over.
 */
export function resolveContinuedConversation<K extends ChannelTargetId>(
    state: ChannelSessionState<K>,
    conversationId: string,
): { conversationId: string; agentId: string | null } | null {
    const row = getDb().prepare('SELECT id, agent_id FROM conversations WHERE id = ?')
        .get(conversationId) as { id: string; agent_id: string | null } | undefined
    if (!row) return null
    if (!row.agent_id) return { conversationId: row.id, agentId: CYNO_AGENT_ID }
    const ownAgentUsable = getAvailableAgents(state).some((agent) => agent.id === row.agent_id)
    return { conversationId: row.id, agentId: ownAgentUsable ? row.agent_id : null }
}

/** Archive the active conversation for a target so the next message starts a fresh one. */
export function archiveChannelConversation<K extends ChannelTargetId>(
    state: ChannelSessionState<K>,
    target: K,
    agentId: string,
): void {
    const existing = findActiveConversation(channelConversationKey(state, target), agentId)
    if (existing) archiveConversation(state, existing.id)
}

/** Cancel all running executions whose conversation belongs to the given target. */
export function cancelExecutionsForTarget<K extends ChannelTargetId>(state: ChannelSessionState<K>, target: K): number {
    return cancelExecutionsWhere((execution) => execution.channelId === state.channelId
        && state.conversationTargets.get(execution.conversationId) === target)
}

/** Run `fn` after every earlier turn for the same target has finished. */
export async function withTargetLock<K extends ChannelTargetId>(
    state: ChannelSessionState<K>,
    target: K,
    fn: () => Promise<void>,
): Promise<void> {
    const prev = state.targetLocks.get(target) || Promise.resolve()
    let unlock!: () => void
    const lock = new Promise<void>(resolve => { unlock = resolve })
    state.targetLocks.set(target, lock)
    await prev
    try {
        await fn()
    } finally {
        unlock()
        if (state.targetLocks.get(target) === lock) state.targetLocks.delete(target)
    }
}

// ─── Tool approval (HITL) ─────────────────────────────────

export interface ChannelHITLRequest {
    taskId: string
    conversationId: string
    toolCalls: { id: string; function: { name: string; arguments: string }; annotations?: ToolBehaviorAnnotations; elicitation?: McpElicitation; questions?: UserQuestion[]; reviewReason?: string }[]
    resolve: (result: { approved: boolean; reason?: string; content?: Record<string, unknown> }) => void
}

/**
 * Forward HITL requests for this channel's conversations to `send`, ordered
 * after any pending output of the running turn. Returns an unsubscribe function.
 */
export function subscribeChannelHITL<K extends ChannelTargetId>(
    state: ChannelSessionState<K>,
    send: (request: ChannelHITLRequest, target: K, actions: string) => Promise<void>,
    settled?: (taskId: string, cancelled: boolean) => Promise<void>,
): () => void {
    const bus = getEventBus()
    const active = new Map<string, string>()
    const notifySettled = (taskId: string, cancelled: boolean) => {
        void settled?.(taskId, cancelled).catch((err: unknown) =>
            console.warn('[channels] Could not update approval message:', (err as Error).message))
    }
    const unsubs = [bus.on('hitl:request', (...args: unknown[]) => {
        const request = args[0] as ChannelHITLRequest
        const target = state.conversationTargets.get(request.conversationId)
        if (target === undefined) return
        active.set(request.taskId, request.conversationId)
        const deliver = async () => {
            // A request can be answered or cancelled while waiting in the outbound queue.
            if (!active.has(request.taskId)) return
            try {
                await send(request, target, describeChannelApproval(request))
                if (!active.has(request.taskId)) notifySettled(request.taskId, true)
            } catch (err) {
                console.warn('[channels] Could not deliver approval:', (err as Error).message)
            }
        }
        const enqueue = state.conversationSendQueue.get(request.conversationId)
        if (enqueue) enqueue(deliver)
        else void deliver()
    })]
    const finish = (cancelled: boolean) => (...args: unknown[]) => {
        const data = args[0] as { taskId: string }
        if (active.delete(data.taskId)) notifySettled(data.taskId, cancelled)
    }
    unsubs.push(bus.on('hitl:resolved', finish(false)))
    unsubs.push(bus.on('hitl:cancel-request', finish(true)))
    unsubs.push(bus.on('hitl:clear-conversation', (...args: unknown[]) => {
        const { conversationId } = args[0] as { conversationId: string }
        for (const [taskId, id] of active) {
            if (id !== conversationId) continue
            active.delete(taskId)
            notifySettled(taskId, true)
        }
    }))
    return () => {
        for (const unsub of unsubs) unsub()
        for (const taskId of active.keys()) notifySettled(taskId, true)
        active.clear()
    }
}

/** The path, URL or title a tool call acts on, without exposing its payload. */
export function toolCallTarget(rawArguments: string): string | null {
    try {
        const args = JSON.parse(rawArguments) as Record<string, unknown> | null
        // Content, credentials and arbitrary arguments are deliberately omitted.
        for (const key of ['path', 'filePath', 'file_path', 'directory', 'destination', 'title', 'url']) {
            if (typeof args?.[key] === 'string' && args[key]) return args[key]
        }
    } catch { /* The executor reports invalid arguments. */ }
    return null
}

/** The stated purpose and command of a shell call, which the model must always supply. */
export function shellCallDetails(rawArguments: string): { explanation: string; command: string } | null {
    try {
        const args = JSON.parse(rawArguments) as Record<string, unknown> | null
        if (typeof args?.command !== 'string') return null
        return { command: args.command, explanation: typeof args.explanation === 'string' ? args.explanation.trim() : '' }
    } catch {
        return null
    }
}

/** Readable name of a tool, e.g. `directory_create` → "Directory create". */
export function toolDisplayName(name: string, title?: string): string {
    const text = (title || name.replace(/_/g, ' ')).trim()
    return text.charAt(0).toUpperCase() + text.slice(1)
}

export interface ChannelQuestionButton {
    id: string
    label: string
}

/** The questions the assistant asks with this request; undefined for approvals. */
function channelQuestions(request: ChannelHITLRequest): UserQuestion[] | undefined {
    return request.toolCalls.find(tc => tc.questions)?.questions
}

/**
 * The buttons under the assistant's questions; undefined for approvals. A tap can
 * answer one single-choice question. Everything else is answered with a message.
 */
export function channelQuestionButtons(request: ChannelHITLRequest): ChannelQuestionButton[] | undefined {
    const questions = channelQuestions(request)
    if (!questions) return undefined
    const options = questions.length === 1 && !questions[0].multiSelect ? questions[0].options ?? [] : []
    return [
        // Slack allows the shortest button text, 75 characters.
        ...options.map(({ label }, index) => ({ id: `hitl:${request.taskId}:option-${index}`, label: label.length > 75 ? `${label.slice(0, 74)}…` : label })),
        { id: `hitl:${request.taskId}:deny`, label: 'Skip' },
    ]
}

/** How to answer the questions above these buttons. */
export function channelQuestionHint(buttons: ChannelQuestionButton[]): string {
    return buttons.length > 1 ? 'Choose below, or reply with your own answer.' : 'Reply with your answer.'
}

/** What a tapped question button did, for the message it was under. */
export function channelQuestionOutcome(buttons: ChannelQuestionButton[], id: string): string {
    const button = buttons.find(item => item.id === id)
    return !button || id.endsWith(':deny') ? '⏭ Skipped' : `✓ ${button.label}`
}

function describeChannelQuestions(questions: UserQuestion[]): string {
    const inline = (value: string, limit: number) => value.replace(/[\r\n`*_<>]/g, ' ').slice(0, limit)
    const describe = (withDescriptions: boolean) => questions.map(({ question, options, multiSelect }, index) => [
        `**${questions.length > 1 ? `${index + 1}. ` : ''}${inline(question, 400)}**${multiSelect ? ' (several possible)' : ''}`,
        ...(options ?? []).map(({ label, description }) =>
            `• ${inline(label, 100)}${withDescriptions && description ? ` — ${inline(description, 200)}` : ''}`),
    ].join('\n')).join('\n\n')
    // Discord accepts 2000 characters per message, including the text around this.
    const full = describe(true)
    const text = full.length > 1700 ? describe(false) : full
    return text.length > 1700 ? `${text.slice(0, 1700)}…\nSee all of it in the Cynosure app.` : text
}

/** Include a readable action and its target, without dumping tool payloads into chat. */
export function describeChannelApproval(request: ChannelHITLRequest): string {
    const questions = channelQuestions(request)
    if (questions) return describeChannelQuestions(questions)
    const inline = (value: string, limit: number) => value.replace(/[\r\n`*_<>]/g, ' ').slice(0, limit)
    const code = (value: string, limit: number) => value.replace(/[\r\n`]/g, ' ').slice(0, limit)
    const lines = request.toolCalls.slice(0, 6).map(tc => {
        if (tc.elicitation) {
            const { serverName, message, mode, url } = tc.elicitation
            return [
                `• **${inline(serverName, 70)}** asks: ${inline(message, 500)}`,
                mode === 'url' ? `Open this page and finish there, then approve:\n${url}` : 'This needs a typed answer. Reply to it in the Cynosure app; approving here skips the question.',
            ].join('\n')
        }
        const title = inline(toolDisplayName(tc.function.name, tc.annotations?.title), 70)
        // A provider title can hide what actually runs; name the tool then.
        const tool = tc.annotations?.title ? ` (\`${code(tc.function.name, 64)}\`)` : ''
        const reason = tc.reviewReason && `⚠️ ${inline(tc.reviewReason, 300)}`
        const shell = shellCallDetails(tc.function.arguments)
        if (shell) {
            // A shell approval is only meaningful with the command itself, so it is shown in full up to a sane length.
            const command = shell.command.replace(/```/g, '\'\'\'')
            const shown = command.length > 600 ? `${command.slice(0, 600)}…` : command
            return [`• **${title}**${tool}`, shell.explanation && `   ${inline(shell.explanation, 200)}`, '```', shown, '```', reason]
                .filter(Boolean).join('\n')
        }
        const target = toolCallTarget(tc.function.arguments)
        return `• **${title}**${tool}${target ? `\n   \`${code(target, 130)}\`` : ''}${reason ? `\n${reason}` : ''}`
    })
    if (request.toolCalls.length > 6) lines.push(`…and ${request.toolCalls.length - 6} more actions. Review the full request in Cynosure before approving.`)
    return lines.join('\n')
}

/** Resolve a HITL request answered from a channel and notify the rest of the app. */
export function resolveChannelHITL(
    broadcast: BroadcastFn,
    pending: { conversationId: string; resolve: ChannelHITLRequest['resolve'] },
    taskId: string,
    approved: boolean,
    platformName: string,
    reason?: string,
    option?: number,
): void {
    pending.resolve({
        approved, reason: approved ? undefined : reason ?? `Denied via ${platformName}`,
        ...(option !== undefined && { content: { option } }),
    })
    broadcast('agent:hitl-resolved', { taskId, conversationId: pending.conversationId, approved })
    getEventBus().emit('hitl:resolved', { taskId, conversationId: pending.conversationId, approved })
    try { getDb().prepare('DELETE FROM pending_hitl WHERE task_id = ?').run(taskId) } catch { /* best effort */ }
}

/** Parse a `hitl:<taskId>:<approve|deny|option-n>` button id. */
export function parseHITLActionId(id: string): { taskId: string; approved: boolean; option?: number } | null {
    const [prefix, taskId, action] = id.split(':')
    if (prefix !== 'hitl' || !taskId) return null
    const option = /^option-(\d+)$/.exec(action ?? '')?.[1]
    return { taskId, approved: action === 'approve' || option !== undefined, ...(option !== undefined && { option: Number(option) }) }
}
