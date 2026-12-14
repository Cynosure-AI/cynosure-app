import { beforeEach, describe, expect, test, vi } from 'vitest'

const metadataMocks = vi.hoisted(() => ({
    ensurePricingLoaded: vi.fn().mockResolvedValue(undefined),
    getModelMetadata: vi.fn(),
}))

vi.mock('../model-dev-fetcher.js', () => metadataMocks)

import { LLMGateway } from './gateway.js'
import type { BaseLLMProvider, ModelListItem } from './providers/base.provider.js'
import { RequestyProvider } from './providers/requesty.provider.js'

describe('LLMGateway provider registration', () => {
    test('creates the dedicated Requesty adapter', () => {
        const gateway = new LLMGateway()
        gateway.registerProvider({
            id: 'requesty-1',
            name: 'Requesty',
            type: 'requesty',
            baseUrl: '',
            apiKey: 'test-key',
            defaultModel: 'openai/gpt-4o',
            availableModels: [],
            supportsStreaming: true,
            supportsToolCalls: true,
            supportsVision: true,
        })

        expect(gateway.getProvider('requesty-1')).toBeInstanceOf(RequestyProvider)
        expect(gateway.getProvider('requesty-1')?.config.baseUrl).toBe('https://router.requesty.ai/v1')
    })
})

describe('LLMGateway model metadata enrichment', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        metadataMocks.getModelMetadata.mockReturnValue({
            name: 'GPT Test',
            releasedAt: '2026-09-22',
            cost: { input: 2.5, output: 10, cacheRead: 0.25 },
            contextLength: 128_000,
            inputModalities: ['text', 'image'],
            outputModalities: ['text'],
            supportsToolCalls: true,
        })
    })

    test('enriches ordinary OpenAI model lists and preserves native pricing', async () => {
        const gateway = new LLMGateway()
        const models: ModelListItem[] = [
            { id: 'gpt-test' },
            { id: 'gpt-native', pricing: { prompt: 0.000001, completion: 0.000004 } },
        ]
        const provider = {
            config: { id: 'provider-1', type: 'openai' },
            listModelItems: vi.fn().mockResolvedValue(models),
        } as unknown as BaseLLMProvider
        gateway.getAllProviders().set('provider-1', provider)

        const result = await gateway.listModelItems('provider-1', 'llm')

        expect(result[0]).toMatchObject({
            id: 'gpt-test',
            contextLength: 128_000,
            inputModalities: ['text', 'image'],
            outputModalities: ['text'],
            supportsToolCalls: true,
            pricing: { prompt: 0.0000025, completion: 0.00001, inputCacheRead: 0.00000025 },
        })
        expect(result[1].pricing).toMatchObject({ prompt: 0.000001, completion: 0.000004 })
        expect(metadataMocks.getModelMetadata).toHaveBeenCalledWith('openai', 'gpt-test')
    })

    test('prefers the provider for names and models.dev for release dates', async () => {
        const gateway = new LLMGateway()
        const provider = {
            config: { id: 'openrouter-1', type: 'openrouter' },
            listModelItems: vi.fn().mockResolvedValue([
                { id: 'openai/gpt-test', name: 'OpenAI: GPT Test', releasedAt: '2026-12-01' },
                { id: 'openai/gpt-unnamed' },
            ]),
        } as unknown as BaseLLMProvider
        gateway.getAllProviders().set('openrouter-1', provider)

        const result = await gateway.listModelItems('openrouter-1', 'llm')

        expect(result[0]).toMatchObject({ name: 'OpenAI: GPT Test', releasedAt: '2026-09-22' })
        expect(result[1]).toMatchObject({ name: 'GPT Test', releasedAt: '2026-09-22' })
    })

    test('does not mix OpenRouter pricing with an upstream models.dev quote', async () => {
        const gateway = new LLMGateway()
        const provider = {
            config: { id: 'openrouter-1', type: 'openrouter' },
            listModelItems: vi.fn().mockResolvedValue([
                { id: 'deepseek/deepseek-v4.1-flash', pricing: { prompt: 0.00000015, completion: 0.0000006 } },
                { id: 'partial-price', pricing: { prompt: 0.00000015 } },
                { id: 'no-native-price' },
            ]),
        } as unknown as BaseLLMProvider
        gateway.getAllProviders().set('openrouter-1', provider)

        const result = await gateway.listModelItems('openrouter-1', 'llm')

        expect(result[0].pricing).toEqual({ prompt: 0.00000015, completion: 0.0000006 })
        expect(result[1].pricing).toEqual({ prompt: 0.00000015 })
        expect(result[2].pricing).toBeUndefined()
    })

    test('returns the same normalized pricing from single-model metadata', async () => {
        const gateway = new LLMGateway()
        const provider = {
            config: { id: 'provider-1', type: 'openai' },
            getModelInfo: vi.fn().mockResolvedValue({ id: 'gpt-test' }),
            listModelItems: vi.fn().mockResolvedValue([{ id: 'gpt-test' }]),
        } as unknown as BaseLLMProvider
        gateway.getAllProviders().set('provider-1', provider)

        const result = await gateway.getModelInfo('gpt-test', 'provider-1')

        expect(result.cost).toMatchObject({ input: 2.5, output: 10 })
        expect(result.pricing).toMatchObject({
            prompt: 0.0000025,
            completion: 0.00001,
            inputCacheRead: 0.00000025,
        })
    })

    test('keeps native single-model pricing when models.dev has a different quote', async () => {
        const gateway = new LLMGateway()
        const provider = {
            config: { id: 'openrouter-1', type: 'openrouter' },
            getModelInfo: vi.fn().mockResolvedValue({
                id: 'deepseek/deepseek-v4.1-flash',
                pricing: { prompt: 0.00000015, completion: 0.0000006 },
            }),
        } as unknown as BaseLLMProvider
        gateway.getAllProviders().set('openrouter-1', provider)

        const result = await gateway.getModelInfo('deepseek/deepseek-v4.1-flash', 'openrouter-1')

        expect(result.pricing).toEqual({ prompt: 0.00000015, completion: 0.0000006 })
        expect(result.cost).toEqual({ input: 0.15, output: 0.6 })
    })

    test('does not cache an empty metadata response', async () => {
        metadataMocks.getModelMetadata.mockReturnValue(null)
        const gateway = new LLMGateway()
        const getModelInfo = vi.fn().mockResolvedValue({ id: 'missing-model' })
        const provider = {
            config: { id: 'provider-1', type: 'openai' },
            getModelInfo,
            listModelItems: vi.fn().mockResolvedValue([]),
        } as unknown as BaseLLMProvider
        gateway.getAllProviders().set('provider-1', provider)

        await gateway.getModelInfo('missing-model', 'provider-1')
        await gateway.getModelInfo('missing-model', 'provider-1')

        expect(getModelInfo).toHaveBeenCalledTimes(2)
    })
})

describe('LLMGateway transcription model listing', () => {
    function registerStub(gateway: LLMGateway, id: string, type: string) {
        const provider = {
            config: { id, type },
            listModels: vi.fn().mockResolvedValue(['chat-model']),
            listModelItems: vi.fn().mockResolvedValue([{ id: 'chat-model' }]),
        } as unknown as BaseLLMProvider
        gateway.getAllProviders().set(id, provider)
        return provider
    }

    test.each(['openai', 'anthropic', 'google', 'ollama', 'lmstudio', 'mistral'])(
        'lists no transcription models for %s, which cannot transcribe',
        async (type) => {
            const gateway = new LLMGateway()
            const provider = registerStub(gateway, `${type}-1`, type)

            expect(await gateway.listModels(`${type}-1`, 'transcription')).toEqual([])
            expect(await gateway.listModelItems(`${type}-1`, 'transcription')).toEqual([])
            expect(provider.listModels).not.toHaveBeenCalled()
            expect(provider.listModelItems).not.toHaveBeenCalled()
        },
    )

    test.each(['openrouter', 'groq', 'requesty'])(
        'asks %s for its transcription catalog',
        async (type) => {
            const gateway = new LLMGateway()
            const provider = registerStub(gateway, `${type}-1`, type)

            await gateway.listModels(`${type}-1`, 'transcription')

            expect(provider.listModels).toHaveBeenCalledWith('transcription')
        },
    )
})

describe('LLMGateway model list cache', () => {
    function setStub(gateway: LLMGateway, id: string, type: string, listModelItems = vi.fn().mockResolvedValue([{ id: 'model-a' }])) {
        const provider = {
            config: { id, type },
            listModels: vi.fn().mockResolvedValue(['model-a']),
            listModelItems,
        } as unknown as BaseLLMProvider
        gateway.getAllProviders().set(id, provider)
        return provider
    }

    beforeEach(() => {
        vi.clearAllMocks()
        metadataMocks.getModelMetadata.mockReturnValue(null)
    })

    test('reuses a listed catalog per provider and type', async () => {
        const gateway = new LLMGateway()
        const provider = setStub(gateway, 'openai-1', 'openai')

        await gateway.listModelItems('openai-1', 'llm')
        await gateway.listModelItems('openai-1', 'llm')
        await gateway.listModelItems('openai-1', 'embedding')
        await gateway.listModels('openai-1', 'llm')
        await gateway.listModels('openai-1', 'llm')

        expect(provider.listModelItems).toHaveBeenCalledTimes(2)
        expect(provider.listModels).toHaveBeenCalledTimes(1)
    })

    test('shares one in-flight request between concurrent callers', async () => {
        const gateway = new LLMGateway()
        let resolve!: (models: ModelListItem[]) => void
        const provider = setStub(gateway, 'openai-1', 'openai', vi.fn(() => new Promise<ModelListItem[]>((r) => { resolve = r })))

        const first = gateway.listModelItems('openai-1', 'llm')
        const second = gateway.listModelItems('openai-1', 'llm')
        await Promise.resolve()
        resolve([{ id: 'model-a' }])

        expect(await first).toEqual([{ id: 'model-a' }])
        expect(await second).toEqual([{ id: 'model-a' }])
        expect(provider.listModelItems).toHaveBeenCalledTimes(1)
    })

    test('refetches when refresh is requested or the TTL has passed', async () => {
        vi.useFakeTimers()
        try {
            const gateway = new LLMGateway()
            const provider = setStub(gateway, 'openai-1', 'openai')

            await gateway.listModelItems('openai-1', 'llm')
            await gateway.listModelItems('openai-1', 'llm', { refresh: true })
            vi.advanceTimersByTime(10 * 60 * 1000)
            await gateway.listModelItems('openai-1', 'llm')

            expect(provider.listModelItems).toHaveBeenCalledTimes(3)
        } finally {
            vi.useRealTimers()
        }
    })

    test('drops the cached catalog when a provider is re-registered or removed', async () => {
        const gateway = new LLMGateway()
        const config = {
            id: 'openai-1',
            name: 'OpenAI',
            type: 'openai' as const,
            baseUrl: '',
            apiKey: 'test-key',
            defaultModel: 'gpt-test',
            availableModels: [],
            supportsStreaming: true,
            supportsToolCalls: true,
            supportsVision: true,
        }
        gateway.registerProvider(config)
        const first = vi.spyOn(gateway.getProvider('openai-1')!, 'listModelItems').mockResolvedValue([{ id: 'old-key-model' }])
        await gateway.listModelItems('openai-1', 'llm')

        gateway.registerProvider(config)
        const second = vi.spyOn(gateway.getProvider('openai-1')!, 'listModelItems').mockResolvedValue([{ id: 'new-key-model' }])
        expect(await gateway.listModelItems('openai-1', 'llm')).toEqual([{ id: 'new-key-model' }])

        gateway.removeProvider('openai-1')
        const replacement = setStub(gateway, 'openai-1', 'openai')
        await gateway.listModelItems('openai-1', 'llm')

        expect(first).toHaveBeenCalledTimes(1)
        expect(second).toHaveBeenCalledTimes(1)
        expect(replacement.listModelItems).toHaveBeenCalledTimes(1)
    })

    test('does not cache failures or empty catalogs', async () => {
        const gateway = new LLMGateway()
        const listModelItems = vi.fn()
            .mockRejectedValueOnce(new Error('rate limited'))
            .mockResolvedValueOnce([])
            .mockResolvedValue([{ id: 'model-a' }])
        setStub(gateway, 'openai-1', 'openai', listModelItems)

        await expect(gateway.listModelItems('openai-1', 'llm')).rejects.toThrow('rate limited')
        expect(await gateway.listModelItems('openai-1', 'llm')).toEqual([])
        expect(await gateway.listModelItems('openai-1', 'llm')).toEqual([{ id: 'model-a' }])
        expect(listModelItems).toHaveBeenCalledTimes(3)
    })

    test.each(['ollama', 'lmstudio', 'unsloth'])('always asks local %s servers for installed models', async (type) => {
        const gateway = new LLMGateway()
        const provider = setStub(gateway, `${type}-1`, type)

        await gateway.listModelItems(`${type}-1`, 'llm')
        await gateway.listModelItems(`${type}-1`, 'llm')

        expect(provider.listModelItems).toHaveBeenCalledTimes(2)
    })
})
