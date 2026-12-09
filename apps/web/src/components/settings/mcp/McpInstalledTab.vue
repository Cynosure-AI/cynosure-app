<script setup lang="ts">
import { computed } from 'vue'
import { Icon } from '@iconify/vue'
import type { McpServerInfo } from '../../../api/types'
import { useMcpServers } from '../../../composables/useMcpServers'
import ToggleSwitch from '../../shared/ToggleSwitch.vue'
import McpServerIcon from './McpServerIcon.vue'
import {
  STATUS_TEXT_CLASS,
  TRANSPORT_LABEL,
  displayServerName,
  matchesServerFilter,
  missingRequiredEnv,
  serverDescription,
  serverStatus,
  serverTransport,
} from './mcp-server-display'
import { useMcpServerActions } from './useMcpServerActions'

/** Installed servers as cards; each opens the server's own settings page. */
const props = defineProps<{
  filter?: string
}>()

const emit = defineEmits<{
  goToBrowse: []
  addServer: []
}>()

const { servers, actionError, authInProgress, isLoading } = useMcpServers()
const { toggleServer, reconnectServer, startAuth, finishAuth } = useMcpServerActions()

/** Enabled servers first, then by name. */
const visibleServers = computed(() => servers.value
  .filter(server => matchesServerFilter(server, props.filter ?? ''))
  .sort((a, b) => Number(b.enabled) - Number(a.enabled) || displayServerName(a).localeCompare(displayServerName(b))))

const connectedCount = computed(() => servers.value.filter(server => server.connected).length)
const attentionCount = computed(() => servers.value.filter(server => server.enabled && !server.connected).length)

function quickAction(server: McpServerInfo): { label: string; run: () => void; primary: boolean } | null {
  if (!server.enabled || server.connected) return null
  if (server.pendingAuthUrl && authInProgress.value !== server.id) return { label: 'Sign in', run: () => startAuth(server), primary: true }
  if (server.pendingAuthUrl) return { label: 'Reconnect', run: () => void finishAuth(server.id), primary: true }
  return { label: 'Reconnect', run: () => void reconnectServer(server.id), primary: false }
}
</script>

<template>
  <div>
    <div
      v-if="servers.length"
      class="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted"
    >
      <span>{{ servers.length }} {{ servers.length === 1 ? 'server' : 'servers' }}</span>
      <span class="inline-flex items-center gap-1.5">
        <span class="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        {{ connectedCount }} connected
      </span>
      <span
        v-if="attentionCount"
        class="inline-flex items-center gap-1.5 text-status-warning"
      >
        <Icon
          icon="lucide:triangle-alert"
          class="h-3.5 w-3.5"
        />
        {{ attentionCount }} {{ attentionCount === 1 ? 'needs' : 'need' }} attention
      </span>
    </div>

    <ul
      v-if="visibleServers.length"
      class="grid grid-cols-1 gap-3 xl:grid-cols-2"
    >
      <li
        v-for="server in visibleServers"
        :key="server.id"
        class="mcp-server-card group relative isolate flex min-w-0 items-center gap-3.5 rounded-xl border border-theme-800 bg-theme-900/45 px-4 py-3.5 transition hover:border-theme-600 hover:bg-theme-900/80"
        :class="{ 'border-red-500/30': actionError[server.id] }"
      >
        <McpServerIcon :server="server" />

        <div class="min-w-0 flex-1">
          <RouterLink
            :to="{ name: 'settings-mcp-server', params: { id: server.id } }"
            class="block truncate text-sm font-semibold text-theme-100 after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent-500/60"
          >
            {{ displayServerName(server) }}
          </RouterLink>
          <p
            v-if="serverDescription(server)"
            class="mt-0.5 truncate text-xs text-ink-secondary"
          >
            {{ serverDescription(server) }}
          </p>
          <p class="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 text-[11px] text-ink-muted">
            <span
              class="mcp-server-status"
              :class="STATUS_TEXT_CLASS[serverStatus(server).tone]"
            >{{ serverStatus(server).label }}</span>
            <span aria-hidden="true">·</span>
            <span class="mcp-tool-count">{{ server.toolCount }} {{ server.toolCount === 1 ? 'tool' : 'tools' }}</span>
            <span aria-hidden="true">·</span>
            <span>{{ TRANSPORT_LABEL[serverTransport(server)] }}</span>
            <template v-if="missingRequiredEnv(server).length">
              <span aria-hidden="true">·</span>
              <span class="text-status-warning">Needs {{ missingRequiredEnv(server).join(', ') }}</span>
            </template>
          </p>
          <p
            v-if="actionError[server.id]"
            class="mt-1 line-clamp-2 text-xs text-status-danger"
          >
            {{ actionError[server.id] }}
          </p>
        </div>

        <div class="relative z-10 flex shrink-0 items-center gap-2">
          <button
            v-if="quickAction(server)"
            type="button"
            :disabled="isLoading(server.id)"
            class="rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-60"
            :class="quickAction(server)!.primary
              ? 'accent-action bg-accent-600 text-accent-on hover:bg-accent-500'
              : 'bg-theme-800 text-theme-300 hover:bg-theme-700'"
            @click="quickAction(server)!.run()"
          >
            {{ isLoading(server.id) ? 'Connecting...' : quickAction(server)!.label }}
          </button>
          <ToggleSwitch
            :model-value="server.enabled"
            :disabled="isLoading(server.id)"
            :label="server.enabled ? `Disable ${server.name}` : `Enable ${server.name}`"
            size="sm"
            color="green"
            :title="server.enabled ? 'Disable' : 'Enable'"
            @update:model-value="toggleServer(server.id)"
          />
          <Icon
            icon="lucide:chevron-right"
            class="pointer-events-none h-4 w-4 text-ink-faint transition group-hover:translate-x-0.5 group-hover:text-theme-300"
          />
        </div>
      </li>
    </ul>

    <p
      v-else-if="servers.length"
      class="py-10 text-center text-sm text-ink-muted"
    >
      No servers match “{{ filter }}”.
    </p>

    <div
      v-else
      class="flex flex-col items-center rounded-2xl border border-dashed border-theme-700 px-6 py-14 text-center"
    >
      <span class="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-accent-500/10 text-accent-fg">
        <Icon
          icon="lucide:plug"
          class="h-6 w-6"
        />
      </span>
      <p class="text-base font-medium text-theme-100">
        No MCP servers yet
      </p>
      <p class="mt-1 max-w-sm text-sm text-ink-muted">
        Servers give your agents tools for other apps and services. Pick one from the directory, or add your own.
      </p>
      <div class="mt-4 flex gap-2">
        <button
          type="button"
          class="accent-action rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-accent-on hover:bg-accent-500"
          @click="emit('goToBrowse')"
        >
          Browse directory
        </button>
        <button
          type="button"
          class="rounded-lg border border-theme-700 px-4 py-2 text-sm text-theme-200 hover:border-theme-600"
          @click="emit('addServer')"
        >
          Add manually
        </button>
      </div>
    </div>
  </div>
</template>
