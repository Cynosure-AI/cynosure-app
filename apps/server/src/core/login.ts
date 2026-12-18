import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { getDb } from '../db/database.js'

/** Row in `settings`. It is left out of backups, restores and resets. */
export const LOGIN_SETTING_KEY = 'login'
export const MIN_PASSWORD_LENGTH = 10
export const MAX_PASSWORD_LENGTH = 200
export const SESSION_DAYS = 90

interface StoredLogin {
  salt: string
  hash: string
  /** Only hashes: a copy of the database must not be enough to sign in. */
  sessions: { hash: string; expiresAt: number }[]
}

// Read every time, so a reset from the command line also reaches a running server.
// Unreadable data throws, which keeps Cynosure locked instead of opening it.
function read(): StoredLogin | null {
  const row = getDb().prepare('SELECT value_json FROM settings WHERE key = ?').get(LOGIN_SETTING_KEY) as { value_json: string } | undefined
  return row ? JSON.parse(row.value_json) as StoredLogin : null
}

function write(login: StoredLogin): void {
  getDb().prepare('INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)').run(LOGIN_SETTING_KEY, JSON.stringify(login))
}

function hashPassword(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), Buffer.from(salt, 'base64'), 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key))
  })
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('base64')
}

export function isPasswordSet(): boolean {
  return read() !== null
}

export async function verifyPassword(password: string): Promise<boolean> {
  const login = read()
  if (!login) return false
  return timingSafeEqual(await hashPassword(password, login.salt), Buffer.from(login.hash, 'base64'))
}

/** Also signs out every device. */
export async function setPassword(password: string): Promise<void> {
  const salt = randomBytes(16).toString('base64')
  write({ salt, hash: (await hashPassword(password, salt)).toString('base64'), sessions: [] })
}

export function removePassword(): void {
  getDb().prepare('DELETE FROM settings WHERE key = ?').run(LOGIN_SETTING_KEY)
}

/** Returns the token for the device's cookie. */
export function createSession(): string {
  const login = read()
  if (!login) throw new Error('No login password is set')
  const token = randomBytes(32).toString('base64url')
  const sessions = login.sessions.filter((session) => session.expiresAt > Date.now())
  write({ ...login, sessions: [...sessions, { hash: hashToken(token), expiresAt: Date.now() + SESSION_DAYS * 86_400_000 }] })
  return token
}

export function isSession(token: string): boolean {
  const hash = hashToken(token)
  return read()?.sessions.some((session) => session.hash === hash && session.expiresAt > Date.now()) ?? false
}

export function endSession(token: string): void {
  const login = read()
  if (login) write({ ...login, sessions: login.sessions.filter((session) => session.hash !== hashToken(token)) })
}
