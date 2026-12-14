import Database from 'better-sqlite3'
import { COMPACT_EVENT_PREFIX } from '../agent/context-compactor.js'
import { mediaFileUrlToDataUrl, extractFilePathFromFileUrl } from '../media/media-files.js'
import { listConversationFileAttachmentsByMessage } from '../media/attachment-store.js'
import { formatFileAttachmentForModel } from '../tools/session-content.js'
import { mediaAttachmentLabel } from '../media/attachment-export.js'
import type { FileAttachment } from '../media/file-attachments.js'
import { isTurnLocalContextMessage, type ChatMessage, type ContentPart, type ReasoningReplay, type ToolCall } from '../gateway/providers/base.provider.js'
import type { ContentBlock } from '@shared/types'
import { repairInterruptedToolRounds } from './tool-round-repair.js'
import { contentBlocksToProviderContent, messageTextSql } from './transcript.js'
import { parseTurnContext } from './turn-context.js'

export interface ChatHistoryRow {
    id: string
    role: string
    is_error?: number
    stopped?: number
    content: string
    tool_calls_json: string | null
    tool_call_id: string | null
    agent_id: string | null
    content_blocks_json: string | null
    reasoning_json?: string | null
    created_at: number
    /** The row as it is sent to the model, with its attachments. Set on the rows kept for the model. */
    message?: ChatMessage
    turn_context_json?: string | null
    /** The context an earlier turn saved with this user message. Set on the rows kept for the model. */
    context?: ChatMessage[]
}

export interface BuiltChatHistory {
    historyRows: ChatHistoryRow[]
    filteredRows: ChatHistoryRow[]
    messages: ChatMessage[]
}

export function buildRecentImageFilesHint(rows: ChatHistoryRow[], limit = 5): string | null {
    const images: { path: string; url: string }[] = []
    const seen = new Set<string>()

    for (let i = rows.length - 1; i >= 0 && images.length < limit; i--) {
        const row = rows[i]
        if (row.role !== 'assistant') continue
        const urls = parseContentBlocks(row.content_blocks_json)
            .flatMap((block) => block.type === 'image' ? [block.url] : [])
        for (let j = urls.length - 1; j >= 0 && images.length < limit; j--) {
            const url = urls[j]
            const path = extractFilePathFromFileUrl(url)
            if (!path || seen.has(path)) continue
            seen.add(path)
            images.push({ path, url })
        }
    }

    if (!images.length) return null

    const lines = images.map((image, index) => (
        `${index === 0 ? 'latest generated image' : `generated image ${index + 1}`}: path=${image.path}; url=${image.url}`
    ))

    return [
        'Recent generated images are available for follow-up file/tool operations.',
        'Use these absolute paths when the user refers to "the image", "that image", "the last generated image", or asks to save/upload/edit a generated image.',
        ...lines,
    ].join('\n')
}

/**
 * Treat the image produced by the preceding assistant turn as the implicit edit
 * input for the active user turn. Explicitly attached user images remain in the
 * request as additional references. Crossing another user turn is deliberately
 * avoided so an old generated image does not unexpectedly become the base for
 * an unrelated chat.
 */
export function attachPreviousGeneratedImageToActiveUser(
    rows: ChatHistoryRow[],
    messages: ChatMessage[],
): ChatMessage[] {
    let activeUserRowIndex = -1
    for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i].role === 'user') {
            activeUserRowIndex = i
            break
        }
    }
    if (activeUserRowIndex === -1) return messages

    let generatedImageUrl: string | null = null
    for (let i = activeUserRowIndex - 1; i >= 0; i--) {
        const row = rows[i]
        if (row.role === 'user') break
        if (row.role !== 'assistant') continue

        const urls = parseContentBlocks(row.content_blocks_json)
            .flatMap((block) => block.type === 'image' ? [block.url] : [])
        if (urls.length) generatedImageUrl = urls.at(-1) || null
        break
    }
    if (!generatedImageUrl) return messages

    let activeUserMessageIndex = -1
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'user') {
            activeUserMessageIndex = i
            break
        }
    }
    if (activeUserMessageIndex === -1) return messages

    const activeMessage = messages[activeUserMessageIndex]
    const existingParts = typeof activeMessage.content === 'string'
        ? [{ type: 'text' as const, text: activeMessage.content }]
        : activeMessage.content

    const providerUrl = mediaFileUrlToDataUrl(generatedImageUrl) || generatedImageUrl
    if (existingParts.some((part) => part.type === 'image_url' && part.image_url.url === providerUrl)) {
        return messages
    }

    // Keep the generated image ahead of explicitly attached images so providers
    // receive it as the primary edit base and the uploads as supporting references.
    const firstExplicitImageIndex = existingParts.findIndex((part) => part.type === 'image_url')
    const insertAt = firstExplicitImageIndex === -1 ? existingParts.length : firstExplicitImageIndex
    const nextMessages = [...messages]
    nextMessages[activeUserMessageIndex] = {
        ...activeMessage,
        content: [
            ...existingParts.slice(0, insertAt),
            { type: 'image_url', image_url: { url: providerUrl } },
            ...existingParts.slice(insertAt),
        ],
    }
    return nextMessages
}

export function appendHiddenSystemContext(messages: ChatMessage[], hint: string | null): ChatMessage[] {
    if (!hint) return messages
    let systemIndex = -1
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'system') {
            systemIndex = i
            break
        }
    }
    if (systemIndex === -1) {
        return [{ role: 'system', content: hint }, ...messages]
    }

    return messages.map((message, index) => {
        if (index !== systemIndex) return message
        const content = typeof message.content === 'string'
            ? message.content
            : message.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n')
        return {
            ...message,
            content: `${content}\n\n${hint}`
        }
    })
}

export function insertTurnLocalUntrustedContext(
    messages: ChatMessage[],
    context: string | null,
    contextKind: string,
): ChatMessage[] {
    if (!context) return messages
    return insertTurnLocalContext(messages, [{
        role: 'user',
        content: context,
        metadata: { contextKind, untrusted: true },
    }])
}

/**
 * Place per-turn context directly before the active user message. The system
 * prompt and earlier history then stay byte-identical between turns, which is
 * what provider prompt caches match on. `saveTurnContext` keeps it there.
 */
export function insertTurnLocalContext(messages: ChatMessage[], contextMessages: ChatMessage[]): ChatMessage[] {
    if (!contextMessages.length) return messages
    let activeUserIndex = -1
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'user' && !isTurnLocalContextMessage(messages[i])) {
            activeUserIndex = i
            break
        }
    }

    if (activeUserIndex === -1) return [...messages, ...contextMessages]
    return [
        ...messages.slice(0, activeUserIndex),
        ...contextMessages,
        ...messages.slice(activeUserIndex),
    ]
}

/** Lead with the bundle's system messages and slot its turn-local messages in before the active request. */
export function assembleExecutionMessages(contextMessages: ChatMessage[], history: ChatMessage[]): ChatMessage[] {
    return insertTurnLocalContext(
        [...contextMessages.filter((message) => message.role === 'system'), ...history],
        contextMessages.filter((message) => message.role !== 'system'),
    )
}

export function buildConversationHistory(input: {
    db: Database.Database
    conversationId: string
    mainAgentId: string | null
    inlineAttachmentTextLimit: number
}): BuiltChatHistory {
    const { db, conversationId, mainAgentId, inlineAttachmentTextLimit } = input
    const historyRows = db
        .prepare(
            `SELECT id, role, is_error, stopped, ${messageTextSql()} AS content, tool_calls_json, tool_call_id, agent_id, content_blocks_json, reasoning_json, turn_context_json, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at ASC`
        )
        .all(conversationId) as ChatHistoryRow[]
    const attachmentsByMessage = listConversationFileAttachmentsByMessage(db, conversationId)

    const keptToolCallIds = new Set<string>()
    const filteredRows = historyRows.filter((row) => {
        if (row.is_error) return false
        if (row.role === 'system' && row.content.startsWith(COMPACT_EVENT_PREFIX)) return false
        if (row.role === 'user') return true
        if (row.role === 'assistant') {
            // A reply stopped while still reasoning has no text to replay, and
            // providers reject empty assistant turns.
            if (row.stopped && !row.tool_calls_json && !row.content.trim()) return false
            const isMainAgent = row.agent_id === null || row.agent_id === mainAgentId
            if (isMainAgent) {
                if (row.tool_calls_json) {
                    try {
                        for (const toolCall of JSON.parse(row.tool_calls_json)) {
                            if (toolCall.id) keptToolCallIds.add(toolCall.id)
                        }
                    } catch {
                        // Ignore parse errors; the row can still be useful as assistant text.
                    }
                }
                return true
            }
            return false
        }
        if (row.role === 'tool') {
            return !row.tool_call_id || keptToolCallIds.has(row.tool_call_id)
        }
        return true
    })

    const messages = filteredRows.flatMap((row, index) => {
        const reasoning = parseReasoning(row.reasoning_json)
        row.message = {
            role: row.role as ChatMessage['role'],
            content: buildHistoryContent(row, inlineAttachmentTextLimit, attachmentsByMessage.get(row.id) || []),
            toolCalls: parseToolCalls(row.tool_calls_json),
            toolCallId: row.tool_call_id || undefined,
            ...(reasoning ? { reasoning } : {}),
        }
        // The message being answered gets new context, also when it is sent again.
        if (row.role === 'user' && index < filteredRows.length - 1) row.context = parseTurnContext(row.turn_context_json)
        return [...(row.context ?? []), row.message]
    })

    return { historyRows, filteredRows, messages: leadWithUserTurn(repairInterruptedToolRounds(messages)) }
}

/**
 * Some providers reject a conversation that opens with an assistant turn. A
 * thread can, when it starts with a message the agent sent on its own (such
 * as a delivered scheduled result), so give it a neutral opening user turn.
 */
export function leadWithUserTurn(messages: ChatMessage[]): ChatMessage[] {
    const first = messages.find((message) => message.role !== 'system')
    if (first?.role !== 'assistant') return messages
    return [{ role: 'user', content: '(The conversation continues from a message you sent on your own.)' }, ...messages]
}

function buildHistoryContent(
    row: ChatHistoryRow,
    inlineAttachmentTextLimit: number,
    fileAttachments: FileAttachment[],
): string | ContentPart[] {
    const canonicalBlocks = parseContentBlocks(row.content_blocks_json)
    const canonicalText = canonicalBlocks.flatMap((block) => block.type === 'text' ? [block.text] : []).join('')
    if (row.role !== 'user') return canonicalText

    const imageUrls = canonicalBlocks.flatMap((block) => block.type === 'image' ? [block.url] : [])
    const audioUrls = canonicalBlocks.flatMap((block) => block.type === 'audio' ? [block.url] : [])
    const videoUrls = canonicalBlocks.flatMap((block) => block.type === 'video' ? [block.url] : [])

    if (!fileAttachments.length && !imageUrls.length && !audioUrls.length && !videoUrls.length) {
        return canonicalText
    }

    const blocks: ContentBlock[] = [{ type: 'text', text: canonicalText }]
    for (const file of fileAttachments) {
        const text = formatFileAttachmentForModel(file, inlineAttachmentTextLimit)
        if (text !== null) blocks.push({ type: 'text', text })
    }
    for (const url of imageUrls) {
        pushMediaLabel(blocks, 'image', url)
        blocks.push({ type: 'image', mediaId: url, url })
    }
    for (const url of audioUrls) {
        pushMediaLabel(blocks, 'audio', url)
        blocks.push({ type: 'audio', mediaId: url, url })
    }
    // Providers take no video parts yet; the label still lets the model export it.
    for (const url of videoUrls) pushMediaLabel(blocks, 'video', url)
    return contentBlocksToProviderContent(blocks, (url) => mediaFileUrlToDataUrl(url) || url)
}

/** Give the model a handle for attachment_export, since media carries no name of its own. */
function pushMediaLabel(blocks: ContentBlock[], kind: 'image' | 'audio' | 'video', url: string): void {
    const label = mediaAttachmentLabel(kind, url)
    if (label) blocks.push({ type: 'text', text: label })
}

function parseContentBlocks(json: string | null): ContentBlock[] {
    if (!json) return []
    try {
        const parsed = JSON.parse(json) as unknown
        return Array.isArray(parsed) ? parsed as ContentBlock[] : []
    } catch {
        return []
    }
}

function parseToolCalls(json: string | null): ToolCall[] | undefined {
    if (!json) return undefined
    try {
        const parsed = JSON.parse(json) as unknown
        return Array.isArray(parsed) ? parsed as ToolCall[] : undefined
    } catch {
        return undefined
    }
}

function parseReasoning(json: string | null | undefined): ReasoningReplay | undefined {
    if (!json) return undefined
    try {
        return JSON.parse(json) as ReasoningReplay
    } catch {
        return undefined
    }
}
