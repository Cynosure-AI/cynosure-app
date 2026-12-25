import { expect, test } from 'vitest'
import type { ChatMessage } from '../../gateway/providers/base.provider.js'
import { trimOldImages } from './context-messages.js'

const images = (count: number): ChatMessage[] => Array.from({ length: count }, (_, index) => ({
    role: 'user', content: [{ type: 'image_url', image_url: { url: `image-${index}` } }],
}))
const omitted = (count: number) => trimOldImages(images(count))
    .filter(({ content }) => Array.isArray(content) && content[0].type === 'text').length

test('drops old images in batches, so most new images leave the earlier prompt unchanged', () => {
    expect([3, 4, 5, 6, 7, 8, 9].map(omitted)).toEqual([0, 0, 0, 3, 3, 3, 6])
})

const withImages = (role: 'user' | 'tool', count: number): ChatMessage => ({
    role, content: Array.from({ length: count }, (_, index) => ({ type: 'image_url' as const, image_url: { url: `${role}-${index}` } })),
})
const shown = (message: ChatMessage) => Array.isArray(message.content) ? message.content.filter(({ type }) => type === 'image_url').length : 0
const answer: ChatMessage = { role: 'assistant', content: 'done' }

test('keeps every image of the request being answered, also while tools add more', () => {
    expect(trimOldImages([withImages('user', 8)]).map(shown)).toEqual([8])
    expect(trimOldImages([withImages('user', 4), answer, withImages('user', 6)]).map(shown)).toEqual([0, 0, 6])
    expect(trimOldImages([withImages('user', 6), answer, withImages('tool', 3), answer, withImages('tool', 3)]).map(shown)).toEqual([6, 0, 0, 0, 3])
})

test('keeps every image the newest round returned, and drops them once they are old', () => {
    const request: ChatMessage = { role: 'user', content: 'look at these' }
    expect(trimOldImages([request, answer, withImages('tool', 6)]).map(shown)).toEqual([0, 0, 6])
    expect(trimOldImages([request, answer, withImages('tool', 6), answer]).map(shown)).toEqual([0, 0, 3, 0])
})
