import { listDreamRuns, type DreamChange, type DreamInput } from '../core/memory/dream-store.js'
import { cancelAllDreamRuns } from '../core/memory/dream-worker.js'
import type { FastifyInstance } from 'fastify'
import type { MediaItem } from '@shared/types'
import { listGeneratedMedia } from '../core/media/generated-media.js'
import { getDb } from '../db/database.js'
import { getAgent } from '../core/agents/agent-store.js'
import { listActiveInstances } from './instances.js'
import { stopAllActivity } from '../core/activity/stop-all.js'
import { getMemoryRevision, inlineMemoryDiff, listMemoryRevisions, type MemoryDiffSegment } from '../core/memory/memory-revisions.js'

type ActivityKind = 'instance' | 'media' | 'cron' | 'memory' | 'chat' | 'channels' | 'dream'

interface ActivityItem {
    id: string
    kind: ActivityKind
    title: string
    description: string
    createdAt: number
    agentId: string | null
    agentName: string | null
    agentIconUrl: string | null
    conversationId: string | null
    conversationTitle?: string | null
    status?: string
    severity?: string
    sourceId?: string
    sourceLabel?: string
    instanceType?: 'chat' | 'multi-agent' | 'cron' | 'channel'
    model?: string | null
    mediaItems?: MediaItem[]
    memoryFolderId?: string
    memoryFileName?: string
    dreamChanges?: ActivityDreamChange[]
}

interface ActivityDreamChange {
    tool: string
    output: string
    summary: string
    status: 'success'
    memoryFolderId?: string
    memoryFileName?: string
    diffSegments?: MemoryDiffSegment[]
}

type ActivityTotalsByKind = Record<ActivityKind, number>

// High enough for the Activity Log to reload everything it has scrolled to in one request.
const MAX_LIMIT = 500

function clampLimit(value: string | undefined): number {
    const parsed = Number.parseInt(value || '', 10)
    if (!Number.isFinite(parsed)) return 30
    return Math.min(MAX_LIMIT, Math.max(1, parsed))
}

function clampOffset(value: string | undefined): number {
    const parsed = Number.parseInt(value || '', 10)
    if (!Number.isFinite(parsed)) return 0
    return Math.max(0, parsed)
}

function cleanSearchQuery(value: string | undefined): string {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().toLowerCase() : ''
}

function parseTypeFilter(value: string | undefined): Set<ActivityKind> | null {
    if (!value) return null
    const kinds = value
        .split(',')
        .map((part) => part.trim())
        // Builds before 1.0.2 called generated media 'artifact'.
        .map((part) => part === 'artifact' ? 'media' : part)
        .filter((part): part is ActivityKind =>
            part === 'instance' ||
            part === 'media' ||
            part === 'cron' ||
            part === 'memory' ||
            part === 'chat' ||
            part === 'dream' ||
            part === 'channels'
        )
    return kinds.length ? new Set(kinds) : null
}

type AgentInfo = Pick<ActivityItem, 'agentName' | 'agentIconUrl'>

/** Looks up each agent once per request, however many entries it has. */
function createAgentInfo(): (agentId: string | null) => AgentInfo {
    const known = new Map<string, AgentInfo>()
    return (agentId) => {
        if (!agentId) return { agentName: null, agentIconUrl: null }
        let info = known.get(agentId)
        if (!info) {
            const agent = getAgent(agentId)
            info = { agentName: agent?.name || null, agentIconUrl: agent?.iconUrl || null }
            known.set(agentId, info)
        }
        return info
    }
}

function memoryLocationFromToolOutput(output: string): Pick<ActivityItem, 'memoryFolderId' | 'memoryFileName'> {
    let structuredRef: string | undefined
    try {
        const parsed = JSON.parse(output) as { fileRef?: unknown }
        if (typeof parsed.fileRef === 'string') structuredRef = parsed.fileRef
    } catch { /* legacy human-readable tool output */ }
    const documentRef = structuredRef || output.match(/(?:fileRef|document(?:Id|Ref))=([^,;)\s]+)/)?.[1]
    if (!documentRef) return {}
    const document = getDb().prepare(`
        SELECT category_id, file_name FROM memory_documents
        WHERE document_ref = ?
    `).get(documentRef) as { category_id: string; file_name: string } | undefined
    return document ? { memoryFolderId: document.category_id, memoryFileName: document.file_name } : {}
}

function dreamChangeForActivity(change: DreamChange): ActivityDreamChange {
    const location = memoryLocationFromToolOutput(change.output)
    let parsed: { fileRef?: unknown; previousRevision?: unknown; revision?: unknown } = {}
    try { parsed = JSON.parse(change.output) as typeof parsed } catch { /* legacy human-readable tool output */ }

    const documentRef = typeof parsed.fileRef === 'string'
        ? parsed.fileRef
        : change.output.match(/(?:fileRef|document(?:Id|Ref))=([^,;)\s]+)/)?.[1]
    const previousRevision = typeof parsed.previousRevision === 'number' ? parsed.previousRevision : undefined
    const revision = typeof parsed.revision === 'number'
        ? parsed.revision
        : Number(change.output.match(/revision=(\d+)/)?.[1]) || undefined
    let diffSegments: MemoryDiffSegment[] | undefined

    if (documentRef && revision) {
        const revisions = listMemoryRevisions(documentRef)
        const to = revisions.find(candidate => candidate.revisionNumber === revision)
        if (to && previousRevision !== undefined) {
            const from = revisions.find(candidate => candidate.revisionNumber === previousRevision)
            if (from) diffSegments = inlineMemoryDiff(documentRef, from.id, to.id)
        } else if (to && change.tool === 'memory_create') {
            const created = getMemoryRevision(documentRef, to.id)
            if (created) diffSegments = created.content ? [{ type: 'added', text: created.content }] : []
        }
    }

    const fileName = location.memoryFileName || 'memory document'
    const revisionLabel = previousRevision !== undefined && revision !== undefined
        ? ` · revision ${previousRevision} → ${revision}`
        : revision !== undefined ? ` · revision ${revision}` : ''
    const action = change.tool === 'memory_create' ? 'Created' : change.tool === 'memory_delete' ? 'Deleted' : change.tool === 'memory_move' ? 'Moved' : 'Updated'
    return {
        tool: change.tool,
        output: change.output,
        summary: `${action} ${fileName}${revisionLabel}`,
        status: 'success',
        ...location,
        ...(diffSegments !== undefined ? { diffSegments } : {}),
    }
}

function activitySearchText(item: ActivityItem): string {
    return [
        item.kind,
        item.title,
        item.description,
        item.agentName,
        item.agentId,
        item.status,
        item.severity,
        item.sourceLabel,
        item.sourceId,
        item.conversationTitle,
        ...(item.mediaItems?.flatMap((mediaItem) => [
            mediaItem.label,
            mediaItem.ext,
            mediaItem.kind,
        ]) || []),
    ]
        .filter((value): value is string => typeof value === 'string' && value.length > 0)
        .join(' ')
        .toLowerCase()
}

export async function registerActivityRoutes(app: FastifyInstance): Promise<void> {
    app.post('/stop-all', async () => {
        const result = stopAllActivity()
        const counts = { dreamRuns: cancelAllDreamRuns(), ...result.counts }
        return {
            success: true,
            total: Object.values(counts).reduce((sum, count) => sum + count, 0),
            counts,
        }
    })

    app.get<{ Querystring: { limit?: string; offset?: string; types?: string; search?: string; totals?: string; status?: string } }>('/', async (req) => {
        const db = getDb()
        const limit = clampLimit(req.query.limit)
        const offset = clampOffset(req.query.offset)
        const searchQuery = cleanSearchQuery(req.query.search)
        // One row past the page, so a single kind can tell whether more follows.
        const queryLimit = searchQuery ? -1 : offset + limit + 1
        const typeFilter = parseTypeFilter(req.query.types)
        // Per-kind totals need every kind; callers that skip them (totals=0) pay only for the kinds they list.
        const includeTotals = req.query.totals !== '0'
        const builds = (kind: ActivityKind) => includeTotals || !typeFilter || typeFilter.has(kind)
        const statusFilter = req.query.status?.trim() || null
        const items: ActivityItem[] = []
        const agentInfo = createAgentInfo()
        const dreamChangesByItem = new Map<string, DreamChange[]>()
        const activeInstancesByIdentity = new Map<string, ReturnType<typeof listActiveInstances>[number]>()
        for (const instance of listActiveInstances()) {
            const identity = instance.conversationId ? `conversation:${instance.conversationId}` : `instance:${instance.id}`
            const existing = activeInstancesByIdentity.get(identity)
            if (!existing || instance.status === 'awaiting-approval') {
                activeInstancesByIdentity.set(identity, instance)
            }
        }
        const activeInstances = [...activeInstancesByIdentity.values()]
        // Left out in SQL, so running chats neither shorten a page nor count twice.
        const activeConversationIds = JSON.stringify(activeInstances.flatMap((instance) => instance.conversationId ?? []))

        for (const instance of activeInstances) {
            const typeLabel = instance.type === 'multi-agent'
                ? 'Multi-agent'
                : instance.type === 'cron' ? 'Schedule' : instance.type === 'channel' ? 'Channel' : 'Chat'
            items.push({
                id: `instance:${instance.id}`,
                kind: 'instance',
                title: instance.agentName,
                description: instance.model || 'Model unknown',
                createdAt: instance.startedAt,
                agentId: instance.agentId || null,
                agentName: instance.agentName,
                agentIconUrl: instance.agentIconUrl,
                conversationId: instance.conversationId,
                status: instance.status,
                sourceId: instance.id,
                sourceLabel: typeLabel,
                instanceType: instance.type,
                model: instance.model,
            })
        }

        if (builds('cron')) {
            const cronRows = db.prepare(
                "SELECT id, title, agent_id, created_at, updated_at FROM conversations WHERE origin = 'cron' AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC, id DESC LIMIT ?"
            ).all(activeConversationIds, queryLimit) as { id: string; title: string | null; agent_id: string | null; created_at: number; updated_at: number }[]
            for (const row of cronRows) {
                const title = row.title && row.title !== 'New Chat'
                    ? row.title
                    : 'Scheduled run'
                items.push({
                    id: `cron:${row.id}`,
                    kind: 'cron',
                    title,
                    description: 'Scheduled run completed',
                    createdAt: row.updated_at,
                    agentId: row.agent_id,
                    ...agentInfo(row.agent_id),
                    conversationId: row.id,
                    status: 'completed',
                    sourceId: row.id,
                    sourceLabel: 'Schedule',
                })
            }
        }

        if (builds('chat')) {
            const chatRows = db.prepare(
                `SELECT c.id, c.title, c.agent_id, c.created_at, c.updated_at,
                        (SELECT SUBSTR(m.content, 1, 220)
                         FROM messages m
                         WHERE m.conversation_id = c.id AND m.role = 'user'
                         ORDER BY m.created_at DESC
                         LIMIT 1) AS last_user_message
                 FROM conversations c
                 WHERE c.origin = 'chat' AND c.temporary = 0 AND c.id NOT IN (SELECT value FROM json_each(?))
                 ORDER BY c.updated_at DESC, c.id DESC
                 LIMIT ?`
            ).all(activeConversationIds, queryLimit) as {
                id: string
                title: string | null
                agent_id: string | null
                created_at: number
                updated_at: number
                last_user_message: string | null
            }[]

            for (const row of chatRows) {
                const title = row.title && row.title !== 'New Chat' ? row.title : 'Chat message'
                items.push({
                    id: `chat:${row.id}`,
                    kind: 'chat',
                    title,
                    description: row.last_user_message || 'User chat conversation',
                    createdAt: row.updated_at || row.created_at,
                    agentId: row.agent_id,
                    ...agentInfo(row.agent_id),
                    conversationId: row.id,
                    status: 'completed',
                    sourceId: row.id,
                    sourceLabel: 'Chat',
                })
            }
        }

        if (builds('channels')) {
            const channelRows = db.prepare(
                `SELECT c.id, c.title, c.agent_id, c.created_at, c.updated_at,
                        (SELECT SUBSTR(m.content, 1, 220)
                         FROM messages m
                         WHERE m.conversation_id = c.id AND m.role = 'user'
                         ORDER BY m.created_at DESC
                         LIMIT 1) AS last_user_message
                 FROM conversations c
                 WHERE c.origin = 'channel' AND c.id NOT IN (SELECT value FROM json_each(?))
                 ORDER BY c.updated_at DESC, c.id DESC
                 LIMIT ?`
            ).all(activeConversationIds, queryLimit) as {
                id: string
                title: string | null
                agent_id: string | null
                created_at: number
                updated_at: number
                last_user_message: string | null
            }[]

            for (const row of channelRows) {
                const title = row.title && row.title !== 'New Chat' ? row.title : 'Channel message'
                items.push({
                    id: `channels:${row.id}`,
                    kind: 'channels',
                    title,
                    description: row.last_user_message || 'Channel conversation',
                    createdAt: row.updated_at || row.created_at,
                    agentId: row.agent_id,
                    ...agentInfo(row.agent_id),
                    conversationId: row.id,
                    status: 'completed',
                    sourceId: row.id,
                    sourceLabel: 'Channel',
                })
            }
        }

        if (builds('media')) {
            for (const source of listGeneratedMedia(db)) {
                items.push({
                    id: `media:${source.messageId}`,
                    kind: 'media',
                    title: source.mediaItems.length === 1 ? `Generated ${source.mediaItems[0].label}` : `Generated ${source.mediaItems.length} files`,
                    description: source.conversationTitle || 'Assistant response',
                    createdAt: source.createdAt,
                    agentId: source.agentId,
                    ...agentInfo(source.agentId),
                    conversationId: source.conversationId,
                    sourceId: source.messageId,
                    sourceLabel: 'Generated',
                    mediaItems: source.mediaItems,
                })
            }
        }

        if (builds('memory')) {
            const memoryRows = db.prepare(
                `SELECT mfi.category_id, mfi.file_name, mfi.chunk_count, mfi.created_at, mfi.last_indexed_at, ms.name AS category_name
                 FROM memory_file_index mfi
                 LEFT JOIN memory_folders ms ON ms.id = mfi.category_id
                 WHERE MAX(mfi.last_indexed_at, mfi.created_at) > 0
                 ORDER BY MAX(mfi.last_indexed_at, mfi.created_at) DESC, mfi.category_id DESC, mfi.file_name DESC
                 LIMIT ?`
            ).all(queryLimit) as {
                category_id: string
                file_name: string
                chunk_count: number
                created_at: number
                last_indexed_at: number
                category_name: string | null
            }[]

            for (const row of memoryRows) {
                const createdAt = Math.max(row.last_indexed_at || 0, row.created_at || 0)
                items.push({
                    id: `memory-file:${row.category_id}:${row.file_name}:${createdAt}`,
                    kind: 'memory',
                    title: `Indexed memory file ${row.file_name}`,
                    description: `${row.category_name || 'Memory folder'} · ${row.chunk_count} chunk${row.chunk_count === 1 ? '' : 's'}`,
                    createdAt,
                    agentId: null,
                    agentName: null,
                    agentIconUrl: null,
                    conversationId: null,
                    status: 'completed',
                    sourceId: row.category_id,
                    sourceLabel: 'Memory',
                    memoryFolderId: row.category_id,
                    memoryFileName: row.file_name,
                })
            }

            const toolIndexJobs = db.prepare(`
                SELECT id, status, error, progress_current, progress_total, updated_at
                FROM memory_index_jobs
                WHERE kind = 'tool-embeddings' AND status NOT IN ('queued', 'running', 'retrying')
                ORDER BY updated_at DESC, id DESC LIMIT ?
            `).all(queryLimit) as Array<{ id: string; status: string; error: string | null; progress_current: number | null; progress_total: number | null; updated_at: number }>
            for (const job of toolIndexJobs) {
                items.push({
                    id: `tool-index:${job.id}`, kind: 'memory',
                    title: job.status === 'completed' ? 'Indexed tool capabilities' : 'Tool capability indexing',
                    description: job.error || `${job.progress_current ?? 0}/${job.progress_total ?? 0} embeddings`,
                    createdAt: job.updated_at, agentId: null, agentName: null, agentIconUrl: null,
                    conversationId: null, status: job.status, sourceId: job.id, sourceLabel: 'Tool indexing',
                })
            }
        }

        if (builds('dream')) {
            const conversationTitleOf = db.prepare('SELECT title FROM conversations WHERE id = ?')
            for (const run of listDreamRuns(queryLimit)) {
                if (statusFilter && run.status !== statusFilter) continue
                const changes = JSON.parse(run.changes_json) as DreamChange[]
                const { skippedBy } = JSON.parse(run.input_json) as Partial<DreamInput>
                const changeSummary = changes.length
                    ? `${changes.length} memory change${changes.length === 1 ? '' : 's'}`
                    : 'No new memories'

                const conversation = conversationTitleOf.get(run.conversation_id) as { title: string | null } | undefined

                const conversationTitle = conversation?.title || 'Untitled conversation'

                dreamChangesByItem.set(`dream:${run.id}`, changes)
                items.push({
                    id: `dream:${run.id}`,
                    kind: 'dream',
                    title: `Dream review - ${conversationTitle}`,
                    description: skippedBy
                        ? `${run.reviewed_count} message excerpts checked · Nothing to remember, review skipped`
                        : `${run.reviewed_count} message excerpts reviewed · ${changeSummary}${run.error ? ` · ${run.error}` : ''}`,
                    createdAt: run.updated_at,
                    agentId: null,
                    agentName: null,
                    agentIconUrl: null,
                    conversationId: run.conversation_id,
                    conversationTitle,
                    status: run.status,
                    sourceId: run.id,
                    sourceLabel: 'Dream',
                    model: skippedBy ?? run.model,
                })
            }
        }

        const searched = items.filter((item) => (!statusFilter || item.status === statusFilter)
            && (!searchQuery || activitySearchText(item).includes(searchQuery)))
        const totalsByKind = searched.reduce<ActivityTotalsByKind>((totals, item) => {
            totals[item.kind] += 1
            return totals
        }, {
            instance: 0,
            media: 0,
            cron: 0,
            memory: 0,
            chat: 0,
            channels: 0,
            dream: 0,
        })
        // Without a search only a page's worth of rows was read, so the full numbers are counted.
        if (!searchQuery && !statusFilter) {
            const count = (sql: string, ...params: string[]) => (db.prepare(sql).get(...params) as { count: number }).count
            const countConversations = (where: string) => count(
                `SELECT COUNT(*) AS count FROM conversations WHERE ${where} AND id NOT IN (SELECT value FROM json_each(?))`, activeConversationIds)
            if (builds('cron')) totalsByKind.cron = countConversations("origin = 'cron'")
            if (builds('chat')) totalsByKind.chat = countConversations("origin = 'chat' AND temporary = 0")
            if (builds('channels')) totalsByKind.channels = countConversations("origin = 'channel'")
            if (builds('memory')) {
                totalsByKind.memory = count('SELECT COUNT(*) AS count FROM memory_file_index WHERE MAX(last_indexed_at, created_at) > 0')
                    + count("SELECT COUNT(*) AS count FROM memory_index_jobs WHERE kind = 'tool-embeddings' AND status NOT IN ('queued', 'running', 'retrying')")
            }
            if (builds('dream')) totalsByKind.dream = count('SELECT COUNT(*) AS count FROM dream_runs')
        }
        const filtered = searched.filter((item) => !typeFilter || typeFilter.has(item.kind))
        const sorted = filtered
            .sort((a, b) => {
                const aActive = a.status === 'running' || a.status === 'awaiting-approval'
                const bActive = b.status === 'running' || b.status === 'awaiting-approval'
                const aActiveInstance = a.kind === 'instance' && aActive
                const bActiveInstance = b.kind === 'instance' && bActive
                if (aActiveInstance !== bActiveInstance) return aActiveInstance ? -1 : 1
                if (aActive !== bActive) return aActive ? -1 : 1
                // The id settles ties, so entries of the same moment keep their place between pages.
                return b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
            })
        // Memory diffs are the expensive part of a Dream run, so only listed runs get them.
        const page = sorted.slice(offset, offset + limit).map((item) => {
            const changes = dreamChangesByItem.get(item.id)
            return changes ? { ...item, dreamChanges: changes.map(dreamChangeForActivity) } : item
        })
        const total = (Object.keys(totalsByKind) as ActivityKind[])
            .reduce((sum, kind) => !typeFilter || typeFilter.has(kind) ? sum + totalsByKind[kind] : sum, 0)

        return { items: page, hasMore: offset + limit < sorted.length, total, ...(includeTotals ? { totalsByKind } : {}) }
    })
}
