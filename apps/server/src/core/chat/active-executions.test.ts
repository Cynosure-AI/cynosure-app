import { afterEach, describe, expect, test, vi } from 'vitest'

const planningMocks = vi.hoisted(() => ({ interrupt: vi.fn() }))
vi.mock('../agent/planning-state.js', () => ({
    interruptPlanningRun: planningMocks.interrupt,
}))

import { getEventBus } from '../telemetry/event-bus.js'
import {
    RUN_STATE_EVENT,
    cancelExecution,
    cancelExecutionsByConversation,
    listActiveExecutions,
    registerActiveExecution,
    unregisterActiveExecution,
    updateActiveExecution,
} from './active-executions.js'

describe('active chat execution lifecycle', () => {
    afterEach(() => {
        for (const execution of listActiveExecutions()) unregisterActiveExecution(execution.id)
        getEventBus().removeAllListeners()
        vi.clearAllMocks()
    })

    test('registers, updates, and unregisters execution metadata', () => {
        registerActiveExecution({
            origin: 'chat', id: 'execution', conversationId: 'conversation', agentId: null, model: null, startedAt: 10,
        }, new AbortController())
        updateActiveExecution('execution', { model: 'model', planningRunId: 'plan' })
        updateActiveExecution('missing', { model: 'ignored' })

        expect(listActiveExecutions()).toEqual([expect.objectContaining({
            id: 'execution', model: 'model', planningRunId: 'plan',
        })])
        unregisterActiveExecution('execution')
        expect(listActiveExecutions()).toEqual([])
    })

    test('cancels the controller and interrupts its visible planning run', () => {
        const controller = new AbortController()
        registerActiveExecution({
            origin: 'chat', id: 'execution', conversationId: 'conversation', agentId: null,
            model: 'model', planningRunId: 'plan', startedAt: 10,
        }, controller)

        expect(cancelExecution('execution')).toBe(true)
        expect(controller.signal.aborted).toBe(true)
        expect(planningMocks.interrupt).toHaveBeenCalledWith('plan', { error: 'Interrupted before completion.' })
        expect(listActiveExecutions()).toEqual([])
        expect(cancelExecution('execution')).toBe(true)
        unregisterActiveExecution('execution')
    })

    test('finds a running execution by conversation', () => {
        const controller = new AbortController()
        const secondController = new AbortController()
        registerActiveExecution({
            origin: 'chat', id: 'execution', conversationId: 'conversation', agentId: null, model: null, startedAt: 10,
        }, controller)
        registerActiveExecution({
            origin: 'chat', id: 'execution-2', conversationId: 'conversation', agentId: null, model: null, startedAt: 11,
        }, secondController)

        expect(cancelExecutionsByConversation('conversation')).toBe(true)
        expect(controller.signal.aborted).toBe(true)
        expect(secondController.signal.aborted).toBe(true)
        expect(listActiveExecutions()).toEqual([])
        expect(cancelExecutionsByConversation('missing')).toBe(false)
        unregisterActiveExecution('execution')
        unregisterActiveExecution('execution-2')
    })

    test("a stop also ends the turn's open approvals, whatever started it", () => {
        const cleared: string[] = []
        getEventBus().on('hitl:clear-conversation', (data) => cleared.push((data as { conversationId: string }).conversationId))
        registerActiveExecution({
            origin: 'channel', channelId: 'telegram', id: 'channel-turn', conversationId: 'channel-chat', agentId: null, model: null, startedAt: 1,
        }, new AbortController())

        expect(cancelExecution('channel-turn')).toBe(true)
        expect(cleared).toEqual(['channel-chat'])
        unregisterActiveExecution('channel-turn')
    })

    test('announces runs to every client only when a channel or schedule started them', () => {
        const announced: unknown[] = []
        getEventBus().on(RUN_STATE_EVENT, (data) => announced.push(data))
        registerActiveExecution({ origin: 'chat', id: 'chat-turn', conversationId: 'web', agentId: null, model: null, startedAt: 1 }, new AbortController())
        registerActiveExecution({ origin: 'cron', id: 'cron-turn', conversationId: 'cron', agentId: 'agent', model: null, startedAt: 1 }, new AbortController())
        unregisterActiveExecution('chat-turn')
        unregisterActiveExecution('cron-turn')

        expect(announced).toEqual([
            { conversationId: 'cron', agentId: 'agent', running: true },
            { conversationId: 'cron', agentId: 'agent', running: false },
        ])
    })
})
