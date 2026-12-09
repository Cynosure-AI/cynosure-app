import { onMounted, onUnmounted, readonly, ref, type Ref } from 'vue'
import { api } from '../api/client'
import type { McpServerInfo } from '../api/types'
import { useAgentStore } from '../stores/agent-runtime.store'

// Module-level refs so state is shared between all tab components
const servers = ref<McpServerInfo[]>([])
const loadingIds = ref<Set<string>>(new Set())
const actionError = ref<Record<string, string>>({})
const authInProgress = ref<string | null>(null)

export function useMcpServers() {
    const agentStore = useAgentStore()

    function isLoading(id: string): boolean {
        return loadingIds.value.has(id)
    }

    function setLoading(id: string, state: boolean): void {
        if (state) {
            loadingIds.value = new Set([...loadingIds.value, id])
        } else {
            const s = new Set(loadingIds.value)
            s.delete(id)
            loadingIds.value = s
        }
    }

    async function loadServers(): Promise<void> {
        servers.value = await api.mcp.listServers()
    }

    async function refreshAll(): Promise<void> {
        await loadServers()
        await agentStore.loadTools()
    }

    return {
        servers,
        loadingIds,
        actionError,
        authInProgress,
        isLoading,
        setLoading,
        loadServers,
        refreshAll,
    }
}

/**
 * Keep the shared server list current while a page that shows servers is open:
 * loads it, and refreshes when background OAuth completes or a server
 * disconnects, reconnects or changes its tools.
 */
export function useMcpLiveUpdates(): { ready: Readonly<Ref<boolean>> } {
    const { actionError, authInProgress, loadServers, refreshAll } = useMcpServers()
    const cleanups: (() => void)[] = []
    /** The list has been loaded once since the page opened. */
    const ready = ref(false)

    onMounted(() => {
        void loadServers().catch(() => undefined).finally(() => { ready.value = true })
        cleanups.push(
            api.mcp.onAuthComplete(async (data) => {
                if (authInProgress.value === data.serverId) authInProgress.value = null
                delete actionError.value[data.serverId]
                await refreshAll()
            }),
            api.mcp.onServerStatus(async (data) => {
                if (data.connected) delete actionError.value[data.serverId]
                await refreshAll()
            }),
        )
    })

    onUnmounted(() => {
        cleanups.splice(0).forEach((cleanup) => cleanup())
    })

    return { ready: readonly(ready) }
}
