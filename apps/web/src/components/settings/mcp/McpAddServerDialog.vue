<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Icon } from '@iconify/vue'
import { api } from '../../../api/client'
import { useMcpServers } from '../../../composables/useMcpServers'
import ModalDialog from '../../shared/ModalDialog.vue'
import McpServerForm from './McpServerForm.vue'
import { canSubmitServerForm, configFromForm, emptyServerForm } from './mcp-server-form'

/** Add a server by hand: a local command or a remote URL. */
const props = defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  close: []
  /** A server was saved; its page can be opened. */
  added: [id: string]
}>()

const { actionError, isLoading, setLoading, refreshAll } = useMcpServers()

const details = reactive({ name: '', description: '' })
const form = ref(emptyServerForm())
/** Server created by an attempt that failed to connect; the next attempt updates it instead of adding another. */
const pendingId = ref<string | null>(null)
const connected = ref(false)
const inputClass = 'w-full bg-theme-900 border border-theme-700 text-theme-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-accent-500 placeholder:text-ink-faint'

const canSubmit = computed(() => canSubmitServerForm(form.value))
const error = computed(() => actionError.value['add'])

function reset(): void {
  Object.assign(details, { name: '', description: '' })
  form.value = emptyServerForm()
  delete actionError.value['add']
  pendingId.value = null
  connected.value = false
}

async function save(): Promise<void> {
  if (!canSubmit.value || isLoading('add')) return
  setLoading('add', true)
  try {
    const isRemote = form.value.transport !== 'stdio'
    const { command, args, env } = configFromForm(form.value, details.name)
    const customName = details.name.trim() || null

    if (pendingId.value) {
      const result = await api.mcp.updateServer(pendingId.value, { customName, description: details.description, command, args, env })
      if (result.error) actionError.value['add'] = result.error
      else delete actionError.value['add']
      connected.value = !result.error
    } else {
      const result = await api.mcp.addServer({
        customName,
        description: details.description,
        command,
        args,
        env: Object.keys(env).length ? env : undefined,
        origin: isRemote ? 'remote' : undefined,
      })
      // The server is saved even when it fails to connect.
      if (result.id) pendingId.value = result.id
      if (result.error) actionError.value['add'] = result.error
      else delete actionError.value['add']
      connected.value = !result.error
    }
    await refreshAll()
  } catch (caught) {
    actionError.value['add'] = caught instanceof Error ? caught.message : 'Failed to connect MCP server'
    connected.value = false
  } finally {
    setLoading('add', false)
  }
}

/** Keep the server, connected or not, and go to its page. */
function keep(): void {
  const id = pendingId.value
  reset()
  emit('close')
  if (id) emit('added', id)
}

/** Close; a server that never connected is removed again. */
async function cancel(): Promise<void> {
  if (isLoading('add')) return
  const failedId = connected.value ? null : pendingId.value
  reset()
  emit('close')
  if (failedId) {
    await api.mcp.removeServer(failedId)
    await refreshAll()
  }
}
</script>

<template>
  <ModalDialog
    :show="props.show"
    title="Add MCP Server"
    icon="lucide:plug"
    max-width="max-w-2xl"
    @close="cancel"
  >
    <div class="space-y-4">
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div>
          <label class="mb-1 block text-sm text-ink-secondary">Name</label>
          <input
            v-model="details.name"
            type="text"
            placeholder="Use original MCP name"
            :class="inputClass"
          >
        </div>
        <div>
          <label class="mb-1 block text-sm text-ink-secondary">Description</label>
          <input
            v-model="details.description"
            type="text"
            placeholder="What this MCP server is useful for"
            :class="inputClass"
          >
        </div>
      </div>
      <McpServerForm v-model="form" />
      <div
        v-if="error"
        class="whitespace-pre-wrap break-words rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-status-danger"
        role="alert"
      >
        {{ error }}
      </div>
      <div
        v-if="connected"
        class="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300"
      >
        <Icon
          icon="lucide:circle-check"
          class="h-4 w-4 shrink-0"
        />
        MCP connected successfully.
      </div>
    </div>
    <template #actions>
      <div class="flex justify-end gap-2">
        <template v-if="connected">
          <button
            class="rounded-lg bg-theme-800 px-4 py-2 text-sm text-theme-300 transition-colors hover:bg-theme-700"
            @click="cancel"
          >
            Close
          </button>
          <button
            class="accent-action rounded-lg bg-accent-600 px-4 py-2 text-sm text-accent-on transition-colors hover:bg-accent-500"
            @click="keep"
          >
            Open settings
          </button>
        </template>
        <template v-else-if="error">
          <button
            :disabled="isLoading('add')"
            class="rounded-lg bg-theme-800 px-4 py-2 text-sm text-theme-300 transition-colors hover:bg-theme-700"
            @click="cancel"
          >
            Cancel
          </button>
          <button
            :disabled="isLoading('add') || !pendingId"
            class="rounded-lg bg-theme-700 px-4 py-2 text-sm text-theme-200 transition-colors hover:bg-theme-600"
            @click="keep"
          >
            Add Anyway
          </button>
          <button
            :disabled="!canSubmit || isLoading('add')"
            class="accent-action rounded-lg bg-accent-600 px-4 py-2 text-sm text-accent-on transition-colors hover:bg-accent-500 disabled:bg-theme-700 disabled:text-ink-muted"
            @click="save"
          >
            {{ isLoading('add') ? 'Reconnecting...' : 'Re-connect' }}
          </button>
        </template>
        <button
          v-else
          :disabled="!canSubmit || isLoading('add')"
          class="accent-action rounded-lg bg-accent-600 px-4 py-2 text-sm text-accent-on transition-colors hover:bg-accent-500 disabled:bg-theme-700 disabled:text-ink-muted"
          @click="save"
        >
          {{ isLoading('add') ? 'Connecting...' : 'Save & Connect' }}
        </button>
      </div>
    </template>
  </ModalDialog>
</template>
