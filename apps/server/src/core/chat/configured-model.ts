import type { LLMGateway } from '../gateway/gateway.js'
import { getChatRunSettings } from './chat-run-settings.js'

/**
 * Which model does a job beside the chat's own replies. Small jobs (titles,
 * quick responses, choosing tools and memories, schedule conditions) use the
 * helper model from Settings → Models. Long summaries and the approval review
 * do not: a cheap model would lose context or approve something harmful.
 */

export interface ResolvedModel {
    providerId: string
    model: string
}

/**
 * The model a setting names. Undefined when none is set or its provider was
 * removed, so the caller falls back. Older settings can name a model without a
 * provider; it belongs to the chat's provider then.
 */
export function configuredModel(
    gateway: LLMGateway,
    providerId: string | undefined,
    model: string | undefined,
    chatProviderId?: string,
): ResolvedModel | undefined {
    if (!providerId) return model && chatProviderId ? { providerId: chatProviderId, model } : undefined
    const provider = gateway.getProvider(providerId)
    const name = provider && (model || provider.config.defaultModel)
    return name ? { providerId, model: name } : undefined
}

/** The helper model, or undefined when helper jobs use the chat's model. */
export function helperModel(gateway: LLMGateway): ResolvedModel | undefined {
    const settings = getChatRunSettings()
    return configuredModel(gateway, settings.helperProviderId, settings.helperModel)
}
