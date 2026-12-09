import Fastify from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { closeDb } from '../db/database.js'

const executorRun = vi.hoisted(() => ({ signal: undefined as AbortSignal | undefined }))
vi.mock('../core/gateway/gateway.js', () => ({ getGateway: () => ({}) }))
vi.mock('../core/tools/tool-registry.js', () => ({ getToolRegistry: () => ({ hasKey: () => true }) }))
vi.mock('../core/agent/pre-execution/execution-planner.js', () => ({
  planExecution: vi.fn().mockResolvedValue({
    messages: [], tools: [], providerId: 'test-provider', responseProvider: 'test-provider', responseModel: 'test-model', evidence: [],
  }),
}))
// The turn runs until it is stopped.
vi.mock('../core/agent/agent-executor.js', () => ({
  MAIN_AGENT_MAX_ROUNDS: 10,
  AgentExecutor: class {
    lastStreamId?: string
    constructor(private config: { signal: AbortSignal }) {}
    interruptedReply() { return null }
    run() {
      executorRun.signal = this.config.signal
      return new Promise((_resolve, reject) => {
        this.config.signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true })
      })
    }
  },
}))

import { createCronJob, getActiveCronRuns, startCronScheduler, stopCronScheduler, triggerCronJobNow } from '../core/triggers/cron-scheduler.js'
import { listActiveExecutions } from '../core/chat/active-executions.js'
import { registerChatRoutes } from './chat.js'

let directory: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'cynosure-cron-stop-'))
  process.env.CYNOSURE_DATA_DIR = directory
})
afterEach(async () => {
  await stopCronScheduler()
  closeDb()
  delete process.env.CYNOSURE_DATA_DIR
  rmSync(directory, { recursive: true, force: true })
})

test('chat Stop stops the cron turn behind its conversation, and the run ends', async () => {
  const job = createCronJob({ agentId: '', schedule: '0 0 1 1 *', prompt: 'Run task',
    executionConfig: {
      providerId: 'test-provider', model: 'test-model', allowedTools: [], subAgents: [],
      memoryFolderIds: [], systemPrompt: '', thinkingEnabled: false, reasoningEffort: 'medium',
      autoToolRouting: false, autoMemory: false,
    } })
  startCronScheduler(() => undefined)
  triggerCronJobNow(job.id)
  await vi.waitFor(() => expect(executorRun.signal).toBeDefined())
  // The turn is listed like any other running turn.
  const [turn] = listActiveExecutions()
  expect(turn).toMatchObject({ origin: 'cron', conversationId: getActiveCronRuns()[0].conversationId })

  const app = Fastify()
  await app.register(async (instance) => registerChatRoutes(instance, () => undefined), { prefix: '/api/chat' })
  try {
    const response = await app.inject({ method: 'POST', url: '/api/chat/cancel',
      payload: { streamId: 'cron-round-stream', conversationId: turn.conversationId } })
    expect(response.statusCode).toBe(200)
    expect(executorRun.signal?.aborted).toBe(true)
    await vi.waitFor(() => expect(getActiveCronRuns()).toHaveLength(0))
    expect(listActiveExecutions()).toEqual([])
  } finally {
    await app.close()
  }
})
