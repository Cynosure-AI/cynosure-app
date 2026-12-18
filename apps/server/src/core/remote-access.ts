import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { userInfo } from 'node:os'
import type { RemoteAccessProblem, RemoteAccessStatus } from '@shared/types'

const HTTPS_PORT = 443
const COMMAND_TIMEOUT_MS = 20_000
/** How long a trusted address stays trusted before Tailscale is asked again. */
const TRUSTED_TTL_MS = 60_000
/** Shortest time between two lookups caused by requests for an unknown address. */
const UNKNOWN_TTL_MS = 5_000

/** Where the installers put the command when it is not on the PATH of a desktop app. */
const INSTALL_PATHS: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ['/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'],
  win32: ['C:\\Program Files\\Tailscale\\tailscale.exe'],
}

export interface TailscaleResult {
  ok: boolean
  /** The command does not exist on this computer. */
  missing?: boolean
  stdout: string
  stderr: string
}

export type RunTailscale = (args: string[]) => Promise<TailscaleResult>

/** The parts used of `tailscale serve status --json`. */
interface ServeConfig {
  TCP?: Record<string, { HTTPS?: boolean }>
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>
  AllowFunnel?: Record<string, boolean>
}

interface Reading {
  status: RemoteAccessStatus
  name?: string
  serve?: ServeConfig
  /** HTTPS port that forwards to this server. */
  httpsPort?: number
  /** `host[:port]` that requests may use. */
  trustedHost: string | null
}

export interface RemoteAccess {
  status(): Promise<RemoteAccessStatus>
  setEnabled(enabled: boolean): Promise<RemoteAccessStatus>
  /** Whether Tailscale forwards this `host[:port]` to this server. A public one counts only with a login. */
  isRemoteHost(host: string): Promise<boolean>
}

/** Printed, followed by waiting for the user, when the tailnet has HTTPS or Serve turned off. */
const ENABLE_LINK = /https:\/\/login\.tailscale\.com\/\S+(?=\s)/

function runTailscale(args: string[]): Promise<TailscaleResult> {
  const command = INSTALL_PATHS[process.platform]?.find((path) => existsSync(path)) ?? 'tailscale'
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // On macOS the command is the app itself, which may open its window when not run from a terminal.
      env: { ...process.env, TAILSCALE_BE_CLI: '1' },
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill(), COMMAND_TIMEOUT_MS)
    const stopAtLink = () => {
      if (args.includes('--bg') && ENABLE_LINK.test(`${stdout}\n${stderr}`)) child.kill()
    }
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; stopAtLink() })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; stopAtLink() })
    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      resolve({ ok: false, missing: error.code === 'ENOENT', stdout, stderr: stderr || error.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ ok: code === 0, stdout, stderr })
    })
  })
}

function parseJson<T>(result: TailscaleResult): T | null {
  if (!result.ok) return null
  try {
    return JSON.parse(result.stdout) as T
  } catch {
    return null
  }
}

function forwardsTo(proxy: string | undefined, port: number): boolean {
  if (!proxy || !URL.canParse(proxy)) return false
  const url = new URL(proxy)
  return ['127.0.0.1', 'localhost'].includes(url.hostname) && Number(url.port) === port && url.pathname === '/'
}

/** Turn what `tailscale serve` printed into the one thing the user has to do. */
function describeFailure(result: TailscaleResult): RemoteAccessProblem {
  const output = `${result.stdout}\n${result.stderr}\n`
  const link = output.match(ENABLE_LINK)?.[0]
  if (link) {
    return { message: 'Tailscale needs your permission once to offer secure addresses (HTTPS) in your network. Allow it on this page, then turn the switch on again.', link }
  }
  if (/access denied|--operator/i.test(output)) {
    return process.platform === 'linux'
      ? { message: 'Cynosure may not change Tailscale yet. Run this once in a terminal, then try again.', command: `sudo tailscale set --operator=${userInfo().username}` }
      : { message: 'Tailscale did not allow Cynosure to change its settings.' }
  }
  return { message: `Tailscale reported: ${output.trim() || 'no answer in time'}` }
}

/**
 * Makes this server reachable from the user's other devices with Tailscale Serve.
 * Tailscale keeps the forwarding itself, across restarts, so its configuration is
 * the only record of whether remote access is on.
 */
export function createRemoteAccess(serverPort: number, isLoginRequired: () => boolean, run: RunTailscale = runTailscale): RemoteAccess {
  const off = { enabled: false, url: null, public: false, port: serverPort }
  const unavailable = (problem: RemoteAccessProblem): Reading => ({ status: { ...off, available: false, problem }, trustedHost: null })
  let trustedHost: string | null = null
  let isPublic = false
  let checkedAt = -Infinity
  let lookup: Promise<Reading> | null = null

  async function readTailscale(): Promise<Reading> {
    const state = await run(['status', '--json', '--peers=false'])
    if (state.missing) {
      return unavailable({ message: 'Tailscale is not installed on this computer.', link: 'https://tailscale.com/download' })
    }
    const node = parseJson<{ BackendState?: string; Self?: { DNSName?: string } }>(state)
    if (!node) return unavailable({ message: 'Tailscale is not running on this computer.' })
    const name = node.Self?.DNSName?.replace(/\.$/, '').toLowerCase()
    if (node.BackendState !== 'Running' || !name) {
      return unavailable({ message: 'Tailscale is not connected. Open it on this computer and sign in.' })
    }

    const serve = parseJson<ServeConfig | null>(await run(['serve', 'status', '--json'])) ?? {}
    const port = Object.keys(serve.TCP ?? {}).map(Number).find((candidate) =>
      serve.TCP?.[candidate]?.HTTPS && forwardsTo(serve.Web?.[`${name}:${candidate}`]?.Handlers?.['/']?.Proxy, serverPort))
    if (port === undefined) {
      return { status: { ...off, available: true, problem: null }, name, serve, trustedHost: null }
    }

    const host = port === HTTPS_PORT ? name : `${name}:${port}`
    const funnel = serve.AllowFunnel?.[`${name}:${port}`] === true
    return {
      status: {
        available: true,
        enabled: true,
        url: `https://${host}`,
        public: funnel,
        port: serverPort,
        problem: funnel && !isLoginRequired()
          ? { message: 'Tailscale Funnel makes this address public. Cynosure refuses all connections through it until you set a login password.' }
          : null,
      },
      name,
      serve,
      httpsPort: port,
      trustedHost: host,
    }
  }

  async function refresh(): Promise<Reading> {
    const reading = await readTailscale()
    trustedHost = reading.trustedHost
    isPublic = reading.status.public
    checkedAt = Date.now()
    return reading
  }

  async function enable(): Promise<RemoteAccessStatus> {
    const { status, name, serve } = await refresh()
    if (!status.available || status.enabled) return status

    // Never replace something else the user shares at this address.
    const address = `${name}:${HTTPS_PORT}`
    const tcp = serve?.TCP?.[HTTPS_PORT]
    if (serve?.Web?.[address]?.Handlers?.['/'] || serve?.AllowFunnel?.[address] || (tcp && !tcp.HTTPS)) {
      return {
        ...status,
        problem: {
          message: `Tailscale already uses https://${name} for something else. Remove that first if you no longer need it.`,
          command: `tailscale serve --https=${HTTPS_PORT} off`,
        },
      }
    }

    const result = await run(['serve', '--bg', `--https=${HTTPS_PORT}`, `http://127.0.0.1:${serverPort}`])
    const after = (await refresh()).status
    return after.enabled || !after.available ? after : { ...after, problem: describeFailure(result) }
  }

  async function disable(): Promise<RemoteAccessStatus> {
    const { status, httpsPort } = await refresh()
    if (httpsPort === undefined) return status

    const result = await run([status.public ? 'funnel' : 'serve', `--https=${httpsPort}`, '--set-path=/', 'off'])
    const after = (await refresh()).status
    return after.enabled ? { ...after, problem: describeFailure(result) } : after
  }

  return {
    status: async () => (await refresh()).status,
    setEnabled: (enabled) => enabled ? enable() : disable(),
    async isRemoteHost(host) {
      if (!/\.ts\.net(:\d+)?$/.test(host)) return false
      // Looked up when needed: Tailscale may connect, or be changed, long after startup.
      if (Date.now() - checkedAt > (host === trustedHost ? TRUSTED_TTL_MS : UNKNOWN_TTL_MS)) {
        lookup ??= refresh().finally(() => { lookup = null })
        await lookup
      }
      return host === trustedHost && (!isPublic || isLoginRequired())
    },
  }
}
