import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { getDb } from '../../db/database.js'
import { getMcpManager, McpManager, type McpServerConfig } from '../../core/tools/mcp/mcp-manager.js'
import { getToolRegistry, type ToolNamespace } from '../../core/tools/tool-registry.js'
import { readFileSync } from 'fs'
import { registerMcpTools, findMcpIcon, findEnvHints, type McpEnvHint } from './utils.js'
import { renderOAuthCallbackPage } from './oauth-callback-page.js'
import { createMcpServerId } from './server-id.js'
import type { McpStartupServer } from '@shared/types'

type McpServerRow = {
    id: string
    name: string
    original_name?: string | null
    custom_name?: string | null
    command: string
    args_json: string
    env_json: string
    enabled: number
    icon_url?: string | null
    origin?: string | null
    description?: string
    env_hints_json?: string | null
    created_at?: number
    updated_at?: number
}

function trimToNull(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null
}

function deriveOriginalName(input: { originalName?: unknown; original_name?: unknown; name?: unknown; command?: unknown; args?: unknown }): string {
    const explicit = trimToNull(input.originalName) || trimToNull(input.original_name) || trimToNull(input.name)
    if (explicit) return explicit

    if (Array.isArray(input.args)) {
        const packageArg = [...input.args].reverse().find((arg) =>
            typeof arg === 'string'
            && !arg.startsWith('-')
            && (arg.startsWith('@') || !arg.includes('/'))
            && arg !== 'run'
            && arg !== 'mcp-remote'
        )
        if (packageArg) return packageArg
    }

    return trimToNull(input.command) || 'MCP Server'
}

function effectiveName(row: Pick<McpServerRow, 'name'> & { original_name?: string | null; custom_name?: string | null }): string {
    return row.custom_name?.trim() || row.original_name?.trim() || row.name
}

function syncOriginalNameFromServerInfo(serverId: string, fallbackName: string): string {
    const manager = getMcpManager()
    const serverInfo = manager.getServerInfo(serverId)
    const originalName = trimToNull(serverInfo?.title) || fallbackName
    const db = getDb()
    db.prepare('UPDATE mcp_servers SET original_name = ?, name = COALESCE(NULLIF(custom_name, \'\'), ?), updated_at = ? WHERE id = ?')
        .run(originalName, originalName, Date.now(), serverId)
    return originalName
}

function buildMcpNamespace(serverId: string, name: string, manager: McpManager = getMcpManager()): ToolNamespace {
    const serverInfo = manager.getServerInfo(serverId)
    const row = getDb().prepare('SELECT description FROM mcp_servers WHERE id = ?').get(serverId) as { description: string } | undefined
    const description = row?.description?.trim() || serverInfo?.description
    return {
        id: `mcp:${serverId}`,
        label: name || serverInfo?.title || serverId,
        description,
    }
}

/**
 * Keep the tool registry in sync with background changes: OAuth completion,
 * tools/list_changed, unexpected disconnects and automatic reconnects.
 */
function setupToolsChangedCallback(): void {
    const manager = getMcpManager()
    const registry = getToolRegistry()

    manager.setOnToolsChanged((serverId, tools, config) => {
        registry.unregisterByNamespace(`mcp:${serverId}`)
        if (!tools) return
        const row = getDb().prepare('SELECT * FROM mcp_servers WHERE id = ?').get(serverId) as McpServerRow | undefined
        if (!row) return
        const originalName = syncOriginalNameFromServerInfo(serverId, row.original_name || config.name)
        const ns = buildMcpNamespace(serverId, row.custom_name?.trim() || originalName, manager)
        registerMcpTools(tools, ns, registry)
    })
}

/** Load saved MCP servers from DB and connect enabled ones */
export async function loadSavedMcpServers(onProgress?: (server: McpStartupServer) => void): Promise<void> {
    setupToolsChangedCallback()

    const db = getDb()
    const rows = db.prepare('SELECT * FROM mcp_servers WHERE enabled = 1 ORDER BY created_at').all() as McpServerRow[]

    const manager = getMcpManager()
    const registry = getToolRegistry()

    const configs: McpServerConfig[] = rows.map((row) => ({
        id: row.id,
        name: effectiveName(row),
        command: row.command,
        args: JSON.parse(row.args_json),
        env: JSON.parse(row.env_json),
        enabled: true
    }))

    await Promise.allSettled(
        configs.map(async (config) => {
            const startedAt = Date.now()
            onProgress?.({ id: config.id, name: config.name, status: 'connecting', elapsedMs: 0 })
            try {
                const tools = await manager.connect(config)
                const originalName = syncOriginalNameFromServerInfo(config.id, config.name)
                config.name = rows.find((row) => row.id === config.id)?.custom_name?.trim() || originalName
                const ns = buildMcpNamespace(config.id, config.name, manager)
                registerMcpTools(tools, ns, registry)
                const elapsedMs = Date.now() - startedAt
                console.log(`[startup] MCP "${config.name}" connected: ${tools.length} tools (${elapsedMs}ms)`)
                onProgress?.({ id: config.id, name: config.name, status: 'connected', elapsedMs, toolCount: tools.length })
            } catch (err) {
                const elapsedMs = Date.now() - startedAt
                const status = manager.hasPendingAuthConnection(config.id) ? 'auth-required' : 'error'
                console.log(`[startup] MCP "${config.name}" ${status} (${elapsedMs}ms)`)
                onProgress?.({ id: config.id, name: config.name, status, elapsedMs })
                console.error(`Failed to connect MCP server '${config.name}':`, (err as Error).message)
            }
        })
    )
}

export async function registerMcpServerRoutes(app: FastifyInstance): Promise<void> {
    // GET /api/mcp/servers — list all MCP server configs
    app.get('/servers', async () => {
        const db = getDb()
        const rows = db.prepare('SELECT * FROM mcp_servers ORDER BY created_at').all() as McpServerRow[]

        const manager = getMcpManager()
        const pendingAuths = manager.getPendingAuths()

        return rows.map((row) => {
            const srvInfo = manager.getServerInfo(row.id) || null

            // Resolve icon: a local icon.png sitting next to the server entry
            // wins over remote URLs, since remote icons can 404 or be blocked
            // by CORS / offline mode, while the on-disk one is always reachable.
            const localIcon = findMcpIcon(row.args_json)
            const iconUrl = localIcon
                ? `/api/mcp/servers/${row.id}/icon`
                : (row.icon_url
                    || srvInfo?.icons?.[0]?.src
                    || null)

            // Resolve env hints: local server.json > stored DB hints
            const liveHints = findEnvHints(row.args_json)
            const storedHints = row.env_hints_json ? JSON.parse(row.env_hints_json) as McpEnvHint[] : null

            // Sync live hints back to DB so npx packages stay up-to-date
            if (liveHints && JSON.stringify(liveHints) !== row.env_hints_json) {
                db.prepare('UPDATE mcp_servers SET env_hints_json = ? WHERE id = ?')
                    .run(JSON.stringify(liveHints), row.id)
            }

            return {
                id: row.id,
                name: effectiveName(row),
                originalName: row.original_name || row.name,
                customName: row.custom_name || null,
                command: row.command,
                args: JSON.parse(row.args_json) as string[],
                env: JSON.parse(row.env_json) as Record<string, string>,
                enabled: row.enabled === 1,
                icon_url: iconUrl,
                origin: row.origin,
                description: row.description || '',
                connected: manager.isConnected(row.id),
                toolCount: manager.getTools(row.id).length,
                pendingAuthUrl: pendingAuths[row.id] || null,
                envHints: liveHints || storedHints,
                serverInfo: srvInfo,
            }
        })
    })

    // GET /api/mcp/servers/:id/tools — list tools for a specific connected MCP server
    app.get<{ Params: { id: string } }>('/servers/:id/tools', async (req, reply) => {
        const { id } = req.params
        const db = getDb()
        const row = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as McpServerRow | undefined

        if (!row) {
            return reply.status(404).send({ error: 'Server not found' })
        }

        const manager = getMcpManager()
        if (!manager.isConnected(id)) {
            return reply.status(409).send({ error: 'Server is not connected' })
        }

        const tools = manager.getTools(id)
        return tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            serverId: row.id,
            serverName: effectiveName(row),
        }))
    })

    // GET /api/mcp/servers/:id/icon — serve icon from MCP folder
    app.get<{ Params: { id: string } }>('/servers/:id/icon', async (req, reply) => {
        const { id } = req.params
        const db = getDb()
        const row = db.prepare('SELECT command, args_json, icon_url FROM mcp_servers WHERE id = ?').get(id) as {
            command: string; args_json: string; icon_url: string | null
        } | undefined
        if (!row) return reply.status(404).send({ error: 'Server not found' })

        // Always prefer a local icon file over the stored remote URL — the
        // local file is always reachable, the remote one may 404 or be
        // blocked by CORS / offline mode.
        const localIcon = findMcpIcon(row.args_json)
        if (localIcon) {
            const data = readFileSync(localIcon.path)
            return reply.header('Content-Type', localIcon.mime).header('Cache-Control', 'public, max-age=3600').send(data)
        }

        // No local icon — fall back to the stored remote URL
        if (row.icon_url) return reply.redirect(row.icon_url)

        return reply.status(404).send({ error: 'No icon found' })
    })

    // POST /api/mcp/servers — add a new MCP server
    app.post<{
        Body: {
            name?: string
            originalName?: string
            customName?: string | null
            command: string
            args?: string[]
            env?: Record<string, string>
            enabled?: boolean
            icon_url?: string
            origin?: string
            description?: string
            env_hints?: McpEnvHint[]
        }
    }>('/servers', async (req, reply) => {
        const { name, originalName, customName, command, args, env, enabled, icon_url, origin, description, env_hints } = req.body

        if (!command) {
            return reply.status(400).send({ error: 'command is required' })
        }

        const db = getDb()
        const now = Date.now()
        const isEnabled = enabled !== false
        const envHintsJson = env_hints?.length ? JSON.stringify(env_hints) : null
        const original = deriveOriginalName({ originalName, name, command, args })
        const id = createMcpServerId(original)
        const custom = customName !== undefined ? trimToNull(customName) : null
        const displayName = custom || original

        db.prepare(
            `INSERT INTO mcp_servers (id, name, original_name, custom_name, command, args_json, env_json, enabled, icon_url, origin, description, env_hints_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(id, displayName, original, custom, command, JSON.stringify(args || []), JSON.stringify(env || {}), isEnabled ? 1 : 0, icon_url || null, origin || null, description?.trim() || '', envHintsJson, now, now)

        const config: McpServerConfig = {
            id,
            name: displayName,
            command,
            args: args || [],
            env: env || {},
            enabled: isEnabled
        }

        // Connect if enabled
        if (isEnabled) {
            try {
                const manager = getMcpManager()
                const registry = getToolRegistry()
                const tools = await manager.connect(config)
                const syncedOriginal = syncOriginalNameFromServerInfo(id, original)
                const ns = buildMcpNamespace(id, custom || syncedOriginal, manager)
                registerMcpTools(tools, ns, registry)
                return { id, connected: true, toolCount: tools.length }
            } catch (err) {
                const manager = getMcpManager()
                const pendingAuthUrl = manager.getPendingAuths()[id] || null
                return { id, connected: false, error: (err as Error).message, pendingAuthUrl }
            }
        }

        return { id, connected: false }
    })

    // POST /api/mcp/servers/:id/toggle — enable/disable a server
    app.post<{ Params: { id: string } }>('/servers/:id/toggle', async (req, reply) => {
        const { id } = req.params
        const db = getDb()
        const row = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as McpServerRow | undefined

        if (!row) {
            return reply.status(404).send({ error: 'Server not found' })
        }

        const newEnabled = row.enabled === 0
        db.prepare('UPDATE mcp_servers SET enabled = ?, updated_at = ? WHERE id = ?').run(
            newEnabled ? 1 : 0,
            Date.now(),
            id
        )

        const manager = getMcpManager()
        const registry = getToolRegistry()

        if (newEnabled) {
            const config: McpServerConfig = {
                id: row.id,
                name: effectiveName(row),
                command: row.command,
                args: JSON.parse(row.args_json),
                env: JSON.parse(row.env_json),
                enabled: true
            }
            try {
                const tools = await manager.connect(config)
                const originalName = syncOriginalNameFromServerInfo(id, row.original_name || config.name)
                const ns = buildMcpNamespace(id, row.custom_name?.trim() || originalName, manager)
                registerMcpTools(tools, ns, registry)
                return { enabled: true, connected: true, toolCount: tools.length }
            } catch (err) {
                return { enabled: true, connected: false, error: (err as Error).message }
            }
        } else {
            registry.unregisterByNamespace(`mcp:${id}`)
            await manager.disconnect(id)
            return { enabled: false, connected: false }
        }
    })

    // DELETE /api/mcp/servers/:id — remove a server
    app.delete<{ Params: { id: string } }>('/servers/:id', async (req) => {
        const { id } = req.params
        const db = getDb()
        const manager = getMcpManager()
        const registry = getToolRegistry()

        // Clean up cached OAuth tokens for remote servers
        const row = db.prepare('SELECT args_json FROM mcp_servers WHERE id = ?').get(id) as { args_json: string } | undefined
        if (row) {
            const remoteUrl = McpManager.extractRemoteUrl(JSON.parse(row.args_json))
            if (remoteUrl) McpManager.clearMcpRemoteAuth(remoteUrl, id)
        }

        registry.unregisterByNamespace(`mcp:${id}`)
        await manager.disconnect(id)
        db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id)
        return { success: true }
    })

    // PUT /api/mcp/servers/:id — update a server's config
    app.put<{
        Params: { id: string }
        Body: { name?: string; originalName?: string; customName?: string | null; command?: string; args?: string[]; env?: Record<string, string>; description?: string }
    }>('/servers/:id', async (req, reply) => {
        const { id } = req.params
        const { name, originalName, customName, command, args, env, description } = req.body

        const db = getDb()
        const row = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as McpServerRow | undefined

        if (!row) {
            return reply.status(404).send({ error: 'Server not found' })
        }

        const updatedOriginalName = trimToNull(originalName) || row.original_name || row.name
        const updatedCustomName = customName !== undefined
            ? trimToNull(customName)
            : (name !== undefined ? trimToNull(name) : (row.custom_name || null))
        const updatedName = updatedCustomName || updatedOriginalName
        const updatedCommand = command ?? row.command
        const updatedArgs = args ?? JSON.parse(row.args_json)
        const updatedEnv = env ?? JSON.parse(row.env_json)
        const updatedDescription = description !== undefined ? description.trim() : (row.description || '')

        db.prepare(
            'UPDATE mcp_servers SET name = ?, original_name = ?, custom_name = ?, command = ?, args_json = ?, env_json = ?, description = ?, updated_at = ? WHERE id = ?'
        ).run(updatedName, updatedOriginalName, updatedCustomName, updatedCommand, JSON.stringify(updatedArgs), JSON.stringify(updatedEnv), updatedDescription, Date.now(), id)

        // Reconnect if the server was enabled
        const manager = getMcpManager()
        const registry = getToolRegistry()

        if (row.enabled) {
            registry.unregisterByNamespace(`mcp:${id}`)

            const config: McpServerConfig = {
                id,
                name: updatedName,
                command: updatedCommand,
                args: updatedArgs,
                env: updatedEnv,
                enabled: true
            }

            try {
                const tools = await manager.connect(config)
                const syncedOriginal = syncOriginalNameFromServerInfo(id, updatedOriginalName)
                const ns = buildMcpNamespace(id, updatedCustomName || syncedOriginal, manager)
                registerMcpTools(tools, ns, registry)
                return { success: true, connected: true, toolCount: tools.length }
            } catch (err) {
                return { success: true, connected: false, error: (err as Error).message }
            }
        } else {
            return { success: true, connected: false }
        }
    })

    // POST /api/mcp/servers/:id/reconnect — reconnect a server
    app.post<{ Params: { id: string } }>('/servers/:id/reconnect', async (req, reply) => {
        const { id } = req.params
        const db = getDb()
        const row = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as McpServerRow | undefined

        if (!row) {
            return reply.status(404).send({ error: 'Server not found' })
        }

        const manager = getMcpManager()
        const registry = getToolRegistry()

        registry.unregisterByNamespace(`mcp:${id}`)

        const config: McpServerConfig = {
            id: row.id,
            name: effectiveName(row),
            command: row.command,
            args: JSON.parse(row.args_json),
            env: JSON.parse(row.env_json),
            enabled: row.enabled === 1
        }

        try {
            const tools = await manager.connect(config)
            const originalName = syncOriginalNameFromServerInfo(id, row.original_name || config.name)
            const ns = buildMcpNamespace(id, row.custom_name?.trim() || originalName, manager)
            registerMcpTools(tools, ns, registry)
            return { connected: true, toolCount: tools.length }
        } catch (err) {
            return { connected: false, error: (err as Error).message }
        }
    })

    // POST /api/mcp/servers/:id/reauth — clear cached OAuth tokens and reconnect (forces fresh auth)
    app.post<{ Params: { id: string } }>('/servers/:id/reauth', async (req, reply) => {
        const { id } = req.params
        const db = getDb()
        const row = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as McpServerRow | undefined

        if (!row) {
            return reply.status(404).send({ error: 'Server not found' })
        }

        const args: string[] = JSON.parse(row.args_json)
        const remoteUrl = McpManager.extractRemoteUrl(args)
        let cleared = 0
        if (remoteUrl) {
            cleared = McpManager.clearMcpRemoteAuth(remoteUrl, id)
        }

        // Disconnect, unregister tools, then reconnect to trigger fresh auth
        const manager = getMcpManager()
        const registry = getToolRegistry()
        registry.unregisterByNamespace(`mcp:${id}`)
        await manager.disconnect(id)

        const config: McpServerConfig = {
            id: row.id,
            name: effectiveName(row),
            command: row.command,
            args,
            env: JSON.parse(row.env_json),
            enabled: row.enabled === 1
        }

        try {
            const tools = await manager.connect(config)
            const originalName = syncOriginalNameFromServerInfo(id, row.original_name || config.name)
            const ns = buildMcpNamespace(id, row.custom_name?.trim() || originalName, manager)
            registerMcpTools(tools, ns, registry)
            return { connected: true, toolCount: tools.length, clearedTokenFiles: cleared }
        } catch (err) {
            // Expected when auth is required — the process stays alive for OAuth
            return { connected: false, authRequired: manager.hasPendingAuthConnection(id), error: (err as Error).message, clearedTokenFiles: cleared }
        }
    })

    // GET /api/mcp/prompts — prompts offered by connected servers (slash commands)
    app.get('/prompts', async () => {
        const rows = getDb().prepare('SELECT * FROM mcp_servers').all() as McpServerRow[]
        const names = new Map(rows.map((row) => [row.id, effectiveName(row)]))
        return getMcpManager().getPrompts().flatMap(({ serverId, serverName, prompts }) =>
            prompts.map((prompt) => ({
                serverId,
                serverName: names.get(serverId) || serverName,
                name: prompt.name,
                title: prompt.title || null,
                description: prompt.description || null,
                arguments: (prompt.arguments || []).map((arg) => ({
                    name: arg.name, description: arg.description || null, required: arg.required === true,
                })),
            })))
    })

    // POST /api/mcp/servers/:id/prompts/render — fill in a prompt and return its text
    app.post<{ Params: { id: string }; Body: { name?: string; arguments?: Record<string, string> } }>(
        '/servers/:id/prompts/render',
        async (req, reply) => {
            const { name, arguments: args } = req.body ?? {}
            if (!name) return reply.status(400).send({ error: 'name is required' })
            if (!getMcpManager().isConnected(req.params.id)) return reply.status(409).send({ error: 'Server is not connected' })
            try {
                return { text: await getMcpManager().renderPrompt(req.params.id, name, args ?? {}) }
            } catch (err) {
                return reply.status(502).send({ error: (err as Error).message })
            }
        }
    )

    // GET /api/mcp/oauth/redirect-url — the address to register for the user's own OAuth app
    app.get('/oauth/redirect-url', async () => ({ redirectUrl: getMcpManager().getOAuthRedirectUrl() }))

    /** Where the browser returns after signing in to a remote server. */
    const handleOAuthCallback = async (req: FastifyRequest, reply: FastifyReply, pendingServerId?: string) => {
        const params = new URL(req.url, 'http://localhost').searchParams
        const oauthError = params.get('error')

        if (oauthError) {
            return reply.type('text/html').send(renderOAuthCallbackPage({
                title: 'Authorization Failed',
                message: 'Cynosure could not complete authorization for this MCP server.',
                detail: `Error: ${oauthError}`,
                variant: 'error',
            }))
        }

        if (!params.get('code')) {
            return reply.status(400).type('text/html').send(renderOAuthCallbackPage({
                title: 'Missing Authorization Code',
                message: 'No authorization code was provided in the callback.',
                variant: 'warning',
            }))
        }

        const manager = getMcpManager()
        const registry = getToolRegistry()

        try {
            const { serverId, tools } = await manager.finishHttpAuth(params, pendingServerId)
            // Tools were auto-registered via the auth-complete callback,
            // but register explicitly in case the callback wasn't set up
            const db = getDb()
            const row = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(serverId) as McpServerRow | undefined
            if (row) {
                const originalName = syncOriginalNameFromServerInfo(serverId, row.original_name || effectiveName(row))
                const ns = buildMcpNamespace(serverId, row.custom_name?.trim() || originalName, manager)
                registerMcpTools(tools, ns, registry)
            }

            return reply.type('text/html').send(renderOAuthCallbackPage({
                title: 'Authorization Complete',
                message: tools.length === 0
                    ? 'The MCP server connected successfully.'
                    : `${tools.length} MCP ${tools.length === 1 ? 'tool is' : 'tools are'} ready to use.`,
                variant: 'success',
                autoClose: true,
            }))
        } catch (err) {
            return reply.status(500).type('text/html').send(renderOAuthCallbackPage({
                title: 'Connection Failed',
                message: 'Cynosure received the callback, but could not connect the MCP server.',
                detail: (err as Error).message || 'Unknown error',
                variant: 'error',
            }))
        }
    }

    // GET /api/mcp/oauth/callback — OAuth redirect address shared by all remote servers
    app.get('/oauth/callback', (req, reply) => handleOAuthCallback(req, reply))

    // GET /api/mcp/oauth/callback/:serverId — still used by servers registered before the shared address
    app.get<{ Params: { serverId: string } }>('/oauth/callback/:serverId', (req, reply) =>
        handleOAuthCallback(req, reply, req.params.serverId))
}
