<script setup lang="ts">
import { nextTick, onMounted, onUnmounted } from 'vue'
import { useProviderStore } from './stores/provider.store'
import { useChatStore } from './stores/chat.store'
import { useAgentStore, type HITLRequest } from './stores/agent-runtime.store'
import { useAgentDefinitionsStore } from './stores/agent-definitions.store'
import { useCynoStore } from './stores/cyno.store'
import { usePreferencesStore } from './stores/preferences.store'
import { api } from './api/client'
import { wsConnected } from './api/http'
import BaseButton from './components/shared/BaseButton.vue'
import IconButton from './components/shared/IconButton.vue'
import ArtifactChecker from './components/artifacts/ArtifactChecker.vue'
import AppSidebar from './components/layout/AppSidebar.vue'
import ConfirmDialog from './components/shared/ConfirmDialog.vue'
import ModalDialog from './components/shared/ModalDialog.vue'
import NotificationToastHost from './components/notifications/NotificationToastHost.vue'
import CommandPalette from './components/layout/CommandPalette.vue'
import ServerStartupErrorScreen from './components/status/ServerStartupErrorScreen.vue'
import WaterRippleField from './components/shared/WaterRippleField.vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import { computed, ref, watch } from 'vue'
import { useSidebar } from './composables/useSidebar'
import { useChatEvents } from './composables/useChatEvents'
import { dismissConfirm } from './composables/useConfirm'
import { isCommandPaletteShortcut, useCommandPalette } from './composables/useCommandPalette'
import { useServerStartupError } from './composables/useServerStartupError'
import { useFreshChat } from './composables/useFreshChat'
import { useHITLNotifications } from './composables/useHITLNotifications'

const providerStore = useProviderStore()
const chatStore = useChatStore()
const agentStore = useAgentStore()
const agentDefs = useAgentDefinitionsStore()
const cynoStore = useCynoStore()

// Initialize preferences early so theme is applied before first render
const preferencesStore = usePreferencesStore()

const { sidebarOpen, sidebarCollapsed, close: closeSidebar } = useSidebar()
const route = useRoute()
const router = useRouter()
// A question belongs to the page that asked it.
watch(() => route.path, dismissConfirm)
useHITLNotifications()
const isOnboardingRoute = computed(() => route.name === 'onboarding')
// The settings navigation has labels, so the sidebar is wide while it is there.
const sidebarNarrow = computed(() => sidebarCollapsed.value && route.name !== 'settings')
// The content panel is a drifting water surface the cursor trails through.
// Every theme shows it on a fresh chat and while the app is still connecting;
// themes with ambient water keep a fainter version behind the other pages too.
const { freshChat } = useFreshChat()
const showWaterField = computed(() =>
  !isOnboardingRoute.value && (preferencesStore.activeTheme.ambientWater || freshChat.value || !wsConnected.value))
// It stays quiet on a fresh chat and fainter still everywhere else.
const waterIntensity = computed(() => freshChat.value || !wsConnected.value ? 0.35 : 0.16)
const { toggle: toggleCommandPalette, close: closeCommandPalette } = useCommandPalette()
const { startupError, serverVersion } = useServerStartupError()

function onGlobalKeydown(event: KeyboardEvent): void {
  if (!isCommandPaletteShortcut(event) || isOnboardingRoute.value) return
  event.preventDefault()
  toggleCommandPalette()
}

watch(isOnboardingRoute, (onboarding) => {
  if (onboarding) closeCommandPalette()
})

type ElectronDesktopApi = {
  onNewChatRequested?: (listener: () => void) => () => void
}

const electron = (window as unknown as { electron?: ElectronDesktopApi }).electron

// Close mobile sidebar on route change
watch(() => route.path, () => closeSidebar())

const mcpAuthRequests = ref<{ serverId: string; serverName: string; authUrl: string }[]>([])
const mcpAuthOpened = ref<Set<string>>(new Set())
const mcpAuthReconnecting = ref<string | null>(null)

const cleanups: (() => void)[] = []
async function loadAllStores() {
  await preferencesStore.loadUserSettings()
  void preferencesStore.migrateLegacyChatRunSettings()
  await providerStore.loadProviders()
  await agentDefs.load()
  await cynoStore.load()
  await chatStore.loadMemoryFolders()
  await chatStore.loadConversations()
  chatStore.syncAgentBaseline()
  await agentStore.loadTools()
}

// Reload stores when server connection is (re)established
watch(wsConnected, (connected) => {
  if (connected) {
    void loadAllStores()
  }
})

function handleMcpAuth(data: { serverId: string; serverName: string; authUrl: string }) {
  if (!mcpAuthRequests.value.find(r => r.serverId === data.serverId)) {
    mcpAuthRequests.value.push(data)
  }
}

function dismissAuthRequest(serverId: string) {
  mcpAuthRequests.value = mcpAuthRequests.value.filter(r => r.serverId !== serverId)
  mcpAuthOpened.value.delete(serverId)
  mcpAuthReconnecting.value = null
}

function openAuthPage(serverId: string, authUrl: string) {
  window.open(authUrl, '_blank')
  mcpAuthOpened.value.add(serverId)
}

async function reconnectAfterAuth(serverId: string) {
  mcpAuthReconnecting.value = serverId
  try {
    await api.mcp.reconnectServer(serverId)
    dismissAuthRequest(serverId)
    agentStore.loadTools()
  } catch {
    mcpAuthReconnecting.value = null
  }
}

function handleMcpAuthComplete(data: { serverId: string; serverName: string; toolCount: number }) {
  // Auto-dismiss any auth modal for this server and refresh tools
  dismissAuthRequest(data.serverId)
  agentStore.loadTools()
}

function isHITLRequestPayload(data: unknown): data is HITLRequest {
  const d = data as Partial<HITLRequest> | null
  return Boolean(d && typeof d.taskId === 'string' && Array.isArray(d.toolCalls))
}

onMounted(async () => {
  loadAllStores()
  document.addEventListener('keydown', onGlobalKeydown)
  cleanups.push(() => document.removeEventListener('keydown', onGlobalKeydown))
  cleanups.push(useChatEvents())

  if (electron?.onNewChatRequested) {
    cleanups.push(electron.onNewChatRequested(async () => {
      await chatStore.startNewChat()
      await router.push({ name: 'triggers-chat' })
      await nextTick()
      document.querySelector<HTMLTextAreaElement>('.chat-input-bar textarea')?.focus()
    }))
  }

  // Set up WebSocket event listeners
  cleanups.push(
    api.chat.onRunStateChanged((data) => {
      void chatStore.handleRunStateChanged(data)
    }),
    // Agent event listeners
    api.agent.onToolsChanged(() => {
      void agentStore.loadTools().catch(console.error)
    }),
    api.agent.onHITLRequest((data) => {
      if (isHITLRequestPayload(data)) agentStore.handleHITLRequest(data)
    }),
    api.agent.onHITLResolved((data) => {
      const payload = data as { taskId?: string; conversationId?: string } | null
      agentStore.dismissHITLByTaskId(payload?.taskId)
      agentStore.dismissHITLByConversation(payload?.conversationId)
    }),
    api.agent.onPlanningStateUpdated((data) => {
      agentStore.handlePlanningStateUpdated(data)
    }),
    api.mcp.onAuthNeeded(handleMcpAuth),
    api.mcp.onAuthComplete(handleMcpAuthComplete)
  )
})

onUnmounted(() => {
  cleanups.forEach((fn) => fn())
})
</script>

<template>
  <ServerStartupErrorScreen
    v-if="startupError"
    :error="startupError"
    :server-version="serverVersion"
  />
  <div
    v-else
    class="app-shell flex h-screen bg-theme-950 text-theme-100 antialiased selection:bg-accent-500/30 selection:text-accent-fg"
  >
    <!-- Mobile sidebar backdrop -->
    <Transition
      v-if="!isOnboardingRoute"
      enter-active-class="transition-opacity duration-200"
      enter-from-class="opacity-0"
      enter-to-class="opacity-100"
      leave-active-class="transition-opacity duration-150"
      leave-from-class="opacity-100"
      leave-to-class="opacity-0"
    >
      <div
        v-if="sidebarOpen"
        class="fixed inset-0 z-drawer bg-black/60 md:hidden"
        aria-hidden="true"
        @click="closeSidebar"
      />
    </Transition>

    <!-- Sidebar: always visible on md+, slide-in overlay on mobile -->
    <div
      v-if="!isOnboardingRoute"
      id="primary-navigation"
      class="fixed inset-y-0 left-0 z-drawer w-72 transition-all duration-200 md:static md:translate-x-0"
      :class="[
        sidebarOpen ? 'translate-x-0' : '-translate-x-full',
        sidebarNarrow ? 'md:w-16' : ''
      ]"
    >
      <AppSidebar />
    </div>

    <div
      class="flex flex-col flex-1 min-w-0 "
      :class="isOnboardingRoute ? '' : 'p-2 pl-0 md:pl-2'"
    >
      <!-- Mobile header with hamburger -->
      <div
        v-if="!isOnboardingRoute"
        class="flex items-center gap-1 px-1 py-0.5 md:hidden"
      >
        <IconButton
          icon="lucide:menu"
          size="xl"
          label="Open navigation"
          aria-controls="primary-navigation"
          :aria-expanded="sidebarOpen"
          @click="sidebarOpen = !sidebarOpen"
        />
        <span class="text-sm font-semibold text-theme-200">Cynosure</span>
      </div>
      <main
        class="flex-1 overflow-hidden relative flex flex-col"
        :class="isOnboardingRoute
          ? 'bg-theme-950'
          : 'app-content bg-theme-900 ring-1 ring-black/5 dark:ring-white/10 rounded-xl shadow-2xl ml-2 md:ml-0'"
      >
        <Transition
          enter-active-class="transition-opacity duration-700 ease-out"
          enter-from-class="opacity-0"
          leave-active-class="transition-opacity duration-500 ease-in"
          leave-to-class="opacity-0"
        >
          <!-- Keyed by theme so a theme switch crossfades to a field in the new accent. -->
          <WaterRippleField
            v-if="showWaterField"
            :key="preferencesStore.theme"
            :intensity="waterIntensity"
            :drift="freshChat ? 1 : 0"
            class="absolute inset-0 -z-1"
          />
        </Transition>
        <RouterView />
      </main>
    </div>

    <!-- MCP Auth Requests Modal -->
    <NotificationToastHost />
    <ConfirmDialog />
    <ArtifactChecker />
    <CommandPalette v-if="!isOnboardingRoute" />

    <ModalDialog
      :show="mcpAuthRequests.length > 0"
      title="Authentication Required"
      icon="lucide:shield-alert"
      icon-color="accent"
      @close="dismissAuthRequest(mcpAuthRequests[0]?.serverId)"
    >
      <p class="text-ink-secondary leading-relaxed">
        The MCP server <strong class="text-theme-200">{{ mcpAuthRequests[0]?.serverName }}</strong> requires external authorization before it can connect. Please click the unblock link below.
      </p>
      <template #actions>
        <a
          v-if="!mcpAuthOpened.has(mcpAuthRequests[0]?.serverId)"
          :href="mcpAuthRequests[0]?.authUrl"
          target="_blank"
          class="w-full px-4 py-3 accent-action bg-accent-600 hover:bg-accent-500 text-accent-on rounded-xl text-center font-medium transition-colors shadow-lg shadow-accent-500/20"
          @click.prevent="openAuthPage(mcpAuthRequests[0]?.serverId, mcpAuthRequests[0]?.authUrl)"
        >
          Open Authorization Page
        </a>
        <BaseButton
          v-if="mcpAuthOpened.has(mcpAuthRequests[0]?.serverId)"
          variant="primary"
          size="lg"
          class="w-full"
          :disabled="mcpAuthReconnecting === mcpAuthRequests[0]?.serverId"
          @click="reconnectAfterAuth(mcpAuthRequests[0]?.serverId)"
        >
          {{ mcpAuthReconnecting === mcpAuthRequests[0]?.serverId ? 'Connecting...' : 'I\'ve Authorized — Reconnect' }}
        </BaseButton>
        <BaseButton
          size="lg"
          class="w-full"
          @click="dismissAuthRequest(mcpAuthRequests[0]?.serverId)"
        >
          Dismiss
        </BaseButton>
      </template>
    </ModalDialog>
  </div>
</template>
