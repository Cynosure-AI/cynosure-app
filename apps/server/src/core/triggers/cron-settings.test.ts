import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { closeDb, getDb } from '../../db/database.js'

const runTriggerExecution = vi.hoisted(() => vi.fn())
vi.mock('./trigger-runner.js', () => ({ runTriggerExecution }))

import { createAgent } from '../agents/agent-store.js'
import { saveCynoProfile } from '../cyno/cyno-profile.js'
import { makeScheduleTools } from '../tools/builtin/schedule-tools.js'
import { createCronJob, getCronJob, startCronScheduler, stopCronScheduler, triggerCronJobNow, updateCronJob } from './cron-scheduler.js'

const frozenSettings = {
    allowedTools: [], subAgents: [], memoryFolderIds: [], systemPrompt: 'Old prompt', model: 'old-model',
    providerId: 'old-provider', thinkingEnabled: true, reasoningEffort: 'high', autoToolRouting: false, autoMemory: false,
}

let directory: string
beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'cynosure-cron-settings-'))
    process.env.CYNOSURE_DATA_DIR = directory
    runTriggerExecution.mockReset().mockRejectedValue(new Error('Not run in this test'))
    startCronScheduler(() => undefined)
})
afterEach(async () => {
    await stopCronScheduler()
    closeDb()
    delete process.env.CYNOSURE_DATA_DIR
    rmSync(directory, { recursive: true, force: true })
})

/** A job from before schedules followed their owner's settings. */
function createFrozenJob(): string {
    const { id } = createCronJob({ agentId: '', schedule: '0 0 1 1 *', prompt: 'Run' })
    getDb().prepare('UPDATE cron_jobs SET execution_config_json = ? WHERE id = ?').run(JSON.stringify(frozenSettings), id)
    return id
}

async function runSettings(jobId: string) {
    triggerCronJobNow(jobId)
    await vi.waitFor(() => expect(runTriggerExecution).toHaveBeenCalledOnce())
    return runTriggerExecution.mock.calls[0][0]
}

describe('settings of a scheduled run', () => {
    test("a job Cyno creates runs with Cyno's settings at that time", async () => {
        saveCynoProfile({ model: 'first-model', systemPrompt: 'First prompt' })
        const [create] = makeScheduleTools({ agentId: '__agentless__' })
        const response = await create.execute({ name: 'Check', prompt: 'Run', schedule: '0 0 1 1 *' })
        const { id } = JSON.parse(response.output)
        saveCynoProfile({ model: 'second-model', systemPrompt: 'Second prompt' })

        expect(await runSettings(id)).toMatchObject({
            agent: null, executionConfig: { model: 'second-model', systemPrompt: 'Second prompt' },
        })
    })

    test('an older job keeps its frozen settings through other edits', async () => {
        const id = createFrozenJob()
        updateCronJob(id, { name: 'Renamed', enabled: true })

        expect(await runSettings(id)).toMatchObject({ agent: null, executionConfig: frozenSettings })
    })

    test('choosing Cyno or an agent replaces frozen settings', () => {
        const toCyno = createFrozenJob()
        expect(updateCronJob(toCyno, { agentId: '' })).toMatchObject({ agentId: '', executionConfig: null })

        const agent = createAgent({ name: 'Researcher' })
        const toAgent = createFrozenJob()
        updateCronJob(toAgent, { agentId: agent.id })
        // The old copy must not come back when the job later returns to Cyno.
        updateCronJob(toAgent, { agentId: '' })
        expect(getCronJob(toAgent)?.executionConfig).toBeNull()
    })
})
