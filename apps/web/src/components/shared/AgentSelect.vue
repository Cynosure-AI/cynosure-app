<script setup lang="ts">
import { computed } from 'vue'
import SelectField from './SelectField.vue'
import type { SelectOptionGroup } from './select'
import type { AgentDefinition } from '../../api/types'
import { agentAvatarSrc } from '../../utils/avatar'

const props = withDefaults(
  defineProps<{
    modelValue: string
    agents: AgentDefinition[]
    /** Prepend an entry with value='' representing "no specific agent" */
    includeDefault?: boolean
    /** Label for the default entry */
    defaultLabel?: string
    /** Icon for the default entry */
    defaultIcon?: string
    /** Image for the default entry; takes precedence over `defaultIcon`. */
    defaultImgSrc?: string
    /**
     * When set, agents are placed in a labeled group with this label.
     * Useful when pairing with a "Default" entry in a separate group above.
     */
    agentsGroupLabel?: string
    placeholder?: string
    size?: 'sm' | 'md'
    disabled?: boolean
  }>(),
  {
    includeDefault: false,
    defaultLabel: 'Default',
    defaultIcon: 'lucide:message-square',
    agentsGroupLabel: undefined,
    placeholder: 'Select an agent…',
    size: 'md',
  },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

function agentSort(a: AgentDefinition, b: AgentDefinition): number {
  if (a.favorite !== b.favorite) return a.favorite ? -1 : 1
  return (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name)
}

const groups = computed((): SelectOptionGroup[] => {
  const sorted = [...props.agents].sort(agentSort)

  const agentOptions = sorted.map((a) => {
    return {
      value: a.id,
      label: a.name,
      imgSrc: agentAvatarSrc(a.name, a.iconUrl, a.avatar),
      tooltip: a.description || undefined,
      tagIconName: a.favorite ? 'lucide:star' : undefined,
      tag: a.favorite ? 'Favorite' : (a.subAgents?.length ? `+${a.subAgents.length}` : undefined),
    }
  })

  if (props.includeDefault) {
    const defaultOption = {
      value: '',
      label: props.defaultLabel,
      iconName: props.defaultImgSrc ? undefined : props.defaultIcon,
      imgSrc: props.defaultImgSrc,
    }
    return [
      { options: [defaultOption] },
      { label: props.agentsGroupLabel, options: agentOptions },
    ]
  }

  return [{ label: props.agentsGroupLabel, options: agentOptions }]
})
</script>

<template>
  <SelectField
    :model-value="modelValue"
    :groups="groups"
    :placeholder="placeholder"
    placeholder-icon="lucide:bot"
    :size="size"
    :disabled="disabled"
    filterable
    @update:model-value="emit('update:modelValue', $event)"
  />
</template>
