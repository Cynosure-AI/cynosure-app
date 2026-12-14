<script setup lang="ts">
/**
 * What to do with the selected items. Put it last in the scrolling content: it
 * floats at the bottom while the list is longer than the page. The slot holds
 * the actions. Escape clears the selection.
 */
import { onBeforeUnmount, watch } from 'vue'
import BaseButton from './BaseButton.vue'
import IconButton from './IconButton.vue'

const props = defineProps<{
  count: number
  /** How many could be selected. Offers "Select all" while there are more. */
  total?: number
  /** Fixed in place instead of floating, for narrow columns such as the sidebar. */
  docked?: boolean
}>()

const emit = defineEmits<{ selectAll: []; clear: [] }>()

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
  const target = event.target as HTMLElement | null
  // In a field or a dialog, Escape belongs to that.
  if (target?.matches?.('input:not([type="checkbox"]), textarea, select, [contenteditable="true"]')) return
  if (document.querySelector('[aria-modal="true"]')) return
  emit('clear')
}

watch(() => props.count > 0, (shown) => {
  if (shown) window.addEventListener('keydown', onKeydown)
  else window.removeEventListener('keydown', onKeydown)
}, { immediate: true })
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div
    v-if="count"
    :class="docked ? 'px-2 pb-2' : 'pointer-events-none sticky bottom-4 z-floating mt-4 flex justify-center'"
  >
    <div
      role="group"
      aria-label="Selection"
      class="pointer-events-auto flex max-w-full items-center gap-0.5 rounded-xl border border-theme-700 bg-theme-900 p-1"
      :class="docked ? 'w-full' : 'shadow-xl shadow-black/25 max-sm:w-full max-sm:flex-wrap'"
    >
      <span
        role="status"
        class="shrink-0 px-2.5 text-xs font-medium tabular-nums text-theme-200"
        :class="docked ? 'mr-auto' : 'max-sm:mr-auto'"
      >{{ count }} selected</span>
      <BaseButton
        v-if="total !== undefined && count < total"
        variant="ghost"
        size="sm"
        class="shrink-0"
        @click="emit('selectAll')"
      >
        Select all {{ total }}
      </BaseButton>
      <!-- On phones the actions get a line of their own. -->
      <div :class="docked ? 'contents' : 'flex flex-wrap gap-0.5 max-sm:order-last max-sm:basis-full sm:contents'">
        <slot />
      </div>
      <IconButton
        icon="lucide:x"
        label="Clear selection"
        @click="emit('clear')"
      />
    </div>
  </div>
</template>
