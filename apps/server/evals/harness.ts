import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { nanoid } from 'nanoid'
import type { PermissionMode } from '@shared/types'
import { getDb } from '../src/db/database.js'
import { AgentExecutor } from '../src/core/agent/agent-executor.js'
import { createHistorySummarizer } from '../src/core/agent/context-compactor.js'
import { WorkTimeout } from '../src/core/agent/work-timeout.js'
import type { ApprovalResult } from '../src/core/agent/hitl-gate.js'
import type { LLMGateway } from '../src/core/gateway/gateway.js'
import type { CompletionRequest, CompletionResponse, ToolDefinition } from '../src/core/gateway/providers/base.provider.js'
import { getBuiltInNamespace } from '../src/core/tools/built-in-tools.js'
import { addFileAccessRoot, removeFileAccessRoot } from '../src/core/tools/builtin/file-access-policy.js'
import { makeFileTools } from '../src/core/tools/builtin/file-tools.js'
import { getEventBus } from '../src/core/telemetry/event-bus.js'

const MAX_ROUNDS = 40
const DEFAULT_CONTEXT_WINDOW = 64_000
const DEFAULT_TIME_LIMIT_MS = 5 * 60_000

export interface EvalTask {
    id: string
    /** What the task finds out about the harness. */
    measures: string
    /** Files in the workspace before the run, by relative path. */
    files?: Record<string, string>
    /** Tools offered beside the native file tools. */
    tools?: () => ToolDefinition[]
    /** Offers only the task's own tools. */
    withoutFileTools?: boolean
    /** Default: full. */
    permissionMode?: PermissionMode
    /** How the user answers approval requests. Default: allow. */
    approvals?: 'allow' | 'deny'
    /** Tokens. A small one forces the run to compact its context. */
    contextWindow?: number
    maxOutputTokens?: number
    prompt: string
    /** Returns what is wrong with the outcome; an empty list passes. */
    check: (outcome: EvalOutcome) => string[]
}

export interface EvalOutcome {
    reply: string
    /** Every file in the workspace after the run, by relative path. */
    files: Record<string, string>
    calls: EvalToolCall[]
    metrics: EvalMetrics
}

/** A tool that ran. Refused calls and calls with invalid arguments are not included. */
export interface EvalToolCall {
    name: string
    args: Record<string, unknown>
    startedAt: number
    endedAt: number
}

export interface EvalMetrics {
    durationMs: number
    /** Time until the first text, reasoning, or tool call of the run. */
    firstOutputMs?: number
    toolRounds: number
    toolCalls: number
    /** Most tools running at the same time. */
    parallelTools: number
    /** Model requests, including summaries and retries. */
    requests: number
    inputTokens: number
    cachedTokens: number
    outputTokens: number
    /** Largest request of the run. */
    peakInputTokens: number
    summaries: number
}

export interface EvalResult {
    task: string
    passed: boolean
    /** The provider refused or failed, for example at a rate limit. Says nothing about the task. */
    unavailable: boolean
    problems: string[]
    metrics: EvalMetrics
    reply: string
}

export interface EvalTarget {
    gateway: LLMGateway
    providerId: string
    model: string
    /** Awaited before every model request, to stay below a rate limit. Does not count as time of the run. */
    beforeRequest?: () => Promise<void>
}

/**
 * Run one task through the real agent loop, in a workspace of its own.
 * CYNOSURE_DATA_DIR has to point to a throwaway directory. Tool and memory
 * routing, which happen before the loop, are not part of it.
 */
export async function runEvalTask(task: EvalTask, target: EvalTarget, workRoot: string, timeLimitMs = DEFAULT_TIME_LIMIT_MS): Promise<EvalResult> {
    if (!process.env.CYNOSURE_DATA_DIR) throw new Error('Evals must set CYNOSURE_DATA_DIR; refusing to use the real data directory.')
    const conversationId = nanoid()
    const workspace = await fs.realpath(await fs.mkdtemp(path.join(workRoot, `${task.id}-`)))
    for (const [name, content] of Object.entries(task.files ?? {})) {
        await fs.mkdir(path.dirname(path.join(workspace, name)), { recursive: true })
        await fs.writeFile(path.join(workspace, name), content)
    }
    const now = Date.now()
    const db = getDb()
    db.prepare('INSERT INTO conversations (id, title, permission_mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(conversationId, task.id, task.permissionMode ?? 'full', now, now)
    await addFileAccessRoot(workspace)

    const clock = new WorkTimeout(timeLimitMs)
    const { signal } = clock
    const calls: EvalToolCall[] = []
    const metrics: EvalMetrics = {
        durationMs: 0, toolRounds: 0, toolCalls: 0, parallelTools: 0, requests: 0,
        inputTokens: 0, cachedTokens: 0, outputTokens: 0, peakInputTokens: 0, summaries: 0,
    }
    const provider: ProviderState = {}
    const gateway = meteredGateway(target, metrics, clock, provider)
    const fileTools = task.withoutFileTools
        ? []
        : makeFileTools().map((tool) => ({ ...tool, originalName: tool.name, namespaceId: getBuiltInNamespace(tool.name).id }))
    const tools = [...fileTools, ...(task.tools?.() ?? [])].map((tool) => recorded(tool, calls))

    // Nobody is there to answer. Folders outside the workspace are never allowed.
    const answer = (event: unknown) => {
        const request = event as { conversationId?: string; toolCalls: Array<{ function: { name: string } }>; resolve: (result: ApprovalResult) => void }
        if (request.conversationId !== conversationId) return
        const outside = request.toolCalls.some((call) => call.function.name === 'file_access_permission')
        const approved = !outside && task.approvals !== 'deny'
        request.resolve(approved ? { approved } : { approved, denied: true })
    }
    const stopAnswering = getEventBus().on('hitl:request', answer)

    const problems: string[] = []
    let reply = ''
    let unavailable = false
    try {
        const broadcast = () => {}
        const contextWindow = task.contextWindow ?? DEFAULT_CONTEXT_WINDOW
        const result = await new AgentExecutor({
            gateway, tools, conversationId, broadcast, signal, contextWindow,
            providerId: target.providerId,
            model: target.model,
            hitl: true,
            maxRounds: MAX_ROUNDS,
            maxOutputTokens: task.maxOutputTokens,
            reasoningEffort: 'low',
            contextStrategy: 'compact',
            summarizeHistory: createHistorySummarizer({
                gateway, providerId: target.providerId, responseModel: target.model, conversationId, db, broadcast, signal, save: true,
            }),
        }).run([
            { role: 'system', content: `You are a helpful assistant. You work for the user with the tools you are given. The user's files are in ${workspace}.` },
            { role: 'user', content: task.prompt },
        ])
        reply = result.content
        metrics.toolRounds = result.toolRounds
        if (result.limitReached) problems.push(`The run ended at its limit (${result.limitReached}).`)
    } catch (error) {
        unavailable = !signal.aborted && provider.refusal !== undefined
        problems.push(signal.aborted
            ? `The run did not finish within ${Math.round(timeLimitMs / 1000)} seconds.`
            : `${unavailable ? 'The provider did not answer' : 'The run failed'}: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
        metrics.durationMs = Math.round(clock.elapsedMs())
        clock.clear()
        stopAnswering()
        removeFileAccessRoot(workspace)
    }

    metrics.toolCalls = calls.length
    metrics.parallelTools = mostOverlapping(calls)
    // A run that broke off is judged by that alone.
    if (!problems.length) problems.push(...task.check({ reply, files: await readTree(workspace), calls, metrics }))
    return { task: task.id, passed: problems.length === 0, unavailable, problems, metrics, reply }
}

interface ProviderState {
    /** Status of the last request, if the provider refused it or failed. */
    refusal?: number
}

/** Bad requests are ours to fix; everything else is about the key, the limits, or the provider. */
const REQUEST_ERRORS = new Set([400, 413, 422])

function refusalStatus(error: unknown): number | undefined {
    const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown }
    // An error in the middle of a stream has its status only as the code.
    const value = Number(status ?? code)
    return value >= 400 && value < 600 && !REQUEST_ERRORS.has(value) ? value : undefined
}

/** Counts the requests and tokens of a run, without changing the gateway for others. */
function meteredGateway({ gateway, beforeRequest }: EvalTarget, metrics: EvalMetrics, clock: WorkTimeout, provider: ProviderState): LLMGateway {
    const startRequest = async () => {
        if (beforeRequest) await clock.pauseDuring(beforeRequest())
        metrics.requests++
        provider.refusal = undefined
    }
    const count = (usage: CompletionResponse['usage'] | undefined) => {
        if (!usage) return
        metrics.inputTokens += usage.promptTokens
        metrics.outputTokens += usage.completionTokens
        metrics.cachedTokens += usage.cacheReadTokens ?? 0
        metrics.peakInputTokens = Math.max(metrics.peakInputTokens, usage.promptTokens)
    }
    const metered = Object.create(gateway) as LLMGateway
    metered.complete = async (request: CompletionRequest, providerId?: string) => {
        await startRequest()
        metrics.summaries++
        try {
            const response = await gateway.complete(request, providerId)
            count(response.usage)
            return response
        } catch (error) {
            provider.refusal = refusalStatus(error)
            throw error
        }
    }
    metered.streamComplete = async function* (request: CompletionRequest, providerId?: string) {
        await startRequest()
        let usage: CompletionResponse['usage'] | undefined
        try {
            for await (const chunk of gateway.streamComplete(request, providerId)) {
                if (chunk.content || chunk.thinking || chunk.toolCalls?.length) metrics.firstOutputMs ??= Math.round(clock.elapsedMs())
                usage = chunk.usage ?? usage
                yield chunk
            }
        } catch (error) {
            provider.refusal = refusalStatus(error)
            throw error
        } finally {
            count(usage)
        }
    }
    return metered
}

function recorded(tool: ToolDefinition, calls: EvalToolCall[]): ToolDefinition {
    return {
        ...tool,
        execute: async (params, signal) => {
            const call: EvalToolCall = { name: tool.name, args: (params ?? {}) as Record<string, unknown>, startedAt: performance.now(), endedAt: Infinity }
            calls.push(call)
            try {
                return await tool.execute(params, signal)
            } finally {
                call.endedAt = performance.now()
            }
        },
    }
}

function mostOverlapping(calls: EvalToolCall[]): number {
    return Math.max(0, ...calls.map((call) =>
        calls.filter((other) => other.startedAt <= call.startedAt && other.endedAt > call.startedAt).length))
}

async function readTree(root: string): Promise<Record<string, string>> {
    const entries = await fs.readdir(root, { recursive: true, withFileTypes: true })
    const files: Record<string, string> = {}
    for (const entry of entries) {
        if (!entry.isFile()) continue
        const file = path.join(entry.parentPath, entry.name)
        files[path.relative(root, file).split(path.sep).join('/')] = await fs.readFile(file, 'utf8')
    }
    return files
}
