import { describe, expect, test } from 'vitest'
import { isContextOverflowError } from './context-overflow.js'
import { IncompleteModelResponseError } from './providers/base.provider.js'

describe('isContextOverflowError', () => {
    test.each([
        "This model's maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens.",
        'prompt is too long: 210000 tokens > 200000 maximum',
        'The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).',
        'Please reduce the length of the messages or completion.',
        'the request exceeds the available context size, try increasing it',
        'OpenRouter request failed: This endpoint\'s maximum context length is 32768 tokens.',
    ])('recognizes: %s', (message) => {
        expect(isContextOverflowError(new Error(message))).toBe(true)
    })

    test('recognizes the error code and a full window', () => {
        expect(isContextOverflowError(Object.assign(new Error('400'), { code: 'context_length_exceeded' }))).toBe(true)
        expect(isContextOverflowError(new IncompleteModelResponseError('model_context_window_exceeded'))).toBe(true)
    })

    test.each([
        Object.assign(new Error('Request too large: reduce the length of the messages. Limit 30000 tokens per minute.'), { status: 429 }),
        Object.assign(new Error('Context budget configuration error: larger than the context window'), { name: 'ContextBudgetExceededError' }),
        new IncompleteModelResponseError('max_tokens'),
        new Error('Upstream idle timeout exceeded'),
        new Error('max_tokens must be at most 8192'),
        'prompt is too long',
    ])('ignores other failures: %s', (error) => {
        expect(isContextOverflowError(error)).toBe(false)
    })
})
