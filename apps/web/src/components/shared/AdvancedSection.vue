<script setup lang="ts">
/**
 * Folds away settings most people never need. `changed` says how many of them
 * differ from the default, so a folded section does not hide that; `summary`
 * replaces it with other text, or with the slot of the same name. Set `open` when something inside was asked for,
 * such as by the settings search.
 */
import { ref, watch } from 'vue'
import CollapsibleSection from './CollapsibleSection.vue'

const props = withDefaults(defineProps<{
  label?: string
  changed?: number
  summary?: string
  open?: boolean
}>(), {
  label: 'Advanced',
  changed: 0,
  summary: '',
})

const expanded = ref(props.open)
watch(() => props.open, (open) => { expanded.value = open })
</script>

<template>
  <div>
    <CollapsibleSection
      v-model="expanded"
      :header-label="label"
    >
      <template #header-extra>
        <slot name="summary">
          <span
            v-if="summary || changed"
            class="text-xs text-ink-muted"
          >{{ summary || `${changed} changed` }}</span>
        </slot>
      </template>
      <div class="mt-3 space-y-4">
        <slot />
      </div>
    </CollapsibleSection>
  </div>
</template>
