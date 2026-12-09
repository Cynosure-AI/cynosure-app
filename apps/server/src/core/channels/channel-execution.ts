import { nanoid } from 'nanoid'
import { getDb } from '../../db/database.js'
import { messageContentJson, messageToTranscriptItem, publishChatEvent } from '../chat/transcript.js'
import { interruptPlanningRun } from '../agent/planning-state.js'
import { cancelPostActions } from '../agent/post-execution.js'
import { getEventBus } from '../telemetry/event-bus.js'
import { buildConversationHistory, type BuiltChatHistory } from '../chat/message-history.js'
import type { ActiveChannelExecutionEntry } from './base.channel.js'
import { mediaFileUrlToDataUrl, materializeAudioFiles, materializeImageFiles } from '../media/media-files.js'

type BroadcastFn = (event: string, data: unknown) => void
export type ActiveChannelExecutionMap = Map<string, ActiveChannelExecutionEntry>

export function persistChannelUserMessage(input: {
    broadcast: BroadcastFn
    conversationId: string
    messageId: string
    content: string
    images: string[]
    audio: string[]
    createdAt: number
}): void {
    const { broadcast, conversationId, messageId, content, images, audio, createdAt } = input
    const db = getDb()
    db.prepare(`INSERT INTO messages (id, conversation_id, role, content, content_blocks_json, created_at)
        VALUES (?, ?, 'user', ?, ?, ?)`).run(messageId, conversationId, content,
        messageContentJson({ id: messageId, content, imageDataUrls: images, audioDataUrls: audio }), createdAt)
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(createdAt, conversationId)
    publishChatEvent(broadcast, { conversationId, executionId: 'external', payload: {
        type: 'transcript-item', item: messageToTranscriptItem({
            id: messageId, role: 'user', content, imageDataUrls: images, audioDataUrls: audio, createdAt,
        }),
    } })
}

export function beginChannelExecution(input: {
    executions: ActiveChannelExecutionMap
    channelId: string
    agent: { id: string; model: string | null }
    conversationId: string
    broadcast: BroadcastFn
}): { streamId: string; controller: AbortController } {
    const streamId = nanoid()
    const controller = new AbortController()
    input.executions.set(streamId, {
        exec: {
            id: streamId,
            channelId: input.channelId,
            agentId: input.agent.id,
            conversationId: input.conversationId,
            model: input.agent.model || null,
            startedAt: Date.now(),
        },
        controller,
    })
    input.broadcast('channel:conversation-state', {
        conversationId: input.conversationId,
        agentId: input.agent.id,
        running: true,
    })
    return { streamId, controller }
}

export function updateChannelExecution(
    executions: ActiveChannelExecutionMap,
    executionId: string,
    patch: { model?: string | null; planningRunId?: string },
): void {
    const entry = executions.get(executionId)
    if (!entry) return
    entry.exec = { ...entry.exec, ...patch }
}

export function cancelChannelExecution(
    executions: ActiveChannelExecutionMap,
    executionId: string,
): boolean {
    const entry = executions.get(executionId)
    if (!entry || entry.controller.signal.aborted) return false
    if (entry.exec.planningRunId) {
        interruptPlanningRun(entry.exec.planningRunId, { error: 'Interrupted before completion.' })
    }
    getEventBus().emit('hitl:clear-conversation', { conversationId: entry.exec.conversationId })
    cancelPostActions(entry.exec.conversationId)
    entry.controller.abort()
    return true
}

export function cancelChannelExecutionsWhere(
    executions: ActiveChannelExecutionMap,
    predicate: (entry: ActiveChannelExecutionEntry) => boolean,
): number {
    let cancelled = 0
    for (const [id, entry] of executions) {
        if (predicate(entry) && cancelChannelExecution(executions, id)) cancelled++
    }
    return cancelled
}

export function finishChannelExecution(input: {
    executions: ActiveChannelExecutionMap
    executionId: string
    conversationId: string
    agentId: string
    broadcast: BroadcastFn
}): void {
    input.executions.delete(input.executionId)
    input.broadcast('channel:conversation-state', {
        conversationId: input.conversationId,
        agentId: input.agentId,
        running: false,
    })
}

export function buildChannelHistory(conversationId: string, agentId: string | null, inlineAttachmentTextLimit: number): BuiltChatHistory {
    return buildConversationHistory({ db: getDb(), conversationId, mainAgentId: agentId, inlineAttachmentTextLimit })
}

export async function materializeChannelInputImages(
    imageDataUrls: string[],
    conversationId: string,
): Promise<string[]> {
    if (!imageDataUrls.length) return []
    try {
        const files = await materializeImageFiles(imageDataUrls, conversationId)
        return files.map((file) => file.url)
    } catch (err) {
        console.warn('[channels] Failed to materialize input images, retaining inline data:', err)
        return imageDataUrls
    }
}

export async function materializeChannelInputAudio(
    audioDataUrls: string[],
    conversationId: string,
): Promise<string[]> {
    if (!audioDataUrls.length) return []
    try {
        const files = await materializeAudioFiles(audioDataUrls, conversationId)
        return files.map((file) => file.url)
    } catch (err) {
        console.warn('[channels] Failed to materialize input audio, retaining inline data:', err)
        return audioDataUrls
    }
}

export function channelImageDataUrl(source: string): string | null {
    if (source.startsWith('data:image/')) return source
    return mediaFileUrlToDataUrl(source)
}

