/** McpManager against real MCP servers: both protocol generations, questions, and OAuth sign-in. */
import { createServer, type IncomingMessage, type RequestListener, type Server as HttpServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NodeStreamableHTTPServerTransport, toNodeHandler } from '@modelcontextprotocol/node'
import { acceptedContent, createMcpHandler, inputRequired, McpServer } from '@modelcontextprotocol/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import type { McpElicitation } from '@shared/types'
import { getEventBus } from '../../telemetry/event-bus.js'
import { runInFileAccessScope } from '../builtin/file-access-policy.js'
import { resetClientMetadataCache } from './client-metadata-document.js'
import { McpManager, type McpServerConfig } from './mcp-manager.js'
import { McpOAuthProvider } from './oauth-provider.js'

const { broadcast } = vi.hoisted(() => ({ broadcast: vi.fn() }))
vi.mock('../../../ws.js', () => ({ broadcast }))

const BASE_URL = 'http://127.0.0.1:3099'
const answerSchema = z.object({ confirm: z.boolean() })

let directory: string
let manager: McpManager
const httpServers: HttpServer[] = []
const cleanups: Array<() => void> = []

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'cynosure-mcp-live-'))
  vi.stubEnv('CYNOSURE_DATA_DIR', directory)
  manager = new McpManager()
  manager.setServerBaseUrl(BASE_URL)
  broadcast.mockClear()
})
afterEach(async () => {
  await manager.disconnectAll()
  cleanups.splice(0).forEach(run => run())
  for (const server of httpServers.splice(0)) {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  resetClientMetadataCache()
  rmSync(directory, { recursive: true, force: true })
})

async function listen(handler: RequestListener): Promise<string> {
  const server = createServer(handler)
  httpServers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

function config(url: string, extra: Partial<McpServerConfig> = {}): McpServerConfig {
  return { id: 'srv', name: 'Test', command: 'remote', args: ['--url', `${url}/mcp`], enabled: true, ...extra }
}

function addBasics(server: McpServer): McpServer {
  server.registerTool('echo', { description: 'Echo', inputSchema: z.object({ text: z.string() }) },
    async ({ text }) => ({ content: [{ type: 'text', text }] }))
  server.registerResource('notes', 'notes://today', { description: 'Notes of today', mimeType: 'text/plain' },
    async uri => ({ contents: [{ uri: uri.href, text: 'Buy milk' }] }))
  server.registerPrompt('review', { description: 'Review code', argsSchema: z.object({ file: z.string() }) },
    ({ file }) => ({ messages: [{ role: 'user', content: { type: 'text', text: `Review ${file}` } }] }))
  return server
}

/** A server of the 2026-07-28 protocol that refuses older clients. */
function modernServer(): { handler: ReturnType<typeof createMcpHandler>; listener: RequestListener } {
  const handler = createMcpHandler(() => {
    const server = addBasics(new McpServer({ name: 'modern', version: '1' }))
    server.registerTool('deploy', { description: 'Deploy', inputSchema: z.object({}) }, async (_args, ctx) => {
      const answer = acceptedContent(ctx.mcpReq.inputResponses, 'confirm', answerSchema)
      if (!answer) {
        return inputRequired({ inputRequests: { confirm: inputRequired.elicit({ message: 'Deploy now?', requestedSchema: answerSchema }) } })
      }
      return { content: [{ type: 'text', text: `confirmed: ${answer.confirm}` }] }
    })
    return server
  }, { legacy: 'reject' })
  return { handler, listener: toNodeHandler(handler) as unknown as RequestListener }
}

/** A session-based server of the 2025 protocol, which asks questions by calling back. */
function legacyServer(): RequestListener {
  const sessions = new Map<string, NodeStreamableHTTPServerTransport>()
  return async (req, res) => {
    const existing = sessions.get(String(req.headers['mcp-session-id']))
    if (existing) return existing.handleRequest(req, res)
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => { sessions.set(id, transport) },
    })
    const server = addBasics(new McpServer({ name: 'legacy', version: '1' }))
    server.registerTool('deploy', { description: 'Deploy', inputSchema: z.object({}) }, async (_args, ctx) => {
      const answer = await (ctx as unknown as { mcpReq: { elicitInput(params: unknown): Promise<{ action: string; content?: { confirm?: boolean } }> } }).mcpReq.elicitInput({
        mode: 'form', message: 'Deploy now?',
        requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean' } }, required: ['confirm'] },
      })
      return { content: [{ type: 'text', text: answer.action === 'accept' ? `confirmed: ${answer.content?.confirm}` : answer.action }] }
    })
    await server.connect(transport)
    await transport.handleRequest(req, res)
  }
}

type Question = { conversationId: string; elicitation: McpElicitation }
/** Plays the user: records every question and answers it. */
function answerQuestions(answer: { approved: boolean; content?: Record<string, unknown> }): Question[] {
  const asked: Question[] = []
  cleanups.push(getEventBus().on('hitl:request', (...args: unknown[]) => {
    const request = args[0] as { conversationId: string; toolCalls: { elicitation: McpElicitation }[]; resolve: (result: unknown) => void }
    asked.push({ conversationId: request.conversationId, elicitation: request.toolCalls[0].elicitation })
    request.resolve(answer)
  }))
  return asked
}

function run(name: string, args: unknown = {}, conversationId: string | undefined = 'chat-1') {
  const tool = manager.getTools('srv').find(item => item.name === name)!
  return runInFileAccessScope(conversationId, () => tool.execute(args))
}

describe.each([
  ['2026-07-28', () => modernServer().listener],
  ['2025', legacyServer],
])('a %s server', (_version, makeListener) => {
  beforeEach(async () => {
    await manager.connect(config(await listen(makeListener())))
  })

  test('offers its tools, resources and prompts', async () => {
    expect(manager.getTools('srv').map(tool => tool.name)).toEqual(['echo', 'deploy', 'list_resources', 'read_resource'])
    expect(await run('echo', { text: 'hi' })).toMatchObject({ success: true, output: 'hi' })
    expect((await run('list_resources')).output).toContain('notes://today: notes Notes of today (text/plain)')
    expect((await run('read_resource', { uri: 'notes://today' })).output).toContain('Buy milk')
    expect(manager.getPrompts()).toEqual([expect.objectContaining({ serverId: 'srv', prompts: [expect.objectContaining({ name: 'review' })] })])
    expect(await manager.renderPrompt('srv', 'review', { file: 'a.ts' })).toBe('Review a.ts')
  })

  test('asks its questions in the chat the tool runs for', async () => {
    const asked = answerQuestions({ approved: true, content: { confirm: true } })
    expect(await run('deploy')).toMatchObject({ success: true, output: 'confirmed: true' })
    expect(asked).toEqual([{ conversationId: 'chat-1', elicitation: expect.objectContaining({ serverName: 'Test', message: 'Deploy now?', mode: 'form' }) }])
  })

  test('is not answered on the user\'s behalf when there is no chat or no typed answer', async () => {
    const asked = answerQuestions({ approved: true })
    const unattended = await manager.getTools('srv').find(tool => tool.name === 'deploy')!.execute({})
    expect(asked).toHaveLength(0)
    expect(unattended.output).not.toContain('confirmed')
    expect((await run('deploy')).output).not.toContain('confirmed')
    expect(asked).toHaveLength(1)
  })
})

test('picks up tools a modern server announces later', async () => {
  let extra = false
  const handler = createMcpHandler(() => {
    const server = addBasics(new McpServer({ name: 'modern', version: '1' }))
    if (extra) server.registerTool('late', { description: 'Late', inputSchema: z.object({}) }, async () => ({ content: [] }))
    return server
  })
  await manager.connect(config(await listen(toNodeHandler(handler) as unknown as RequestListener)))
  const changed = vi.fn()
  manager.setOnToolsChanged(changed)
  extra = true
  await vi.waitFor(() => {
    handler.notify.toolsChanged()
    expect(manager.getTools('srv').map(tool => tool.name)).toContain('late')
  }, { timeout: 5000, interval: 400 })
  expect(changed).toHaveBeenCalled()
})

test('falls back to the older handshake when a server chokes on the version question', async () => {
  const legacy = legacyServer()
  const url = await listen(async (req, res) => {
    if (req.headers['mcp-protocol-version'] === '2026-07-28') {
      res.writeHead(500).end('boom')
      return
    }
    await legacy(req, res)
  })
  await manager.connect(config(url))
  expect(manager.isConnected('srv')).toBe(true)
})

test('connects to a local server that only speaks the newer protocol', async () => {
  const script = join(process.cwd(), `.mcp-live-${randomUUID()}.mjs`)
  writeFileSync(script, `
    import { McpServer } from '@modelcontextprotocol/server'
    import { serveStdio } from '@modelcontextprotocol/server/stdio'
    serveStdio(() => {
      const server = new McpServer({ name: 'local', version: '1' })
      server.registerTool('ping', { description: 'Ping' }, async () => ({ content: [{ type: 'text', text: 'pong' }] }))
      return server
    }, { legacy: 'reject' })
  `)
  cleanups.push(() => rmSync(script, { force: true }))
  await manager.connect({ id: 'srv', name: 'Local', command: process.execPath, args: [script], enabled: true })
  expect(await run('ping')).toMatchObject({ success: true, output: 'pong' })
})

describe('sign-in', () => {
  type TokenRequest = { params: URLSearchParams; authorization?: string }
  interface AuthServer {
    url: string
    registrations: Record<string, unknown>[]
    tokenRequests: TokenRequest[]
    /** Access tokens the MCP endpoint accepts. */
    valid: Set<string>
    issuer: string
  }

  async function body(req: IncomingMessage): Promise<string> {
    let text = ''
    for await (const chunk of req) text += String(chunk)
    return text
  }

  async function protectedServer(options: { idFile?: boolean; open?: boolean } = {}): Promise<AuthServer> {
    const state: AuthServer = { url: '', registrations: [], tokenRequests: [], valid: new Set(), issuer: '' }
    const mcp = toNodeHandler(createMcpHandler(() => addBasics(new McpServer({ name: 'private', version: '1' })))) as unknown as RequestListener
    const json = (res: ServerResponse, value: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    state.url = await listen(async (req, res) => {
      const path = new URL(req.url!, state.url).pathname
      if (path.startsWith('/.well-known/oauth-protected-resource')) {
        return json(res, { resource: `${state.url}/mcp`, authorization_servers: [state.issuer], scopes_supported: ['everything'] })
      }
      if (path.startsWith('/.well-known/oauth-authorization-server')) {
        return json(res, {
          issuer: state.issuer, authorization_endpoint: `${state.url}/authorize`, token_endpoint: `${state.url}/token`,
          registration_endpoint: `${state.url}/register`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
          authorization_response_iss_parameter_supported: true,
          ...(options.idFile && { client_id_metadata_document_supported: true }),
        })
      }
      if (path === '/register') {
        const metadata = JSON.parse(await body(req)) as Record<string, unknown>
        state.registrations.push(metadata)
        return json(res, { ...metadata, client_id: `registered-${state.registrations.length}` }, 201)
      }
      if (path === '/token') {
        state.tokenRequests.push({ params: new URLSearchParams(await body(req)), authorization: req.headers.authorization })
        const token = `token-${state.tokenRequests.length}`
        state.valid.add(token)
        return json(res, { access_token: token, token_type: 'Bearer' })
      }
      if (path !== '/mcp') return res.writeHead(404).end()
      const token = req.headers.authorization?.replace('Bearer ', '')
      if (!options.open && !state.valid.has(token ?? '')) {
        return res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${state.url}/.well-known/oauth-protected-resource/mcp"` }).end()
      }
      return mcp(req, res)
    })
    state.issuer = state.url
    return state
  }

  function pendingUrl(): URL {
    return new URL(manager.getPendingAuths().srv)
  }
  function callback(auth: AuthServer, change: Record<string, string> = {}): URLSearchParams {
    return new URLSearchParams({ code: 'code', state: pendingUrl().searchParams.get('state')!, iss: auth.issuer, ...change })
  }
  /** Answers the public ID file request; everything else goes to the network. */
  function publishIdFile(redirectUris: string[]): void {
    const real = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => String(input) === 'https://cynosure-ai.github.io/oauth/client-metadata.json'
      ? Promise.resolve(Response.json({ client_id: String(input), redirect_uris: redirectUris }))
      : real(input, init)))
  }

  test('registers itself and returns to the shared callback address', async () => {
    const auth = await protectedServer()
    await expect(manager.connect(config(auth.url))).rejects.toThrow('Authorization required')
    expect(auth.registrations).toEqual([expect.objectContaining({ redirect_uris: [`${BASE_URL}/api/mcp/oauth/callback`], application_type: 'native' })])

    await expect(manager.finishHttpAuth(callback(auth, { state: 'forged' }))).rejects.toThrow('Invalid OAuth state')
    await expect(manager.finishHttpAuth(callback(auth, { iss: 'https://evil.example' }))).rejects.toThrow()
    expect(auth.tokenRequests).toHaveLength(0)

    const { serverId, tools } = await manager.finishHttpAuth(callback(auth))
    expect(serverId).toBe('srv')
    expect(tools.map(tool => tool.name)).toContain('echo')
    expect(await run('echo', { text: 'signed in' })).toMatchObject({ success: true, output: 'signed in' })
    expect(manager.getPendingAuths()).toEqual({})
  })

  test('identifies itself by the public ID file when the service supports it', async () => {
    publishIdFile([`${BASE_URL}/api/mcp/oauth/callback`])
    const auth = await protectedServer({ idFile: true })
    await expect(manager.connect(config(auth.url))).rejects.toThrow('Authorization required')
    expect(pendingUrl().searchParams.get('client_id')).toBe('https://cynosure-ai.github.io/oauth/client-metadata.json')
    expect(auth.registrations).toHaveLength(0)
  })

  test('registers itself when the public ID file does not list this address', async () => {
    publishIdFile(['http://127.0.0.1:4000/api/mcp/oauth/callback'])
    const auth = await protectedServer({ idFile: true })
    await expect(manager.connect(config(auth.url))).rejects.toThrow('Authorization required')
    expect(pendingUrl().searchParams.get('client_id')).toBe('registered-1')
  })

  test('uses the user\'s own app and scopes, also when the server answers without a sign-in', async () => {
    const auth = await protectedServer({ open: true })
    const own = config(auth.url, {
      args: ['--url', `${auth.url}/mcp`, '--oauth-client-id-env=ID', '--oauth-client-secret-env=SECRET', '--oauth-scope=mail calendar'],
      env: { ID: 'my-app', SECRET: 'my-secret' },
    })
    await expect(manager.connect(own)).rejects.toThrow('Authorization required')
    expect(auth.registrations).toHaveLength(0)
    expect(pendingUrl().searchParams.get('client_id')).toBe('my-app')
    expect(pendingUrl().searchParams.get('scope')).toBe('mail calendar')
    expect(pendingUrl().href).not.toContain('my-secret')

    await manager.finishHttpAuth(callback(auth))
    expect(auth.tokenRequests[0].params.get('client_secret')).toBe('my-secret')

    // Stays signed in, and the secret is never sent to a different authorization server.
    await manager.connect(own)
    expect(auth.tokenRequests).toHaveLength(1)
    await manager.disconnect('srv')
    for (const file of ['tokens.json', 'discovery-state.json']) {
      rmSync(join(McpOAuthProvider.storageDirFor(McpOAuthProvider.serverStorageKey('srv', `${auth.url}/mcp`)), file), { force: true })
    }
    auth.issuer = auth.url.replace('127.0.0.1', 'localhost')
    await expect(manager.connect(own)).rejects.toThrow(/now signs in through .*localhost.*were not sent/)
  })

  test('asks for a new sign-in when access ends during a chat, then carries on', async () => {
    const auth = await protectedServer()
    await expect(manager.connect(config(auth.url))).rejects.toThrow('Authorization required')
    await manager.finishHttpAuth(callback(auth))
    auth.valid.clear()
    expect((await run('echo', { text: 'x' })).error).toContain('needs to be authorized again')
    expect(manager.hasPendingHttpAuth('srv')).toBe(true)
    await manager.finishHttpAuth(callback(auth))
    expect(await run('echo', { text: 'back' })).toMatchObject({ success: true, output: 'back' })
  })
})
