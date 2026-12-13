import type Database from 'better-sqlite3'
import { existsSync } from 'fs'
import type { ContentBlock, MediaItem } from '@shared/types'
import { isMediaMakerName, isRetrievalToolName } from '../agent/execution/tool-media.js'
import { messageRowText } from '../chat/transcript.js'
import { extractFilePathFromFileUrl } from './media-files.js'

// Tool rows keep their full text only in content blocks. Matching the raw JSON
// is a cheap superset filter; the exact text is checked per row afterwards.
const toolTextPrefilter = "CASE WHEN role = 'tool' THEN COALESCE(content_blocks_json, content) ELSE content END"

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
    String.raw`/api/files\?path=([^)\]\s"'<>]+)|(?:^|\s)(/(?!api/files\?)[^\s"'<>]+\.(?:${mediaFileExtensionPattern}))\b`,
    'gi'
)

/** Text right before a path that says the file was just made, such as "Created DOCX document: ". */
const createdFilePrefixPattern = /\b(?:created|generated|exported|rendered|written|saved)\b(?! read-only)(?:(?![.!?]\s)[^\n]){0,80}$/i

function mediaItemsFromBlocks(value: string | null): MediaItem[] {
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

function mediaItemFromPath(path: string, kind: MediaItem['kind']): MediaItem {
    const label = path.split('/').pop() || (kind === 'file' ? 'file' : kind)
    const ext = (label.split('.').pop() || kind).toUpperCase()
    return {
        href: `/api/files?path=${encodeURIComponent(path)}`,
        label,
        kind,
        ext,
    }
}

function mediaItemFromUrl(url: string, kind: MediaItem['kind']): MediaItem {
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

function mediaItemKey(mediaItem: MediaItem): string {
    try {
        const parsed = new URL(mediaItem.href, 'http://local')
        const path = parsed.searchParams.get('path')
        if (path) return `path:${path}`
    } catch {
        // Fall through to href-based matching.
    }
    return `href:${mediaItem.href}`
}

function dedupeMediaItems(mediaItems: MediaItem[]): MediaItem[] {
    const seen = new Set<string>()
    const unique: MediaItem[] = []
    for (const mediaItem of mediaItems) {
        const key = mediaItemKey(mediaItem)
        if (seen.has(key)) continue
        seen.add(key)
        unique.push(mediaItem)
    }
    return unique
}

function mediaKindFromPath(path: string): MediaItem['kind'] {
    const ext = (path.split('.').pop() || '').toLowerCase()
    if (IMAGE_EXTENSIONS.has(ext)) return 'image'
    if (VIDEO_EXTENSIONS.has(ext)) return 'video'
    if (AUDIO_EXTENSIONS.has(ext)) return 'audio'
    return 'file'
}

interface FileMention {
    item: MediaItem
    /** An /api/files link, not a bare path. */
    linked: boolean
    /** The text right before it says the file was just made. */
    created: boolean
}

function fileMentionsFromText(text: string): FileMention[] {
    const mentions: FileMention[] = []
    for (const match of (text || '').matchAll(fileLinkPattern)) {
        let path = match[2]
        if (match[1]) {
            try {
                path = decodeURIComponent(match[1])
            } catch {
                continue
            }
        }
        if (!path) continue
        mentions.push({
            item: mediaItemFromPath(path, mediaKindFromPath(path)),
            linked: Boolean(match[1]),
            created: createdFilePrefixPattern.test(text.slice(Math.max(0, match.index - 200), match.index + 1)),
        })
    }
    return mentions
}

interface MediaMessageRow {
    id: string
    conversation_id: string
    role: string
    content: string
    content_blocks_json: string | null
    tool_call_id: string | null
    generated_media: number
    created_at: number
}

/**
 * The media and documents a message made. Everything else it names or shows
 * (downloads, search results, screenshots, files it read) is context.
 */
function generatedItems(row: MediaMessageRow, toolName: string | undefined): MediaItem[] {
    const media = mediaItemsFromBlocks(row.content_blocks_json)
    const mentions = fileMentionsFromText(row.content)
    if (row.role === 'assistant') {
        // A reply hands a document over with a link; a bare path only talks about one.
        return dedupeMediaItems([...media, ...mentions.filter((mention) => mention.linked && mention.item.kind === 'file').map((mention) => mention.item)])
    }
    if (row.role !== 'tool') return []
    const retrieval = toolName !== undefined && isRetrievalToolName(toolName)
    return dedupeMediaItems([
        ...(row.generated_media === 1 || (toolName !== undefined && isMediaMakerName(toolName)) ? media : []),
        ...(retrieval ? [] : mentions.filter((mention) => mention.created && mention.item.kind === 'file').map((mention) => mention.item)),
    ])
}

/** Whether the file behind a local link is gone; remote and inline media cannot be checked. */
function isMissingLocalFile(mediaItem: MediaItem): boolean {
    const path = extractFilePathFromFileUrl(mediaItem.href)
    return path !== null && !existsSync(path)
}

interface MediaSource {
    messageId: string
    conversationId: string
    createdAt: number
    mediaItems: MediaItem[]
}

interface MediaScanCache {
    dataVersion: number
    versions: Map<string, number>
    sources: Map<string, MediaSource[]>
}

// Keyed by connection, so a reopened or restored database never sees another one's scan.
const mediaScanCache = new WeakMap<Database.Database, MediaScanCache>()

/**
 * Find generated media in message history, grouped by conversation, newest first. Every
 * rule here (first context use, per-chat deduplication) is scoped to one
 * conversation, so `conversationId` narrows the scan without changing results.
 */
function scanMediaSourcesIn(db: Database.Database, conversationId?: string): Map<string, MediaSource[]> {
    const params = conversationId ? [conversationId] : []
    const conversationFilter = conversationId ? 'conversation_id = ? AND ' : ''
    const toolNames = new Map<string, Map<string, string>>()
    const toolNameOf = (row: MediaMessageRow): string | undefined => {
        if (row.role !== 'tool' || !row.tool_call_id) return undefined
        let names = toolNames.get(row.conversation_id)
        if (!names) {
            names = new Map((db.prepare(
                `SELECT json_extract(call.value, '$.id') AS id, json_extract(call.value, '$.function.name') AS name
                 FROM messages m, json_each(CASE WHEN json_valid(m.tool_calls_json) THEN m.tool_calls_json ELSE '[]' END) AS call
                 WHERE m.conversation_id = ? AND m.tool_calls_json IS NOT NULL`
            ).all(row.conversation_id) as { id: string | null; name: string | null }[])
                .flatMap((call) => call.id && call.name ? [[call.id, call.name] as const] : []))
            toolNames.set(row.conversation_id, names)
        }
        return names.get(row.tool_call_id)
    }

    const rows = db.prepare(
        `SELECT id, conversation_id, role, content, content_blocks_json, tool_call_id, generated_media, created_at
         FROM messages
         WHERE ${conversationFilter}role IN ('user', 'assistant', 'tool')
           AND (content_blocks_json LIKE '%"type":"image"%' OR content_blocks_json LIKE '%"type":"video"%' OR content_blocks_json LIKE '%"type":"audio"%'
             OR ${toolTextPrefilter} LIKE '%/api/files?path=%' OR ${toolTextPrefilter} GLOB '*/*.*')
         ORDER BY created_at DESC, id DESC`
    )

    // Remember when uploads and other context first appeared, so replies that
    // repeat them are filtered too.
    const contextFirstSeen = new Map<string, number>()
    for (const row of rows.iterate(...params) as Iterable<MediaMessageRow>) {
        if (row.role === 'assistant') continue
        row.content = messageRowText(row)
        const made = new Set(generatedItems(row, toolNameOf(row)).map(mediaItemKey))
        for (const mediaItem of [...mediaItemsFromBlocks(row.content_blocks_json), ...fileMentionsFromText(row.content).map((mention) => mention.item)]) {
            const itemKey = mediaItemKey(mediaItem)
            if (made.has(itemKey)) continue
            const key = `${row.conversation_id}:${itemKey}`
            const previous = contextFirstSeen.get(key)
            if (previous === undefined || row.created_at < previous) contextFirstSeen.set(key, row.created_at)
        }
    }

    const sources = new Map<string, MediaSource[]>()
    const seenByConversation = new Map<string, Set<string>>()
    // The whole history is scanned and paginated later. A bounded window of
    // messages would let ordinary replies push older media out of history and
    // could report hasMore=false before it is reached.
    for (const row of rows.iterate(...params) as Iterable<MediaMessageRow>) {
        if (row.role === 'user') continue
        row.content = messageRowText(row)
        const seen = seenByConversation.get(row.conversation_id) ?? new Set<string>()
        const mediaItems = generatedItems(row, toolNameOf(row)).filter((mediaItem) => {
            const firstContextUse = contextFirstSeen.get(`${row.conversation_id}:${mediaItemKey(mediaItem)}`)
            return (firstContextUse === undefined || firstContextUse > row.created_at) && !seen.has(mediaItemKey(mediaItem))
        })
        if (!mediaItems.length) continue
        for (const mediaItem of mediaItems) seen.add(mediaItemKey(mediaItem))
        seenByConversation.set(row.conversation_id, seen)
        const conversationSources = sources.get(row.conversation_id) ?? []
        conversationSources.push({ messageId: row.id, conversationId: row.conversation_id, createdAt: row.created_at, mediaItems })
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
function scanMediaSources(db: Database.Database): MediaSource[] {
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

export interface GeneratedMedia extends MediaSource {
    conversationTitle: string | null
    agentId: string | null
    projectId: string | null
}

/** Media and documents made in chats, newest first, without files that are gone and without incognito chats. */
export function listGeneratedMedia(db: Database.Database): GeneratedMedia[] {
    const conversations = new Map((db.prepare('SELECT id, title, agent_id, project_id FROM conversations WHERE temporary = 0').all() as
        { id: string; title: string | null; agent_id: string | null; project_id: string | null }[]).map((row) => [row.id, row]))
    return scanMediaSources(db).flatMap((source) => {
        const conversation = conversations.get(source.conversationId)
        const mediaItems = conversation ? source.mediaItems.filter((mediaItem) => !isMissingLocalFile(mediaItem)) : []
        if (!conversation || !mediaItems.length) return []
        return [{ ...source, mediaItems, conversationTitle: conversation.title, agentId: conversation.agent_id, projectId: conversation.project_id }]
    })
}
