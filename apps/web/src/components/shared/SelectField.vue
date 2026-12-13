<script setup lang="ts" generic="T extends string | number">
/**
 * The standard dropdown. Pass `options`, or `groups` for headings. The list
 * opens in a popover, so dialogs and scrolling areas never cut it off. `class`
 * sizes the field, everything else goes to its button.
 */
import { computed, nextTick, ref, useId, watch } from 'vue'
import { Icon } from '@iconify/vue'
import PopoverPanel from './PopoverPanel.vue'
import { useFieldAttrs } from './formField'
import { matchesSearch, type SelectOption, type SelectOptionGroup } from './select'
import type { PopoverAlign } from './popover'

defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<{
  modelValue?: T
  options?: SelectOption<T>[]
  groups?: SelectOptionGroup<T>[]
  placeholder?: string
  /** Shown while nothing is selected. */
  placeholderIcon?: string
  /** Replaces the selected option's label in the closed field. */
  selectedLabel?: string
  size?: 'sm' | 'md'
  /** Looks like text instead of a field, for toolbars. */
  bare?: boolean
  /** With `bare`: only the icon on phones. */
  mobileIconOnly?: boolean
  chevronClass?: string
  disabled?: boolean
  filterable?: boolean
  /** Renders only the visible rows, for lists with hundreds of options. Needs a fixed `panelClass` width. */
  virtualized?: boolean
  placement?: 'below' | 'above'
  align?: PopoverAlign
  /** Width of the list. It is never narrower than the field. */
  panelClass?: string
  maxHeight?: number
}>(), {
  modelValue: undefined,
  options: undefined,
  groups: undefined,
  placeholder: 'Select…',
  placeholderIcon: undefined,
  selectedLabel: undefined,
  size: 'md',
  chevronClass: 'text-ink-muted',
  placement: 'below',
  align: 'start',
  panelClass: 'max-w-[min(28rem,calc(100vw-1rem))]',
  maxHeight: 320,
})

const emit = defineEmits<{
  'update:modelValue': [value: T]
  'option-action': [option: SelectOption<T>]
  'open-change': [open: boolean]
}>()

const listId = `select-${useId()}`
const fieldAttrs = useFieldAttrs()
const open = ref(false)
const trigger = ref<HTMLButtonElement | null>(null)
const list = ref<HTMLElement | null>(null)
const query = ref('')
/** The highlighted row, as a position: the same value can be listed twice (favorites). */
const active = ref(-1)
const scrollTop = ref(0)
const viewHeight = ref(props.maxHeight)

const allGroups = computed<SelectOptionGroup<T>[]>(() => props.groups ?? [{ options: props.options ?? [] }])
const selected = computed(() => allGroups.value.flatMap(group => group.options).find(option => option.value === props.modelValue))
const shownGroups = computed(() => query.value.trim()
  ? allGroups.value
    .map(group => ({
      ...group,
      options: group.options.filter(option => matchesSearch(`${group.label ?? ''} ${option.label} ${option.tooltip ?? ''}`, query.value)),
    }))
    .filter(group => group.options.length)
  : allGroups.value)
const rows = computed(() => shownGroups.value.flatMap(group => group.options))
const hasIcons = computed(() => rows.value.some(option => option.imgSrc || option.iconName))

const GROUP_HEIGHT = 30
const OVERSCAN = 240
const rowHeight = computed(() => props.size === 'sm' ? 28 : 34)

/** Each group with the rows to render and the space the others would take. */
const layout = computed(() => {
  const from = scrollTop.value - OVERSCAN
  const to = scrollTop.value + viewHeight.value + OVERSCAN
  let start = 0
  let top = 0
  return shownGroups.value.map((group) => {
    const count = group.options.length
    const header = group.label ? GROUP_HEIGHT : 0
    let first = 0
    let last = count
    if (props.virtualized) {
      const rowsTop = top + header
      first = Math.min(count, Math.max(0, Math.floor((from - rowsTop) / rowHeight.value)))
      last = Math.max(first, Math.min(count, Math.ceil((to - rowsTop) / rowHeight.value)))
    }
    const result = {
      label: group.label,
      options: group.options.slice(first, last),
      start: start + first,
      before: first * rowHeight.value,
      after: (count - last) * rowHeight.value,
    }
    start += count
    top += header + count * rowHeight.value
    return result
  })
})

function optionId(index: number): string {
  return `${listId}-${index}`
}

function onScroll(): void {
  if (!list.value) return
  scrollTop.value = list.value.scrollTop
  viewHeight.value = list.value.clientHeight || props.maxHeight
}

async function scrollToActive(block: ScrollLogicalPosition = 'nearest'): Promise<void> {
  await nextTick()
  if (active.value < 0 || !list.value) return
  if (props.virtualized) {
    // The row may not be rendered yet, so bring its position into view first.
    let top = 0
    let left = active.value
    for (const group of shownGroups.value) {
      top += group.label ? GROUP_HEIGHT : 0
      if (left < group.options.length) break
      top += group.options.length * rowHeight.value
      left -= group.options.length
    }
    top += left * rowHeight.value
    const { scrollTop: current, clientHeight } = list.value
    if (top < current || top + rowHeight.value > current + clientHeight) {
      list.value.scrollTop = block === 'center' ? top - clientHeight / 2 : top < current ? top : top + rowHeight.value - clientHeight
    }
    onScroll()
    await nextTick()
  }
  document.getElementById(optionId(active.value))?.scrollIntoView?.({ block })
}

function show(): void {
  if (open.value || props.disabled) return
  query.value = ''
  scrollTop.value = 0
  active.value = rows.value.findIndex(option => option.value === props.modelValue)
  open.value = true
  emit('open-change', true)
}

function hide(): void {
  if (!open.value) return
  open.value = false
  emit('open-change', false)
}

/** Runs once the panel has its place. Without a filter the focus stays on the field. */
function initialFocus(panel: HTMLElement): HTMLElement | null {
  void scrollToActive('center')
  return props.filterable ? panel.querySelector('input') : null
}

function choose(option: SelectOption<T> | undefined): void {
  if (!option || option.disabled) return
  hide()
  if (option.value !== props.modelValue) emit('update:modelValue', option.value)
}

/** Moves to the next enabled row and wraps around at the ends. */
function move(from: number, step: 1 | -1): void {
  const count = rows.value.length
  for (let i = 1; i <= count; i++) {
    const index = (from + step * i + count * 2) % count
    if (rows.value[index].disabled) continue
    active.value = index
    void scrollToActive()
    return
  }
}

let typed = ''
let typedAt = 0
/** Like a native dropdown: typing jumps to the option that starts with it. */
function typeAhead(key: string): void {
  const now = Date.now()
  typed = now - typedAt > 700 ? key.toLowerCase() : typed + key.toLowerCase()
  typedAt = now
  show()
  const index = rows.value.findIndex(option => !option.disabled && option.label.toLowerCase().startsWith(typed))
  if (index < 0) return
  active.value = index
  void scrollToActive()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || props.disabled) return
  const printable = event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey
  if (!open.value) {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) show()
    else if (printable && props.filterable) {
      show()
      query.value = event.key
    } else if (printable) typeAhead(event.key)
    else return
    event.preventDefault()
    return
  }
  if (event.key === 'ArrowDown') move(active.value, 1)
  else if (event.key === 'ArrowUp') move(Math.max(active.value, 0), -1)
  else if (event.key === 'Enter') choose(rows.value[active.value])
  else if (event.key === 'Tab') {
    // Continue from the field, not from the end of the page where the list lives.
    trigger.value?.focus()
    hide()
    return
  } else if (props.filterable) return
  else if (event.key === ' ') choose(rows.value[active.value])
  else if (event.key === 'Home') move(-1, 1)
  else if (event.key === 'End') move(rows.value.length, -1)
  else if (printable) typeAhead(event.key)
  else return
  event.preventDefault()
}

watch(query, () => {
  if (list.value) list.value.scrollTop = 0
  scrollTop.value = 0
  active.value = -1
  if (rows.value.length) move(-1, 1)
})
// Saving can lock the form while the list is open.
watch(() => props.disabled, (disabled) => { if (disabled) hide() })
// Options can arrive while the list is open; keep the highlight on a real row.
watch(() => rows.value.length, (count) => {
  if (active.value >= count) active.value = count - 1
})

const TAG_CLASSES: Record<NonNullable<SelectOption['tagVariant']>, string> = {
  default: 'bg-violet-500/10 text-status-violet',
  cyan: 'bg-cyan-500/10 text-cyan-400',
  green: 'bg-emerald-500/10 text-status-success',
  blue: 'bg-blue-500/10 text-blue-400',
  amber: 'bg-amber-500/10 text-amber-400',
  rose: 'bg-rose-500/10 text-rose-400',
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
      role="combobox"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-controls="open ? listId : undefined"
      :aria-activedescendant="open && !filterable && active >= 0 ? optionId(active) : undefined"
      :disabled="disabled"
      class="flex w-full select-none items-center text-left"
      :class="[
        size === 'sm' ? 'h-8 gap-1.5 px-2.5 text-xs' : 'h-9 gap-2 px-3 text-sm',
        bare ? 'rounded-lg text-theme-300 hover:text-theme-100' : 'field',
      ]"
      @click="open ? hide() : show()"
      @keydown="onKeydown"
      @keyup.space.prevent
    >
      <img
        v-if="selected?.imgSrc"
        :src="selected.imgSrc"
        class="h-4 w-4 shrink-0 rounded-sm object-contain"
        alt=""
      >
      <Icon
        v-else-if="selected?.iconName || (!selected && placeholderIcon)"
        :icon="selected?.iconName || placeholderIcon!"
        class="h-3.5 w-3.5 shrink-0"
        :class="selected?.iconClass || 'text-ink-secondary'"
      />
      <span
        class="min-w-0 truncate"
        :class="[
          mobileIconOnly ? 'max-md:sr-only md:flex-1' : 'flex-1',
          !selected && !selectedLabel && 'text-ink-muted',
        ]"
      >{{ selectedLabel ?? selected?.label ?? placeholder }}</span>
      <Icon
        icon="lucide:chevron-down"
        class="h-3.5 w-3.5 shrink-0 transition-transform duration-150"
        :class="[chevronClass, { 'rotate-180': open, 'max-md:hidden': mobileIconOnly }]"
      />
    </button>

    <PopoverPanel
      :open="open"
      :anchor="trigger"
      label="Options"
      role="none"
      match-width
      :placement="placement"
      :align="align"
      :max-height="maxHeight"
      :initial-focus="initialFocus"
      class="flex flex-col overflow-hidden!"
      :class="panelClass"
      @close="hide"
    >
      <div
        v-if="filterable"
        class="flex shrink-0 items-center gap-2 border-b border-theme-800 px-3"
      >
        <Icon
          icon="lucide:search"
          class="h-3.5 w-3.5 shrink-0 text-ink-muted"
        />
        <input
          v-model="query"
          type="text"
          role="combobox"
          aria-label="Search options"
          aria-expanded="true"
          aria-autocomplete="list"
          :aria-controls="listId"
          :aria-activedescendant="active >= 0 ? optionId(active) : undefined"
          placeholder="Search…"
          autocomplete="off"
          spellcheck="false"
          class="w-full min-w-0 bg-transparent py-2 text-theme-100 outline-none placeholder:text-ink-muted"
          :class="size === 'sm' ? 'text-xs' : 'text-sm'"
          @keydown="onKeydown"
        >
      </div>
      <div
        :id="listId"
        ref="list"
        role="listbox"
        aria-label="Options"
        class="min-h-0 overflow-y-auto p-1"
        :class="size === 'sm' ? 'text-xs' : 'text-sm'"
        @scroll="onScroll"
        @mousedown.prevent
      >
        <p
          v-if="!rows.length"
          class="px-2.5 py-2 text-ink-muted"
        >
          {{ query ? 'No results' : 'Nothing to choose from' }}
        </p>
        <template
          v-for="(group, groupIndex) in layout"
          :key="groupIndex"
        >
          <div
            v-if="group.label"
            class="sticky -top-1 z-1 flex items-center bg-theme-900 px-2 text-[10px] font-semibold uppercase tracking-wider text-ink-muted"
            :style="{ height: `${GROUP_HEIGHT}px` }"
          >
            {{ group.label }}
          </div>
          <div
            v-else-if="groupIndex > 0"
            class="-mt-px border-t border-theme-800"
          />
          <div
            v-if="group.before"
            :style="{ height: `${group.before}px` }"
          />
          <div
            v-for="(option, index) in group.options"
            :id="optionId(group.start + index)"
            :key="group.start + index"
            role="option"
            :aria-selected="option.value === modelValue"
            :aria-disabled="option.disabled || undefined"
            :title="option.tooltip"
            :data-value="option.value"
            class="group/option flex items-center gap-2 rounded-lg px-2"
            :class="[
              option.disabled ? 'text-ink-faint' : 'cursor-pointer',
              !option.disabled && (option.value === modelValue ? 'text-theme-100' : 'text-theme-300'),
              !option.disabled && group.start + index === active && 'bg-theme-800',
            ]"
            :style="{ height: `${rowHeight}px` }"
            @click="choose(option)"
            @mousemove="!option.disabled && (active = group.start + index)"
          >
            <span
              v-if="hasIcons"
              class="flex h-4 w-4 shrink-0 items-center justify-center"
            >
              <img
                v-if="option.imgSrc"
                :src="option.imgSrc"
                class="h-4 w-4 rounded-sm object-contain"
                alt=""
              >
              <Icon
                v-else-if="option.iconName"
                :icon="option.iconName"
                class="h-3.5 w-3.5"
                :class="option.disabled ? 'text-ink-faint' : option.iconClass || 'text-ink-secondary'"
              />
            </span>
            <span class="min-w-0 flex-1 truncate">{{ option.label }}</span>
            <Icon
              v-if="option.tagIconName"
              :icon="option.tagIconName"
              class="h-3.5 w-3.5 shrink-0 text-status-warning"
              :title="option.tag"
            />
            <span
              v-else-if="option.tag"
              class="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
              :class="TAG_CLASSES[option.tagVariant ?? 'default']"
            >{{ option.tag }}</span>
            <button
              v-if="option.actionIconName"
              type="button"
              tabindex="-1"
              :title="option.actionLabel"
              :aria-label="option.actionLabel"
              class="flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
              :class="option.actionActive
                ? 'text-status-warning [&>svg]:fill-current'
                : 'text-ink-muted hover:text-status-warning sm:opacity-0 sm:group-hover/option:opacity-100'"
              @click.stop="emit('option-action', option)"
            >
              <Icon
                :icon="option.actionIconName"
                class="h-3.5 w-3.5"
              />
            </button>
            <Icon
              v-if="option.value === modelValue"
              icon="lucide:check"
              class="h-3.5 w-3.5 shrink-0 text-accent-fg"
            />
          </div>
          <div
            v-if="group.after"
            :style="{ height: `${group.after}px` }"
          />
        </template>
      </div>
    </PopoverPanel>
  </div>
</template>
