import type { RegistryAwareToolDefinition, ToolCall, ToolDefinition } from '../../gateway/providers/base.provider.js'
import { preflightFileToolAccess, runInFileAccessScope } from '../../tools/builtin/file-access-policy.js'
import { makeSessionContentTools } from '../../tools/builtin/session-content-tools.js'
import { limitToolOutput } from '../../tools/session-content.js'
import { validateToolArguments } from '../../tools/tool-argument-validator.js'
import { isSubAgentDelegationTool } from '../../tools/tool-policy.js'
import type { Steering } from './steering.js'
import { imageFileUrlsToDataUrls, materializeToolAudio, materializeToolImages, toolReturnsGeneratedMedia } from './tool-media.js'
import type { ResolvedExecutorConfig, ToolCallResult } from './types.js'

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

    constructor(
        private readonly config: Pick<ResolvedExecutorConfig, 'tools' | 'conversationId' | 'signal' | 'usedToolNames'>,
        private readonly steering: Pick<Steering, 'requested'>,
    ) {}

    /** Execute tool calls in model order; neighbouring sub-agent delegations run at the same time.
     *
     * A conversational Stop is an ultimate kill switch. Starting a concurrent
     * read batch made later calls impossible to prevent once the batch had been
     * launched. Sequential dispatch gives the abort signal a hard gate before
     * every individual external action. Delegations keep that gate when they
     * overlap: a sub-agent acts only through its own executor, which checks the
     * same signal before each of its calls.
     */
    async run(
        toolCalls: ToolCall[],
        onDelegationResult: (result: ToolCallResult) => void,
    ): Promise<ToolCallResult[]> {
        const results: ToolCallResult[] = []
        for (let index = 0; index < toolCalls.length;) {
            this.config.signal?.throwIfAborted()
            const batch = this.nextBatch(toolCalls, index)
            index += batch.length
            // Wait for every call to settle, so none is still running when a Stop unwinds the turn.
            const settled = await Promise.allSettled(batch.map(async (tc) => {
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

    /** The calls to run next: one ordinary call, or a run of delegations to different sub-agent sessions. */
    private nextBatch(toolCalls: ToolCall[], start: number): ToolCall[] {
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

    private async runOne(tc: ToolCall): Promise<ToolCallResult> {
        const { signal } = this.config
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
                await runInFileAccessScope(this.config.conversationId, () => preflightFileToolAccess({
                    toolName: registryTool.originalName || tool.name,
                    arguments: args as Record<string, unknown>,
                    conversationId: this.config.conversationId,
                    signal,
                }))
            }

            const timeoutSignal = AbortSignal.timeout(tool.timeout)
            const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
            signal?.throwIfAborted()
            // File tools resolve the conversation's project directory from this scope.
            let execPromise = runInFileAccessScope(this.config.conversationId, () => tool.execute(args, combined))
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
        }
    }

    /** Save an output too large for the context as session content and offer the tools that read it. */
    private async limitOutput(result: ToolCallResult): Promise<ToolCallResult> {
        const tool = this.findTool(result.name)
        const limited = await limitToolOutput({
            conversationId: this.config.conversationId,
            toolName: (tool as RegistryAwareToolDefinition | undefined)?.originalName ?? result.name,
            output: result.output,
        })
        if (limited.output === result.output) return result
        if (limited.ref) this.addLoadedTools(makeSessionContentTools(this.config.conversationId))
        return { ...result, output: limited.output }
    }

    private findTool(name: string): ToolDefinition | undefined {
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
