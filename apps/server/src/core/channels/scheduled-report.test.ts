import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { closeDb, getDb } from '../../db/database.js'

const runTriggerExecution = vi.hoisted(() => vi.fn())
vi.mock('../triggers/trigger-runner.js', () => ({ runTriggerExecution }))
vi.mock('../agent/post-execution.js', async (importOriginal) => ({
    ...await importOriginal<typeof import('../agent/post-execution.js')>(),
    generateTitle: vi.fn(async () => undefined),
}))

import { createAgent } from '../agents/agent-store.js'
import { CYNO_AGENT_ID } from '../agent/execution-preset.js'
import { registerActiveExecution, unregisterActiveExecution } from '../chat/active-executions.js'
import { getGateway } from '../gateway/gateway.js'
import { OpenRouterProvider } from '../gateway/providers/openrouter.provider.js'
import { saveChatRunSettings } from '../chat/chat-run-settings.js'
import { saveConversationSearchConfig } from '../chat/conversation-search-settings.js'
import { buildConversationHistory } from '../chat/message-history.js'
import { saveCynoProfile } from '../cyno/cyno-profile.js'
import { resolveChannelTarget } from '../triggers/channel-target-resolver.js'
import { createCronJob, getActiveCronRuns, startCronScheduler, stopCronScheduler, triggerCronJobNow } from '../triggers/cron-scheduler.js'
import { findDeliveryConversation } from './channel-delivery.js'
import { getChannelManager } from './channel-manager.js'
import { archiveChannelConversation, findHomeConversation, isTargetBusy, resolveHomeConversation, withTargetLock, type ChannelSessionState } from './channel-session.js'

const manager = getChannelManager()
const providers = (manager as unknown as { providers: Map<string, unknown> }).providers
const MINUTE = 60_000

let directory: string
let session: ChannelSessionState<string>
let sent: string[]
beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'cynosure-report-'))
    vi.stubEnv('CYNOSURE_DATA_DIR', directory)
    runTriggerExecution.mockReset()
    getDb().prepare("INSERT INTO channels (id, name, type, agent_id, config_json, enabled, created_at, updated_at) VALUES ('ch', 'Chat', 'discord', '', '{}', 1, 1, 1)").run()
    getDb().prepare("INSERT INTO conversations (id, title, origin, created_at, updated_at) VALUES ('run', 'Briefing', 'cron', 1, 1)").run()
    addMessage('run-answer', 'run', 'assistant', 'Full text', 1)
    sent = []
    useSession(CYNO_AGENT_ID)
})
afterEach(async () => {
    vi.useRealTimers()
    await manager.stopAll()
    closeDb()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
})

function useSession(agentId: string): void {
    session = {
        channelType: 'discord', channelId: 'ch', agentId, broadcast: vi.fn(), allowedAgentIds: [],
        agentOverride: new Map(), lastUsedAgent: new Map(), conversationTargets: new Map(), targetLocks: new Map(),
        pendingAttachments: new Map(), activeTurns: new Map(), conversationSendQueue: new Map(), sessionIdleMs: 0,
    }
    providers.set('ch', {
        stop: async () => {},
        sendNotification: async (_target: string, text: string) => [String(sent.push(text))],
        homeConversation: (target: string, create: boolean) =>
            create ? resolveHomeConversation(session, target) : findHomeConversation(session, target),
        isBusy: (target: string) => isTargetBusy(session, target),
    })
}

function addMessage(id: string, conversationId: string, role: string, content: string, createdAt: number, extra: { toolCalls?: unknown; toolCallId?: string } = {}): void {
    getDb().prepare('INSERT INTO messages (id, conversation_id, role, content, content_blocks_json, tool_calls_json, tool_call_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, conversationId, role, content, JSON.stringify([{ type: 'text', text: content }]),
            extra.toolCalls ? JSON.stringify(extra.toolCalls) : null, extra.toolCallId ?? null, createdAt)
}

function saved(conversationId: string): string[] {
    return (getDb().prepare("SELECT content FROM messages WHERE conversation_id = ? AND role = 'assistant' ORDER BY created_at, rowid")
        .all(conversationId) as { content: string }[]).map((row) => row.content)
}

/** Occupy the target like a running turn; returns how to end it. */
function startTurn(): () => Promise<void> {
    let end!: () => void
    const turn = withTargetLock(session, 'room', () => new Promise<void>((resolve) => { end = resolve }))
    return async () => { await vi.advanceTimersByTimeAsync(0); end(); await turn }
}

const report = (body = 'News') => ({ name: 'Briefing', body, sourceConversationId: 'run' })
const LONG = `${'Headline about something. '.repeat(60)}The very last point.`

describe('timing of scheduled reports', () => {
    test('an idle chat gets the report at once, with a note that is not the assistant\'s own answer', async () => {
        const home = resolveHomeConversation(session, 'room').conversationId
        manager.deliverReport('ch', 'room', report())

        await vi.waitFor(() => expect(saved(home)).toHaveLength(1))
        expect(sent).toEqual(['⏰ **Briefing**\n\nNews'])
        expect(saved(home)[0]).toContain('separate from this conversation\n\n> News\n\n[Open the scheduled run](/chat/run)')
        expect(findDeliveryConversation('ch', 'room', '1')).toBe('run')
    })

    test('a report waits for the running answer', async () => {
        vi.useFakeTimers()
        const home = resolveHomeConversation(session, 'room').conversationId
        const endTurn = startTurn()
        manager.deliverReport('ch', 'room', report())
        await vi.advanceTimersByTimeAsync(MINUTE)
        expect(sent).toEqual([])

        await endTurn()
        await vi.advanceTimersByTimeAsync(2_000)
        expect(sent).toHaveLength(1)
        expect(saved(home)).toHaveLength(1)
    })

    test('a turn started in the app counts as well', async () => {
        vi.useFakeTimers()
        const home = resolveHomeConversation(session, 'room').conversationId
        registerActiveExecution({ id: 'web', origin: 'chat', agentId: null, conversationId: home, model: null, startedAt: 0 }, new AbortController())
        manager.deliverReport('ch', 'room', report())
        await vi.advanceTimersByTimeAsync(5_000)
        expect(sent).toEqual([])

        unregisterActiveExecution('web')
        await vi.advanceTimersByTimeAsync(2_000)
        expect(sent).toHaveLength(1)
    })

    test('a turn that stays open does not block the report for good, and the note never splits its tool round', async () => {
        vi.useFakeTimers()
        const home = resolveHomeConversation(session, 'room').conversationId
        const now = Date.now()
        addMessage('q', home, 'user', 'Deploy', now)
        addMessage('call', home, 'assistant', '', now + 1, { toolCalls: [{ id: 'c1', type: 'function', function: { name: 'x', arguments: '{}' } }] })
        const endTurn = startTurn()
        manager.deliverReport('ch', 'room', report())
        await vi.advanceTimersByTimeAsync(11 * MINUTE)
        expect(sent).toHaveLength(1)
        // Answerable right away, although the note has to wait.
        expect(findDeliveryConversation('ch', 'room', '1')).toBe('run')
        expect(saved(home).join()).not.toContain('Briefing')

        addMessage('result', home, 'tool', 'Deployed', Date.now(), { toolCallId: 'c1' })
        await endTurn()
        await vi.advanceTimersByTimeAsync(2_000)
        const { messages } = buildConversationHistory({ db: getDb(), conversationId: home, mainAgentId: null, inlineAttachmentTextLimit: 1000 })
        expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'tool', 'assistant'])
        expect(messages[2].content).toBe('Deployed')
    })

    test('other notifications are sent at once, but saved to a busy chat only afterwards', async () => {
        vi.useFakeTimers()
        const home = resolveHomeConversation(session, 'room').conversationId
        const endTurn = startTurn()
        await expect(manager.deliver('ch', 'room', 'Heads up', { sourceConversationId: 'run' })).resolves.toBe(true)
        expect(sent).toEqual(['Heads up'])
        expect(saved(home)).toEqual([])

        await endTurn()
        await vi.advanceTimersByTimeAsync(2_000)
        expect(saved(home)).toEqual(['Heads up'])
    })

    test('shutdown sends a held report instead of waiting for the turn', async () => {
        vi.useFakeTimers()
        resolveHomeConversation(session, 'room')
        const endTurn = startTurn()
        manager.deliverReport('ch', 'room', report())
        const stopped = manager.stopAll()
        await vi.advanceTimersByTimeAsync(1_000)
        await stopped
        expect(sent).toHaveLength(1)
        await endTurn()
    })
})

describe('the note about a report', () => {
    beforeEach(() => {
        saveConversationSearchConfig({ enabled: true })
        saveCynoProfile({ autoMemory: true, memoryFolders: null })
    })

    async function noteFor(body: string): Promise<string> {
        const home = resolveHomeConversation(session, 'room').conversationId
        manager.deliverReport('ch', 'room', report(body))
        await vi.waitFor(() => expect(saved(home)).toHaveLength(1))
        return saved(home)[0]
    }

    test('shortens a long report and says where the rest is', async () => {
        const note = await noteFor(LONG)
        expect(sent[0]).toContain('The very last point.')
        expect(note).not.toContain('The very last point.')
        expect(note).toContain('conversation_read {"conversationId":"run","messageId":"run-answer","window":2}')
    })

    test('is shortened for an agent only when the run was its own, since it cannot read others', async () => {
        const agent = createAgent({ name: 'Researcher' })
        const folder = getDb().prepare('SELECT id FROM memory_folders WHERE is_uncategorized = 1').get() as { id: string }
        getDb().prepare('INSERT INTO agent_memory_folders (agent_id, category_id) VALUES (?, ?)').run(agent.id, folder.id)
        useSession(agent.id)
        expect(await noteFor(LONG)).toContain('The very last point.')

        archiveChannelConversation(session, 'room', agent.id)
        getDb().prepare("UPDATE conversations SET agent_id = ? WHERE id = 'run'").run(agent.id)
        expect(await noteFor(LONG)).not.toContain('The very last point.')
    })

    test('keeps the full report when past conversations are off', async () => {
        saveConversationSearchConfig({ enabled: false })
        expect(await noteFor(LONG)).toContain('The very last point.')
    })

    test('keeps the full report when Cyno has no memory, which the lookup needs', async () => {
        saveCynoProfile({ autoMemory: false, memoryFolders: [] })
        expect(await noteFor(LONG)).toContain('The very last point.')
    })
})

describe('recipient of scheduled reports', () => {
    test('is still known after the chat was archived with /new', () => {
        resolveHomeConversation(session, 'room')
        archiveChannelConversation(session, 'room', CYNO_AGENT_ID)
        expect(resolveChannelTarget('ch')).toBe('room')
    })

    test('a job finishing right after /new still reports, without reviving the old chat', async () => {
        const old = resolveHomeConversation(session, 'room').conversationId
        archiveChannelConversation(session, 'room', CYNO_AGENT_ID)
        runTriggerExecution.mockResolvedValue({ conversationId: 'run', result: { content: 'News', images: [] } })
        startCronScheduler(() => undefined)
        try {
            triggerCronJobNow(createCronJob({ name: 'Briefing', agentId: '', schedule: '0 0 1 1 *', prompt: 'Run', outputChannelId: 'ch' }).id)
            await vi.waitFor(() => expect(sent).toEqual(['⏰ **Briefing**\n\nNews']))
        } finally {
            await stopCronScheduler()
        }
        expect(saved(old)).toEqual([])
    })
})

describe('conditional reports', () => {
    test.each([
        ['the model of the run by default', {}, ['run-provider', 'run-model']],
        ['the helper model once chosen', { helperProviderId: 'helper', helperModel: 'small' }, ['helper', 'small']],
        ['an own model over the helper', { helperProviderId: 'helper', helperModel: 'small', conditionProviderId: 'judge', conditionModel: 'strict' }, ['judge', 'strict']],
    ])('the condition is checked by %s', async (_name, settings, expected) => {
        saveChatRunSettings(settings)
        resolveHomeConversation(session, 'room')
        const gateway = getGateway()
        vi.spyOn(gateway, 'getProvider').mockImplementation((id) => ({ config: { id } }) as ReturnType<typeof gateway.getProvider>)
        const complete = vi.spyOn(gateway, 'complete').mockResolvedValue({ content: '{"notify":false}' } as Awaited<ReturnType<typeof gateway.complete>>)
        runTriggerExecution.mockResolvedValue({ conversationId: 'run', result: { content: 'News', images: [], provider: 'run-provider', model: 'run-model' } })
        startCronScheduler(() => undefined)
        try {
            triggerCronJobNow(createCronJob({
                agentId: '', schedule: '0 0 1 1 *', prompt: 'Run', outputChannelId: 'ch',
                notificationMode: 'conditional', notificationCondition: 'Only for emergencies',
            }).id)
            await vi.waitFor(() => expect(complete.mock.calls.map(([request, providerId]) => [providerId, request.model])).toEqual([expected]))
        } finally {
            await stopCronScheduler()
            vi.restoreAllMocks()
        }
        expect(sent).toEqual([])
    })

    test.each([
        ['stays silent on a no', { type: 'noul', noul: 0.1 }, []],
        ['reports on a yes', { type: 'noul', noul: 0.9 }, ['News']],
        ['reports when the model declines to answer', { type: 'refusal' }, ['News']],
    ])('a decision model %s', async (_name, notify, expected) => {
        saveChatRunSettings({ conditionProviderId: 'openrouter', conditionModel: 'typesafe/jev-1.14' })
        resolveHomeConversation(session, 'room')
        const decide = vi.fn().mockResolvedValue({ answers: { notify } })
        const provider = Object.assign(Object.create(OpenRouterProvider.prototype) as OpenRouterProvider, {
            config: { type: 'openrouter' }, isDecisionModel: async () => true, decide,
        })
        const gateway = getGateway()
        vi.spyOn(gateway, 'getProvider').mockReturnValue(provider)
        const complete = vi.spyOn(gateway, 'complete')
        runTriggerExecution.mockResolvedValue({ conversationId: 'run', result: { content: 'News', images: [], provider: 'run-provider', model: 'run-model' } })
        startCronScheduler(() => undefined)
        try {
            triggerCronJobNow(createCronJob({
                agentId: '', schedule: '0 0 1 1 *', prompt: 'Run', outputChannelId: 'ch',
                notificationMode: 'conditional', notificationCondition: 'Only for emergencies',
            }).id)
            await vi.waitFor(() => expect(decide).toHaveBeenCalledOnce())
            await vi.waitFor(() => expect(getActiveCronRuns()).toEqual([]))
        } finally {
            await stopCronScheduler()
            vi.restoreAllMocks()
        }
        expect(decide.mock.calls[0][0]).toMatchObject({
            model: 'typesafe/jev-1.14',
            state: { notification_condition: 'Only for emergencies', scheduled_run: expect.stringContaining('Full text') },
        })
        expect(complete).not.toHaveBeenCalled()
        expect(sent).toEqual(expected.map((text) => expect.stringContaining(text)))
    })
})
