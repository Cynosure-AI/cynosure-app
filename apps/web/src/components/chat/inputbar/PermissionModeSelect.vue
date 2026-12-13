<script setup lang="ts">
import type { PermissionMode } from '@shared/types'
import { useChatStore } from '../../../stores/chat.store'
import SelectField from '../../shared/SelectField.vue'

const chatStore = useChatStore()
const modeColors: Record<PermissionMode, string> = {
  'read-only': 'text-status-info',
  edit: 'text-status-success',
  auto: 'text-status-warning',
  full: 'text-status-danger',
}
const groups = [{
  label: 'Permissions',
  options: [
    { value: 'read-only', label: 'Read Only', iconName: 'lucide:eye', iconClass: modeColors['read-only'], tooltip: 'Offers read-only tools and project planning.' },
    { value: 'edit', label: 'Edit', iconName: 'lucide:pencil', iconClass: modeColors.edit, tooltip: 'Runs reads and file edits without asking; asks before deleting, overwriting, and other destructive tools.' },
    { value: 'auto', label: 'Auto', iconName: 'lucide:shield-check', iconClass: modeColors.auto, tooltip: 'Runs safe tools and asks before the rest.' },
    { value: 'full', label: 'Full Access', iconName: 'lucide:zap', iconClass: modeColors.full, tooltip: 'Runs every tool in this chat without asking.' },
  ],
}]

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
    :model-value="chatStore.permissionMode"
    :groups="groups"
    :chevron-class="modeColors[chatStore.permissionMode]"
    bare
    mobile-icon-only
    placement="above"
    panel-class="w-48"
    size="sm"
    class="shrink-0"
    @update:model-value="setPermissionMode"
  />
</template>
