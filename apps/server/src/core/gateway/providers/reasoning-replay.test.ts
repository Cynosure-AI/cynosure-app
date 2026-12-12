import { afterEach, describe, expect, test, vi } from 'vitest'
import { AnthropicProvider } from './anthropic.provider.js'
import type { BaseLLMProvider, ChatMessage, CompletionRequest, LLMProviderConfig, StreamChunk, ToolDefinition } from './base.provider.js'
import { geminiThinkingConfig, GoogleProvider } from './google.provider.js'
import { GrokProvider } from './grok.provider.js'
import { GroqProvider } from './groq.provider.js'
import { LMStudioProvider } from './lmstudio.provider.js'
import { OpenAIProvider } from './openai.provider.js'
import { OpenRouterProvider } from './openrouter.provider.js'
import { RequestyProvider } from './requesty.provider.js'

vi.mock('../../model-dev-fetcher.js', () => ({
    ensurePricingLoaded: async () => undefined,
    modelSupportsOutputModality: () => false,
    getModelOutputModalities: () => undefined,
}))
afterEach(() => { vi.unstubAllGlobals() })

const config = (type: LLMProviderConfig['type']): LLMProviderConfig => ({
    id: `${type}-test`, name: type, type, baseUrl: '', apiKey: 'test', defaultModel: 'model', availableModels: [],
    supportsStreaming: true, supportsToolCalls: true, supportsVision: true,
})
const lookup: ToolDefinition = {
    name: 'lookup', description: 'lookup', parameters: { type: 'object' }, timeout: 1, execute: async () => ({ success: true, output: '' }),
}

/** Stream one scripted response; returns the request sent and the chunks received. */
async function stream(provider: BaseLLMProvider, events: unknown[], request: Partial<CompletionRequest>) {
    const send = vi.fn((..._args: unknown[]) => (async function* () { yield* events })())
    const create = async (...args: unknown[]) => send(...args)
    ;(provider as unknown as { client: unknown }).client = {
        messages: { stream: send }, responses: { stream: send },
        chat: { completions: { create } }, models: { generateContentStream: create },
    }
    const chunks: StreamChunk[] = []
    for await (const chunk of provider.streamComplete({
        model: 'model', messages: [{ role: 'user', content: 'go' }], tools: [lookup], thinkingEnabled: true, ...request,
    })) chunks.push(chunk)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { params: send.mock.calls[0][0] as any, options: send.mock.calls[0][1] as any, last: chunks.at(-1)!, chunks }
}

/** The conversation after a round: its assistant turn, and the tool's result. */
function followUp(chunk: StreamChunk, content = ''): ChatMessage[] {
    return [
        { role: 'user', content: 'go' },
        { role: 'assistant', content, toolCalls: chunk.toolCalls, reasoning: chunk.reasoning },
        ...(chunk.toolCalls ?? []).map((call): ChatMessage => ({ role: 'tool', toolCallId: call.id, content: 'found' })),
    ]
}

describe('OpenRouter', () => {
    const delta = (value: unknown, finish_reason: string | null = null) => ({ choices: [{ delta: value, finish_reason }] })
    const toolCall = delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'lookup', arguments: '' } }] }, 'tool_calls')
    const detail = (value: Record<string, unknown>) => delta({ reasoning: value.text ?? '', reasoning_details: [value] })

    test('sends the reasoning details of a tool round back as one unmodified sequence', async () => {
        const provider = new OpenRouterProvider(config('openrouter'))
        const { last, chunks } = await stream(provider, [
            detail({ type: 'reasoning.text', index: 0, format: 'f', text: 'First ' }),
            detail({ type: 'reasoning.text', index: 0, text: 'look.', signature: 'sig' }),
            detail({ type: 'reasoning.encrypted', index: 1, data: 'abc' }),
            toolCall,
        ], {})
        expect(chunks.map(({ thinking }) => thinking ?? '').join('')).toBe('First look.')
        expect(last.toolCalls?.[0].function.arguments).toBe('{}')

        const { params } = await stream(provider, [delta({ content: 'ok' }, 'stop')], { messages: followUp(last) })
        expect(params.messages[1].reasoning_details).toEqual([
            { type: 'reasoning.text', index: 0, format: 'f', text: 'First look.', signature: 'sig' },
            { type: 'reasoning.encrypted', index: 1, data: 'abc' },
        ])
    })

    test('falls back to the reasoning text, and sends it to no other model', async () => {
        const provider = new OpenRouterProvider(config('openrouter'))
        const { last } = await stream(provider, [delta({ reasoning: 'Look ' }), delta({ reasoning: 'it up.' }), toolCall], {})

        const answer = [delta({ content: 'ok' }, 'stop')]
        const same = await stream(provider, answer, { messages: followUp(last) })
        expect(same.params.messages[1].reasoning).toBe('Look it up.')
        const other = await stream(provider, answer, { model: 'other', messages: followUp(last) })
        expect(other.params.messages[1]).not.toHaveProperty('reasoning')
        const off = await stream(provider, answer, { thinkingEnabled: false, messages: followUp(last) })
        expect(off.params.messages[1]).not.toHaveProperty('reasoning')
    })

    test('Requesty replays its signature field; gateways without a documented field get nothing', async () => {
        const requesty = await stream(new RequestyProvider(config('requesty')), [delta({ reasoning_signature: 'sig' }), toolCall], {})
        expect(requesty.last.reasoning?.parts).toEqual([{ type: 'reasoning', value: { reasoning_signature: 'sig' } }])
        const groq = await stream(new GroqProvider(config('groq')), [delta({ reasoning: 'hm' }), toolCall], {})
        expect(groq.last.reasoning).toBeUndefined()
    })
})

describe('OpenAI Responses', () => {
    const events = [
        { type: 'response.output_item.done', item: { type: 'reasoning', id: 'rs_1', status: 'completed', summary: [], encrypted_content: 'secret' } },
        { type: 'response.output_text.delta', delta: 'On it.' },
        { type: 'response.output_item.done', item: { type: 'message', content: [{ type: 'output_text', text: 'On it.' }] } },
        { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c1', name: 'lookup', arguments: '' } },
        { type: 'response.completed', response: {} },
    ]

    test.each([['openai', OpenAIProvider], ['grok', GrokProvider]] as const)('%s gets its encrypted reasoning back in order', async (type, Provider) => {
        const provider = new Provider(config(type))
        const first = await stream(provider, events, {})
        expect(first.params.include).toEqual(['reasoning.encrypted_content'])

        const { params } = await stream(provider, [], { messages: followUp(first.last, 'On it.') })
        expect(params.input.slice(1)).toEqual([
            { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'secret' },
            { role: 'assistant', content: 'On it.' },
            { type: 'function_call', call_id: 'c1', name: 'lookup', arguments: '{}' },
            { type: 'function_call_output', call_id: 'c1', output: 'found' },
        ])
    })

    test('local servers are not asked for it', async () => {
        const { params, last } = await stream(new LMStudioProvider(config('lmstudio')), events, {})
        expect(params).not.toHaveProperty('include')
        expect(last.reasoning).toBeUndefined()
    })
})

describe('Anthropic', () => {
    const model = 'claude-opus-5-5'
    const block = (content_block: unknown, ...deltas: unknown[]) => [
        { type: 'content_block_start', content_block },
        ...deltas.map((delta) => ({ type: 'content_block_delta', delta })),
    ]
    const events = [
        { type: 'message_start', message: { usage: { input_tokens: 1 } } },
        ...block({ type: 'thinking', thinking: '', signature: '' }, { type: 'thinking_delta', thinking: 'Look it up.' }, { type: 'signature_delta', signature: 'sig' }),
        ...block({ type: 'text', text: '' }, { type: 'text_delta', text: 'On it.' }),
        ...block({ type: 'tool_use', id: 'c1', name: 'lookup' }),
        ...block({ type: 'tool_use', id: 'c2', name: 'lookup' }, { type: 'input_json_delta', partial_json: '{"a":1}' }),
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 2 } },
        { type: 'message_stop' },
    ]

    test('replays signed thinking before the turn it belongs to and joins parallel results', async () => {
        const provider = new AnthropicProvider(config('anthropic'))
        const { last } = await stream(provider, events, { model })
        expect(last.toolCalls?.map((call) => call.function.arguments)).toEqual(['{}', '{"a":1}'])

        const { params, options } = await stream(provider, [], { model, messages: followUp(last, 'On it.') })
        expect(params.messages).toHaveLength(3)
        expect(params.messages[1].content).toEqual([
            { type: 'thinking', thinking: 'Look it up.', signature: 'sig' },
            { type: 'text', text: 'On it.' },
            { type: 'tool_use', id: 'c1', name: 'lookup', input: {} },
            { type: 'tool_use', id: 'c2', name: 'lookup', input: { a: 1 } },
        ])
        expect(params.messages[2].content.map((part: { tool_use_id: string }) => part.tool_use_id)).toEqual(['c1', 'c2'])
        expect(params.thinking).toEqual({ type: 'adaptive', display: 'summarized', block_binding: { prefix_mismatch_behavior: 'drop_block' } })
        expect(options.headers['anthropic-beta']).toBe('thinking-binding-controls-2026-08-01')
    })

    test('passes Stop to the API', async () => {
        const { signal } = new AbortController()
        expect((await stream(new AnthropicProvider(config('anthropic')), [], { signal })).options.signal).toBe(signal)
    })

    const on = { thinkingEnabled: true, reasoningEffort: 'xhigh' as const }
    const off = { thinkingEnabled: false }
    test.each([
        ['claude-fable-5-2', on, 'adaptive', 'xhigh'], ['claude-fable-5-2', off, 'adaptive', 'low'],
        ['claude-opus-5-5', off, 'adaptive', 'low'], ['claude-sonnet-5-5', off, 'between_tools', undefined],
        ['claude-haiku-5-5', off, 'disabled', undefined], ['claude-opus-5', off, 'disabled', undefined],
        ['claude-opus-4-8', on, 'adaptive', 'xhigh'], ['claude-sonnet-4-6', on, 'adaptive', 'high'],
        ['claude-opus-4-5-20251101', on, 'enabled', 'high'], ['claude-haiku-4-5', on, 'enabled', undefined],
        ['claude-sonnet-4-20250514', off, undefined, undefined], ['claude-3-5-sonnet-20241022', on, undefined, undefined],
    ])('%s with %o', async (id, request, thinking, effort) => {
        const { params } = await stream(new AnthropicProvider(config('anthropic')), [], { model: id, maxTokens: 10_000, ...request })
        expect(params.thinking?.type).toBe(thinking)
        expect(params.output_config?.effort).toBe(effort)
        if (thinking === 'enabled') expect(params.thinking.budget_tokens).toBe(8_976)
        if (thinking === 'between_tools') expect(params.thinking).toEqual({ type: 'between_tools' })
    })

    test('asks for a tool where the model rejects a forced one', async () => {
        const request = { toolChoice: { type: 'function' as const, name: 'lookup' }, thinkingEnabled: false, messages: [{ role: 'system' as const, content: 'sys' }] }
        const provider = new AnthropicProvider(config('anthropic'))
        const forced = await stream(provider, [], { ...request, model: 'claude-haiku-5-5' })
        expect(forced.params.tool_choice).toEqual({ type: 'tool', name: 'lookup' })
        const asked = await stream(provider, [], { ...request, model })
        expect(asked.params.tool_choice).toEqual({ type: 'auto' })
        expect(asked.params.system[0].text).toContain('calling the `lookup` tool')
        const none = await stream(provider, [], { ...request, model, toolChoice: { type: 'none' } })
        expect(none.params.tool_choice).toEqual({ type: 'none' })
    })
})

describe('Gemini', () => {
    test('passes Stop and answers parallel calls by name and id in one turn', async () => {
        const provider = new GoogleProvider(config('google'))
        const { signal } = new AbortController()
        const { last, params } = await stream(provider, [{ candidates: [{ finishReason: 'STOP', content: { parts: [
            { functionCall: { id: 'g1', name: 'lookup' }, thoughtSignature: 'sig' },
            { functionCall: { name: 'lookup', args: { a: 1 } } },
        ] } }] }], { model: 'gemini-3-flash', signal })
        expect(params.config.abortSignal).toBe(signal)
        expect(last.toolCalls?.map((call) => call.function.arguments)).toEqual(['{}', '{"a":1}'])

        const next = await stream(provider, [], { model: 'gemini-3-flash', messages: followUp(last), toolChoice: { type: 'none' } })
        expect(next.params.contents).toHaveLength(3)
        expect(next.params.contents[1].parts[0]).toEqual({ functionCall: { id: 'g1', name: 'lookup', args: {} }, thoughtSignature: 'sig' })
        expect(next.params.contents[2].parts).toEqual([
            { functionResponse: { id: 'g1', name: 'lookup', response: { result: 'found' } } },
            { functionResponse: { name: 'lookup', response: { result: 'found' } } },
        ])
        expect(next.params.config.toolConfig.functionCallingConfig).toEqual({ mode: 'NONE' })
    })

    test('uses the thinking setting each generation takes', () => {
        expect(geminiThinkingConfig('gemini-3-flash-preview', true, 'medium')).toEqual({ thinkingLevel: 'MEDIUM', includeThoughts: true })
        expect(geminiThinkingConfig('gemini-3-pro-preview', true, 'medium')).toEqual({ thinkingLevel: 'HIGH', includeThoughts: true })
        expect(geminiThinkingConfig('gemini-3.1-flash-lite-preview', false)).toEqual({ thinkingLevel: 'MINIMAL' })
        expect(geminiThinkingConfig('gemini-3-pro-preview', false)).toEqual({ thinkingLevel: 'LOW' })
        expect(geminiThinkingConfig('gemini-2.5-flash', true, 'max')).toEqual({ thinkingBudget: 24_576, includeThoughts: true })
        expect(geminiThinkingConfig('gemini-2.5-flash', false)).toEqual({ thinkingBudget: 0 })
        expect(geminiThinkingConfig('gemini-2.5-pro', false)).toEqual({ thinkingBudget: 128 })
        expect(geminiThinkingConfig('gemini-2.0-flash', true)).toBeUndefined()
        expect(geminiThinkingConfig('gemma-3-27b-it', true)).toBeUndefined()
    })
})
