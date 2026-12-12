import { broadcast } from '../../../ws.js'
import {
    auth,
    Client,
    ProtocolError,
    SdkError,
    SdkErrorCode,
    SSEClientTransport,
    StreamableHTTPClientTransport,
    UnauthorizedError,
    type Prompt,
    type Tool as McpTool,
    type VersionNegotiationMode,
} from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import type { ToolDefinition, ToolResult } from '../../gateway/providers/base.provider.js'
import { McpOAuthProvider, type OAuthClientSettings } from './oauth-provider.js'
import { normalizeMcpToolResult } from './mcp-result.js'
import { buildResourceTools } from './mcp-resources.js'
import { listPrompts, renderPrompt } from './mcp-prompts.js'
import { callMcpTool, enableElicitation, TOOL_MAX_TIMEOUT_MS } from './mcp-tool-call.js'
import { describeMcpConnectionError, toMcpConnectionError } from './connection-error.js'
import { existsSync, readdirSync, unlinkSync, rmSync } from 'fs'
import { join } from 'path'
import { createHash } from 'crypto'
import { homedir } from 'os'

/** Rewrite absolute file paths in tool text output to API-served URLs */
function rewriteFilePathsInText(text: string): string {
    // Match absolute paths to common generated/readable files.
    return text.replace(
        /(?:^|\s|\()((?:\/[^\s"'<>)]|%20)+\.(?:png|jpe?g|gif|webp|bmp|svg|mp4|webm|ogg|mp3|wav|flac|pdf|docx?|odt|rtf|txt|md))\b/gi,
        (match, path) => match.replace(path, `/api/files?path=${encodeURIComponent(path)}`)
    )
}

export interface McpServerConfig {
    id: string
    name: string
    command: string
    args: string[]
    env?: Record<string, string>
    enabled: boolean
}

type RemoteTransport = StreamableHTTPClientTransport | SSEClientTransport

interface McpConnection {
    client: Client
    transport: StdioClientTransport | RemoteTransport
    /** Config with the display name resolved from the server's metadata. */
    config: McpServerConfig
    /** Config exactly as stored, used to reconnect after an unexpected close. */
    sourceConfig: McpServerConfig
    tools: ToolDefinition[]
    prompts: Prompt[]
    slug: string
    serverInfo?: { title?: string; description?: string; websiteUrl?: string; icons?: Array<{ src: string; mimeType?: string }> }
    /** Server-provided usage instructions from the initialize result, capped in length. */
    instructions?: string
    /** Whether this connection uses a remote transport (vs stdio). */
    isHttp?: boolean
    /** OAuth provider for remote connections (needed for re-auth). */
    oauthProvider?: McpOAuthProvider
}

interface PendingAuthConnection {
    client: Client
    transport: StdioClientTransport
    config: McpServerConfig
    connectPromise: Promise<void>
}

/** Remote sign-in waiting for the browser to return to the callback address. */
interface PendingHttpAuth {
    provider: McpOAuthProvider
    config: McpServerConfig
    remote: ParsedRemoteConfig
    expiry: NodeJS.Timeout
}

/**
 * Callback invoked whenever the tools a server exposes change outside an API
 * request: background OAuth completion, `tools/list_changed`, an unexpected
 * disconnect (`tools` is null) or a successful automatic reconnect.
 */
export type ToolsChangedCallback = (serverId: string, tools: ToolDefinition[] | null, config: McpServerConfig) => void

/** How long to keep the child process alive while waiting for OAuth (5 minutes). */
const AUTH_WAIT_TIMEOUT_MS = 5 * 60 * 1000
/** How long a remote OAuth flow may stay pending before it is discarded (15 minutes). */
const HTTP_AUTH_WAIT_TIMEOUT_MS = 15 * 60 * 1000
/** How long to wait for a standard MCP server to connect before timing out (60 seconds) */
const STANDARD_TIMEOUT_MS = 60 * 1000
/** Automatic reconnect after an unexpected close: 1s, 2s, 4s, 8s, 16s. */
const RECONNECT_MAX_ATTEMPTS = 5
const RECONNECT_BASE_DELAY_MS = 1000
/** How long a remote server may take to answer which protocol version it speaks. */
const VERSION_PROBE_TIMEOUT_MS = 10 * 1000
const AUTH_REQUIRED_MESSAGE = 'Authorization required — use the Authorize button to connect.'
/** Protocol revision without an initialize handshake; some local servers speak nothing else. */
const MODERN_PROTOCOL: VersionNegotiationMode = { pin: '2026-07-28' }
const REMOTE_COMMAND = 'remote'
const SMITHERY_RETIRED_MESSAGE = 'Smithery shut down its hosted MCP servers on October 31, 2026, so this server can no longer connect. '
    + 'Remove it and install a replacement from the Recommended list in the MCP directory.'

/** Upper bound for server instructions so one verbose server cannot flood every system prompt. */
export const MAX_MCP_INSTRUCTIONS_CHARS = 4000

function capInstructions(text: string | undefined): string | undefined {
    const trimmed = text?.trim()
    if (!trimmed) return undefined
    return trimmed.length > MAX_MCP_INSTRUCTIONS_CHARS ? `${trimmed.slice(0, MAX_MCP_INSTRUCTIONS_CHARS)}…` : trimmed
}

export type RemoteTransportKind = 'streamable-http' | 'sse'

type ParsedRemoteConfig = {
    url: string
    headers: Record<string, string>
    transport: RemoteTransportKind
    /** OAuth app credentials the user entered for this server. */
    oauth?: OAuthClientSettings
}

/**
 * Expand `${VAR}` and `${VAR:-default}` references (same syntax as Claude Code's
 * .mcp.json). Unresolved references are left intact so the failure is visible.
 */
export function expandEnvRefs(value: string, env?: Record<string, string | undefined>): string {
    return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (match, name: string, fallback?: string) =>
        env?.[name] ?? process.env[name] ?? fallback ?? match)
}

export class McpManager {
    private connections = new Map<string, McpConnection>()
    private pendingAuths = new Map<string, string>()
    private pendingAuthConnections = new Map<string, PendingAuthConnection>()
    private pendingHttpAuths = new Map<string, PendingHttpAuth>()
    private reconnectTimers = new Map<string, NodeJS.Timeout>()
    /** Bumped on every explicit disconnect so in-flight automatic reconnects can tell they are stale. */
    private lifecycleGeneration = new Map<string, number>()
    private onToolsChangedCallback?: ToolsChangedCallback
    /** Base URL of the Cynosure server (e.g. http://127.0.0.1:3099). Set before connecting HTTP servers. */
    private serverBaseUrl = ''

    /** Register a callback that fires when a server's tools change in the background. */
    setOnToolsChanged(cb: ToolsChangedCallback): void {
        this.onToolsChangedCallback = cb
    }

    /** Set the base URL so HTTP connections can construct OAuth callback URLs. */
    setServerBaseUrl(url: string): void {
        this.serverBaseUrl = url
    }

    /** Where sign-in pages send the browser back to; users register it for their own OAuth apps. */
    getOAuthRedirectUrl(): string {
        return `${this.serverBaseUrl}/api/mcp/oauth/callback`
    }

    /** Sanitise a server name into a valid function-name segment */
    private sanitiseName(name: string): string {
        return name
            .toLowerCase()
            .replace(/^mcp[-_\s]+/i, '')  // Strip leading "mcp-" / "mcp_" prefix to avoid mcp_mcp_ doubling
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_|_$/g, '')
            || 'server'
    }

    async connect(config: McpServerConfig): Promise<ToolDefinition[]> {
        // Tear down any existing connection for this server
        await this.teardown(config.id)

        if (McpManager.isRetiredSmitheryConfig(config)) throw new Error(SMITHERY_RETIRED_MESSAGE)

        // Use a remote transport for remote servers (manual remote, registry remotes, mcp-remote, Smithery)
        const remote = this.parseRemoteConfig(config)
        if (remote && this.serverBaseUrl) {
            try {
                return await this.connectHttp(config, remote)
            } catch (err) {
                // Auth-related errors should not fallback to stdio
                if (err instanceof UnauthorizedError ||
                    (err as Error).message === AUTH_REQUIRED_MESSAGE) {
                    throw err
                }
                // Non-auth error — fall back to stdio transport for wrapper commands only.
                if (config.command === REMOTE_COMMAND) throw err
                console.warn(`HTTP transport failed for "${config.name}", falling back to stdio:`, describeMcpConnectionError(err))
            }
        }

        return this.connectStdio(config)
    }

    private createClient(config: McpServerConfig, mode: VersionNegotiationMode): Client {
        const refresh = { autoRefresh: false, onChanged: () => { void this.refreshTools(config.id, client) } }
        const client: Client = new Client({ name: 'cynosure', version: '1.0.2-beta.1' }, {
            capabilities: { elicitation: { form: {}, url: {} } },
            versionNegotiation: { mode, probe: { timeoutMs: VERSION_PROBE_TIMEOUT_MS } },
            listChanged: { tools: refresh, prompts: refresh, resources: refresh },
        })
        enableElicitation(client, config.name)
        return client
    }

    private createRemoteTransport(remote: ParsedRemoteConfig, provider: McpOAuthProvider): RemoteTransport {
        const options = {
            authProvider: provider,
            requestInit: Object.keys(remote.headers).length ? { headers: remote.headers } : undefined,
        }
        return remote.transport === 'sse'
            ? new SSEClientTransport(new URL(remote.url), options)
            : new StreamableHTTPClientTransport(new URL(remote.url), {
                ...options,
                // Asking again cannot widen a scope the user fixed.
                onInsufficientScope: remote.oauth?.scope ? 'throw' : 'reauthorize',
            })
    }

    private createOAuthProvider(config: McpServerConfig, remote: ParsedRemoteConfig): McpOAuthProvider {
        const redirectUrl = this.getOAuthRedirectUrl()
        const provider: McpOAuthProvider = new McpOAuthProvider(remote.url, {
            redirectUrl,
            legacyRedirectUrl: `${redirectUrl}/${encodeURIComponent(config.id)}`,
            // Tokens are stored per server, so two entries for the same URL can use different accounts.
            storageKey: McpOAuthProvider.serverStorageKey(config.id, remote.url),
            client: remote.oauth,
            onRedirect: (url) => this.awaitHttpAuth(config, remote, provider, url),
        })
        return provider
    }

    /** Remember a sign-in the user has to finish in the browser; a newer one replaces it. */
    private awaitHttpAuth(config: McpServerConfig, remote: ParsedRemoteConfig, provider: McpOAuthProvider, authUrl: string): void {
        console.warn(`MCP server "${config.name}" requires OAuth authorization (${remote.transport} transport).`)
        this.dropPendingHttpAuth(config.id)
        const expiry = setTimeout(() => {
            this.dropPendingHttpAuth(config.id)
            broadcast('mcp-server-status', { serverId: config.id, connected: this.isConnected(config.id) })
        }, HTTP_AUTH_WAIT_TIMEOUT_MS)
        expiry.unref?.()
        this.pendingHttpAuths.set(config.id, { provider, config, remote, expiry })
        this.pendingAuths.set(config.id, authUrl)
        broadcast('mcp-auth-needed', { serverId: config.id, serverName: config.name, authUrl })
    }

    private dropPendingHttpAuth(serverId: string): void {
        const pending = this.pendingHttpAuths.get(serverId)
        if (!pending) return
        clearTimeout(pending.expiry)
        this.pendingHttpAuths.delete(serverId)
        this.pendingAuths.delete(serverId)
    }

    /** Connect using a remote transport (Streamable HTTP or legacy SSE) with OAuth support. */
    private async connectHttp(
        config: McpServerConfig,
        remote: ParsedRemoteConfig,
        provider = this.createOAuthProvider(config, remote),
    ): Promise<ToolDefinition[]> {
        this.dropPendingHttpAuth(config.id)
        // Servers such as Google's answer without a sign-in and only refuse the actual
        // tool calls. Entered credentials mean the user wants to sign in, so start there.
        if (remote.oauth?.clientId && !provider.tokens()) {
            let result: Awaited<ReturnType<typeof auth>>
            try {
                result = await auth(provider, { serverUrl: remote.url })
            } catch (err) {
                throw toMcpConnectionError(err)
            }
            if (result === 'REDIRECT') throw new Error(AUTH_REQUIRED_MESSAGE)
        }

        // Newer servers have no initialize handshake; ask first, and fall back for
        // servers that mishandle the question instead of rejecting it properly.
        const modes: VersionNegotiationMode[] = remote.transport === 'sse' ? ['legacy'] : ['auto', 'legacy']
        for (const mode of modes) {
            const client = this.createClient(config, mode)
            const transport = this.createRemoteTransport(remote, provider)
            try {
                await client.connect(transport)
            } catch (err) {
                try { await transport.close() } catch { /* ignore */ }
                if (err instanceof UnauthorizedError || this.pendingHttpAuths.has(config.id)) throw new Error(AUTH_REQUIRED_MESSAGE)
                const retry = mode === 'auto' && err instanceof SdkError && err.code !== SdkErrorCode.ClientHttpAuthentication
                if (retry) continue
                throw toMcpConnectionError(err)
            }
            return this.publishConnection(config, client, transport, { isHttp: true, oauthProvider: provider })
        }
        throw new Error('unreachable')
    }

    /**
     * Complete a remote sign-in with the query the browser brought back to the
     * callback address. `serverId` is only known on the older per-server address;
     * otherwise the one-time state identifies the server.
     */
    async finishHttpAuth(params: URLSearchParams, serverId?: string): Promise<{ serverId: string; tools: ToolDefinition[] }> {
        const candidates = [...this.pendingHttpAuths].filter(([id]) => serverId === undefined || id === serverId)
        if (!candidates.length) throw new Error('No sign-in is waiting for this callback. Start it again from Cynosure.')
        const match = candidates.find(([, { provider }]) => provider.validateState(params.get('state')))
        if (!match) throw new Error('Invalid OAuth state')
        const [id, { provider, config, remote }] = match

        // Exchange the authorization code; the provider holds the code verifier.
        await this.createRemoteTransport(remote, provider).finishAuth(params)
        // The code is spent, so whatever happens next needs a new sign-in or a reconnect.
        this.dropPendingHttpAuth(id)

        const generation = this.lifecycleGeneration.get(id) ?? 0
        const replaced = this.connections.get(id)
        await this.teardown(id)
        let tools: ToolDefinition[]
        try {
            tools = await this.connectHttp(config, remote, provider)
        } catch (err) {
            // A sign-in renewed mid-session closed the old connection; its tools are gone.
            if (replaced) this.onToolsChangedCallback?.(id, null, replaced.config)
            throw err
        }
        if ((this.lifecycleGeneration.get(id) ?? 0) !== generation) {
            await this.teardown(id)
            throw new Error('The server was disabled during sign-in.')
        }
        const displayConfig = this.connections.get(id)?.config ?? config

        this.onToolsChangedCallback?.(id, tools, displayConfig)
        broadcast('mcp-auth-complete', { serverId: id, serverName: displayConfig.name, toolCount: tools.length })

        return { serverId: id, tools }
    }

    /** Whether a server has a pending HTTP OAuth flow. */
    hasPendingHttpAuth(serverId: string): boolean {
        return this.pendingHttpAuths.has(serverId)
    }

    /** Connect a local server, retrying in the newer protocol if it refuses the classic handshake. */
    private async connectStdio(config: McpServerConfig): Promise<ToolDefinition[]> {
        try {
            return await this.startStdio(config, 'legacy')
        } catch (err) {
            if (!((err as Error).cause instanceof ProtocolError)) throw err
            // When both fail, the first answer is the one that explains the problem.
            return this.startStdio(config, MODERN_PROTOCOL).catch(() => { throw err })
        }
    }

    /** Start the child process and connect to it. */
    private async startStdio(config: McpServerConfig, mode: VersionNegotiationMode): Promise<ToolDefinition[]> {
        // Spawn the MCP process from the user home directory so npm/npx doesn't
        // inherit workspace-level .npmrc, pnpm config, or package.json settings
        // that can interfere with on-demand package installation.
        const spawnCwd = homedir()

        const env = this.resolveEnv(config.env)
        const transport = new StdioClientTransport({
            command: expandEnvRefs(config.command, env),
            args: config.args.map(arg => expandEnvRefs(arg, env)),
            env: { ...process.env, ...env } as Record<string, string>,
            stderr: 'pipe',
            cwd: spawnCwd,
        })

        // Reject the connect race immediately when auth is detected in stderr,
        // so the API call returns fast instead of blocking for the full 30s.
        let authReject: ((err: Error) => void) | undefined
        const authNotice = new Promise<never>((_, reject) => { authReject = reject })

        let stderrBuffer = ''
        if (transport.stderr) {
            transport.stderr.on('data', (d: unknown) => {
                const str = String(d)
                process.stderr.write(str) // Keep printing it to the server console

                stderrBuffer += str
                // Keep buffer manageable
                if (stderrBuffer.length > 5000) stderrBuffer = stderrBuffer.slice(-5000)

                const authMatch = stderrBuffer.match(
                    /(?:Please authorize this client by visiting:|authorize[:\s]+|auth(?:orization)?\s+(?:required|needed)[:\s]*)\s*(https?:\/\/[^\s]+)/i
                )
                if (authMatch) {
                    this.pendingAuths.set(config.id, authMatch[1])
                    broadcast('mcp-auth-needed', {
                        serverId: config.id,
                        serverName: config.name,
                        authUrl: authMatch[1]
                    })
                    // clear buffer so we don't re-trigger for the exact same match forever
                    stderrBuffer = ''
                    // Signal the connect race to fail immediately
                    if (authReject) authReject(new Error('Authorization required'))
                }
            })
        }

        const client = this.createClient(config, mode)

        // Race between: successful connect, auth detection (instant), or 60s timeout.
        // When auth is detected via stderr, authNotice rejects immediately so the
        // API call returns fast while the child process stays alive in the background.
        const connectPromise = client.connect(transport)
        try {
            await Promise.race([
                connectPromise,
                authNotice,
                new Promise((_, reject) => setTimeout(() => reject(new Error('MCP connection timeout')), STANDARD_TIMEOUT_MS))
            ])
        } catch (e) {
            if (this.pendingAuths.has(config.id)) {
                // Keep the child process alive — it's running an HTTP server
                // to receive the OAuth callback from the user's browser.
                console.warn(`MCP server "${config.name}" requires authorization. Keeping process alive for OAuth callback.`)
                this.pendingAuthConnections.set(config.id, { client, transport, config, connectPromise })
                this.awaitPendingAuth(config.id)
                throw new Error(AUTH_REQUIRED_MESSAGE)
            }
            console.error(`Failed to connect to MCP server ${config.name}:`, e)
            try { await transport.close() } catch { }
            const stderrHint = stderrBuffer.trim()
                ? ` Process output: ${stderrBuffer.trim().slice(0, 500)}`
                : ''
            const base = e instanceof Error ? e : new Error(String(e))
            throw new Error(`${base.message}${stderrHint}`, { cause: e })
        }

        return this.publishConnection(config, client, transport)
    }

    /**
     * Discover tools on a freshly connected client, store the connection and
     * wire up list-changed notifications and unexpected-close handling.
     */
    private async publishConnection(
        config: McpServerConfig,
        client: Client,
        transport: StdioClientTransport | RemoteTransport,
        extras: Pick<McpConnection, 'isHttp' | 'oauthProvider'> = {},
    ): Promise<ToolDefinition[]> {
        // Capture server-declared metadata (title, description, websiteUrl)
        const ver = client.getServerVersion()
        const serverInfo = ver ? { title: ver.title, description: ver.description, websiteUrl: ver.websiteUrl, icons: ver.icons as Array<{ src: string; mimeType?: string }> | undefined } : undefined
        const displayConfig = { ...config, name: serverInfo?.title || config.name }
        const instructions = capInstructions(client.getInstructions())
        const { tools, prompts } = await this.loadCatalogue(client, displayConfig, true)
        const slug = this.sanitiseName(displayConfig.name)

        this.connections.set(config.id, { client, transport, config: displayConfig, sourceConfig: config, tools, prompts, slug, serverInfo, instructions, ...extras })

        client.onclose = () => this.handleUnexpectedClose(config.id, client)
        return tools
    }

    /** Everything the server offers: its tools, resource access as tools, and prompts. */
    private async loadCatalogue(client: Client, config: McpServerConfig, initial: boolean): Promise<{ tools: ToolDefinition[]; prompts: Prompt[] }> {
        const tools = this.buildToolDefinitions(await this.listAllTools(client, initial), client, config)
        // Extras on top of the tools: a server that fails to list them is still usable.
        const optional = async <T>(what: string, load: Promise<T[]>): Promise<T[]> => {
            try {
                return await load
            } catch (err) {
                console.warn(`Failed to list ${what} of MCP server "${config.name}":`, describeMcpConnectionError(err))
                return []
            }
        }
        const [resourceTools, prompts] = await Promise.all([
            optional('resources', buildResourceTools(client, config.name)),
            optional('prompts', listPrompts(client)),
        ])
        const taken = new Set(tools.map(tool => tool.name))
        return { tools: [...tools, ...resourceTools.filter(tool => !taken.has(tool.name))], prompts }
    }

    /** Re-discover tools, resources and prompts after the server reported a change. */
    private async refreshTools(serverId: string, client: Client): Promise<void> {
        const conn = this.connections.get(serverId)
        if (!conn || conn.client !== client) return
        try {
            const catalogue = await this.loadCatalogue(client, conn.config, false)
            if (this.connections.get(serverId)?.client !== client) return
            Object.assign(conn, catalogue)
            this.onToolsChangedCallback?.(serverId, conn.tools, conn.config)
            broadcast('mcp-server-status', { serverId, connected: true, toolCount: conn.tools.length })
        } catch (err) {
            console.warn(`Failed to refresh tools for MCP server "${conn.config.name}":`, describeMcpConnectionError(err))
        }
    }

    /** The process exited or the remote stream dropped without us asking for it. */
    private handleUnexpectedClose(serverId: string, client: Client): void {
        const conn = this.connections.get(serverId)
        // An intentional disconnect removes the connection before closing it.
        if (!conn || conn.client !== client) return
        this.connections.delete(serverId)
        console.warn(`MCP server "${conn.config.name}" disconnected unexpectedly — reconnecting.`)
        this.onToolsChangedCallback?.(serverId, null, conn.config)
        broadcast('mcp-server-status', { serverId, connected: false })
        this.scheduleReconnect(conn.sourceConfig, 0)
    }

    private scheduleReconnect(config: McpServerConfig, attempt: number): void {
        if (attempt >= RECONNECT_MAX_ATTEMPTS) {
            console.warn(`Giving up reconnecting MCP server "${config.name}" after ${attempt} attempts.`)
            return
        }
        const generation = this.lifecycleGeneration.get(config.id) ?? 0
        const timer = setTimeout(async () => {
            this.reconnectTimers.delete(config.id)
            if ((this.lifecycleGeneration.get(config.id) ?? 0) !== generation) return
            try {
                const tools = await this.connect(config)
                // The server was disabled or removed while we were reconnecting.
                if ((this.lifecycleGeneration.get(config.id) ?? 0) !== generation) {
                    await this.teardown(config.id)
                    return
                }
                this.onToolsChangedCallback?.(config.id, tools, this.connections.get(config.id)?.config ?? config)
                broadcast('mcp-server-status', { serverId: config.id, connected: true, toolCount: tools.length })
                console.log(`MCP server "${config.name}" reconnected (${tools.length} tools)`)
            } catch (err) {
                // Needs the user to authorize again; the UI shows the Authorize button.
                if (this.hasPendingAuthConnection(config.id)) {
                    broadcast('mcp-server-status', { serverId: config.id, connected: false })
                    return
                }
                console.warn(`Reconnect attempt ${attempt + 1} for MCP server "${config.name}" failed:`, describeMcpConnectionError(err))
                this.scheduleReconnect(config, attempt + 1)
            }
        }, RECONNECT_BASE_DELAY_MS * 2 ** attempt)
        timer.unref?.()
        this.reconnectTimers.set(config.id, timer)
    }

    /**
     * Fetch the complete catalogue before publishing a connection to consumers.
     * During initial discovery a failure closes the client so it does not leak.
     */
    private async listAllTools(client: Client, initial = true): Promise<McpTool[]> {
        const tools = new Map<string, McpTool>()
        const seenCursors = new Set<string>()
        let cursor: string | undefined
        try {
            do {
                // A server may allow its list to be cached; a change notification means ask again.
                const page = cursor === undefined
                    ? await (initial ? client.listTools() : client.listTools(undefined, { cacheMode: 'refresh' }))
                    : await client.listTools({ cursor })
                for (const tool of page.tools) tools.set(tool.name, tool)
                cursor = page.nextCursor
                if (cursor !== undefined) {
                    if (seenCursors.has(cursor)) throw new Error('MCP tool pagination returned a repeated cursor')
                    seenCursors.add(cursor)
                }
            } while (cursor !== undefined)
        } catch (error) {
            // Discovery failed before the connection was stored; do not leak it.
            if (initial) {
                try { await client.close() } catch { /* preserve the discovery error */ }
            }
            throw error
        }
        return [...tools.values()]
    }

    /** Build ToolDefinition wrappers from raw MCP tool descriptors. */
    private buildToolDefinitions(
        mcpTools: McpTool[],
        client: Client,
        config: McpServerConfig
    ): ToolDefinition[] {
        return mcpTools.map((t) => ({
            name: t.name,
            title: t.title || t.annotations?.title,
            description: t.description || t.title || t.annotations?.title || t.name,
            parameters: (t.inputSchema as Record<string, unknown>) || { type: 'object', properties: {} },
            outputSchema: t.outputSchema as Record<string, unknown> | undefined,
            icons: t.icons,
            providerMetadata: t._meta,
            // callMcpTool enforces idle and total limits; keep the executor's
            // hard timeout just above them so the MCP error message wins.
            timeout: TOOL_MAX_TIMEOUT_MS + 5000,
            annotations: t.annotations,
            // Preserve the MCP annotation's tri-state. Missing means unknown,
            // not explicitly mutating; routing and HITL handle those cases
            // differently.
            ...(t.annotations?.readOnlyHint === undefined
                ? {}
                : { execution: { readOnly: t.annotations.readOnlyHint === true } }),
            execute: async (params: unknown, signal?: AbortSignal): Promise<ToolResult> => {
                try {
                    const result = await callMcpTool(client, config.name, {
                        name: t.name,
                        arguments: (params as Record<string, unknown>) || {},
                    }, signal)
                    const normalized = normalizeMcpToolResult(result)

                    // Rewrite local file paths in tool text output to API URLs
                    // so the LLM sees usable HTTP URLs instead of filesystem paths
                    const rewrittenOutput = rewriteFilePathsInText(normalized.output)

                    return {
                        success: !result.isError,
                        output: rewrittenOutput,
                        error: result.isError ? rewrittenOutput : undefined,
                        content: normalized.content,
                        structuredContent: normalized.structuredContent,
                        providerMetadata: normalized.providerMetadata,
                        images: normalized.imageDataUrls,
                        imageDataUrls: normalized.imageDataUrls,
                        audioDataUrls: normalized.audioDataUrls,
                    }
                } catch (err) {
                    return {
                        success: false,
                        output: '',
                        error: err instanceof UnauthorizedError
                            ? `${config.name} needs to be authorized again. Ask the user to sign in with the Authorize button.`
                            : describeMcpConnectionError(err)
                    }
                }
            }
        }))
    }

    /** Explicitly disconnect a server (disable/remove); also stops automatic reconnects. */
    async disconnect(serverId: string): Promise<void> {
        this.lifecycleGeneration.set(serverId, (this.lifecycleGeneration.get(serverId) ?? 0) + 1)
        await this.teardown(serverId)
    }

    /** Close the connection and any pending auth state without affecting reconnect bookkeeping. */
    private async teardown(serverId: string): Promise<void> {
        const timer = this.reconnectTimers.get(serverId)
        if (timer) {
            clearTimeout(timer)
            this.reconnectTimers.delete(serverId)
        }

        // Cancel any pending OAuth connection first (stdio or HTTP)
        await this.cancelPendingAuth(serverId)
        this.dropPendingHttpAuth(serverId)
        this.pendingAuths.delete(serverId)

        const conn = this.connections.get(serverId)
        if (!conn) return

        // Remove first so the client's onclose handler treats this as intentional.
        this.connections.delete(serverId)
        try {
            await conn.client.close()
        } catch {
            // Ignore close errors
        }
    }

    async disconnectAll(): Promise<void> {
        const ids = new Set([
            ...this.connections.keys(),
            ...this.pendingAuthConnections.keys(),
            ...this.pendingHttpAuths.keys(),
            ...this.reconnectTimers.keys(),
        ])
        for (const id of ids) {
            await this.disconnect(id)
        }
    }

    getTools(serverId: string): ToolDefinition[] {
        return this.connections.get(serverId)?.tools || []
    }

    getSlug(serverId: string): string {
        return this.connections.get(serverId)?.slug || 'server'
    }

    getAllTools(): ToolDefinition[] {
        const allTools: ToolDefinition[] = []
        for (const conn of this.connections.values()) {
            allTools.push(...conn.tools)
        }
        return allTools
    }

    isConnected(serverId: string): boolean {
        return this.connections.has(serverId)
    }

    getServerInfo(serverId: string): { title?: string; description?: string; websiteUrl?: string; icons?: Array<{ src: string; mimeType?: string }> } | undefined {
        return this.connections.get(serverId)?.serverInfo
    }

    getInstructions(serverId: string): string | undefined {
        return this.connections.get(serverId)?.instructions
    }

    /** Prompts offered by connected servers. */
    getPrompts(): Array<{ serverId: string; serverName: string; prompts: Prompt[] }> {
        return [...this.connections.values()]
            .filter(conn => conn.prompts.length)
            .map(({ config, prompts }) => ({ serverId: config.id, serverName: config.name, prompts }))
    }

    /** Fill in a server's prompt and return it as text. */
    async renderPrompt(serverId: string, name: string, args: Record<string, string>): Promise<string> {
        const conn = this.connections.get(serverId)
        if (!conn) throw new Error('Server is not connected')
        try {
            return await renderPrompt(conn.client, name, args)
        } catch (err) {
            throw toMcpConnectionError(err)
        }
    }

    getConnectedIds(): string[] {
        return Array.from(this.connections.keys())
    }

    getPendingAuths(): Record<string, string> {
        return Object.fromEntries(this.pendingAuths)
    }

    /** Whether a server has an active pending OAuth flow (stdio or HTTP). */
    hasPendingAuthConnection(serverId: string): boolean {
        return this.pendingAuthConnections.has(serverId) || this.pendingHttpAuths.has(serverId)
    }

    /**
     * Wait in the background for a pending OAuth flow to complete.
     * When the user finishes authorizing in their browser, the child process
     * receives the callback, exchanges the code for tokens, and the MCP stdio
     * connection succeeds. This method awaits that with a generous timeout.
     */
    private async awaitPendingAuth(serverId: string): Promise<void> {
        const pending = this.pendingAuthConnections.get(serverId)
        if (!pending) return

        try {
            await Promise.race([
                pending.connectPromise,
                new Promise((_, reject) =>
                    setTimeout(() => reject(new Error('OAuth authorization timed out')), AUTH_WAIT_TIMEOUT_MS)
                )
            ])

            // OAuth completed and connection succeeded — finalize
            this.pendingAuthConnections.delete(serverId)
            this.pendingAuths.delete(serverId)

            const tools = await this.publishConnection(pending.config, pending.client, pending.transport)
            const displayConfig = this.connections.get(serverId)?.config ?? pending.config

            console.log(`MCP server "${displayConfig.name}" connected after OAuth (${tools.length} tools)`)

            this.onToolsChangedCallback?.(serverId, tools, displayConfig)

            broadcast('mcp-auth-complete', {
                serverId,
                serverName: displayConfig.name,
                toolCount: tools.length
            })

        } catch (err) {
            console.warn(`OAuth wait for MCP server "${pending.config.name}" failed:`, (err as Error).message)
            this.pendingAuthConnections.delete(serverId)
            try { await pending.transport.close() } catch { }
        }
    }

    /** Kill a pending auth connection's child process. */
    private async cancelPendingAuth(serverId: string): Promise<void> {
        const pending = this.pendingAuthConnections.get(serverId)
        if (!pending) return
        try { await pending.transport.close() } catch { }
        this.pendingAuthConnections.delete(serverId)
        this.pendingAuths.delete(serverId)
    }

    /**
     * Extract the remote server URL from MCP args (e.g. `['mcp-remote', 'https://...']`
     * or `['@smithery/cli@latest', 'run', '<identifier>']`).
     */
    static extractRemoteUrl(args: string[]): string | null {
        const explicitUrl = McpManager.getArgValue(args, '--url')
        if (explicitUrl?.startsWith('http')) return explicitUrl

        // mcp-remote pattern: npx -y mcp-remote https://server.url
        const remoteIdx = args.indexOf('mcp-remote')
        if (remoteIdx >= 0 && remoteIdx + 1 < args.length) {
            const url = args[remoteIdx + 1]
            if (url.startsWith('http')) return url
        }
        // Check for any https:// URL in args
        for (const a of args) {
            if (/^https?:\/\//.test(a)) return a
        }
        // Smithery CLI pattern: @smithery/cli run <identifier>
        // The CLI internally connects to https://<identifier>.run.tools
        const runIdx = args.indexOf('run')
        if (runIdx >= 0 && args.some(a => a.includes('@smithery/cli'))) {
            const identifier = args[runIdx + 1]
            if (identifier && !identifier.startsWith('-')) {
                return `https://${identifier}.run.tools`
            }
        }
        return null
    }

    /** Whether a config depends on Smithery's discontinued proxy (`*.run.tools`, also used by its CLI). */
    static isRetiredSmitheryConfig(config: Pick<McpServerConfig, 'command' | 'args'>): boolean {
        if (!McpManager.isRemoteConfig(config)) return false
        const url = McpManager.extractRemoteUrl(config.args)
        return !!url && URL.canParse(url) && new URL(url).hostname.endsWith('.run.tools')
    }

    /** Whether a config describes a remote server rather than a local command. */
    static isRemoteConfig(config: Pick<McpServerConfig, 'command' | 'args'>): boolean {
        return config.command === REMOTE_COMMAND
            || config.args.includes('mcp-remote')
            || config.args.some(a => a.includes('@smithery/cli'))
    }

    /**
     * Only explicit remote configs are connected over HTTP: `command: "remote"`
     * or the known wrappers (mcp-remote, Smithery). A local server that merely
     * takes a URL argument (e.g. `--api-base https://...`) stays on stdio.
     */
    private parseRemoteConfig(config: McpServerConfig): ParsedRemoteConfig | null {
        if (!McpManager.isRemoteConfig(config)) return null
        const rawUrl = McpManager.extractRemoteUrl(config.args)
        if (!rawUrl) return null
        const env = this.resolveEnv(config.env)
        const lookup = (name: string) => env[name] || process.env[name] || ''

        const headers: Record<string, string> = {}
        const addHeader = (header: string) => {
            const sepIdx = header.indexOf(':')
            if (sepIdx <= 0) return
            const key = header.slice(0, sepIdx).trim()
            const value = expandEnvRefs(header.slice(sepIdx + 1).trim(), env)
            if (key && value) headers[key] = value
        }
        config.args.forEach((arg, idx) => {
            if (arg.startsWith('--header=')) addHeader(arg.slice('--header='.length))
            // mcp-remote style: `--header "Name: value"`
            else if (arg === '--header' && idx + 1 < config.args.length) addHeader(config.args[idx + 1])

            if (arg.startsWith('--header-env=')) {
                const header = arg.slice('--header-env='.length)
                const sepIdx = header.indexOf('=')
                if (sepIdx > 0) {
                    const key = header.slice(0, sepIdx).trim()
                    const value = lookup(header.slice(sepIdx + 1).trim())
                    if (key && value) headers[key] = value
                }
            }
        })

        const bearerEnv = McpManager.getArgValue(config.args, '--bearer-token-env')
        const bearerToken = bearerEnv ? lookup(bearerEnv) : ''
        if (bearerToken && !headers.Authorization) {
            headers.Authorization = `Bearer ${bearerToken}`
        }

        // `--transport sse` (ours) or mcp-remote's `sse-only` / `sse-first`.
        const transportArg = McpManager.getArgValue(config.args, '--transport') || ''
        const transport: RemoteTransportKind = transportArg.startsWith('sse') ? 'sse' : 'streamable-http'

        const envArg = (name: string) => lookup(McpManager.getArgValue(config.args, name) || '') || undefined
        const oauth: OAuthClientSettings = {
            clientId: envArg('--oauth-client-id-env'),
            clientSecret: envArg('--oauth-client-secret-env'),
            scope: McpManager.getArgValue(config.args, '--oauth-scope')?.trim() || undefined,
        }

        return {
            url: expandEnvRefs(rawUrl, env),
            headers,
            transport,
            ...((oauth.clientId || oauth.scope) && { oauth }),
        }
    }

    /** Server env with `${VAR}` references in its values expanded against the process env. */
    private resolveEnv(env?: Record<string, string>): Record<string, string> {
        const resolved: Record<string, string> = {}
        for (const [key, value] of Object.entries(env || {})) {
            resolved[key] = expandEnvRefs(value)
        }
        return resolved
    }

    private static getArgValue(args: string[], name: string): string | null {
        const eqPrefix = `${name}=`
        const eqArg = args.find(arg => arg.startsWith(eqPrefix))
        if (eqArg) return eqArg.slice(eqPrefix.length)

        const idx = args.indexOf(name)
        if (idx >= 0 && idx + 1 < args.length) return args[idx + 1]
        return null
    }

    /**
     * Clear cached OAuth tokens for a remote server.
     * Clears mcp-remote tokens (~/.mcp-auth/) and direct OAuth tokens
     * (<appDataDir>/mcp-oauth/), both the per-server and the legacy per-URL store.
     * Returns the number of items deleted.
     */
    static clearMcpRemoteAuth(remoteUrl: string, serverId?: string): number {
        const hash = createHash('md5').update(remoteUrl).digest('hex')
        let deleted = 0

        // Clear mcp-remote cache (~/.mcp-auth/mcp-remote-{version}/<hash>*)
        const authDir = join(homedir(), '.mcp-auth')
        if (existsSync(authDir)) {
            try {
                for (const sub of readdirSync(authDir)) {
                    const subDir = join(authDir, sub)
                    try {
                        for (const file of readdirSync(subDir)) {
                            if (file.startsWith(hash)) {
                                unlinkSync(join(subDir, file))
                                deleted++
                            }
                        }
                    } catch { /* not a directory or permission error */ }
                }
            } catch { /* auth dir unreadable */ }
        }

        // Clear direct OAuth provider caches (<appDataDir>/mcp-oauth/<hash>/)
        const oauthDirs = [McpOAuthProvider.storageDirFor(remoteUrl)]
        if (serverId) oauthDirs.push(McpOAuthProvider.storageDirFor(McpOAuthProvider.serverStorageKey(serverId, remoteUrl)))
        for (const oauthDir of oauthDirs) {
            if (!existsSync(oauthDir)) continue
            try {
                rmSync(oauthDir, { recursive: true, force: true })
                deleted++
            } catch { /* ignore */ }
        }

        return deleted
    }
}

let instance: McpManager | null = null

export function getMcpManager(): McpManager {
    if (!instance) {
        instance = new McpManager()
    }
    return instance
}
