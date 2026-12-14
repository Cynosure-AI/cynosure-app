<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '../../api/client'
import { useAppUpdater } from '../../composables/useAppUpdater'
import Menu from '../shared/Menu.vue'
import MenuItem from '../shared/MenuItem.vue'
import MenuLabel from '../shared/MenuLabel.vue'
import MenuSeparator from '../shared/MenuSeparator.vue'

const props = withDefaults(defineProps<{
  show: boolean
  anchorEl?: HTMLElement | null
  activeWorkCount?: number
  hasAwaitingApproval?: boolean
}>(), {
  anchorEl: null,
  activeWorkCount: 0,
  hasAwaitingApproval: false,
})

const emit = defineEmits<{ close: [] }>()
const router = useRouter()
const appVersion = ref<string | null>(null)
const { state: updateState, progressPercent, download, install } = useAppUpdater()
const electron = (window as unknown as { electron?: { quitApp?: () => Promise<void> } }).electron
const isElectron = typeof electron?.quitApp === 'function'

const setupLinks = [
  { path: '/settings', label: 'Settings', icon: 'lucide:settings' },
  { path: '/settings/mcp', label: 'MCP Servers', icon: 'lucide:plug' },
  { path: '/settings/tools', label: 'Tools', icon: 'lucide:shield-check' },
]

async function fetchVersion() {
  try {
    appVersion.value = (await api.system.health()).version
  } catch { /* non-critical */ }
}

function quitApp(): void {
  void electron?.quitApp?.()
}

watch(() => props.show, (show) => {
  if (show && !appVersion.value) void fetchVersion()
})
</script>

<template>
  <Menu
    :open="show"
    :anchor="anchorEl"
    label="Workspace and configuration"
    placement="above"
    class="w-76 max-w-[calc(100vw-1rem)]"
    @close="emit('close')"
  >
    <MenuItem
      icon="lucide:list-tree"
      @select="router.push('/activity')"
    >
      Activity
      <template #trailing>
        <span
          v-if="activeWorkCount"
          class="flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[11px] font-bold"
          :class="hasAwaitingApproval ? 'bg-status-warning text-theme-950' : 'bg-accent-600 text-accent-on'"
        >
          {{ activeWorkCount > 9 ? '9+' : activeWorkCount }}
        </span>
      </template>
    </MenuItem>
    <MenuItem
      icon="lucide:bar-chart-3"
      @select="router.push('/usage')"
    >
      Usage
    </MenuItem>
    <MenuSeparator />
    <MenuItem
      v-for="link in setupLinks"
      :key="link.path"
      :icon="link.icon"
      @select="router.push(link.path)"
    >
      {{ link.label }}
    </MenuItem>
    <MenuItem
      v-if="isElectron"
      icon="lucide:power"
      @select="quitApp"
    >
      Quit
    </MenuItem>
    <template v-if="['available', 'downloading', 'downloaded'].includes(updateState.status)">
      <MenuSeparator />
      <MenuItem
        :icon="updateState.status === 'downloaded' ? 'lucide:badge-check' : updateState.status === 'downloading' ? 'lucide:loader-circle' : 'lucide:download'"
        :description="`Version ${updateState.availableVersion}`"
        :disabled="updateState.status === 'downloading'"
        keep-open
        @select="updateState.status === 'downloaded' ? install() : download()"
      >
        {{ updateState.status === 'downloaded' ? 'Install and restart' : updateState.status === 'downloading' ? `Downloading update… ${progressPercent}%` : 'Update available' }}
      </MenuItem>
    </template>
    <MenuSeparator />
    <MenuLabel>
      Cynosure <span v-if="updateState.currentVersion || appVersion">v{{ updateState.currentVersion || appVersion }}</span>
    </MenuLabel>
  </Menu>
</template>
