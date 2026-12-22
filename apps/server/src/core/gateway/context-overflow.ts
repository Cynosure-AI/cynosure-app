import { IncompleteModelResponseError } from './providers/base.provider.js'

const OVERFLOW_CODES = new Set(['context_length_exceeded', 'string_above_max_length'])
/** How providers word a request that is larger than the model's context window. */
const OVERFLOW_MESSAGES = [
    /maximum context length/i,
    /context[ _](?:length|window|size)[^.]{0,60}(?:exceed|overflow|too (?:long|large|small))/i,
    /(?:exceed|larger than|greater than|over)[^.]{0,60}context (?:length|window|size)/i,
    /prompt is too long/i,
    /input (?:is too long|token count[^.]{0,40}exceeds)/i,
    /reduce the length of the (?:messages|prompt|input)/i,
]

/** Whether a provider refused a request because it does not fit the model's context window. */
export function isContextOverflowError(error: unknown): boolean {
    if (error instanceof IncompleteModelResponseError) return error.reason === 'model_context_window_exceeded'
    if (!(error instanceof Error) || error.name === 'ContextBudgetExceededError') return false
    const { status, code } = error as Error & { status?: unknown; code?: unknown }
    // Rate limits also speak of tokens, but a shorter request is not the answer to them.
    if (status === 429) return false
    if (typeof code === 'string' && OVERFLOW_CODES.has(code)) return true
    return OVERFLOW_MESSAGES.some((pattern) => pattern.test(error.message))
}
