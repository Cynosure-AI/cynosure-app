<script setup lang="ts" generic="T extends string">
import { nextTick, onMounted, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'

export interface TabDef<V extends string = string> {
  value: V
  label: string
  icon?: string
  badge?: string | number
  /** Tooltip explaining what the badge counts. */
  badgeTitle?: string
  warning?: string
}

const props = defineProps<{
  tabs: TabDef<T>[]
  modelValue: T
}>()

const emit = defineEmits<{
  'update:modelValue': [value: T]
}>()

const root = ref<HTMLElement | null>(null)
const selectedTab = () => root.value?.querySelector<HTMLElement>('[aria-selected="true"]')

/** A narrow screen scrolls the tabs; keep the selected one in view. Moves only the bar, not the page. */
function showSelected(): void {
  const bar = root.value
  const tab = selectedTab()
  if (!bar || !tab) return
  const start = tab.offsetLeft - bar.offsetLeft
  if (start < bar.scrollLeft) bar.scrollLeft = start
  else if (start + tab.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = start + tab.offsetWidth - bar.clientWidth
}
onMounted(showSelected)
watch(() => props.modelValue, () => void nextTick(showSelected))

/** Tab reaches only the selected tab; the arrow keys, Home and End move between them. */
async function onKeydown(event: KeyboardEvent): Promise<void> {
  const current = props.tabs.findIndex((tab) => tab.value === props.modelValue)
  const last = props.tabs.length - 1
  const target = {
    ArrowRight: current === last ? 0 : current + 1,
    ArrowLeft: current <= 0 ? last : current - 1,
    Home: 0,
    End: last,
  }[event.key]
  if (target === undefined || !props.tabs[target]) return
  event.preventDefault()
  emit('update:modelValue', props.tabs[target].value)
  await nextTick()
  // Routed pages change the tab a moment later, so the target is focused by position.
  root.value?.querySelectorAll<HTMLElement>('[role="tab"]')[target]?.focus()
}
</script>

<template>
  <div
    ref="root"
    role="tablist"
    class="w-full flex gap-1 border-b border-theme-800 overflow-x-auto overflow-y-hidden scrollbar-none"
    @keydown="onKeydown"
  >
    <button
      v-for="tab in props.tabs"
      :key="tab.value"
      type="button"
      role="tab"
      :aria-selected="modelValue === tab.value"
      :tabindex="modelValue === tab.value ? 0 : -1"
      class="shrink-0 whitespace-nowrap flex items-center gap-2 px-4 py-2.5 text-sm transition-colors border-b-2 -mb-px"
      :class="modelValue === tab.value
        ? 'text-accent-fg border-accent-400'
        : 'text-ink-muted border-transparent hover:text-theme-300'"
      @click="emit('update:modelValue', tab.value)"
    >
      <Icon
        v-if="tab.icon"
        :icon="tab.icon"
        class="w-4 h-4"
      />
      <slot :name="`tab-icon-${tab.value}`" />
      {{ tab.label }}
      <span
        v-if="tab.badge != null && tab.badge !== '' && tab.badge !== 0"
        class="text-xs px-1.5 py-0.5 rounded-full bg-theme-700 text-theme-300"
        :title="tab.badgeTitle"
      >
        {{ tab.badge }}
      </span>
      <Icon
        v-if="tab.warning"
        icon="lucide:alert-triangle"
        class="h-3.5 w-3.5 shrink-0 text-status-warning"
        :title="tab.warning"
        :aria-label="tab.warning"
      />
    </button>
  </div>
</template>
