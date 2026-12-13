import type { LLMGateway } from '../gateway/gateway.js'

export type MediaOutput = 'video' | 'image' | 'transcription'

/**
 * What a dedicated media model produces, or null for a model that runs in the
 * agent loop. Media models answer in one request from the user's prompt alone,
 * so they take no tools, memory, or other prepared context. An image model
 * counts only when the provider's dedicated image API offers it.
 */
export async function resolveMediaOutput(
    gateway: Pick<LLMGateway, 'getModelInfo' | 'getProvider' | 'listImageGenerationModels'>,
    model: string,
    providerId: string,
): Promise<MediaOutput | null> {
    const info = await gateway.getModelInfo(model, providerId).catch(() => null)
    const outputs = info?.outputModalities?.map((modality) => modality.toLowerCase()) ?? []
    if (outputs.includes('video')) return 'video'
    if ((outputs.includes('image') || !outputs.length) && gateway.getProvider(providerId)?.config.type === 'openrouter') {
        const imageModels = await gateway.listImageGenerationModels(providerId).catch(() => [])
        if (imageModels.some((item) => item.id === model)) return 'image'
    }
    return outputs.includes('transcription') ? 'transcription' : null
}
