import type { ChatMessage, ContentPart, ReasoningReplay, ToolCall } from './base.provider.js'

/** One piece of an assistant turn, in the order the model produced it. */
export type AssistantTurnPart =
  | { type: 'reasoning'; value: unknown }
  | { type: 'text'; text: string }
  | { type: 'tool_call'; call: ToolCall }

/**
 * Split an assistant turn into the parts to send back. Reasoning is included
 * only for the provider and model that wrote it. If the saved message no
 * longer matches the original output, the turn is sent without its reasoning.
 */
export function assistantTurnParts(
  message: ChatMessage,
  target: { provider: string; model: string } | null,
): AssistantTurnPart[] {
  const text = messageText(message.content)
  const calls = message.toolCalls ?? []
  const plain: AssistantTurnPart[] = [
    ...(text ? [{ type: 'text' as const, text }] : []),
    ...calls.map((call) => ({ type: 'tool_call' as const, call })),
  ]
  const reasoning = message.reasoning
  if (!target || !reasoning || reasoning.provider !== target.provider || reasoning.model !== target.model) return plain

  // Some APIs carry reasoning beside the message, so its position is not recorded.
  if (reasoning.parts.every((part) => part.type === 'reasoning')) return [...reasoning.parts, ...plain] as AssistantTurnPart[]

  const parts: AssistantTurnPart[] = []
  let offset = 0
  let matchedCalls = 0
  for (const part of reasoning.parts) {
    if (part.type === 'reasoning') {
      parts.push(part)
    } else if (part.type === 'text') {
      if (part.length) parts.push({ type: 'text', text: text.slice(offset, offset + part.length) })
      offset += part.length
    } else {
      const call = calls.find((item) => item.id === part.id)
      if (!call) return plain
      matchedCalls++
      parts.push({ type: 'tool_call', call })
    }
  }
  return offset === text.length && matchedCalls === calls.length ? parts : plain
}

/** Tag a round's output with its source; nothing to replay without reasoning in it. */
export function reasoningReplay(provider: string, model: string, parts: ReasoningReplay['parts']): ReasoningReplay | undefined {
  return parts.some((part) => part.type === 'reasoning') ? { provider, model, parts } : undefined
}

/** A tool call's arguments as an object. A model can send none, or write invalid JSON the call already failed on. */
export function toolArgumentsObject(json: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(json || '{}') as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function messageText(content: string | ContentPart[]): string {
  return typeof content === 'string'
    ? content
    : content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('')
}
