import { randomUUID } from 'node:crypto'
import { ProtocolError, type CallToolResult, type Client, type ElicitRequestParams, type ElicitResult } from '@modelcontextprotocol/client'
import { getEventBus } from '../../telemetry/event-bus.js'
import { getFileAccessConversationId } from '../builtin/file-access-policy.js'
import { WorkTimeout } from '../../agent/work-timeout.js'
import type { McpElicitation } from '@shared/types'

/**
 * Tool calls time out after MCP_TOOL_TIMEOUT ms without a response or progress
 * notification, and never run longer than MCP_TOOL_MAX_TIMEOUT ms in total.
 * Waiting for the user to answer a server's question does not count as idle.
 */
export const TOOL_IDLE_TIMEOUT_MS = Number(process.env.MCP_TOOL_TIMEOUT) || 60 * 1000
export const TOOL_MAX_TIMEOUT_MS = Math.max(Number(process.env.MCP_TOOL_MAX_TIMEOUT) || 10 * 60 * 1000, TOOL_IDLE_TIMEOUT_MS)

/** Servers ask the user to open a link first by failing the call with this code (2025-11-25 protocol). */
const URL_ELICITATION_REQUIRED = -32042

class ActiveToolCall {
    readonly conversationId = getFileAccessConversationId()
    readonly signal: AbortSignal
    /** Questions arrive outside the call's own async context, so its time limit is kept here. */
    private readonly workTimeout = WorkTimeout.current()
    private timeout = new AbortController()
    private idleTimer?: NodeJS.Timeout
    private totalTimer: NodeJS.Timeout
    private openQuestions = 0
    private refused = new Map<string, ElicitResult>()

    constructor(callerSignal?: AbortSignal) {
        this.signal = callerSignal ? AbortSignal.any([callerSignal, this.timeout.signal]) : this.timeout.signal
        this.totalTimer = setTimeout(() => this.expire(TOOL_MAX_TIMEOUT_MS, 'in total'), TOOL_MAX_TIMEOUT_MS)
        this.keepAlive()
    }

    /** Restart the idle countdown. */
    keepAlive = (): void => {
        clearTimeout(this.idleTimer)
        if (this.openQuestions) return
        this.idleTimer = setTimeout(() => this.expire(TOOL_IDLE_TIMEOUT_MS, 'without a response or progress'), TOOL_IDLE_TIMEOUT_MS)
    }

    /**
     * Ask the user, with the idle countdown paused. Servers may repeat a question
     * until they get an answer; one the user refused stays refused for this call.
     */
    async ask(elicitation: McpElicitation): Promise<ElicitResult> {
        const key = JSON.stringify(elicitation)
        const refused = this.refused.get(key)
        if (refused) return refused
        this.openQuestions++
        clearTimeout(this.idleTimer)
        try {
            const question = askUser(elicitation, this)
            const answer = await (this.workTimeout?.pauseDuring(question) ?? question)
            if (answer.action !== 'accept') this.refused.set(key, answer)
            return answer
        } finally {
            this.openQuestions--
            if (!this.signal.aborted) this.keepAlive()
        }
    }

    /** The time limit that ended this call, if one did. */
    get timeoutError(): Error | undefined {
        return this.timeout.signal.aborted ? this.timeout.signal.reason as Error : undefined
    }

    end(): void {
        clearTimeout(this.idleTimer)
        clearTimeout(this.totalTimer)
    }

    private expire(ms: number, detail: string): void {
        this.timeout.abort(new Error(`MCP tool call timed out after ${Math.round(ms / 1000)}s ${detail}`))
    }
}

const activeCalls = new WeakMap<Client, Set<ActiveToolCall>>()

/**
 * The running call a server's question belongs to. Questions arrive on a shared
 * connection without naming their call, so when several conversations use the
 * server at once only an unambiguous match is accepted: a question must never
 * appear in somebody else's chat.
 */
function callForQuestion(client: Client): ActiveToolCall | undefined {
    const calls = [...(activeCalls.get(client) ?? [])].filter(call => call.conversationId)
    const conversations = new Set(calls.map(call => call.conversationId))
    if (conversations.size === 1) return calls[0]
    const current = getFileAccessConversationId()
    return calls.find(call => call.conversationId === current)
}

/** Show a server's question as a card in the conversation and wait for the answer. */
async function askUser(elicitation: McpElicitation, call: ActiveToolCall): Promise<ElicitResult> {
    if (call.signal.aborted) return { action: 'cancel' }
    const taskId = randomUUID()
    const { conversationId, signal } = call
    const eventBus = getEventBus()
    return new Promise<ElicitResult>((resolve) => {
        const onAbort = () => {
            eventBus.emit('hitl:cancel-request', { taskId, conversationId })
            resolve({ action: 'cancel' })
        }
        signal.addEventListener('abort', onAbort, { once: true })
        eventBus.emit('hitl:request', {
            taskId,
            conversationId,
            toolCalls: [{
                id: taskId,
                type: 'function',
                function: { name: 'mcp_question', arguments: JSON.stringify({ title: elicitation.message }) },
                elicitation,
            }],
            resolve: (answer: { approved: boolean; content?: Record<string, unknown> }) => {
                signal.removeEventListener('abort', onAbort)
                if (!answer.approved) resolve({ action: 'decline' })
                else if (elicitation.mode === 'url') resolve({ action: 'accept' })
                // A form approved without values (e.g. a button in a chat channel) was not really answered.
                else if (!answer.content) resolve({ action: 'cancel' })
                else resolve({ action: 'accept', content: answer.content as ElicitResult['content'] })
            },
        })
    })
}

function toElicitation(serverName: string, params: ElicitRequestParams): McpElicitation | undefined {
    if (params.mode !== 'url') return { serverName, message: params.message, mode: 'form', schema: params.requestedSchema as Record<string, unknown> }
    // The link is opened in the user's browser, so only web addresses are offered.
    if (!URL.canParse(params.url) || !/^https?:$/.test(new URL(params.url).protocol)) return undefined
    return { serverName, message: params.message, mode: 'url', url: new URL(params.url).href }
}

/** Let the server ask the user for input while one of its tools runs. */
export function enableElicitation(client: Client, serverName: string): void {
    client.setRequestHandler('elicitation/create', async ({ params }) => {
        const call = callForQuestion(client)
        const elicitation = toElicitation(serverName, params)
        if (!call || !elicitation) return { action: 'cancel' }
        return call.ask(elicitation)
    })
}

/** Links the server wants visited before it accepts the call, when that is why the call failed. */
function requiredUrls(error: unknown): ElicitRequestParams[] {
    if (!(error instanceof ProtocolError) || error.code !== URL_ELICITATION_REQUIRED) return []
    const { elicitations } = (error.data ?? {}) as { elicitations?: unknown }
    return Array.isArray(elicitations)
        ? elicitations.filter((item): item is ElicitRequestParams => item?.mode === 'url' && typeof item.url === 'string')
        : []
}

/** Call a tool with Cynosure's time limits, answering the server's questions through the user. */
export async function callMcpTool(
    client: Client,
    serverName: string,
    params: { name: string; arguments: Record<string, unknown> },
    signal?: AbortSignal,
): Promise<CallToolResult> {
    const call = new ActiveToolCall(signal)
    const calls = activeCalls.get(client) ?? new Set()
    activeCalls.set(client, calls.add(call))
    const send = () => client.callTool(params, {
        signal: call.signal,
        // Supplying onprogress makes the SDK request progress updates.
        onprogress: call.keepAlive,
        // The limits above are authoritative; the SDK's must not fire while a question is open.
        timeout: TOOL_MAX_TIMEOUT_MS + 1000,
        maxTotalTimeout: TOOL_MAX_TIMEOUT_MS + 1000,
    })
    try {
        try {
            return await send()
        } catch (error) {
            const questions = requiredUrls(error).map(item => toElicitation(serverName, item))
            if (!questions.length || !call.conversationId) throw error
            for (const question of questions) {
                const answer = question && await call.ask(question)
                if (answer?.action !== 'accept') throw new Error('The user did not open the link this tool needs.')
            }
            return await send()
        }
    } catch (error) {
        throw call.timeoutError ?? error
    } finally {
        call.end()
        calls.delete(call)
    }
}
