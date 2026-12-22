import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ChatEventDraft } from '@shared/types'
import { applySchemaMigrations } from '../../db/migrations.js'
import { getDb } from '../../db/database.js'
import { resolveRunSettings } from '../agent/run-settings.js'
import type { LLMGateway } from '../gateway/gateway.js'
import type { ToolRegistry } from '../tools/tool-registry.js'
import { runConversationTurn, type ConversationTurn } from './conversation-turn.js'

const mocks = vi.hoisted(() => ({ config: vi.fn(), run: vi.fn(), interruptedReply: vi.fn(), interruptPlanningRun: vi.fn(), closePlanningRun: vi.fn() }))

vi.mock('../../db/database.js', () => ({ getDb: vi.fn() }))
vi.mock('../tools/tool-registry.js', () => ({ getToolRegistry: () => ({ hasKey: () => true }) }))
vi.mock('../agent/pre-execution/execution-planner.js', () => ({
  planExecution: vi.fn().mockResolvedValue({
    messages: [{ role: 'user', content: 'Hi' }], tools: [], providerId: 'provider', responseProvider: 'provider',
    responseModel: 'model', hasSubAgents: false, evidence: [], planningRunId: 'plan',
  }),
}))
vi.mock('../agent/planning-state.js', () => ({ interruptPlanningRun: mocks.interruptPlanningRun, closePlanningRun: mocks.closePlanningRun }))
vi.mock('../agent/agent-executor.js', () => ({
  MAIN_AGENT_MAX_ROUNDS: 10,
  AgentExecutor: class { constructor(config: unknown) { mocks.config(config) } run = mocks.run; interruptedReply = mocks.interruptedReply; lastStreamId = 'stream' },
}))

describe('conversation turn', () => {
  let db: Database.Database
  let events: ChatEventDraft[]
  let controller: AbortController

  beforeEach(() => {
    db = new Database(':memory:')
    applySchemaMigrations(db)
    db.prepare('INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run('c1', 'Chat', 1, 1)
    vi.mocked(getDb).mockReturnValue(db)
    events = []
    controller = new AbortController()
    for (const mock of Object.values(mocks)) mock.mockReset()
  })
  afterEach(() => { db.close() })

  function turn(overrides: Partial<ConversationTurn> = {}): ConversationTurn {
    return {
      conversationId: 'c1', streamId: 'stream',
      broadcast: (event, data) => { if (event === 'chat:event') events.push(data as ChatEventDraft) },
      signal: controller.signal, gateway: {} as LLMGateway, toolRegistry: {} as ToolRegistry,
      settings: resolveRunSettings(null, { model: 'model', providerId: 'provider' }), agentId: null,
      messages: [{ role: 'user', content: 'Hi' }], userText: 'Hi', startedAt: 1, ...overrides,
    }
  }

  const replies = () => db.prepare("SELECT content, is_error, stopped FROM messages WHERE conversation_id = 'c1' AND role = 'assistant'").all()

  test('saves the reply and closes the plan', async () => {
    mocks.run.mockResolvedValue({ content: 'Done', thinking: '', images: [], contextTokens: 5 })
    const outcome = await runConversationTurn(turn())
    expect(outcome).toMatchObject({ status: 'completed', reply: { content: 'Done' } })
    expect(replies()).toEqual([{ content: 'Done', is_error: 0, stopped: 0 }])
    expect(mocks.closePlanningRun).toHaveBeenCalledWith('plan', 'completed', { summary: 'Done' })
    expect(JSON.parse((db.prepare("SELECT execution_config_json AS json FROM conversations WHERE id = 'c1'").get() as { json: string }).json))
      .toMatchObject({ model: 'model', providerId: 'provider' })
  })

  test('a stop keeps the streamed part of the reply and leaves the plan open', async () => {
    mocks.interruptedReply.mockReturnValue({ content: 'Half an answ', thinking: '', images: [] })
    mocks.run.mockImplementation(async () => {
      controller.abort()
      throw new DOMException('Cancelled', 'AbortError')
    })
    expect(await runConversationTurn(turn())).toMatchObject({ status: 'cancelled' })
    expect(replies()).toEqual([{ content: 'Half an answ', is_error: 0, stopped: 1 }])
    expect(mocks.interruptPlanningRun).toHaveBeenCalledWith('plan', expect.anything())
    expect(events.map((event) => event.payload.type)).toContain('stream-end')
  })

  test('a reply is saved with the model that gave it', async () => {
    const models = () => db.prepare("SELECT model FROM messages WHERE role = 'assistant' ORDER BY rowid").pluck().all()
    mocks.run.mockResolvedValue({ content: 'Hello', thinking: '', images: [], toolRounds: 0, model: 'model', answeredModel: 'picked' })
    await runConversationTurn(turn())
    expect(models()).toEqual(['picked'])

    mocks.interruptedReply.mockReturnValue({ content: 'Half', thinking: '', images: [], model: 'picked-2' })
    mocks.run.mockImplementation(async () => {
      controller.abort()
      throw new DOMException('Cancelled', 'AbortError')
    })
    await runConversationTurn(turn())
    expect(models()).toEqual(['picked', 'picked-2'])
  })

  test('a failure is saved as an error reply', async () => {
    mocks.run.mockRejectedValue(new Error('provider down'))
    const outcome = await runConversationTurn(turn({ describeError: (error) => `Failed: ${error.message}` }))
    expect(outcome).toMatchObject({ status: 'failed', error: 'Failed: provider down' })
    expect(replies()).toEqual([{ content: 'Failed: provider down', is_error: 1, stopped: 0 }])
    expect(mocks.closePlanningRun).toHaveBeenCalledWith('plan', 'error', { error: 'provider down' })
    expect(events.find((event) => event.payload.type === 'stream-error')?.payload).toMatchObject({ error: 'Failed: provider down' })
  })

  test('a run without earlier turns, such as a scheduled job, still knows its context window', async () => {
    mocks.run.mockResolvedValue({ content: 'Done', thinking: '', images: [] })
    const gateway = { getModelInfo: async () => ({ contextLength: 64_000 }) } as unknown as LLMGateway
    await runConversationTurn(turn({ gateway, history: undefined }))
    expect(mocks.config).toHaveBeenCalledWith(expect.objectContaining({
      contextWindow: 64_000, contextStrategy: 'compact', summarizeHistory: expect.any(Function),
    }))
  })

  test('a surface can answer by itself after planning', async () => {
    const outcome = await runConversationTurn(turn({ prepare: async () => ({ assistantId: 'media', content: 'An image' }) }))
    expect(outcome).toMatchObject({ status: 'completed', reply: { assistantId: 'media' } })
    expect(mocks.run).not.toHaveBeenCalled()
  })
})
