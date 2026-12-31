import Fastify, { type FastifyInstance } from 'fastify'
import fastifyWebsocket from '@fastify/websocket'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeWebFetchTool } from './core/tools/builtin/web-fetch.js'
import { parseAllowedOrigins, registerRequestGuard } from './request-guard.js'

const REMOTE = 'https://pi.example.ts.net'
const TAILNET_HOST = 'pc.example.ts.net'
let app: FastifyInstance
let passwordSet = false
const write = vi.fn(() => ({ saved: true }))

beforeEach(async () => {
  write.mockClear()
  passwordSet = false
  app = Fastify()
  await registerRequestGuard(app, {
    listenHost: 'cyno-box', allowedOrigins: [REMOTE], isRemoteHost: async (host) => host === TAILNET_HOST,
    isLoginRequired: () => passwordSet,
  })
  await app.register(fastifyWebsocket)
  app.post('/api/settings', write)
  app.get('/api/settings', write)
  app.get('/api/artifacts/runtime/:file', async () => 'code')
  app.register(async (instance) => {
    instance.get('/ws', { websocket: true }, (socket) => socket.close())
  })
  app.get('/keys', async () => 'secret')
  await app.ready()
})
afterEach(() => app.close())

const post = (host: string, origin?: string) => app.inject({
  method: 'POST', url: '/api/settings', headers: { host, ...(origin ? { origin } : {}) },
})

describe('request guard', () => {
  test.each([
    ['no origin (CLI)', '127.0.0.1:3099', undefined],
    ['same origin', 'localhost:3099', 'http://localhost:3099'],
    ['Vite dev server', 'localhost:3099', 'http://localhost:5173'],
    ['IPv6 loopback', '[::1]:3099', 'http://[::1]:3099'],
    ['desktop app', '127.0.0.1:3099', 'app://cynosure'],
    ['LAN address', '192.168.1.5:3099', 'http://192.168.1.5:3099'],
    ['configured listen host', 'cyno-box:3099', 'http://cyno-box:3099'],
    ['allowed remote address', 'pi.example.ts.net', REMOTE],
    ['proxy that rewrites Host', '127.0.0.1:3099', REMOTE],
  ])('accepts %s', async (_name, host, origin) => {
    expect((await post(host, origin)).statusCode).toBe(200)
  })

  test.each([
    ['another website', '127.0.0.1:3099', 'https://evil.example'],
    ['a sandboxed page', '127.0.0.1:3099', 'null'],
    ['DNS rebinding', 'evil.example:3099', 'http://evil.example:3099'],
    ['rebinding without an origin', 'evil.example:3099', undefined],
    ['a loopback lookalike', '127.0.0.1:3099', 'http://127.0.0.1.evil.example'],
    ['another device on the LAN', '192.168.1.5:3099', 'http://192.168.1.6:3099'],
  ])('rejects %s before the route runs', async (_name, host, origin) => {
    const response = await post(host, origin)
    expect(response.statusCode).toBe(403)
    expect(response.headers['access-control-allow-origin']).toBeUndefined()
    expect(write).not.toHaveBeenCalled()
  })

  test('keeps web_fetch away from the API, also when a website redirects it here', async () => {
    const website = Fastify()
    const address = await (async () => {
      const own = await app.listen({ port: 0, host: '127.0.0.1' })
      website.get('/', (_request, reply) => reply.redirect(`${own}/keys`))
      return { own, website: await website.listen({ port: 0, host: '127.0.0.1' }) }
    })()
    try {
      for (const url of [`${address.own}/keys`, address.website]) {
        const result = await makeWebFetchTool().execute({ url })
        expect(result.success).toBe(false)
        expect(result.output).not.toContain('secret')
      }
      expect(await (await fetch(`${address.own}/keys`)).text()).toBe('secret')
    } finally {
      await website.close()
    }
  })

  test('lets sandboxed artifacts load their packages and no other script', async () => {
    const load = (url: string, headers: Record<string, string>) => app.inject({ url, headers: { host: '127.0.0.1:3099', 'sec-fetch-dest': 'script', ...headers } })
    expect((await load('/api/artifacts/runtime/react.js', { origin: 'null' })).statusCode).toBe(200)
    expect((await load('/api/artifacts/runtime/react.js', {})).statusCode).toBe(200)
    expect((await load('/api/settings', {})).statusCode).toBe(403)
    expect((await load('/api/settings', { origin: 'null', 'sec-fetch-dest': 'empty' })).statusCode).toBe(403)
    expect(write).not.toHaveBeenCalled()
  })

  test('accepts its own Tailscale address, but no other page there', async () => {
    expect((await post(TAILNET_HOST, `https://${TAILNET_HOST}`)).statusCode).toBe(200)
    expect((await post(TAILNET_HOST, 'https://evil.example.ts.net')).statusCode).toBe(403)
    expect((await post('evil.example.ts.net', 'https://evil.example.ts.net')).statusCode).toBe(403)
  })

  test.each([TAILNET_HOST, new URL(REMOTE).host, '127.0.0.1:3099'])('refuses public Funnel requests for %s without a password', async (host) => {
    const request = () => app.inject({
      method: 'POST', url: '/api/settings', headers: { host, 'tailscale-funnel-request': '?1' },
    })
    expect((await request()).statusCode).toBe(403)
    expect(write).not.toHaveBeenCalled()
    passwordSet = true
    expect((await request()).statusCode).toBe(200)
  })

  test('answers preflights only for trusted origins', async () => {
    const preflight = (origin: string) => app.inject({
      method: 'OPTIONS', url: '/api/settings',
      headers: { host: '127.0.0.1:3099', origin, 'access-control-request-method': 'PUT' },
    })
    const trusted = await preflight(REMOTE)
    expect(trusted.headers['access-control-allow-origin']).toBe(REMOTE)
    expect(trusted.headers['access-control-allow-methods']).toContain('PUT')
    expect((await preflight('https://evil.example')).statusCode).toBe(403)
  })

  test('guards WebSocket upgrades', async () => {
    await expect(app.injectWS('/ws', { headers: { host: '127.0.0.1:3099', origin: 'https://evil.example' } })).rejects.toThrow('403')
    const socket = await app.injectWS('/ws', { headers: { host: '127.0.0.1:3099', origin: 'http://localhost:5173' } })
    socket.terminate()
  })
})

describe('parseAllowedOrigins', () => {
  test('normalizes a comma-separated list', () => {
    expect(parseAllowedOrigins(' https://Pi.example.ts.net/ , http://pi.local:3099')).toEqual([REMOTE, 'http://pi.local:3099'])
    expect(parseAllowedOrigins(undefined)).toEqual([])
  })

  test.each(['pi.example.ts.net', '*', 'https://pi.example/path', 'app://other'])('rejects %s', (value) => {
    expect(() => parseAllowedOrigins(value)).toThrow('CYNOSURE_ALLOWED_ORIGINS')
  })
})
