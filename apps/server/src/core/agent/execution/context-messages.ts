import type { ChatMessage, ReasoningReplay, ToolCall } from '../../gateway/providers/base.provider.js'
import type { ToolCallResult, Usage } from './types.js'

/** The assistant turn a model round appends to the context, with the reasoning its provider wants back. */
export function assistantTurn(round: { content: string; toolCalls?: ToolCall[]; reasoning?: ReasoningReplay }): ChatMessage {
    return {
        role: 'assistant', content: round.content || '', toolCalls: round.toolCalls,
        ...(round.reasoning ? { reasoning: round.reasoning } : {}),
    }
}

/** A tool's answer to its call, with any media as parts the model can look at. */
export function toolResultMessage(tr: ToolCallResult): ChatMessage {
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
    }
}

/** A user-role message written by the harness, so trimming never mistakes it for the user's request. */
export function orchestratorMessage(lines: string[]): ChatMessage {
    return { role: 'user', content: lines.join('\n'), metadata: { followUp: 'orchestrator' } }
}

/**
 * Limit images in the conversation context to only the last N occurrences.
 * Older `image_url` parts are replaced with a short text placeholder so the
 * LLM still knows an image was present. This keeps token usage manageable
 * while preserving recent visual context.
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

    if (positions.length <= keep) return messages

    // The positions to replace are all but the last `keep`
    const toReplace = new Set(positions.slice(0, positions.length - keep).map(p => `${p.msgIdx}:${p.partIdx}`))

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
    const cacheReadTokens = (prev.cacheReadTokens ?? 0) + (next.cacheReadTokens ?? 0)
    const cacheWriteTokens = (prev.cacheWriteTokens ?? 0) + (next.cacheWriteTokens ?? 0)
    return {
        promptTokens: prev.promptTokens + next.promptTokens,
        completionTokens: prev.completionTokens + next.completionTokens,
        totalTokens: prev.totalTokens + next.totalTokens,
        ...(cacheReadTokens ? { cacheReadTokens } : {}),
        ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    }
}
