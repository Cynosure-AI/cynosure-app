import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { LoginStatus } from '@shared/types'
import {
  createSession, endSession, isPasswordSet, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, removePassword, setPassword, verifyPassword,
} from '../core/login.js'
import type { LoginGuard } from '../login-guard.js'

const MINUTE = 60_000
/** Wrong passwords allowed per address, and from everywhere together in case addresses are faked. */
const LIMITS = { address: { count: 10, window: 15 * MINUTE }, total: { count: 100, window: 60 * MINUTE } }

/** The visitor's address. Only a proxy on this computer is believed, and only what it added itself. */
function visitorAddress(request: FastifyRequest): string {
  const forwarded = String(request.headers['x-forwarded-for'] ?? '').split(',').at(-1)?.trim()
  const local = /^(::1|(::ffff:)?127\.)/.test(request.socket.remoteAddress ?? '')
  return (local && forwarded) || request.ip
}

export async function registerLoginRoutes(app: FastifyInstance, guard: LoginGuard, closeConnections: () => void): Promise<void> {
  let attempts: { address: string; at: number }[] = []

  /** Checks a password, or answers the request itself and returns false. */
  async function checkPassword(request: FastifyRequest, reply: FastifyReply, password: unknown): Promise<boolean> {
    const now = Date.now()
    const address = visitorAddress(request)
    attempts = attempts.filter((attempt) => now - attempt.at < LIMITS.total.window)
    const own = attempts.filter((attempt) => attempt.address === address && now - attempt.at < LIMITS.address.window)
    const blockedUntil = own.length >= LIMITS.address.count ? own[0].at + LIMITS.address.window
      : attempts.length >= LIMITS.total.count ? attempts[0].at + LIMITS.total.window : 0
    if (blockedUntil) {
      const minutes = Math.ceil((blockedUntil - now) / MINUTE)
      await reply.code(429).header('Retry-After', Math.ceil((blockedUntil - now) / 1000))
        .send({ error: `Too many wrong passwords. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.` })
      return false
    }
    // Counted before checking, so that many requests at once cannot get around the limit.
    attempts.push({ address, at: now })
    if (typeof password !== 'string' || password.length > MAX_PASSWORD_LENGTH || !await verifyPassword(password)) {
      // Not 401: that means "not signed in" to the web interface.
      await reply.code(403).send({ error: 'That password is not correct.' })
      return false
    }
    attempts = attempts.filter((attempt) => attempt.address !== address)
    return true
  }

  const status = (request: FastifyRequest): LoginStatus => ({
    passwordSet: isPasswordSet(), signedIn: guard.isSignedIn(request), desktop: guard.isDesktop(request),
  })

  app.get('/', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return status(request)
  })

  app.post<{ Body: { password?: unknown } }>('/', async (request, reply) => {
    if (!isPasswordSet()) return status(request)
    if (!await checkPassword(request, reply, request.body?.password)) return reply
    reply.header('Set-Cookie', guard.cookie(request, createSession()))
    return { passwordSet: true, signedIn: true, desktop: guard.isDesktop(request) } satisfies LoginStatus
  })

  app.post('/sign-out', async (request, reply) => {
    const token = guard.sessionToken(request)
    if (token) endSession(token)
    // The others reconnect by themselves.
    closeConnections()
    reply.header('Set-Cookie', guard.cookie(request))
    return { success: true }
  })

  /** Sets, changes or, with `null`, removes the password. Signs out all other devices. */
  app.put<{ Body: { password?: unknown; currentPassword?: unknown } }>('/password', async (request, reply) => {
    const password = request.body?.password
    if (password !== null && typeof password !== 'string') return reply.code(400).send({ error: 'Enter a password.' })
    if (password !== null && (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH)) {
      return reply.code(400).send({ error: `Use ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters.` })
    }
    // The desktop app is how a forgotten password is replaced.
    if (isPasswordSet() && !guard.isDesktop(request) && !await checkPassword(request, reply, request.body?.currentPassword)) return reply

    if (password === null) {
      removePassword()
      reply.header('Set-Cookie', guard.cookie(request))
    } else {
      await setPassword(password)
      if (!guard.isDesktop(request)) reply.header('Set-Cookie', guard.cookie(request, createSession()))
    }
    closeConnections()
    return { passwordSet: password !== null, signedIn: true, desktop: guard.isDesktop(request) } satisfies LoginStatus
  })
}
