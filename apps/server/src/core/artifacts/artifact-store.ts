import type {
    ArtifactDataChange,
    ArtifactDetail,
    ArtifactSummary,
    ArtifactType,
    ArtifactVersionContent,
    ArtifactVersionInfo,
} from '@shared/types'
import { nanoid } from 'nanoid'
import { getDb } from '../../db/database.js'

/**
 * Artifacts are standalone pages, documents and diagrams the assistant builds
 * (calculators, converters, reports, charts). Every change is a new version;
 * the source lives in SQLite, so artifacts need no files on disk.
 */

export const ARTIFACT_TYPES: readonly ArtifactType[] = ['html', 'react', 'svg', 'mermaid', 'markdown']
export const MAX_ARTIFACT_BYTES = 1024 * 1024
export const MAX_ARTIFACT_TITLE_CHARS = 120
/** Room for the characters the page itself allows (see artifact-render.ts), at up to three bytes each. */
export const MAX_ARTIFACT_DATA_BYTES = 4 * 1024 * 1024

export function isArtifactType(value: unknown): value is ArtifactType {
    return typeof value === 'string' && (ARTIFACT_TYPES as readonly string[]).includes(value)
}

export function normalizeArtifactTitle(title: string): string {
    return title.replace(/\s+/g, ' ').trim().slice(0, MAX_ARTIFACT_TITLE_CHARS)
}

interface ArtifactRow {
    id: string
    title: string
    type: ArtifactType
    current_version: number
    conversation_id: string | null
    conversation_title: string | null
    project_id: string | null
    created_at: number
    updated_at: number
}

interface VersionRow {
    artifact_id: string
    version: number
    title: string
    content: string
    message_id: string | null
    created_at: number
}

const SUMMARY_SELECT = `
    SELECT a.id, a.title, a.type, a.current_version, a.conversation_id, c.title AS conversation_title,
           a.project_id, a.created_at, a.updated_at
    FROM artifacts a
    LEFT JOIN conversations c ON c.id = a.conversation_id`

function toSummary(row: ArtifactRow): ArtifactSummary {
    return {
        id: row.id,
        title: row.title,
        type: row.type,
        currentVersion: row.current_version,
        conversationId: row.conversation_id,
        conversationTitle: row.conversation_title,
        projectId: row.project_id,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    }
}

function toVersionInfo(row: Pick<VersionRow, 'version' | 'title' | 'created_at' | 'message_id'>): ArtifactVersionInfo {
    return { version: row.version, title: row.title, createdAt: row.created_at, messageId: row.message_id }
}

export interface CreateArtifactInput {
    title: string
    type: ArtifactType
    content: string
    conversationId?: string | null
    projectId?: string | null
    messageId?: string | null
    toolCallId?: string | null
}

export function createArtifact(input: CreateArtifactInput): ArtifactVersionContent {
    const db = getDb()
    const id = nanoid(12)
    const now = Date.now()
    const title = normalizeArtifactTitle(input.title) || 'Untitled'
    // A chat may have been deleted while the run was going; keep the artifact anyway.
    const conversationId = input.conversationId && db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(input.conversationId)
        ? input.conversationId : null
    const projectId = input.projectId && db.prepare('SELECT 1 FROM projects WHERE id = ?').get(input.projectId)
        ? input.projectId : null
    db.transaction(() => {
        db.prepare(`INSERT INTO artifacts (id, conversation_id, project_id, title, type, current_version, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 1, ?, ?)`).run(id, conversationId, projectId, title, input.type, now, now)
        db.prepare(`INSERT INTO artifact_versions (artifact_id, version, title, content, message_id, tool_call_id, created_at)
            VALUES (?, 1, ?, ?, ?, ?, ?)`).run(id, title, input.content, input.messageId ?? null, input.toolCallId ?? null, now)
    })()
    return { artifactId: id, type: input.type, version: 1, title, content: input.content, createdAt: now, messageId: input.messageId ?? null }
}

export interface AddVersionInput {
    content: string
    title?: string
    messageId?: string | null
    toolCallId?: string | null
}

/** Save a new version and make it current. Returns null when the artifact is gone. */
export function addArtifactVersion(id: string, input: AddVersionInput): ArtifactVersionContent | null {
    const db = getDb()
    return db.transaction(() => {
        const row = db.prepare('SELECT type, title, current_version FROM artifacts WHERE id = ?').get(id) as
            { type: ArtifactType; title: string; current_version: number } | undefined
        if (!row) return null
        const latest = (db.prepare('SELECT MAX(version) AS version FROM artifact_versions WHERE artifact_id = ?').get(id) as { version: number | null }).version ?? 0
        const version = latest + 1
        const title = (input.title && normalizeArtifactTitle(input.title)) || row.title
        const now = Date.now()
        db.prepare(`INSERT INTO artifact_versions (artifact_id, version, title, content, message_id, tool_call_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, version, title, input.content, input.messageId ?? null, input.toolCallId ?? null, now)
        db.prepare('UPDATE artifacts SET current_version = ?, title = ?, updated_at = ? WHERE id = ?').run(version, title, now, id)
        return { artifactId: id, type: row.type, version, title, content: input.content, createdAt: now, messageId: input.messageId ?? null }
    })()
}

export function getArtifact(id: string): ArtifactDetail | null {
    const db = getDb()
    const row = db.prepare(`${SUMMARY_SELECT} WHERE a.id = ?`).get(id) as ArtifactRow | undefined
    if (!row) return null
    const versions = db.prepare(`SELECT version, title, created_at, message_id FROM artifact_versions
        WHERE artifact_id = ? ORDER BY version`).all(id) as VersionRow[]
    const hasSavedData = Boolean(db.prepare('SELECT 1 FROM artifact_data WHERE artifact_id = ? LIMIT 1').get(id))
    return { ...toSummary(row), versions: versions.map(toVersionInfo), hasSavedData }
}

/** A version's source; the current version when none is given. */
export function getArtifactVersion(id: string, version?: number): ArtifactVersionContent | null {
    const db = getDb()
    const artifact = db.prepare('SELECT type, current_version FROM artifacts WHERE id = ?').get(id) as
        { type: ArtifactType; current_version: number } | undefined
    if (!artifact) return null
    const row = db.prepare(`SELECT artifact_id, version, title, content, message_id, created_at FROM artifact_versions
        WHERE artifact_id = ? AND version = ?`).get(id, version ?? artifact.current_version) as VersionRow | undefined
    if (!row) return null
    return { ...toVersionInfo(row), artifactId: row.artifact_id, type: artifact.type, content: row.content }
}

export interface ListArtifactsOptions {
    conversationId?: string
    projectId?: string
    type?: ArtifactType
    search?: string
    limit?: number
    offset?: number
}

export function listArtifacts(options: ListArtifactsOptions = {}): { items: ArtifactSummary[]; total: number } {
    const db = getDb()
    const conditions: string[] = []
    const params: unknown[] = []
    if (options.conversationId) { conditions.push('a.conversation_id = ?'); params.push(options.conversationId) }
    if (options.projectId) { conditions.push('a.project_id = ?'); params.push(options.projectId) }
    if (options.type) { conditions.push('a.type = ?'); params.push(options.type) }
    const search = options.search?.trim()
    if (search) {
        const pattern = `%${search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
        conditions.push("(a.title LIKE ? ESCAPE '\\' OR c.title LIKE ? ESCAPE '\\')")
        params.push(pattern, pattern)
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const limit = Math.max(1, options.limit ?? 60)
    const offset = Math.max(0, options.offset ?? 0)
    const rows = db.prepare(`${SUMMARY_SELECT} ${where} ORDER BY a.updated_at DESC, a.id LIMIT ? OFFSET ?`)
        .all(...params, limit, offset) as ArtifactRow[]
    const total = (db.prepare(`SELECT COUNT(*) AS count FROM artifacts a LEFT JOIN conversations c ON c.id = a.conversation_id ${where}`)
        .get(...params) as { count: number }).count
    return { items: rows.map(toSummary), total }
}

export function renameArtifact(id: string, title: string): ArtifactSummary | null {
    const normalized = normalizeArtifactTitle(title)
    if (!normalized) return null
    const db = getDb()
    const result = db.prepare('UPDATE artifacts SET title = ?, updated_at = ? WHERE id = ?').run(normalized, Date.now(), id)
    if (!result.changes) return null
    const row = db.prepare(`${SUMMARY_SELECT} WHERE a.id = ?`).get(id) as ArtifactRow
    return toSummary(row)
}

export function deleteArtifact(id: string): boolean {
    return getDb().prepare('DELETE FROM artifacts WHERE id = ?').run(id).changes > 0
}

// ─── Saved data ───────────────────────────────────────────

/** What an artifact keeps in localStorage. All versions share it, so a change to the page keeps the user's data. */
export function getArtifactData(id: string): [key: string, value: string][] {
    const rows = getDb().prepare('SELECT key, value FROM artifact_data WHERE artifact_id = ? ORDER BY rowid').all(id) as { key: string; value: string }[]
    return rows.map(({ key, value }) => [key, value])
}

/** Apply changes to single keys, so two open views of an artifact do not undo each other's. All or nothing. */
export function saveArtifactData(id: string, changes: ArtifactDataChange[]): 'saved' | 'missing' | 'too-large' {
    const db = getDb()
    const apply = db.transaction(() => {
        if (!db.prepare('SELECT 1 FROM artifacts WHERE id = ?').get(id)) return 'missing'
        const remove = db.prepare('DELETE FROM artifact_data WHERE artifact_id = ? AND key = ?')
        const set = db.prepare(`INSERT INTO artifact_data (artifact_id, key, value) VALUES (?, ?, ?)
            ON CONFLICT (artifact_id, key) DO UPDATE SET value = excluded.value`)
        for (const [key, value] of changes) {
            if (value === null) remove.run(id, key)
            else set.run(id, key, value)
        }
        const { bytes } = db.prepare('SELECT SUM(octet_length(key) + octet_length(value)) AS bytes FROM artifact_data WHERE artifact_id = ?').get(id) as { bytes: number | null }
        if ((bytes ?? 0) > MAX_ARTIFACT_DATA_BYTES) throw new DataTooLargeError()
        return 'saved'
    })
    try {
        return apply()
    } catch (error) {
        if (error instanceof DataTooLargeError) return 'too-large'
        throw error
    }
}

/** Thrown inside the transaction to roll it back. */
class DataTooLargeError extends Error {}

export function clearArtifactData(id: string): void {
    getDb().prepare('DELETE FROM artifact_data WHERE artifact_id = ?').run(id)
}
