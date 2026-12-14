<script setup lang="ts">
/**
 * What the row of the highlighted model has no room for, below the list. It
 * follows the pointer and the arrow keys. Phones have neither and need the room.
 */
import { computed } from 'vue'
import { formatContextLength, formatReleaseDate, modelCapabilities, type ModelRowData } from '../../../utils/model-summary'
import { modelPricingSummary } from '../../../utils/model-pricing'

const props = defineProps<{
  label?: string
  data?: ModelRowData
  /** The highlighted row can be added to or removed from the favorites. */
  favorite?: boolean
}>()

const model = computed(() => props.data?.model)
const abilities = computed(() => [
  ...modelCapabilities(model.value).map(item => item.label),
  ...(model.value?.contextLength ? [`${formatContextLength(model.value.contextLength)} context`] : []),
  ...(model.value?.releasedAt ? [`Released ${formatReleaseDate(model.value.releasedAt)}`] : []),
].join(' · '))
const prices = computed(() => {
  const kind = props.data?.price?.kind
  if (kind === 'local') return 'Runs on your own hardware'
  if (kind === 'free') return 'Free'
  if (kind === 'unknown') return model.value ? 'The provider does not list a price' : ''
  if (!model.value) return ''
  if (props.data?.price?.text === 'Varies') return 'The price depends on the model it picks'
  const summary = modelPricingSummary(model.value)
  return [...summary.tokenRows, ...summary.mediaRows, ...summary.extraRows, ...summary.skuRows]
    .map(row => `${row.label}: ${row.value}`)
    .join(' · ')
})
</script>

<template>
  <div
    data-testid="model-details"
    class="shrink-0 border-t border-theme-800 px-3 py-2 text-xs leading-4 max-sm:hidden [@media(max-height:560px)]:hidden"
  >
    <div class="flex h-4 items-center gap-3">
      <span class="min-w-0 flex-1 truncate font-medium text-theme-200">{{ data?.id || label }}</span>
      <span
        v-if="favorite"
        class="shrink-0 text-xs text-ink-muted pointer-coarse:hidden"
      ><kbd class="font-[inherit]">Shift+Enter</kbd> favorite</span>
    </div>
    <p class="mt-0.5 h-4 truncate text-ink-secondary">
      {{ abilities }}
    </p>
    <p
      class="h-4 truncate text-ink-muted"
      :title="prices"
    >
      {{ prices }}
    </p>
  </div>
</template>
