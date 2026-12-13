<script setup lang="ts">
/**
 * A list of actions or choices: PopoverPanel plus arrow keys. Fill it with
 * MenuItem, MenuLabel and MenuSeparator. Attributes land on the panel, so give
 * it a width with `class="w-48"`.
 */
import { provide, ref, watch } from 'vue'
import PopoverPanel from './PopoverPanel.vue'
import { menuCloseKey, type PopoverAlign, type PopoverAnchor, type PopoverCloseReason, type PopoverPlacement } from './popover'

const props = withDefaults(defineProps<{
  open: boolean
  anchor?: PopoverAnchor | null
  label: string
  placement?: PopoverPlacement
  align?: PopoverAlign
  maxHeight?: number
  /** Off for a submenu opened by hovering, which must not take focus from its parent. */
  autofocus?: boolean
}>(), {
  anchor: null,
  placement: 'below',
  align: 'start',
  maxHeight: undefined,
  autofocus: true,
})

const emit = defineEmits<{ close: [reason: PopoverCloseReason] }>()

const panel = ref<InstanceType<typeof PopoverPanel> | null>(null)
const ITEMS = '[role^="menuitem"]:not(:disabled)'

provide(menuCloseKey, () => emit('close', 'select'))

function items(panel: Element): HTMLElement[] {
  return [...panel.querySelectorAll<HTMLElement>(ITEMS)]
}

/** A list of choices starts at the current one. */
function initialFocus(panel: HTMLElement): HTMLElement | null {
  if (!props.autofocus) return null
  return panel.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]:not(:disabled)')
    ?? items(panel)[0]
    ?? panel
}

// A submenu that opened on hover takes focus once it is clicked or entered by keyboard.
watch(() => props.autofocus, (autofocus) => {
  if (autofocus && props.open) panel.value?.focus()
}, { flush: 'post' })

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Tab') return emit('close', 'tab')
  const list = items(event.currentTarget as Element)
  const index = list.indexOf(document.activeElement as HTMLElement)
  const next = event.key === 'ArrowDown' ? list[(index + 1) % list.length]
    : event.key === 'ArrowUp' ? list[index <= 0 ? list.length - 1 : index - 1]
      : event.key === 'Home' ? list[0]
        : event.key === 'End' ? list[list.length - 1]
          : undefined
  if (!next) return
  event.preventDefault()
  next.focus()
}

/** The highlight follows the pointer, so there is never a second one left behind. */
function onPointerMove(event: PointerEvent): void {
  if (event.pointerType !== 'mouse') return
  const item = (event.target as Element).closest<HTMLElement>(ITEMS)
  if (item && item !== document.activeElement) item.focus({ preventScroll: true })
}
</script>

<template>
  <PopoverPanel
    ref="panel"
    :open="open"
    :anchor="anchor"
    :label="label"
    :placement="placement"
    :align="align"
    :max-height="maxHeight"
    role="menu"
    transient
    :initial-focus="initialFocus"
    class="p-1.5"
    @close="emit('close', $event)"
    @keydown="onKeydown"
    @pointermove="onPointerMove"
    @contextmenu.prevent
  >
    <slot />
  </PopoverPanel>
</template>
