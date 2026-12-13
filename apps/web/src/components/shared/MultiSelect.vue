<script setup lang="ts">
/** A dropdown for several choices. Works like SelectField, but stays open while choosing. */
import { computed, ref } from 'vue'
import { Icon } from '@iconify/vue'
import PopoverPanel from './PopoverPanel.vue'
import { useFieldAttrs } from './formField'
import { matchesSearch } from './select'

defineOptions({ inheritAttrs: false })

export interface MultiSelectOption {
  value: string
  label: string
  /** Optional secondary text shown to the right */
  hint?: string
}

const props = withDefaults(
  defineProps<{
    modelValue: string[]
    options: MultiSelectOption[]
    placeholder?: string
    /** Minimum number of selected items (default: 0) */
    minSelected?: number
    disabled?: boolean
    /** Show Select All / Unselect All actions inside the dropdown. */
    showBulkActions?: boolean
    /** Summary shown when every available option is selected. */
    allSelectedLabel?: string
  }>(),
  {
    placeholder: 'Select...',
    minSelected: 0,
    allSelectedLabel: '',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string[]]
}>()

const isOpen = ref(false)
const trigger = ref<HTMLButtonElement | null>(null)
const fieldAttrs = useFieldAttrs()
const filterQuery = ref('')

const filteredOptions = computed(() => filterQuery.value.trim()
  ? props.options.filter(option => matchesSearch(`${option.label} ${option.value}`, filterQuery.value))
  : props.options)

const summary = computed(() => {
  if (
    props.allSelectedLabel
    && props.options.length > 0
    && props.options.every((option) => props.modelValue.includes(option.value))
  ) return props.allSelectedLabel
  const labels = props.modelValue.map(
    (v) => props.options.find((o) => o.value === v)?.label ?? v,
  )
  if (labels.length === 0) return props.placeholder
  if (labels.length <= 2) return labels.join(', ')
  return `${labels[0]}, ${labels[1]} +${labels.length - 2} more`
})

function isSelected(value: string) {
  return props.modelValue.includes(value)
}

function toggle(value: string) {
  let next: string[]
  if (isSelected(value)) {
    next = props.modelValue.filter((v) => v !== value)
    if (next.length < props.minSelected) return
  } else {
    next = [...props.modelValue, value]
  }
  emit('update:modelValue', next)
}

function selectAll() {
  emit('update:modelValue', props.options.map((option) => option.value))
}

function unselectAll() {
  emit('update:modelValue', props.options.slice(0, props.minSelected).map((option) => option.value))
}

function open() {
  filterQuery.value = ''
  isOpen.value = true
}

function checkboxes(panel: Element): HTMLElement[] {
  return [...panel.querySelectorAll<HTMLElement>('input')]
}

/** Arrow keys move between the filter and the choices; Space switches one. */
function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const list = checkboxes(event.currentTarget as Element)
  const index = list.indexOf(document.activeElement as HTMLElement)
  event.preventDefault()
  list[(index + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus()
}
</script>

<template>
  <div
    class="min-w-0"
    :class="$attrs.class"
    :style="($attrs.style as string)"
  >
    <button
      ref="trigger"
      v-bind="fieldAttrs"
      type="button"
      aria-haspopup="dialog"
      :aria-expanded="isOpen"
      :disabled="disabled"
      class="field flex h-9 w-full items-center gap-2 px-3 text-left text-sm"
      @click="isOpen ? (isOpen = false) : open()"
      @keydown.down.prevent="open"
    >
      <span class="min-w-0 flex-1 truncate">{{ summary }}</span>
      <Icon
        icon="lucide:chevron-down"
        class="h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-150"
        :class="{ 'rotate-180': isOpen }"
      />
    </button>

    <PopoverPanel
      :open="isOpen"
      :anchor="trigger"
      label="Options"
      match-width
      :max-height="320"
      :initial-focus="panel => checkboxes(panel)[0] ?? panel"
      class="flex max-w-[min(28rem,calc(100vw-1rem))] flex-col overflow-hidden!"
      @close="isOpen = false"
      @keydown="onKeydown"
    >
      <div
        v-if="showBulkActions && options.length"
        class="flex shrink-0 items-center justify-between gap-2 border-b border-theme-800 px-3 py-2"
      >
        <button
          type="button"
          class="text-xs text-accent-fg hover:underline"
          @click="selectAll"
        >
          Select All
        </button>
        <button
          type="button"
          class="text-xs text-ink-secondary hover:text-theme-200"
          @click="unselectAll"
        >
          Unselect All
        </button>
      </div>

      <div
        v-if="options.length > 8"
        class="flex shrink-0 items-center gap-2 border-b border-theme-800 px-3"
      >
        <Icon
          icon="lucide:search"
          class="h-3.5 w-3.5 shrink-0 text-ink-muted"
        />
        <input
          v-model="filterQuery"
          type="text"
          placeholder="Search…"
          aria-label="Search options"
          class="w-full min-w-0 bg-transparent py-2 text-sm text-theme-100 outline-none placeholder:text-ink-muted"
        >
      </div>

      <div class="min-h-0 overflow-y-auto p-1">
        <label
          v-for="opt in filteredOptions"
          :key="opt.value"
          class="flex h-8.5 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm text-theme-300 hover:bg-theme-800 has-focus-visible:bg-theme-800"
        >
          <input
            type="checkbox"
            :checked="isSelected(opt.value)"
            class="accent-accent-500"
            @change="toggle(opt.value)"
          >
          <span class="min-w-0 flex-1 truncate">{{ opt.label }}</span>
          <span
            v-if="opt.hint"
            class="shrink-0 text-xs text-ink-muted"
          >{{ opt.hint }}</span>
        </label>
        <p
          v-if="!filteredOptions.length"
          class="px-2.5 py-2 text-sm text-ink-muted"
        >
          {{ filterQuery ? 'No results' : 'Nothing to choose from' }}
        </p>
      </div>
    </PopoverPanel>
  </div>
</template>
