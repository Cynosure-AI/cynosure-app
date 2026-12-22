import type { ModelListItem } from '../src/core/gateway/providers/base.provider.js'

/** OpenRouter allows 20 requests a minute to free models, over all of them together. */
export const FREE_REQUEST_GAP_MS = 3_200

const isFree = ({ pricing }: ModelListItem) => pricing?.prompt === 0 && pricing.completion === 0
    && [pricing.request, pricing.internalReasoning, pricing.inputCacheRead, pricing.inputCacheWrite].every((price) => !price)

/**
 * Free models that can be tested. Routers (openrouter/free) and moving names
 * (~vendor/latest) are left out: another model may answer the next time, so
 * two runs could not be compared.
 */
export function testableFreeModels(models: ModelListItem[]): ModelListItem[] {
    return models.filter((model) => isFree(model) && model.supportsToolCalls === true
        && !model.id.startsWith('openrouter/') && !model.id.startsWith('~'))
}

/** How many requests to free models the key has left today (UTC), or undefined when OpenRouter does not say. */
export async function freeRequestsLeft(baseUrl: string, apiKey: string): Promise<{ remaining: number; limit: number } | undefined> {
    try {
        const response = await fetch(`${baseUrl}/key`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10_000) })
        if (!response.ok) return undefined
        const { data } = await response.json() as { data?: { free_model_daily_requests?: { remaining?: unknown; limit?: unknown } } }
        const { remaining, limit } = data?.free_model_daily_requests ?? {}
        return typeof remaining === 'number' && typeof limit === 'number' ? { remaining, limit } : undefined
    } catch {
        return undefined
    }
}

/** Returns a function that waits until the next request may start, at least gapMs after the one before. */
export function requestPace(gapMs: number): () => Promise<void> {
    let next = 0
    return async () => {
        const now = performance.now()
        const start = Math.max(now, next)
        next = start + gapMs
        if (start > now) await new Promise((resolve) => setTimeout(resolve, start - now))
    }
}
