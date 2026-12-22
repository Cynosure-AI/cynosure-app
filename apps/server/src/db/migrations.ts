import type Database from 'better-sqlite3'
import { join, sep } from 'path'
import { BASELINE_SCHEMA } from './schema.js'
import { getAppDataDir } from '../core/data-dir.js'

/**
 * A single, ordered schema change.
 *
 * Migrations are append-only: add a new entry with the next version number and
 * never edit or reorder one that has shipped. `PRAGMA user_version` records the
 * highest applied version, so each migration runs at most once per database.
 */
export interface SchemaMigration {
    version: number
    description: string
    up: (db: Database.Database) => void
}

/**
 * Ordered schema history.
 *
 * v1 is the frozen baseline in `schema.ts`. Future changes belong here as v2,
 * v3, … — both fresh and existing databases run the same `up` steps, so there
 * is exactly one code path to test and trust.
 *
 * Example:
 *   {
 *     version: 2,
 *     description: 'Add conversations.archived_at',
 *     up: (db) => db.exec('ALTER TABLE conversations ADD COLUMN archived_at INTEGER'),
 *   }
 */
const MIGRATIONS: SchemaMigration[] = [
    {
        version: 1,
        description: 'Baseline schema',
        up: (db) => db.exec(BASELINE_SCHEMA),
    },
    {
        version: 2,
        description: 'Add per-chunk memory analysis summaries',
        up: (db) => {
            // The table is dropped again in v18; re-applied histories may no longer have it.
            if (!tableExists(db, 'memory_knowledge_text_units')) return
            db.exec(`
                ALTER TABLE memory_knowledge_text_units
                ADD COLUMN summary TEXT NOT NULL DEFAULT ''
            `)
        },
    },
    {
        version: 3,
        description: 'Rename the in-app notification tool',
        up: (db) => {
            for (const { table, column } of [
                { table: 'agents', column: 'tools_json' },
                { table: 'conversations', column: 'execution_config_json' },
                { table: 'cron_jobs', column: 'execution_config_json' },
            ]) {
                db.prepare(`
                    UPDATE ${table}
                    SET ${column} = replace(${column}, 'create_app_notification', 'notify_user_in_app')
                    WHERE ${column} LIKE '%create_app_notification%'
                `).run()
            }
        },
    },
    {
        version: 4,
        description: 'Remove agent tags',
        up: (db) => {
            const columns = db.pragma('table_info(agents)') as Array<{ name: string }>
            if (columns.some((column) => column.name === 'tags_json')) {
                db.exec('ALTER TABLE agents DROP COLUMN tags_json')
            }
        },
    },
    {
        version: 5,
        description: 'Persist staged attachment indexing progress',
        up: (db) => {
            const columns = new Set((db.pragma('table_info(staged_chat_attachments)') as Array<{ name: string }>).map((column) => column.name))
            const addColumn = (name: string, declaration: string) => {
                if (!columns.has(name)) db.exec(`ALTER TABLE staged_chat_attachments ADD COLUMN ${name} ${declaration}`)
            }
            addColumn('client_id', 'TEXT')
            addColumn('status', "TEXT NOT NULL DEFAULT 'ready' CHECK(status IN ('processing', 'ready', 'failed'))")
            addColumn('progress_current', 'INTEGER NOT NULL DEFAULT 0')
            addColumn('progress_total', 'INTEGER NOT NULL DEFAULT 0')
            addColumn('error', 'TEXT')
            addColumn('updated_at', 'INTEGER')
            db.exec('CREATE INDEX IF NOT EXISTS idx_staged_chat_attachments_status ON staged_chat_attachments(status, updated_at)')
        },
    },
    {
        version: 6,
        description: 'Add user-controlled auto-memory folder exclusions',
        up: (db) => {
            const columns = db.pragma('table_info(memory_folders)') as Array<{ name: string }>
            if (!columns.some((column) => column.name === 'auto_memory_excluded')) {
                db.exec(`
                    ALTER TABLE memory_folders
                    ADD COLUMN auto_memory_excluded INTEGER NOT NULL DEFAULT 0
                `)
            }

            // Preserve the behavior users had before exclusions became configurable.
            // Mark the named folder and its existing descendants; future folders are
            // governed only by this persisted setting.
            const rows = db.prepare('SELECT id, name, directory_path FROM memory_folders').all() as Array<{
                id: string
                name: string
                directory_path: string
            }>
            const legacyNames = new Set(['archive', 'subconscious', 'secret', 'hidden'])
            const excludedPaths = rows
                .filter((row) => legacyNames.has(row.name.toLowerCase()))
                .map((row) => row.directory_path.replace(/\\/g, '/').replace(/\/$/, ''))
            const update = db.prepare('UPDATE memory_folders SET auto_memory_excluded = 1 WHERE id = ?')
            for (const row of rows) {
                const path = row.directory_path.replace(/\\/g, '/').replace(/\/$/, '')
                if (excludedPaths.some((excluded) => path === excluded || path.startsWith(`${excluded}/`))) {
                    update.run(row.id)
                }
            }
        },
    },
    {
        version: 7,
        description: 'Persist ordered canonical chat events',
        up: (db) => db.exec(`
            CREATE TABLE IF NOT EXISTS chat_events (
                sequence INTEGER PRIMARY KEY AUTOINCREMENT,
                conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                execution_id TEXT NOT NULL,
                event_json TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_chat_events_conversation_sequence
                ON chat_events(conversation_id, sequence);
        `),
    },
    {
        version: 8,
        description: 'Store provider-neutral message content blocks',
        up: (db) => {
            const columns = db.pragma('table_info(messages)') as Array<{ name: string }>
            if (!columns.some((column) => column.name === 'content_blocks_json')) {
                db.exec('ALTER TABLE messages ADD COLUMN content_blocks_json TEXT')
            }
            const contentBlocks = `(
                SELECT COALESCE(json_group_array(json(block)), '[]') FROM (
                    SELECT 0 AS bucket, 0 AS position, json_object('type', 'text', 'text', NEW.content) AS block
                    WHERE NEW.content <> ''
                    UNION ALL
                    SELECT 1, 0, json_object('type', 'reasoning', 'text', NEW.thinking)
                    WHERE NEW.thinking IS NOT NULL AND NEW.thinking <> ''
                    UNION ALL
                    SELECT 2, CAST(j.key AS INTEGER), json_object('type', 'image', 'artifactId', j.value, 'url', j.value)
                    FROM json_each(CASE WHEN json_valid(NEW.image_urls_json) THEN NEW.image_urls_json ELSE '[]' END) AS j
                    UNION ALL
                    SELECT 3, CAST(j.key AS INTEGER), json_object('type', 'video', 'artifactId', j.value, 'url', j.value)
                    FROM json_each(CASE WHEN json_valid(NEW.video_urls_json) THEN NEW.video_urls_json ELSE '[]' END) AS j
                    UNION ALL
                    SELECT 4, CAST(j.key AS INTEGER), json_object('type', 'audio', 'artifactId', j.value, 'url', j.value)
                    FROM json_each(CASE WHEN json_valid(NEW.audio_urls_json) THEN NEW.audio_urls_json ELSE '[]' END) AS j
                    UNION ALL
                    SELECT 5, 0, json_object('type', 'structured', 'value',
                        CASE WHEN json_valid(NEW.structured_content_json) THEN json(NEW.structured_content_json)
                            ELSE NEW.structured_content_json END)
                    WHERE NEW.structured_content_json IS NOT NULL
                    ORDER BY bucket, position
                )
            )`
            db.exec(`
                CREATE TRIGGER IF NOT EXISTS message_content_blocks_insert AFTER INSERT ON messages
                WHEN NEW.content_blocks_json IS NULL
                BEGIN
                    UPDATE messages SET content_blocks_json = ${contentBlocks} WHERE id = NEW.id;
                END;
                CREATE TRIGGER IF NOT EXISTS message_content_blocks_update
                AFTER UPDATE OF content, thinking, image_urls_json, video_urls_json, audio_urls_json, structured_content_json ON messages
                WHEN NEW.content_blocks_json IS OLD.content_blocks_json
                BEGIN
                    UPDATE messages SET content_blocks_json = ${contentBlocks} WHERE id = NEW.id;
                END;
            `)
            db.exec('UPDATE messages SET content = content WHERE content_blocks_json IS NULL')
        },
    },
    {
        version: 9,
        description: 'Keep message media and reasoning only in canonical content blocks',
        up: (db) => {
            db.exec('DROP TRIGGER IF EXISTS message_content_blocks_insert')
            db.exec('DROP TRIGGER IF EXISTS message_content_blocks_update')
            const columns = new Set((db.pragma('table_info(messages)') as Array<{ name: string }>).map((column) => column.name))
            for (const column of ['image_urls_json', 'video_urls_json', 'audio_urls_json', 'thinking', 'structured_content_json']) {
                if (columns.has(column)) db.exec(`ALTER TABLE messages DROP COLUMN ${column}`)
            }
        },
    },
    {
        version: 10,
        description: 'Use chat events as the sole persisted execution timeline',
        up: (db) => db.exec('DROP TABLE IF EXISTS execution_steps'),
    },
    {
        version: 11,
        description: 'Tag tool embedding caches with their generating profile',
        up: (db) => {
            for (const table of ['tool_router_embeddings', 'tool_router_tool_embeddings']) {
                const columns = db.pragma(`table_info(${table})`) as Array<{ name: string }>
                if (!columns.length) continue
                if (!columns.some((column) => column.name === 'profile_fingerprint')) {
                    db.exec(`ALTER TABLE ${table} ADD COLUMN profile_fingerprint TEXT NOT NULL DEFAULT ''`)
                }
            }
        },
    },
    {
        version: 12,
        description: 'Mark persisted assistant error messages',
        up: (db) => db.exec('ALTER TABLE messages ADD COLUMN is_error INTEGER NOT NULL DEFAULT 0'),
    },
    {
        version: 13,
        description: 'Name directory tools for their directory operations',
        up: (db) => {
            const renamed = new Map([
                ['file_list_directory', 'directory_list'],
                ['file_create_directory', 'directory_create'],
                ['file_merge', 'directory_merge'],
            ])
            const renameValue = (value: unknown): unknown => {
                if (typeof value === 'string') {
                    for (const [oldName, newName] of renamed) {
                        if (value === oldName) return newName
                        if (value === `builtin:files::${oldName}`) return `builtin:files::${newName}`
                    }
                    return value
                }
                if (Array.isArray(value)) return value.map(renameValue)
                if (value && typeof value === 'object') {
                    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, renameValue(entry)]))
                }
                return value
            }
            for (const { table, column } of [
                { table: 'agents', column: 'tools_json' },
                { table: 'conversations', column: 'execution_config_json' },
                { table: 'cron_jobs', column: 'execution_config_json' },
            ]) {
                const rows = db.prepare(`SELECT rowid, ${column} AS value FROM ${table}`).all() as Array<{ rowid: number; value: string }>
                const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`)
                for (const row of rows) {
                    if (![...renamed.keys()].some(name => row.value.includes(name))) continue
                    const original: unknown = JSON.parse(row.value)
                    const next = JSON.stringify(renameValue(original))
                    if (next !== row.value) update.run(next, row.rowid)
                }
            }
            for (const [oldName, newName] of renamed) {
                for (const prefix of ['', 'built_in_files__']) {
                    const oldApprovalName = `${prefix}${oldName}`
                    const newApprovalName = `${prefix}${newName}`
                    db.prepare('INSERT OR IGNORE INTO tool_approvals (tool_name, auto_approve) SELECT ?, auto_approve FROM tool_approvals WHERE tool_name = ?').run(newApprovalName, oldApprovalName)
                    db.prepare('DELETE FROM tool_approvals WHERE tool_name = ?').run(oldApprovalName)
                    db.prepare('INSERT OR IGNORE INTO session_tool_approvals (conversation_id, tool_name, created_at) SELECT conversation_id, ?, created_at FROM session_tool_approvals WHERE tool_name = ?').run(newApprovalName, oldApprovalName)
                    db.prepare('DELETE FROM session_tool_approvals WHERE tool_name = ?').run(oldApprovalName)
                }
                db.prepare('DELETE FROM tool_router_tool_embeddings WHERE tool_name = ?').run(oldName)
            }
        },
    },
    {
        version: 14,
        description: 'Merge user notification tools with app as the default channel',
        up: (db) => {
            const oldNames = ['notify_user_in_app', 'notify_user_on_channel', 'create_app_notification']
            const oldKeys = new Set(oldNames.flatMap(name => [name, `builtin::${name}`, `builtin:notifications::${name}`]))
            const renameTools = (tools: unknown[]): unknown[] => [...new Set(tools.map(tool =>
                typeof tool === 'string' && oldKeys.has(tool) ? 'builtin:notifications::notify_user' : tool,
            ))]
            for (const { table, column } of [
                { table: 'agents', column: 'tools_json' },
                { table: 'conversations', column: 'execution_config_json' },
                { table: 'cron_jobs', column: 'execution_config_json' },
            ]) {
                const rows = db.prepare(`SELECT rowid, ${column} AS value FROM ${table}`).all() as Array<{ rowid: number; value: string }>
                const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`)
                for (const row of rows) {
                    if (!row.value || !oldNames.some(name => row.value.includes(name))) continue
                    const value = JSON.parse(row.value) as unknown
                    if (column === 'tools_json' && Array.isArray(value)) {
                        update.run(JSON.stringify(renameTools(value)), row.rowid)
                    } else if (value && typeof value === 'object' && 'allowedTools' in value && Array.isArray(value.allowedTools)) {
                        value.allowedTools = renameTools(value.allowedTools)
                        update.run(JSON.stringify(value), row.rowid)
                    }
                }
            }
            for (const prefix of ['', 'built_in_notifications__']) {
                const approval = db.prepare('SELECT auto_approve FROM tool_approvals WHERE tool_name = ?')
                const app = approval.get(`${prefix}notify_user_in_app`) as { auto_approve: number } | undefined
                const channel = approval.get(`${prefix}notify_user_on_channel`) as { auto_approve: number } | undefined
                // An approval for app-only delivery must not silently authorize messaging channels.
                if (app || channel) {
                    db.prepare('INSERT OR IGNORE INTO tool_approvals (tool_name, auto_approve) VALUES (?, ?)')
                        .run(`${prefix}notify_user`, channel?.auto_approve === 1 && app?.auto_approve !== 0 ? 1 : 0)
                }
                db.prepare('INSERT OR IGNORE INTO session_tool_approvals (conversation_id, tool_name, created_at) SELECT conversation_id, ?, created_at FROM session_tool_approvals WHERE tool_name = ?')
                    .run(`${prefix}notify_user`, `${prefix}notify_user_on_channel`)
                for (const name of oldNames) {
                    db.prepare('DELETE FROM tool_approvals WHERE tool_name = ?').run(`${prefix}${name}`)
                    db.prepare('DELETE FROM session_tool_approvals WHERE tool_name = ?').run(`${prefix}${name}`)
                }
            }
            for (const name of oldNames) db.prepare('DELETE FROM tool_router_tool_embeddings WHERE tool_name = ?').run(name)
        },
    },
    {
        version: 15,
        description: 'Move user notifications into built-in utilities',
        up: (db) => {
            for (const { table, column } of [
                { table: 'agents', column: 'tools_json' },
                { table: 'conversations', column: 'execution_config_json' },
                { table: 'cron_jobs', column: 'execution_config_json' },
            ]) {
                db.prepare(`UPDATE ${table} SET ${column} = replace(${column}, 'builtin:notifications::notify_user', 'builtin:utility::notify_user') WHERE ${column} LIKE '%builtin:notifications::notify_user%'`).run()
            }
        },
    },
    {
        version: 16,
        description: 'Drop unverified quote and confidence fields from knowledge evidence',
        up: (db) => {
            // Evidence links an assertion to its source text unit. The quote,
            // span, extractor confidence, trust, entailment and verification
            // columns were never populated with real values. SQLite cannot drop
            // columns that take part in a UNIQUE constraint, so rebuild the table.
            const columns = new Set((db.pragma('table_info(memory_knowledge_assertion_evidence)') as Array<{ name: string }>).map((column) => column.name))
            if (!columns.has('quote_verified')) return
            db.exec(`
                CREATE TABLE memory_knowledge_assertion_evidence_next (
                    id TEXT PRIMARY KEY,
                    assertion_id TEXT NOT NULL REFERENCES memory_knowledge_assertions(id) ON DELETE CASCADE,
                    run_id TEXT NOT NULL REFERENCES memory_knowledge_index_runs(id) ON DELETE CASCADE,
                    text_unit_id TEXT NOT NULL REFERENCES memory_knowledge_text_units(id) ON DELETE CASCADE,
                    entity_resolution_confidence REAL NOT NULL DEFAULT 0,
                    note TEXT NOT NULL DEFAULT '',
                    pipeline_version TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    UNIQUE(assertion_id, run_id, text_unit_id)
                );
                INSERT OR IGNORE INTO memory_knowledge_assertion_evidence_next
                    (id, assertion_id, run_id, text_unit_id, entity_resolution_confidence, note, pipeline_version, created_at)
                SELECT id, assertion_id, run_id, text_unit_id, entity_resolution_confidence, note, pipeline_version, created_at
                FROM memory_knowledge_assertion_evidence
                ORDER BY created_at;
                DROP TABLE memory_knowledge_assertion_evidence;
                ALTER TABLE memory_knowledge_assertion_evidence_next RENAME TO memory_knowledge_assertion_evidence;
                CREATE INDEX IF NOT EXISTS idx_mkae_assertion ON memory_knowledge_assertion_evidence(assertion_id);
                CREATE INDEX IF NOT EXISTS idx_mkae_run ON memory_knowledge_assertion_evidence(run_id);
                CREATE INDEX IF NOT EXISTS idx_mkae_text_unit ON memory_knowledge_assertion_evidence(text_unit_id);
            `)
        },
    },
    {
        version: 17,
        description: 'Remove document-level memory tags',
        up: (db) => {
            // Per-chunk keywords in memory_knowledge_text_units remain; they feed retrieval.
            const columns = db.pragma('table_info(memory_file_index)') as Array<{ name: string }>
            if (columns.some((column) => column.name === 'tags_json')) {
                db.exec('ALTER TABLE memory_file_index DROP COLUMN tags_json')
            }
        },
    },
    {
        version: 18,
        description: 'Remove the knowledge graph and deep memory analysis',
        up: (db) => {
            // Drop referencing tables before the tables they point to.
            let remaining = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'memory\\_knowledge\\_%' ESCAPE '\\'")
                .all() as Array<{ name: string }>).map(({ name }) => name)
            while (remaining.length) {
                const referenced = new Set(remaining.flatMap((name) => (db.pragma(`foreign_key_list("${name.replace(/"/g, '""')}")`) as Array<{ table: string }>)
                    .map((key) => key.table)
                    .filter((table) => table !== name)))
                const leaves = remaining.filter((name) => !referenced.has(name))
                if (!leaves.length) throw new Error('Knowledge tables have circular references')
                for (const name of leaves) db.exec(`DROP TABLE "${name.replace(/"/g, '""')}"`)
                remaining = remaining.filter((name) => !leaves.includes(name))
            }

            const columns = db.pragma('table_info(memory_file_index)') as Array<{ name: string }>
            if (columns.some((column) => column.name === 'deep_researched_at')) {
                db.exec('ALTER TABLE memory_file_index DROP COLUMN deep_researched_at')
            }
            db.prepare("DELETE FROM memory_index_jobs WHERE kind = 'deep-research'").run()
            db.prepare("DELETE FROM settings WHERE key IN ('memoryDeepResearch', 'memoryEntityExtraction', 'memoryKnowledgeProjectionVersion')").run()
        },
    },
    {
        version: 19,
        description: 'Mark assistant replies that were stopped before they finished',
        up: (db) => {
            const columns = db.pragma('table_info(messages)') as Array<{ name: string }>
            if (!columns.some((column) => column.name === 'stopped')) {
                db.exec('ALTER TABLE messages ADD COLUMN stopped INTEGER NOT NULL DEFAULT 0')
            }
        },
    },
    {
        version: 20,
        description: 'Remove the per-agent tool and memory router model columns replaced by auto_router_*',
        up: (db) => {
            const columns = new Set((db.pragma('table_info(agents)') as Array<{ name: string }>).map(({ name }) => name))
            for (const column of ['tool_router_provider_id', 'tool_router_model', 'memory_router_provider_id', 'memory_router_model']) {
                if (columns.has(column)) db.exec(`ALTER TABLE agents DROP COLUMN ${column}`)
            }
        },
    },
    {
        version: 21,
        description: 'Index tool-call chat events by time for usage metrics',
        // Partial index: the metrics query must repeat this exact WHERE term
        // to use it, otherwise it falls back to scanning every chat event.
        up: (db) => db.exec(`
            CREATE INDEX IF NOT EXISTS idx_chat_events_tool_calls
                ON chat_events(created_at)
                WHERE json_extract(event_json, '$.type') = 'tool-calls';
        `),
    },
    {
        version: 22,
        description: 'Record prompt-cache reads and writes per assistant message',
        up: (db) => {
            const columns = new Set((db.pragma('table_info(messages)') as Array<{ name: string }>).map((column) => column.name))
            for (const name of ['cache_read_tokens', 'cache_write_tokens']) {
                if (!columns.has(name)) db.exec(`ALTER TABLE messages ADD COLUMN ${name} INTEGER`)
            }
        },
    },
    {
        version: 23,
        description: 'Add projects, project tasks, and project links on conversations and cron jobs',
        up: (db) => {
            db.exec(`
                CREATE TABLE IF NOT EXISTS projects (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    instructions TEXT NOT NULL DEFAULT '',
                    brief TEXT NOT NULL DEFAULT '',
                    brief_updated_at INTEGER,
                    root_path TEXT NOT NULL DEFAULT '',
                    memory_folder_id TEXT,
                    default_agent_id TEXT,
                    color TEXT NOT NULL DEFAULT '',
                    archived INTEGER NOT NULL DEFAULT 0,
                    sort_order INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS project_tasks (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    title TEXT NOT NULL,
                    notes TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'todo'
                        CHECK(status IN ('todo', 'in_progress', 'blocked', 'done')),
                    sort_order REAL NOT NULL DEFAULT 0,
                    assignee_agent_id TEXT,
                    conversation_id TEXT,
                    created_by TEXT NOT NULL DEFAULT 'user',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    completed_at INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_project_tasks_project ON project_tasks(project_id, status, sort_order);
            `)
            for (const table of ['conversations', 'cron_jobs']) {
                const columns = new Set((db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((column) => column.name))
                if (!columns.has('project_id')) db.exec(`ALTER TABLE ${table} ADD COLUMN project_id TEXT`)
            }
            db.exec('CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(project_id, updated_at)')
        },
    },
    {
        version: 24,
        description: 'Add an icon to projects',
        up: (db) => {
            const columns = new Set((db.pragma('table_info(projects)') as Array<{ name: string }>).map((column) => column.name))
            if (!columns.has('icon')) db.exec("ALTER TABLE projects ADD COLUMN icon TEXT NOT NULL DEFAULT ''")
        },
    },
    {
        version: 25,
        description: 'Record project brief revisions and project timeline events',
        up: (db) => {
            db.exec(`
                CREATE TABLE IF NOT EXISTS project_brief_revisions (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    revision_number INTEGER NOT NULL,
                    content TEXT NOT NULL,
                    source TEXT NOT NULL CHECK(source IN ('user', 'ai', 'dream', 'restore', 'initial')),
                    conversation_id TEXT,
                    agent_id TEXT,
                    created_at INTEGER NOT NULL,
                    UNIQUE(project_id, revision_number)
                );
                CREATE TABLE IF NOT EXISTS project_events (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    kind TEXT NOT NULL CHECK(kind IN ('task_created', 'task_updated', 'task_deleted')),
                    task_id TEXT,
                    task_title TEXT NOT NULL DEFAULT '',
                    from_status TEXT,
                    to_status TEXT,
                    source TEXT NOT NULL CHECK(source IN ('user', 'ai', 'dream', 'restore', 'initial')),
                    conversation_id TEXT,
                    agent_id TEXT,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_project_brief_revisions ON project_brief_revisions(project_id, revision_number DESC);
                CREATE INDEX IF NOT EXISTS idx_project_events ON project_events(project_id, created_at DESC);
            `)
            // Existing briefs become the first revision so later changes have a baseline.
            db.prepare(`
                INSERT INTO project_brief_revisions (id, project_id, revision_number, content, source, created_at)
                SELECT lower(hex(randomblob(16))), id, 1, brief, 'initial', COALESCE(brief_updated_at, updated_at)
                FROM projects WHERE brief != '' AND id NOT IN (SELECT project_id FROM project_brief_revisions)
            `).run()
        },
    },
    {
        version: 26,
        description: 'Record channel deliveries for reply routing',
        up: (db) => {
            // One row per platform message: a reply to that message continues `conversation_id`.
            db.exec(`
                CREATE TABLE IF NOT EXISTS channel_deliveries (
                    id TEXT PRIMARY KEY,
                    channel_id TEXT NOT NULL,
                    target TEXT NOT NULL,
                    platform_message_id TEXT NOT NULL,
                    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_channel_deliveries_message
                    ON channel_deliveries(channel_id, target, platform_message_id);
            `)
        },
    },
    {
        version: 27,
        description: 'Let projects opt scheduled runs into brief updates',
        up: (db) => {
            const columns = new Set((db.pragma('table_info(projects)') as Array<{ name: string }>).map(({ name }) => name))
            if (!columns.has('scheduled_brief_updates')) {
                db.exec('ALTER TABLE projects ADD COLUMN scheduled_brief_updates INTEGER NOT NULL DEFAULT 0')
            }
        },
    },
    {
        version: 28,
        description: 'Let a scheduled job resume an existing conversation',
        up: (db) => {
            const columns = new Set((db.pragma('table_info(cron_jobs)') as Array<{ name: string }>).map(({ name }) => name))
            if (!columns.has('conversation_id')) db.exec('ALTER TABLE cron_jobs ADD COLUMN conversation_id TEXT')
            db.exec('CREATE INDEX IF NOT EXISTS idx_cron_jobs_conversation ON cron_jobs(conversation_id)')
        },
    },
    {
        version: 29,
        description: 'Store run todo lists as run_plans and link them to the project tasks they worked on',
        up: (db) => {
            // `tasks` held only todo lists, under a name easily mistaken for project_tasks.
            db.exec(`
                CREATE TABLE IF NOT EXISTS run_plans (
                    id TEXT PRIMARY KEY,
                    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                    status TEXT NOT NULL DEFAULT 'running',
                    objective TEXT NOT NULL DEFAULT '',
                    items_json TEXT NOT NULL DEFAULT '[]',
                    current_item_id TEXT,
                    result_json TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    completed_at INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_run_plans_conversation ON run_plans(conversation_id, updated_at DESC);
                CREATE TABLE IF NOT EXISTS run_plan_project_tasks (
                    plan_id TEXT NOT NULL REFERENCES run_plans(id) ON DELETE CASCADE,
                    project_task_id TEXT NOT NULL REFERENCES project_tasks(id) ON DELETE CASCADE,
                    linked_at INTEGER NOT NULL,
                    PRIMARY KEY (plan_id, project_task_id)
                );
                CREATE INDEX IF NOT EXISTS idx_run_plan_project_tasks_task ON run_plan_project_tasks(project_task_id);
            `)
            if (tableExists(db, 'tasks')) {
                db.prepare(`
                    INSERT OR IGNORE INTO run_plans (id, conversation_id, status, objective, items_json, current_item_id, result_json, created_at, updated_at, completed_at)
                    SELECT id, conversation_id, status,
                        COALESCE(json_extract(definition, '$.objective'), ''),
                        COALESCE(json_extract(definition, '$.items'), '[]'),
                        json_extract(definition, '$.currentTaskId'),
                        result_json, created_at, COALESCE(updated_at, created_at), completed_at
                    FROM (SELECT *, CASE WHEN json_valid(definition_json) THEN definition_json END AS definition FROM tasks)
                    WHERE json_extract(definition, '$.type') = 'planning_state'
                        AND conversation_id IN (SELECT id FROM conversations)
                `).run()
                db.exec('DROP TABLE tasks')
            }
        },
    },
    {
        version: 30,
        description: 'Detect duplicate attachment uploads by content hash',
        up: (db) => {
            const columns = db.pragma('table_info(attachment_assets)') as Array<{ name: string }>
            if (!columns.some(({ name }) => name === 'content_hash')) {
                db.exec('ALTER TABLE attachment_assets ADD COLUMN content_hash TEXT')
            }
            db.exec('CREATE INDEX IF NOT EXISTS idx_attachment_assets_content_hash ON attachment_assets(content_hash)')
            db.exec('CREATE INDEX IF NOT EXISTS idx_attachment_assets_unhashed_size ON attachment_assets(size_bytes) WHERE content_hash IS NULL')
            db.exec('CREATE INDEX IF NOT EXISTS idx_message_attachments_asset ON message_attachments(asset_id)')
            // Before deduplication, drafts and queue items could own files without
            // an asset row. Register them so reuse and reference cleanup include them.
            db.exec(`
                INSERT OR IGNORE INTO attachment_assets
                    (id, name, original_path, text_path, size_bytes, text_bytes, chunk_count, metadata_json, created_at)
                SELECT COALESCE(json_extract(artifact, '$.assetId'), json_extract(artifact, '$.id')),
                    json_extract(artifact, '$.name'), json_extract(artifact, '$.originalPath'),
                    json_extract(artifact, '$.textPath'), COALESCE(json_extract(artifact, '$.sizeBytes'), 0),
                    COALESCE(json_extract(artifact, '$.textBytes'), 0), json_extract(artifact, '$.chunkCount'),
                    artifact, created_at
                FROM (
                    SELECT artifact_json AS artifact, created_at FROM staged_chat_attachments
                    UNION ALL
                    SELECT f.value AS artifact, q.created_at FROM queued_chat_messages q, json_each(q.file_artifacts_json) f
                )
                WHERE json_valid(artifact)
                    AND json_extract(artifact, '$.originalPath') IS NOT NULL
                    AND json_extract(artifact, '$.textPath') IS NOT NULL
            `)
        },
    },
    {
        version: 31,
        description: 'Unlink project tasks from the chat that only created them',
        up: (db) => {
            // Agent-created tasks used to record their creating chat as the one working on them.
            // Keep the link only when that chat set the task in_progress; tasks whose creation
            // predates the timeline keep theirs, since their history cannot tell the two apart.
            db.exec(`
                UPDATE project_tasks SET conversation_id = NULL
                WHERE conversation_id IS NOT NULL
                    AND EXISTS (SELECT 1 FROM project_events e WHERE e.task_id = project_tasks.id AND e.kind = 'task_created')
                    AND NOT EXISTS (
                        SELECT 1 FROM project_events e
                        WHERE e.task_id = project_tasks.id
                            AND e.to_status = 'in_progress'
                            AND e.conversation_id = project_tasks.conversation_id
                    )
            `)
        },
    },
    {
        version: 32,
        description: 'Mark incognito chats as temporary',
        up: (db) => {
            const columns = new Set((db.pragma('table_info(conversations)') as Array<{ name: string }>).map((column) => column.name))
            if (!columns.has('temporary')) db.exec('ALTER TABLE conversations ADD COLUMN temporary INTEGER NOT NULL DEFAULT 0')
        },
    },
    {
        version: 33,
        description: 'Store each chat\'s tool permission mode; the all-tools session approval becomes full access',
        up: (db) => {
            const columns = new Set((db.pragma('table_info(conversations)') as Array<{ name: string }>).map((column) => column.name))
            if (!columns.has('permission_mode')) {
                db.exec("ALTER TABLE conversations ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'auto' CHECK(permission_mode IN ('read-only', 'auto', 'full'))")
            }
            db.exec(`
                UPDATE conversations SET permission_mode = 'full'
                WHERE id IN (SELECT conversation_id FROM session_tool_approvals WHERE tool_name = '*');
                DELETE FROM session_tool_approvals WHERE tool_name = '*';
            `)
        },
    },
    {
        version: 34,
        description: 'Attach files to project tasks',
        up: (db) => {
            db.exec(`
                CREATE TABLE IF NOT EXISTS project_task_attachments (
                    id TEXT PRIMARY KEY,
                    task_id TEXT NOT NULL REFERENCES project_tasks(id) ON DELETE CASCADE,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    name TEXT NOT NULL,
                    path TEXT NOT NULL,
                    mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
                    size_bytes INTEGER NOT NULL,
                    used_in_chat INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_project_task_attachments_task ON project_task_attachments(task_id, created_at);
            `)
        },
    },
    {
        version: 35,
        description: 'Allow the edit tool permission mode',
        up: (db) => {
            // SQLite cannot change a CHECK constraint, so swap the column for one with the new list.
            db.exec(`
                ALTER TABLE conversations ADD COLUMN permission_mode_next TEXT NOT NULL DEFAULT 'auto' CHECK(permission_mode_next IN ('read-only', 'edit', 'auto', 'full'));
                UPDATE conversations SET permission_mode_next = permission_mode WHERE permission_mode IN ('read-only', 'edit', 'auto', 'full');
                ALTER TABLE conversations DROP COLUMN permission_mode;
                ALTER TABLE conversations RENAME COLUMN permission_mode_next TO permission_mode;
            `)
        },
    },
    {
        version: 36,
        description: 'Store generated avatar settings per agent',
        up: (db) => {
            const columns = new Set((db.pragma('table_info(agents)') as Array<{ name: string }>).map((column) => column.name))
            if (!columns.has('avatar_json')) db.exec('ALTER TABLE agents ADD COLUMN avatar_json TEXT')
        },
    },
    {
        version: 37,
        description: 'Choose between an agent\'s uploaded image and its generated avatar',
        up: (db) => {
            const columns = new Set((db.pragma('table_info(agents)') as Array<{ name: string }>).map((column) => column.name))
            if (columns.has('avatar_source')) return
            db.exec(`
                ALTER TABLE agents ADD COLUMN avatar_source TEXT NOT NULL DEFAULT 'generated' CHECK(avatar_source IN ('image', 'generated'));
                UPDATE agents SET avatar_source = 'image' WHERE icon_data IS NOT NULL OR (icon_url IS NOT NULL AND icon_url != '');
            `)
        },
    },
    {
        version: 38,
        description: 'Keep one copy of memory pipeline stats per routing decision',
        up: (db) => {
            const rows = db.prepare(`
                SELECT sequence, event_json FROM chat_events
                WHERE json_extract(event_json, '$.type') = 'routing-decision'
                  AND json_extract(event_json, '$.entries[1].details.pipelineStats') IS NOT NULL
            `).all() as Array<{ sequence: number; event_json: string }>
            const update = db.prepare('UPDATE chat_events SET event_json = ? WHERE sequence = ?')
            for (const row of rows) {
                const event = JSON.parse(row.event_json) as { entries: Array<{ details?: Record<string, unknown> }> }
                for (const entry of event.entries.slice(1)) delete entry.details?.pipelineStats
                update.run(JSON.stringify(event), row.sequence)
            }
        },
    },
    {
        version: 39,
        description: 'Index tool messages by call ID for event log hydration',
        up: (db) => db.exec('CREATE INDEX IF NOT EXISTS idx_messages_tool_call ON messages(conversation_id, tool_call_id) WHERE tool_call_id IS NOT NULL'),
    },
    {
        version: 40,
        description: 'Store router embedding vectors as Float32 blobs instead of JSON text',
        up: (db) => {
            for (const table of ['tool_router_embeddings', 'tool_router_tool_embeddings']) {
                const columns = new Set((db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((column) => column.name))
                if (!columns.has('vector_json')) continue
                if (!columns.has('vector')) db.exec(`ALTER TABLE ${table} ADD COLUMN vector BLOB`)
                const rows = db.prepare(`SELECT rowid, vector_json FROM ${table}`).all() as Array<{ rowid: number; vector_json: string }>
                const update = db.prepare(`UPDATE ${table} SET vector = ? WHERE rowid = ?`)
                for (const row of rows) {
                    try {
                        const floats = Float32Array.from(JSON.parse(row.vector_json) as number[])
                        update.run(Buffer.from(floats.buffer), row.rowid)
                    } catch { /* unreadable entries are re-embedded on demand */ }
                }
                // The tables are caches: a row without a vector is simply recomputed.
                db.exec(`DELETE FROM ${table} WHERE vector IS NULL; ALTER TABLE ${table} DROP COLUMN vector_json`)
            }
        },
    },
    {
        version: 41,
        description: 'Keep full tool output only in content blocks; content holds a preview',
        up: (db) => {
            // Only rows whose blocks hold the identical text are shortened, so no output is lost.
            // Kept in step with toolContentPreview (500 characters plus an ellipsis).
            db.exec(`
                UPDATE messages SET content = substr(content, 1, 500) || '…'
                WHERE role = 'tool' AND length(content) > 500
                  AND content = (
                    SELECT group_concat(json_extract(block.value, '$.text'), '') FROM json_each(messages.content_blocks_json) AS block
                    WHERE json_extract(block.value, '$.type') = 'text'
                  )
            `)
        },
    },
    {
        version: 42,
        description: 'Track a per-conversation message version for cached derived views',
        up: (db) => {
            db.exec(`
                CREATE TABLE IF NOT EXISTS message_versions (
                    conversation_id TEXT PRIMARY KEY,
                    version INTEGER NOT NULL
                );
                INSERT OR IGNORE INTO message_versions (conversation_id, version)
                    SELECT DISTINCT conversation_id, 1 FROM messages;
                CREATE TRIGGER IF NOT EXISTS message_versions_insert AFTER INSERT ON messages BEGIN
                    INSERT INTO message_versions (conversation_id, version) VALUES (NEW.conversation_id, 1)
                        ON CONFLICT(conversation_id) DO UPDATE SET version = version + 1;
                END;
                CREATE TRIGGER IF NOT EXISTS message_versions_update AFTER UPDATE ON messages BEGIN
                    INSERT INTO message_versions (conversation_id, version) VALUES (NEW.conversation_id, 1)
                        ON CONFLICT(conversation_id) DO UPDATE SET version = version + 1;
                    INSERT INTO message_versions (conversation_id, version) VALUES (OLD.conversation_id, 1)
                        ON CONFLICT(conversation_id) DO UPDATE SET version = version + 1;
                END;
                CREATE TRIGGER IF NOT EXISTS message_versions_delete AFTER DELETE ON messages BEGIN
                    INSERT INTO message_versions (conversation_id, version) VALUES (OLD.conversation_id, 1)
                        ON CONFLICT(conversation_id) DO UPDATE SET version = version + 1;
                END;
            `)
        },
    },
    {
        version: 43,
        description: 'Persist remote model catalogues and pricing across restarts',
        up: (db) => db.exec(`
            CREATE TABLE IF NOT EXISTS catalog_cache (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                fetched_at INTEGER NOT NULL
            )
        `),
    },
    {
        version: 44,
        description: 'Drop in-app notifications; notify_user now delivers through messaging channels only',
        up: (db) => db.exec('DROP TABLE IF EXISTS notifications'),
    },
    {
        version: 45,
        description: 'Full-text index over user and assistant message text',
        up: (db) => {
            // messages has a TEXT primary key, so its implicit rowid may change on
            // VACUUM. The index keys its rows through message_search_rowids, whose
            // INTEGER PRIMARY KEY is stable, instead of messages.rowid.
            // Rebuilt from scratch so re-applied histories end in the same state.
            db.exec(`
                DROP TRIGGER IF EXISTS message_search_insert;
                DROP TRIGGER IF EXISTS message_search_delete;
                DROP TRIGGER IF EXISTS message_search_update;
                DROP TABLE IF EXISTS message_search;
                DROP TABLE IF EXISTS message_search_rowids;

                CREATE TABLE IF NOT EXISTS message_search_rowids (
                    rowid INTEGER PRIMARY KEY,
                    message_id TEXT NOT NULL UNIQUE
                );
                CREATE VIRTUAL TABLE IF NOT EXISTS message_search
                    USING fts5(content, tokenize = 'unicode61 remove_diacritics 2');

                INSERT INTO message_search_rowids (message_id)
                    SELECT id FROM messages WHERE role IN ('user', 'assistant') AND content <> '';
                INSERT INTO message_search (rowid, content)
                    SELECT r.rowid, m.content FROM message_search_rowids r JOIN messages m ON m.id = r.message_id;

                CREATE TRIGGER IF NOT EXISTS message_search_insert AFTER INSERT ON messages
                WHEN NEW.role IN ('user', 'assistant') AND NEW.content <> ''
                BEGIN
                    INSERT INTO message_search_rowids (message_id) VALUES (NEW.id);
                    INSERT INTO message_search (rowid, content)
                        SELECT rowid, NEW.content FROM message_search_rowids WHERE message_id = NEW.id;
                END;
                CREATE TRIGGER IF NOT EXISTS message_search_delete AFTER DELETE ON messages BEGIN
                    DELETE FROM message_search
                        WHERE rowid = (SELECT rowid FROM message_search_rowids WHERE message_id = OLD.id);
                    DELETE FROM message_search_rowids WHERE message_id = OLD.id;
                END;
                CREATE TRIGGER IF NOT EXISTS message_search_update AFTER UPDATE OF id, role, content ON messages BEGIN
                    DELETE FROM message_search
                        WHERE rowid = (SELECT rowid FROM message_search_rowids WHERE message_id = OLD.id);
                    DELETE FROM message_search_rowids WHERE message_id = OLD.id;
                    INSERT INTO message_search_rowids (message_id)
                        SELECT NEW.id WHERE NEW.role IN ('user', 'assistant') AND NEW.content <> '';
                    INSERT INTO message_search (rowid, content)
                        SELECT rowid, NEW.content FROM message_search_rowids WHERE message_id = NEW.id;
                END;
            `)
        },
    },
    {
        version: 46,
        description: 'Rename legacy media "artifact" names now that Artifacts is its own feature',
        up: (db) => renameLegacyMediaNames(db, getAppDataDir()),
    },
    {
        version: 47,
        description: 'Artifacts: versioned interactive pages, documents and diagrams',
        up: (db) => db.exec(`
            CREATE TABLE IF NOT EXISTS artifacts (
                id TEXT PRIMARY KEY,
                conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
                project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
                title TEXT NOT NULL,
                type TEXT NOT NULL CHECK(type IN ('html', 'react', 'svg', 'mermaid', 'markdown')),
                current_version INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_artifacts_conversation ON artifacts(conversation_id, updated_at);
            CREATE INDEX IF NOT EXISTS idx_artifacts_project ON artifacts(project_id, updated_at);
            CREATE INDEX IF NOT EXISTS idx_artifacts_updated ON artifacts(updated_at);

            CREATE TABLE IF NOT EXISTS artifact_versions (
                artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
                version INTEGER NOT NULL,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                message_id TEXT,
                tool_call_id TEXT,
                created_at INTEGER NOT NULL,
                PRIMARY KEY (artifact_id, version)
            );
        `),
    },
    {
        version: 48,
        description: 'Drop stream events of replies older scheduled runs saved without a transcript event',
        // Opening a chat replays events after its latest saved message. Those
        // runs saved their final reply without an event, so replay showed the
        // reply's stream again after the saved reply.
        up: (db) => db.exec(`
            WITH legacy_replies AS (
                SELECT m.conversation_id, MAX(m.created_at) AS replied_at FROM messages m
                WHERE m.role = 'assistant' AND NOT EXISTS (
                    SELECT 1 FROM chat_events t WHERE t.conversation_id = m.conversation_id
                      AND json_extract(t.event_json, '$.type') = 'transcript-item'
                      AND json_extract(t.event_json, '$.item.id') = m.id
                )
                GROUP BY m.conversation_id
            ),
            replay_cursors AS (
                SELECT conversation_id, MAX(sequence) AS cursor FROM chat_events
                WHERE json_extract(event_json, '$.type') = 'transcript-item'
                  AND json_extract(event_json, '$.item.type') = 'message'
                GROUP BY conversation_id
            )
            DELETE FROM chat_events
            WHERE json_extract(event_json, '$.type') IN
                ('stream-start', 'content-delta', 'media-added', 'stream-reset', 'stream-discard', 'stream-end')
              AND EXISTS (
                SELECT 1 FROM legacy_replies l WHERE l.conversation_id = chat_events.conversation_id
                  AND l.replied_at >= chat_events.created_at
              )
              AND chat_events.sequence > COALESCE(
                (SELECT cursor FROM replay_cursors c WHERE c.conversation_id = chat_events.conversation_id), 0
              )
        `),
    },
    {
        version: 49,
        description: 'Keep reply reasoning for later turns and drop todo lists that never got a task',
        up: (db) => {
            const columns = new Set((db.pragma('table_info(messages)') as Array<{ name: string }>).map((column) => column.name))
            if (!columns.has('reasoning_json')) db.exec('ALTER TABLE messages ADD COLUMN reasoning_json TEXT')
            // Runs that ended early left these behind as "running".
            db.exec("DELETE FROM run_plans WHERE items_json = '[]'")
        },
    },
    {
        version: 50,
        description: 'Keep the context added to a turn with its user message, so later turns replay it',
        up: (db) => {
            const columns = db.pragma('table_info(messages)') as Array<{ name: string }>
            if (!columns.some((column) => column.name === 'turn_context_json')) db.exec('ALTER TABLE messages ADD COLUMN turn_context_json TEXT')
        },
    },
    {
        version: 51,
        description: 'Rename the auto permission mode to ask; auto now runs reviewed tool calls',
        up: (db) => {
            // Chats in the former edit mode ask too: nobody chose the review that the new auto mode relies on.
            db.exec(`
                ALTER TABLE conversations ADD COLUMN permission_mode_next TEXT NOT NULL DEFAULT 'ask' CHECK(permission_mode_next IN ('read-only', 'ask', 'auto', 'full'));
                UPDATE conversations SET permission_mode_next = CASE WHEN permission_mode IN ('read-only', 'full') THEN permission_mode ELSE 'ask' END;
                ALTER TABLE conversations DROP COLUMN permission_mode;
                ALTER TABLE conversations RENAME COLUMN permission_mode_next TO permission_mode;
            `)
        },
    },
    {
        version: 52,
        description: 'Add task handoff fields and exclude memory-off messages from Dream review',
        up: (db) => {
            db.exec(`
                DROP TRIGGER IF EXISTS dream_message_insert;
                CREATE TRIGGER dream_message_insert AFTER INSERT ON messages
                WHEN NOT EXISTS (
                    SELECT 1 FROM conversations WHERE id = NEW.conversation_id
                    AND CASE WHEN json_valid(execution_config_json)
                        THEN json_extract(execution_config_json, '$.memoryFolderIds') = '[]' ELSE 1 END
                ) BEGIN
                    INSERT INTO dream_message_events(message_id) VALUES (NEW.id);
                END;
            `)
            const columns = db.pragma('table_info(project_tasks)') as { name: string }[]
            for (const column of ['acceptance_criteria', 'blocked_reason', 'completion_summary']) {
                if (!columns.some(row => row.name === column)) {
                    db.exec(`ALTER TABLE project_tasks ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`)
                }
            }
        },
    },
    {
        version: 53,
        description: 'Keep what artifacts save with localStorage',
        up: (db) => db.exec(`
            CREATE TABLE IF NOT EXISTS artifact_data (
                artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
                key TEXT NOT NULL,
                value TEXT NOT NULL,
                PRIMARY KEY (artifact_id, key)
            );
        `),
    },
]

/**
 * The media folder moved from `<data>/artifacts` to `<data>/media` (the move
 * itself happens at startup, before the database opens). Rewrite stored paths
 * and URLs, rename the two JSON columns, and rename the `artifactId` key of
 * media content blocks to `mediaId`. Free message text keeps its old links;
 * the file route maps those to the media folder.
 *
 * Re-running is harmless: column renames check first, and the rewrites only
 * touch values that still hold the old names.
 */
export function renameLegacyMediaNames(db: Database.Database, appDataDir: string): void {
    const renameColumn = (table: string, from: string, to: string) => {
        const columns = (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((column) => column.name)
        if (columns.includes(from) && !columns.includes(to)) db.exec(`ALTER TABLE ${table} RENAME COLUMN ${from} TO ${to}`)
    }
    renameColumn('staged_chat_attachments', 'artifact_json', 'attachment_json')
    renameColumn('queued_chat_messages', 'file_artifacts_json', 'file_attachments_json')

    const oldPrefix = join(appDataDir, 'artifacts') + sep
    const newPrefix = join(appDataDir, 'media') + sep
    // Paths appear as plain text, inside JSON strings (backslashes escaped on
    // Windows), and URL-encoded inside /api/files?path= links.
    const variants = new Map<string, string>([
        [oldPrefix, newPrefix],
        [JSON.stringify(oldPrefix).slice(1, -1), JSON.stringify(newPrefix).slice(1, -1)],
        [encodeURIComponent(oldPrefix), encodeURIComponent(newPrefix)],
    ])
    const rewrite = (table: string, column: string) => {
        const update = db.prepare(`UPDATE ${table} SET ${column} = REPLACE(${column}, ?, ?) WHERE instr(${column}, ?) > 0`)
        for (const [from, to] of variants) update.run(from, to, from)
    }
    rewrite('attachment_assets', 'original_path')
    rewrite('attachment_assets', 'text_path')
    rewrite('message_attachments', 'original_path')
    rewrite('message_attachments', 'text_path')
    rewrite('project_task_attachments', 'path')
    rewrite('messages', 'content_blocks_json')
    rewrite('staged_chat_attachments', 'attachment_json')
    rewrite('queued_chat_messages', 'file_attachments_json')
    rewrite('queued_chat_messages', 'image_urls_json')
    rewrite('queued_chat_messages', 'audio_urls_json')
    rewrite('chat_events', 'event_json')

    // A quote inside a JSON string value is always escaped, so this pattern
    // only ever matches an object key.
    for (const [table, column] of [['messages', 'content_blocks_json'], ['chat_events', 'event_json']]) {
        db.prepare(`UPDATE ${table} SET ${column} = REPLACE(${column}, '"artifactId":', '"mediaId":') WHERE instr(${column}, '"artifactId":') > 0`).run()
    }
}

/** The schema version this build produces and expects. */
export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version

export function getUserVersion(db: Database.Database): number {
    return db.pragma('user_version', { simple: true }) as number
}

/** Raised when the database was written by a newer build than this one. */
export class DatabaseVersionError extends Error {
    constructor(readonly databaseVersion: number, readonly supportedVersion: number) {
        super(
            `Database schema version ${databaseVersion} was written by a newer version of Cynosure (this build supports ${supportedVersion}). Update the app to open it.`,
        )
        this.name = 'DatabaseVersionError'
    }
}

export interface MigrationResult {
    from: number
    to: number
    applied: number[]
}

/**
 * Apply every migration after the database's recorded version.
 *
 * `migrations` is injectable so tests can drive the runner with synthetic
 * histories; production callers use the default.
 */
export function applySchemaMigrations(
    db: Database.Database,
    migrations: SchemaMigration[] = MIGRATIONS,
): MigrationResult {
    const target = migrations[migrations.length - 1]?.version ?? 0
    const from = getUserVersion(db)
    if (from > target) throw new DatabaseVersionError(from, target)

    // v1 is the new authoritative baseline. Pre-versioning databases are not
    // compatible with it, so rebuild their schema instead of stamping a
    // partially upgraded layout as current.
    const rebuilding = from === 0 && hasUserObjects(db)
    if (rebuilding) resetUnversionedSchema(db)

    const ordered = [...migrations].sort((a, b) => a.version - b.version)
    const applied: number[] = []
    for (const migration of ordered) {
        if (migration.version <= from) continue
        db.transaction(() => {
            migration.up(db)
            db.pragma(`user_version = ${migration.version}`)
        })()
        applied.push(migration.version)
    }

    if (rebuilding) {
        console.info(`[db] Rebuilt an unversioned database at schema version ${getUserVersion(db)}`)
    }

    return { from, to: getUserVersion(db), applied }
}

function tableExists(db: Database.Database, name: string): boolean {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))
}

function hasUserObjects(db: Database.Database): boolean {
    const row = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' LIMIT 1")
        .get()
    return Boolean(row)
}

function resetUnversionedSchema(db: Database.Database): void {
    const foreignKeysEnabled = db.pragma('foreign_keys', { simple: true }) === 1
    db.pragma('foreign_keys = OFF')
    try {
        db.transaction(() => {
            const objects = db.prepare(`
                SELECT type, name FROM sqlite_master
                WHERE type IN ('view', 'table') AND name NOT LIKE 'sqlite_%'
                ORDER BY CASE type WHEN 'view' THEN 0 ELSE 1 END
            `).all() as Array<{ type: 'table' | 'view'; name: string }>
            for (const object of objects) {
                const name = object.name.replace(/"/g, '""')
                db.exec(`DROP ${object.type.toUpperCase()} IF EXISTS "${name}"`)
            }
        })()
    } finally {
        if (foreignKeysEnabled) db.pragma('foreign_keys = ON')
    }
}
