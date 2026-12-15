/**
 * How a scheduled job's result appears outside its own conversation: in full
 * on the messaging channel, and as a short note in the chat the user has there.
 */
import { getDb } from '../../db/database.js'
import { isCyno } from '../agent/execution-preset.js'
import { resolveRunSettings } from '../agent/run-settings.js'
import { getAgent } from '../agents/agent-store.js'
import { defaultMemorySelection } from '../memory/memory-folder-scope.js'
import { getProjectForConversation } from '../projects/project-store.js'
import { isConversationHistoryAvailable } from '../tools/builtin/conversation-history-tools.js'

/** Enough to recognize the report and answer a simple question about it. */
const NOTE_EXCERPT_CHARS = 600

export interface ScheduledReport {
    /** The schedule's name; may be empty. */
    name: string
    body: string
    /** The run that produced the report. A reply to the report continues it. */
    sourceConversationId: string
}

function reportHeader(report: ScheduledReport): string {
    return `⏰ **${report.name.trim() || 'Scheduled report'}**`
}

/** The message sent to the channel. */
export function formatScheduledReport(report: ScheduledReport): string {
    return `${reportHeader(report)}\n\n${report.body}`
}

/** Whether the chat's assistant will have `conversation_read` and may open the run with it. */
function canReadRun(home: { conversationId: string; agentId: string }, sourceConversationId: string): boolean {
    if (!isConversationHistoryAvailable(home.conversationId)) return false
    const cyno = isCyno(home.agentId)
    const agent = cyno ? null : getAgent(home.agentId) ?? null
    if (!cyno) {
        // An agent only sees its own conversations.
        const source = getDb().prepare('SELECT agent_id FROM conversations WHERE id = ?')
            .get(sourceConversationId) as { agent_id: string | null } | undefined
        if (!agent || source?.agent_id !== agent.id) return false
    }
    // The history tools come with memory.
    const project = getProjectForConversation(home.conversationId)
    const { plan } = resolveRunSettings(agent, { memoryFolderIds: defaultMemorySelection(agent?.id ?? null, project?.memoryFolderId) })
    return plan.memoryFolderOverrides ? plan.memoryFolderOverrides.length > 0 : plan.autoMemory === true
}

function excerpt(text: string): string {
    if (text.length <= NOTE_EXCERPT_CHARS) return text
    const cut = text.slice(0, NOTE_EXCERPT_CHARS)
    const boundary = cut.search(/\s\S*$/)
    return `${(boundary > NOTE_EXCERPT_CHARS / 2 ? cut.slice(0, boundary) : cut).trimEnd()}…`
}

/**
 * The note saved in the user's chat, so "tell me more about the second point"
 * has context without the report passing for something said in that chat. A
 * long report is shortened only when the chat's assistant can look up the rest.
 */
export function scheduledReportNote(
    report: ScheduledReport,
    home: { conversationId: string; agentId: string },
): string {
    const { sourceConversationId } = report
    const body = report.body.trim()
    const shortened = body.length > NOTE_EXCERPT_CHARS && canReadRun(home, sourceConversationId)
    const lines = [
        `${reportHeader(report)} · sent here by a schedule, separate from this conversation`,
        (shortened ? excerpt(body) : body).split('\n').map((line) => `> ${line}`.trimEnd()).join('\n'),
        `[Open the scheduled run](/chat/${sourceConversationId})`,
    ]
    if (shortened) {
        const last = getDb().prepare(`SELECT id FROM messages WHERE conversation_id = ? AND role = 'assistant' AND content <> ''
            ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(sourceConversationId) as { id: string } | undefined
        // A comment is not shown in the app, but tells the model where the rest is.
        const args = JSON.stringify({ conversationId: sourceConversationId, ...(last ? { messageId: last.id, window: 2 } : {}) })
        lines.push(`<!-- Excerpt only. Before answering questions about this report, read all of it: conversation_read ${args} -->`)
    }
    return lines.join('\n\n')
}
