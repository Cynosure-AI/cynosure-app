import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { LLMGateway } from '../../gateway/gateway.js'

const settings = vi.hoisted(() => ({ helperProviderId: '', helperModel: '' }))
vi.mock('../../chat/chat-run-settings.js', () => ({ getChatRunSettings: () => settings }))

import { resolveTaskContextRouter } from './execution-resolvers.js'

const gateway = {
    getProvider: (id: string) => id === 'removed' ? undefined : { config: { id, defaultModel: 'provider-default' } },
} as unknown as LLMGateway

const resolve = (config: { autoRouterProviderId?: string; autoRouterModel?: string }) => resolveTaskContextRouter({
    gateway,
    fallbackProviderId: 'selected-provider',
    fallbackModel: 'selected-model',
    preset: { id: 'agent', tools: [], subAgents: [], providerId: 'agent-provider', model: 'agent-model', ...config },
})

describe('context router model selection', () => {
    beforeEach(() => Object.assign(settings, { helperProviderId: '', helperModel: '' }))

    test.each([
        {},
        { autoRouterProviderId: '', autoRouterModel: '' },
        { autoRouterProviderId: '__agent_provider__', autoRouterModel: '__agent_model__' },
    ])('uses the helper model, or else the selected model, for default configuration %j', config => {
        expect(resolve(config)).toEqual({ providerId: 'selected-provider', model: 'selected-model' })
        Object.assign(settings, { helperProviderId: 'helper', helperModel: 'small' })
        expect(resolve(config)).toEqual({ providerId: 'helper', model: 'small' })
    })
    test('prefers the own model of the agent, unless its provider was removed', () => {
        Object.assign(settings, { helperProviderId: 'helper', helperModel: 'small' })
        expect(resolve({ autoRouterProviderId: 'custom', autoRouterModel: 'custom-model' })).toEqual({ providerId: 'custom', model: 'custom-model' })
        expect(resolve({ autoRouterProviderId: 'custom', autoRouterModel: '' })).toEqual({ providerId: 'custom', model: 'provider-default' })
        expect(resolve({ autoRouterProviderId: 'removed', autoRouterModel: 'custom-model' })).toEqual({ providerId: 'helper', model: 'small' })
    })
})
