import Database from 'better-sqlite3'
import { describe, expect, test, vi } from 'vitest'
import type { LLMGateway } from '../gateway/gateway.js'
import type { ChatMessage } from '../gateway/providers/base.provider.js'
import {
    applyCompactStrategy,
    applyContextStrategy,
    COMPACT_EVENT_PREFIX,
    compactConversationNow,
    NothingToCompactError,
    isConversationCompacting,
    replayCompactedHistory,
    type CompactHistoryRow,
} from './context-compactor.js'

function database() {
    const db = new Database(':memory:')
    db.exec('CREATE TABLE messages (id TEXT, conversation_id TEXT, role TEXT, content TEXT, content_blocks_json TEXT, created_at INTEGER)')
    return db
}

function row(id: string, role: string, content: string, createdAt: number): CompactHistoryRow {
    return { id, role, content, created_at: createdAt, tool_calls_json: null, tool_call_id: null }
}

describe('compact context replay', () => {
    test('replays from the summarized message boundary and preserves turn-local context', async () => {
        const marker = row('compact', 'system', `${COMPACT_EVENT_PREFIX}${JSON.stringify({
            summary: 'Earlier facts', compactedMessageCount: 2, model: 'summary-model',
            compactedThroughMessageId: 'old-answer', compactedThroughCreatedAt: 20,
        })}`, 100)
        const filteredRows = [
            row('old-user', 'user', 'old request', 10),
            row('old-answer', 'assistant', 'old answer', 20),
            row('active-user', 'user', 'raw active request', 30),
        ]
        const activeContent = [
            { type: 'text' as const, text: 'active request' },
            { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,abc' } },
        ]
        const messages: ChatMessage[] = [
            { role: 'system', content: 'instructions' },
            { role: 'user', content: 'retrieved fact', metadata: { contextKind: 'retrieved-memory', untrusted: true } },
            { role: 'user', content: activeContent },
        ]

        const result = await applyCompactStrategy({
            messages, historyRows: [...filteredRows, marker], filteredRows,
            contextWindow: 10_000, requestedOutputTokens: 100, thinkingEnabled: false,
            tools: [], gateway: {} as LLMGateway, providerId: undefined, responseModel: 'main-model',
            conversationId: 'conversation', db: database(), broadcast: vi.fn(),
        })

        expect(result.messages.some((message) => message.content === 'old answer')).toBe(false)
        expect(result.messages.some((message) => message.content === 'retrieved fact')).toBe(true)
        expect(result.messages.at(-1)?.content).toEqual(activeContent)
    })

    test('answers interrupted tool calls and keeps attachments in the replayed rows', async () => {
        const marker = row('compact', 'system', `${COMPACT_EVENT_PREFIX}${JSON.stringify({
            summary: 'Earlier facts', compactedMessageCount: 1, model: 'summary-model',
            compactedThroughMessageId: 'old-user', compactedThroughCreatedAt: 10,
        })}`, 15)
        const call = { id: 'cut-off', type: 'function' as const, function: { name: 'lookup', arguments: '{}' } }
        const withAttachment = 'read this\n[Attached file: notes.txt]\nthe notes'
        const filteredRows = [
            row('old-user', 'user', 'old request', 10),
            { ...row('file', 'user', 'read this', 20), message: { role: 'user' as const, content: withAttachment } },
            { ...row('interrupted', 'assistant', '', 30), tool_calls_json: JSON.stringify([call]) },
            row('active-user', 'user', 'go on', 40),
        ]

        const result = await applyCompactStrategy({
            messages: [{ role: 'system', content: 'instructions' }, { role: 'user', content: 'go on' }],
            historyRows: [...filteredRows, marker], filteredRows,
            contextWindow: 10_000, requestedOutputTokens: 100, thinkingEnabled: false,
            tools: [], gateway: {} as LLMGateway, providerId: undefined, responseModel: 'main-model',
            conversationId: 'conversation', db: database(), broadcast: vi.fn(),
        })

        expect(result.messages.slice(2).map(({ role }) => role)).toEqual(['user', 'assistant', 'tool', 'user'])
        expect(result.messages[2].content).toBe(withAttachment)
        expect(result.messages[4]).toMatchObject({ toolCallId: 'cut-off', content: expect.stringContaining('interrupted') })
    })

    test('propagates cancellation and does not persist a compact marker', async () => {
        const db = database()
        const controller = new AbortController()
        const complete = vi.fn(({ signal }: { signal?: AbortSignal }) => new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        }))
        const messages: ChatMessage[] = [
            { role: 'system', content: 'instructions' },
            { role: 'user', content: `old ${'x'.repeat(8_000)}` },
            { role: 'assistant', content: 'old answer' },
            { role: 'user', content: 'active request' },
        ]
        const run = applyCompactStrategy({
            messages, historyRows: [], filteredRows: [], contextWindow: 2_000,
            requestedOutputTokens: 100, thinkingEnabled: false, tools: [],
            gateway: { complete } as unknown as LLMGateway, providerId: undefined, responseModel: 'model',
            conversationId: 'conversation', db, broadcast: vi.fn(), signal: controller.signal,
        })
        expect(isConversationCompacting('conversation')).toBe(true)
        controller.abort()

        await expect(run).rejects.toMatchObject({ name: 'AbortError' })
        expect(isConversationCompacting('conversation')).toBe(false)
        expect(db.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 0 })
    })

    test('keeps retrieved evidence verbatim when creating a new summary and stores the replay boundary', async () => {
        const db = database()
        const filteredRows = [
            row('old-user', 'user', `old ${'x'.repeat(8_000)}`, 10),
            row('old-answer', 'assistant', 'old answer', 20),
            row('active-user', 'user', 'active request', 30),
        ]
        const messages: ChatMessage[] = [
            { role: 'system', content: 'instructions' },
            { role: 'user', content: 'exact retrieved evidence', metadata: { contextKind: 'retrieved-memory', untrusted: true } },
            { role: 'user', content: filteredRows[0].content },
            { role: 'assistant', content: 'old answer' },
            { role: 'user', content: 'active request' },
        ]
        const complete = vi.fn(async () => ({ content: 'summary', toolCalls: undefined }))

        const result = await applyCompactStrategy({
            messages, historyRows: filteredRows, filteredRows, contextWindow: 2_000,
            requestedOutputTokens: 100, thinkingEnabled: false, tools: [],
            gateway: { complete } as unknown as LLMGateway, providerId: undefined, responseModel: 'main-model',
            compactModel: 'compact-model', conversationId: 'conversation', db, broadcast: vi.fn(),
        })

        expect(result.messages.some((message) => message.content === 'exact retrieved evidence')).toBe(true)
        const stored = db.prepare('SELECT content FROM messages').get() as { content: string }
        const marker = JSON.parse(stored.content.slice(COMPACT_EVENT_PREFIX.length))
        expect(marker).toMatchObject({
            model: 'compact-model', compactedThroughMessageId: 'old-answer', compactedThroughCreatedAt: 20,
        })
    })

    test('replays the context of turns after the summary, and never summarises it', async () => {
        const db = database()
        const context: ChatMessage = { role: 'user', content: 'earlier evidence', metadata: { contextKind: 'retrieved-memory', replayed: true } }
        const filteredRows: CompactHistoryRow[] = [
            row('old-user', 'user', `old ${'x'.repeat(8_000)}`, 10),
            { ...row('next-user', 'user', 'next request', 20), context: [context] },
            row('next-answer', 'assistant', 'next answer', 30),
            row('active-user', 'user', 'active request', 40),
        ]
        const messages: ChatMessage[] = filteredRows.flatMap((item) => [...(item.context ?? []), { role: item.role as ChatMessage['role'], content: item.content }])

        const marker = { summary: 'summary', compactedMessageCount: 1, model: 'model', compactedThroughMessageId: 'old-user' }
        const compacted = { ...row('marker', 'system', `${COMPACT_EVENT_PREFIX}${JSON.stringify(marker)}`, 15) }
        const replayed = replayCompactedHistory({ messages, historyRows: [...filteredRows, compacted], filteredRows })
        expect(replayed.messages.slice(1).map(({ content }) => content)).toEqual(['earlier evidence', 'next request', 'next answer', 'active request'])

        const complete = vi.fn(async (_request: { messages: ChatMessage[] }) => ({ content: 'summary', toolCalls: undefined }))
        await applyCompactStrategy({
            messages, historyRows: filteredRows, filteredRows, contextWindow: 2_000,
            requestedOutputTokens: 100, thinkingEnabled: false, tools: [],
            gateway: { complete } as unknown as LLMGateway, providerId: undefined, responseModel: 'main-model',
            conversationId: 'conversation', db, broadcast: vi.fn(),
        })
        expect(JSON.stringify(complete.mock.calls[0][0].messages)).toContain('next answer')
        expect(JSON.stringify(complete.mock.calls[0][0].messages)).not.toContain('earlier evidence')
    })
})

describe('manual compaction', () => {
    function settingsDatabase(contextStrategy: string) {
        const db = database()
        db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT)')
        db.prepare('INSERT INTO settings (key, value_json) VALUES (?, ?)').run('chatRunSettings', JSON.stringify({ contextStrategy }))
        return db
    }

    /** History rows as `buildConversationHistory` returns them, including stored markers. */
    function history(db: ReturnType<typeof database>, rows: CompactHistoryRow[]) {
        const markers = db.prepare('SELECT id, role, content, created_at FROM messages').all() as CompactHistoryRow[]
        const historyRows = [...rows, ...markers.map(marker => ({ ...marker, tool_calls_json: null, tool_call_id: null }))]
            .sort((a, b) => a.created_at - b.created_at)
        const messages: ChatMessage[] = rows.map(item => ({ role: item.role as ChatMessage['role'], content: item.content }))
        return { messages, historyRows, filteredRows: rows }
    }

    const rows = [
        row('user-1', 'user', 'first request', 10),
        row('answer-1', 'assistant', 'first answer', 20),
    ]

    test('summarises the whole conversation and replays only what follows', async () => {
        const db = database()
        const broadcast = vi.fn()
        const complete = vi.fn(async () => ({ content: 'everything so far', toolCalls: undefined }))

        const result = await compactConversationNow({
            ...history(db, rows), gateway: { complete } as unknown as LLMGateway,
            providerId: 'provider', model: 'chat-model', conversationId: 'conversation', db, broadcast,
        })

        expect(result).toMatchObject({ compactedMessageCount: 2, model: 'chat-model' })
        expect(complete).toHaveBeenCalledWith(expect.objectContaining({ model: 'chat-model' }), 'provider')
        const events = broadcast.mock.calls.map(([, data]) => (data as { payload: { type: string } }).payload.type)
        expect(events).toEqual(['compact-start', 'compact-event'])
        const stored = db.prepare('SELECT content FROM messages').get() as { content: string }
        expect(JSON.parse(stored.content.slice(COMPACT_EVENT_PREFIX.length))).toMatchObject({
            summary: 'everything so far', compactedThroughMessageId: 'answer-1',
        })

        // The next turn starts from the summary, whatever the strategy or window.
        const next = history(db, [...rows, row('user-2', 'user', 'next request', Date.now() + 1)])
        const fitted = await applyContextStrategy({
            ...next, tools: [], gateway: {} as LLMGateway, providerId: undefined, responseModel: 'chat-model',
            conversationId: 'conversation', db, broadcast: vi.fn(),
        })
        expect(fitted.messages.map(message => message.content)).toEqual([
            expect.stringContaining('everything so far'),
            'next request',
        ])
    })

    test('a trimming strategy keeps the summary instead of the compacted rows', async () => {
        const db = settingsDatabase('sliding-window')
        const complete = vi.fn(async () => ({ content: 'everything so far', toolCalls: undefined }))
        await compactConversationNow({
            ...history(db, rows), gateway: { complete } as unknown as LLMGateway,
            providerId: undefined, model: 'chat-model', conversationId: 'conversation', db, broadcast: vi.fn(),
        })

        const fitted = await applyContextStrategy({
            ...history(db, [...rows, row('user-2', 'user', 'next request', Date.now() + 1)]),
            contextWindow: 100_000, tools: [], gateway: {} as LLMGateway, providerId: undefined,
            responseModel: 'chat-model', conversationId: 'conversation', db, broadcast: vi.fn(),
        })
        expect(fitted.strategy).toBe('sliding-window')
        expect(fitted.messages.some(message => message.content === 'first answer')).toBe(false)
        expect(fitted.messages.at(-1)?.content).toBe('next request')
    })

    test.each([
        ['the model of the chat, whatever the helper model is', { helperProviderId: 'helper', helperModel: 'small' }, ['chat', 'chat-model']],
        ['the default model of a provider chosen without a model', { compactProviderId: 'summaries' }, ['summaries', 'summaries-default']],
        ['the model of the chat when the chosen provider was removed', { compactProviderId: 'removed', compactModel: 'gone' }, ['chat', 'chat-model']],
    ])('summarizes with %s', async (_name, settings, expected) => {
        const db = settingsDatabase('compact')
        db.prepare('UPDATE settings SET value_json = ?').run(JSON.stringify(settings))
        const complete = vi.fn(async (_request: { model?: string }, _providerId?: string) => ({ content: 'summary', toolCalls: undefined }))
        const gateway = {
            complete,
            getProvider: (id: string) => id === 'removed' ? undefined : { config: { id, defaultModel: `${id}-default` } },
        } as unknown as LLMGateway
        await applyContextStrategy({
            ...history(db, [row('old', 'user', 'x'.repeat(8_000), 10), row('old-answer', 'assistant', 'old answer', 20), row('active', 'user', 'active request', 30)]),
            contextWindow: 2_000, requestedOutputTokens: 100, tools: [], gateway, providerId: 'chat', responseModel: 'chat-model',
            conversationId: 'conversation', db, broadcast: vi.fn(),
        })
        expect(complete.mock.calls.map(([request, providerId]) => [providerId, request.model])).toEqual([expected])
    })

    test('refuses when nothing was said since the last compaction', async () => {
        const db = database()
        const complete = vi.fn(async () => ({ content: 'summary', toolCalls: undefined }))
        const input = { gateway: { complete } as unknown as LLMGateway, providerId: undefined, model: 'm', conversationId: 'conversation', db, broadcast: vi.fn() }
        await compactConversationNow({ ...history(db, rows), ...input })

        await expect(compactConversationNow({ ...history(db, rows), ...input })).rejects.toBeInstanceOf(NothingToCompactError)
        await expect(compactConversationNow({ ...history(db, []), ...input })).rejects.toBeInstanceOf(NothingToCompactError)
        expect(complete).toHaveBeenCalledOnce()
    })

    test('reports a failed summary and stores nothing', async () => {
        const db = database()
        const broadcast = vi.fn()
        const complete = vi.fn(async () => { throw new Error('provider down') })

        await expect(compactConversationNow({
            ...history(db, rows), gateway: { complete } as unknown as LLMGateway,
            providerId: undefined, model: 'm', conversationId: 'conversation', db, broadcast,
        })).rejects.toThrow('provider down')
        const events = broadcast.mock.calls.map(([, data]) => (data as { payload: { type: string } }).payload.type)
        expect(events).toEqual(['compact-start', 'compact-error'])
        expect(isConversationCompacting('conversation')).toBe(false)
        expect(db.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 0 })
    })
})
