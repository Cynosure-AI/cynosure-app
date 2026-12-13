<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { api } from '../../api/client'
import { Icon } from '@iconify/vue'
import TextField from '../shared/TextField.vue'
import BaseButton from '../shared/BaseButton.vue'
import ModalDialog from '../shared/ModalDialog.vue'

const resetModules = [
  { key: 'conversations', label: 'Conversations', icon: 'lucide:message-square', description: 'Chat history, messages, tasks, attachments, and conversation indexes.' },
  { key: 'usage', label: 'Usage Statistics', icon: 'lucide:bar-chart-3', description: 'Execution logs, step traces, auxiliary model usage, and usage counters.' },
  { key: 'memory', label: 'Memory Folders', icon: 'lucide:book-open', description: 'Memory folder definitions, source files, assignments, and search indexes.' },
  { key: 'vectors', label: 'Vector Indexes', icon: 'lucide:database-search', description: 'Stored vector embeddings only. Memory source files and spaces stay in place.' },
  { key: 'agents', label: 'Agents', icon: 'lucide:bot', description: 'Agent definitions plus agent-owned schedules and channels.' },
  { key: 'providers', label: 'LLM Providers', icon: 'lucide:cpu', description: 'Provider configs and saved API keys.' },
  { key: 'mcp', label: 'MCP Servers', icon: 'lucide:plug', description: 'MCP server configurations and connection settings.' },
  { key: 'settings', label: 'Settings', icon: 'lucide:sliders-horizontal', description: 'App settings, tool approvals, schedules, and router caches.' },
  { key: 'channels', label: 'Channels', icon: 'lucide:radio', description: 'Messaging channel configurations.' },
]

const showResetConfirm = ref(false)
const resetConfirmText = ref('')
const resetting = ref(false)
const resetError = ref('')
const resetResults = ref<Record<string, { reset: boolean; errors: string[] }> | null>(null)
const selectedModules = reactive<Record<string, boolean>>(
  Object.fromEntries(resetModules.map((module) => [module.key, false]))
)

const selectedKeys = computed(() =>
  resetModules
    .filter((module) => selectedModules[module.key])
    .map((module) => module.key)
)
const selectedCount = computed(() => selectedKeys.value.length)
const fullResetSelected = computed(() => selectedCount.value === resetModules.length)
const confirmationWord = computed(() => fullResetSelected.value ? 'RESET' : 'CLEAR')

function selectAll(): void {
  for (const module of resetModules) selectedModules[module.key] = true
}

function clearSelection(): void {
  for (const module of resetModules) selectedModules[module.key] = false
}

function closeConfirm(): void {
  showResetConfirm.value = false
  resetConfirmText.value = ''
}

async function doReset(): Promise<void> {
  if (resetConfirmText.value !== confirmationWord.value || selectedCount.value === 0) return

  resetting.value = true
  resetError.value = ''
  resetResults.value = null
  try {
    const res = await api.backup.resetApp(selectedKeys.value)
    resetResults.value = res.results || null
    if (fullResetSelected.value) {
      window.location.reload()
      return
    }
    closeConfirm()
    clearSelection()
  } catch (e) {
    resetError.value = (e as Error).message
  } finally {
    resetting.value = false
  }
}
</script>

<template>
  <div class="space-y-4">
    <p class="text-xs text-ink-secondary">
      Clear selected parts of Cynosure without forcing a full application reset. Choose only the data areas you want to remove.
    </p>

    <div class="flex flex-wrap items-center gap-2">
      <BaseButton
        size="sm"
        @click="selectAll"
      >
        Select all
      </BaseButton>
      <BaseButton
        size="sm"
        @click="clearSelection"
      >
        Clear selection
      </BaseButton>
      <span class="text-xs text-ink-muted">
        {{ selectedCount }} selected
      </span>
    </div>

    <div class="grid gap-2 sm:grid-cols-2">
      <label
        v-for="module in resetModules"
        :key="module.key"
        class="flex items-start gap-3 p-3 rounded-lg border transition-colors cursor-pointer"
        :class="selectedModules[module.key] ? 'border-status-danger/40 bg-status-danger/5' : 'border-theme-700 bg-theme-900 hover:border-theme-600'"
      >
        <input
          v-model="selectedModules[module.key]"
          type="checkbox"
          class="mt-0.5 [--checkbox-fill:var(--color-status-danger-solid)] [--checkbox-mark:white]"
        >
        <Icon
          :icon="module.icon"
          class="w-4 h-4 text-ink-secondary shrink-0 mt-0.5"
        />
        <span class="min-w-0">
          <span class="block text-sm text-theme-200">{{ module.label }}</span>
          <span class="block text-xs text-ink-muted mt-0.5 leading-relaxed">{{ module.description }}</span>
        </span>
      </label>
    </div>

    <div class="flex items-center gap-2 p-2.5 rounded-lg bg-status-danger/10 border border-status-danger/20">
      <Icon
        icon="lucide:alert-triangle"
        class="w-4 h-4 text-status-danger shrink-0"
      />
      <p class="text-xs text-status-danger">
        Selected reset actions are irreversible. Export a backup first if you may need this data later.
      </p>
    </div>

    <div
      v-if="resetError"
      class="text-xs text-status-danger"
    >
      {{ resetError }}
    </div>

    <div
      v-if="resetResults"
      class="space-y-1 text-xs"
    >
      <div
        v-for="module in resetModules.filter((item) => resetResults?.[item.key])"
        :key="module.key"
        class="flex items-center gap-2 text-ink-secondary"
      >
        <Icon
          :icon="resetResults[module.key].errors.length === 0 ? 'lucide:check' : 'lucide:alert-circle'"
          class="w-3.5 h-3.5"
          :class="resetResults[module.key].errors.length === 0 ? 'text-status-success' : 'text-status-warning'"
        />
        <span>{{ module.label }} {{ resetResults[module.key].errors.length === 0 ? 'cleared' : 'completed with errors' }}</span>
      </div>
    </div>

    <BaseButton
      variant="danger"
      size="lg"
      icon="lucide:trash-2"
      class="w-full"
      :disabled="selectedCount === 0"
      @click="showResetConfirm = true"
    >
      Reset Selected Data
    </BaseButton>
  </div>

  <ModalDialog
    :show="showResetConfirm"
    title="Reset Selected Data"
    icon="lucide:alert-triangle"
    icon-color="danger"
    @close="closeConfirm"
  >
    <p class="text-sm text-ink-secondary mb-4">
      This will permanently delete the selected data areas. This cannot be undone.
    </p>
    <div class="mb-4 flex flex-wrap gap-1.5">
      <span
        v-for="module in resetModules.filter((item) => selectedModules[item.key])"
        :key="module.key"
        class="px-2 py-1 rounded bg-status-danger/10 text-status-danger text-xs"
      >
        {{ module.label }}
      </span>
    </div>
    <p class="text-sm text-ink-secondary mb-2">
      Type <strong class="text-status-danger">{{ confirmationWord }}</strong> to confirm:
    </p>
    <TextField
      v-model="resetConfirmText"
      :placeholder="`Type ${confirmationWord}`"
      :aria-label="`Type ${confirmationWord} to confirm`"
      autocomplete="off"
    />
    <template #actions>
      <BaseButton
        variant="danger"
        size="lg"
        icon="lucide:trash-2"
        :loading="resetting"
        class="w-full"
        :disabled="resetConfirmText !== confirmationWord || resetting"
        @click="doReset"
      >
        {{ resetting ? 'Resetting...' : 'Confirm Reset' }}
      </BaseButton>
      <BaseButton
        variant="ghost"
        class="w-full"
        @click="closeConfirm"
      >
        Cancel
      </BaseButton>
    </template>
  </ModalDialog>
</template>
