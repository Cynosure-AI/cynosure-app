<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import { useRoute, useRouter } from 'vue-router'
import McpAddServerDialog from '../../components/settings/mcp/McpAddServerDialog.vue'
import McpBrowseTab from '../../components/settings/mcp/McpBrowseTab.vue'
import McpInstalledTab from '../../components/settings/mcp/McpInstalledTab.vue'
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
    <header class="page-header z-10 border-b border-theme-800/60 bg-theme-950/95 pt-5 backdrop-blur-sm sm:sticky sm:top-0 md:pt-6">
      <div class="mx-auto flex max-w-7xl flex-col gap-4 px-4 sm:flex-row sm:items-start sm:justify-between sm:px-6 lg:px-8">
        <div class="min-w-0">
          <h1 class="text-2xl font-bold text-theme-100">
            MCP Servers
          </h1>
          <p class="mt-1 text-sm leading-relaxed text-ink-muted">
            Connect apps and services that give your agents extra tools.
          </p>
        </div>
        <SplitButton
          class="h-10 self-start text-sm font-medium"
          primary-label="Add a server manually"
          menu-label="More ways to add a server"
          @primary="showAddDialog = true"
        >
          <Icon
            icon="lucide:plus"
            class="h-4 w-4"
          />
          Add server
          <template #menu="{ close }">
            <button
              type="button"
              role="menuitem"
              class="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-theme-800"
              @click="close(); activePanel = 'browse'"
            >
              <Icon
                icon="lucide:compass"
                class="mt-0.5 h-4 w-4 shrink-0 text-ink-secondary"
              />
              <span>
                <span class="block text-sm text-theme-100">From the directory</span>
                <span class="block text-xs text-ink-muted">Recommended and public registries</span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              class="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-theme-800"
              @click="close(); showAddDialog = true"
            >
              <Icon
                icon="lucide:terminal"
                class="mt-0.5 h-4 w-4 shrink-0 text-ink-secondary"
              />
              <span>
                <span class="block text-sm text-theme-100">Manually</span>
                <span class="block text-xs text-ink-muted">A local command or a server URL</span>
              </span>
            </button>
          </template>
        </SplitButton>
      </div>

      <div class="mx-auto mt-4 flex max-w-7xl flex-col gap-3 px-4 sm:flex-row sm:items-end sm:px-6 lg:px-8">
        <TabBar
          v-model="activePanel"
          :tabs="tabs"
          class="min-w-0 flex-1"
        />
        <label
          v-if="activePanel === 'installed' && servers.length"
          class="relative mb-3 w-full shrink-0 sm:mb-1.5 sm:w-64"
        >
          <span class="sr-only">Filter installed servers</span>
          <Icon
            icon="lucide:search"
            class="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
          />
          <input
            v-model="installedFilter"
            type="search"
            placeholder="Filter installed servers..."
            class="h-9 w-full rounded-lg border border-theme-700 bg-theme-950/70 pl-8 pr-3 text-sm text-theme-200 outline-none transition placeholder:text-ink-faint focus:border-accent-500/60 focus:ring-2 focus:ring-accent-500/10"
          >
        </label>
      </div>
    </header>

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
