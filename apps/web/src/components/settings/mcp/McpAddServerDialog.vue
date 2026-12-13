<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Icon } from '@iconify/vue'
import { api } from '../../../api/client'
import { useMcpServers } from '../../../composables/useMcpServers'
import FormField from '../../shared/FormField.vue'
import TextField from '../../shared/TextField.vue'
import BaseButton from '../../shared/BaseButton.vue'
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
        <FormField label="Name">
          <TextField
            v-model="details.name"
            placeholder="Use original MCP name"
          />
        </FormField>
        <FormField label="Description">
          <TextField
            v-model="details.description"
            placeholder="What this MCP server is useful for"
          />
        </FormField>
      </div>
      <McpServerForm v-model="form" />
      <div
        v-if="error"
        class="whitespace-pre-wrap break-words rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
        role="alert"
      >
        {{ error }}
      </div>
      <div
        v-if="connected"
        class="flex items-center gap-2 rounded-lg border border-status-success/30 bg-status-success/10 px-3 py-2 text-sm text-status-success"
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
          <BaseButton @click="cancel">
            Close
          </BaseButton>
          <BaseButton
            variant="primary"
            @click="keep"
          >
            Open settings
          </BaseButton>
        </template>
        <template v-else-if="error">
          <BaseButton
            :disabled="isLoading('add')"
            @click="cancel"
          >
            Cancel
          </BaseButton>
          <BaseButton
            :disabled="isLoading('add') || !pendingId"
            @click="keep"
          >
            Add Anyway
          </BaseButton>
          <BaseButton
            variant="primary"
            :disabled="!canSubmit || isLoading('add')"
            @click="save"
          >
            {{ isLoading('add') ? 'Reconnecting...' : 'Re-connect' }}
          </BaseButton>
        </template>
        <BaseButton
          v-else
          variant="primary"
          :disabled="!canSubmit || isLoading('add')"
          @click="save"
        >
          {{ isLoading('add') ? 'Connecting...' : 'Save & Connect' }}
        </BaseButton>
      </div>
    </template>
  </ModalDialog>
</template>
