import type { FastifyInstance } from 'fastify'
import { getDb } from '../db/database.js'
import { isConversationCompacting } from '../core/agent/context-compactor.js'
import { getLatestPlanningState } from '../core/agent/planning-state.js'
import { getAgent } from '../core/agents/agent-store.js'
import { nanoid } from 'nanoid'
import { existsSync, readFileSync, unlinkSync } from 'fs'
import { basename, extname, resolve } from 'path'
import {
    cleanupConversationMedia,
    mediaFileUrlToDataUrl,
    extractFilePathFromFileUrl,
    getConversationMediaDir,
    materializeMediaFiles,
    toFileUrl,
    type MediaKind,
} from '../core/media/media-files.js'
import { deleteConversationFolders } from '../core/tools/conversation-folders.js'
import { collectOrphanedAttachmentAssets, preserveReferencedAttachmentAssets } from '../core/media/attachment-store.js'
import { discardStagedChatAttachments, listStagedChatAttachments } from '../core/media/staged-attachments.js'
import { defaultMemorySelection } from '../core/memory/memory-folder-scope.js'
import { buildInitialExecutionConfig, parseExecutionConfig } from '../core/chat/run-config.js'
import type { ContentBlock, ConversationExecutionConfig, McpElicitation, MessageToolCall, PermissionMode, UserQuestion } from '@shared/types'
import { getPermissionMode, isPermissionMode, setPermissionMode } from '../core/chat/permission-mode.js'
import { invalidateDreamConversation } from '../core/memory/dream-worker.js'
import { getProject, setConversationProject } from '../core/projects/project-store.js'
import type { ToolBehaviorAnnotations } from '../core/gateway/providers/base.provider.js'
import type { ShellApprovalDetails } from '../core/agent/hitl-gate.js'
import { cancelCronRunsByConversation, deleteCronJob, getPendingWait, getWaitJobsForConversation, getWaitResumeTimes, unscheduleCronJob } from '../core/triggers/cron-scheduler.js'
import { cancelExecutionsByConversation } from '../core/chat/active-executions.js'
import { pauseChatQueue } from '../core/chat/message-queue.js'
import { latestMessageEventSequence } from '../core/chat/transcript.js'
import { cancelPostActions } from '../core/agent/post-execution.js'
import { getEventBus } from '../core/telemetry/event-bus.js'
import { searchMessages } from '../core/chat/message-search.js'

/** Add `wait_until`: when a conversation waiting on schedule_wait resumes, or null. */
function withWaitResumeTimes<T extends { id: string }>(rows: T[]): Array<T & { wait_until: number | null }> {
    const resumeTimes = getWaitResumeTimes(rows.map((row) => row.id))
    return rows.map((row) => ({ ...row, wait_until: resumeTimes.get(row.id) ?? null }))
}

function escapeSqlLike(value: string): string {
    return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

function parseMessageBlocks(json: string | null): ContentBlock[] {
    if (!json) return []
    try {
        const blocks = JSON.parse(json) as unknown
        return Array.isArray(blocks) ? blocks as ContentBlock[] : []
    } catch { return [] }
}

function parseMessageToolCalls(json: string | null): { ids?: string[]; calls?: MessageToolCall[] } {
    if (!json) return {}
    try {
        const calls = JSON.parse(json) as unknown
        if (!Array.isArray(calls)) return {}
        const ids: string[] = []
        const parsed = calls.flatMap((call) => {
            if (!call || typeof call !== 'object' || typeof call.id !== 'string') return []
            ids.push(call.id)
            const details = call.function ?? call
            if (typeof details.name !== 'string' || typeof details.arguments !== 'string') return []
            return [{ id: call.id, name: details.name, arguments: details.arguments }]
        })
        return { ids: ids.length ? ids : undefined, calls: parsed.length ? parsed : undefined }
    } catch { return {} }
}

async function cloneMediaBlocks(blocks: ContentBlock[], conversationId: string): Promise<ContentBlock[]> {
    const cloned: ContentBlock[] = []
    for (const block of blocks) {
        if (block.type === 'image' || block.type === 'video' || block.type === 'audio') {
            try {
                const files = await materializeMediaFiles([block.url], conversationId, block.type as MediaKind)
                cloned.push(...files.map((file) => ({ type: block.type, mediaId: file.url, url: file.url })))
            } catch {
                // Skip missing or unreadable media.
            }
        } else {
            cloned.push(block)
        }
    }
    return cloned
}

/** Delete media files and attachment vectors referenced by conversations. */
async function cleanupConversationMediaAndIndexes(conversationIds: string[]): Promise<void> {
    const db = getDb()
    preserveReferencedAttachmentAssets(conversationIds)
    for (const convId of conversationIds) {
        await discardStagedChatAttachments(convId)
        const rows = db.prepare(
            'SELECT content_blocks_json FROM messages WHERE conversation_id = ?'
        ).all(convId) as { content_blocks_json: string | null }[]

        for (const row of rows) {
            for (const block of parseMessageBlocks(row.content_blocks_json)) {
                if (block.type === 'image') {
                    // Extract file path from /api/files?path=<encoded_path>
                    const filePath = extractFilePathFromFileUrl(block.url)
                    if (filePath) {
                        try { unlinkSync(filePath) } catch { /* file may already be gone */ }
                    }
                }
            }
        }

        cleanupConversationMedia(convId)
        await deleteConversationFolders(convId)
    }
    await collectOrphanedAttachmentAssets()
}

/** Delete one conversation with its messages, plans, approvals and files. */
async function deleteConversationById(id: string): Promise<void> {
    const db = getDb()
    await cleanupConversationMediaAndIndexes([id])
    await invalidateDreamConversation(id)
    db.prepare('DELETE FROM run_plans WHERE conversation_id = ?').run(id)
    db.prepare('DELETE FROM session_tool_approvals WHERE conversation_id = ?').run(id)
    db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(id)
    db.prepare('DELETE FROM conversations WHERE id = ?').run(id)
}

/**
 * Delete incognito chats left behind by a closed tab. No run survives a
 * restart, so every temporary chat is abandoned by the time the server starts.
 */
export async function purgeTemporaryConversations(): Promise<void> {
    const ids = getDb().prepare('SELECT id FROM conversations WHERE temporary = 1').all() as { id: string }[]
    if (!ids.length) return
    for (const { id } of ids) await deleteConversationById(id)
    await collectOrphanedAttachmentAssets()
}

export async function registerConversationRoutes(app: FastifyInstance): Promise<void> {
    // POST /api/chat/conversations — create
    app.post<{ Body: { title?: string; agentId?: string; maWorkspaceId?: string; projectId?: string | null; origin?: string; executionConfig?: ConversationExecutionConfig; temporary?: boolean; permissionMode?: PermissionMode } }>('/conversations', async (req, reply) => {
        const { title, agentId, maWorkspaceId, origin, executionConfig } = req.body
        const temporary = req.body.temporary === true
        const projectId = req.body.projectId || null
        if (projectId && !getProject(projectId)) return reply.status(404).send({ error: 'Project not found' })
        const db = getDb()
        const id = nanoid()
        const now = Date.now()
        const agent = agentId ? getAgent(agentId) : null
        const memoryFolderIds = defaultMemorySelection(agentId ?? null, projectId ? getProject(projectId)?.memoryFolderId : null)
        const initialExecutionConfig = executionConfig ?? buildInitialExecutionConfig({ agent, memoryFolderIds })
        db.prepare(
            'INSERT INTO conversations (id, title, agent_id, ma_workspace_id, project_id, origin, temporary, execution_config_json, metadata_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(id, title || 'New Chat', agentId || null, maWorkspaceId || null, projectId, origin || 'chat', temporary ? 1 : 0, JSON.stringify(initialExecutionConfig), '{}', now, now)
        if (isPermissionMode(req.body.permissionMode)) setPermissionMode(id, req.body.permissionMode)
        return { id, title: title || 'New Chat', agentId: agentId || null, maWorkspaceId: maWorkspaceId || null, projectId, origin: origin || 'chat', temporary, createdAt: now, updatedAt: now }
    })

    // POST /api/chat/conversations/:id/fork — clone config and history through one message
    app.post<{ Params: { id: string }; Body: { messageId: string } }>(
        '/conversations/:id/fork',
        async (req, reply) => {
            const { id: sourceConversationId } = req.params
            const { messageId } = req.body
            if (!messageId) return reply.status(400).send({ error: 'messageId is required' })

            const db = getDb()
            const source = db.prepare('SELECT * FROM conversations WHERE id = ?').get(sourceConversationId) as {
                id: string
                title: string | null
                agent_id: string | null
                ma_workspace_id: string | null
                project_id: string | null
                origin: string
                execution_config_json: string
                metadata_json: string
            } | undefined
            if (!source) return reply.status(404).send({ error: 'Conversation not found' })

            const forkPoint = db
                .prepare('SELECT rowid AS row_id, created_at FROM messages WHERE id = ? AND conversation_id = ?')
                .get(messageId, sourceConversationId) as { row_id: number; created_at: number } | undefined
            if (!forkPoint) return reply.status(404).send({ error: 'Message not found' })

            const id = nanoid()
            const now = Date.now()
            const title = source.title ? `${source.title} (fork)` : 'Forked Chat'
            const lastContextTokens = (db.prepare(`
                SELECT context_tokens FROM messages
                WHERE conversation_id = ? AND (created_at < ? OR (created_at = ? AND rowid <= ?)) AND context_tokens IS NOT NULL
                ORDER BY created_at DESC, rowid DESC
                LIMIT 1
            `).get(sourceConversationId, forkPoint.created_at, forkPoint.created_at, forkPoint.row_id) as { context_tokens: number } | undefined)?.context_tokens ?? null

            db.prepare(`
                INSERT INTO conversations (
                    id, title, agent_id, ma_workspace_id, project_id, origin, pinned,
                    last_read_at, last_context_tokens, execution_config_json, metadata_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?,
                    json_set(CASE WHEN json_valid(?) THEN ? ELSE '{}' END, '$.titleGenerationPending', 1), ?, ?)
            `).run(
                id,
                title,
                source.agent_id,
                source.ma_workspace_id,
                source.project_id,
                source.origin || 'chat',
                now,
                lastContextTokens,
                source.execution_config_json,
                source.metadata_json,
                source.metadata_json,
                now,
                now,
            )

            const messageRows = db.prepare(`
                SELECT * FROM messages
                WHERE conversation_id = ? AND (created_at < ? OR (created_at = ? AND rowid <= ?))
                ORDER BY created_at ASC, rowid ASC
            `).all(sourceConversationId, forkPoint.created_at, forkPoint.created_at, forkPoint.row_id) as {
                id: string
                role: string
                is_error: number
                content: string
                tool_calls_json: string | null
                tool_call_id: string | null
                provider: string | null
                model: string | null
                prompt_tokens: number | null
                completion_tokens: number | null
                latency_ms: number | null
                agent_id: string | null
                memory_sources_json: string | null
                content_blocks_json: string | null
                reasoning_json: string | null
                turn_context_json: string | null
                context_tokens: number | null
                generated_media: number
                stopped: number
                created_at: number
            }[]

            const messageIdMap = new Map<string, string>()
            const clonedBlocks = new Map<string, ContentBlock[]>()
            const insertMessage = db.prepare(`
                INSERT INTO messages (
                    id, conversation_id, role, content, tool_calls_json, tool_call_id,
                    provider, model, prompt_tokens, completion_tokens, latency_ms,
                    content_blocks_json, reasoning_json, agent_id, memory_sources_json,
                    context_tokens, generated_media, is_error, stopped, turn_context_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `)

            for (const row of messageRows) {
                const nextMessageId = nanoid()
                messageIdMap.set(row.id, nextMessageId)
                const blocks = await cloneMediaBlocks(parseMessageBlocks(row.content_blocks_json), id)
                clonedBlocks.set(row.id, blocks)

                insertMessage.run(
                    nextMessageId,
                    id,
                    row.role,
                    row.content,
                    row.tool_calls_json,
                    row.tool_call_id,
                    row.provider,
                    row.model,
                    row.prompt_tokens,
                    row.completion_tokens,
                    row.latency_ms,
                    JSON.stringify(blocks),
                    row.reasoning_json,
                    row.agent_id,
                    row.memory_sources_json,
                    row.context_tokens,
                    row.generated_media,
                    row.is_error,
                    row.stopped,
                    row.turn_context_json,
                    row.created_at,
                )
            }

            const attachmentRows = db.prepare(`
                SELECT a.*
                FROM message_attachments a
                JOIN messages m ON m.id = a.message_id
                WHERE a.conversation_id = ? AND m.created_at <= ?
                ORDER BY a.created_at ASC
            `).all(sourceConversationId, forkPoint.created_at) as {
                id: string
                message_id: string
                kind: string
                name: string
                original_path: string | null
                text_path: string | null
                size_bytes: number | null
                text_bytes: number | null
                chunk_count: number | null
                metadata_json: string | null
                asset_id: string | null
                created_at: number
            }[]

            const insertAttachment = db.prepare(`
                INSERT INTO message_attachments (
                    id, message_id, conversation_id, kind, name, original_path, text_path,
                    size_bytes, text_bytes, chunk_count, metadata_json, created_at
                    , asset_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `)

            for (const row of attachmentRows) {
                const nextMessageId = messageIdMap.get(row.message_id)
                if (!nextMessageId) continue

                const attachmentId = nanoid()
                insertAttachment.run(
                    attachmentId,
                    nextMessageId,
                    id,
                    row.kind,
                    row.name,
                    row.original_path,
                    row.text_path,
                    row.size_bytes,
                    row.text_bytes,
                    row.chunk_count,
                    row.metadata_json,
                    row.created_at,
                    row.asset_id || row.id,
                )
            }

            // Preserve the event order and message links in the forked transcript.
            const forkSequence = (db.prepare(`
                SELECT sequence FROM chat_events WHERE conversation_id = ?
                  AND json_extract(event_json, '$.type') = 'transcript-item'
                  AND json_extract(event_json, '$.item.id') = ?
                ORDER BY sequence DESC LIMIT 1
            `).get(sourceConversationId, messageId) as { sequence: number } | undefined)?.sequence
            const events = db.prepare(`
                SELECT execution_id, event_json, created_at FROM chat_events
                WHERE conversation_id = ? AND ${forkSequence === undefined ? 'created_at <= ?' : 'sequence <= ?'} ORDER BY sequence
            `).all(sourceConversationId, forkSequence ?? forkPoint.created_at) as Array<{ execution_id: string; event_json: string; created_at: number }>
            const insertEvent = db.prepare('INSERT INTO chat_events (conversation_id, execution_id, event_json, created_at) VALUES (?, ?, ?, ?)')
            for (const row of events) {
                const event = JSON.parse(row.event_json) as Record<string, unknown>
                const item = event.item as { type?: string; id?: string; content?: ContentBlock[] } | undefined
                if (item?.type === 'message') {
                    const sourceId = item.id || ''
                    const mappedId = messageIdMap.get(sourceId)
                    if (!mappedId) continue
                    item.id = mappedId
                    item.content = clonedBlocks.get(sourceId)
                }
                if (typeof event.messageId === 'string') event.messageId = messageIdMap.get(event.messageId) || event.messageId
                event.conversationId = id
                insertEvent.run(id, row.execution_id, JSON.stringify(event), row.created_at)
            }

            return {
                id,
                title,
                agentId: source.agent_id,
                maWorkspaceId: source.ma_workspace_id,
                projectId: source.project_id,
                origin: source.origin || 'chat',
                createdAt: now,
                updatedAt: now,
            }
        }
    )

    // GET /api/chat/uploads — list durable and currently staged document attachments.
    app.get<{ Querystring: { limit?: string; offset?: string; search?: string; projectId?: string } }>('/uploads', async (req) => {
        // Reading the library also recovers processing jobs interrupted by an
        // application restart; progress remains authoritative in SQLite.
        listStagedChatAttachments()
        const db = getDb()
        const limit = Math.max(1, Math.min(100, parseInt(req.query.limit || '60', 10) || 60))
        const offset = Math.max(0, parseInt(req.query.offset || '0', 10) || 0)
        const search = req.query.search?.trim()
        const conditions = ['original_path IS NOT NULL']
        const params: unknown[] = []

        if (search) {
            conditions.push("(name COLLATE NOCASE LIKE ? ESCAPE '\\' OR conversation_title COLLATE NOCASE LIKE ? ESCAPE '\\' OR agent_name COLLATE NOCASE LIKE ? ESCAPE '\\')")
            const pattern = `%${escapeSqlLike(search)}%`
            params.push(pattern, pattern, pattern)
        }
        if (req.query.projectId) {
            conditions.push('project_id = ?')
            params.push(req.query.projectId)
        }

        const uploadsCte = `
            WITH uploads AS (
              SELECT a.id, a.name, a.original_path, a.size_bytes,
                     a.created_at, c.id AS conversation_id, c.title AS conversation_title,
                     c.project_id, c.agent_id, ag.name AS agent_name, 'ready' AS status, NULL AS error, 0 AS staged
              FROM message_attachments a
              JOIN conversations c ON c.id = a.conversation_id
              LEFT JOIN agents ag ON ag.id = c.agent_id
              WHERE a.kind = 'file' AND a.original_path IS NOT NULL
                AND a.id = (SELECT MIN(a2.id) FROM message_attachments a2 WHERE a2.asset_id = a.asset_id)
              UNION ALL
              SELECT s.id, json_extract(s.attachment_json, '$.name'),
                     json_extract(s.attachment_json, '$.originalPath'),
                     COALESCE(json_extract(s.attachment_json, '$.sizeBytes'), 0),
                     s.created_at, c.id, c.title, c.project_id, c.agent_id, ag.name, s.status, s.error, 1 AS staged
              FROM staged_chat_attachments s
              JOIN conversations c ON c.id = s.conversation_id
              LEFT JOIN agents ag ON ag.id = c.agent_id
            )
        `
        const from = `FROM uploads WHERE ${conditions.join(' AND ')}`
        const total = (db.prepare(`${uploadsCte} SELECT COUNT(*) AS count ${from}`).get(...params) as { count: number }).count
        const rows = db.prepare(`
            ${uploadsCte}
            SELECT * ${from}
            ORDER BY created_at DESC, id DESC
            LIMIT ? OFFSET ?
        `).all(...params, limit, offset) as {
            id: string
            name: string
            original_path: string
            size_bytes: number | null
            created_at: number
            conversation_id: string
            conversation_title: string
            agent_id: string | null
            agent_name: string | null
            status: 'processing' | 'ready' | 'failed'
            error: string | null
            staged: number
        }[]

        return {
            items: rows.map((row) => ({
                id: row.id,
                name: row.name,
                href: toFileUrl(row.original_path, row.name),
                ext: extname(row.name).replace(/^\./, '').toLowerCase(),
                sizeBytes: row.size_bytes ?? 0,
                createdAt: row.created_at,
                conversationId: row.conversation_id,
                conversationTitle: row.conversation_title,
                agentId: row.agent_id,
                agentName: row.agent_name,
                status: row.status,
                error: row.error || undefined,
                staged: Boolean(row.staged),
            })),
            total,
        }
    })

    // Resolve library selections to stable server-side references. The send
    // path clones the durable media file without
    // transferring or parsing the file again in the browser.
    app.post<{ Body: { ids?: string[] } }>('/uploads/resolve', async (req, reply) => {
        const ids = Array.isArray(req.body?.ids)
            ? [...new Set(req.body.ids.filter((id): id is string => typeof id === 'string' && id.length > 0))]
            : []
        if (!ids.length) return { files: [] }
        if (ids.length > 100) return reply.status(400).send({ error: 'No more than 100 uploads can be selected' })

        const db = getDb()
        const placeholders = ids.map(() => '?').join(', ')
        const rows = db.prepare(
            `SELECT id, name, original_path, text_path
             FROM message_attachments
             WHERE kind = 'file' AND id IN (${placeholders})`,
        ).all(...ids) as { id: string; name: string; original_path: string | null; text_path: string | null }[]
        const byId = new Map(rows.map((row) => [row.id, row]))
        const files = ids.map((id) => {
            const row = byId.get(id)
            if (!row || !row.original_path || !row.text_path || !existsSync(row.original_path) || !existsSync(row.text_path)) {
                return null
            }
            return { id: row.id, name: row.name, existingAttachmentId: row.id }
        })
        const missing = ids.filter((_, index) => !files[index])
        if (missing.length) {
            return reply.status(404).send({ error: 'One or more selected uploads are no longer available' })
        }
        return { files: files.filter((file): file is NonNullable<typeof file> => file !== null) }
    })

    // Resolve generated media into the same payload shapes as freshly
    // attached chat inputs. Local media URLs are converted server-side so
    // providers never receive browser-only /api/files references.
    app.post<{
        Body: {
            items?: {
                id?: string
                href?: string
                label?: string
                kind?: 'file' | 'image' | 'video' | 'audio'
            }[]
        }
    }>('/media/resolve', async (req, reply) => {
        const selected = Array.isArray(req.body?.items) ? req.body.items : []
        if (selected.length > 100) {
            return reply.status(400).send({ error: 'No more than 100 library items can be selected' })
        }

        const images: { id: string; name: string; url: string }[] = []
        const audio: { id: string; name: string; url: string }[] = []
        const files: { id: string; name: string; content: string }[] = []
        const seen = new Set<string>()

        for (const entry of selected) {
            const id = typeof entry.id === 'string' ? entry.id : ''
            const href = typeof entry.href === 'string' ? entry.href : ''
            const label = typeof entry.label === 'string' ? basename(entry.label) : ''
            const kind = entry.kind
            if (!id || !href || !label || !kind || seen.has(id)) continue
            seen.add(id)

            if (kind === 'video') {
                return reply.status(400).send({ error: 'Videos cannot currently be used as chat context' })
            }

            if (kind === 'file') {
                const path = extractFilePathFromFileUrl(href)
                if (!path || !existsSync(path)) {
                    return reply.status(404).send({ error: `"${label}" is no longer available` })
                }
                const encoded = readFileSync(path).toString('base64')
                files.push({ id, name: label, content: `data:application/octet-stream;base64,${encoded}` })
                continue
            }

            const resolved = mediaFileUrlToDataUrl(href)
            if (!resolved && href.startsWith('/api/files?')) {
                return reply.status(404).send({ error: `"${label}" is no longer available` })
            }
            const item = { id, name: label, url: resolved || href }
            if (kind === 'image') images.push(item)
            else audio.push(item)
        }

        return { images, audio, files }
    })

    // GET /api/chat/conversations — list (optionally filtered by agent_id or ma_workspace_id)
    // Supports pagination via ?limit=N&offset=N — when limit is set, returns { items, total }
    app.get<{ Querystring: { agentId?: string; maWorkspaceId?: string; projectId?: string; excludeProjects?: string; limit?: string; offset?: string; sort?: string; search?: string; filters?: string } }>('/conversations', async (req) => {
        const db = getDb()
        const { agentId, maWorkspaceId, projectId } = req.query
        const limit = req.query.limit ? Math.max(1, Math.min(100, parseInt(req.query.limit, 10) || 20)) : undefined
        const offset = req.query.offset ? Math.max(0, parseInt(req.query.offset, 10) || 0) : 0
        const search = req.query.search?.trim()
        const excerpt = `(SELECT SUBSTR(m.content, 1, 120) FROM messages m WHERE m.conversation_id = conversations.id AND m.role = 'user' ORDER BY m.created_at DESC LIMIT 1) AS last_user_message`
        const orderBy = req.query.sort === 'sidebar'
            ? 'ORDER BY EXISTS(SELECT 1 FROM pending_hitl WHERE pending_hitl.conversation_id = conversations.id) DESC, pinned DESC, updated_at DESC'
            : req.query.sort === 'updated'
                ? 'ORDER BY updated_at DESC'
                : 'ORDER BY pinned DESC, created_at DESC'

        // Incognito chats stay out of every list until they are saved.
        const conditions: string[] = ['temporary = 0']
        const params: unknown[] = []
        if (projectId) {
            conditions.push('project_id = ?')
            params.push(projectId)
        } else if (req.query.excludeProjects === '1') {
            // The sidebar groups project chats under their project instead.
            conditions.push('project_id IS NULL')
        }
        if (maWorkspaceId) {
            conditions.push('ma_workspace_id = ?')
            params.push(maWorkspaceId)
        } else if (agentId) {
            conditions.push('agent_id = ?')
            params.push(agentId)
        } else if (agentId === '') {
            conditions.push('agent_id IS NULL AND ma_workspace_id IS NULL')
        }
        const requestedFilters = new Set((req.query.filters || '').split(',').filter(Boolean))
        const filterConditions: string[] = []
        if (requestedFilters.has('free')) filterConditions.push("(origin = 'chat' AND agent_id IS NULL AND ma_workspace_id IS NULL)")
        if (requestedFilters.has('agents')) filterConditions.push("(origin = 'chat' AND agent_id IS NOT NULL)")
        if (requestedFilters.has('cron')) filterConditions.push("origin = 'cron'")
        if (requestedFilters.has('channel')) filterConditions.push("origin = 'channel'")
        if (filterConditions.length) conditions.push(`(${filterConditions.join(' OR ')})`)
        if (search && search.length >= 2) {
            conditions.push("title COLLATE NOCASE LIKE ? ESCAPE '\\'")
            params.push(`%${escapeSqlLike(search)}%`)
        }
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''

        if (limit !== undefined) {
            const total = (db.prepare(`SELECT COUNT(*) as count FROM conversations ${where}`).get(...params) as { count: number }).count
            const items = db.prepare(`SELECT *, ${excerpt} FROM conversations ${where} ${orderBy} LIMIT ? OFFSET ?`).all(...params, limit, offset) as { id: string }[]
            return { items: withWaitResumeTimes(items), total }
        }

        return withWaitResumeTimes(db.prepare(`SELECT *, ${excerpt} FROM conversations ${where} ${orderBy}`).all(...params) as { id: string }[])
    })

    // GET /api/chat/message-search?q=…&limit=N — full-text search over message text,
    // best matching message per conversation.
    app.get<{ Querystring: { q?: string; limit?: string } }>('/message-search', async (req) => {
        const q = req.query.q?.trim() ?? ''
        if (q.length < 2) return { items: [] }
        const limit = Math.max(1, Math.min(50, parseInt(req.query.limit ?? '', 10) || 20))
        return { items: searchMessages(getDb(), q, limit) }
    })

    // GET /api/chat/conversations/:id/messages — get messages
    app.get<{ Params: { id: string } }>('/conversations/:id/messages', async (req, reply) => {
        const db = getDb()

        // Fetch conversation-level metadata (context tokens + execution config)
        const convRow = db.prepare('SELECT agent_id, project_id, temporary, last_context_tokens, execution_config_json FROM conversations WHERE id = ?').get(req.params.id) as { agent_id: string | null; project_id: string | null; temporary: number; last_context_tokens: number | null; execution_config_json: string } | undefined
        if (!convRow) return reply.status(404).send({ error: 'Conversation not found' })

        const rows = db
            .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC')
            .all(req.params.id) as {
                id: string
                conversation_id: string
                role: string
                is_error: number
                stopped: number
                content: string
                tool_calls_json: string | null
                tool_call_id: string | null
                content_blocks_json: string | null
                memory_sources_json: string | null
                agent_id: string | null
                ma_codename: string | null
                ma_agent_name: string | null
                ma_invocation_id: string | null
                provider: string | null
                model: string | null
                prompt_tokens: number | null
                completion_tokens: number | null
                context_tokens: number | null
                cache_read_tokens: number | null
                latency_ms: number | null
                created_at: number
            }[]

        const attachmentRows = db.prepare(
            'SELECT id, message_id, name, original_path FROM message_attachments WHERE conversation_id = ? ORDER BY created_at ASC'
        ).all(req.params.id) as { id: string; message_id: string; name: string; original_path: string | null }[]
        const sequencedMessageRows = db.prepare(`
            SELECT sequence, execution_id, json_extract(event_json, '$.item.id') AS message_id,
                   json_extract(event_json, '$.item.toolSuccess') AS tool_success
            FROM chat_events
            WHERE conversation_id = ? AND json_extract(event_json, '$.type') = 'transcript-item'
              AND json_extract(event_json, '$.item.type') = 'message'
        `).all(req.params.id) as { sequence: number; execution_id: string; message_id: string; tool_success: number | null }[]
        const eventByMessageId = new Map(sequencedMessageRows.map((row) => [row.message_id, row]))
        // Include outcomes in the message response so rendering does not depend
        // on the separate execution-history request succeeding.
        const resultRows = db.prepare(`
            SELECT json_extract(result.value, '$.callId') AS call_id,
                   json_extract(result.value, '$.success') AS success
            FROM chat_events, json_each(chat_events.event_json, '$.items') AS result
            WHERE conversation_id = ? AND json_extract(event_json, '$.type') = 'tool-results'
            ORDER BY chat_events.sequence
        `).all(req.params.id) as { call_id: string; success: number | null }[]
        const outcomesByCallId = new Map(resultRows.map((row) => [row.call_id, row.success]))
        const attachmentsByMessage = new Map<string, { id: string; name: string; originalPath: string }[]>()
        for (const row of attachmentRows) {
            if (!row.original_path) continue
            const existing = attachmentsByMessage.get(row.message_id) || []
            existing.push({ id: row.id, name: row.name, originalPath: row.original_path })
            attachmentsByMessage.set(row.message_id, existing)
        }

        const executionConfig = parseExecutionConfig(convRow.execution_config_json)

        return {
            conversationAgentId: convRow.agent_id ?? null,
            conversationProjectId: convRow.project_id ?? null,
            temporary: Boolean(convRow.temporary),
            latestEventSequence: latestMessageEventSequence(db, req.params.id),
            compactionInProgress: isConversationCompacting(req.params.id),
            lastContextTokens: convRow.last_context_tokens ?? null,
            executionConfig,
            permissionMode: getPermissionMode(req.params.id),
            messages: rows.map((row) => {
                let agentName: string | undefined
                let agentIconUrl: string | null | undefined
                if (row.agent_id) {
                    try {
                        const agent = getAgent(row.agent_id)
                        if (agent) {
                            agentName = agent.name
                            agentIconUrl = agent.iconUrl || null
                        }
                    } catch { /* agent not found — ignore */ }
                }
                let contextEvidence: unknown | undefined
                try {
                    contextEvidence = row.memory_sources_json ? JSON.parse(row.memory_sources_json) : undefined
                } catch { /* malformed JSON - ignore */ }
                const messageFileAttachments = attachmentsByMessage.get(row.id)?.map((file) => ({
                    id: file.id,
                    name: file.name,
                    href: toFileUrl(file.originalPath, file.name),
                }))
                const blocks = parseMessageBlocks(row.content_blocks_json)
                if (!blocks.length && row.content) blocks.push({ type: 'text', text: row.content })
                const fileBlocks: ContentBlock[] = messageFileAttachments?.map((file) => ({
                    type: 'file', mediaId: file.id, name: file.name, url: file.href,
                })) || []
                const savedTools = parseMessageToolCalls(row.tool_calls_json)
                const toolSuccess = eventByMessageId.get(row.id)?.tool_success ?? (row.tool_call_id ? outcomesByCallId.get(row.tool_call_id) : undefined)
                return {
                    type: 'message' as const,
                    id: row.id,
                    sequence: eventByMessageId.get(row.id)?.sequence,
                    toolCallIds: savedTools.ids,
                    toolCalls: savedTools.calls,
                    toolCallId: row.tool_call_id || undefined,
                    toolSuccess: toolSuccess === 0 ? false : toolSuccess === 1 ? true : undefined,
                    executionId: eventByMessageId.get(row.id)?.execution_id,
                    role: row.role,
                    isError: row.is_error === 1,
                    stopped: row.stopped === 1 || undefined,
                    content: [...blocks, ...fileBlocks],
                    contextEvidence: contextEvidence as import('@shared/types').ContextEvidence[] | undefined,
                    agentId: row.agent_id || undefined,
                    agentName,
                    agentIconUrl,
                    maCodename: row.ma_codename || undefined,
                    maAgentName: row.ma_agent_name || undefined,
                    invocationId: row.ma_invocation_id || undefined,
                    provider: row.provider,
                    model: row.model,
                    promptTokens: row.prompt_tokens,
                    completionTokens: row.completion_tokens,
                    contextTokens: row.context_tokens,
                    cacheReadTokens: row.cache_read_tokens,
                    latencyMs: row.latency_ms,
                    createdAt: row.created_at
                }
            }),
        }
    })

    // Resolve persisted attachments before retrying/editing a message. Stored
    // /api/files URLs are only browser-facing references and cannot be sent to
    // providers (or survive the subsequent history truncation) as-is.
    app.get<{ Params: { id: string; messageId: string } }>(
        '/conversations/:id/messages/:messageId/attachments',
        async (req, reply) => {
            const db = getDb()
            const message = db.prepare(
                `SELECT content_blocks_json
                 FROM messages
                 WHERE id = ? AND conversation_id = ? AND role = 'user'`
            ).get(req.params.messageId, req.params.id) as {
                content_blocks_json: string | null
            } | undefined
            if (!message) return reply.status(404).send({ error: 'Message not found' })

            const blocks = parseMessageBlocks(message.content_blocks_json)
            const resolveMedia = (kind: 'image' | 'audio'): string[] => {
                return blocks.flatMap((block) => block.type === kind ? [block.url] : [])
                    .map((url) => {
                        const resolved = mediaFileUrlToDataUrl(url)
                        if (resolved) return resolved
                        if (url.startsWith('/api/files?')) {
                            throw new Error('A persisted attachment is no longer available')
                        }
                        return url
                    })
            }

            const attachmentRows = db.prepare(
                `SELECT name, original_path
                 FROM message_attachments
                 WHERE message_id = ? AND conversation_id = ? AND kind = 'file'
                 ORDER BY created_at ASC`
            ).all(req.params.messageId, req.params.id) as { name: string; original_path: string | null }[]
            const files = attachmentRows.map((row) => {
                if (!row.original_path || !existsSync(row.original_path)) {
                    throw new Error(`Persisted attachment "${row.name}" is no longer available`)
                }
                const encoded = readFileSync(row.original_path).toString('base64')
                return { name: row.name, content: `data:application/octet-stream;base64,${encoded}` }
            })
            const imageDataUrls = resolveMedia('image')
            const audioDataUrls = resolveMedia('audio')
            return {
                imageDataUrls: imageDataUrls.length ? imageDataUrls : undefined,
                audioDataUrls: audioDataUrls.length ? audioDataUrls : undefined,
                files: files.length ? files : undefined,
            }
        }
    )

    // GET /api/chat/conversations/:id/hitl — return all pending HITL requests for this conversation
    app.get<{ Params: { id: string } }>('/conversations/:id/hitl', async (req) => {
        const db = getDb()
        const rows = db
            .prepare('SELECT task_id, tool_calls_json FROM pending_hitl WHERE conversation_id = ? ORDER BY created_at ASC')
            .all(req.params.id) as { task_id: string; tool_calls_json: string }[]
        if (!rows.length) return []
        return rows.map(row => ({
            taskId: row.task_id,
            toolCalls: JSON.parse(row.tool_calls_json) as Array<{
                name: string
                arguments: string
                annotations?: ToolBehaviorAnnotations
                fileAccess?: { path: string; folder: string; toolName: string }
                shell?: ShellApprovalDetails
                reviewReason?: string
                elicitation?: McpElicitation
                questions?: UserQuestion[]
            }>
        }))
    })

    // GET /api/chat/conversations/:id/planning-state — latest visible planning task list
    app.get<{ Params: { id: string } }>('/conversations/:id/planning-state', async (req) => {
        return getLatestPlanningState(req.params.id)
    })

    // GET /api/chat/conversations/:id/wait — the pending schedule_wait that will resume this conversation
    app.get<{ Params: { id: string } }>('/conversations/:id/wait', async (req) => {
        return getPendingWait(req.params.id)
    })

    // PUT /api/chat/conversations/:id/permission-mode — what runs may do with tools; see PermissionMode
    app.put<{ Params: { id: string }; Body: { mode: PermissionMode } }>('/conversations/:id/permission-mode', async (req, reply) => {
        const { mode } = req.body ?? {}
        if (!isPermissionMode(mode)) return reply.status(400).send({ error: 'mode must be read-only, ask, auto or full' })
        if (!getDb().prepare('SELECT 1 FROM conversations WHERE id = ?').get(req.params.id)) {
            return reply.status(404).send({ error: 'Conversation not found' })
        }
        setPermissionMode(req.params.id, mode)
        return { permissionMode: mode }
    })

    // PATCH /api/chat/conversations/:id/pin — toggle pinned state
    app.patch<{ Params: { id: string }; Body: { pinned: boolean } }>(
        '/conversations/:id/pin',
        async (req) => {
            const { pinned } = req.body
            const db = getDb()
            db.prepare('UPDATE conversations SET pinned = ?, updated_at = ? WHERE id = ?').run(
                pinned ? 1 : 0,
                Date.now(),
                req.params.id
            )
            return { success: true }
        }
    )

    // PATCH /api/chat/conversations/:id/project — move into a project or out of one (null)
    app.patch<{ Params: { id: string }; Body: { projectId: string | null } }>('/conversations/:id/project', async (req, reply) => {
        try {
            const db = getDb()
            const row = db.prepare('SELECT agent_id, project_id, execution_config_json FROM conversations WHERE id = ?')
                .get(req.params.id) as { agent_id: string | null; project_id: string | null; execution_config_json: string } | undefined
            if (!row) return reply.status(404).send({ error: 'Conversation not found' })
            const config = JSON.parse(row.execution_config_json || '{}')
            const previous = defaultMemorySelection(row.agent_id, row.project_id ? getProject(row.project_id)?.memoryFolderId : null)
            const selected = config.memoryFolderIds
            const followsDefaults = selected === undefined || (Array.isArray(selected) && selected.length > 0
                && selected.length === previous.length && previous.every(id => selected.includes(id)))
            if (!setConversationProject(req.params.id, req.body?.projectId || null)) {
                return reply.status(404).send({ error: 'Conversation not found' })
            }
            if (followsDefaults) {
                config.memoryFolderIds = defaultMemorySelection(row.agent_id, req.body?.projectId ? getProject(req.body.projectId)?.memoryFolderId : null)
                db.prepare('UPDATE conversations SET execution_config_json = ? WHERE id = ?').run(JSON.stringify(config), req.params.id)
            }
        } catch (error) {
            return reply.status(404).send({ error: (error as Error).message })
        }
        return { success: true, projectId: req.body?.projectId || null }
    })

    // PATCH /api/chat/conversations/:id/read — mark conversation as read
    app.patch<{ Params: { id: string } }>('/conversations/:id/read', async (req) => {
        const db = getDb()
        const now = Date.now()
        db.prepare(
            'UPDATE conversations SET last_read_at = MAX(COALESCE(last_read_at, 0), updated_at, ?) WHERE id = ?'
        ).run(now, req.params.id)
        return { success: true }
    })

    // DELETE /api/chat/conversations/:id — delete (blocked for pinned conversations)
    app.delete<{ Params: { id: string } }>('/conversations/:id', async (req, reply) => {
        const db = getDb()
        const row = db.prepare('SELECT pinned FROM conversations WHERE id = ?').get(req.params.id) as { pinned: number } | undefined
        if (row?.pinned) {
            return reply.status(400).send({ error: 'Cannot delete a pinned conversation. Unpin it first.' })
        }
        await deleteConversationById(req.params.id)
        await collectOrphanedAttachmentAssets()
        return { success: true }
    })

    // POST /api/chat/conversations/:id/save — keep an incognito chat in the history
    app.post<{ Params: { id: string } }>('/conversations/:id/save', async (req, reply) => {
        const result = getDb().prepare('UPDATE conversations SET temporary = 0, updated_at = ? WHERE id = ?').run(Date.now(), req.params.id)
        if (!result.changes) return reply.status(404).send({ error: 'Conversation not found' })
        return { success: true }
    })

    // POST /api/chat/conversations/:id/discard — stop and delete an incognito chat.
    // A POST so a closing tab can still send it with fetch keepalive.
    app.post<{ Params: { id: string } }>('/conversations/:id/discard', async (req) => {
        const id = req.params.id
        const row = getDb().prepare('SELECT temporary FROM conversations WHERE id = ?').get(id) as { temporary: number } | undefined
        if (!row?.temporary) return { success: true, discarded: false }
        pauseChatQueue(id)
        getEventBus().emit('hitl:clear-conversation', { conversationId: id })
        cancelExecutionsByConversation(id)
        cancelCronRunsByConversation(id)
        cancelPostActions(id)
        // A pending wait would otherwise sit in the schedule until it fires on nothing.
        for (const job of getWaitJobsForConversation(id)) {
            unscheduleCronJob(job.id)
            deleteCronJob(job.id)
        }
        await deleteConversationById(id)
        await collectOrphanedAttachmentAssets()
        return { success: true, discarded: true }
    })

    // DELETE /api/chat/conversations — delete all conversations (optionally filtered by agent), skips pinned
    app.delete<{ Querystring: { agentId?: string } }>('/conversations', async (req) => {
        const db = getDb()
        const { agentId } = req.query
        if (agentId !== undefined) {
            const filter = agentId === '' ? 'agent_id IS NULL AND ma_workspace_id IS NULL' : 'agent_id = ?'
            const ids = db.prepare(`SELECT id FROM conversations WHERE ${filter} AND pinned = 0`).all(...(agentId === '' ? [] : [agentId])) as { id: string }[]
            await cleanupConversationMediaAndIndexes(ids.map(r => r.id))
            for (const { id } of ids) await invalidateDreamConversation(id)
            for (const { id } of ids) {
                db.prepare('DELETE FROM run_plans WHERE conversation_id = ?').run(id)
                db.prepare('DELETE FROM session_tool_approvals WHERE conversation_id = ?').run(id)
                db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(id)
            }
            db.prepare(`DELETE FROM conversations WHERE ${filter} AND pinned = 0`).run(...(agentId === '' ? [] : [agentId]))
            await collectOrphanedAttachmentAssets()
        } else {
            const allIds = db.prepare('SELECT id FROM conversations WHERE pinned = 0').all() as { id: string }[]
            await cleanupConversationMediaAndIndexes(allIds.map(r => r.id))
            for (const { id } of allIds) await invalidateDreamConversation(id)
            for (const { id } of allIds) {
                db.prepare('DELETE FROM run_plans WHERE conversation_id = ?').run(id)
                db.prepare('DELETE FROM session_tool_approvals WHERE conversation_id = ?').run(id)
                db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(id)
            }
            db.prepare('DELETE FROM conversations WHERE pinned = 0').run()
            await collectOrphanedAttachmentAssets()
        }
        return { success: true }
    })

    // PATCH /api/chat/conversations/:id/title — update title
    app.patch<{ Params: { id: string }; Body: { title: string } }>(
        '/conversations/:id/title',
        async (req) => {
            const { title } = req.body
            const db = getDb()
            db.prepare(`UPDATE conversations SET title = ?, updated_at = ?,
                metadata_json = json_remove(CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END,
                                            '$.titleGenerationPending')
                WHERE id = ?`).run(
                title,
                Date.now(),
                req.params.id
            )
            return { success: true }
        }
    )

    // POST /api/chat/conversations/:id/truncate — delete a message and everything after it
    // Used by the frontend retry/edit buttons to rewind conversation history.
    app.post<{ Params: { id: string }; Body: { messageId: string } }>(
        '/conversations/:id/truncate',
        async (req, reply) => {
            const { id: conversationId } = req.params
            const { messageId } = req.body
            if (!messageId) return reply.status(400).send({ error: 'messageId is required' })
            const db = getDb()
            const row = db
                .prepare('SELECT created_at FROM messages WHERE id = ? AND conversation_id = ?')
                .get(messageId, conversationId) as { created_at: number } | undefined
            if (!row) return reply.status(404).send({ error: 'Message not found' })

            await invalidateDreamConversation(conversationId)

            // Cleanup locally materialized media for messages being truncated.
            const mediaRows = db.prepare(
                `SELECT content_blocks_json
                 FROM messages WHERE conversation_id = ? AND created_at >= ?`
            ).all(conversationId, row.created_at) as {
                content_blocks_json: string | null
            }[]
            const conversationMediaDir = resolve(getConversationMediaDir(conversationId))
            for (const mediaRow of mediaRows) {
                for (const block of parseMessageBlocks(mediaRow.content_blocks_json)) {
                    if (block.type !== 'image' && block.type !== 'video' && block.type !== 'audio') continue
                    const filePath = extractFilePathFromFileUrl(block.url)
                    const resolvedPath = filePath ? resolve(filePath) : null
                    if (resolvedPath?.startsWith(`${conversationMediaDir}/`)) {
                        try { unlinkSync(resolvedPath) } catch { /* already gone */ }
                    }
                }
            }

            const result = db
                .prepare('DELETE FROM messages WHERE conversation_id = ? AND created_at >= ?')
                .run(conversationId, row.created_at)
            await collectOrphanedAttachmentAssets()
            db.prepare('DELETE FROM chat_events WHERE conversation_id = ? AND created_at >= ?')
                .run(conversationId, row.created_at)
            db.prepare('DELETE FROM run_plans WHERE conversation_id = ? AND created_at >= ?')
                .run(conversationId, row.created_at)
            return { success: true, deleted: result.changes }
        }
    )
}
