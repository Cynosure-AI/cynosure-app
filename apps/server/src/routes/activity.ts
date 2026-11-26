import { listDreamRuns, type DreamChange } from '../core/memory/dream-store.js'
import { cancelAllDreamRuns } from '../core/memory/dream-worker.js'
import type { FastifyInstance } from 'fastify'
import type Database from 'better-sqlite3'
import { getDb } from '../db/database.js'
import { getAgent } from '../core/agents/agent-store.js'
import { listActiveInstances } from './instances.js'
import { stopAllActivity } from '../core/activity/stop-all.js'
import { getMemoryRevision, inlineMemoryDiff, listMemoryRevisions, type MemoryDiffSegment } from '../core/memory/memory-revisions.js'
import { messageRowText } from '../core/chat/transcript.js'

// Tool rows keep their full text only in content blocks. Matching the raw JSON
// is a cheap superset filter; the exact text is checked per row afterwards.
function toolTextPrefilter(table = ''): string {
    const column = (name: string) => table ? `${table}.${name}` : name
    return `CASE WHEN ${column('role')} = 'tool' THEN COALESCE(${column('content_blocks_json')}, ${column('content')}) ELSE ${column('content')} END`
}
import type { ContentBlock } from '@shared/types'

type ActivityKind = 'instance' | 'media' | 'cron' | 'memory' | 'chat' | 'channels' | 'dream'

interface ActivityMediaItem {
    href: string
    label: string
    kind: 'file' | 'image' | 'video' | 'audio'
    ext: string
}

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
    mediaItems?: ActivityMediaItem[]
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

const MEDIA_FILE_EXTENSIONS = [
    'png',
    'jpg',
    'jpeg',
    'webp',
    'gif',
    'bmp',
    'svg',
    'avif',
    'mp4',
    'webm',
    'mov',
    'mp3',
    'wav',
    'flac',
    'ogg',
    'm4a',
    'aac',
    'pdf',
    'doc',
    'docx',
    'odt',
    'rtf',
    'txt',
    'md',
    'csv',
    'tsv',
    'xls',
    'xlsx',
    'ppt',
    'pptx',
    'zip',
    'json',
]

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif'])
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov'])
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac'])

const mediaFileExtensionPattern = MEDIA_FILE_EXTENSIONS
    .map((ext) => ext.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')

const fileLinkPattern = new RegExp(
    String.raw`/api/files\?path=([^)\]\s"'<>]+)|(?:^|\s)(/[^\s"'<>]+\.(?:${mediaFileExtensionPattern}))\b`,
    'gi'
)

const generatedFileTextPattern = /\b(?:creat(?:e|ed|ing)|generat(?:e|ed|ing)|render(?:ed|ing)?|export(?:ed|ing)?|sav(?:e|ed|ing)|writ(?:e|ten|ing))\b/i

function clampLimit(value: string | undefined): number {
    const parsed = Number.parseInt(value || '', 10)
    if (!Number.isFinite(parsed)) return 30
    return Math.min(100, Math.max(1, parsed))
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

function mediaItemsFromBlocks(value: string | null): ActivityMediaItem[] {
    if (!value) return []
    try {
        const parsed = JSON.parse(value) as ContentBlock[]
        if (!Array.isArray(parsed)) return []
        return parsed.flatMap((block) => block.type === 'image' || block.type === 'video' || block.type === 'audio'
            ? [mediaItemFromUrl(block.url, block.type)] : [])
    } catch {
        return []
    }
}

function mediaItemFromPath(path: string, kind: ActivityMediaItem['kind']): ActivityMediaItem {
    const label = path.split('/').pop() || (kind === 'file' ? 'file' : kind)
    const ext = (label.split('.').pop() || kind).toUpperCase()
    return {
        href: `/api/files?path=${encodeURIComponent(path)}`,
        label,
        kind,
        ext,
    }
}

function mediaItemFromUrl(url: string, kind: ActivityMediaItem['kind']): ActivityMediaItem {
    if (url.startsWith('data:')) {
        const mimeSubtype = url.match(/^data:[^/]+\/([^;,]+)/i)?.[1]?.toLowerCase()
        const ext = mimeSubtype === 'jpeg' ? 'jpg' : (mimeSubtype || kind)
        return {
            href: url,
            label: `Generated ${kind}.${ext}`,
            kind,
            ext: ext.toUpperCase(),
        }
    }

    try {
        const parsed = new URL(url, 'http://local')
        const path = parsed.searchParams.get('path')
        if (path) return mediaItemFromPath(path, kind)
    } catch {
        // Fall through to a plain link.
    }

    let label = url.split('/').pop()?.split('?')[0] || kind
    let ext = (label.split('.').pop() || kind).toUpperCase()
    if (kind === 'video' && !VIDEO_EXTENSIONS.has(ext.toLowerCase())) {
        label = 'Generated video'
        ext = 'VIDEO'
    }
    if (kind === 'audio' && !AUDIO_EXTENSIONS.has(ext.toLowerCase())) {
        label = 'Generated audio'
        ext = 'AUDIO'
    }
    if (kind === 'image' && !IMAGE_EXTENSIONS.has(ext.toLowerCase())) {
        label = 'Generated image'
        ext = 'IMAGE'
    }
    return { href: url, label, kind, ext }
}

function mediaItemKey(mediaItem: ActivityMediaItem): string {
    try {
        const parsed = new URL(mediaItem.href, 'http://local')
        const path = parsed.searchParams.get('path')
        if (path) return `path:${path}`
    } catch {
        // Fall through to href-based matching.
    }
    return `href:${mediaItem.href}`
}

function dedupeMediaItems(mediaItems: ActivityMediaItem[]): ActivityMediaItem[] {
    const seen = new Set<string>()
    const unique: ActivityMediaItem[] = []
    for (const mediaItem of mediaItems) {
        const key = mediaItemKey(mediaItem)
        if (seen.has(key)) continue
        seen.add(key)
        unique.push(mediaItem)
    }
    return unique
}

function mediaKindFromPath(path: string): ActivityMediaItem['kind'] {
    const ext = (path.split('.').pop() || '').toLowerCase()
    if (IMAGE_EXTENSIONS.has(ext)) return 'image'
    if (VIDEO_EXTENSIONS.has(ext)) return 'video'
    if (AUDIO_EXTENSIONS.has(ext)) return 'audio'
    return 'file'
}

function fileItemsFromText(text: string): ActivityMediaItem[] {
    const mediaItems: ActivityMediaItem[] = []
    const seen = new Set<string>()
    let match: RegExpExecArray | null
    fileLinkPattern.lastIndex = 0

    while ((match = fileLinkPattern.exec(text || ''))) {
        const encodedPath = match[1]
        const rawPath = encodedPath ? decodeURIComponent(encodedPath) : match[2]
        if (!rawPath) continue
        const mediaItem = mediaItemFromPath(rawPath, mediaKindFromPath(rawPath))
        if (seen.has(mediaItem.href)) continue
        seen.add(mediaItem.href)
        mediaItems.push(mediaItem)
    }

    return mediaItems
}

function toolOutputIndicatesGeneratedFile(text: string): boolean {
    return generatedFileTextPattern.test(text)
}

function agentInfo(agentId: string | null): Pick<ActivityItem, 'agentName' | 'agentIconUrl'> {
    const agent = agentId ? getAgent(agentId) : null
    return {
        agentName: agent?.name || null,
        agentIconUrl: agent?.iconUrl || null,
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
    const action = change.tool === 'memory_create' ? 'Created' : change.tool === 'memory_delete' ? 'Deleted' : 'Updated'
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

interface GeneratedMediaSource {
    messageId: string
    conversationId: string
    createdAt: number
    mediaItems: ActivityMediaItem[]
}

interface MediaScanCache {
    dataVersion: number
    versions: Map<string, number>
    sources: Map<string, GeneratedMediaSource[]>
}

// Keyed by connection, so a reopened or restored database never sees another one's scan.
const mediaScanCache = new WeakMap<Database.Database, MediaScanCache>()

/**
 * Find generated media in message history, grouped by conversation, newest first. Every
 * rule here (first context use, per-chat deduplication) is scoped to one
 * conversation, so `conversationId` narrows the scan without changing results.
 */
function scanMediaSourcesIn(db: Database.Database, conversationId?: string): Map<string, GeneratedMediaSource[]> {
    const params = conversationId ? [conversationId] : []
    const conversationFilter = (prefix: string) => conversationId ? `${prefix}conversation_id = ? AND ` : ''
    // Media attached by the user or returned by a tool is context, not a
    // generated file. Remember when those URLs/paths first appeared so
    // assistant rows that duplicated tool media are filtered too.
    const nonGeneratedMediaFirstSeen = new Map<string, number>()
    const contextMediaRows = db.prepare(
        `SELECT conversation_id, role, content, content_blocks_json, created_at
         FROM messages
         WHERE ${conversationFilter('')}(role = 'user' OR (role = 'tool' AND generated_media = 0))
           AND (content_blocks_json LIKE '%"type":"image"%' OR content_blocks_json LIKE '%"type":"video"%' OR content_blocks_json LIKE '%"type":"audio"%'
             OR ${toolTextPrefilter()} LIKE '%/api/files?path=%' OR ${toolTextPrefilter()} GLOB '*/*.*')`
    ).all(...params) as {
        conversation_id: string
        role: string
        content: string
        content_blocks_json: string | null
        created_at: number
    }[]
    for (const row of contextMediaRows) {
        row.content = messageRowText(row)
        if (row.role === 'tool' && toolOutputIndicatesGeneratedFile(row.content)) continue
        const contextMediaItems = dedupeMediaItems([
            ...mediaItemsFromBlocks(row.content_blocks_json),
            ...fileItemsFromText(row.content),
        ])
        for (const mediaItem of contextMediaItems) {
            const key = `${row.conversation_id}:${mediaItemKey(mediaItem)}`
            const previous = nonGeneratedMediaFirstSeen.get(key)
            if (previous === undefined || row.created_at < previous) {
                nonGeneratedMediaFirstSeen.set(key, row.created_at)
            }
        }
    }

    const sources = new Map<string, GeneratedMediaSource[]>()
    const messageMediaKeysByConversation = new Map<string, Set<string>>()
    // Paginate after artiDeep Research and deduplication. A bounded window
    // of messages lets ordinary replies push older media out of history
    // and can incorrectly report hasMore=false before they are reached.
    const messageRows = db.prepare(
        `SELECT m.id, m.conversation_id, m.role, m.content, m.content_blocks_json, m.generated_media, m.created_at
         FROM messages m
         WHERE ${conversationFilter('m.')}(m.generated_media = 1
            OR m.role = 'assistant'
            OR (m.role = 'tool' AND (${toolTextPrefilter('m')} LIKE '%/api/files?path=%' OR ${toolTextPrefilter('m')} GLOB '*/*.*')))
         ORDER BY m.created_at DESC, m.id DESC`
    ).iterate(...params) as Iterable<{
        id: string
        conversation_id: string
        role: string
        content: string
        content_blocks_json: string | null
        generated_media: number
        created_at: number
    }>

    for (const row of messageRows) {
        row.content = messageRowText(row)
        if (row.role === 'tool' && row.generated_media !== 1 && !toolOutputIndicatesGeneratedFile(row.content)) {
            continue
        }
        const mediaItems = dedupeMediaItems([
            ...mediaItemsFromBlocks(row.content_blocks_json),
            // Generated media is persisted in content blocks.
            // A bare media path in assistant prose may simply describe a
            // file the model is about to inspect, so only documents from
            // message text remain eligible here.
            ...fileItemsFromText(row.content).filter((mediaItem) => mediaItem.kind === 'file'),
        ]).filter((mediaItem) => {
            const firstContextUse = nonGeneratedMediaFirstSeen.get(`${row.conversation_id}:${mediaItemKey(mediaItem)}`)
            return firstContextUse === undefined || firstContextUse > row.created_at
        })
        if (!mediaItems.length) continue
        let conversationKeys = messageMediaKeysByConversation.get(row.conversation_id)
        if (!conversationKeys) {
            conversationKeys = new Set<string>()
            messageMediaKeysByConversation.set(row.conversation_id, conversationKeys)
        }
        const visibleMediaItems = mediaItems.filter((mediaItem) => !conversationKeys.has(mediaItemKey(mediaItem)))
        if (!visibleMediaItems.length) continue
        for (const mediaItem of visibleMediaItems) {
            conversationKeys.add(mediaItemKey(mediaItem))
        }
        const conversationSources = sources.get(row.conversation_id) ?? []
        conversationSources.push({ messageId: row.id, conversationId: row.conversation_id, createdAt: row.created_at, mediaItems: visibleMediaItems })
        sources.set(row.conversation_id, conversationSources)
    }
    return sources
}

/**
 * Generated media across all conversations, newest first. Results are kept per
 * conversation and rescanned only when that conversation's messages change
 * (tracked by triggers in message_versions). A write from another connection
 * discards everything, since its changes may not have been seen.
 */
function scanMediaSources(db: Database.Database): GeneratedMediaSource[] {
    const dataVersion = db.pragma('data_version', { simple: true }) as number
    const versions = new Map((db.prepare('SELECT conversation_id, version FROM message_versions').all() as Array<{ conversation_id: string; version: number }>)
        .map((row) => [row.conversation_id, row.version]))
    let cache = mediaScanCache.get(db)
    if (!cache || cache.dataVersion !== dataVersion) {
        cache = { dataVersion, versions, sources: scanMediaSourcesIn(db) }
        mediaScanCache.set(db, cache)
    } else {
        for (const [conversationId, version] of versions) {
            if (cache.versions.get(conversationId) === version) continue
            const rescanned = scanMediaSourcesIn(db, conversationId).get(conversationId)
            if (rescanned) cache.sources.set(conversationId, rescanned)
            else cache.sources.delete(conversationId)
        }
        for (const conversationId of cache.sources.keys()) {
            if (!versions.has(conversationId)) cache.sources.delete(conversationId)
        }
        cache.versions = versions
    }
    return [...cache.sources.values()].flat().sort((a, b) => b.createdAt - a.createdAt
        || (a.messageId < b.messageId ? 1 : a.messageId > b.messageId ? -1 : 0))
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
        const queryLimit = searchQuery ? -1 : Math.max(limit + offset, limit)
        const typeFilter = parseTypeFilter(req.query.types)
        // Per-kind totals need every kind; callers that skip them (totals=0) pay only for the kinds they list.
        const includeTotals = req.query.totals !== '0'
        const builds = (kind: ActivityKind) => includeTotals || !typeFilter || typeFilter.has(kind)
        const statusFilter = req.query.status?.trim() || null
        const items: ActivityItem[] = []
        const activeInstancesByIdentity = new Map<string, ReturnType<typeof listActiveInstances>[number]>()
        for (const instance of listActiveInstances()) {
            const identity = instance.conversationId ? `conversation:${instance.conversationId}` : `instance:${instance.id}`
            const existing = activeInstancesByIdentity.get(identity)
            if (!existing || instance.status === 'awaiting-approval') {
                activeInstancesByIdentity.set(identity, instance)
            }
        }
        const activeInstances = [...activeInstancesByIdentity.values()]
        const activeConversationIds = new Set(
            activeInstances
                .filter((instance) => instance.conversationId)
                .map((instance) => instance.conversationId!)
        )

        for (const instance of activeInstances) {
            const typeLabel = instance.type === 'multi-agent'
                ? 'Multi-agent'
                : instance.type.charAt(0).toUpperCase() + instance.type.slice(1)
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
                sourceLabel: `${typeLabel} instance`,
                instanceType: instance.type,
                model: instance.model,
            })
        }

        if (builds('cron')) {
            const cronRows = db.prepare(
                "SELECT id, title, agent_id, created_at, updated_at FROM conversations WHERE origin = 'cron' ORDER BY updated_at DESC LIMIT ?"
            ).all(queryLimit) as { id: string; title: string | null; agent_id: string | null; created_at: number; updated_at: number }[]
            for (const row of cronRows) {
                if (activeConversationIds.has(row.id)) continue
                const title = row.title && row.title !== 'New Chat'
                    ? row.title
                    : 'Cron job finished'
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
                    sourceLabel: 'Cron',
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
                 WHERE c.origin = 'chat' AND c.temporary = 0
                 ORDER BY c.updated_at DESC
                 LIMIT ?`
            ).all(queryLimit) as {
                id: string
                title: string | null
                agent_id: string | null
                created_at: number
                updated_at: number
                last_user_message: string | null
            }[]

            for (const row of chatRows) {
                if (activeConversationIds.has(row.id)) continue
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
                 WHERE c.origin = 'channel'
                 ORDER BY c.updated_at DESC
                 LIMIT ?`
            ).all(queryLimit) as {
                id: string
                title: string | null
                agent_id: string | null
                created_at: number
                updated_at: number
                last_user_message: string | null
            }[]

            for (const row of channelRows) {
                if (activeConversationIds.has(row.id)) continue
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
            const conversationsById = new Map((db.prepare('SELECT id, title, agent_id FROM conversations').all() as Array<{ id: string; title: string | null; agent_id: string | null }>)
                .map((row) => [row.id, row]))
            for (const source of scanMediaSources(db)) {
                const conversation = conversationsById.get(source.conversationId)
                if (!conversation) continue
                items.push({
                    id: `media:${source.messageId}`,
                    kind: 'media',
                    title: source.mediaItems.length === 1 ? `Generated ${source.mediaItems[0].label}` : `Generated ${source.mediaItems.length} files`,
                    description: conversation.title || 'Assistant response',
                    createdAt: source.createdAt,
                    agentId: conversation.agent_id,
                    ...agentInfo(conversation.agent_id),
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
                 ORDER BY MAX(mfi.last_indexed_at, mfi.created_at) DESC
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
                if (!createdAt) continue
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
                ORDER BY updated_at DESC LIMIT ?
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
            for (const run of listDreamRuns(queryLimit)) {
                // Checked before building memory diffs, the expensive part of each run.
                if (statusFilter && run.status !== statusFilter) continue
                const changes = JSON.parse(run.changes_json) as DreamChange[]
                const changeSummary = changes.length
                    ? `${changes.length} memory change${changes.length === 1 ? '' : 's'}`
                    : 'No new memories'

                const conversation = db
                    .prepare('SELECT title FROM conversations WHERE id = ?')
                    .get(run.conversation_id) as { title: string | null } | undefined

                const conversationTitle = conversation?.title || 'Untitled conversation'

                items.push({
                    id: `dream:${run.id}`,
                    kind: 'dream',
                    title: `Dream review - ${conversationTitle}`,
                    description: `${run.reviewed_count} message excerpts reviewed · ${changeSummary}${run.error ? ` · ${run.error}` : ''}`,
                    createdAt: run.updated_at,
                    agentId: null,
                    agentName: null,
                    agentIconUrl: null,
                    conversationId: run.conversation_id,
                    conversationTitle,
                    status: run.status,
                    sourceId: run.id,
                    sourceLabel: 'Dream',
                    model: run.model,
                    dreamChanges: changes.map(dreamChangeForActivity),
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
        const filtered = searched.filter((item) => !typeFilter || typeFilter.has(item.kind))
        const sorted = filtered
            .sort((a, b) => {
                const aActive = a.status === 'running' || a.status === 'awaiting-approval'
                const bActive = b.status === 'running' || b.status === 'awaiting-approval'
                const aActiveInstance = a.kind === 'instance' && aActive
                const bActiveInstance = b.kind === 'instance' && bActive
                if (aActiveInstance !== bActiveInstance) return aActiveInstance ? -1 : 1
                if (aActive !== bActive) return aActive ? -1 : 1
                return b.createdAt - a.createdAt
            })
        const page = sorted.slice(offset, offset + limit)

        return { items: page, hasMore: offset + limit < sorted.length, total: sorted.length, ...(includeTotals ? { totalsByKind } : {}) }
    })
}
