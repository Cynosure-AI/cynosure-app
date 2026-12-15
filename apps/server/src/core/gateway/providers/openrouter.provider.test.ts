import { afterEach, describe, expect, test, vi } from 'vitest'
import { IncompleteModelResponseError, type ChatMessage, type LLMProviderConfig, type StreamChunk } from './base.provider.js'
import { OpenRouterProvider } from './openrouter.provider.js'

const config: LLMProviderConfig = {
    id: 'openrouter-test',
    name: 'OpenRouter',
    type: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: 'test',
    defaultModel: '',
    availableModels: [],
    supportsStreaming: true,
    supportsToolCalls: true,
    supportsVision: true
}

afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

function mockChatStream(provider: OpenRouterProvider, chunks: unknown[]): void {
    const create = vi.fn().mockResolvedValue((async function* () {
        for (const chunk of chunks) yield chunk
    })())
    ;(provider as unknown as {
        client: { chat: { completions: { create: typeof create } } }
    }).client = { chat: { completions: { create } } }
}

async function collectStream(provider: OpenRouterProvider, model = 'test/model'): Promise<StreamChunk[]> {
    const chunks: StreamChunk[] = []
    for await (const chunk of provider.streamComplete({
        model,
        messages: [{ role: 'user', content: 'hello' }],
    })) {
        chunks.push(chunk)
    }
    return chunks
}

describe('OpenRouter decision models', () => {
    test('recognizes them in the catalog and asks them through the Decisions API', async () => {
        const fetch = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('/models')
            ? { data: [
                { id: 'typesafe/jev-1.14', architecture: { output_modalities: ['decisions'] } },
                { id: 'vendor/chat', architecture: { output_modalities: ['text'] } },
            ] }
            : { answers: { ok: { type: 'noul', noul: 0.9 } } })))
        vi.stubGlobal('fetch', fetch)
        const provider = new OpenRouterProvider(config)

        expect(await provider.isDecisionModel('typesafe/jev-1.14')).toBe(true)
        expect(await provider.isDecisionModel('vendor/chat')).toBe(false)
        const request = { model: 'typesafe/jev-1.14', state: 'All good', questions: { ok: { type: 'noul' as const, instructions: 'Is it ok?' } } }
        expect((await provider.decide(request)).answers?.ok?.noul).toBe(0.9)
        expect(fetch).toHaveBeenLastCalledWith('https://openrouter.ai/api/v1/decisions', expect.objectContaining({ method: 'POST', body: JSON.stringify(request) }))
    })
})

describe('OpenRouter reranker model pricing', () => {
    test('adds billing SKUs omitted by the models endpoint', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
            data: [
                {
                    id: 'cohere/rerank-4-fast',
                    architecture: { input_modalities: ['text'], output_modalities: ['rerank'] },
                    pricing: { prompt: '0', completion: '0' }
                },
                {
                    id: 'voyageai/rerank-2.5',
                    architecture: { input_modalities: ['text'], output_modalities: ['rerank'] },
                    pricing: { prompt: '0', completion: '0' }
                }
            ]
        }), { status: 200 })))

        const models = await new OpenRouterProvider(config).listModelItems('reranker')

        expect(models.find((model) => model.id === 'cohere/rerank-4-fast')?.pricing?.skus)
            .toEqual({ per_search: 0.002 })
        expect(models.find((model) => model.id === 'voyageai/rerank-2.5')?.pricing?.skus)
            .toEqual({ input_tokens: 0.00000005 })
    })
})

describe('OpenRouter model metadata', () => {
    test('does not fall back to unfiltered chat models when the transcription catalog fails', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('unavailable', { status: 503 })))
        const provider = new OpenRouterProvider(config)
        const list = vi.fn().mockResolvedValue({ data: [{ id: 'deepseek/deepseek-v4.1-flash' }] })
        ;(provider as unknown as { client: { models: { list: typeof list } } }).client = { models: { list } }

        expect(await provider.listModels('transcription')).toEqual([])
        expect(await provider.listModelItems('transcription')).toEqual([])
        expect(list).not.toHaveBeenCalled()
    })

    test('keeps tool support, pricing tiers and explicit transcription units', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
            data: [
                {
                    id: 'openai/whisper-large-v3',
                    architecture: { input_modalities: ['audio'], output_modalities: ['transcription'] },
                    supported_parameters: [],
                    pricing: { prompt: '0.0000075', completion: '0' }
                },
                {
                    id: 'test/tiered',
                    name: 'Test: Tiered',
                    created: 1796749366,
                    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
                    supported_parameters: ['tools'],
                    pricing: {
                        prompt: '0.000001',
                        completion: '0.000002',
                        overrides: [{ min_prompt_tokens: 200000, prompt: '0.000002', completion: '0.000004' }]
                    }
                }
            ]
        }), { status: 200 })))

        const models = await new OpenRouterProvider(config).listModelItems('llm')
        expect(models.find((model) => model.id === 'test/tiered')).toMatchObject({
            name: 'Test: Tiered',
            releasedAt: '2026-12-08',
            supportsToolCalls: true,
            pricing: {
                tiers: [{ minPromptTokens: 200000, prompt: 0.000002, completion: 0.000004 }]
            }
        })
        expect(models.find((model) => model.id === 'openai/whisper-large-v3')?.pricing).toMatchObject({
            prompt: 0,
            completion: 0,
            skus: { per_audio_minute: 0.0015 }
        })
    })

    test('uses dedicated image output pricing instead of the generic input-image price', async () => {
        vi.stubGlobal('fetch', vi.fn().mockImplementation(async (input: string | URL | Request) => {
            const url = String(input)
            if (url.endsWith('/images/models')) {
                return new Response(JSON.stringify({ data: [{
                    id: 'x-ai/grok-imagine-image-2.0',
                    name: 'Grok Imagine Image 2.0',
                    architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] },
                    endpoints: '/api/v1/images/models/x-ai/grok-imagine-image-2.0/endpoints'
                }] }), { status: 200 })
            }
            return new Response(JSON.stringify({ endpoints: [{ pricing: [
                { billable: 'input_image', unit: 'image', cost_usd: 0.01 },
                { billable: 'output_image', unit: 'image', cost_usd: 0.04, variant: 'low_1k' },
                { billable: 'output_image', unit: 'image', cost_usd: 0.08, variant: 'medium_2k' },
            ] }] }), { status: 200 })
        }))

        const model = (await new OpenRouterProvider(config).listModelItems('image'))[0]

        expect(model.pricing).toMatchObject({
            image: 0.04,
            skus: {
                input_image_per_image: 0.01,
                output_image_low_1k_per_image: 0.04,
                output_image_medium_2k_per_image: 0.08,
            }
        })
    })
})

describe('OpenRouter dedicated media generation', () => {
    test('submits image parameters to the images endpoint', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
            data: [{ b64_json: 'YQ==', media_type: 'image/png' }]
        }), { status: 200 }))
        vi.stubGlobal('fetch', fetchMock)
        const provider = new OpenRouterProvider(config)
        const response = await provider.generateImage({ model: 'image-model', prompt: 'A cat',
            n: 3, resolution: '2K', aspect_ratio: '16:9' })
        expect(String(fetchMock.mock.calls[0][0])).toContain('/images')
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
            model: 'image-model', prompt: 'A cat', n: 3, resolution: '2K', aspect_ratio: '16:9'
        })
        expect(response.data).toHaveLength(1)
    })
})

describe('OpenRouter completion termination', () => {
    test.each(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const)(
        'sends %s reasoning effort in streaming requests', async (effort) => {
            vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 })))
            const provider = new OpenRouterProvider(config)
            const create = vi.fn().mockResolvedValue((async function* () {
                yield { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }], usage: null }
            })())
            ;(provider as unknown as { client: { chat: { completions: { create: typeof create } } } }).client = {
                chat: { completions: { create } }
            }

            for await (const _chunk of provider.streamComplete({
                model: 'test/model', messages: [{ role: 'user', content: 'hello' }],
                thinkingEnabled: true, reasoningEffort: effort,
            })) { /* consume stream */ }

            expect(create.mock.calls[0][0]).toMatchObject({ reasoning: { effort } })
        }
    )

    test('requests reasoning disabled when off is selected', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 })))
        const provider = new OpenRouterProvider(config)
        const create = vi.fn().mockResolvedValue((async function* () {
            yield { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }], usage: null }
        })())
        ;(provider as unknown as { client: { chat: { completions: { create: typeof create } } } }).client = {
            chat: { completions: { create } }
        }
        for await (const _chunk of provider.streamComplete({
            model: 'test/model', messages: [{ role: 'user', content: 'hello' }],
            thinkingEnabled: false, reasoningEffort: 'high',
        })) { /* consume stream */ }
        expect(create.mock.calls[0][0]).toMatchObject({ reasoning: { enabled: false } })
    })

    test('accepts a natural stop as a completed stream', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 })))
        const provider = new OpenRouterProvider(config)
        mockChatStream(provider, [
            { choices: [{ delta: { content: 'done' }, finish_reason: null }], usage: null },
            { choices: [{ delta: {}, finish_reason: 'stop' }], usage: null },
            { choices: [], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } },
        ])

        const chunks = await collectStream(provider)

        expect(chunks.at(-1)).toEqual({
            done: true,
            toolCalls: undefined,
            usage: { promptTokens: 2, completionTokens: 1, totalTokens: 3 },
        })
    })

    test.each([
        ['openrouter/free', [{ model: 'vendor/picked:free', done: false }]],
        ['test/model', []],
    ])('reports the model a router picked (%s)', async (requested, expected) => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 })))
        const provider = new OpenRouterProvider(config)
        mockChatStream(provider, [
            { model: 'vendor/picked:free', choices: [{ delta: { content: 'do' }, finish_reason: null }], usage: null },
            { model: 'vendor/picked:free', choices: [{ delta: { content: 'ne' }, finish_reason: 'stop' }], usage: null },
        ])

        const chunks = await collectStream(provider, requested)

        expect(chunks.filter((chunk) => chunk.model)).toEqual(expected)
    })

    test('rejects a token-limited stream instead of marking it done', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 })))
        const provider = new OpenRouterProvider(config)
        mockChatStream(provider, [
            { choices: [{ delta: { content: 'partial' }, finish_reason: 'length' }], usage: null },
        ])

        await expect(collectStream(provider)).rejects.toMatchObject({
            name: 'IncompleteModelResponseError',
            reason: 'length',
        } satisfies Partial<IncompleteModelResponseError>)
    })

    test('rejects a stream that closes without a finish reason', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 })))
        const provider = new OpenRouterProvider(config)
        mockChatStream(provider, [
            { choices: [{ delta: { content: 'partial' }, finish_reason: null }], usage: null },
        ])

        await expect(collectStream(provider)).rejects.toThrow('before a finish reason')
    })

    test('formats attached audio as OpenRouter input_audio content', async () => {
        vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })))
        const provider = new OpenRouterProvider(config)
        const create = vi.fn().mockResolvedValue((async function* () {
            yield { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }], usage: null }
        })())
        ;(provider as unknown as { client: { chat: { completions: { create: typeof create } } } }).client = {
            chat: { completions: { create } }
        }

        for await (const _chunk of provider.streamComplete({
            model: 'test/model',
            messages: [{ role: 'user', content: [{
                type: 'audio_url',
                audio_url: { url: 'data:audio/mpeg;base64,SU4=' }
            }] }]
        })) { /* consume stream */ }

        expect(create.mock.calls[0][0]).toMatchObject({
            messages: [{ content: [{ type: 'input_audio', input_audio: { data: 'SU4=', format: 'mp3' } }] }]
        })
        expect(create.mock.calls[0][0]).not.toHaveProperty('audio')
    })

    test('reports prompt-cache reads and writes from usage details', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 })))
        const provider = new OpenRouterProvider(config)
        mockChatStream(provider, [
            { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }], usage: null },
            { choices: [], usage: {
                prompt_tokens: 100, completion_tokens: 5, total_tokens: 105,
                prompt_tokens_details: { cached_tokens: 80, cache_write_tokens: 15 },
            } },
        ])

        const chunks = await collectStream(provider)

        expect(chunks.at(-1)?.usage).toEqual({
            promptTokens: 100, completionTokens: 5, totalTokens: 105, cacheReadTokens: 80, cacheWriteTokens: 15,
        })
    })
})

describe('OpenRouter prompt caching', () => {
    async function requestParams(model: string, messages: ChatMessage[], promptCacheKey?: string): Promise<Record<string, unknown>> {
        vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })))
        const provider = new OpenRouterProvider(config)
        const create = vi.fn().mockResolvedValue((async function* () {
            yield { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }], usage: null }
        })())
        ;(provider as unknown as { client: { chat: { completions: { create: typeof create } } } }).client = {
            chat: { completions: { create } }
        }
        for await (const _chunk of provider.streamComplete({ model, messages, promptCacheKey })) { /* consume stream */ }
        return create.mock.calls[0][0]
    }

    test('asks for caching on Anthropic models, with the context of the turn included', async () => {
        const params = await requestParams('anthropic/claude-sonnet-4.5', [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'memory', metadata: { contextKind: 'retrieved-memory' } },
            { role: 'user', content: 'hello' },
        ])
        expect(params.cache_control).toEqual({ type: 'ephemeral' })
        expect(params.messages).toEqual([
            { role: 'system', content: 'sys' }, { role: 'user', content: 'memory' }, { role: 'user', content: 'hello' },
        ])
    })

    test('keeps a conversation on one provider', async () => {
        const params = await requestParams('deepseek/deepseek-v4', [{ role: 'user', content: 'hello' }], 'conversation-1')
        expect(params.session_id).toBe('conversation-1')
        expect(params).not.toHaveProperty('cache_control')
    })

    test('leaves other models untouched', async () => {
        const params = await requestParams('openai/gpt-5', [
            { role: 'user', content: 'memory', metadata: { contextKind: 'retrieved-memory' } },
            { role: 'user', content: 'now' },
        ])
        expect(params).not.toHaveProperty('cache_control')
        expect(params.messages).toEqual([{ role: 'user', content: 'memory' }, { role: 'user', content: 'now' }])
    })
})

