import type { McpServerInfo } from '../../../api/types'
import { formFromServer, isRemoteServer, type McpTransport } from './mcp-server-form'

export type McpStatusTone = 'success' | 'warning' | 'danger' | 'muted'

export interface McpServerStatus {
  label: string
  tone: McpStatusTone
}

/** One status for lists, badges and the detail page, so they always agree. */
export function serverStatus(server: Pick<McpServerInfo, 'connected' | 'enabled' | 'pendingAuthUrl'>): McpServerStatus {
  if (!server.enabled) return { label: 'Disabled', tone: 'muted' }
  if (server.connected) return { label: 'Connected', tone: 'success' }
  if (server.pendingAuthUrl) return { label: 'Sign-in required', tone: 'warning' }
  return { label: 'Disconnected', tone: 'danger' }
}

export const STATUS_DOT_CLASS: Record<McpStatusTone, string> = {
  success: 'bg-status-success',
  warning: 'bg-status-warning',
  danger: 'bg-status-danger',
  muted: 'bg-theme-500',
}

export const STATUS_TEXT_CLASS: Record<McpStatusTone, string> = {
  success: 'text-status-success',
  warning: 'text-status-warning',
  danger: 'text-status-danger',
  muted: 'text-ink-muted',
}

/** Name the server reports or was installed under, before any rename. */
export function originalServerName(server: McpServerInfo): string {
  return server.originalName || server.serverInfo?.title || server.name || 'Server name'
}

export function displayServerName(server: McpServerInfo): string {
  return server.name || server.serverInfo?.title || originalServerName(server)
}

export function serverDescription(server: McpServerInfo): string {
  return server.description || server.serverInfo?.description || ''
}

export function serverTransport(server: McpServerInfo): McpTransport {
  return formFromServer(server).transport
}

export const TRANSPORT_LABEL: Record<McpTransport, string> = {
  stdio: 'Local',
  http: 'Remote',
  sse: 'Remote (SSE)',
}

/** URL of a remote server, or the command line of a local one. */
export function serverEndpoint(server: McpServerInfo): string {
  if (isRemoteServer(server)) return formFromServer(server).url
  return [server.command, ...server.args].join(' ')
}

/** Where the server came from, in words. */
export function originLabel(origin: string | undefined): string {
  if (!origin) return 'Added manually'
  if (origin === 'remote') return 'Added manually'
  if (origin === 'smithery.ai') return 'Smithery'
  if (origin === 'npm') return 'npm'
  if (origin === 'pypi') return 'PyPI'
  if (origin === 'mcp-official') return 'MCP Registry'
  const [registry] = origin.split(':')
  if (registry === 'recommended') return 'Recommended'
  if (registry === 'official') return 'MCP Registry'
  if (registry === 'smithery') return 'Smithery'
  return origin
}

/** Required environment variables that have no value yet. */
export function missingRequiredEnv(server: McpServerInfo): string[] {
  return (server.envHints ?? []).filter(hint => hint.required && !server.env[hint.name]).map(hint => hint.name)
}

/** Servers using OAuth can have their cached tokens cleared. */
export function supportsReauth(server: McpServerInfo): boolean {
  return isRemoteServer(server) || server.origin === 'smithery.ai' || server.args.includes('mcp-remote')
}

export function matchesServerFilter(server: McpServerInfo, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase()
  if (!query) return true
  return server.name.toLowerCase().includes(query)
    || originalServerName(server).toLowerCase().includes(query)
    || server.description.toLowerCase().includes(query)
    || server.command.toLowerCase().includes(query)
    || server.args.some(argument => argument.toLowerCase().includes(query))
}
