import type { ChatMessage, ReasoningReplay, ToolCall } from '../../gateway/providers/base.provider.js'
import { activeRequestIndex, newestRoundStart } from '../context-trimmer.js'
import type { SavedRow, ToolCallResult, Usage } from './types.js'

/** The assistant turn a model round appends to the context, with the reasoning its provider wants back. */
export function assistantTurn(round: { content: string; toolCalls?: ToolCall[]; reasoning?: ReasoningReplay }, row?: SavedRow): ChatMessage {
    return {
        role: 'assistant', content: round.content || '', toolCalls: round.toolCalls,
        ...(round.reasoning ? { reasoning: round.reasoning } : {}),
        ...(row ? { metadata: { row } } : {}),
    }
}

/** A tool's answer to its call, with any media as parts the model can look at. */
export function toolResultMessage(tr: ToolCallResult, row?: SavedRow): ChatMessage {
    return {
        role: 'tool',
        content: tr.imageDataUrls?.length || tr.audioDataUrls?.length
            ? [
                { type: 'text' as const, text: tr.output },
                ...(tr.imageDataUrls || []).map(url => ({ type: 'image_url' as const, image_url: { url } })),
                ...(tr.audioDataUrls || []).map(url => ({ type: 'audio_url' as const, audio_url: { url } })),
            ]
            : tr.output,
        toolCallId: tr.toolCallId,
        ...(row ? { metadata: { row } } : {}),
    }
}

/** A user-role message written by the harness, so trimming never mistakes it for the user's request. */
export function orchestratorMessage(lines: string[]): ChatMessage {
    return { role: 'user', content: lines.join('\n'), metadata: { followUp: 'orchestrator' } }
}

/** Old images are dropped this many at a time. */
const IMAGE_DROP_BATCH = 3

/**
 * Limit images in the conversation context to the latest few.
 * Older `image_url` parts are replaced with a short text placeholder so the
 * LLM still knows an image was present. This keeps token usage manageable
 * while preserving recent visual context. Images of the request being answered
 * and of the newest round always stay: the model has to see what it is asked
 * about, and what a tool just returned, however many there are.
 *
 * Replacing an image changes the prompt from there on, so it has to be read
 * again without the cache. Dropping several at once, with up to
 * `IMAGE_DROP_BATCH - 1` more than `keep` in between, makes that rare.
 */
export function trimOldImages(messages: ChatMessage[], keep = 3): ChatMessage[] {
    // Collect all (messageIndex, partIndex) positions of image_url parts
    type ImagePos = { msgIdx: number; partIdx: number }
    const positions: ImagePos[] = []
    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i]
        if (!Array.isArray(msg.content)) continue
        for (let j = 0; j < msg.content.length; j++) {
            if (msg.content[j].type === 'image_url') positions.push({ msgIdx: i, partIdx: j })
        }
    }

    const dropCount = Math.floor(Math.max(0, positions.length - keep) / IMAGE_DROP_BATCH) * IMAGE_DROP_BATCH
    if (!dropCount) return messages

    const requestIndex = activeRequestIndex(messages)
    const newestRound = newestRoundStart(messages)
    const isCurrent = (index: number) => index === requestIndex || (newestRound >= 0 && index > newestRound)
    const toReplace = new Set(positions.slice(0, dropCount).filter(p => !isCurrent(p.msgIdx)).map(p => `${p.msgIdx}:${p.partIdx}`))
    if (!toReplace.size) return messages

    return messages.map((msg, i) => {
        if (!Array.isArray(msg.content)) return msg
        if (!msg.content.some((_, j) => toReplace.has(`${i}:${j}`))) return msg
        return { ...msg, content: msg.content.map((part, j) =>
            toReplace.has(`${i}:${j}`) ? { type: 'text' as const, text: '[image omitted from context]' } : part) }
    })
}

export function accumulateUsage(prev: Usage, next: Usage): Usage {
    if (!next) return prev
    if (!prev) return next
    const cacheReported = prev.cacheReadTokens !== undefined || next.cacheReadTokens !== undefined
    const cacheReadTokens = (prev.cacheReadTokens ?? 0) + (next.cacheReadTokens ?? 0)
    const cacheWriteTokens = (prev.cacheWriteTokens ?? 0) + (next.cacheWriteTokens ?? 0)
    return {
        promptTokens: prev.promptTokens + next.promptTokens,
        completionTokens: prev.completionTokens + next.completionTokens,
        totalTokens: prev.totalTokens + next.totalTokens,
        ...(cacheReported ? { cacheReadTokens } : {}),
        ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    }
}
