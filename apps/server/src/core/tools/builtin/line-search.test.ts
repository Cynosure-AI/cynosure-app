import { afterEach, expect, test } from 'vitest'
import { LineSearch, PatternTooSlowError } from './line-search.js'

let search: LineSearch
afterEach(() => search.close())

test('finds matching lines with the position of their first match', async () => {
    search = new LineSearch(/b+/i)
    expect(await search.find(['abba', 'none', 'B', 'xb'], 2)).toEqual([
        { line: 0, column: 1, length: 2 },
        { line: 2, column: 0, length: 1 },
    ])
    expect(await search.find(['xb'], 5)).toEqual([{ line: 0, column: 1, length: 1 }])
    expect(await search.find([], 5)).toEqual([])
})

test('stops a pattern that takes exponential time, while the server keeps running', async () => {
    search = new LineSearch(/^(a+)+$/, 400)
    let ticks = 0
    const timer = setInterval(() => ticks++, 20)
    try {
        await expect(search.find([`${'a'.repeat(40)}!`], 1)).rejects.toThrow(PatternTooSlowError)
    } finally {
        clearInterval(timer)
    }
    expect(ticks).toBeGreaterThan(3)
})
