import { afterEach, expect, test, vi } from 'vitest'
import { AnthropicProvider } from './anthropic.provider.js'
import { GoogleProvider } from './google.provider.js'
import { LMStudioProvider } from './lmstudio.provider.js'
import type { BaseLLMProvider, LLMProviderConfig } from './base.provider.js'

function config(type: LLMProviderConfig['type'], baseUrl: string): LLMProviderConfig {
    return {
        id: type, name: type, type, baseUrl, apiKey: 'test', defaultModel: 'model', availableModels: [],
        supportsStreaming: true, supportsToolCalls: true, supportsVision: true
    }
}

/** Replaces the SDK's model list. Google awaits the pager first, Anthropic iterates it directly. */
function stubList(provider: BaseLLMProvider, models: unknown[]): void {
    const list = () => ({ async *[Symbol.asyncIterator]() { yield* models } })
    ;(provider as unknown as { client: unknown }).client = { models: { list } }
}

afterEach(() => vi.unstubAllGlobals())

test('Anthropic lists display names', async () => {
    const provider = new AnthropicProvider(config('anthropic', 'https://example.test'))
    stubList(provider, [{ id: 'claude-b', display_name: 'Claude B' }, { id: 'claude-a', display_name: 'Claude A' }])
    expect(await provider.listModelItems('llm')).toEqual([{ id: 'claude-a', name: 'Claude A' }, { id: 'claude-b', name: 'Claude B' }])
    expect(await provider.listModels('llm')).toEqual(['claude-a', 'claude-b'])
    expect(await provider.listModelItems('embedding')).toEqual([])
})

test('Google lists display names without the models/ prefix of its ids', async () => {
    const provider = new GoogleProvider(config('google', ''))
    stubList(provider, [{ name: 'models/gemini-test', displayName: 'Gemini Test' }, { name: 'models/unnamed' }])
    expect(await provider.listModelItems()).toEqual([{ id: 'gemini-test', name: 'Gemini Test' }, { id: 'unnamed', name: undefined }])
})

test('LM Studio lists names and the context a model was loaded with', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ models: [
        { type: 'llm', key: 'qwen/qwen3', display_name: 'Qwen3', max_context_length: 262144, loaded_instances: [{ id: '1', config: { context_length: 32768 } }] },
        { type: 'embedding', key: 'nomic', display_name: 'Nomic Embed', max_context_length: 2048 },
    ] }))))
    const provider = new LMStudioProvider(config('lmstudio', 'http://localhost:1234/v1'))
    expect(await provider.listModelItems('llm')).toEqual([{ id: 'qwen/qwen3', name: 'Qwen3', contextLength: 32768 }])
    expect(await provider.listModels('embedding')).toEqual(['nomic'])
})
