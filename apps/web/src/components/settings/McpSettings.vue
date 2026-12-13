<script setup lang="ts">
import { computed, ref } from 'vue'
import { Icon } from '@iconify/vue'
import { useRoute, useRouter } from 'vue-router'
import McpAddServerDialog from './mcp/McpAddServerDialog.vue'
import McpBrowseTab from './mcp/McpBrowseTab.vue'
import McpInstalledTab from './mcp/McpInstalledTab.vue'
import McpServerDetail from './mcp/McpServerDetail.vue'
import TextField from '../shared/TextField.vue'
import MenuItem from '../shared/MenuItem.vue'
import SplitButton from '../shared/SplitButton.vue'
import TabBar, { type TabDef } from '../shared/TabBar.vue'
import { useMcpLiveUpdates, useMcpServers } from '../../composables/useMcpServers'

type McpPanel = 'installed' | 'browse'

/** MCP servers in Settings. `?server=` opens one of them and `?panel=browse` the directory. */
const emit = defineEmits<{ 'dirty-change': [dirty: boolean] }>()

const { servers } = useMcpServers()
const { ready } = useMcpLiveUpdates()
const route = useRoute()
const router = useRouter()
const installedFilter = ref('')
const showAddDialog = ref(false)

const serverId = computed(() => typeof route.query.server === 'string' ? route.query.server : '')
const activePanel = computed<McpPanel>({
  get: () => route.query.panel === 'browse' ? 'browse' : 'installed',
  set: (panel) => {
    void router.replace({ query: { ...route.query, panel: panel === 'browse' ? panel : undefined } })
  },
})

const tabs = computed<TabDef<McpPanel>[]>(() => [
  { value: 'installed', label: 'Installed', icon: 'lucide:plug', badge: servers.value.length || undefined },
  { value: 'browse', label: 'Discover', icon: 'lucide:compass' },
])

function openServer(id: string): void {
  void router.push({ name: 'settings-mcp-server', params: { id } })
}
</script>

<template>
  <McpServerDetail
    v-if="serverId"
    :server-id="serverId"
    :ready="ready"
    @dirty-change="emit('dirty-change', $event)"
    @close="router.push({ name: 'settings-mcp' })"
  />

  <div v-else>
    <div class="mb-5 flex flex-wrap-reverse items-end gap-x-4 gap-y-3 border-b border-theme-800">
      <div class="min-w-60 flex-1 [&>[role=tablist]]:border-b-0">
        <TabBar
          v-model="activePanel"
          :tabs="tabs"
        />
      </div>
      <div class="flex w-full items-center gap-2 sm:w-auto sm:pb-2">
        <TextField
          v-if="activePanel === 'installed' && servers.length"
          v-model="installedFilter"
          type="search"
          placeholder="Filter servers…"
          aria-label="Filter installed servers"
          class="flex-1 sm:w-52 sm:flex-initial"
        />
        <SplitButton
          class="h-9 text-sm font-medium"
          primary-label="Add a server manually"
          menu-label="More ways to add a server"
          @primary="showAddDialog = true"
        >
          <Icon
            icon="lucide:plus"
            class="h-4 w-4"
          />
          Add server
          <template #menu>
            <MenuItem
              icon="lucide:compass"
              description="Recommended and public registries"
              @select="activePanel = 'browse'"
            >
              From the directory
            </MenuItem>
            <MenuItem
              icon="lucide:terminal"
              description="A local command or a server URL"
              @select="showAddDialog = true"
            >
              Manually
            </MenuItem>
          </template>
        </SplitButton>
      </div>
    </div>

    <McpBrowseTab
      v-if="activePanel === 'browse'"
      @go-to-installed="activePanel = 'installed'"
    />
    <McpInstalledTab
      v-else
      :filter="installedFilter"
      @go-to-browse="activePanel = 'browse'"
      @add-server="showAddDialog = true"
    />

    <McpAddServerDialog
      :show="showAddDialog"
      @close="showAddDialog = false"
      @added="openServer"
    />
  </div>
</template>
