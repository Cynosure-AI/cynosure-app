import { cancelPostActions, getAllActiveActions } from '../agent/post-execution.js'
import { cancelExecutionsWhere, type ExecutionOrigin } from '../chat/active-executions.js'
import { cancelAllMemoryIndexJobs } from '../memory/memory-index-jobs.js'
import { cancelActiveMemoryReembedding } from '../memory/reembedding-operation.js'
import { cancelAllCronRuns } from '../triggers/cron-scheduler.js'

export interface StopAllActivityCounts {
    chats: number
    cronRuns: number
    channelRuns: number
    memoryJobs: number
    memoryReembedding: number
    postActions: number
}

export interface StopAllActivityResult {
    success: true
    total: number
    counts: StopAllActivityCounts
}

/** Cancel current agent work while leaving cron schedules and channel connections enabled. */
export function stopAllActiveExecutions(): Pick<StopAllActivityCounts, 'chats' | 'cronRuns' | 'channelRuns'> {
    const byOrigin = (origin: ExecutionOrigin) => cancelExecutionsWhere((execution) => execution.origin === origin)
    return {
        chats: byOrigin('chat'),
        // A cron job also stops the work around its turn and any runs already queued.
        cronRuns: cancelAllCronRuns(),
        channelRuns: byOrigin('channel'),
    }
}

/** Stop every kind of cancellable work shown on the Activity page. */
export function stopAllActivity(): StopAllActivityResult {
    const instances = stopAllActiveExecutions()
    const memoryJobs = cancelAllMemoryIndexJobs()
    const memoryReembedding = cancelActiveMemoryReembedding() ? 1 : 0
    let postActions = 0
    for (const conversationId of Object.keys(getAllActiveActions())) {
        if (cancelPostActions(conversationId)) postActions++
    }

    const counts = { ...instances, memoryJobs, memoryReembedding, postActions }
    return {
        success: true,
        total: Object.values(counts).reduce((sum, count) => sum + count, 0),
        counts,
    }
}
