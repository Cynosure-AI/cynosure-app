import type { ExecutionPreset } from '../execution-preset.js'
import type { LLMGateway } from '../../gateway/gateway.js'
import { configuredModel, helperModel } from '../../chat/configured-model.js'

export interface ProviderModelResolution {
    providerId: string
    model: string
}

export function resolveProviderAndModel(params: {
    gateway: LLMGateway
    baseProviderId?: string
    baseModel?: string
    providerOverride?: string
    modelOverride?: string
}): ProviderModelResolution {
    const {
        gateway,
        baseProviderId,
        baseModel,
        providerOverride,
        modelOverride,
    } = params

    const activeProviderId = providerOverride || baseProviderId || undefined
    const activeProvider = activeProviderId
        ? gateway.getProvider(activeProviderId) || gateway.getLastUsedProvider()
        : gateway.getLastUsedProvider()

    // When provider is overridden without a model override, ignore the base
    // model because it may belong to a different provider.
    const model = modelOverride
        || (providerOverride ? undefined : baseModel)
        || activeProvider.config.defaultModel

    return {
        providerId: activeProvider.config.id,
        model,
    }
}

const AGENT_ROUTER_PROVIDER = '__agent_provider__'
const AGENT_ROUTER_MODEL = '__agent_model__'

/** The model that plans tools and memory for a turn: the agent's own choice, then the helper model, then the turn's model. */
export function resolveTaskContextRouter(params: {
    gateway: LLMGateway
    preset: ExecutionPreset
    fallbackProviderId: string
    fallbackModel: string
}): ProviderModelResolution {
    const { gateway, preset, fallbackProviderId, fallbackModel } = params
    const providerId = preset.autoRouterProviderId === AGENT_ROUTER_PROVIDER ? '' : preset.autoRouterProviderId
    const model = preset.autoRouterModel === AGENT_ROUTER_MODEL ? '' : preset.autoRouterModel
    return configuredModel(gateway, providerId, model, fallbackProviderId)
        ?? helperModel(gateway)
        ?? { providerId: fallbackProviderId, model: fallbackModel }
}
