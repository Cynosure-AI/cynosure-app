import { expect, test } from 'vitest'
import { separateThinkTags, ThinkTagStream } from './think-tags.js'

test('separates think blocks from a complete reply', () => {
    expect(separateThinkTags('<think> a </think>Hello <think>b</think>')).toEqual({ text: 'Hello', thinking: 'a\nb' })
    expect(separateThinkTags('<think>\n</think>\n\nHello')).toEqual({ text: 'Hello', thinking: '' })
    expect(separateThinkTags(' a < b ')).toEqual({ text: ' a < b ', thinking: '' })
})

test('finds tags split between deltas at every position', () => {
    const reply = 'Hi <think>why < not</think>there <thin'
    for (let size = 1; size <= reply.length; size++) {
        const stream = new ThinkTagStream()
        const out = { text: '', thinking: '' }
        const add = (part: { text: string; thinking: string }) => { out.text += part.text; out.thinking += part.thinking }
        for (let i = 0; i < reply.length; i += size) add(stream.push(reply.slice(i, i + size)))
        add(stream.flush())
        expect(out).toEqual({ text: 'Hi there <thin', thinking: 'why < not' })
    }
})
