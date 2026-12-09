import { api } from '../../../api/client'
import type { McpServerInfo } from '../../../api/types'
import { useMcpServers } from '../../../composables/useMcpServers'

/** Connection actions shared by the server list and a server's own page. */
export function useMcpServerActions() {
  const { actionError, authInProgress, isLoading, setLoading, refreshAll } = useMcpServers()

  async function run(id: string, action: () => Promise<{ error?: string; authRequired?: boolean }>): Promise<void> {
    if (isLoading(id)) return
    setLoading(id, true)
    try {
      const result = await action()
      if (result.error && !result.authRequired) actionError.value[id] = result.error
      else delete actionError.value[id]
      await refreshAll()
    } catch (error) {
      actionError.value[id] = error instanceof Error ? error.message : 'The server could not be updated'
    } finally {
      setLoading(id, false)
    }
  }

  const toggleServer = (id: string) => run(id, () => api.mcp.toggleServer(id))
  const reconnectServer = (id: string) => run(id, () => api.mcp.reconnectServer(id))
  /** Clear cached OAuth tokens and sign in again. */
  const reauthServer = (id: string) => run(id, () => api.mcp.reauthServer(id))

  /** Open the provider's sign-in page; the server reconnects once it reports back. */
  function startAuth(server: McpServerInfo): void {
    if (!server.pendingAuthUrl) return
    window.open(server.pendingAuthUrl, '_blank')
    authInProgress.value = server.id
  }

  /** After signing in elsewhere, connect again. */
  async function finishAuth(id: string): Promise<void> {
    authInProgress.value = null
    await reconnectServer(id)
  }

  async function removeServer(id: string): Promise<void> {
    await api.mcp.removeServer(id)
    delete actionError.value[id]
    await refreshAll()
  }

  return { toggleServer, reconnectServer, reauthServer, startAuth, finishAuth, removeServer }
}
