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
