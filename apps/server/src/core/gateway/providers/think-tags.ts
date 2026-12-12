/** Some open models write their reasoning into the reply, between these tags. */
const OPEN_TAG = '<think>'
const CLOSE_TAG = '</think>'

export interface SeparatedText {
  text: string
  thinking: string
}

/** Extract <think>...</think> blocks from a complete reply. */
export function separateThinkTags(content: string): SeparatedText {
  const blocks = /<think>([\s\S]*?)<\/think>/g
  const thinking = [...content.matchAll(blocks)].map((match) => match[1].trim())
  if (!thinking.length) return { text: content, thinking: '' }
  return { text: content.replace(blocks, '').trim(), thinking: thinking.filter(Boolean).join('\n') }
}

/** Separates <think> blocks from a streamed reply, holding back a tag split between deltas. */
export class ThinkTagStream {
  private insideThink = false
  private held = ''

  push(delta: string): SeparatedText {
    const out: SeparatedText = { text: '', thinking: '' }
    let raw = this.held + delta
    this.held = ''
    while (raw) {
      const tag = this.insideThink ? CLOSE_TAG : OPEN_TAG
      const field = this.insideThink ? 'thinking' : 'text'
      const index = raw.indexOf(tag)
      if (index === -1) {
        const partial = partialTagLength(raw, tag)
        out[field] += raw.slice(0, raw.length - partial)
        this.held = raw.slice(raw.length - partial)
        break
      }
      out[field] += raw.slice(0, index)
      raw = raw.slice(index + tag.length)
      this.insideThink = !this.insideThink
    }
    return out
  }

  /** The text still held back when the stream ends: it was no tag after all. */
  flush(): SeparatedText {
    const held = this.held
    this.held = ''
    return this.insideThink ? { text: '', thinking: held } : { text: held, thinking: '' }
  }
}

/** Length of the tag's beginning at the end of the text, or 0. */
function partialTagLength(text: string, tag: string): number {
  for (let length = Math.min(tag.length - 1, text.length); length > 0; length--) {
    if (text.endsWith(tag.slice(0, length))) return length
  }
  return 0
}
