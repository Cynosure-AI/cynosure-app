import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type { ChatMessage, ToolDefinition } from '../../gateway/providers/base.provider.js'
import { getSessionContentDir } from '../../tools/conversation-folders.js'
import { estimateTotalTokens } from '../context-trimmer.js'
import { RunContext } from './run-context.js'
import type { RunEvents } from './run-events.js'
import type { ResolvedExecutorConfig } from './types.js'

const WINDOW = 64_000
let sandbox: string
let previousDataDir: string | undefined

beforeEach(async () => {
    previousDataDir = process.env.CYNOSURE_DATA_DIR
    sandbox = await fs.mkdtemp(path.join(tmpdir(), 'cynosure-run-context-'))
    process.env.CYNOSURE_DATA_DIR = sandbox
})
afterEach(async () => {
    if (previousDataDir === undefined) delete process.env.CYNOSURE_DATA_DIR
    else process.env.CYNOSURE_DATA_DIR = previousDataDir
    await fs.rm(sandbox, { recursive: true, force: true })
})

function context(config: Partial<ResolvedExecutorConfig> = {}) {
    const offered: string[] = []
    const run = new RunContext(
        { contextWindow: WINDOW, contextStrategy: 'compact', conversationId: 'run', tools: [], ...config } as ResolvedExecutorConfig,
        { chat: vi.fn(), scope: 'main' } as unknown as RunEvents,
        (tools: ToolDefinition[]) => offered.push(...tools.map(({ name }) => name)),
    )
    return { run, offered }
}

const round = (id: string, chars: number, reply = ''): ChatMessage[] => [
    { role: 'assistant', content: reply, toolCalls: [{ id, type: 'function', function: { name: 'file_read', arguments: JSON.stringify({ path: `src/${id}.ts` }) } }] },
    { role: 'tool', toolCallId: id, content: `${id}:${'x'.repeat(chars)}` },
]
const start = (): ChatMessage[] => [{ role: 'system', content: 'instructions' }, { role: 'user', content: 'refactor the project' }]
const history = (messages: ChatMessage[]) => messages.filter(({ role }) => role !== 'system')
/** What fits after the output, reasoning and safety reserves of the test window. */
const INPUT_BUDGET = 64_000 - 16_000 - 3_200 - 1_280

describe('RunContext.fit', () => {
    test('leaves a request that fits untouched', async () => {
        const messages = [...start(), ...round('a', 4_000)]
        const before = [...messages]
        await context().run.fit(messages)
        expect(messages).toEqual(before)
    })

    test('uses the token count of the provider when the estimate is too low', async () => {
        const { run } = context()
        const messages = [...start(), ...round('a', 60_000), ...round('b', 60_000)]
        run.requestSent(messages)
        run.requestCompleted({ promptTokens: 56_000, completionTokens: 1, totalTokens: 56_001 })
        messages.push(...round('c', 8_000))
        expect(estimateTotalTokens(messages)).toBeLessThan(INPUT_BUDGET)

        await run.fit(messages)

        // 56,000 counted for about 30,000 estimated tokens.
        expect(estimateTotalTokens(messages) * (56_000 / 30_100)).toBeLessThan(INPUT_BUDGET)
        expect(messages.at(-1)?.content).toContain('c:xxx')
    })

    test('swaps old tool results for refs that still hold the full text, and keeps recent ones', async () => {
        const { run, offered } = context()
        const messages = [...start(), ...Array.from({ length: 12 }, (_, index) => round(`r${index}`, 16_000)).flat()]
        await run.fit(messages)

        const results = messages.filter(({ role }) => role === 'tool').map(({ content }) => String(content))
        const removed = results.filter((text) => text.startsWith('[Tool result removed'))
        expect(removed.length).toBeGreaterThan(3)
        expect(removed.length).toBeLessThan(12)
        expect(results.slice(-2).every((text) => text.includes('xxxx'))).toBe(true)
        const ref = /Saved in full as (out-\d+)/.exec(results[0])![1]
        expect(await fs.readFile(path.join(getSessionContentDir('run'), `${ref}.txt`), 'utf8')).toBe(`r0:${'x'.repeat(16_000)}`)
        expect(offered).toEqual(expect.arrayContaining(['session_content_read', 'session_content_grep']))
        expect(messages.filter(({ role }) => role === 'assistant')).toHaveLength(12)
    })

    test('makes room for several rounds at once, so the prompt cache survives most of them', async () => {
        const { run } = context()
        const messages = start()
        let changes = 0
        for (let index = 0; index < 40; index++) {
            messages.push(...round(`r${index}`, 16_000))
            const before = [...messages]
            await run.fit(messages)
            if (before.some((message, position) => messages[position] !== message)) changes++
        }
        // It used to be 30 of 40.
        expect(changes).toBeLessThanOrEqual(15)
        expect(messages.filter(({ role, content }) => role === 'tool' && !String(content).includes('Saved in full as') && !String(content).includes('xxxx'))).toEqual([])
    })

    test('does not save a result again that was saved when it arrived', async () => {
        const { run } = context()
        const messages = start()
        for (let index = 0; index < 12; index++) {
            const [call, result] = round(`r${index}`, 16_000)
            messages.push(call, index ? result : { ...result, content: `[Output too large for the context (9 lines, 90k characters). Saved in full as out-77.\n${'x'.repeat(16_000)}` })
        }
        await run.fit(messages)
        expect(messages[3].content).toContain('out-77')
    })

    describe('when tool results are not what takes the space', () => {
        /** Rounds whose text is long, so removing results does not help. */
        const wordy = (count: number) => Array.from({ length: count }, (_, index) => round(`w${index}`, 100, `step ${index} ${'y'.repeat(16_000)}`)).flat()

        test('summarizes older work and keeps the request, steering and latest rounds', async () => {
            const summarizeHistory = vi.fn(async (_input: { messages: ChatMessage[] }) => 'Steps 0 to 9 are done.')
            const { run } = context({ summarizeHistory })
            const steering: ChatMessage = { role: 'user', content: 'also update the docs', metadata: { followUp: 'steering' } }
            const evidence: ChatMessage = { role: 'user', content: 'a remembered fact', metadata: { contextKind: 'retrieved-memory' } }
            const messages: ChatMessage[] = [
                { role: 'system', content: 'instructions' }, { role: 'user', content: 'earlier question' }, { role: 'assistant', content: 'earlier answer' },
                evidence, { role: 'user', content: 'refactor the project' }, ...wordy(4), steering, ...wordy(8),
            ]
            await run.fit(messages)

            expect(summarizeHistory).toHaveBeenCalledOnce()
            expect(summarizeHistory.mock.calls[0][0].messages.map(({ content }) => content)).toContain('earlier answer')
            expect(messages.slice(0, 5)).toEqual([
                { role: 'system', content: 'instructions' }, evidence, { role: 'user', content: 'refactor the project' }, steering,
                expect.objectContaining({ role: 'user', content: expect.stringContaining('Steps 0 to 9 are done.'), metadata: { contextKind: 'conversation-summary', untrusted: true } }),
            ])
            expect(messages[5].role).toBe('assistant')
            expect(messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'w7' })
            expect(estimateTotalTokens(history(messages))).toBeLessThan(INPUT_BUDGET * 0.7)
        })

        test('folds an earlier summary into the next one', async () => {
            const summarizeHistory = vi.fn(async ({ messages }: { messages: ChatMessage[] }) => `summary of ${messages.length}`)
            const { run } = context({ summarizeHistory })
            const messages = [...start(), ...wordy(12)]
            await run.fit(messages)
            messages.push(...wordy(10))
            await run.fit(messages)
            expect(summarizeHistory).toHaveBeenCalledTimes(2)
            expect(summarizeHistory.mock.calls[1][0].messages.some(({ content }) => String(content).includes('summary of'))).toBe(true)
            expect(messages.filter(({ metadata }) => metadata?.contextKind === 'conversation-summary')).toHaveLength(1)
        })

        test('trims instead when the summary fails, and does not ask again', async () => {
            const summarizeHistory = vi.fn(async () => { throw new Error('provider down') })
            vi.spyOn(console, 'warn').mockImplementation(() => {})
            const { run } = context({ summarizeHistory })
            const messages = [...start(), ...wordy(12)]
            await run.fit(messages)
            messages.push(...wordy(10))
            await run.fit(messages)
            expect(summarizeHistory).toHaveBeenCalledOnce()
            expect(estimateTotalTokens(history(messages))).toBeLessThan(INPUT_BUDGET)
            expect(messages.some(({ content }) => content === 'refactor the project')).toBe(true)
        })

        test('a Stop during the summary ends the run', async () => {
            const controller = new AbortController()
            const summarizeHistory = async () => { controller.abort(new DOMException('Cancelled', 'AbortError')); throw new Error('aborted') }
            const { run } = context({ summarizeHistory, signal: controller.signal })
            await expect(run.fit([...start(), ...wordy(12)])).rejects.toMatchObject({ name: 'AbortError' })
        })
    })

    test("the 'none' strategy never changes a request", async () => {
        const { run } = context({ contextStrategy: 'none' })
        const messages = [...start(), ...round('a', 400_000)]
        run.requestSent(messages)
        expect(run.requestOverflowed()).toBe(false)
        await run.fit(messages)
        expect(messages[3].content).toHaveLength(400_002)
    })
})
