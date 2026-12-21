import type { LLMGateway } from '../gateway/gateway.js'
import { OpenRouterProvider } from '../gateway/providers/openrouter.provider.js'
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

/** A decision model's probability of "yes" from which the answer counts as yes. */
export const MIN_DECISION_PROBABILITY = 0.5

/**
 * The provider to ask when the model is a decision model, which answers typed
 * questions and cannot chat. Undefined for chat models.
 */
export async function decisionProvider(gateway: LLMGateway, target: ResolvedModel): Promise<OpenRouterProvider | undefined> {
    const provider = gateway.getProvider(target.providerId)
    try {
        if (provider instanceof OpenRouterProvider && await provider.isDecisionModel(target.model)) return provider
    } catch (err) {
        console.warn(`[models] Could not check whether ${target.model} is a decision model:`, err)
    }
    return undefined
}

export interface DecisionModel {
    provider: OpenRouterProvider
    model: string
}

/** The decision model that picks toolsets, or undefined when the planning call does. */
export async function toolsetDecisionModel(gateway: LLMGateway): Promise<DecisionModel | undefined> {
    const settings = getChatRunSettings()
    return configuredDecisionModel(gateway, settings.toolsetProviderId, settings.toolsetModel)
}

/** The decision model that checks chats before a Dream review, or undefined when every chat is reviewed. */
export async function dreamCheckDecisionModel(gateway: LLMGateway): Promise<DecisionModel | undefined> {
    const settings = getChatRunSettings()
    return configuredDecisionModel(gateway, settings.dreamCheckProviderId, settings.dreamCheckModel)
}

async function configuredDecisionModel(gateway: LLMGateway, providerId: string, model: string): Promise<DecisionModel | undefined> {
    const target = configuredModel(gateway, providerId, model)
    const provider = target && await decisionProvider(gateway, target)
    return provider && { provider, model: target.model }
}
