import { createHash, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { ARTIFACT_RUNTIME_ROUTE } from './core/artifacts/artifact-runtime.js'
import { isPasswordSet, isSession, SESSION_DAYS } from './core/login.js'

/** Sent by the desktop app, which starts this server with the same secret. */
export const DESKTOP_TOKEN_HEADER = 'x-cynosure-desktop-token'

/**
 * Routes that work before signing in, as registered, so that an unusual spelling
 * of a URL cannot pass for one. The web interface and the packages for artifacts
 * hold no data of their own, and the OAuth callback checks its own one-time state.
 */
const PUBLIC_ROUTES = new Set([
  '/', '/*', '/api/health', '/api/login', ARTIFACT_RUNTIME_ROUTE,
  '/api/mcp/oauth/callback', '/api/mcp/oauth/callback/:serverId',
])

interface LoginGuardOptions {
  /** Cookies are shared by all ports of a host, so the name tells servers apart. */
  port: number
  desktopToken?: string
}

export interface LoginGuard {
  isDesktop(request: FastifyRequest): boolean
  isSignedIn(request: FastifyRequest): boolean
  sessionToken(request: FastifyRequest): string | undefined
  /** Value for `Set-Cookie`; without a token it removes the cookie. */
  cookie(request: FastifyRequest, token?: string): string
}

function sameSecret(a: string, b: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(a), digest(b))
}

/**
 * Once a password is set, every request needs a session. Requests from this
 * computer are no exception: a reverse proxy here looks just like a local browser.
 */
export function registerLoginGuard(app: FastifyInstance, { port, desktopToken }: LoginGuardOptions): LoginGuard {
  const cookieName = `cynosure_session_${port}`

  const guard: LoginGuard = {
    isDesktop(request) {
      const token = request.headers[DESKTOP_TOKEN_HEADER]
      return Boolean(desktopToken) && typeof token === 'string' && sameSecret(token, desktopToken!)
    },
    sessionToken(request) {
      const prefix = `${cookieName}=`
      return request.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix))?.slice(prefix.length)
    },
    isSignedIn(request) {
      if (!isPasswordSet() || guard.isDesktop(request)) return true
      const token = guard.sessionToken(request)
      return Boolean(token) && isSession(token!)
    },
    cookie(request, token) {
      // TLS ends at Tailscale or the proxy, so the page's own address tells whether it is used.
      const secure = request.headers.origin?.startsWith('https:') ? '; Secure' : ''
      return `${cookieName}=${token ?? ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? SESSION_DAYS * 86_400 : 0}${secure}`
    },
  }

  app.addHook('onRequest', async (request, reply) => {
    const route = request.routeOptions.url
    if (request.is404 || (route && PUBLIC_ROUTES.has(route)) || guard.isSignedIn(request)) return
    return reply.code(401).header('Cache-Control', 'no-store').send({ error: 'Sign in to Cynosure first.', loginRequired: true })
  })

  return guard
}
