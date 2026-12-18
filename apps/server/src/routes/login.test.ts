import Fastify, { type FastifyInstance } from 'fastify'
import AdmZip from 'adm-zip'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb, closeDb } from '../db/database.js'
import { createSession, isPasswordSet, isSession, setPassword } from '../core/login.js'
import { DESKTOP_TOKEN_HEADER, registerLoginGuard } from '../login-guard.js'
import { registerBackupRoutes } from './backup.js'
import { registerLoginRoutes } from './login.js'

const PASSWORD = 'correct horse battery'
const desktop = { [DESKTOP_TOKEN_HEADER]: 'desktop-secret' }
let directory: string
let app: FastifyInstance
const closeConnections = vi.fn()

beforeEach(async () => {
  closeDb()
  closeConnections.mockClear()
  directory = await mkdtemp(join(tmpdir(), 'cynosure-login-'))
  process.env.CYNOSURE_DATA_DIR = directory
  app = Fastify()
  const guard = registerLoginGuard(app, { port: 3099, desktopToken: 'desktop-secret' })
  await app.register(async (instance) => registerLoginRoutes(instance, guard, closeConnections), { prefix: '/api/login' })
  await app.register(async (instance) => registerBackupRoutes(instance), { prefix: '/api/backup' })
  app.get('/api/secret', async () => 'secret')
  app.get('/docs/json', async () => 'docs')
  app.get('/api/health', async () => 'ok')
  app.get('/*', async () => 'interface')
})

afterEach(async () => {
  vi.useRealTimers()
  await app.close()
  closeDb()
  delete process.env.CYNOSURE_DATA_DIR
  await rm(directory, { recursive: true, force: true })
})

const get = async (url: string, headers: Record<string, string> = {}) => (await app.inject({ url, headers })).statusCode
const signIn = (password: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/api/login', payload: { password }, headers })
const change = (payload: object, headers: Record<string, string> = {}) =>
  app.inject({ method: 'PUT', url: '/api/login/password', payload, headers })
const cookieOf = (response: { headers: Record<string, unknown> }) => String(response.headers['set-cookie']).split(';')[0]

describe('login', () => {
  it('is open until a password is set', async () => {
    expect(await get('/api/secret')).toBe(200)
    expect((await app.inject('/api/login')).json()).toEqual({ passwordSet: false, signedIn: true, desktop: false })
  })

  it('protects everything but the interface, health and the login', async () => {
    await setPassword(PASSWORD)
    for (const url of ['/api/secret', '/%61pi/secret', '/api/secret?x=/api/login', '/docs/json', '/api/backup/export']) {
      expect(await get(url), url).toBe(401)
    }
    expect((await change({ password: 'another password' })).statusCode).toBe(401)
    for (const url of ['/', '/settings', '/api/health', '/api/login']) expect(await get(url), url).toBe(200)
  })

  it('signs in with a cookie that scripts and other sites cannot use', async () => {
    await setPassword(PASSWORD)
    expect((await signIn('wrong password')).statusCode).toBe(403)
    expect((await signIn(undefined)).statusCode).toBe(403)
    const response = await signIn(PASSWORD, { origin: 'https://pc.example.ts.net' })
    expect(response.headers['set-cookie']).toMatch(/^cynosure_session_3099=.+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=7776000; Secure$/)
    expect((await signIn(PASSWORD, { origin: 'http://localhost:3099' })).headers['set-cookie']).not.toContain('Secure')

    const cookie = cookieOf(response)
    expect(await get('/api/secret', { cookie: `other=1; ${cookie}` })).toBe(200)
    expect(await get('/api/secret', { cookie: `${cookie}x` })).toBe(401)
    await app.inject({ method: 'POST', url: '/api/login/sign-out', headers: { cookie } })
    expect(await get('/api/secret', { cookie })).toBe(401)
  })

  it('stores neither the password nor usable sessions', async () => {
    await setPassword(PASSWORD)
    const token = createSession()
    const stored = (getDb().prepare("SELECT value_json FROM settings WHERE key = 'login'").get() as { value_json: string }).value_json
    expect(stored).not.toContain(PASSWORD)
    expect(stored).not.toContain(token)
  })

  it('ends sessions after 90 days', async () => {
    await setPassword(PASSWORD)
    const token = createSession()
    vi.useFakeTimers({ now: Date.now() + 89 * 86_400_000, toFake: ['Date'] })
    expect(isSession(token)).toBe(true)
    vi.setSystemTime(Date.now() + 2 * 86_400_000)
    expect(isSession(token)).toBe(false)
  })

  it('sets, changes and removes the password, and signs out other devices', async () => {
    expect((await change({ password: 'short' })).statusCode).toBe(400)
    expect(isPasswordSet()).toBe(false)
    const first = cookieOf(await change({ password: PASSWORD }))
    expect(await get('/api/secret', { cookie: first })).toBe(200)

    const other = cookieOf(await signIn(PASSWORD))
    expect((await change({ password: 'a new password' }, { cookie: first })).statusCode).toBe(403)
    expect((await change({ password: null, currentPassword: 'wrong password' }, { cookie: first })).statusCode).toBe(403)
    const second = cookieOf(await change({ password: 'a new password', currentPassword: PASSWORD }, { cookie: first }))
    expect(closeConnections).toHaveBeenCalledTimes(2)
    expect(await get('/api/secret', { cookie: second })).toBe(200)
    expect(await get('/api/secret', { cookie: other })).toBe(401)
    expect(await get('/api/secret', { cookie: first })).toBe(401)

    expect((await change({ password: null, currentPassword: 'a new password' }, { cookie: second })).json().passwordSet).toBe(false)
    expect(await get('/api/secret')).toBe(200)
  })

  it('lets the desktop app in and lets it replace a forgotten password', async () => {
    await setPassword(PASSWORD)
    expect(await get('/api/secret', desktop)).toBe(200)
    expect(await get('/api/secret', { [DESKTOP_TOKEN_HEADER]: 'guess' })).toBe(401)
    expect((await change({ password: 'a new password' }, desktop)).statusCode).toBe(200)
    expect((await signIn('a new password')).statusCode).toBe(200)
  })

  it('slows down guessing per address, even with many requests at once', async () => {
    await setPassword(PASSWORD)
    const from = (address: string) => ({ 'x-forwarded-for': `1.1.1.1, ${address}` })
    const guesses = await Promise.all(Array.from({ length: 12 }, () => signIn('wrong password', from('9.9.9.9'))))
    expect(guesses.map((guess) => guess.statusCode).sort()).toEqual([...Array(10).fill(403), 429, 429])
    expect((await signIn(PASSWORD, from('9.9.9.9'))).statusCode).toBe(429)
    expect((await signIn(PASSWORD, from('8.8.8.8'))).statusCode).toBe(200)
    vi.useFakeTimers({ now: Date.now() + 16 * 60_000, toFake: ['Date'] })
    expect((await signIn(PASSWORD, from('9.9.9.9'))).statusCode).toBe(200)
  })

  it('stays out of backups and survives restoring and resetting', async () => {
    await setPassword(PASSWORD)
    const exported = await app.inject({ url: '/api/backup/export?modules=settings', headers: desktop })
    const zip = new AdmZip(exported.rawPayload)
    expect(JSON.parse(zip.readAsText('settings/settings.json'))).not.toHaveProperty('login')

    const crafted = new AdmZip()
    crafted.addFile('manifest.json', Buffer.from(zip.readAsText('manifest.json')))
    crafted.addFile('settings/settings.json', Buffer.from(JSON.stringify({ login: { salt: '', hash: '', sessions: [] } })))
    const boundary = 'backup'
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="b.zip"\r\nContent-Type: application/zip\r\n\r\n`),
      crafted.toBuffer(), Buffer.from(`\r\n--${boundary}--\r\n`),
    ])
    const restored = await app.inject({
      method: 'POST', url: '/api/backup/import', payload,
      headers: { ...desktop, 'content-type': `multipart/form-data; boundary=${boundary}` },
    })
    expect(restored.statusCode, restored.body).toBe(200)
    expect((await signIn(PASSWORD)).statusCode).toBe(200)

    const reset = await app.inject({ method: 'POST', url: '/api/backup/reset', payload: { modules: ['settings'] }, headers: desktop })
    expect(reset.statusCode).toBe(200)
    expect((await signIn(PASSWORD)).statusCode).toBe(200)
  })
})
