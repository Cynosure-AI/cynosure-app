import { nanoid } from 'nanoid'
import { getDb } from '../../db/database.js'
import { registerActiveExecution } from '../chat/active-executions.js'
import { buildConversationHistory, type BuiltChatHistory } from '../chat/message-history.js'
import { mediaFileUrlToDataUrl } from '../media/media-files.js'

/** Register a channel turn with the shared execution registry; Stop in the app or the channel cancels it. */
export function beginChannelExecution(input: {
    channelId: string
    /** Null for Cyno. */
    agentId: string | null
    model: string | null
    conversationId: string
}): { streamId: string; controller: AbortController } {
    const streamId = nanoid()
    const controller = new AbortController()
    registerActiveExecution({
        id: streamId, origin: 'channel', channelId: input.channelId, agentId: input.agentId,
        conversationId: input.conversationId, model: input.model, startedAt: Date.now(),
    }, controller)
    return { streamId, controller }
}

export function buildChannelHistory(conversationId: string, agentId: string | null, inlineAttachmentTextLimit: number): BuiltChatHistory {
    return buildConversationHistory({ db: getDb(), conversationId, mainAgentId: agentId, inlineAttachmentTextLimit })
}

export function channelImageDataUrl(source: string): string | null {
    if (source.startsWith('data:image/')) return source
    return mediaFileUrlToDataUrl(source)
}

