<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { Icon } from '@iconify/vue'
import { useChatStore } from '../../stores/chat.store'
import { useAgentDefinitionsStore } from '../../stores/agent-definitions.store'
import { useProviderStore } from '../../stores/provider.store'
import Menu from '../shared/Menu.vue'
import MenuItem from '../shared/MenuItem.vue'
import MenuLabel from '../shared/MenuLabel.vue'
import MenuSeparator from '../shared/MenuSeparator.vue'
import ModalDialog from '../shared/ModalDialog.vue'

const emit = defineEmits<{ search: [] }>()

const chatStore = useChatStore()
const agentDefs = useAgentDefinitionsStore()
const providerStore = useProviderStore()
const router = useRouter()

const buttonRef = ref<HTMLElement | null>(null)
const menuOpen = ref(false)
const saveModalOpen = ref(false)
const newAgentName = ref('')
const newAgentDescription = ref('')
const savingAgent = ref(false)

const hasOverrides = computed(() => chatStore.hasAgentOverrides)
const changedFields = computed(() => chatStore.activeAgentId ? chatStore.agentOverrideFields : chatStore.cynoOverrideFields)
const canSaveAsAgent = computed(() => (
  chatStore.selectedToolNames.length > 0 ||
  chatStore.sessionSubAgentIds.length > 0 ||
  chatStore.hasCynoOverrides ||
  chatStore.sessionSystemPrompt.trim().length > 0
))
// A project is where the chat lives, not a settings change, so it doesn't mark the
// menu as changed. Reset still takes the chat out of it.
const hasCustomConfig = computed(() => hasOverrides.value || (
  !chatStore.activeAgentId && chatStore.hasCynoOverrides
))
const canReset = computed(() => hasCustomConfig.value || Boolean(chatStore.activeProjectId))
const canShowSaveAction = computed(() => hasOverrides.value || (
  !chatStore.activeAgentId && canSaveAsAgent.value
))
const activeConversation = computed(() => chatStore.activeConversation)
const hasActiveChat = computed(() => Boolean(chatStore.activeConversationId))
const activeConversationPinned = computed(() => activeConversation.value?.pinned === true)
const hasAgentActions = computed(() => canReset.value || canShowSaveAction.value)

async function togglePin(): Promise<void> {
  const conversationId = chatStore.activeConversationId
  if (!conversationId) return
  if (!activeConversation.value) await chatStore.loadConversations()
  const pinned = chatStore.activeConversation?.pinned === true
  await chatStore.pinConversation(conversationId, !pinned)
  await chatStore.loadConversations()
}

function openSaveModal(): void {
  const currentAgent = chatStore.activeAgentId ? agentDefs.get(chatStore.activeAgentId) : null
  newAgentName.value = currentAgent ? `${currentAgent.name} (copy)` : ''
  newAgentDescription.value = currentAgent?.description || ''
  saveModalOpen.value = true
}

async function saveAsNewAgent(): Promise<void> {
  if (!newAgentName.value.trim() || savingAgent.value) return
  savingAgent.value = true
  try {
    const lastUsedProvider = providerStore.lastUsedProvider
    const currentAgent = chatStore.activeAgentId ? agentDefs.get(chatStore.activeAgentId) : null
    const providerId = chatStore.sessionProviderOverride || currentAgent?.providerId || lastUsedProvider?.id || ''
    const model = chatStore.sessionProviderOverride && !chatStore.sessionModelOverride
      ? ''
      : chatStore.sessionModelOverride || currentAgent?.model || lastUsedProvider?.defaultModel || ''
    const subAgents = chatStore.sessionSubAgentIds.map((id) => {
      const definition = agentDefs.get(id)
      const codename = definition
        ? `${definition.name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}_agent`
        : id
      return { agentId: id, codename, role: definition?.description || '' }
    })

    const agent = await agentDefs.create({
      name: newAgentName.value.trim(),
      description: newAgentDescription.value.trim(),
      providerId,
      model,
      systemPrompt: chatStore.sessionSystemPrompt,
      tools: [...chatStore.selectedToolNames],
      subAgents,
      memoryFolders: [...chatStore.sessionMemoryFolderIds],
      thinkingEnabled: chatStore.sessionThinkingEnabled,
      reasoningEffort: chatStore.sessionReasoningEffort,
    })
    saveModalOpen.value = false
    newAgentName.value = ''
    newAgentDescription.value = ''
    await router.push(`/agents/${agent.id}`)
  } catch {
    // The agent store surfaces request failures globally.
  } finally {
    savingAgent.value = false
  }
}
</script>

<template>
  <div class="relative shrink-0">
    <button
      ref="buttonRef"
      type="button"
      class="relative flex h-7 w-8 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-theme-800 hover:text-theme-200"
      title="Chat / Agent Settings"
      aria-label="Chat / Agent Settings"
      aria-haspopup="menu"
      :aria-expanded="menuOpen"
      @click="menuOpen = !menuOpen"
    >
      <Icon
        icon="lucide:ellipsis"
        class="h-4 w-4"
      />
      <span
        v-if="hasCustomConfig"
        class="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-400"
        aria-label="Unsaved configuration changes"
      />
    </button>

    <Menu
      :open="menuOpen"
      :anchor="buttonRef"
      label="Chat / Agent Settings"
      align="end"
      class="w-56"
      @close="menuOpen = false"
    >
      <MenuLabel>Chat</MenuLabel>
      <template v-if="hasActiveChat">
        <MenuItem
          icon="lucide:search"
          @select="emit('search')"
        >
          Search
        </MenuItem>
        <MenuItem
          :icon="activeConversationPinned ? 'lucide:pin-off' : 'lucide:pin'"
          @select="togglePin"
        >
          {{ activeConversationPinned ? 'Unpin Chat' : 'Pin Chat' }}
        </MenuItem>
      </template>
      <p
        v-else
        class="px-2.5 py-2 text-[13px] text-ink-faint"
      >
        No chat selected
      </p>

      <MenuSeparator />
      <MenuLabel>Agent</MenuLabel>
      <p
        v-if="changedFields.length"
        class="px-2.5 py-1.5 text-[11px] leading-relaxed text-ink-muted"
      >
        Changed: {{ changedFields.join(', ') }}
      </p>
      <MenuItem
        v-if="hasOverrides"
        icon="lucide:check"
        tone="warning"
        :title="'Apply Updated: ' + chatStore.agentOverrideFields.join(',')"
        @select="chatStore.applyOverridesToAgent()"
      >
        Apply Changes
      </MenuItem>
      <MenuItem
        v-if="canReset"
        icon="lucide:rotate-ccw"
        tone="warning"
        @select="chatStore.resetToDefaults()"
      >
        Reset to Defaults
      </MenuItem>
      <MenuItem
        v-if="canShowSaveAction"
        icon="lucide:bot"
        @select="openSaveModal"
      >
        Save as New Agent
      </MenuItem>
      <p
        v-if="!hasAgentActions"
        class="px-2.5 py-2 text-[13px] text-ink-faint"
      >
        No agent changes
      </p>
    </Menu>
  </div>

  <ModalDialog
    :show="saveModalOpen"
    title="Save as New Agent"
    icon="lucide:bot"
    icon-color="accent"
    @close="saveModalOpen = false"
  >
    <p class="mb-4 text-sm text-ink-secondary">
      Create a new agent from the current session configuration, including tools, sub-agents, memory folders, and system prompt.
    </p>
    <div class="space-y-3">
      <div>
        <label class="mb-1 block text-xs text-ink-secondary">Agent Name</label>
        <input
          v-model="newAgentName"
          type="text"
          class="w-full rounded-lg border border-theme-700 bg-theme-800 px-3 py-2 text-sm text-theme-200 outline-none transition-colors placeholder:text-ink-muted focus:border-accent-500"
          placeholder="e.g. Research Assistant"
          @keydown.enter="saveAsNewAgent"
        >
      </div>
      <div>
        <label class="mb-1 block text-xs text-ink-secondary">Description (optional)</label>
        <input
          v-model="newAgentDescription"
          type="text"
          class="w-full rounded-lg border border-theme-700 bg-theme-800 px-3 py-2 text-sm text-theme-200 outline-none transition-colors placeholder:text-ink-muted focus:border-accent-500"
          placeholder="What does this agent do?"
        >
      </div>
      <div class="space-y-1.5 rounded-lg border border-theme-800 bg-theme-900/50 p-3 text-xs text-ink-secondary">
        <p class="mb-1 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
          Configuration
        </p>
        <p v-if="chatStore.selectedToolNames.length">
          {{ chatStore.selectedToolNames.length }} tool{{ chatStore.selectedToolNames.length === 1 ? '' : 's' }}
        </p>
        <p v-if="chatStore.sessionSubAgentIds.length">
          {{ chatStore.sessionSubAgentIds.length }} sub-agent{{ chatStore.sessionSubAgentIds.length === 1 ? '' : 's' }}
        </p>
        <p v-if="chatStore.sessionMemoryFolderIds.length">
          {{ chatStore.sessionMemoryFolderIds.length }} memory folder{{ chatStore.sessionMemoryFolderIds.length === 1 ? '' : 's' }}
        </p>
        <p v-if="chatStore.sessionSystemPrompt.trim()">
          Custom system prompt
        </p>
      </div>
    </div>
    <template #actions>
      <div class="flex justify-end gap-2">
        <button
          class="px-3 py-1.5 text-sm text-ink-secondary transition-colors hover:text-theme-200"
          @click="saveModalOpen = false"
        >
          Cancel
        </button>
        <button
          :disabled="!newAgentName.trim() || savingAgent"
          class="flex items-center gap-1.5 rounded-lg accent-action bg-accent-600 px-4 py-1.5 text-sm text-accent-on transition-colors hover:bg-accent-500 disabled:opacity-50"
          @click="saveAsNewAgent"
        >
          <Icon
            v-if="savingAgent"
            icon="lucide:loader-2"
            class="h-3.5 w-3.5 animate-spin"
          />
          Create Agent
        </button>
      </div>
    </template>
  </ModalDialog>
</template>
