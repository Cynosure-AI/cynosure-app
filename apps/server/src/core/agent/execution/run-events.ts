import type { ChatEventPayload } from '@shared/types'
import { publishChatEvent } from '../../chat/transcript.js'
import { executionScope, publishExecutionStep, publishToolResults, type ExecutionScope } from '../../chat/execution-events.js'
import type { ResolvedExecutorConfig, ToolCallResult } from './types.js'

/** Publishes a run's chat stream and its execution timeline. */
export class RunEvents {
    readonly scope: 'main' | 'subagent'

    constructor(
        private readonly config: ResolvedExecutorConfig,
        /** The run's primary stream id, which names the execution in every event. */
        private readonly executionId: string,
    ) {
        this.scope = config.streamScope ?? 'main'
    }

    /**
     * Publish an execution event if emission is enabled. Events belong to the
     * execution named in eventMeta (a sub-agent shares its parent's), else to
     * this run's stream.
     */
    execution(publish: (scope: ExecutionScope) => void): void {
        if (!this.config.emitEvents) return
        // Once killed, the caller reports the terminal state. Late tool/model
        // events must never resurrect frontend state.
        if (this.config.signal?.aborted) return
        publish(executionScope(this.config.conversationId, this.executionId, this.config.eventMeta))
    }

    step(taskId: string, iteration: number, status: string, message: string): void {
        this.execution((scope) => publishExecutionStep(scope, { taskId, iteration, status, message }))
    }

    chat(payload: ChatEventPayload): void {
        publishChatEvent(this.config.broadcast, {
            conversationId: this.config.conversationId,
            executionId: this.executionId,
            payload,
        })
    }

    streamStart(streamId: string): void {
        const meta = this.config.eventMeta
        this.chat({ type: 'stream-start', streamId, scope: this.scope,
            agentId: this.config.agentId,
            agentName: this.config.agentName,
            agentIconUrl: this.config.agentIconUrl,
            maCodename: meta?.maCodename as string | undefined,
            maAgentName: meta?.maAgentName as string | undefined,
            invocationId: meta?.maInvocationId as string | undefined,
        })
    }

    streamEnd(streamId: string, extra: Record<string, unknown> = {}): void {
        this.chat({ type: 'stream-end', streamId, scope: this.scope,
            contextWindow: this.config.contextWindow,
            cancelled: extra.cancelled === true,
            model: typeof extra.model === 'string' ? extra.model : undefined,
            usage: extra.usage as { promptTokens: number; completionTokens: number; totalTokens: number; cacheReadTokens?: number } | undefined,
            contextTokens: typeof extra.contextTokens === 'number' ? extra.contextTokens : undefined,
            images: Array.isArray(extra.images) ? extra.images as string[] : undefined,
        })
    }

    toolResults(taskId: string, iteration: number, results: ToolCallResult[]): void {
        if (!results.length) return
        this.execution((scope) => publishToolResults(scope, taskId, iteration, results.map(tr => ({
            toolCallId: tr.toolCallId,
            name: tr.name,
            success: tr.success,
            output: tr.output,
            images: tr.images,
            audioDataUrls: tr.audioFileUrls || tr.audioDataUrls,
            structuredContent: tr.structuredContent,
        }))))
    }
}
