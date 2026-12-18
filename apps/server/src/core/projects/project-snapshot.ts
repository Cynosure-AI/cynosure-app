import type { ProjectDto, ProjectTaskDto, ProjectTaskStatus } from '@shared/types'
import { getDb } from '../../db/database.js'
import { isConversationRunning } from '../chat/active-executions.js'
import { countTaskAttachments } from './project-task-attachments.js'
import { listProjectTasks } from './project-store.js'

/** Agents rewrite briefs often and tend to add, so they get a lower limit than the user. */
export const MAX_AGENT_BRIEF_CHARS = 3500

export interface BriefTaskReference {
    id: string
    title: string
    /** Null for a task that was deleted. */
    status: ProjectTaskStatus | null
}

/** Tasks of the project, deleted ones included, whose ID appears in `brief`. */
export function briefTaskReferences(projectId: string, brief: string): BriefTaskReference[] {
    const words = new Set(brief.match(/[\w-]+/g) ?? [])
    const rows = getDb().prepare(`SELECT id, title, status FROM project_tasks WHERE project_id = @projectId
        UNION ALL SELECT task_id, task_title, NULL FROM project_events e
        WHERE project_id = @projectId AND kind = 'task_deleted' AND task_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM project_tasks t WHERE t.id = e.task_id)`).all({ projectId }) as BriefTaskReference[]
    return rows.filter(({ id }) => words.has(id))
}

/** IDs written as "task ab12cd" that belong to no task of the project. */
function unknownTaskReferences(brief: string, known: BriefTaskReference[]): string[] {
    const ids = [...brief.matchAll(/\btask\s*[=#:]?\s*`?([a-z0-9]{6})\b/gi)].map((match) => match[1])
    // Words such as "node22" end in their digits; generated IDs rarely do.
    return [...new Set(ids)].filter((id) => /\d/.test(id) && /[a-z]/i.test(id) && !/^[a-z]+\d+$/i.test(id)
        && !known.some((task) => task.id === id))
}

export function briefWarnings(projectId: string, brief: string): string[] {
    const warnings: string[] = []
    const known = briefTaskReferences(projectId, brief)
    const outdated = [
        ...known.filter(({ status }) => status === 'done' || status === null).map(({ id, status }) => `${id} (${status ?? 'deleted'})`),
        ...unknownTaskReferences(brief, known).map((id) => `${id} (unknown)`),
    ]
    if (outdated.length) warnings.push(`The brief refers to outdated tasks by ID: ${outdated.join(', ')}.`)
    if (/^#{1,6}\s+Open tasks|^\s*[-*] \[(todo|blocked|in_progress|done)\]/im.test(brief)) warnings.push('The brief contains a copy of the board.')
    if (/when the excerpt ends|\bDream (?:was|is|as middleman|verified|dispatched)|by Dream\b/i.test(brief)) warnings.push('Check reviewer attribution in the brief.')
    if (brief.length > MAX_AGENT_BRIEF_CHARS) warnings.push(`The brief has ${brief.length} characters. Shorten it to 2,500 or less.`)
    return warnings
}

const rank = { in_progress: 0, todo: 1, blocked: 2, done: 3 }

export function projectSnapshot(project: ProjectDto, request = '', conversationId?: string) {
    const db = getDb()
    const tasks = listProjectTasks(project.id)
    const counts = { in_progress: 0, todo: 0, blocked: 0, done: 0 }
    for (const task of tasks) counts[task.status]++
    const requested = (task: ProjectTaskDto) => request.includes(task.id)
    const priority = (task: ProjectTaskDto) => requested(task) ? -2
        : task.status === 'in_progress' && task.conversationId === conversationId ? -1 : rank[task.status]
    const open = tasks.filter(task => task.status !== 'done').sort((a, b) => priority(a) - priority(b))
    const recent = tasks.filter(task => task.status === 'done').sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))
    const attachments = countTaskAttachments(project.id)
    const logs = new Map((db.prepare(`SELECT t.id, count(*) AS n FROM project_tasks t
        JOIN run_plan_project_tasks l ON l.project_task_id=t.id WHERE t.project_id=? GROUP BY t.id`)
        .all(project.id) as { id: string; n: number }[]).map(row => [row.id, row.n]))
    const author = db.prepare(`SELECT r.source, a.name FROM project_brief_revisions r LEFT JOIN agents a ON r.agent_id=a.id
        WHERE r.project_id=? ORDER BY r.revision_number DESC LIMIT 1`).get(project.id) as { source: string; name: string | null } | undefined
    const changes = db.prepare(`SELECT kind, task_title AS title, from_status AS previous, to_status AS status
        FROM project_events WHERE project_id=? AND created_at>? ORDER BY created_at DESC, rowid DESC LIMIT 8`)
        .all(project.id, project.briefUpdatedAt ?? 0)
    const warnings = briefWarnings(project.id, project.brief)
    const agents = new Map((db.prepare('SELECT id, name FROM agents').all() as { id: string; name: string }[])
        .map(agent => [agent.id, agent.name]))
    const describe = (task: ProjectTaskDto) => ({
        id: task.id, title: task.title, status: task.status, assignee: task.assigneeAgentId ? agents.get(task.assigneeAgentId) ?? task.assigneeAgentId : null,
        updated: new Date(task.updatedAt).toISOString(), attachments: attachments.get(task.id) ?? 0,
        sessions: logs.get(task.id) ?? 0,
        ...(task.completedAt ? { completedAt: new Date(task.completedAt).toISOString() } : {}),
        ...(task.status === 'in_progress' && task.conversationId ? {
            owner: task.conversationId, active: isConversationRunning(task.conversationId),
        } : {}),
        ...(task.blockedReason ? { blocker: task.blockedReason.slice(0, 250) } : {}),
        ...(task.completionSummary ? { outcome: task.completionSummary.slice(0, 250) } : {}),
    })
    const shown = open.slice(0, 15)
    const completed = [...new Set([...recent.filter(requested).slice(0, 5), ...recent.slice(0, 5)])]
    const board = {
        counts, briefUpdated: project.briefUpdatedAt ? new Date(project.briefUpdatedAt).toISOString() : null,
        author: author?.name || author?.source || null, warnings, changes,
        open: shown.map(describe), completed: completed.map(describe),
    }
    const routing = {
        name: project.name, description: project.description.slice(0, 300), workingDirectory: Boolean(project.rootPath),
        goal: project.brief.match(/^## Goal\s+([^#]+)/im)?.[1]?.trim().slice(0, 240),
        tasks: [...completed.filter(requested), ...shown].slice(0, 5).map(({ title, status }) => ({ title: title.slice(0, 120), status })),
    }
    // The brief and the board are separate messages, so a moved task does not send the unchanged brief again.
    const brief = [
        '[Project brief]',
        'Background that may be outdated. The board and current evidence win over it.',
        'Updated ' + (board.briefUpdated ?? 'never') + ' by ' + (board.author ?? 'unknown'),
        '', project.brief.trim() || 'The brief is empty. Write one when the goal is clear.', '[/Project brief]',
    ].join('\n')
    const lines = [
        '[Project board]',
        'The board controls task status. Verify reported progress before relying on it.',
        'Board summary ' + JSON.stringify(counts),
        ...(warnings.length ? ['Fix when you next have a reason to update the brief: ' + warnings.join(' ')] : []),
        '### Open tasks',
    ]
    for (const [index, task] of shown.entries()) {
        const notes = task.notes.replace(/\s+/g, ' ').trim()
        const { status, title, ...details } = board.open[index]
        lines.push('- [' + status + '] ' + title + ' ' + JSON.stringify(details) + ' ' + notes.slice(0, 200)
            + (notes.length > 200 ? ' … [notes truncated — use project_task_get]' : ''))
    }
    if (open.length > shown.length) lines.push('More open tasks: ' + (open.length - shown.length) + '. Use project_task_list.')
    lines.push('### Recently completed', ...board.completed.map(task => JSON.stringify(task)), '[/Project board]')
    return { board, routing, brief, state: lines.join('\n') }
}
