<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { api } from '../../api/client'
import { useMcpLiveUpdates, useMcpServers } from '../../composables/useMcpServers'
import { useAgentStore, type ToolInfo } from '../../stores/agent-runtime.store'
import ApprovalModeControl, { type ApprovalMode } from '../../components/shared/ApprovalModeControl.vue'
import ModalDialog from '../../components/shared/ModalDialog.vue'
import ToggleSwitch from '../../components/shared/ToggleSwitch.vue'
import McpServerForm from '../../components/settings/mcp/McpServerForm.vue'
import McpServerIcon from '../../components/settings/mcp/McpServerIcon.vue'
import { canSubmitServerForm, configFromForm, emptyServerForm, formFromServer } from '../../components/settings/mcp/mcp-server-form'
import {
  STATUS_DOT_CLASS,
  STATUS_TEXT_CLASS,
  TRANSPORT_LABEL,
  displayServerName,
  missingRequiredEnv,
  originLabel,
  originalServerName,
  serverDescription,
  serverEndpoint,
  serverStatus,
  serverTransport,
  supportsReauth,
} from '../../components/settings/mcp/mcp-server-display'
import { useMcpServerActions } from '../../components/settings/mcp/useMcpServerActions'

/** One MCP server's full settings: connection, tools and their approval, and removal. */
const route = useRoute()
const router = useRouter()
const agentStore = useAgentStore()
const { servers, actionError, authInProgress, isLoading, setLoading, refreshAll } = useMcpServers()
const { ready } = useMcpLiveUpdates()
const { toggleServer, reconnectServer, reauthServer, startAuth, finishAuth, removeServer } = useMcpServerActions()

const serverId = computed(() => String(route.params.id ?? ''))
const server = computed(() => servers.value.find(candidate => candidate.id === serverId.value) ?? null)
const status = computed(() => server.value ? serverStatus(server.value) : null)
const busy = computed(() => isLoading(serverId.value))

// ── Editable settings ──
const details = reactive({ name: '', description: '' })
const form = ref(emptyServerForm())
const saved = ref('')
const saving = ref(false)
const saveError = ref<string | null>(null)
const justSaved = ref(false)

function snapshot(): string {
  return JSON.stringify({ details, form: form.value })
}

function resetForm(): void {
  if (!server.value) return
  details.name = server.value.customName || ''
  details.description = server.value.description || ''
  form.value = formFromServer(server.value)
  saved.value = snapshot()
  saveError.value = null
}

const dirty = computed(() => Boolean(saved.value) && snapshot() !== saved.value)
const canSave = computed(() => dirty.value && canSubmitServerForm(form.value) && !saving.value)

// Load the form once the server is known, and again when another server opens;
// background refreshes never overwrite edits in progress.
let formLoadedFor: string | null = null
watch(server, (current) => {
  if (!current) return
  if (formLoadedFor !== current.id || (!dirty.value && !saving.value)) {
    resetForm()
    formLoadedFor = current.id
  }
}, { immediate: true })

async function save(): Promise<void> {
  if (!server.value || !canSave.value) return
  const id = server.value.id
  saving.value = true
  setLoading(id, true)
  saveError.value = null
  try {
    const { command, args, env } = configFromForm(form.value, details.name || server.value.originalName || '')
    const result = await api.mcp.updateServer(id, {
      customName: details.name.trim() || null,
      description: details.description,
      command,
      args,
      env,
    })
    saved.value = snapshot()
    if (result.error) saveError.value = result.error
    else {
      justSaved.value = true
      setTimeout(() => { justSaved.value = false }, 2000)
    }
    await refreshAll()
  } catch (error) {
    saveError.value = error instanceof Error ? error.message : 'Failed to save MCP settings'
  } finally {
    saving.value = false
    setLoading(id, false)
  }
}

onBeforeRouteLeave(() => !dirty.value || window.confirm('Discard your unsaved changes to this server?'))

// ── Tools ──
const tools = computed(() => agentStore.availableTools.filter(tool => tool.namespace.id === `mcp:${serverId.value}`))
const toolFilter = ref('')
const visibleTools = computed(() => {
  const query = toolFilter.value.trim().toLowerCase()
  return query ? tools.value.filter(tool => `${toolName(tool)} ${toolDescription(tool)}`.toLowerCase().includes(query)) : tools.value
})
const approvalPending = ref(false)
const approvalError = ref<string | null>(null)
const expandedTool = ref<string | null>(null)

onMounted(() => {
  if (!agentStore.toolsLoaded) void agentStore.loadTools().catch(() => undefined)
})

function toolName(tool: ToolInfo): string {
  const separator = tool.name.indexOf('__')
  return separator === -1 ? tool.name : tool.name.slice(separator + 2)
}

function toolDescription(tool: ToolInfo): string {
  return tool.description.replace(/^\[MCP:\s*[^\]]*\]\s*/, '')
}

function toolMode(tool: ToolInfo): ApprovalMode {
  if (tool.usesDefaultApproval) return 'default'
  return tool.autoApprove ? 'allow' : 'ask'
}

const groupMode = computed<ApprovalMode | 'mixed'>(() => {
  if (!tools.value.length) return 'mixed'
  const first = toolMode(tools.value[0])
  return tools.value.every(tool => toolMode(tool) === first) ? first : 'mixed'
})
const allowedCount = computed(() => tools.value.filter(tool => tool.autoApprove).length)

async function setMode(target: ToolInfo[], mode: ApprovalMode): Promise<void> {
  if (approvalPending.value || !target.length) return
  if (mode === 'allow') {
    const risky = target.filter(tool => !tool.autoApprove && tool.annotations?.readOnlyHint !== true)
    if (risky.length > 1 && !window.confirm(`Allow ${risky.length} tools that may modify data to run without asking?`)) return
  }
  approvalPending.value = true
  approvalError.value = null
  try {
    const names = target.map(tool => tool.executionName)
    if (mode === 'default') await api.agent.resetToolApprovalsToDefaults(names)
    else await api.agent.setToolApprovalsBulk(Object.fromEntries(names.map(name => [name, mode === 'allow'])))
  } catch (error) {
    approvalError.value = error instanceof Error ? error.message : 'Failed to update tool approvals.'
  } finally {
    await agentStore.loadTools().catch(() => undefined)
    approvalPending.value = false
  }
}

// ── Connection & removal ──
const confirmRemove = ref(false)
const copied = ref(false)

async function remove(): Promise<void> {
  if (!server.value) return
  const id = server.value.id
  confirmRemove.value = false
  saved.value = ''
  await removeServer(id)
  await router.push({ name: 'settings-mcp' })
}

async function copyEndpoint(): Promise<void> {
  if (!server.value) return
  try {
    await navigator.clipboard.writeText(serverEndpoint(server.value))
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  } catch {
    // Clipboard access can be denied; the text stays selectable.
  }
}

const primaryAction = computed(() => {
  const current = server.value
  if (!current?.enabled || current.connected) return null
  if (current.pendingAuthUrl && authInProgress.value !== current.id) return { label: 'Sign in', icon: 'lucide:log-in', run: () => startAuth(current) }
  if (current.pendingAuthUrl) return { label: 'Reconnect', icon: 'lucide:refresh-cw', run: () => void finishAuth(current.id) }
  return { label: 'Reconnect', icon: 'lucide:refresh-cw', run: () => void reconnectServer(current.id) }
})
</script>

<template>
  <div class="h-full overflow-y-auto">
    <div class="mx-auto max-w-6xl px-4 pt-5 pb-28 sm:px-6 md:pt-6 lg:px-8">
      <RouterLink
        :to="{ name: 'settings-mcp' }"
        class="inline-flex items-center gap-1.5 text-sm text-ink-muted transition hover:text-theme-200"
      >
        <Icon
          icon="lucide:arrow-left"
          class="h-4 w-4"
        />
        MCP Servers
      </RouterLink>

      <div
        v-if="!server && !ready"
        class="mt-8 h-24 animate-pulse rounded-2xl bg-theme-900/50"
      />

      <div
        v-else-if="!server"
        class="mt-16 flex flex-col items-center text-center"
      >
        <Icon
          icon="lucide:plug-zap"
          class="h-10 w-10 text-ink-faint"
        />
        <h1 class="mt-3 text-lg font-medium text-theme-100">
          Server not found
        </h1>
        <p class="mt-1 text-sm text-ink-muted">
          It may have been removed.
        </p>
      </div>

      <template v-else>
        <header class="page-header mt-4 flex flex-wrap items-start gap-4 border-b border-theme-800 pb-5">
          <McpServerIcon
            :server="server"
            size="lg"
          />
          <div class="min-w-0 flex-1">
            <h1 class="truncate text-2xl font-semibold tracking-tight text-theme-100">
              {{ displayServerName(server) }}
            </h1>
            <p class="mt-0.5 truncate text-sm text-ink-muted">
              {{ originLabel(server.origin) }}<template v-if="serverDescription(server)">
                · {{ serverDescription(server) }}
              </template>
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-3">
            <button
              v-if="primaryAction"
              type="button"
              :disabled="busy"
              class="accent-action inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent-600 px-3.5 text-sm font-medium text-accent-on transition hover:bg-accent-500 disabled:opacity-60"
              @click="primaryAction.run()"
            >
              <Icon
                :icon="busy ? 'lucide:loader-2' : primaryAction.icon"
                class="h-4 w-4"
                :class="{ 'animate-spin': busy }"
              />
              {{ busy ? 'Connecting...' : primaryAction.label }}
            </button>
            <span class="inline-flex items-center gap-2 text-sm text-theme-300">
              {{ server.enabled ? 'Enabled' : 'Disabled' }}
              <ToggleSwitch
                :model-value="server.enabled"
                :disabled="busy"
                :label="server.enabled ? `Disable ${server.name}` : `Enable ${server.name}`"
                size="md"
                color="green"
                @update:model-value="toggleServer(server.id)"
              />
            </span>
          </div>
        </header>

        <div
          v-if="actionError[server.id]"
          class="mt-5 flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-status-danger"
          role="alert"
        >
          <Icon
            icon="lucide:circle-alert"
            class="mt-0.5 h-4 w-4 shrink-0"
          />
          <span class="whitespace-pre-wrap break-words">{{ actionError[server.id] }}</span>
        </div>
        <div
          v-if="missingRequiredEnv(server).length"
          class="mt-5 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-status-warning"
        >
          <Icon
            icon="lucide:key-round"
            class="mt-0.5 h-4 w-4 shrink-0"
          />
          <span>Add {{ missingRequiredEnv(server).join(', ') }} under Connection so the server can start.</span>
        </div>

        <div class="mt-6 grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_17rem]">
          <div class="min-w-0 space-y-8">
            <section aria-labelledby="mcp-general">
              <h2
                id="mcp-general"
                class="detail-heading"
              >
                General
              </h2>
              <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
                <label class="block">
                  <span class="mb-1 block text-sm text-ink-secondary">Name</span>
                  <input
                    v-model="details.name"
                    type="text"
                    :placeholder="originalServerName(server)"
                    class="detail-input"
                  >
                </label>
                <label class="block">
                  <span class="mb-1 block text-sm text-ink-secondary">Description</span>
                  <input
                    v-model="details.description"
                    type="text"
                    :placeholder="server.serverInfo?.description || 'What this MCP server is useful for'"
                    class="detail-input"
                  >
                </label>
              </div>
              <p class="mt-1.5 text-xs text-ink-muted">
                Agents see the name and description when they decide which tools to use.
              </p>
            </section>

            <section aria-labelledby="mcp-connection">
              <h2
                id="mcp-connection"
                class="detail-heading"
              >
                Connection
              </h2>
              <fieldset
                :disabled="saving"
                class="rounded-xl border border-theme-800 bg-theme-900/35 p-4"
              >
                <McpServerForm
                  v-model="form"
                  :env-hints="server.envHints?.length ? server.envHints : null"
                />
              </fieldset>
            </section>

            <section aria-labelledby="mcp-tools">
              <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
                <h2
                  id="mcp-tools"
                  class="detail-heading mb-0!"
                >
                  Tools
                  <span class="ml-1 text-ink-muted">{{ tools.length }}</span>
                </h2>
                <div
                  v-if="tools.length"
                  class="flex items-center gap-2"
                >
                  <span class="hidden text-xs text-ink-muted sm:inline">All tools</span>
                  <ApprovalModeControl
                    :mode="groupMode"
                    :default-allows="allowedCount === tools.length"
                    label="Approval for all tools of this server"
                    :disabled="approvalPending"
                    @change="(mode) => setMode(tools, mode)"
                  />
                </div>
              </div>
              <p
                v-if="approvalError"
                class="mb-2 text-xs text-status-danger"
                role="alert"
              >
                {{ approvalError }}
              </p>
              <div
                v-if="!tools.length"
                class="rounded-xl border border-dashed border-theme-700 px-4 py-8 text-center text-sm text-ink-muted"
              >
                {{ server.connected ? 'This server offers no tools.' : 'Connect the server to see its tools.' }}
              </div>
              <template v-else>
                <label
                  v-if="tools.length > 8"
                  class="relative mb-2 block"
                >
                  <span class="sr-only">Filter tools</span>
                  <Icon
                    icon="lucide:search"
                    class="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
                  />
                  <input
                    v-model="toolFilter"
                    type="search"
                    placeholder="Filter tools..."
                    class="detail-input pl-8!"
                  >
                </label>
                <ul class="divide-y divide-theme-800/70 overflow-hidden rounded-xl border border-theme-800">
                  <li
                    v-for="tool in visibleTools"
                    :key="tool.key"
                    class="px-4 py-3"
                  >
                    <div class="flex items-start gap-3">
                      <button
                        type="button"
                        class="min-w-0 flex-1 text-left"
                        :aria-expanded="expandedTool === tool.key"
                        @click="expandedTool = expandedTool === tool.key ? null : tool.key"
                      >
                        <span class="block truncate font-mono text-[13px] text-theme-100">{{ toolName(tool) }}</span>
                        <span
                          class="mt-0.5 block text-xs leading-relaxed text-ink-secondary"
                          :class="expandedTool === tool.key ? 'whitespace-pre-wrap' : 'line-clamp-2'"
                        >{{ toolDescription(tool) || 'No description.' }}</span>
                      </button>
                      <ApprovalModeControl
                        :mode="toolMode(tool)"
                        :default-allows="tool.autoApprove"
                        :label="`Approval for ${toolName(tool)}`"
                        :disabled="approvalPending"
                        class="shrink-0"
                        @change="(mode) => setMode([tool], mode)"
                      />
                    </div>
                  </li>
                </ul>
              </template>
            </section>

            <section aria-labelledby="mcp-danger">
              <h2
                id="mcp-danger"
                class="detail-heading"
              >
                Maintenance
              </h2>
              <div class="divide-y divide-theme-800/70 rounded-xl border border-theme-800">
                <div
                  v-if="server.enabled"
                  class="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div>
                    <p class="text-sm text-theme-200">
                      Reconnect
                    </p>
                    <p class="text-xs text-ink-muted">
                      Restart the connection and reload the tool list.
                    </p>
                  </div>
                  <button
                    type="button"
                    :disabled="busy"
                    class="rounded-lg bg-theme-800 px-3 py-1.5 text-xs text-theme-200 hover:bg-theme-700 disabled:opacity-60"
                    @click="reconnectServer(server.id)"
                  >
                    {{ busy ? 'Connecting...' : 'Reconnect' }}
                  </button>
                </div>
                <div
                  v-if="server.enabled && !server.pendingAuthUrl && supportsReauth(server)"
                  class="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div>
                    <p class="text-sm text-theme-200">
                      Sign in again
                    </p>
                    <p class="text-xs text-ink-muted">
                      Clear saved sign-in tokens, then authorize from scratch.
                    </p>
                  </div>
                  <button
                    type="button"
                    :disabled="busy"
                    class="rounded-lg bg-theme-800 px-3 py-1.5 text-xs text-theme-200 hover:bg-theme-700 disabled:opacity-60"
                    @click="reauthServer(server.id)"
                  >
                    Re-authorize
                  </button>
                </div>
                <div class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div>
                    <p class="text-sm text-theme-200">
                      Remove server
                    </p>
                    <p class="text-xs text-ink-muted">
                      Agents lose its tools. This cannot be undone.
                    </p>
                  </div>
                  <button
                    type="button"
                    :disabled="busy"
                    class="rounded-lg border border-red-500/40 px-3 py-1.5 text-xs text-status-danger hover:bg-red-500/10 disabled:opacity-60"
                    @click="confirmRemove = true"
                  >
                    Remove
                  </button>
                </div>
              </div>
            </section>
          </div>

          <aside class="space-y-5 text-sm lg:border-l lg:border-theme-800 lg:pl-6">
            <div>
              <h3 class="aside-label">
                Status
              </h3>
              <p
                v-if="status"
                class="inline-flex items-center gap-1.5"
                :class="STATUS_TEXT_CLASS[status.tone]"
              >
                <span
                  class="h-2 w-2 rounded-full"
                  :class="STATUS_DOT_CLASS[status.tone]"
                />
                {{ status.label }}
              </p>
            </div>
            <div>
              <h3 class="aside-label">
                Transport
              </h3>
              <p class="text-theme-200">
                {{ TRANSPORT_LABEL[serverTransport(server)] }}
              </p>
            </div>
            <div>
              <h3 class="aside-label">
                {{ serverTransport(server) === 'stdio' ? 'Command' : 'URL' }}
              </h3>
              <div class="flex items-start gap-1.5">
                <p class="min-w-0 flex-1 break-all font-mono text-xs leading-relaxed text-theme-300">
                  {{ serverEndpoint(server) }}
                </p>
                <button
                  type="button"
                  class="shrink-0 rounded p-1 text-ink-muted hover:bg-theme-800 hover:text-theme-200"
                  :aria-label="copied ? 'Copied' : 'Copy'"
                  :title="copied ? 'Copied' : 'Copy'"
                  @click="copyEndpoint"
                >
                  <Icon
                    :icon="copied ? 'lucide:check' : 'lucide:copy'"
                    class="h-3.5 w-3.5"
                  />
                </button>
              </div>
            </div>
            <div>
              <h3 class="aside-label">
                Tools
              </h3>
              <p class="text-theme-200">
                {{ server.toolCount }}<span
                  v-if="tools.length"
                  class="text-ink-muted"
                > · {{ allowedCount }} run without asking</span>
              </p>
            </div>
            <div>
              <h3 class="aside-label">
                Source
              </h3>
              <p class="text-theme-200">
                {{ originLabel(server.origin) }}
              </p>
            </div>
            <div v-if="details.name.trim() && originalServerName(server) !== details.name.trim()">
              <h3 class="aside-label">
                Original name
              </h3>
              <p class="text-theme-200">
                {{ originalServerName(server) }}
              </p>
            </div>
            <div v-if="server.serverInfo?.websiteUrl">
              <h3 class="aside-label">
                More info
              </h3>
              <a
                :href="server.serverInfo.websiteUrl"
                target="_blank"
                rel="noopener"
                class="inline-flex items-center gap-1 text-accent-fg hover:underline"
              >
                Website
                <Icon
                  icon="lucide:external-link"
                  class="h-3 w-3"
                />
              </a>
            </div>
          </aside>
        </div>
      </template>
    </div>

    <Transition
      enter-active-class="transition duration-150 ease-out"
      leave-active-class="transition duration-100 ease-in"
      enter-from-class="translate-y-4 opacity-0"
      leave-to-class="translate-y-4 opacity-0"
    >
      <div
        v-if="server && (dirty || saveError || justSaved)"
        class="pointer-events-none sticky bottom-4 z-20 mx-auto flex max-w-6xl justify-center px-4"
      >
        <div class="pointer-events-auto flex flex-wrap items-center gap-3 rounded-xl border border-theme-700 bg-theme-900/95 px-4 py-2.5 shadow-2xl shadow-black/40 backdrop-blur">
          <span
            v-if="saveError"
            class="max-w-md truncate text-sm text-status-danger"
            :title="saveError"
          >Saved, but could not connect: {{ saveError }}</span>
          <span
            v-else-if="justSaved && !dirty"
            class="inline-flex items-center gap-1.5 text-sm text-status-success"
          >
            <Icon
              icon="lucide:circle-check"
              class="h-4 w-4"
            />
            Saved
          </span>
          <span
            v-else
            class="text-sm text-theme-200"
          >Unsaved changes</span>
          <template v-if="dirty">
            <button
              type="button"
              :disabled="saving"
              class="rounded-lg px-3 py-1.5 text-sm text-ink-secondary hover:bg-theme-800"
              @click="resetForm"
            >
              Discard
            </button>
            <button
              type="button"
              :disabled="!canSave"
              class="accent-action rounded-lg bg-accent-600 px-3.5 py-1.5 text-sm font-medium text-accent-on hover:bg-accent-500 disabled:bg-theme-700 disabled:text-ink-muted"
              @click="save"
            >
              {{ saving ? 'Saving...' : 'Save & reconnect' }}
            </button>
          </template>
          <button
            v-else-if="saveError"
            type="button"
            class="rounded p-1 text-ink-muted hover:text-theme-200"
            aria-label="Dismiss"
            @click="saveError = null"
          >
            <Icon
              icon="lucide:x"
              class="h-4 w-4"
            />
          </button>
        </div>
      </div>
    </Transition>

    <ModalDialog
      :show="confirmRemove"
      title="Remove MCP Server"
      icon="lucide:trash-2"
      icon-color="red"
      @close="confirmRemove = false"
    >
      <p class="text-sm text-theme-300">
        Remove <span class="font-medium text-theme-100">{{ server ? displayServerName(server) : 'this server' }}</span>?
        Agents will lose its tools. This cannot be undone.
      </p>
      <template #actions>
        <div class="flex justify-end gap-2">
          <button
            class="rounded-lg bg-theme-800 px-4 py-2 text-sm text-theme-300 transition-colors hover:bg-theme-700"
            @click="confirmRemove = false"
          >
            Cancel
          </button>
          <button
            class="rounded-lg bg-red-600 px-4 py-2 text-sm text-white transition-colors hover:bg-red-500"
            @click="remove"
          >
            Remove
          </button>
        </div>
      </template>
    </ModalDialog>
  </div>
</template>

<style scoped>
.detail-heading {
  margin-bottom: 0.75rem;
  font-size: 0.8125rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-accent-fg, var(--color-theme-200));
}

.aside-label {
  margin-bottom: 0.25rem;
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-ink-muted);
}

.detail-input {
  width: 100%;
  border-radius: 0.5rem;
  border: 1px solid var(--color-theme-700);
  background-color: var(--color-theme-900);
  padding: 0.5rem 0.75rem;
  font-size: 0.875rem;
  color: var(--color-theme-200);
  outline: none;
}

.detail-input:focus {
  box-shadow: 0 0 0 1px var(--color-accent-500);
}

.detail-input::placeholder {
  color: var(--color-ink-faint);
}
</style>
