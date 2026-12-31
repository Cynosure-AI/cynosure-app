import { isIP } from 'node:net'
import fastifyCors from '@fastify/cors'
import type { FastifyInstance } from 'fastify'
import { ARTIFACT_RUNTIME_ROUTE } from './core/artifacts/artifact-runtime.js'
import { WEB_FETCH_USER_AGENT } from './core/tools/builtin/web-fetch-agent.js'

/** Page origin of the packaged desktop app. Websites cannot use the app: scheme. */
const DESKTOP_ORIGIN = 'app://cynosure'

interface RequestGuardOptions {
  listenHost: string
  allowedOrigins: string[]
  /** Whether a `host[:port]` is this server's own private address in the user's Tailscale network. */
  isRemoteHost?: (host: string) => Promise<boolean>
  isLoginRequired?: () => boolean
}

/** Parse CYNOSURE_ALLOWED_ORIGINS, a comma-separated list such as `https://pi.example.ts.net`. */
export function parseAllowedOrigins(value: string | undefined): string[] {
  return (value ?? '').split(',').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const url = parseUrl(entry)
    if (!url || !/^https?:$/.test(url.protocol) || url.pathname !== '/' || url.search || url.hash || url.username) {
      throw new Error(`Invalid CYNOSURE_ALLOWED_ORIGINS entry '${entry}'. Expected an address such as https://cynosure.example.com.`)
    }
    return url.origin
  })
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '[::1]' || /^127\./.test(hostname) && isIP(hostname) === 4
}

/**
 * Keep websites from using the server through the visitor's browser. Reaching the
 * API or WebSocket is enough to run shell commands, and the login is optional.
 *
 * CORS alone only hides responses: form posts and WebSocket connections still
 * go through. Both are refused here unless they come from a trusted page. The Host
 * check stops DNS rebinding, where a website points its own name at this server
 * to look same-origin; IP addresses cannot be abused that way.
 *
 * Artifacts run in sandboxed pages of this server, which send the origin `null`.
 * They may load their packages, and nothing else: their policy allows scripts
 * from this server, so scripts from any other API route are refused.
 *
 * The assistant's web_fetch runs without approval, so it is refused as well: a
 * website could make it read the API keys and pass them on. This also covers
 * redirects and other names or proxies that lead here.
 *
 * Requests without an Origin (navigation, CLI tools) pass: the login is separate,
 * in login-guard.ts.
 */
export async function registerRequestGuard(app: FastifyInstance, options: RequestGuardOptions): Promise<void> {
  const allowedOrigins = new Set([DESKTOP_ORIGIN, ...options.allowedOrigins])
  const allowedHosts = new Set(options.allowedOrigins.map((origin) => new URL(origin).host))
  const listenHost = options.listenHost.toLowerCase()

  const isTrustedHost = (host: URL): boolean =>
    isLoopback(host.hostname)
    || isIP(host.hostname.replace(/^\[|\]$/g, '')) !== 0
    || host.hostname === listenHost
    || allowedHosts.has(host.host)

  const isTrustedOrigin = (origin: string, host: URL | null): boolean => {
    if (allowedOrigins.has(origin)) return true
    const url = parseUrl(origin)
    if (!url || !/^https?:$/.test(url.protocol)) return false
    return isLoopback(url.hostname) || url.host === host?.host
  }

  app.addHook('onRequest', async (request, reply) => {
    const { host: hostHeader, origin } = request.headers
    const host = hostHeader ? parseUrl(`http://${hostHeader}`) : null

    // Tailscale sets this header on requests from the public internet, whose Host can be anything.
    if (request.headers['tailscale-funnel-request'] && !options.isLoginRequired?.()) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'Cynosure accepts requests from the public internet only after a login password is set under Settings → Remote Access.',
      })
    }
    if (hostHeader && !(host && (isTrustedHost(host) || await options.isRemoteHost?.(host.host)))) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: `Cynosure does not accept requests for '${hostHeader}'. To use this address, add its full origin (for example https://${hostHeader}) to CYNOSURE_ALLOWED_ORIGINS and restart the server.`,
      })
    }
    if (request.headers['user-agent'] === WEB_FETCH_USER_AGENT) {
      return reply.code(403).send({ error: 'Forbidden', message: 'web_fetch cannot open Cynosure itself.' })
    }
    const isArtifactPackage = request.routeOptions.url === ARTIFACT_RUNTIME_ROUTE
    if (!isArtifactPackage && request.headers['sec-fetch-dest'] === 'script' && request.url.startsWith('/api/')) {
      return reply.code(403).send({ error: 'Forbidden', message: 'API responses cannot be loaded as scripts.' })
    }
    if (origin && !isArtifactPackage && !isTrustedOrigin(origin, host)) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: `Cynosure does not accept requests from '${origin}'. If you trust this page, add its origin to CYNOSURE_ALLOWED_ORIGINS and restart the server.`,
      })
    }
  })

  // Only trusted origins get past the hook above, so reflecting them is safe.
  await app.register(fastifyCors, { origin: true, methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] })
}
