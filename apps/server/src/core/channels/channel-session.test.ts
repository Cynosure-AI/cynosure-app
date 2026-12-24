import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { UserQuestion } from '@shared/types'
import { getEventBus } from '../telemetry/event-bus.js'
import { channelQuestionButtons, channelQuestionOutcome, describeChannelApproval, parseHITLActionId, resolveChannelHITL, subscribeChannelHITL, type ChannelHITLRequest, type ChannelSessionState } from './channel-session.js'

const request = (overrides: Partial<ChannelHITLRequest> = {}): ChannelHITLRequest => ({
    taskId: 'approval', conversationId: 'conversation', resolve: vi.fn(),
    toolCalls: [{ id: 'call', function: { name: 'file_write', arguments: JSON.stringify({ path: '/recipes/muffins.md', content: 'Private file contents' }) } }],
    ...overrides,
})

describe('channel approvals', () => {
    afterEach(() => getEventBus().removeAllListeners())

    test('shows actions and targets without exposing payloads', () => {
        const text = describeChannelApproval(request())
        expect(text).toContain('File write')
        expect(text).toContain('/recipes/muffins.md')
        expect(text).not.toContain('Private file contents')
    })

    test('shows a shell command with its stated purpose', () => {
        const text = describeChannelApproval(request({ toolCalls: [{ id: 'call', function: { name: 'shell_execute',
            arguments: JSON.stringify({ command: 'rm hello.txt', explanation: 'Delete the _old_ draft', cwd: '/tmp' }) } }] }))
        expect(text).toBe('• **Shell execute**\n   Delete the  old  draft\n```\nrm hello.txt\n```')
    })

    test('shows why the automatic review asks', () => {
        const text = describeChannelApproval(request({ toolCalls: [{ id: 'call', reviewReason: 'Deletes `hello.txt`, which you did not ask for',
            function: { name: 'shell_execute', arguments: JSON.stringify({ command: 'rm hello.txt', explanation: 'Clean up' }) } }] }))
        expect(text).toContain('rm hello.txt\n```\n⚠️ Deletes  hello.txt , which you did not ask for')
    })

    test('shows questions from MCP servers', () => {
        const ask = (elicitation: Record<string, unknown>) => describeChannelApproval(request({ toolCalls: [{ id: 'call',
            function: { name: 'mcp_question', arguments: '{}' }, elicitation: { serverName: 'Files', message: 'Connect?', ...elicitation } as never }] }))
        expect(ask({ mode: 'url', url: 'https://example.test/connect' })).toContain('https://example.test/connect')
        expect(ask({ mode: 'form' })).toContain('Reply to it in the Cynosure app')
    })

    describe('questions from the assistant', () => {
        const ask = (...questions: UserQuestion[]) => request({ toolCalls: [{ id: 'call', function: { name: 'ask_user', arguments: '{}' }, questions }] })
        const database = { question: 'Which database?', options: [{ label: 'Postgres', description: 'Scales *well*' }, { label: 'SQLite' }] }

        test('offers the options of one single-choice question as buttons', () => {
            const asked = ask(database)
            expect(describeChannelApproval(asked)).toBe('**Which database?**\n• Postgres — Scales  well \n• SQLite')
            const buttons = channelQuestionButtons(asked)!
            expect(buttons.map(button => button.label)).toEqual(['Postgres', 'SQLite', 'Skip'])
            expect(parseHITLActionId(buttons[1].id)).toEqual({ taskId: 'approval', approved: true, option: 1 })
            expect(parseHITLActionId(buttons[2].id)).toEqual({ taskId: 'approval', approved: false })
            expect(channelQuestionOutcome(buttons, buttons[1].id)).toBe('✓ SQLite')
            expect(channelQuestionOutcome(buttons, buttons[2].id)).toBe('⏭ Skipped')
            // Telegram refuses longer button data.
            expect(Buffer.byteLength(`hitl:${randomUUID()}:option-3`)).toBeLessThanOrEqual(64)
        })

        test('leaves everything else to a typed answer', () => {
            const labels = (asked: ChannelHITLRequest) => channelQuestionButtons(asked)?.map(button => button.label)
            expect(labels(ask({ ...database, multiSelect: true }))).toEqual(['Skip'])
            expect(labels(ask(database, { question: 'What name?' }))).toEqual(['Skip'])
            expect(labels(request())).toBeUndefined()
        })

        test('stays within the message limit of every platform', () => {
            const long = { question: 'q'.repeat(900), options: Array.from({ length: 4 }, () => ({ label: 'l'.repeat(300), description: 'd'.repeat(900) })) }
            expect(describeChannelApproval(ask(long, long, long, long)).length).toBeLessThan(1800)
            expect(channelQuestionButtons(ask(long))!.every(button => button.label.length <= 75)).toBe(true)
        })

        test('passes the tapped option on', () => {
            vi.spyOn(console, 'warn').mockImplementation(() => {})
            const resolve = vi.fn()
            resolveChannelHITL(vi.fn(), { conversationId: 'conversation', resolve }, 'approval', true, 'Test', undefined, 1)
            expect(resolve).toHaveBeenCalledWith({ approved: true, reason: undefined, content: { option: 1 } })
        })
    })

    test('handles malformed arguments, provider titles and large batches', () => {
        const calls = Array.from({ length: 9 }, (_, i) => ({ id: String(i),
            function: { name: 'some_tool', arguments: '{invalid' }, annotations: { title: 'Useful action' } }))
        const text = describeChannelApproval(request({ toolCalls: calls }))
        expect(text).toContain('Useful action')
        expect(text).toContain('3 more actions')
        expect(text).toContain('Review the full request in Cynosure')
    })

    function setup() {
        const queue: Array<() => Promise<void>> = []
        const state = {
            conversationTargets: new Map([['conversation', 'target']]),
            conversationSendQueue: new Map([['conversation', (fn: () => Promise<void>) => queue.push(fn)]]),
        } as unknown as ChannelSessionState<string>
        const send = vi.fn(async () => {})
        const settled = vi.fn(async () => {})
        const unsubscribe = subscribeChannelHITL(state, send, settled)
        return { queue, send, settled, unsubscribe, bus: getEventBus() }
    }

    test('retires buttons when answered elsewhere, and ignores other conversations', async () => {
        const { queue, send, settled, unsubscribe, bus } = setup()
        bus.emit('hitl:request', request({ conversationId: 'other' }))
        bus.emit('hitl:request', request())
        await queue[0]()
        expect(send).toHaveBeenCalledOnce()
        bus.emit('hitl:resolved', { taskId: 'approval' })
        expect(settled).toHaveBeenCalledWith('approval', false)
        unsubscribe()
        bus.emit('hitl:request', request())
        expect(queue).toHaveLength(1)
    })

    test('does not deliver an approval cancelled while queued', async () => {
        const { queue, send, settled, bus } = setup()
        bus.emit('hitl:request', request())
        bus.emit('hitl:cancel-request', { taskId: 'approval' })
        await queue[0]()
        expect(send).not.toHaveBeenCalled()
        expect(settled).toHaveBeenCalledWith('approval', true)
    })

    test('cancelling a conversation retires its pending approvals', async () => {
        const { queue, settled, bus } = setup()
        bus.emit('hitl:request', request())
        await queue[0]()
        bus.emit('hitl:clear-conversation', { conversationId: 'conversation' })
        expect(settled).toHaveBeenCalledWith('approval', true)
    })

    test('retires a prompt if the request ends while the platform is sending it', async () => {
        const { queue, send, settled, bus } = setup()
        let finishSend!: () => void
        send.mockImplementation(() => new Promise<void>(resolve => { finishSend = resolve }))
        bus.emit('hitl:request', request())
        const delivery = queue[0]()
        bus.emit('hitl:resolved', { taskId: 'approval' })
        finishSend()
        await delivery
        expect(settled).toHaveBeenCalledTimes(2)
    })
})
