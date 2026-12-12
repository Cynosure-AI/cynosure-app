import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const dbHolder = vi.hoisted(() => ({ current: null as unknown as Database.Database }))
vi.mock('../../db/database.js', () => ({ getDb: () => dbHolder.current }))

import { applySchemaMigrations } from '../../db/migrations.js'
import { buildConversationHistory } from '../chat/message-history.js'
import { persistAssistantTurn } from '../chat/persist-assistant.js'
import type { LLMGateway } from '../gateway/gateway.js'
import { IncompleteModelResponseError, type CompletionRequest, type ReasoningReplay, type StreamChunk, type ToolCall, type ToolDefinition } from '../gateway/providers/base.provider.js'
import { makePlanningTools } from '../tools/builtin/planning-tools.js'
import { completeReply } from './agent-reply.js'
import { AgentExecutor, IncompletePlanningRunError, type AgentExecutorConfig } from './agent-executor.js'
import { applyTodoUpdate, createPlanningRun } from './planning-state.js'

const CHAT = 'chat'
const call = (id: string, name: string, args = '{}'): ToolCall => ({ id, type: 'function', function: { name, arguments: args } })
const reasoning = (text: string): ReasoningReplay => ({ provider: 'p', model: 'm', parts: [{ type: 'reasoning', value: { reasoning: text } }] })

/** An executor whose model answers with the given rounds, in order. */
function setup(rounds: Array<StreamChunk | Error | [StreamChunk, Error]>, config: Partial<AgentExecutorConfig> = {}) {
  const requests: CompletionRequest[] = []
  const gateway = {
    streamComplete: (request: CompletionRequest) => (async function* (): AsyncIterable<StreamChunk> {
      const round = [rounds[requests.length] ?? new Error('unexpected model call')].flat() as Array<StreamChunk | Error>
      requests.push({ ...request, messages: [...request.messages] })
      for (const step of round) {
        if (step instanceof Error) throw step
        yield step
      }
    })(),
  } as unknown as LLMGateway
  const lookup: ToolDefinition = {
    name: 'lookup', description: 'lookup', parameters: { type: 'object', properties: {} }, timeout: 1_000,
    execute: vi.fn(async () => ({ success: true, output: 'found' })),
  }
  const executor = new AgentExecutor({
    gateway, tools: [lookup], conversationId: CHAT, broadcast: vi.fn(), model: 'm', providerId: 'p',
    isPrimaryExecutor: true, emitEvents: false, ...config,
  })
  return { executor, requests, lookup }
}

const run = (executor: AgentExecutor) => executor.run([{ role: 'user', content: 'the request' }])
const savedReplies = () => (dbHolder.current.prepare("SELECT content FROM messages WHERE role = 'assistant' ORDER BY rowid").all() as Array<{ content: string }>)
  .map(({ content }) => content)

beforeEach(() => {
  dbHolder.current = new Database(':memory:')
  applySchemaMigrations(dbHolder.current)
  dbHolder.current.prepare('INSERT INTO conversations (id, created_at, updated_at) VALUES (?, 1, 1)').run(CHAT)
})
afterEach(() => dbHolder.current.close())

test('each reply is attributed to the model a router picked for it', async () => {
  const { executor, requests } = setup([
    { model: 'vendor/a:free', toolCalls: [call('1', 'lookup')], done: true },
    { model: 'vendor/b:free', content: 'Answer.', done: true },
  ], { model: 'openrouter/free' })

  const result = await run(executor)

  expect(requests.map((request) => request.model)).toEqual(['openrouter/free', 'openrouter/free'])
  expect(result).toMatchObject({ model: 'openrouter/free', answeredModel: 'vendor/b:free' })
  expect(dbHolder.current.prepare("SELECT model FROM messages WHERE role = 'assistant'").all()).toEqual([{ model: 'vendor/a:free' }])
})

describe('open tasks in an ordinary chat', () => {
  function openPlan(planningGoal = false) {
    const plan = createPlanningRun(CHAT, 'Work')
    applyTodoUpdate(plan.runId, { tasks: [{ title: 'Check the logs', status: 'completed' }, { title: 'Write the report', status: 'in_progress' }] })
    return { planningRunId: plan.runId, planningGoal, tools: makePlanningTools(plan.runId) }
  }

  test('keeps the full answer when the model only closes its list afterwards', async () => {
    const { executor, requests } = setup([
      { content: 'The full answer.', done: true },
      { toolCalls: [call('close', 'todo_update', '{"tasks":[{"title":"Write the report","status":"completed"}]}')], done: true },
      { content: 'All done.', done: true },
    ], openPlan())

    const result = await run(executor)

    expect(result).toMatchObject({ content: 'All done.', earlierReplies: ['The full answer.'] })
    expect(completeReply(result)).toBe('The full answer.\n\nAll done.')
    expect(savedReplies()).toEqual(['The full answer.', ''])
    const reminder = String(requests[1].messages.at(-1)?.content)
    expect(reminder).toContain('- Write the report (in_progress)')
    expect(reminder).not.toContain('Check the logs')
  })

  test('reminds once and then ends normally, even if the list stays open', async () => {
    const { executor, requests } = setup([
      { content: 'The full answer.', done: true },
      { toolCalls: [call('a', 'todo_update', '{"tasks":[{"title":"Write the report","status":"in_progress"}]}')], done: true },
      { content: 'Waiting for your choice.', done: true },
    ], openPlan())

    await expect(run(executor)).resolves.toMatchObject({ content: 'Waiting for your choice.' })
    expect(requests).toHaveLength(3)
  })

  test('a goal still has to finish its list, but its replies are kept', async () => {
    const { executor, requests } = setup(['one', 'two', 'three', 'four'].map((content) => ({ content, done: true })), openPlan(true))

    await expect(run(executor)).rejects.toBeInstanceOf(IncompletePlanningRunError)
    expect(requests).toHaveLength(4)
    expect(savedReplies()).toEqual(['one', 'two', 'three', 'four'])
  })
})

describe('limits', () => {
  test('answers without tools once the tool rounds are used up', async () => {
    const { executor, requests, lookup } = setup([
      { toolCalls: [call('1', 'lookup')], done: true },
      { toolCalls: [call('2', 'lookup')], done: true },
      { content: 'Found one thing, the second lookup is missing.', toolCalls: [call('3', 'lookup')], done: true },
    ], { maxRounds: 1 })

    await expect(run(executor)).resolves.toMatchObject({
      content: 'Found one thing, the second lookup is missing.', limitReached: 'tool-rounds', toolRounds: 1,
    })
    expect(lookup.execute).toHaveBeenCalledTimes(1)
    expect(requests[2]).toMatchObject({ toolChoice: { type: 'none' }, tools: [{ name: 'lookup' }] })
    expect(requests[2].messages.find((message) => message.toolCallId === '2')?.content).toContain('Not run')
    // The saved conversation has an answer for every call, so it can be replayed.
    const { messages } = buildConversationHistory({ db: dbHolder.current, conversationId: CHAT, mainAgentId: null, inlineAttachmentTextLimit: 1 })
    expect(messages.filter(({ role }) => role === 'tool')).toHaveLength(2)
  })

  test('keeps a reply cut off at the output limit and marks it', async () => {
    const usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15 }
    const { executor } = setup([[{ content: 'A long answer that', usage, done: false }, new IncompleteModelResponseError('length')]])

    const result = await run(executor)

    expect(result.content).toMatch(/^A long answer that\n\n\*\(This reply was cut off/)
    expect(result).toMatchObject({ limitReached: 'output', usage })
    expect(executor.interruptedReply()).toBeNull()
  })

  test('still fails when nothing was written or the reply was blocked', async () => {
    await expect(run(setup([new IncompleteModelResponseError('length')]).executor)).rejects.toThrow('incomplete (length)')
    await expect(run(setup([[{ content: 'Partly', done: false }, new IncompleteModelResponseError('content_filter')]]).executor))
      .rejects.toThrow('incomplete (content_filter)')
  })
})

test('runs a tool whose arguments arrive as an empty string', async () => {
  const { executor, lookup, requests } = setup([
    { toolCalls: [call('1', 'lookup', '')], done: true },
    { content: 'ok', done: true },
  ])

  await run(executor)

  expect(lookup.execute).toHaveBeenCalledTimes(1)
  expect(requests[1].messages.at(-1)).toMatchObject({ role: 'tool', content: 'found' })
})

test('replays reasoning between tool rounds and on the next turn', async () => {
  const { executor, requests } = setup([
    { toolCalls: [call('1', 'lookup')], reasoning: reasoning('look it up'), done: true },
    { content: 'answer', reasoning: reasoning('now answer'), done: true },
  ])

  const result = await run(executor)
  expect(requests[1].messages.find(({ role }) => role === 'assistant')?.reasoning).toEqual(reasoning('look it up'))

  persistAssistantTurn(dbHolder.current, vi.fn(), { conversationId: CHAT, content: result.content, reasoning: result.reasoning })
  const { messages } = buildConversationHistory({ db: dbHolder.current, conversationId: CHAT, mainAgentId: null, inlineAttachmentTextLimit: 1 })
  expect(messages.filter(({ role }) => role === 'assistant').map((message) => message.reasoning))
    .toEqual([reasoning('look it up'), reasoning('now answer')])
})
