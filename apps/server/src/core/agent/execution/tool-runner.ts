import type { RegistryAwareToolDefinition, ToolCall, ToolDefinition } from '../../gateway/providers/base.provider.js'
import { preflightFileToolAccess, runInFileAccessScope } from '../../tools/builtin/file-access-policy.js'
import { makeSessionContentTools } from '../../tools/builtin/session-content-tools.js'
import { limitToolOutput } from '../../tools/session-content.js'
import { validateToolArguments } from '../../tools/tool-argument-validator.js'
import { TOOL_SEARCH_TOOL_NAME } from '../../tools/builtin/expand-available-toolset.js'
import { isSubAgentDelegationTool } from '../../tools/tool-policy.js'
import { WorkTimeout } from '../work-timeout.js'
import type { Steering } from './steering.js'
import { imageFileUrlsToDataUrls, materializeToolAudio, materializeToolImages, toolReturnsGeneratedMedia } from './tool-media.js'
import type { ResolvedExecutorConfig, ToolCallResult } from './types.js'

/** Read-only calls that run at the same time. */
const MAX_PARALLEL_READS = 8

/** Whether a tool declares that it changes nothing. */
export function isReadOnlyTool(tool: ToolDefinition | undefined): boolean {
    return tool?.execution?.readOnly === true && tool.annotations?.destructiveHint !== true
}

/** Results for calls that are not run, so each call still has its answer in the conversation. */
export function skipToolCalls(toolCalls: ToolCall[], output: string): ToolCallResult[] {
    return toolCalls.map((tc) => ({ toolCallId: tc.id, name: tc.function.name, output, success: false }))
}

/** The sub-agent session a delegation call continues, if any. */
function continuedSessionId(tc: ToolCall): string | undefined {
    try {
        const { invocationId } = JSON.parse(tc.function.arguments) as { invocationId?: unknown }
        return typeof invocationId === 'string' ? invocationId : undefined
    } catch {
        return undefined // The call itself reports invalid arguments.
    }
}

/** Runs the tool calls of a model round. */
export class ToolRunner {
    /** A schedule_wait succeeded: open tasks continue when the wait resumes the conversation. */
    waitScheduled = false
    /** Folder permissions are asked for one at a time: one answer can cover the next call. */
    private folderAccess: Promise<unknown> = Promise.resolve()

    constructor(
        private readonly config: Pick<ResolvedExecutorConfig, 'tools' | 'conversationId' | 'signal' | 'usedToolNames'>,
        private readonly steering: Pick<Steering, 'requested'>,
    ) {}

    /** Execute tool calls in model order; neighbouring read-only calls and neighbouring sub-agent delegations overlap.
     *
     * A conversational Stop is an ultimate kill switch, so every call that can
     * change something runs alone, behind a check of the abort signal. Read-only
     * calls change nothing that a Stop would have to prevent. Delegations keep
     * the gate when they overlap: a sub-agent acts only through its own
     * executor, which checks the same signal before each of its calls.
     *
     * Calls in `refused` are not run; the map holds what the model is told instead.
     */
    async run(
        toolCalls: ToolCall[],
        onDelegationResult: (result: ToolCallResult) => void,
        refused: ReadonlyMap<string, string> = new Map(),
    ): Promise<ToolCallResult[]> {
        const results: ToolCallResult[] = []
        for (let index = 0; index < toolCalls.length;) {
            this.config.signal?.throwIfAborted()
            const batch = this.nextBatch(toolCalls, index)
            index += batch.length
            // Wait for every call to settle, so none is still running when a Stop unwinds the turn.
            const settled = await Promise.allSettled(batch.map(async (tc) => {
                const refusal = refused.get(tc.id)
                if (refusal !== undefined) {
                    const [result] = skipToolCalls([tc], refusal)
                    if (isSubAgentDelegationTool(tc.function.name)) onDelegationResult(result)
                    return result
                }
                this.config.usedToolNames?.add(tc.function.name)
                const result = await this.limitOutput(await this.runOne(tc))
                if (result.success && this.isWaitCall(tc)) this.waitScheduled = true
                if (isSubAgentDelegationTool(tc.function.name)) onDelegationResult(result)
                return result
            }))
            for (const outcome of settled) {
                if (outcome.status === 'rejected') throw outcome.reason
                results.push(outcome.value)
            }
            this.config.signal?.throwIfAborted()
            if (this.steering.requested) {
                results.push(...skipToolCalls(toolCalls.slice(index), 'Skipped because the user supplied a steering instruction.'))
                break
            }
        }
        return results
    }

    /** The calls to run next: one ordinary call, some read-only calls, or delegations to different sub-agent sessions. */
    private nextBatch(toolCalls: ToolCall[], start: number): ToolCall[] {
        const reads: ToolCall[] = []
        while (reads.length < MAX_PARALLEL_READS && start + reads.length < toolCalls.length
            && this.canOverlap(toolCalls[start + reads.length])) reads.push(toolCalls[start + reads.length])
        if (reads.length) return reads

        const batch: ToolCall[] = []
        const continuedSessions = new Set<string>()
        for (const tc of toolCalls.slice(start)) {
            if (!isSubAgentDelegationTool(tc.function.name)) break
            // Follow-ups to one session build on each other's saved transcript.
            const sessionId = continuedSessionId(tc)
            if (sessionId && continuedSessions.has(sessionId)) break
            if (sessionId) continuedSessions.add(sessionId)
            batch.push(tc)
        }
        return batch.length ? batch : [toolCalls[start]]
    }

    private canOverlap(tc: ToolCall): boolean {
        const tool = this.findTool(tc.function.name)
        // Tool search changes the tool list, whose order the prompt cache depends on.
        return isReadOnlyTool(tool) && (tool as RegistryAwareToolDefinition).originalName !== TOOL_SEARCH_TOOL_NAME
            && tool!.name !== TOOL_SEARCH_TOOL_NAME
    }

    private async runOne(tc: ToolCall): Promise<ToolCallResult> {
        const { signal } = this.config
        let timeout: WorkTimeout | undefined
        try {
            signal?.throwIfAborted()
            const args = JSON.parse(tc.function.arguments || '{}') // Some models send nothing for a call without arguments.
            const tool = this.findTool(tc.function.name)

            if (!tool) {
                return { toolCallId: tc.id, name: tc.function.name, output: `Error: Unknown tool "${tc.function.name}"`, success: false }
            }

            const validation = validateToolArguments(args, tool.parameters)
            if (!validation.valid) {
                return {
                    toolCallId: tc.id,
                    name: tc.function.name,
                    output: `Invalid tool arguments: ${validation.errors.join('; ')}`,
                    success: false,
                }
            }

            const registryTool = tool as RegistryAwareToolDefinition
            if (registryTool.namespaceId === 'builtin:files') {
                const access = this.folderAccess.then(() => runInFileAccessScope(this.config.conversationId, () => preflightFileToolAccess({
                    toolName: registryTool.originalName || tool.name,
                    arguments: args as Record<string, unknown>,
                    conversationId: this.config.conversationId,
                    signal,
                })))
                this.folderAccess = access.catch(() => {})
                await access
            }

            const limit = timeout = new WorkTimeout(tool.timeout)
            const combined = signal ? AbortSignal.any([signal, limit.signal]) : limit.signal
            signal?.throwIfAborted()
            // File tools resolve the conversation's project directory from this scope.
            let execPromise = limit.run(() => runInFileAccessScope(this.config.conversationId, () => tool.execute(args, combined)))
            execPromise = Promise.race([
                execPromise,
                new Promise<never>((_, reject) => {
                    const onAbort = () => reject(signal?.aborted
                        ? signal.reason || new DOMException('Cancelled', 'AbortError')
                        : new Error(`Tool "${tc.function.name}" timed out after ${Math.round(tool.timeout / 1000)}s`))
                    if (combined.aborted) { onAbort(); return }
                    combined.addEventListener('abort', onAbort, { once: true })
                })
            ])

            const res = await execPromise
            signal?.throwIfAborted()
            if (typeof res === 'string') {
                return { toolCallId: tc.id, name: tc.function.name, output: res, success: true }
            }
            if (res?.loadedTools?.length) {
                this.addLoadedTools(res.loadedTools, res.loadedToolsAfter)
            }
            const images = await materializeToolImages(res, this.config.conversationId)
            const imageDataUrls = res?.imageDataUrls?.length
                ? res.imageDataUrls
                : imageFileUrlsToDataUrls(images)
            const audioFileUrls = await materializeToolAudio(res, this.config.conversationId)
            const hasReturnedMedia = Boolean(images?.length || audioFileUrls?.length || res?.audioDataUrls?.length)
            const serializedResult = JSON.stringify(res)
            const output = res?.output?.trim()
                ? res.output
                : res?.error
                    ? `Error: ${res.error}`
                    : serializedResult === undefined ? '(tool returned no output)' : serializedResult
            return {
                toolCallId: tc.id,
                name: tc.function.name,
                output,
                success: res?.success !== false,
                images,
                imageDataUrls,
                audioDataUrls: res?.audioDataUrls,
                audioFileUrls,
                generatedMedia: hasReturnedMedia && toolReturnsGeneratedMedia(tool),
                structuredContent: res?.structuredContent,
                content: res?.content,
            }
        } catch (err) {
            if (signal?.aborted || (err as Error).name === 'AbortError') throw err
            return { toolCallId: tc.id, name: tc.function.name, output: `Error: ${(err as Error).message}`, success: false }
        } finally {
            timeout?.clear()
        }
    }

    /** Save an output too large for the context as session content and offer the tools that read it. */
    private async limitOutput(result: ToolCallResult): Promise<ToolCallResult> {
        const tool = this.findTool(result.name)
        const limited = await limitToolOutput({
            conversationId: this.config.conversationId,
            toolName: (tool as RegistryAwareToolDefinition | undefined)?.originalName ?? result.name,
            output: result.output,
            showPath: this.config.tools.some((candidate) => (candidate as RegistryAwareToolDefinition).namespaceId === 'builtin:shell'),
        })
        if (limited.output === result.output) return result
        if (limited.ref) this.addLoadedTools(makeSessionContentTools(this.config.conversationId))
        return { ...result, output: limited.output }
    }

    findTool(name: string): ToolDefinition | undefined {
        const direct = this.config.tools.find(tool => tool.name === name)
        if (direct) return direct

        const originalNameMatches = this.config.tools.filter((tool) => {
            const originalName = (tool as ToolDefinition & { originalName?: string }).originalName
            return originalName === name
        })
        return originalNameMatches.length === 1 ? originalNameMatches[0] : undefined
    }

    addLoadedTools(tools: ToolDefinition[], after?: string): void {
        const existingNames = new Set(this.config.tools.map(tool => tool.name))
        const added: ToolDefinition[] = []
        for (const tool of tools) {
            if (existingNames.has(tool.name)) continue
            added.push(tool)
            existingNames.add(tool.name)
        }
        // Tool definitions lead the cached prompt. Insert loaded tools where the
        // next turn will offer them, so that turn reuses this round's prefix.
        const anchor = after ? this.config.tools.findIndex(tool => tool.name === after) : -1
        if (anchor === -1) this.config.tools.push(...added)
        else this.config.tools.splice(anchor + 1, 0, ...added)
    }

    private isWaitCall(tc: ToolCall): boolean {
        const tool = this.findTool(tc.function.name)
        const name = tool ? (tool as ToolDefinition & { originalName?: string }).originalName || tool.name : tc.function.name
        return name === 'schedule_wait'
    }
}
