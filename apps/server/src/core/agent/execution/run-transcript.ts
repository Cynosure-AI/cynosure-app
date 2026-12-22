import { nanoid } from 'nanoid'
import { getDb } from '../../../db/database.js'
import { messageContentJson, messageToTranscriptItem, toolContentPreview } from '../../chat/transcript.js'
import type { ToolCall } from '../../gateway/providers/base.provider.js'
import type { RunEvents } from './run-events.js'
import type { ResolvedExecutorConfig, RunState, SavedRow, ToolCallResult } from './types.js'

/** Saves a run's messages and shows each one in the transcript. Does nothing when the run doesn't save messages. */
export class RunTranscript {
    constructor(
        private readonly config: ResolvedExecutorConfig,
        private readonly events: RunEvents,
        private readonly executionId: string,
    ) {}

    /** Save the latest round as a message of its own: its text, thinking, and any tool calls. */
    assistant(state: RunState, toolCalls: ToolCall[] = []): SavedRow | undefined {
        if (!this.config.saveMessages) return undefined
        const { content, lastRoundThinking: thinking, streamId } = state
        const { conversationId } = this.config
        // Only the main agent's turns are replayed from these rows.
        const reasoning = this.config.isPrimaryExecutor ? state.reasoning : undefined
        const { agentId, providerId } = this.config
        const model = state.answeredModel
        const meta = this.config.eventMeta
        const id = nanoid()
        const createdAt = Date.now()
        getDb().prepare(
            `INSERT INTO messages (
                id, conversation_id, role, content, content_blocks_json, tool_calls_json, agent_id,
                ma_codename, ma_agent_name, ma_invocation_id,
                provider, model, reasoning_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
            id, conversationId, 'assistant', content,
            messageContentJson({ id, content, thinking }),
            toolCalls.length ? JSON.stringify(toolCalls) : null, agentId || null,
            (meta?.maCodename as string) || null,
            (meta?.maAgentName as string) || null,
            (meta?.maInvocationId as string) || null,
            providerId || null, model || null, reasoning ? JSON.stringify(reasoning) : null, createdAt
        )
        this.events.chat({
            type: 'transcript-item', item: messageToTranscriptItem({ id, role: 'assistant', content,
                thinking, createdAt, agentId,
                ...(toolCalls.length ? {
                    toolCallIds: toolCalls.map((call) => call.id),
                    toolCalls: toolCalls.map((call) => ({ id: call.id, name: call.function.name, arguments: call.function.arguments })),
                } : {}),
                maCodename: meta?.maCodename as string | undefined,
                maAgentName: meta?.maAgentName as string | undefined, maInvocationId: meta?.maInvocationId as string | undefined,
                provider: providerId, model }, streamId),
        })
        return { id, createdAt }
    }

    /** Save tool result messages to DB and broadcast them to the UI. Returns their rows in the same order. */
    toolResults(results: ToolCallResult[]): SavedRow[] {
        const rows: SavedRow[] = []
        if (!this.config.saveMessages) return rows
        const { conversationId, agentId, agentName, agentIconUrl } = this.config
        const meta = this.config.eventMeta
        const db = getDb()
        for (const tr of results) {
            const toolMsgId = nanoid()
            const now = Date.now()
            rows.push({ id: toolMsgId, createdAt: now })
            db.prepare(
                `INSERT INTO messages (
                    id, conversation_id, role, content, tool_call_id, content_blocks_json, generated_media,
                    agent_id,
                    ma_codename, ma_agent_name, ma_invocation_id,
                    created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
                toolMsgId, conversationId, 'tool', toolContentPreview(tr.output), tr.toolCallId,
                messageContentJson({ id: toolMsgId, content: tr.output, imageDataUrls: tr.images,
                    audioDataUrls: tr.audioFileUrls || tr.audioDataUrls, structuredContent: tr.structuredContent }),
                tr.generatedMedia ? 1 : 0,
                agentId || null,
                (meta?.maCodename as string) || null,
                (meta?.maAgentName as string) || null,
                (meta?.maInvocationId as string) || null,
                now
            )

            this.events.chat({
                type: 'transcript-item', item: messageToTranscriptItem({
                    id: toolMsgId, role: 'tool', content: tr.output,
                    toolCallId: tr.toolCallId, toolSuccess: tr.success,
                    agentId, agentName, agentIconUrl,
                    maCodename: meta?.maCodename as string | undefined,
                    maAgentName: meta?.maAgentName as string | undefined,
                    maInvocationId: meta?.maInvocationId as string | undefined,
                    imageDataUrls: tr.images,
                    audioDataUrls: tr.audioFileUrls || tr.audioDataUrls,
                    structuredContent: tr.structuredContent,
                    createdAt: now,
                }, this.executionId),
            })
        }
        return rows
    }
}
