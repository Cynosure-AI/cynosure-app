import { describe, expect, test, vi } from 'vitest'
import { resolveMediaOutput } from './media-output.js'

type Gateway = Parameters<typeof resolveMediaOutput>[0]

function gatewayFor(outputModalities: string[] | undefined, options: { type?: string; imageModels?: string[] } = {}) {
    return {
        getModelInfo: vi.fn().mockResolvedValue({ id: 'm', outputModalities }),
        getProvider: vi.fn().mockReturnValue({ config: { type: options.type ?? 'openrouter' } }),
        listImageGenerationModels: vi.fn().mockResolvedValue((options.imageModels ?? []).map((id) => ({ id }))),
    } as unknown as Gateway
}

describe('resolveMediaOutput', () => {
    test.each([
        ['a video model', gatewayFor(['Video']), 'video'],
        ['an image model on the image API', gatewayFor(['image'], { imageModels: ['m'] }), 'image'],
        ['an image model without listed modalities', gatewayFor(undefined, { imageModels: ['m'] }), 'image'],
        ['a transcription model', gatewayFor(['transcription'], { type: 'groq' }), 'transcription'],
        ['a text model', gatewayFor(['text']), null],
        ['an image model outside the image API', gatewayFor(['text', 'image']), null],
        ['an image model of another provider', gatewayFor(['image'], { type: 'openai', imageModels: ['m'] }), null],
    ])('classifies %s', async (_label, gateway, expected) => {
        expect(await resolveMediaOutput(gateway, 'm', 'p')).toBe(expected)
    })

    test('treats a model as a text model when its details cannot be loaded', async () => {
        const gateway = gatewayFor(undefined)
        vi.mocked(gateway.getModelInfo).mockRejectedValue(new Error('offline'))
        vi.mocked(gateway.listImageGenerationModels).mockRejectedValue(new Error('offline'))
        expect(await resolveMediaOutput(gateway, 'm', 'p')).toBeNull()
    })
})
