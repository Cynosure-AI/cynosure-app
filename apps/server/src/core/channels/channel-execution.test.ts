import { afterEach, describe, expect, test } from 'vitest'
import { getEventBus } from '../telemetry/event-bus.js'
import { cancelExecutionsWhere, listActiveExecutions, RUN_STATE_EVENT, unregisterActiveExecution } from '../chat/active-executions.js'
import { beginChannelExecution } from './channel-execution.js'

describe('channel execution lifecycle', () => {
    afterEach(() => {
        for (const execution of listActiveExecutions()) unregisterActiveExecution(execution.id)
        getEventBus().removeAllListeners()
    })

    test('registers with the shared registry and announces the run to every client', () => {
        const announced: unknown[] = []
        getEventBus().on(RUN_STATE_EVENT, (data) => announced.push(data))

        const started = beginChannelExecution({ channelId: 'provider', agentId: 'agent', model: 'model', conversationId: 'conversation' })

        expect(listActiveExecutions()).toEqual([expect.objectContaining({
            id: started.streamId, origin: 'channel', channelId: 'provider', conversationId: 'conversation',
        })])
        unregisterActiveExecution(started.streamId)
        expect(announced).toEqual([
            { conversationId: 'conversation', agentId: 'agent', running: true },
            { conversationId: 'conversation', agentId: 'agent', running: false },
        ])
    })

    test('stopping a channel stops only its own turns', () => {
        const mine = beginChannelExecution({ channelId: 'provider', agentId: null, model: null, conversationId: 'a' })
        const other = beginChannelExecution({ channelId: 'other', agentId: null, model: null, conversationId: 'b' })

        expect(cancelExecutionsWhere((execution) => execution.channelId === 'provider')).toBe(1)
        expect(mine.controller.signal.aborted).toBe(true)
        expect(other.controller.signal.aborted).toBe(false)
    })
})
