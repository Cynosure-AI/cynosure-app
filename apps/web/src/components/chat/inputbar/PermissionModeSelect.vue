<script setup lang="ts">
import { computed } from 'vue'
import type { PermissionMode } from '@shared/types'
import { useChatStore } from '../../../stores/chat.store'
import { useAgentDefinitionsStore } from '../../../stores/agent-definitions.store'
import SelectField from '../../shared/SelectField.vue'

const chatStore = useChatStore()
const agentDefs = useAgentDefinitionsStore()
const modeColors: Record<PermissionMode, string> = {
  'read-only': 'text-status-info',
  ask: 'text-status-success',
  auto: 'text-status-warning',
  full: 'text-status-danger',
}

/** An agent with "Run all tools without asking" never asks, whatever the chat says. Only Read Only still applies. */
const agentApprovesAll = computed(() =>
  Boolean(chatStore.activeAgentId && agentDefs.get(chatStore.activeAgentId)?.autoApproveTools))
const effectiveMode = computed<PermissionMode>(() =>
  agentApprovesAll.value && chatStore.permissionMode !== 'read-only' ? 'full' : chatStore.permissionMode)

/** Shown under each mode, so the choice does not need the tooltip. */
const summaries: Record<string, string> = {
  'read-only': 'Can look things up, but changes nothing',
  ask: 'Asks you before every change',
  auto: 'Edits files, asks when something is risky',
  full: 'Runs everything without asking',
}

const groups = computed(() => {
  const overridden = agentApprovesAll.value
  const overriddenTooltip = 'This agent runs all tools without asking. Turn that off under Advanced in the agent to use this mode.'
  return [{
    label: 'Permissions',
    hint: overridden ? 'Set by agent' : undefined,
    options: [
      { value: 'read-only', label: 'Read Only', iconName: 'lucide:eye', iconClass: modeColors['read-only'], tooltip: 'Only reads: read-only tools and commands, and project planning.' },
      { value: 'ask', label: 'Ask', iconName: 'lucide:hand', iconClass: modeColors.ask, disabled: overridden, tooltip: overridden ? overriddenTooltip : 'Reads freely and asks before every change, except with tools you set to Allow.' },
      { value: 'auto', label: 'Auto', iconName: 'lucide:shield-check', iconClass: modeColors.auto, disabled: overridden, tooltip: overridden ? overriddenTooltip : 'Edits files freely. A model reviews commands, deletions and external actions, and asks you when in doubt.' },
      { value: 'full', label: 'Full Access', iconName: 'lucide:zap', iconClass: modeColors.full, tooltip: overridden ? 'This agent runs all tools without asking.' : 'Runs every tool in this chat without asking.' },
    ],
  }]
})

function setPermissionMode(value: string): void {
  chatStore.setPermissionMode(value as PermissionMode).catch((err: unknown) => {
    console.error('[chat] Failed to change tool permissions:', err)
  })
}
</script>

<template>
  <SelectField
    title="Tool permissions"
    aria-label="Tool permissions"
    :model-value="effectiveMode"
    :groups="groups"
    :chevron-class="modeColors[effectiveMode]"
    bare
    mobile-icon-only
    placement="above"
    panel-class="w-80"
    :row-height="48"
    size="sm"
    class="shrink-0"
    @update:model-value="setPermissionMode"
  >
    <template #option="{ option }">
      <span class="min-w-0 flex-1 leading-tight">
        <span class="block truncate">{{ option.label }}</span>
        <span
          class="mt-0.5 block truncate text-xs"
          :class="option.disabled ? 'text-ink-faint' : 'text-ink-muted'"
        >{{ summaries[option.value] }}</span>
      </span>
    </template>
  </SelectField>
</template>
