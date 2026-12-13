<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import { useRoute, useRouter } from 'vue-router'
import McpAddServerDialog from '../../components/settings/mcp/McpAddServerDialog.vue'
import McpBrowseTab from '../../components/settings/mcp/McpBrowseTab.vue'
import McpInstalledTab from '../../components/settings/mcp/McpInstalledTab.vue'
import TextField from '../../components/shared/TextField.vue'
import PageHeader from '../../components/shared/PageHeader.vue'
import MenuItem from '../../components/shared/MenuItem.vue'
import SplitButton from '../../components/shared/SplitButton.vue'
import TabBar, { type TabDef } from '../../components/shared/TabBar.vue'
import { useMcpLiveUpdates, useMcpServers } from '../../composables/useMcpServers'

type McpPanel = 'installed' | 'browse'

const { servers } = useMcpServers()
useMcpLiveUpdates()
const route = useRoute()
const router = useRouter()
const activePanel = ref<McpPanel>(route.query.panel === 'browse' ? 'browse' : 'installed')
const installedFilter = ref('')
const showAddDialog = ref(false)

// The global search palette links here with ?filter=<server name>.
watch(() => route.query.filter, (filter) => {
  if (typeof filter !== 'string') return
  activePanel.value = 'installed'
  installedFilter.value = filter
}, { immediate: true })
watch(() => route.query.panel, (panel) => {
  if (panel === 'browse' || panel === 'installed') activePanel.value = panel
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
  <div class="h-full overflow-y-auto">
    <PageHeader
      title="MCP Servers"
      description="Connect apps and services that give your agents extra tools."
    >
      <template #actions>
        <TextField
          v-if="activePanel === 'installed' && servers.length"
          v-model="installedFilter"
          type="search"
          placeholder="Filter installed servers…"
          aria-label="Filter installed servers"
          class="flex-1 sm:w-72 sm:flex-initial"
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
      </template>
      <template #tabs>
        <TabBar
          v-model="activePanel"
          :tabs="tabs"
        />
      </template>
    </PageHeader>

    <div class="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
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
    </div>

    <McpAddServerDialog
      :show="showAddDialog"
      @close="showAddDialog = false"
      @added="openServer"
    />
  </div>
</template>
