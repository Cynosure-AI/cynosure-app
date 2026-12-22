import { describe, expect, test, vi } from 'vitest'
import type { LLMGateway } from '../gateway/gateway.js'
import type { ChatMessage, CompletionRequest, StreamChunk, ToolDefinition } from '../gateway/providers/base.provider.js'
import { AgentExecutor } from './agent-executor.js'
import {
    calculateContextBudget,
    ContextBudgetExceededError,
    estimateTotalTokens,
    estimateToolDefinitionTokens,
    trimMessagesToContextLimit,
} from './context-trimmer.js'

vi.mock('../chat/permission-mode.js', () => ({ getPermissionMode: () => 'ask' }))

function tool(name: string, description: string): ToolDefinition {
    return {
        name,
        description,
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: { query: { type: 'string', description: 'Search query' } },
        },
        timeout: 1_000,
        execute: async () => ({ success: true, output: 'ok' }),
    }
}

describe('central context budget', () => {
    test('subtracts system messages, complete tool definitions, and explicit reserves', () => {
        const messages = [
            { role: 'system' as const, content: 'Stable instructions' },
            { role: 'user' as const, content: 'Question' },
        ]
        const tools = [tool('search', 'Searches documents')]
        const budget = calculateContextBudget({
            contextWindow: 10_000,
            messages,
            tools,
            requestedOutputTokens: 1_000,
            thinkingEnabled: false,
            safetyMargin: 500,
        })

        expect(budget.estimatedSystemTokens).toBe(estimateTotalTokens([messages[0]]))
        expect(budget.estimatedToolDefinitionTokens).toBe(estimateToolDefinitionTokens(tools))
        expect(budget.availableHistory).toBe(
            10_000
            - budget.estimatedSystemTokens
            - budget.estimatedToolDefinitionTokens
            - 1_000
            - 0
            - 500,
        )
    })

    test('tool schemas reduce the history that can be retained', () => {
        const messages = [
            { role: 'system' as const, content: 'Instructions' },
            { role: 'user' as const, content: `old:${'x'.repeat(8_000)}` },
            { role: 'assistant' as const, content: 'Earlier answer' },
            { role: 'user' as const, content: 'current request' },
        ]
        const options = {
            requestedOutputTokens: 500,
            thinkingEnabled: false,
            safetyMargin: 100,
        }

        expect(trimMessagesToContextLimit(messages, 4_000, options)).toEqual(messages)

        const trimmed = trimMessagesToContextLimit(messages, 4_000, {
            ...options,
            tools: [tool('large_tool', 'z'.repeat(6_000))],
        })
        expect(trimmed.some((message) => typeof message.content === 'string' && message.content.startsWith('old:'))).toBe(false)
        expect(trimmed.at(-1)?.content).toBe('current request')
    })

    test('throws a configuration error instead of dropping the current request when system messages exhaust the budget', () => {
        const messages = [
            { role: 'system' as const, content: 's'.repeat(4_000) },
            { role: 'user' as const, content: 'must not be dropped' },
        ]

        expect(() => trimMessagesToContextLimit(messages, 1_000, {
            requestedOutputTokens: 100,
            thinkingEnabled: false,
            safetyMargin: 100,
        })).toThrowError(ContextBudgetExceededError)
        expect(() => trimMessagesToContextLimit(messages, 1_000, {
            requestedOutputTokens: 100,
            thinkingEnabled: false,
            safetyMargin: 100,
        })).toThrow(/System messages alone/)
    })

    test('truncates an oversized tool result while preserving its request group', () => {
        const messages = [
            { role: 'system' as const, content: 'Instructions' },
            { role: 'user' as const, content: 'list my notes' },
            {
                role: 'assistant' as const,
                content: '',
                toolCalls: [{ id: 'call-1', type: 'function' as const, function: { name: 'get_list', arguments: '{}' } }],
            },
            { role: 'tool' as const, content: 'x'.repeat(12_000), toolCallId: 'call-1' },
        ]

        const trimmed = trimMessagesToContextLimit(messages, 1_500, {
            requestedOutputTokens: 200,
            thinkingEnabled: false,
            safetyMargin: 100,
        })

        expect(trimmed.map(message => message.role)).toEqual(['system', 'user', 'assistant', 'tool'])
        expect(trimmed.at(-1)?.content).toContain('[Tool result truncated to fit the model context window.]')
        const budget = calculateContextBudget({
            contextWindow: 1_500,
            messages,
            requestedOutputTokens: 200,
            thinkingEnabled: false,
            safetyMargin: 100,
        })
        expect(estimateTotalTokens(trimmed.filter(message => message.role !== 'system'))).toBeLessThanOrEqual(budget.availableHistory)
    })
})

describe('the active request while trimming', () => {
    const round = (id: string, size: number): ChatMessage[] => [
        { role: 'assistant', content: '', toolCalls: [{ id, type: 'function', function: { name: 'lookup', arguments: JSON.stringify({ query: 'q'.repeat(size) }) } }] },
        { role: 'tool', toolCallId: id, content: 'r'.repeat(size) },
    ]
    const request: ChatMessage = { role: 'user', content: 'the original request' }
    const trim = (messages: ChatMessage[], strategy: 'sliding-window' | 'truncate-middle') => trimMessagesToContextLimit(
        [{ role: 'system', content: 'instructions' }, ...messages], 4_000,
        { strategy, requestedOutputTokens: 500, thinkingEnabled: false, safetyMargin: 0 },
    )

    test.each(['sliding-window', 'truncate-middle'] as const)('survives a harness prompt and steering (%s)', (strategy) => {
        const steering: ChatMessage = { role: 'user', content: 'also check the tests', metadata: { followUp: 'steering' } }
        const prompt: ChatMessage = { role: 'user', content: 'continue', metadata: { followUp: 'orchestrator' } }
        const kept = trim([
            { role: 'user', content: 'x'.repeat(8_000) }, { role: 'assistant', content: 'earlier answer' },
            request, ...round('a', 4_000), steering, ...round('b', 4_000), prompt, ...round('c', 1_000),
        ], strategy)

        expect(kept.some((message) => String(message.content).includes('the original request'))).toBe(true)
        expect(kept).toContainEqual(steering)
        expect(kept.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'c' })
        // Dropped rounds go as a whole: every result keeps its call.
        const calls = kept.flatMap((message) => message.toolCalls ?? []).map(({ id }) => id)
        expect(kept.filter(({ role }) => role === 'tool').map(({ toolCallId }) => toolCallId)).toEqual(calls)
        // 500 tokens are reserved; 'truncate-middle' adds a short note about the omission.
        expect(estimateTotalTokens(kept.slice(1))).toBeLessThan(3_550)
    })

    test('drops the oldest rounds when shortening tool results is not enough', () => {
        const kept = trim([request, ...round('a', 6_000), ...round('b', 6_000), ...round('c', 6_000)], 'sliding-window')

        expect(kept[1]).toEqual(request)
        expect(kept.flatMap((message) => message.toolCalls ?? []).map(({ id }) => id)).toEqual(['c'])
    })
})

describe('trimming round after round', () => {
    const options = { strategy: 'sliding-window' as const, requestedOutputTokens: 500, thinkingEnabled: false, safetyMargin: 0 }
    const isNote = (message: ChatMessage) => message.metadata?.contextKind === 'history-trimmed'

    test.each(['sliding-window', 'truncate-middle', 'compact'] as const)('keeps the system prompt and one unchanged note (%s)', (strategy) => {
        let messages: ChatMessage[] = [{ role: 'system', content: 'instructions' }]
        for (let turn = 0; turn < 10; turn++) messages.push({ role: 'user', content: `q${turn}`.repeat(600) }, { role: 'assistant', content: 'a'.repeat(1_200) })
        messages.push({ role: 'user', content: 'the request' })
        let trims = 0
        for (let round = 0; round < 24; round++) {
            messages.push(
                { role: 'assistant', content: '', toolCalls: [{ id: `c${round}`, type: 'function', function: { name: 'lookup', arguments: '{}' } }] },
                { role: 'tool', toolCallId: `c${round}`, content: 'r'.repeat(1_000) },
            )
            const trimmed = trimMessagesToContextLimit(messages, 6_000, { ...options, strategy })
            if (trimmed !== messages) trims++
            messages = trimmed
            expect(messages[0]).toEqual({ role: 'system', content: 'instructions' })
            expect(messages.filter(isNote).length).toBeLessThanOrEqual(1)
            // A note never separates a result from its call.
            messages.forEach((message, index) => { if (message.role === 'tool') expect(messages[index - 1].toolCalls?.[0].id).toBe(message.toolCallId) })
        }
        expect(messages.filter(isNote)).toHaveLength(1)
        expect(messages.some(({ content }) => content === 'the request')).toBe(true)
        // Each trim costs the prompt cache, so it makes room for several rounds.
        expect(trims).toBeGreaterThan(1)
        expect(trims).toBeLessThanOrEqual(8)
    })

    test('keeps less when the provider counts more tokens than estimated', () => {
        const messages: ChatMessage[] = Array.from({ length: 21 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: 'x'.repeat(1_000) }))
        const size = (tokenScale: number) => estimateTotalTokens(trimMessagesToContextLimit(messages, 8_000, { ...options, tokenScale }))
        expect(size(1)).toBe(estimateTotalTokens(messages))
        expect(size(2)).toBeLessThanOrEqual(7_500 / 2)
    })
})

describe('AgentExecutor dynamic context budget', () => {
    test('recalculates immediately after expand_available_toolset loads tool schemas', async () => {
        const loadedTool = tool('dynamically_loaded', 'd'.repeat(8_000))
        const expandTool: ToolDefinition = {
            ...tool('expand_available_toolset', 'Loads additional tools'),
            execute: async () => ({
                success: true,
                output: 'Loaded one tool',
                loadedTools: [loadedTool],
            }),
        }
        const requests: CompletionRequest[] = []
        let round = 0
        const streamComplete = vi.fn((request: CompletionRequest) => {
            requests.push(request)
            return (async function* (): AsyncIterable<StreamChunk> {
                if (round++ === 0) {
                    yield {
                        toolCalls: [{
                            id: 'expand-1',
                            type: 'function',
                            function: { name: 'expand_available_toolset', arguments: '{}' },
                        }],
                        done: true,
                    }
                    return
                }
                yield { content: 'done', done: true }
            })()
        })
        const executor = new AgentExecutor({
            gateway: { streamComplete } as unknown as LLMGateway,
            tools: [expandTool],
            conversationId: 'dynamic-budget',
            broadcast: vi.fn(),
            model: 'test',
            contextWindow: 6_000,
            thinkingEnabled: false,
            saveMessages: false,
            emitEvents: false,
        })

        await executor.run([
            { role: 'system', content: 'Instructions' },
            { role: 'user', content: `old:${'x'.repeat(12_000)}` },
            { role: 'assistant', content: 'Earlier answer' },
            { role: 'user', content: 'load more tools' },
        ])

        expect(requests).toHaveLength(2)
        expect(requests[1].tools?.map(({ name }) => name)).toContain('dynamically_loaded')
        expect(requests[1].messages.some((message) =>
            typeof message.content === 'string' && message.content.startsWith('old:'),
        )).toBe(false)
        expect(requests[1].messages.some((message) => message.content === 'load more tools')).toBe(true)
        expect(requests[1].maxTokens).toBe(1_500)
    })
})
