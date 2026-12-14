import { expect, test } from 'vitest'
import { accumulateUsage } from './context-messages.js'

test('a run without any cache hit reports 0, one without cache figures reports nothing', () => {
    const round = { promptTokens: 10, completionTokens: 1, totalTokens: 11 }
    expect(accumulateUsage({ ...round, cacheReadTokens: 0 }, { ...round, cacheReadTokens: 0 })?.cacheReadTokens).toBe(0)
    expect(accumulateUsage(round, { ...round, cacheReadTokens: 8 })?.cacheReadTokens).toBe(8)
    expect(accumulateUsage(round, round)).not.toHaveProperty('cacheReadTokens')
})
