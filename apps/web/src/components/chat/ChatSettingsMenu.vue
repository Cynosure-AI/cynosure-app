<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { Icon } from '@iconify/vue'
import { useChatStore } from '../../stores/chat.store'
import { useAgentDefinitionsStore } from '../../stores/agent-definitions.store'
import { useCynoStore } from '../../stores/cyno.store'
import { useProviderStore } from '../../stores/provider.store'
import { askConfirm } from '../../composables/useConfirm'
import FormField from '../shared/FormField.vue'
import TextField from '../shared/TextField.vue'
import BaseButton from '../shared/BaseButton.vue'
import Menu from '../shared/Menu.vue'
import MenuItem from '../shared/MenuItem.vue'
import MenuLabel from '../shared/MenuLabel.vue'
import MenuSeparator from '../shared/MenuSeparator.vue'
import ModalDialog from '../shared/ModalDialog.vue'

const emit = defineEmits<{ search: [] }>()

const chatStore = useChatStore()
const agentDefs = useAgentDefinitionsStore()
const providerStore = useProviderStore()
const cyno = useCynoStore()
const router = useRouter()

const buttonRef = ref<HTMLElement | null>(null)
const menuOpen = ref(false)
const saveModalOpen = ref(false)
const newAgentName = ref('')
const newAgentDescription = ref('')
const savingAgent = ref(false)

/** The settings the user changed for this chat, which can become defaults or a new agent. */
const changedFields = computed(() => chatStore.activeAgentId ? chatStore.agentOverrideFields : chatStore.cynoOverrideFields)
const agentName = computed(() => (chatStore.activeAgentId ? agentDefs.get(chatStore.activeAgentId)?.name : cyno.name) ?? 'agent')
const activeConversation = computed(() => chatStore.activeConversation)
const hasActiveChat = computed(() => Boolean(chatStore.activeConversationId))
const activeConversationPinned = computed(() => activeConversation.value?.pinned === true)

async function togglePin(): Promise<void> {
  const conversationId = chatStore.activeConversationId
  if (!conversationId) return
  if (!activeConversation.value) await chatStore.loadConversations()
  const pinned = chatStore.activeConversation?.pinned === true
  await chatStore.pinConversation(conversationId, !pinned)
  await chatStore.loadConversations()
}

function saveToAgent(): void {
  void askConfirm({
    title: `Save to ${agentName.value}?`,
    message: `${agentName.value} will use the settings you changed here in new chats, channels and schedules. Your other chats keep theirs.`,
    detail: `Changes: ${changedFields.value.join(', ')}`,
    confirmLabel: 'Save',
    icon: 'lucide:save',
    action: () => chatStore.applyOverridesToAgent(),
  })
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
      class="flex h-7 w-8 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-theme-800 hover:text-theme-200"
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

      <template v-if="changedFields.length">
        <MenuSeparator />
        <MenuLabel>Agent</MenuLabel>
        <MenuItem
          icon="lucide:save"
          @select="saveToAgent"
        >
          Save to {{ agentName }}
        </MenuItem>
        <MenuItem
          icon="lucide:bot"
          @select="openSaveModal"
        >
          Save as New Agent
        </MenuItem>
      </template>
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
      Creates an agent that works like this chat, with the same tools, sub-agents, memory folders and instructions.
    </p>
    <div class="space-y-3">
      <FormField label="Agent Name">
        <TextField
          v-model="newAgentName"
          placeholder="e.g. Research Assistant"
          @keydown.enter="saveAsNewAgent"
        />
      </FormField>
      <FormField
        label="Description"
        optional
      >
        <TextField
          v-model="newAgentDescription"
          placeholder="What does this agent do?"
        />
      </FormField>
      <div class="space-y-1.5 rounded-lg border border-theme-800 bg-theme-900/50 p-3 text-xs text-ink-secondary">
        <p class="mb-1 text-xs font-medium uppercase tracking-wider text-ink-muted">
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
          Own instructions
        </p>
      </div>
    </div>
    <template #actions>
      <div class="flex justify-end gap-2">
        <BaseButton
          variant="ghost"
          @click="saveModalOpen = false"
        >
          Cancel
        </BaseButton>
        <BaseButton
          variant="primary"
          :loading="savingAgent"
          :disabled="!newAgentName.trim() || savingAgent"
          @click="saveAsNewAgent"
        >
          Create Agent
        </BaseButton>
      </div>
    </template>
  </ModalDialog>
</template>
