#!/usr/bin/env node
import { startDreamWorker } from './core/memory/dream-worker.js'

import 'dotenv/config'
import Fastify from 'fastify'
import fastifyWebsocket from '@fastify/websocket'
import fastifySwagger from '@fastify/swagger'
import fastifySwaggerUi from '@fastify/swagger-ui'
import fastifyStatic from '@fastify/static'
import packageJson from '../package.json' with { type: 'json' }
import { existsSync } from 'fs'
import { readFile } from 'fs/promises'
import { basename, dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { createServer } from 'net'
import type { WebSocket } from 'ws'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'

import { closeDb, getDb, getDbPath } from './db/database.js'
import { migrateLegacyMediaDir } from './core/media/media-root.js'
import { DatabaseVersionError } from './db/migrations.js'
import type { McpElicitation, UserQuestion } from '@shared/types'
import { type ApprovalResult, type ShellApprovalDetails, getHITLGate } from './core/agent/hitl-gate.js'
import { setPermissionMode } from './core/chat/permission-mode.js'
import { getRAGStore } from './core/memory/rag.js'
import { dropLegacyAttachmentIndex } from './core/media/attachment-store.js'
import { removeLegacyMemoryAnalysis } from './core/memory/legacy-analysis-cleanup.js'
import { pruneDocumentThumbnails } from './core/media/document-thumbnails.js'
import { getEventBus } from './core/telemetry/event-bus.js'
import type { ToolBehaviorAnnotations } from './core/gateway/providers/base.provider.js'

import { registerAgentDefinitionRoutes } from './routes/agents.js'
import { registerChatRoutes } from './routes/chat.js'
import { purgeTemporaryConversations, registerConversationRoutes } from './routes/conversations.js'
import { registerMemoryRoutes } from './routes/memory.js'
import { registerMcpRoutes, loadSavedMcpServers } from './routes/mcp/index.js'
import { registerProviderRoutes, loadSavedProviders } from './routes/providers.js'
import { registerInstanceRoutes } from './routes/instances.js'
import { registerActivityRoutes } from './routes/activity.js'
import { registerCronJobRoutes } from './routes/cron-jobs.js'
import { registerBackupRoutes } from './routes/backup.js'
import { registerChannelRoutes } from './routes/channels.js'
import { registerMemoryFoldersRoutes } from './routes/memory-folders.js'
import { stopAllMemoryFolderWatchers } from './core/memory/memory-folder-watcher.js'
import { ensureDefaultMemoryFolders, syncMemoryFoldersFromFolders } from './core/memory/memory-folder-directories.js'
import { registerMetricsRoutes, warmUsagePricing } from './routes/metrics.js'
import { registerFileRoutes } from './routes/files.js'
import { registerArtifactRoutes } from './routes/artifacts.js'
import { registerLibraryRoutes } from './routes/library.js'
import { registerFileAccessRoutes } from './routes/file-access.js'
import { registerLoginRoutes } from './routes/login.js'
import { registerRemoteAccessRoutes } from './routes/remote-access.js'
import { registerUserSettingsRoutes } from './routes/user-settings.js'
import { registerCynoRoutes } from './routes/cyno.js'
import { registerModelFavoritesRoutes } from './routes/model-favorites.js'
import { registerProjectRoutes } from './routes/projects.js'
import { addClient, broadcast, closeAllClients, setClientConversationSubscriptions, startHeartbeat, startToolRegistryUpdates } from './ws.js'
import { compactAllSettledChatEvents } from './core/chat/transcript.js'
import { RUN_STATE_EVENT } from './core/chat/active-executions.js'
import { pauseAllChatQueuesOnStartup } from './core/chat/message-queue.js'
import { getMcpManager } from './core/tools/mcp/mcp-manager.js'
import { loadEmbeddingServiceFromDb } from './core/memory/embedding.js'
import { startToolEmbeddingWarmup } from './core/agent/tool-embedding-warmup.js'
import { startCronScheduler, stopCronScheduler } from './core/triggers/cron-scheduler.js'
import { registerBuiltInTools } from './core/tools/built-in-tools.js'
import { getChannelManager } from './core/channels/channel-manager.js'
import { ensurePricingLoaded } from './core/model-dev-fetcher.js'
import { pruneCatalogCache } from './core/catalog-cache.js'
import { isPasswordSet, removePassword } from './core/login.js'
import { registerLoginGuard } from './login-guard.js'
import { createRemoteAccess } from './core/remote-access.js'
import { createStartupStatus } from './startup-status.js'
import { parseAllowedOrigins, registerRequestGuard } from './request-guard.js'

const APP_NAME = 'cynosure-server'
const APP_VERSION = packageJson.version
const DEFAULT_PORT = 3099
// The login is optional, so other devices only get access when the user asks for it.
const DEFAULT_HOST = '127.0.0.1'
const __dirname = dirname(fileURLToPath(import.meta.url))

interface CliOptions {
  host?: string
  port?: number
  dataDir?: string
  resetPassword: boolean
  showHelp: boolean
  showVersion: boolean
}

interface StartServerOptions {
  host?: string
  port: number
  dataDir?: string
}

interface RunningServer {
  close: () => Promise<void>
}

/** Why the server could not start normally; reported through /api/health so the UI can explain it. */
interface StartupError {
  code: 'database_version_mismatch' | 'database_open_failed'
  message: string
  databasePath?: string
  databaseVersion?: number
  supportedVersion?: number
}

async function assertPortAvailable(port: number, host: string): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const probe = createServer()
    probe.unref()
    probe.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        reject(new Error(
          `Port ${port} is already in use on ${host}. Stop the existing Cynosure server or start this instance with --port <number>.`,
        ))
        return
      }
      reject(error)
    })
    probe.listen(port, host, () => {
      probe.close((error) => error ? reject(error) : resolvePromise())
    })
  })
}

function parsePort(value: string, source: string): number {
  const port = Number.parseInt(value, 10)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Invalid ${source} '${value}'. Expected an integer between 1 and 65535.`)
  }
  return port
}

function parseCliArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    resetPassword: false,
    showHelp: false,
    showVersion: false
  }

  const readValue = (flag: string, index: number): [string, number] => {
    const next = argv[index + 1]
    if (!next) {
      throw new Error(`Missing value for ${flag}.`)
    }
    return [next, index + 1]
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]

    if (arg === '--help' || arg === '-h') {
      options.showHelp = true
      continue
    }

    if (arg === '--version' || arg === '-v') {
      options.showVersion = true
      continue
    }

    if (arg === '--reset-password') {
      options.resetPassword = true
      continue
    }

    if (arg === '--host') {
      [options.host, index] = readValue(arg, index)
      continue
    }

    if (arg.startsWith('--host=')) {
      options.host = arg.slice('--host='.length)
      continue
    }

    if (arg === '--port') {
      const value = readValue(arg, index)
      options.port = parsePort(value[0], 'port')
      index = value[1]
      continue
    }

    if (arg.startsWith('--port=')) {
      options.port = parsePort(arg.slice('--port='.length), 'port')
      continue
    }

    if (arg === '--data-dir') {
      [options.dataDir, index] = readValue(arg, index)
      continue
    }

    if (arg.startsWith('--data-dir=')) {
      options.dataDir = arg.slice('--data-dir='.length)
      continue
    }

    throw new Error(`Unknown argument '${arg}'. Run '${APP_NAME} --help' for usage.`)
  }

  return options
}

function printHelp(): void {
  const executable = basename(process.argv[1] || APP_NAME)
  console.log(`${APP_NAME} ${APP_VERSION}

Usage:
  ${executable} [options]

Options:
  -h, --help             Show this help text
  -v, --version          Show the CLI version
  --host <host>          Bind to a specific host (default: env HOST or ${DEFAULT_HOST})
  --port <port>          Bind to a specific port (default: env PORT or ${DEFAULT_PORT})
  --data-dir <path>      Override CYNOSURE_DATA_DIR for SQLite, LanceDB, and logs
  --reset-password       Remove a forgotten login password, then exit

Examples:
  ${executable}
  ${executable} --port 4000
  ${executable} --host 127.0.0.1 --port 4000 --data-dir ./data
`)
}

function resolvePort(cliPort?: number): number {
  if (cliPort != null) {
    return cliPort
  }

  const rawPort = process.env.PORT
  if (!rawPort) {
    return DEFAULT_PORT
  }

  return parsePort(rawPort, 'PORT environment variable')
}

function formatListenAddress(host: string | undefined, port: number): string {
  return host ? `http://${host}:${port}` : `http://localhost:${port}`
}

function getServerInfo(startedAt: string, startupError?: StartupError): Record<string, unknown> {
  return {
    name: APP_NAME,
    version: APP_VERSION,
    status: startupError ? 'error' : 'ok',
    description: startupError ? `Cynosure server failed to start: ${startupError.message}` : 'Cynosure server is running.',
    timestamp: new Date().toISOString(),
    startedAt,
    uptimeSeconds: Math.floor(process.uptime()),
    endpoints: {
      health: '/api/health',
      docs: '/docs',
      websocket: '/ws',
      api: '/api'
    }
  }
}

function resolveWebDist(): string | null {
  const candidates = [
    process.env.CYNOSURE_WEB_DIST,
    resolve(__dirname, '../../web/dist'),
    resolve(process.cwd(), '../web/dist'),
    resolve(process.cwd(), 'web/dist')
  ].filter((candidate): candidate is string => Boolean(candidate))

  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'index.html'))) {
      return candidate
    }
  }

  return null
}

function shouldServeSpa(request: FastifyRequest): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return false
  }

  const pathname = new URL(request.url, 'http://localhost').pathname
  if (pathname.startsWith('/api') || pathname.startsWith('/docs') || pathname === '/ws') {
    return false
  }

  const accept = request.headers.accept || ''
  return accept.includes('text/html') || accept.includes('*/*')
}

async function registerWebUi(app: FastifyInstance, startedAt: string, startupError?: StartupError): Promise<boolean> {
  const webDist = resolveWebDist()

  app.get('/api', async () => getServerInfo(startedAt, startupError))

  if (!webDist) {
    app.get('/', async () => getServerInfo(startedAt, startupError))
    app.log.warn('Web UI dist not found. Build cynosure-web or set CYNOSURE_WEB_DIST to serve the UI at /.')
    return false
  }

  await app.register(fastifyStatic, {
    root: webDist,
    prefix: '/',
    decorateReply: false
  })

  app.setNotFoundHandler(async (request: FastifyRequest, reply: FastifyReply) => {
    if (!shouldServeSpa(request)) {
      return reply.status(404).send({
        error: 'Not Found',
        message: `Route ${request.method}:${request.url} not found`,
        statusCode: 404
      })
    }

    const html = await readFile(join(webDist, 'index.html'), 'utf8')
    return reply.type('text/html; charset=utf-8').send(html)
  })
  return true
}

/** Seed starter folders on first launch, then start filesystem watchers for all memory folders. */
function startMemoryFolderWatchers(): void {
  const db = getDb()
  ensureDefaultMemoryFolders(db)
  syncMemoryFoldersFromFolders(db)
}

function describeStartupError(error: unknown): StartupError {
  let databasePath: string | undefined
  try {
    databasePath = getDbPath()
  } catch {
    // The path itself may be what failed; report the error without it.
  }

  if (error instanceof DatabaseVersionError) {
    return {
      code: 'database_version_mismatch',
      message: error.message,
      databasePath,
      databaseVersion: error.databaseVersion,
      supportedVersion: error.supportedVersion
    }
  }
  return {
    code: 'database_open_failed',
    message: error instanceof Error ? error.message : String(error),
    databasePath
  }
}

/**
 * Serve only the web UI and a failing health check. Exiting would leave the
 * UI waiting on a server that never comes up, with no hint as to why.
 */
async function startStartupErrorServer(
  options: StartServerOptions,
  listenHost: string,
  allowedOrigins: string[],
  startupError: StartupError
): Promise<RunningServer> {
  const startedAt = new Date().toISOString()
  const app = Fastify()
  await registerRequestGuard(app, { listenHost, allowedOrigins })

  app.get('/api/health', async (_request, reply) => {
    return reply.status(503).send({
      status: 'error',
      name: APP_NAME,
      version: APP_VERSION,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      startupError
    })
  })

  await registerWebUi(app, startedAt, startupError)
  await app.listen({ port: options.port, host: listenHost })

  console.error(`Cynosure server failed to start (${startupError.code}); serving the error on ${formatListenAddress(options.host, options.port)}`)

  return { close: () => app.close() }
}

async function startServer(options: StartServerOptions): Promise<RunningServer> {
  if (options.dataDir) {
    process.env.CYNOSURE_DATA_DIR = options.dataDir
  }

  const listenHost = options.host || DEFAULT_HOST
  const allowedOrigins = parseAllowedOrigins(process.env.CYNOSURE_ALLOWED_ORIGINS)
  // Fail before opening the database, starting watchers, or spawning configured
  // MCP/channel processes when this server can never acquire its listen port.
  await assertPortAvailable(options.port, listenHost)

  // Move <data>/artifacts to <data>/media before the database migration rewrites
  // stored paths. A failed move is not fatal: the file route falls back to
  // whichever folder still holds a file.
  try {
    const media = migrateLegacyMediaDir()
    if (media.moved) console.info('[media] Moved the legacy artifacts folder to media')
    for (const conflict of media.conflicts) console.warn(`[media] Kept ${conflict}: the media folder already has an entry with that name`)
  } catch (error) {
    console.error('[media] Could not move the legacy artifacts folder:', error)
  }

  // Open the database before anything depends on it, so a database that cannot
  // be used (e.g. one written by a newer build) is reported instead of crashing.
  try {
    getDb()
  } catch (error) {
    console.error('Failed to open the database:', error)
    return startStartupErrorServer(options, listenHost, allowedOrigins, describeStartupError(error))
  }

  const startedAt = new Date().toISOString()
  const app = Fastify({ bodyLimit: 50 * 1024 * 1024 })
  const remoteAccess = createRemoteAccess(options.port, isPasswordSet)
  await registerRequestGuard(app, {
    listenHost, allowedOrigins, isRemoteHost: remoteAccess.isRemoteHost, isLoginRequired: isPasswordSet,
  })
  const desktopToken = process.env.CYNOSURE_DESKTOP_TOKEN
  // Shell commands and MCP servers inherit the environment and must not see it.
  delete process.env.CYNOSURE_DESKTOP_TOKEN
  const login = registerLoginGuard(app, { port: options.port, desktopToken })
  const startup = createStartupStatus(app)
  await app.register(fastifyWebsocket)

  // Swagger API documentation
  await app.register(fastifySwagger, {
    openapi: {
      info: {
        title: 'Cynosure API',
        version: APP_VERSION,
        description: 'LLM orchestrator with tools, agents, and memory'
      }
    }
  })
  await app.register(fastifySwaggerUi, { routePrefix: '/docs' })

  const pendingHITLResolvers = new Map<string, (result: ApprovalResult) => void>()

  // WebSocket route
  app.register(async (wsApp) => {
    wsApp.get('/ws', { websocket: true }, (socket) => {
      const ws = socket as unknown as WebSocket
      addClient(ws)

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as {
            event: string
            data: Record<string, unknown>
          }

          if (msg.event === 'client:subscribe-conversations') {
            const rawIds = msg.data?.conversationIds
            const conversationIds = Array.isArray(rawIds)
              ? rawIds.filter((id): id is string => typeof id === 'string')
              : []
            setClientConversationSubscriptions(ws, conversationIds)
            return
          }

          if (msg.event !== 'hitl:response') {
            return
          }

          const { taskId, approved, reason, approvalType, conversationId, toolNames, content } = msg.data as {
            taskId: string
            approved: boolean
            reason?: string
            approvalType?: 'once' | 'session' | 'always'
            conversationId?: string
            toolNames?: string[]
            content?: Record<string, unknown>
          }
          const resolver = pendingHITLResolvers.get(taskId)
          if (!resolver) {
            return
          }

          if (approvalType === 'session' && conversationId && toolNames?.length) {
            // Allowing all tools for the session is the chat's full access mode.
            if (toolNames.includes('*')) setPermissionMode(conversationId, 'full')
            else getHITLGate().addSessionApproval(conversationId, toolNames)
          }

          resolver({ approved, reason, content })
          // Channel approval buttons and progress also follow decisions made in the app.
          getEventBus().emit('hitl:resolved', { taskId, conversationId, approved })
          pendingHITLResolvers.delete(taskId)
          getHITLGate().clearExternalRequest(taskId)
          // Remove from persistence now that it is resolved
          getDb().prepare('DELETE FROM pending_hitl WHERE task_id = ?').run(taskId)
        } catch {
          // Ignore malformed messages.
        }
      })
    })
  })

  const heartbeat = startHeartbeat()
  const eventBus = getEventBus()
  const removeRegistryListener = startToolRegistryUpdates()

  const hitlRequestListener = (...args: unknown[]) => {
    const data = args[0] as {
      taskId: string
      conversationId?: string
      toolCalls: Array<{
        id: string
        type: string
        function: { name: string; arguments: string }
        annotations?: ToolBehaviorAnnotations
        fileAccess?: { path: string; folder: string; toolName: string }
        shell?: ShellApprovalDetails
        reviewReason?: string
        elicitation?: McpElicitation
        questions?: UserQuestion[]
      }>
      resolve: (result: ApprovalResult) => void
    }

    pendingHITLResolvers.set(data.taskId, data.resolve)
    if (data.conversationId && data.toolCalls.some((toolCall) => toolCall.fileAccess || toolCall.elicitation || toolCall.questions)) {
      getHITLGate().trackExternalRequest(data.taskId, data.conversationId)
    }

    // Persist to DB so the client can restore after a hard reload
    getDb().prepare(
      'INSERT OR REPLACE INTO pending_hitl (task_id, conversation_id, tool_calls_json, created_at) VALUES (?, ?, ?, ?)'
    ).run(
      data.taskId,
      data.conversationId || '',
      JSON.stringify(data.toolCalls.map((tc) => ({
        name: tc.function.name,
        arguments: tc.function.arguments,
        annotations: tc.annotations,
        fileAccess: tc.fileAccess,
        shell: tc.shell,
        reviewReason: tc.reviewReason,
        elicitation: tc.elicitation,
        questions: tc.questions,
      }))),
      Date.now()
    )

    broadcast('agent:hitl-request', {
      taskId: data.taskId,
      conversationId: data.conversationId,
      toolCalls: data.toolCalls.map((toolCall) => ({
        name: toolCall.function.name,
        arguments: toolCall.function.arguments,
        annotations: toolCall.annotations,
        fileAccess: toolCall.fileAccess,
        shell: toolCall.shell,
        reviewReason: toolCall.reviewReason,
        elicitation: toolCall.elicitation,
        questions: toolCall.questions,
      }))
    })
  }

  const removeHitlRequestListener = eventBus.on('hitl:request', hitlRequestListener)

  // Clean up pending HITL resolvers when resolved externally (e.g. via Telegram buttons)
  const removeHitlResolvedListener = eventBus.on('hitl:resolved', (...args: unknown[]) => {
    const data = args[0] as { taskId: string }
    pendingHITLResolvers.delete(data.taskId)
    getHITLGate().clearExternalRequest(data.taskId)
  })
  const removeHitlCancelRequestListener = eventBus.on('hitl:cancel-request', (...args: unknown[]) => {
    const data = args[0] as { taskId: string; conversationId: string }
    pendingHITLResolvers.delete(data.taskId)
    getHITLGate().clearExternalRequest(data.taskId)
    getDb().prepare('DELETE FROM pending_hitl WHERE task_id = ?').run(data.taskId)
    broadcast('agent:hitl-resolved', { taskId: data.taskId, conversationId: data.conversationId, cancelled: true })
  })
  const removeHitlClearConversationListener = eventBus.on('hitl:clear-conversation', (...args: unknown[]) => {
    const data = args[0] as { conversationId?: string }
    if (!data.conversationId) return

    const rows = getDb()
      .prepare('SELECT task_id FROM pending_hitl WHERE conversation_id = ?')
      .all(data.conversationId) as { task_id: string }[]

    const taskIds = new Set<string>(rows.map((row) => row.task_id))
    for (const taskId of getHITLGate().clearPendingForConversation(data.conversationId)) {
      taskIds.add(taskId)
    }

    getDb().prepare('DELETE FROM pending_hitl WHERE conversation_id = ?').run(data.conversationId)

    for (const taskId of taskIds) {
      pendingHITLResolvers.delete(taskId)
      broadcast('agent:hitl-resolved', {
        taskId,
        conversationId: data.conversationId,
        cancelled: true
      })
    }
  })

  const removePlanningStateListener = eventBus.on('planning:state-updated', (data: unknown) => {
    broadcast('planning:state-updated', data)
  })
  const removeMemoryJobUpdatedListener = eventBus.on('memory:job-updated', (data: unknown) => {
    broadcast('memory:job-updated', data)
  })
  const removeKnowledgeResetListener = eventBus.on('memory:knowledge-reset', (data: unknown) => {
    broadcast('memory:knowledge-reset', data)
  })
  const removeChatExecutionStateListener = eventBus.on('chat:event', (data: unknown) => {
    broadcast('chat:event', data)
  })
  const removeRunStateListener = eventBus.on(RUN_STATE_EVENT, (data: unknown) => {
    broadcast(RUN_STATE_EVENT, data)
  })

  app.register(registerProviderRoutes, { prefix: '/api/providers' })
  app.register(async (instance) => registerChatRoutes(instance, broadcast), { prefix: '/api/chat' })
  app.register(registerConversationRoutes, { prefix: '/api/chat' })
  app.register(registerAgentDefinitionRoutes, { prefix: '/api/agents' })
  app.register(async (instance) => registerMemoryRoutes(instance, broadcast), { prefix: '/api/memory' })
  app.register(registerMcpRoutes, { prefix: '/api/mcp' })
  app.register(registerInstanceRoutes, { prefix: '/api/instances' })
  app.register(registerActivityRoutes, { prefix: '/api/activity' })
  app.register(registerCronJobRoutes, { prefix: '/api/cron-jobs' })
  app.register(async (instance) => registerBackupRoutes(instance, broadcast), { prefix: '/api/backup' })
  app.register(registerChannelRoutes, { prefix: '/api/channels' })
  app.register(registerMemoryFoldersRoutes, { prefix: '/api/memory-folders' })
  app.register(registerMetricsRoutes, { prefix: '/api/metrics' })
  app.register(registerFileRoutes, { prefix: '/api/files' })
  app.register(registerArtifactRoutes, { prefix: '/api/artifacts' })
  app.register(registerLibraryRoutes, { prefix: '/api/library' })
  app.register(registerFileAccessRoutes, { prefix: '/api/file-access' })
  app.register(async (instance) => registerLoginRoutes(instance, login, closeAllClients), { prefix: '/api/login' })
  app.register(async (instance) => registerRemoteAccessRoutes(instance, remoteAccess), { prefix: '/api/remote-access' })
  app.register(registerUserSettingsRoutes, { prefix: '/api/user-settings' })
  app.register(registerCynoRoutes, { prefix: '/api/cyno' })
  app.register(registerModelFavoritesRoutes, { prefix: '/api/model-favorites' })
  app.register(async (instance) => registerProjectRoutes(instance, broadcast), { prefix: '/api/projects' })

  app.get('/api/health', async (request, reply) => {
    reply.code(startup.ready ? 200 : 503).header('Cache-Control', 'no-store')
    if (!login.isSignedIn(request)) return { status: startup.ready ? 'ok' : 'starting', name: APP_NAME, loginRequired: true }
    return {
      status: startup.ready ? 'ok' : 'starting',
      name: APP_NAME,
      version: APP_VERSION,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      startupProgress: startup.snapshot(),
    }
  })

  const webUiAvailable = await registerWebUi(app, startedAt)
  // Listen before slow initialization so the UI can poll real progress. The
  // startup guard keeps APIs and WebSocket unavailable until everything is ready.
  await app.listen({ port: options.port, host: listenHost })

  startup.stage('providers', 'Loading providers and settings…')
  loadSavedProviders()
  // Model pickers wait on this index before they can list models, so load it
  // now instead of on the first settings visit: the saved copy is ready at once,
  // and a stale one is refreshed in the background. Failures are retried later.
  pruneCatalogCache()
  void ensurePricingLoaded()
  void warmUsagePricing().catch((err) => console.warn('[metrics] Usage pricing warm-up failed:', err))
  loadEmbeddingServiceFromDb()
  startup.stage('memory', 'Opening memory and search indexes…')
  const ragStore = getRAGStore()
  await ragStore.initialize(undefined, { optimizeOnStartup: true })
  removeLegacyMemoryAnalysis().catch((err) => console.warn('[memory] Legacy analysis cleanup failed; will retry on next start:', err))
  pruneDocumentThumbnails().catch((err) => console.warn('[files] Thumbnail cache cleanup failed; will retry on next start:', err))
  void dropLegacyAttachmentIndex()
  startup.stage('tools', 'Registering built-in tools…')
  registerBuiltInTools()

  // No execution survives a restart, so leftover queue items would sit as
  // 'pending' with nothing to drain them. Pause them so the UI offers Resume.
  startup.stage('conversations', 'Restoring conversations…')
  pauseAllChatQueuesOnStartup()
  // Incognito chats whose tab closed before discarding them are abandoned.
  await purgeTemporaryConversations().catch((err) => console.warn('[chat] Temporary chat cleanup failed; will retry on next start:', err))
  // Settled turns are compacted as they finish; this catches older history.
  void compactAllSettledChatEvents(getDb()).catch((err) => console.warn('[chat] Event log compaction failed; will retry on next start:', err))

  // Start filesystem watchers for all existing memory folders
  startup.stage('folders', 'Watching memory folders…')
  startMemoryFolderWatchers()

  // Set the server base URL so MCP HTTP transport can construct OAuth callback URLs
  getMcpManager().setServerBaseUrl(`http://127.0.0.1:${options.port}`)
  startup.stage('mcp', 'Connecting MCP servers…')
  await loadSavedMcpServers(startup.mcpServer)
  const stopToolEmbeddingWarmup = startToolEmbeddingWarmup()

  // Start messaging channels (Telegram, etc.) before cron catch-up runs so
  // startup-triggered jobs can deliver configured output notifications.
  const channelManager = getChannelManager()
  channelManager.setBroadcast(broadcast)
  startup.stage('channels', 'Starting messaging channels…')
  await channelManager.loadAll()

  startCronScheduler(broadcast)
  const stopDreamWorker = startDreamWorker(broadcast)

  startup.stage('ready', 'Ready')

  const useColor = Boolean(process.stdout.isTTY)
    && process.env.TERM !== 'dumb'
    && process.env.NO_COLOR === undefined
  const color = (code: number, text: string) => useColor ? `\u001b[${code}m${text}\u001b[0m` : text

  console.log(color(36, String.raw`
  ------------------------------------------------------------
   ____  __   __  _   _    ___    ____    _   _   ____    _____
  / ___| \ \ / / | \ | |  / _ \  / ___|  | | | | |  _ \  | ____|
 | |      \ V /  |  \| | | | | | \___ \  | | | | | |_) | |  _|
 | |___    | |   | |\  | | |_| |  ___) | | |_| | |  _ <  | |___
  \____|   |_|   |_| \_|  \___/  |____/   \___/  |_| \_\ |_____|
`) + color(2, `
  C Y N O S U R E   /   AI workspace   /   v${APP_VERSION}
  ------------------------------------------------------------
`))
  const baseUrl = formatListenAddress(options.host, options.port)
  console.log(color(32, 'Cynosure server ready'))
  console.log(webUiAvailable
    ? `  Web UI:   ${baseUrl}/`
    : '  Web UI:   unavailable (build cynosure-web or set CYNOSURE_WEB_DIST)')
  console.log(`  API:      ${baseUrl}/api`)
  console.log(`  API docs: ${baseUrl}/docs`)

  let isClosed = false

  return {
    close: async () => {
      if (isClosed) {
        return
      }
      isClosed = true

      clearInterval(heartbeat)
      removeRegistryListener()
      removeHitlRequestListener()
      removeHitlResolvedListener()
      removeHitlCancelRequestListener()
      removeHitlClearConversationListener()
      removePlanningStateListener()
      await stopToolEmbeddingWarmup()
      removeMemoryJobUpdatedListener()
      removeKnowledgeResetListener()
      removeChatExecutionStateListener()
      removeRunStateListener()
      await stopDreamWorker()
      await stopCronScheduler()
      await getChannelManager().stopAll()
      await stopAllMemoryFolderWatchers()

      await app.close()

      closeDb()
      await getRAGStore().close()
      await getMcpManager().disconnectAll()
    }
  }
}

function isWindowsWatchPermissionError(error: unknown): boolean {
  if (process.platform !== 'win32' || !(error instanceof Error)) {
    return false
  }

  const err = error as NodeJS.ErrnoException
  return err.code === 'EPERM' && err.syscall === 'watch'
}

async function runCli(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2))

  if (options.showVersion) {
    console.log(APP_VERSION)
    return
  }

  if (options.showHelp) {
    printHelp()
    return
  }

  if (options.resetPassword) {
    if (options.dataDir) process.env.CYNOSURE_DATA_DIR = options.dataDir
    const wasSet = isPasswordSet()
    removePassword()
    closeDb()
    console.log(wasSet ? 'Login password removed. Set a new one under Settings → Remote Access.' : 'No login password is set.')
    return
  }

  const runtime = await startServer({
    host: options.host || process.env.HOST,
    port: resolvePort(options.port),
    dataDir: options.dataDir
  })

  let shuttingDown = false
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) {
      return
    }
    shuttingDown = true

    console.log(`\nReceived ${signal}, shutting down...`)
    try {
      await runtime.close()
      process.exit(0)
    } catch (error) {
      console.error('Failed to shut down cleanly:', error)
      process.exit(1)
    }
  }

  process.once('SIGINT', () => {
    void shutdown('SIGINT')
  })
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM')
  })
}

process.on('uncaughtException', (error) => {
  if (isWindowsWatchPermissionError(error)) {
    console.warn('Ignoring Windows filesystem watcher error:', error.message)
    return
  }

  throw error
})

runCli().catch((error) => {
  console.error('Failed to start server:', error)
  process.exit(1)
})
