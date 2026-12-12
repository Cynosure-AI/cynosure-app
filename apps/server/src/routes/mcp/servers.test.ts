import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { closeDb, getDb } from '../../db/database.js'
import { getMcpManager } from '../../core/tools/mcp/mcp-manager.js'
import { registerMcpServerRoutes } from './servers.js'

describe('MCP server routes', () => {
  let directory = ''
  let app: FastifyInstance

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'cynosure-mcp-routes-'))
    vi.stubEnv('CYNOSURE_DATA_DIR', directory)
    getDb().prepare(`INSERT INTO mcp_servers (id, name, original_name, custom_name, command, args_json, env_json, enabled, created_at, updated_at)
      VALUES ('srv', 'Mine', 'Original', 'Mine', 'remote', '[]', '{}', 1, 0, 0)`).run()
    app = Fastify()
    await app.register(registerMcpServerRoutes, { prefix: '/api/mcp' })
  })
  afterEach(async () => {
    await app.close()
    vi.restoreAllMocks()
    closeDb()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  })

  test('finishes a sign-in on the shared address and on the older per-server one', async () => {
    const finish = vi.spyOn(getMcpManager(), 'finishHttpAuth').mockResolvedValue({ serverId: 'srv', tools: [] })
    const shared = await app.inject('/api/mcp/oauth/callback?code=c&state=s&iss=https%3A%2F%2Fauth.test')
    expect(shared.body).toContain('Authorization Complete')
    expect(finish.mock.calls[0][0].get('iss')).toBe('https://auth.test')
    expect(finish.mock.calls[0][1]).toBeUndefined()

    await app.inject('/api/mcp/oauth/callback/srv?code=c&state=s')
    expect(finish.mock.calls[1][1]).toBe('srv')

    const refused = await app.inject('/api/mcp/oauth/callback?error=%3Cscript%3E&state=s')
    expect(refused.body).toContain('Authorization Failed')
    expect(refused.body).not.toContain('Error: <script>')
    expect(finish).toHaveBeenCalledTimes(2)
  })

  test('lists prompts under the server\'s display name and renders them', async () => {
    const manager = getMcpManager()
    vi.spyOn(manager, 'getPrompts').mockReturnValue([{ serverId: 'srv', serverName: 'Original', prompts: [{ name: 'review', arguments: [{ name: 'file', required: true }] }] }])
    expect((await app.inject('/api/mcp/prompts')).json()).toEqual([{
      serverId: 'srv', serverName: 'Mine', name: 'review', title: null, description: null,
      arguments: [{ name: 'file', description: null, required: true }],
    }])

    const render = () => app.inject({ method: 'POST', url: '/api/mcp/servers/srv/prompts/render', payload: { name: 'review', arguments: { file: 'a' } } })
    expect((await render()).statusCode).toBe(409)
    vi.spyOn(manager, 'isConnected').mockReturnValue(true)
    vi.spyOn(manager, 'renderPrompt').mockResolvedValue('Review a')
    expect((await render()).json()).toEqual({ text: 'Review a' })
  })
})
