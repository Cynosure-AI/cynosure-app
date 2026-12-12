import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { vi } from 'vitest'
import { getEventBus } from '../telemetry/event-bus.js'

const dbHolder = vi.hoisted(() => ({ current: null as unknown as Database.Database }))
vi.mock('../../db/database.js', () => ({
  getDb: () => dbHolder.current,
}))

import {
  applyTodoUpdate,
  buildPlanningStateContext,
  closePlanningRun,
  createPlanningRun,
  getLatestPlanningState,
  getPlanningState,
  interruptPlanningRun,
  resumeOrCreatePlanningRun,
  startGoalPlanningRun,
} from './planning-state.js'
import { parseGoalObjective } from '../tools/builtin/planning-tools.js'

describe('visible planning state', () => {
  beforeEach(() => {
    dbHolder.current = new Database(':memory:')
    dbHolder.current.exec(`
      CREATE TABLE run_plans (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'running',
        objective TEXT NOT NULL DEFAULT '',
        items_json TEXT NOT NULL DEFAULT '[]',
        current_item_id TEXT,
        result_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER
      )
    `)
  })

  afterEach(() => {
    getEventBus().removeAllListeners()
    dbHolder.current.close()
  })

  test('creates, writes, advances, and completes a planning run', () => {
    const updates: unknown[] = []
    getEventBus().on('planning:state-updated', (state) => updates.push(state))
    const run = createPlanningRun('conversation', '  Ship the release  ')

    expect(run.objective).toBe('Ship the release')
    expect(applyTodoUpdate(run.runId, {
      tasks: [
        { title: 'Build artifacts', status: 'pending' },
        { title: 'Publish release', status: 'pending' },
      ],
    }).success).toBe(true)
    expect(getPlanningState(run.runId)?.items.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: '01', status: 'in_progress' },
      { id: '02', status: 'pending' },
    ])

    expect(applyTodoUpdate(run.runId, { tasks: [
      { title: 'Build artifacts', status: 'completed', note: 'built' },
      { title: 'Publish release', status: 'in_progress' },
    ] }).success).toBe(true)
    expect(getPlanningState(run.runId)?.items.map(({ status }) => status)).toEqual(['completed', 'in_progress'])
    expect(applyTodoUpdate(run.runId, { tasks: [
      { title: 'Build artifacts', status: 'completed' },
      { title: 'Publish release', status: 'completed' },
    ] }).success).toBe(true)

    const completed = closePlanningRun(run.runId, 'completed', { summary: 'released' })
    expect(completed).toMatchObject({ status: 'completed', result: { summary: 'released' } })
    expect(completed?.completedAt).toEqual(expect.any(Number))
    expect(updates.length).toBeGreaterThanOrEqual(4)
  })

  test('keeps a run open when completion is requested with pending work', () => {
    const run = createPlanningRun('conversation', 'Do both steps')
    applyTodoUpdate(run.runId, {
      tasks: [
        { title: 'First', status: 'in_progress' },
        { title: 'Second', status: 'pending' },
      ],
    })

    const state = closePlanningRun(run.runId, 'completed', { summary: 'premature' })

    expect(state?.status).toBe('running')
    expect(state?.completedAt).toBeUndefined()
  })

  test('records interruption and tool failure on the active task', () => {
    const run = createPlanningRun('conversation', 'Investigate failure')
    applyTodoUpdate(run.runId, { tasks: [{ title: 'Inspect logs' }, { title: 'Apply fix' }] })

    const interrupted = interruptPlanningRun(run.runId, { error: 'User stopped the run' })
    expect(interrupted?.items[0]).toMatchObject({
      status: 'in_progress',
      note: 'User stopped the run',
    })
    expect(applyTodoUpdate(run.runId, { tasks: [
      { title: 'Inspect logs', status: 'blocked', note: 'Logs unavailable' },
      { title: 'Apply fix', status: 'in_progress' },
    ] }).success).toBe(true)
    expect(getPlanningState(run.runId)?.items.map(({ status }) => status)).toEqual(['blocked', 'in_progress'])
    expect(getPlanningState(run.runId)?.items[0].note).toBe('Logs unavailable')
  })

  test('replaces the full list, ignores extra fields, and exposes planning context', () => {
    const run = createPlanningRun('conversation', 'Plan')

    expect(applyTodoUpdate(run.runId, { tasks: [{ title: 'First task' }, { title: 'Second task' }] }).success).toBe(true)
    expect(getPlanningState(run.runId)?.items.map(({ status }) => status)).toEqual(['in_progress', 'pending'])
    expect(applyTodoUpdate(run.runId, {
      op: 'set', taskId: '01', tasks: [{ title: 'First task', status: 'completed' }, { title: 'Second task', status: 'in_progress' }],
    }).success).toBe(true)
    expect(getPlanningState(run.runId)?.items.map(({ status }) => status)).toEqual(['completed', 'in_progress'])

    const state = getPlanningState(run.runId)!
    expect(buildPlanningStateContext(state)).toContain('id=02; status=in_progress; title=Second task')
    expect(buildPlanningStateContext({ ...state, items: [] })).toBeNull()

    expect(applyTodoUpdate(run.runId, { tasks: [{ title: '   ' }] })).toEqual({
      success: false,
      output: 'At least one task with a title is required.',
    })
    expect(applyTodoUpdate(run.runId, { tasks: [{ title: 'New task', status: 'not-a-status' }] })).toEqual({
      success: false,
      output: 'Invalid task status "not-a-status".',
    })
    expect(applyTodoUpdate(run.runId, {})).toEqual({ success: false, output: '`tasks` must be an array.' })
  })

  test('drops untitled tasks, renumbers ids, updates the objective, and clears the list', () => {
    const run = createPlanningRun('conversation', 'Edit the plan')
    applyTodoUpdate(run.runId, {
      objective: 'Edited objective',
      tasks: [{ title: 'First' }, { title: ' ' }, { title: 'Second' }],
    })
    expect(getPlanningState(run.runId)).toMatchObject({
      objective: 'Edited objective',
      items: [
        { id: '01', title: 'First', status: 'in_progress' },
        { id: '02', title: 'Second', status: 'pending' },
      ],
    })

    expect(applyTodoUpdate(run.runId, { tasks: [] }).success).toBe(true)
    expect(getPlanningState(run.runId)).toMatchObject({ items: [], currentTaskId: undefined })
  })

  test('deletes an empty run on close and skips corrupt persisted rows', () => {
    const empty = createPlanningRun('conversation', 'Empty')
    expect(closePlanningRun(empty.runId, 'cancelled')).toBeNull()
    expect(getPlanningState(empty.runId)).toBeNull()

    dbHolder.current.prepare(
      'INSERT INTO run_plans VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run('corrupt', 'other', 'running', '', '{broken', null, null, 1, 1, null)
    expect(getLatestPlanningState('other')).toBeNull()
    const replacement = resumeOrCreatePlanningRun('other', 'Recovered')
    expect(replacement.objective).toBe('Recovered')
  })

  test('leaves no empty run behind when a turn stops or ends abruptly', () => {
    const count = () => (dbHolder.current.prepare('SELECT COUNT(*) AS n FROM run_plans').get() as { n: number }).n
    const stopped = createPlanningRun('conversation-empty', 'Stopped')
    expect(interruptPlanningRun(stopped.runId)).toBeNull()
    expect(count()).toBe(0)

    const leftover = createPlanningRun('conversation-empty', 'Crashed')
    const next = resumeOrCreatePlanningRun('conversation-empty', 'Next')
    expect(next.runId).not.toBe(leftover.runId)
    expect(count()).toBe(1)
  })

  test('a goal replaces the running plan with a fresh one', () => {
    const previous = createPlanningRun('conversation', 'Old work')
    applyTodoUpdate(previous.runId, { tasks: [{ title: 'Old task', status: 'in_progress' }] })

    const goal = startGoalPlanningRun('conversation', 'New goal')

    expect(goal.runId).not.toBe(previous.runId)
    expect(goal.items).toEqual([])
    expect(getPlanningState(previous.runId)).toMatchObject({ status: 'cancelled', items: [{ status: 'cancelled' }] })
    expect(getLatestPlanningState('conversation')?.runId).toBe(goal.runId)
  })

  test('blocked and cancelled tasks need a note when one is required', () => {
    const run = createPlanningRun('conversation', 'Goal')

    const rejected = applyTodoUpdate(run.runId, { tasks: [{ title: 'Hard part', status: 'cancelled' }] }, { requireCloseNote: true })
    expect(rejected).toMatchObject({ success: false })
    expect(rejected.output).toContain('Hard part')
    expect(getPlanningState(run.runId)?.items).toEqual([])

    expect(applyTodoUpdate(run.runId, {
      tasks: [{ title: 'Hard part', status: 'blocked', note: 'Needs an API key.' }],
    }, { requireCloseNote: true }).success).toBe(true)
    expect(applyTodoUpdate(run.runId, { tasks: [{ title: 'Other', status: 'cancelled' }] }).success).toBe(true)
  })

  test('reads the objective of a /goal message', () => {
    expect(parseGoalObjective('/goal  Fix the failing tests ')).toBe('Fix the failing tests')
    expect(parseGoalObjective('/GOAL ship it\nthen tag it')).toBe('ship it\nthen tag it')
    expect(parseGoalObjective('/goal')).toBeNull()
    expect(parseGoalObjective('/goals are nice')).toBeNull()
    expect(parseGoalObjective('my /goal is x')).toBeNull()
  })
})
