import { reactive, ref, type Ref } from 'vue'
import { api } from '../api/client'
import type { MessageToolCall, PendingMedia } from '@shared/types'
import type { DisplayMessage } from '../stores/chat.store'

export interface TokenUsage {
    promptTokens: number
    completionTokens: number
    totalTokens: number
    /** Input read from the provider's prompt cache; unset when the provider did not report it. */
    cacheReadTokens?: number
    model?: string
    /** Cumulative context token count from the server (updated every LLM round) */
    contextTokens?: number
}

interface StreamBuffer {
    streamId: string
    conversationId: string
    content: string
    thinking: string
    images: string[]
    videos: string[]
    pendingMedia?: PendingMedia
    active: boolean
    agentId?: string
    agentName?: string
    agentIconUrl?: string | null
    maCodename?: string
    maAgentName?: string
    maInvocationId?: string
    createdAt: number
    sequence?: number
    persistedMessageId?: string
}

export type StreamScope = 'main' | 'subagent'

interface StreamIdentity {
    streamId: string
    conversationId: string
    /** The primary stream of a run, or a sub-agent's stream inside it. Defaults to main. */
    scope?: StreamScope
}

export interface StreamStart extends StreamIdentity {
    sequence?: number
    createdAt?: number
    agentId?: string
    agentName?: string
    agentIconUrl?: string | null
    maCodename?: string
    maAgentName?: string
    maInvocationId?: string
}

export interface StreamDelta extends StreamIdentity {
    content?: string
    thinking?: string
    images?: string[]
    videos?: string[]
    /** The stream started on an image or video; the next media it adds fulfils it. */
    pendingMedia?: PendingMedia
}

type Usage = { promptTokens: number; completionTokens: number; totalTokens: number; cacheReadTokens?: number }

export interface StreamEnd extends StreamIdentity {
    cancelled?: boolean
    usage?: Usage
    model?: string
    contextWindow?: number
    contextTokens?: number
    images?: string[]
}

export interface ChatStreamingState {
    isStreaming: Ref<boolean>
    currentStreamId: Ref<string | null>
    lastUsage: Ref<TokenUsage | null>
    subAgentUsage: Ref<TokenUsage | null>

    primaryStreamId: Ref<string | null>
    primaryStreamAgent: Ref<{ agentId?: string; agentName?: string; agentIconUrl?: string | null }>
    streamBuffers: Map<string, StreamBuffer>
    subAgentStreamBuffers: Map<string, StreamBuffer>
    clearConversationStreamState(conversationId: string): void
    findStreamingMsg(streamId?: string): DisplayMessage | undefined
    restorePrimaryStream(conversationId: string): void
    restoreSubAgentStreams(conversationId: string): void
    finalizeCurrentStreaming(conversationId: string): void
    handleStreamStart(data: StreamStart): void
    handleStreamDelta(data: StreamDelta): void
    handleStreamReset(data: { streamId: string; conversationId: string; sequence?: number; createdAt?: number }): void
    handleStreamDiscard(data: { streamId: string; conversationId: string }): void
    handleStreamUsage(data: { conversationId: string; usage: Usage; scope?: StreamScope; model?: string; contextWindow?: number; contextTokens?: number }): void
    handleStreamEnd(data: StreamEnd): void
    handleStreamError(data: { streamId: string; conversationId: string; error: string }): void
    handleTitleUpdated(data: { conversationId: string; title: string }): void
    handleNewMessage(data: { conversationId: string; streamId?: string; message: { id: string; conversationId: string; sequence?: number; toolCallIds?: string[]; toolCalls?: MessageToolCall[]; toolCallId?: string; toolSuccess?: boolean; role: string; isError?: boolean; stopped?: boolean; content: string; thinking?: string; createdAt: number; imageDataUrls?: string[]; videoDataUrls?: string[]; audioDataUrls?: string[]; structuredContent?: unknown; fileAttachments?: { name: string; href?: string }[]; agentId?: string; agentName?: string; agentIconUrl?: string | null; maCodename?: string; maAgentName?: string; maInvocationId?: string } }): void
    handleCompactEvent(data: { conversationId: string; messageId: string; summary: string; compactedMessageCount: number; model: string; createdAt: number }): void
    handleCompactStart(data: { conversationId: string }): void
    handleCompactError(data: { conversationId: string; error: string }): void
}

export function useChatStreaming(
    activeConversationId: Ref<string | null>,
    messages: Ref<DisplayMessage[]>,
    conversations: Ref<{ id: string; title: string; updatedAt?: number; lastReadAt?: number | null }[]>,
    contextWindow: Ref<number | null>,
): ChatStreamingState {
    const isStreaming = ref(false)
    const currentStreamId = ref<string | null>(null)
    const lastUsage = ref<TokenUsage | null>(null)
    const subAgentUsage = ref<TokenUsage | null>(null)
    const primaryStreamId = ref<string | null>(null)
    const primaryStreamAgent = ref<{ agentId?: string; agentName?: string; agentIconUrl?: string | null }>({})
    // These maps are consumed by computed state outside this composable. Keep
    // them reactive so adding/removing a stream invalidates those computations.
    const streamBuffers = reactive(new Map<string, StreamBuffer>())
    const subAgentStreamBuffers = reactive(new Map<string, StreamBuffer>())
    const subAgentStreamMsgs = new Map<string, DisplayMessage>()
    /** Tracks the last completed (non-empty) sub-agent message so the final
     *  subagent-stream-end event (which carries model/usage) can find it
     *  even after subAgentStreamMsgs has been cleared for a stream. */
    const lastCompletedSubAgentMsgs = new Map<string, DisplayMessage>()
    /** All primary-stream messages created in the current turn (reset on stream-start).
     *  Used to back-fill the model on earlier round messages when stream-end arrives. */
    const currentTurnMsgs: DisplayMessage[] = []

    function scopedStreamKey(conversationId: string, streamId: string): string {
        return `${conversationId}::${streamId}`
    }

    function findStreamingMsg(streamId?: string): DisplayMessage | undefined {
        for (let i = messages.value.length - 1; i >= 0; i--) {
            if (!messages.value[i].isStreaming) continue
            if (!streamId || messages.value[i].streamId === streamId) return messages.value[i]
        }
        return undefined
    }

    function findMsgByStreamId(streamId: string): DisplayMessage | undefined {
        for (let i = messages.value.length - 1; i >= 0; i--) {
            if (messages.value[i].streamId === streamId) return messages.value[i]
        }
        return undefined
    }

    function hasVisibleContent(msg: DisplayMessage): boolean {
        return Boolean(msg.content || msg.thinking || msg.imageDataUrls?.length || msg.videoDataUrls?.length)
    }

    function removeMessage(msg: DisplayMessage): void {
        const idx = messages.value.indexOf(msg)
        if (idx !== -1) messages.value.splice(idx, 1)
    }

    /** Stop a stream's message, dropping it if nothing was ever shown in it. */
    function settleMessage(msg: DisplayMessage): void {
        msg.isStreaming = false
        if (!hasVisibleContent(msg)) removeMessage(msg)
    }

    function pushStreamErrorMessage(error: string): void {
        messages.value.push({
            id: `error_${Date.now()}`,
            role: 'assistant',
            content: error,
            isError: true,
            createdAt: Date.now()
        })
    }

    function findReusableStreamingPlaceholder(): DisplayMessage | undefined {
        for (let i = messages.value.length - 1; i >= 0; i--) {
            const msg = messages.value[i]
            if (msg.role === 'user') return undefined
            if (msg.role !== 'assistant' || !msg.isStreaming || msg.streamId || hasVisibleContent(msg)) continue
            return msg
        }
        return undefined
    }

    function findPersistedMatchForBuffer(buf: StreamBuffer): DisplayMessage | undefined {
        // A primary stream ID spans multiple tool rounds. Only the saved ID
        // for this round, or a transcript sequence after its reset, can match.
        return [...messages.value].reverse().find((message) => message.role === 'assistant' && !message.isError && (
            buf.persistedMessageId
                ? message.id === buf.persistedMessageId
                : message.streamId === buf.streamId && buf.sequence !== undefined
                    && message.sequence !== undefined && message.sequence > buf.sequence
        ))
    }

    function newBuffer(data: StreamStart): StreamBuffer {
        return {
            streamId: data.streamId,
            conversationId: data.conversationId,
            content: '',
            thinking: '',
            images: [],
            videos: [],
            active: true,
            agentId: data.agentId,
            agentName: data.agentName,
            agentIconUrl: data.agentIconUrl,
            maCodename: data.maCodename,
            maAgentName: data.maAgentName,
            maInvocationId: data.maInvocationId,
            createdAt: data.createdAt ?? Date.now(),
            sequence: data.sequence,
        }
    }

    /** A live message showing everything a stream's buffer holds so far. */
    function streamMessage(id: string, buf: StreamBuffer): DisplayMessage {
        return {
            id,
            sequence: buf.sequence,
            role: 'assistant',
            content: buf.content,
            streamId: buf.streamId,
            thinking: buf.thinking || undefined,
            imageDataUrls: buf.images.length ? [...buf.images] : undefined,
            videoDataUrls: buf.videos.length ? [...buf.videos] : undefined,
            pendingMedia: buf.pendingMedia,
            agentId: buf.agentId,
            agentName: buf.agentName,
            agentIconUrl: buf.agentIconUrl,
            maCodename: buf.maCodename,
            maAgentName: buf.maAgentName,
            maInvocationId: buf.maInvocationId,
            createdAt: buf.createdAt,
            isStreaming: true
        }
    }

    function hydrateMessageFromBuffer(msg: DisplayMessage, buf: StreamBuffer): void {
        msg.streamId = buf.streamId
        msg.content = buf.content
        msg.thinking = buf.thinking || undefined
        msg.agentId = buf.agentId
        msg.agentName = buf.agentName
        msg.agentIconUrl = buf.agentIconUrl
        msg.maCodename = buf.maCodename
        msg.maAgentName = buf.maAgentName
        msg.maInvocationId = buf.maInvocationId
        msg.isStreaming = true
        msg.pendingMedia = buf.pendingMedia
        appendUniqueImages(msg, buf.images)
        appendUniqueVideos(msg, buf.videos)
    }

    /** `existing` with the entries of `additions` it lacks appended; `existing` itself when there are none. */
    function withUnique(existing: string[] | undefined, additions: string[] | undefined): string[] | undefined {
        if (!additions?.length) return existing
        const seen = new Set(existing)
        const next = additions.filter((url) => !seen.has(url) && Boolean(seen.add(url)))
        return next.length ? [...(existing ?? []), ...next] : existing
    }

    function appendUniqueImages(msg: DisplayMessage, images: string[]): void {
        msg.imageDataUrls = withUnique(msg.imageDataUrls, images)
    }

    function appendUniqueVideos(msg: DisplayMessage, videos: string[]): void {
        msg.videoDataUrls = withUnique(msg.videoDataUrls, videos)
    }

    /** The buffer collecting a stream: one primary stream per conversation, any number of sub-agent streams. */
    function bufferFor(scope: StreamScope, conversationId: string, streamId: string): StreamBuffer | undefined {
        if (scope === 'subagent') return subAgentStreamBuffers.get(scopedStreamKey(conversationId, streamId))
        const buf = streamBuffers.get(conversationId)
        return buf?.streamId === streamId ? buf : undefined
    }

    /** The message showing a stream in the visible chat. */
    function liveMessageFor(scope: StreamScope, conversationId: string, streamId: string): DisplayMessage | undefined {
        if (conversationId !== activeConversationId.value) return undefined
        return scope === 'subagent' ? subAgentStreamMsgs.get(scopedStreamKey(conversationId, streamId)) : findStreamingMsg(streamId)
    }

    function clearConversationStreamState(conversationId: string): void {
        const buf = streamBuffers.get(conversationId)
        const streamIds = new Set<string>()
        if (buf?.streamId) streamIds.add(buf.streamId)
        for (const [key, subBuf] of subAgentStreamBuffers.entries()) {
            if (subBuf.conversationId !== conversationId) continue
            streamIds.add(subBuf.streamId)
            subAgentStreamBuffers.delete(key)
            subAgentStreamMsgs.delete(key)
            lastCompletedSubAgentMsgs.delete(key)
        }
        streamBuffers.delete(conversationId)

        if (buf?.streamId && buf.streamId === primaryStreamId.value) {
            primaryStreamId.value = null
            primaryStreamAgent.value = {}
        }

        if (conversationId === activeConversationId.value) {
            isStreaming.value = false
            currentStreamId.value = null
            primaryStreamId.value = null
            primaryStreamAgent.value = {}
            for (let i = messages.value.length - 1; i >= 0; i--) {
                const message = messages.value[i]
                if (!message.isStreaming) continue
                if (streamIds.size && message.streamId && !streamIds.has(message.streamId)) continue
                message.isStreaming = false
                if (!hasVisibleContent(message)) messages.value.splice(i, 1)
            }
        }
    }

    function restoreSubAgentStreams(conversationId: string): void {
        for (const [key, buf] of subAgentStreamBuffers.entries()) {
            if (!buf.active || buf.conversationId !== conversationId) continue
            const existingMsg = subAgentStreamMsgs.get(key)
            if (existingMsg && messages.value.includes(existingMsg)) continue
            if (existingMsg) subAgentStreamMsgs.delete(key)

            const persistedMatch = findPersistedMatchForBuffer(buf)
            if (persistedMatch) {
                hydrateMessageFromBuffer(persistedMatch, buf)
                subAgentStreamMsgs.set(key, persistedMatch)
                continue
            }

            const msg = streamMessage(`sa_stream_${buf.streamId}`, buf)
            messages.value.push(msg)
            subAgentStreamMsgs.set(key, msg)
        }
    }

    function restorePrimaryStream(conversationId: string): void {
        const buf = streamBuffers.get(conversationId)
        if (!buf?.active) {
            isStreaming.value = false
            currentStreamId.value = null
            primaryStreamId.value = null
            return
        }

        isStreaming.value = true
        currentStreamId.value = buf.streamId
        primaryStreamId.value = buf.streamId

        if (conversationId !== activeConversationId.value) return

        const existingMsg = findStreamingMsg(buf.streamId) ?? findPersistedMatchForBuffer(buf)
        if (existingMsg) {
            hydrateMessageFromBuffer(existingMsg, buf)
            return
        }
        messages.value.push(streamMessage(`streaming_${buf.streamId}`, buf))
    }

    function finalizeCurrentStreaming(conversationId: string): void {
        if (conversationId !== activeConversationId.value) return
        const streamMsg = findStreamingMsg()
        if (streamMsg && hasVisibleContent(streamMsg)) {
            streamMsg.isStreaming = false
        }
    }

    function handleStreamStart(data: StreamStart): void {
        if (data.scope === 'subagent') startSubAgentStream(data)
        else startPrimaryStream(data)
    }

    function startPrimaryStream(data: StreamStart): void {
        const buf = newBuffer(data)
        streamBuffers.set(data.conversationId, buf)
        // These refs describe the stream in the visible chat only. Background
        // runs are retained in streamBuffers, but must never replace the active
        // conversation's identity (a cron run used to leak its agent here).
        if (data.conversationId !== activeConversationId.value) return
        primaryStreamId.value = data.streamId
        primaryStreamAgent.value = { agentId: data.agentId, agentName: data.agentName, agentIconUrl: data.agentIconUrl }
        currentStreamId.value = data.streamId
        isStreaming.value = true

        // Reset the turn message tracker for the new primary turn
        currentTurnMsgs.length = 0

        const existingMsg = findStreamingMsg(data.streamId)
        if (existingMsg) settleMessage(existingMsg)

        const reusableMsg = findReusableStreamingPlaceholder()
        if (reusableMsg) {
            reusableMsg.streamId = data.streamId
            reusableMsg.agentId = data.agentId
            reusableMsg.agentName = data.agentName
            reusableMsg.agentIconUrl = data.agentIconUrl
            reusableMsg.maCodename = data.maCodename
            reusableMsg.maAgentName = data.maAgentName
            reusableMsg.maInvocationId = data.maInvocationId
            reusableMsg.createdAt = buf.createdAt
            reusableMsg.sequence = data.sequence
            currentTurnMsgs.push(reusableMsg)
        } else {
            messages.value.push(streamMessage(`streaming_${data.streamId}`, buf))
            currentTurnMsgs.push(messages.value[messages.value.length - 1])
        }
    }

    function startSubAgentStream(data: StreamStart): void {
        const key = scopedStreamKey(data.conversationId, data.streamId)
        const buf = newBuffer(data)
        subAgentStreamBuffers.set(key, buf)
        if (data.conversationId !== activeConversationId.value) return

        const existingMsg = subAgentStreamMsgs.get(key)
        if (existingMsg) settleMessage(existingMsg)
        const msg = streamMessage(`sa_stream_${data.streamId}`, buf)
        messages.value.push(msg)
        subAgentStreamMsgs.set(key, msg)
    }

    /** Add streamed text, reasoning or media to a stream's buffer and its visible message. */
    function handleStreamDelta(data: StreamDelta): void {
        const scope = data.scope ?? 'main'
        const buf = bufferFor(scope, data.conversationId, data.streamId)
        if (!buf) return
        if (data.content) buf.content += data.content
        if (data.thinking) buf.thinking += data.thinking
        buf.images = withUnique(buf.images, data.images) ?? []
        buf.videos = withUnique(buf.videos, data.videos) ?? []
        if (data.pendingMedia) buf.pendingMedia = data.pendingMedia
        else if (data.images?.length || data.videos?.length) buf.pendingMedia = undefined

        const msg = liveMessageFor(scope, data.conversationId, data.streamId)
        if (!msg) return
        if (data.content) msg.content = buf.content
        if (data.thinking) msg.thinking = buf.thinking
        if (data.images) appendUniqueImages(msg, data.images)
        if (data.videos) appendUniqueVideos(msg, data.videos)
        msg.pendingMedia = buf.pendingMedia
    }

    function handleStreamReset(data: { streamId: string; conversationId: string; sequence?: number; createdAt?: number }): void {
        let buf = streamBuffers.get(data.conversationId)
        if (buf && buf.streamId !== data.streamId) return
        if (buf) {
            buf.content = ''
            buf.thinking = ''
            buf.images = []
            buf.videos = []
            buf.pendingMedia = undefined
            buf.createdAt = data.createdAt ?? Date.now()
            buf.sequence = data.sequence
            buf.persistedMessageId = undefined
        } else {
            buf = newBuffer(data)
            streamBuffers.set(data.conversationId, buf)
        }

        if (data.conversationId !== activeConversationId.value) return
        currentStreamId.value = data.streamId
        isStreaming.value = true
        const streamMsg = findStreamingMsg(data.streamId)
        // Only a temporary, still-empty bubble can carry the next round.
        // Once a saved message (for example a tool-only round) has been
        // joined to it, it belongs to that earlier round and must stay put.
        if (streamMsg && !hasVisibleContent(streamMsg) && streamMsg.id.startsWith('streaming_')) {
            // Update createdAt so unifiedTimeline sorts this message
            // after tool-group and sub-agent entries that appeared
            // during tool execution (they have earlier timestamps).
            streamMsg.content = ''
            streamMsg.pendingMedia = undefined
            streamMsg.createdAt = buf.createdAt
            streamMsg.sequence = buf.sequence
            return
        }
        if (streamMsg) streamMsg.isStreaming = false
        const newMsg = streamMessage(`streaming_${Date.now()}`, buf)
        messages.value.push(newMsg)
        currentTurnMsgs.push(newMsg)
    }

    function handleStreamDiscard(data: { streamId: string; conversationId: string }): void {
        const buf = streamBuffers.get(data.conversationId)
        if (buf?.streamId === data.streamId) {
            buf.content = ''
            buf.thinking = ''
            buf.images = []
            buf.videos = []
            buf.pendingMedia = undefined
        }
        if (data.conversationId !== activeConversationId.value) return
        const streamMsg = findStreamingMsg(data.streamId)
        if (streamMsg) removeMessage(streamMsg)
    }

    function handleStreamUsage(data: { conversationId: string; usage: Usage; scope?: StreamScope; model?: string; contextWindow?: number; contextTokens?: number }): void {
        if (data.conversationId !== activeConversationId.value) return
        if (data.scope === 'subagent') {
            subAgentUsage.value = { ...data.usage, model: data.model, contextTokens: data.contextTokens }
            return
        }
        lastUsage.value = { ...data.usage, model: data.model, contextTokens: data.contextTokens }
        if (data.contextWindow) {
            contextWindow.value = data.contextWindow
        }
    }

    function handleStreamEnd(data: StreamEnd): void {
        if (data.scope === 'subagent') endSubAgentStream(data)
        else endPrimaryStream(data)
    }

    function endPrimaryStream(data: StreamEnd): void {
        const buf = streamBuffers.get(data.conversationId)
        if (buf && buf.streamId !== data.streamId) return
        if (buf) streamBuffers.delete(data.conversationId)
        if (data.conversationId !== activeConversationId.value) return

        if (data.streamId === primaryStreamId.value) {
            primaryStreamId.value = null
            primaryStreamAgent.value = {}
        }
        isStreaming.value = false
        currentStreamId.value = null

        const streamMsg = findStreamingMsg(data.streamId)
        if (streamMsg) {
            streamMsg.model = data.model
            if (data.usage) {
                streamMsg.promptTokens = data.usage.promptTokens
                streamMsg.completionTokens = data.usage.completionTokens
            }
            if (data.contextTokens != null) {
                streamMsg.contextTokens = data.contextTokens
            }
            if (data.images?.length) {
                appendUniqueImages(streamMsg, data.images)
            }
            if (data.cancelled && hasVisibleContent(streamMsg)) {
                // The server saves the partial reply as stopped; mirror it right away.
                streamMsg.stopped = true
            }
            // A completed round may contain only tool calls. Those calls are
            // rendered in the execution timeline, so an empty placeholder has
            // nothing to show. Actual failures arrive through handleStreamError.
            settleMessage(streamMsg)
        }

        // Back-fill the model on all earlier round messages from this turn
        // (they were completed via stream-reset without model info).
        if (data.model) {
            for (const msg of currentTurnMsgs) {
                if (!msg.model) msg.model = data.model
            }
        }
        currentTurnMsgs.length = 0

        if (data.usage) {
            lastUsage.value = { ...data.usage, model: data.model, contextTokens: data.contextTokens }
        }
        if (data.contextWindow) {
            contextWindow.value = data.contextWindow
        }
    }

    function endSubAgentStream(data: StreamEnd): void {
        const key = scopedStreamKey(data.conversationId, data.streamId)
        subAgentStreamBuffers.delete(key)
        if (data.conversationId !== activeConversationId.value) return

        const msg = subAgentStreamMsgs.get(key)
        if (msg) {
            subAgentStreamMsgs.delete(key)
            if (data.cancelled) {
                removeMessage(msg)
                lastCompletedSubAgentMsgs.delete(key)
                return
            }
            applySubAgentTotals(msg, data)
            settleMessage(msg)
            if (hasVisibleContent(msg)) lastCompletedSubAgentMsgs.set(key, msg)
            return
        }
        // The final end from run() carries model and usage, and arrives after
        // the per-round end has already settled the stream's message.
        const completedMsg = lastCompletedSubAgentMsgs.get(key)
        if (completedMsg && (data.model || data.usage)) {
            applySubAgentTotals(completedMsg, data)
            lastCompletedSubAgentMsgs.delete(key)
        }
    }

    function applySubAgentTotals(msg: DisplayMessage, data: StreamEnd): void {
        if (data.model) msg.model = data.model
        if (data.usage) {
            msg.promptTokens = data.usage.promptTokens
            msg.completionTokens = data.usage.completionTokens
            subAgentUsage.value = { ...data.usage, model: data.model }
        }
    }

    function handleStreamError(data: { streamId: string; conversationId: string; error: string }): void {
        const buf = streamBuffers.get(data.conversationId)
        if (buf && buf.streamId !== data.streamId) return
        if (buf) streamBuffers.delete(data.conversationId)
        if (data.conversationId !== activeConversationId.value) return

        if (data.streamId === primaryStreamId.value) {
            primaryStreamId.value = null
            primaryStreamAgent.value = {}
        }
        isStreaming.value = false
        currentStreamId.value = null

        // The server has already stored this error and published it as a
        // transcript message. Finish the temporary stream without adding
        // another browser-only error bubble.
        if (messages.value.some(msg => msg.isError && msg.streamId === data.streamId && msg.content === data.error)) {
            const pending = findStreamingMsg(data.streamId)
            if (pending) {
                pending.isStreaming = false
                if (pending.id.startsWith('streaming_')) removeMessage(pending)
            }
            return
        }

        const streamMsg = findStreamingMsg(data.streamId)
        if (streamMsg) {
            streamMsg.isStreaming = false
            if (streamMsg.videoDataUrls?.length) {
                pushStreamErrorMessage(data.error)
            } else {
                streamMsg.isError = true
                streamMsg.content = data.error
            }
        } else {
            const previousMsg = findMsgByStreamId(data.streamId)
            if (previousMsg && !hasVisibleContent(previousMsg)) {
                previousMsg.isError = true
                previousMsg.content = data.error
            } else {
                pushStreamErrorMessage(data.error)
            }
        }
    }

    function handleTitleUpdated(data: { conversationId: string; title: string }): void {
        const conv = conversations.value.find((c) => c.id === data.conversationId)
        if (conv) {
            conv.title = data.title
            if (data.conversationId === activeConversationId.value) {
                conv.lastReadAt = Math.max(Date.now(), conv.updatedAt || 0, conv.lastReadAt || 0)
                api.chat.markConversationRead(data.conversationId).catch(() => { /* non-critical */ })
            }
        }
    }


    function handleNewMessage(data: {
        streamId?: string
        conversationId: string
        message: {
            id: string
            conversationId: string
            sequence?: number
            toolCallIds?: string[]
            toolCalls?: MessageToolCall[]
            toolCallId?: string
            toolSuccess?: boolean
            role: string
            isError?: boolean
            stopped?: boolean
            content: string
            thinking?: string
            createdAt: number
            imageDataUrls?: string[]
            videoDataUrls?: string[]
            audioDataUrls?: string[]
            structuredContent?: unknown
            fileAttachments?: { name: string; href?: string }[]
            agentId?: string
            agentName?: string
            agentIconUrl?: string | null
            maCodename?: string
            maAgentName?: string
            maInvocationId?: string
        }
    }): void {
        function hydratePersisted(target: DisplayMessage): void {
            if (data.message.sequence !== undefined) target.sequence = data.message.sequence
            if (data.message.toolCallIds) target.toolCallIds = data.message.toolCallIds
            if (data.message.toolCalls) target.toolCalls = data.message.toolCalls
            if (data.message.toolCallId) target.toolCallId = data.message.toolCallId
            if (data.message.toolSuccess !== undefined) target.toolSuccess = data.message.toolSuccess
            target.isError = data.message.isError
            target.stopped = data.message.stopped
            target.content = data.message.content
            if (data.message.thinking !== undefined) target.thinking = data.message.thinking
            if (data.message.imageDataUrls) target.imageDataUrls = data.message.imageDataUrls
            if (data.message.videoDataUrls) target.videoDataUrls = data.message.videoDataUrls
            if (data.message.audioDataUrls) target.audioDataUrls = data.message.audioDataUrls
            if (data.message.structuredContent !== undefined) target.structuredContent = data.message.structuredContent
            if (data.message.fileAttachments?.length) {
                for (const attachment of target.fileAttachments || []) {
                    if (attachment.href?.startsWith('blob:')) URL.revokeObjectURL(attachment.href)
                }
                target.fileAttachments = data.message.fileAttachments
            }
        }
        // Keep the current round's saved identity even while viewing another
        // conversation, so navigation can join its buffer to the transcript.
        if (data.streamId && data.message.role === 'assistant' && !data.message.isError) {
            const buf = subAgentStreamBuffers.get(scopedStreamKey(data.conversationId, data.streamId))
                ?? streamBuffers.get(data.conversationId)
            if (buf?.streamId === data.streamId) buf.persistedMessageId = data.message.id
        }
        // Bump updatedAt so the conversation shows as recently updated / unread
        const conv = conversations.value.find(c => c.id === data.conversationId)
        if (conv) {
            conv.updatedAt = Date.now()
            // If the user is currently viewing this conversation, mark it as seen
            if (data.conversationId === activeConversationId.value) {
                conv.lastReadAt = conv.updatedAt
                api.chat.markConversationRead(data.conversationId).catch(() => { /* non-critical */ })
            }
        }
        if (data.conversationId === activeConversationId.value) {
            const existing = messages.value.find(message => message.id === data.message.id)
            // History can already contain the saved reply when live/replayed
            // completion events arrive. Reconcile its temporary bubble even
            // when the database ID is present, keeping the object tracked by
            // the streaming handlers. Sequence bounds keep earlier tool-round
            // events from consuming a newer reply in the same stream.
            const round = data.streamId && data.message.role === 'assistant' && !data.message.isError
                ? [...messages.value].reverse().find(message => message !== existing
                    && message.streamId === data.streamId
                    && (message.id.startsWith('streaming_') || message.id.startsWith('sa_stream_'))
                    && (data.message.sequence === undefined || message.sequence === undefined
                        || message.sequence < data.message.sequence))
                : undefined
            if (existing && round) {
                const isStreaming = round.isStreaming
                Object.assign(round, existing, { isStreaming })
                hydratePersisted(round)
                messages.value.splice(messages.value.indexOf(existing), 1)
                return
            }
            if (existing) {
                hydratePersisted(existing)
                return
            }
            // Replace the temporary round ID with the persisted ID before actions
            // such as forking can address this message on the server.
            if (data.streamId && data.message.role === 'assistant' && !data.message.isError) {
                const round = findMsgByStreamId(data.streamId)
                if (round && (round.isStreaming || round.id.startsWith('streaming_') || round.id.startsWith('sa_stream_'))) {
                    round.id = data.message.id
                    hydratePersisted(round)
                    return
                }
            }
            if (!messages.value.some(m => m.id === data.message.id)) {
                messages.value.push({
                    id: data.message.id,
                    sequence: data.message.sequence,
                    toolCallIds: data.message.toolCallIds,
                    toolCalls: data.message.toolCalls,
                    toolCallId: data.message.toolCallId,
                    toolSuccess: data.message.toolSuccess,
                    role: data.message.role as DisplayMessage['role'],
                    isError: data.message.isError,
                    stopped: data.message.stopped,
                    streamId: data.message.role === 'assistant' ? data.streamId : undefined,
                    content: data.message.content,
                    thinking: data.message.thinking,
                    imageDataUrls: data.message.imageDataUrls,
                    videoDataUrls: data.message.videoDataUrls,
                    audioDataUrls: data.message.audioDataUrls,
                    structuredContent: data.message.structuredContent,
                    fileAttachments: data.message.fileAttachments,
                    agentId: data.message.agentId,
                    agentName: data.message.agentName,
                    agentIconUrl: data.message.agentIconUrl,
                    maCodename: data.message.maCodename,
                    maAgentName: data.message.maAgentName,
                    maInvocationId: data.message.maInvocationId,
                    createdAt: data.message.createdAt
                })
            }
        }
    }

    function handleCompactEvent(data: { conversationId: string; messageId: string; summary: string; compactedMessageCount: number; model: string; createdAt: number }): void {
        if (data.conversationId !== activeConversationId.value) return
        // Clear the pending card even when history already includes the result.
        const pendingIdx = messages.value.findIndex(m => m.id === `compact-pending-${data.conversationId}`)
        if (pendingIdx !== -1) messages.value.splice(pendingIdx, 1)
        // Avoid duplicates (e.g. if page reloads and event re-fires)
        if (messages.value.some(m => m.id === data.messageId)) return
        messages.value.push({
            id: data.messageId,
            role: 'system',
            content: `[CONTEXT_COMPACT_EVENT] ${JSON.stringify({ summary: data.summary, compactedMessageCount: data.compactedMessageCount, model: data.model, createdAt: data.createdAt })}`,
            compactEventData: { summary: data.summary, compactedMessageCount: data.compactedMessageCount, model: data.model, createdAt: data.createdAt },
            createdAt: data.createdAt,
        })
    }

    function handleCompactStart(data: { conversationId: string }): void {
        if (data.conversationId !== activeConversationId.value) return
        const pendingId = `compact-pending-${data.conversationId}`
        if (messages.value.some(m => m.id === pendingId)) return
        messages.value.push({
            id: pendingId,
            role: 'system',
            content: '',
            compactEventData: { summary: '', compactedMessageCount: 0, model: '', createdAt: Date.now() },
            createdAt: Date.now(),
        })
    }

    function handleCompactError(data: { conversationId: string }): void {
        if (data.conversationId !== activeConversationId.value) return
        const pendingIdx = messages.value.findIndex(m => m.id === `compact-pending-${data.conversationId}`)
        if (pendingIdx !== -1) messages.value.splice(pendingIdx, 1)
    }

    return {
        isStreaming,
        currentStreamId,
        lastUsage,
        subAgentUsage,
        primaryStreamId,
        primaryStreamAgent,
        streamBuffers,
        subAgentStreamBuffers,
        clearConversationStreamState,
        findStreamingMsg,
        restorePrimaryStream,
        restoreSubAgentStreams,
        finalizeCurrentStreaming,
        handleStreamStart,
        handleStreamDelta,
        handleStreamReset,
        handleStreamDiscard,
        handleStreamUsage,
        handleStreamEnd,
        handleStreamError,
        handleTitleUpdated,
        handleNewMessage,
        handleCompactEvent,
        handleCompactStart,
        handleCompactError,
    }
}
