import { beforeEach, describe, expect, test, vi } from 'vitest'

const { approvalRows, sessionRows } = vi.hoisted(() => ({
  approvalRows: new Map<string, number>(),
  sessionRows: new Set<string>(), // `${conversationId}:${toolName}`
}))

vi.mock('../../db/database.js', () => ({
  getDb: () => ({
    prepare: (sql: string) => ({
      get: (toolName: string) => approvalRows.has(toolName)
        ? { auto_approve: approvalRows.get(toolName) }
        : undefined,
      all: (conversationId: string) => [...sessionRows]
        .filter((key) => key.startsWith(`${conversationId}:`))
        .map((key) => ({ tool_name: key.slice(conversationId.length + 1) })),
      run: (...args: unknown[]) => {
        if (sql.startsWith('DELETE FROM tool_approvals')) approvalRows.delete(args[0] as string)
        if (sql.includes('INTO session_tool_approvals')) sessionRows.add(`${args[0]}:${args[1]}`)
        if (sql.startsWith('DELETE FROM session_tool_approvals')) sessionRows.delete(`${args[0]}:${args[1]}`)
      },
    }),
    transaction: (callback: () => void) => callback,
  }),
}))

const { permissionModes } = vi.hoisted(() => ({
  permissionModes: new Map<string, 'read-only' | 'ask' | 'auto' | 'full'>(),
}))

vi.mock('../chat/permission-mode.js', () => ({
  getPermissionMode: (conversationId?: string) => (conversationId && permissionModes.get(conversationId)) || 'ask',
}))

import { HITLGate } from './hitl-gate.js'
import { getEventBus } from '../telemetry/event-bus.js'

describe('HITLGate annotation defaults', () => {
  beforeEach(() => approvalRows.clear())

  test('auto-approves a consistently declared read-only tool by default', () => {
    const gate = new HITLGate()

    expect(gate.isAutoApproved('mcp_read', { readOnlyHint: true })).toBe(true)
  })

  test('requires approval by default for writes and tools without hints', () => {
    const gate = new HITLGate()

    expect(gate.isAutoApproved('mcp_unknown')).toBe(false)
    expect(gate.isAutoApproved('mcp_write', { readOnlyHint: false, destructiveHint: false })).toBe(false)
    expect(gate.isAutoApproved('mcp_destructive', { readOnlyHint: false, destructiveHint: true })).toBe(false)
  })

  test('lets an explicit user choice override the annotation default', () => {
    const gate = new HITLGate()
    approvalRows.set('mcp_read', 0)
    approvalRows.set('mcp_write', 1)

    expect(gate.isAutoApproved('mcp_read', { readOnlyHint: true })).toBe(false)
    expect(gate.isAutoApproved('mcp_write', { readOnlyHint: false, destructiveHint: true })).toBe(true)
  })

  test('restores annotation defaults by removing explicit choices', () => {
    const gate = new HITLGate()
    approvalRows.set('mcp_read', 0)
    approvalRows.set('mcp_write', 1)

    gate.resetAutoApproveBulk(['mcp_read', 'mcp_write', 'mcp_read'])

    expect(gate.isAutoApproved('mcp_read', { readOnlyHint: true })).toBe(true)
    expect(gate.isAutoApproved('mcp_write', { readOnlyHint: false })).toBe(false)
  })

  test('includes behavior annotations in approval requests', async () => {
    const gate = new HITLGate()
    const annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
    const events: Array<Record<string, unknown>> = []
    const unsubscribe = getEventBus().on('hitl:request', (event) => {
      const request = event as Record<string, unknown> & { resolve: (result: { approved: boolean }) => void }
      events.push(request)
      request.resolve({ approved: true })
    })

    try {
      await gate.requestApproval('task', [{
        id: 'call',
        type: 'function',
        function: { name: 'remove_item', arguments: '{}' },
      }], undefined, undefined, [{
        name: 'remove_item',
        description: 'Remove an item',
        parameters: { type: 'object' },
        timeout: 1_000,
        annotations,
        execute: async () => ({ success: true, output: 'removed' }),
      }])
    } finally {
      unsubscribe()
    }

    expect(events[0].toolCalls).toEqual([expect.objectContaining({ annotations })])
  })
})

describe('HITLGate permission mode', () => {
  const call = (name: string) => ({ id: `call-${name}`, type: 'function' as const, function: { name, arguments: '{}' } })

  beforeEach(() => {
    approvalRows.clear()
    permissionModes.clear()
  })

  test('full access runs every tool in that conversation without asking', async () => {
    const gate = new HITLGate()
    permissionModes.set('conv-1', 'full')

    await expect(gate.requestApproval('task-1', [call('shell')], undefined, 'conv-1')).resolves.toEqual({ approved: true })
  })

  test('read only refuses tools that are not declared read-only, without asking', async () => {
    const gate = new HITLGate()
    permissionModes.set('conv-1', 'read-only')
    const tools = [
      { name: 'mcp_read', description: '', parameters: {}, timeout: 1_000, execute: async () => ({ success: true, output: '' }), annotations: { readOnlyHint: true } },
      { name: 'shell', description: '', parameters: {}, timeout: 1_000, execute: async () => ({ success: true, output: '' }), annotations: { readOnlyHint: false, destructiveHint: true } },
    ]

    await expect(gate.requestApproval('task-1', [call('mcp_read')], undefined, 'conv-1', tools)).resolves.toEqual({ approved: true })
    const result = await gate.requestApproval('task-2', [call('mcp_read'), call('shell')], undefined, 'conv-1', tools)
    expect(result.approved).toBe(false)
    expect(result.reason).toContain('blocked: shell')
  })

  test('read only still lets the agent keep the project brief and task board current', async () => {
    const gate = new HITLGate()
    permissionModes.set('conv-1', 'read-only')

    await expect(gate.requestApproval('task-1', [call('project_brief_update'), call('project_task_create')], undefined, 'conv-1'))
      .resolves.toEqual({ approved: true })
  })

  test('read only blocks memory creation without requesting approval', async () => {
    const gate = new HITLGate()
    permissionModes.set('conv-1', 'read-only')
    const request = vi.fn()
    const unsubscribe = getEventBus().on('hitl:request', request)

    try {
      await expect(gate.requestApproval('task-1', [call('memory_create')], undefined, 'conv-1'))
        .resolves.toEqual({ approved: false, denied: true, refusals: [{ callId: 'call-memory_create', by: 'permission-mode' }], reason: expect.stringContaining('blocked: memory_create') })
      expect(request).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  const tool = (name: string, annotations?: Record<string, boolean>, namespaceId?: string) => ({ name, namespaceId, originalName: name, description: '', parameters: {}, timeout: 1_000, execute: async () => ({ success: true, output: '' }), annotations })
  const tools = [
    tool('mcp_note', { readOnlyHint: false, destructiveHint: false, openWorldHint: false }),
    tool('mcp_mail', { readOnlyHint: false, destructiveHint: false, openWorldHint: true }),
    tool('mcp_drop', { readOnlyHint: false, destructiveHint: true }),
    tool('mcp_unknown'),
    tool('manage_mcp', { readOnlyHint: false, destructiveHint: true }),
    tool('shell_execute', { readOnlyHint: false, destructiveHint: true }, 'builtin:shell'),
  ]
  const shellCall = (command: string) => ({ ...call('shell_execute'), function: { name: 'shell_execute', arguments: JSON.stringify({ command, explanation: 'x' }) } })
  type Asked = { function: { name: string }; reviewReason?: string }

  async function collectAsked(run: () => Promise<unknown>): Promise<Asked[]> {
    const asked: Asked[] = []
    const unsubscribe = getEventBus().on('hitl:request', (event) => {
      const request = event as { toolCalls: Asked[]; resolve: (result: { approved: boolean }) => void }
      asked.push(...request.toolCalls)
      request.resolve({ approved: true })
    })
    try { await run() } finally { unsubscribe() }
    return asked
  }
  const names = (asked: Asked[]) => asked.map((toolCall) => toolCall.function.name)

  test('ask asks for every change and never calls the reviewer', async () => {
    const gate = new HITLGate()
    const review = vi.fn()
    const asked = await collectAsked(() => gate.requestApproval('task', [call('mcp_note'), call('mcp_mail')], undefined, 'conv-1', tools, { review }))
    expect(names(asked)).toEqual(['mcp_note', 'mcp_mail'])
    expect(review).not.toHaveBeenCalled()
  })

  test('auto runs local changes, has the rest reviewed and asks only for what the reviewer does not allow', async () => {
    const gate = new HITLGate()
    permissionModes.set('conv-1', 'auto')
    const review = vi.fn(async (calls: Array<{ id: string; name: string }>) => new Map(calls.map(({ id, name }) =>
      [id, name === 'mcp_drop' ? { allow: false, reason: 'Drops the users table' } : { allow: true, reason: '' }])))
    const asked = await collectAsked(() => gate.requestApproval('task', [call('mcp_note'), call('mcp_mail'), call('mcp_drop'), shellCall('npm test')], undefined, 'conv-1', tools, { review }))
    expect(review.mock.calls[0][0].map(({ name }) => name)).toEqual(['mcp_mail', 'mcp_drop', 'shell_execute'])
    expect(asked).toEqual([expect.objectContaining({ function: expect.objectContaining({ name: 'mcp_drop' }), reviewReason: 'Drops the users table' })])
  })

  test('auto does not spend a review on read-only commands', async () => {
    const gate = new HITLGate()
    permissionModes.set('conv-1', 'auto')
    const review = vi.fn()
    expect(await collectAsked(() => gate.requestApproval('task', [shellCall('git status')], undefined, 'conv-1', tools, { review }))).toEqual([])
    expect(review).not.toHaveBeenCalled()
  })

  test('auto leaves tools set to Ask and new MCP servers to the user', async () => {
    const gate = new HITLGate()
    permissionModes.set('conv-1', 'auto')
    approvalRows.set('mcp_note', 0)
    approvalRows.set('mcp_mail', 0)
    const review = vi.fn()
    const asked = await collectAsked(() => gate.requestApproval('task', [call('mcp_note'), call('mcp_mail'), call('manage_mcp')], undefined, 'conv-1', tools, { review }))
    expect(names(asked)).toEqual(['mcp_note', 'mcp_mail', 'manage_mcp'])
    expect(review).not.toHaveBeenCalled()
  })

  test('auto asks without a reviewer, or when it has no verdict', async () => {
    const gate = new HITLGate()
    permissionModes.set('conv-1', 'auto')
    expect(names(await collectAsked(() => gate.requestApproval('task-1', [call('mcp_drop')], undefined, 'conv-1', tools)))).toEqual(['mcp_drop'])
    expect(names(await collectAsked(() => gate.requestApproval('task-2', [call('mcp_drop')], undefined, 'conv-1', tools, { review: async () => new Map() })))).toEqual(['mcp_drop'])
  })

  test('an agent that approves its own tools is still held to Read Only', async () => {
    const gate = new HITLGate()
    const options = { autoApprove: true }
    await expect(gate.requestApproval('task-1', [call('mcp_drop')], undefined, 'conv-1', tools, options)).resolves.toEqual({ approved: true })
    permissionModes.set('conv-1', 'read-only')
    await expect(gate.requestApproval('task-2', [shellCall('git log')], undefined, 'conv-1', tools, options)).resolves.toEqual({ approved: true })
    await expect(gate.requestApproval('task-3', [shellCall('npm test')], undefined, 'conv-1', tools, options))
      .resolves.toMatchObject({ approved: false, reason: expect.stringContaining('`npm` is not on the read-only list') })
  })

  test.each(['memory_create', 'memory_patch', 'memory_move', 'memory_delete', 'memory_folder'])('read only blocks %s even with saved approval', async (name) => {
    const gate = new HITLGate()
    permissionModes.set('conv-1', 'read-only')
    approvalRows.set(name, 1)

    await expect(gate.requestApproval('task-1', [call(name)], undefined, 'conv-1'))
      .resolves.toEqual({ approved: false, denied: true, refusals: [{ callId: `call-${name}`, by: 'permission-mode' }], reason: expect.stringContaining(`blocked: ${name}`) })
  })
})
