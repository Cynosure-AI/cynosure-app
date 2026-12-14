<script setup lang="ts">
/**
 * A floating panel next to a button or at the pointer. It renders into <body>,
 * stays inside the window, closes on Escape and outside clicks, and gives focus
 * back when it closes. For a list of actions use Menu, which builds on this.
 *
 * The parent owns `open`; `close` says why the panel wants to close.
 */
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { CSSProperties } from 'vue'
import {
  addPopoverLayer,
  placePopover,
  type PopoverAlign,
  type PopoverAnchor,
  type PopoverCloseReason,
  type PopoverPlacement,
} from './popover'

defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<{
  open: boolean
  anchor?: PopoverAnchor | null
  label: string
  placement?: PopoverPlacement
  align?: PopoverAlign
  /** `none` when the content has its own role, such as a list of options. */
  role?: 'dialog' | 'menu' | 'none'
  /** At least as wide as the anchor. */
  matchWidth?: boolean
  maxHeight?: number
  /** Close when the anchor scrolls or the window resizes, instead of following the anchor. */
  transient?: boolean
  /** What gets focus on open: the panel by default, nothing when this returns null. */
  initialFocus?: (panel: HTMLElement) => HTMLElement | null
}>(), {
  anchor: null,
  placement: 'below',
  align: 'start',
  role: 'dialog',
  maxHeight: Infinity,
  transient: false,
  initialFocus: (panel: HTMLElement) => panel,
})

const emit = defineEmits<{ close: [reason: PopoverCloseReason] }>()

const START: CSSProperties = { left: '0px', top: '0px' }
const panelRef = ref<HTMLElement | null>(null)
const style = ref<CSSProperties>(START)
let naturalHeight = 0
let origin: Element | null = null
let returnFocus: HTMLElement | null = null
let removeLayer: (() => void) | null = null
let observer: ResizeObserver | null = null

function minWidth(): string | undefined {
  return props.matchWidth && props.anchor instanceof HTMLElement ? `${props.anchor.offsetWidth}px` : undefined
}

function place(): void {
  const panel = panelRef.value
  if (!panel || !props.anchor) return
  const position = placePopover(
    props.anchor instanceof HTMLElement ? props.anchor.getBoundingClientRect() : props.anchor,
    { width: panel.offsetWidth, height: Math.min(naturalHeight, props.maxHeight) },
    { width: window.innerWidth, height: window.innerHeight },
    props.placement,
    props.align,
  )
  style.value = {
    minWidth: minWidth(),
    left: `${position.left}px`,
    top: position.top === undefined ? undefined : `${position.top}px`,
    bottom: position.bottom === undefined ? undefined : `${position.bottom}px`,
    maxHeight: `${Math.min(position.maxHeight, props.maxHeight)}px`,
  }
}

async function onOpen(): Promise<void> {
  if (removeLayer) return
  returnFocus = props.anchor instanceof HTMLElement && props.anchor.matches('button, [tabindex]')
    ? props.anchor
    : document.activeElement as HTMLElement | null
  origin = props.anchor instanceof HTMLElement || !props.anchor
    ? props.anchor
    : document.elementFromPoint?.(props.anchor.x, props.anchor.y) ?? document.body
  style.value = { ...START, minWidth: minWidth() }
  removeLayer = addPopoverLayer({
    contains: (target) => Boolean(panelRef.value?.contains(target))
      || (props.anchor instanceof HTMLElement && props.anchor.contains(target)),
    dismiss: (reason) => emit('close', reason),
    onScroll: (target) => {
      if (origin && !target.contains(origin)) return
      if (props.transient) emit('close', 'scroll')
      else place()
    },
    onResize: () => props.transient ? emit('close', 'resize') : place(),
  })
  await nextTick()
  const panel = panelRef.value
  if (!panel || !removeLayer) return
  naturalHeight = panel.offsetHeight
  place()
  if (typeof ResizeObserver !== 'undefined') {
    // Content can change width after opening; the height is limited by CSS.
    let width = panel.offsetWidth
    observer = new ResizeObserver(() => {
      if (panel.offsetWidth === width) return
      width = panel.offsetWidth
      place()
    })
    observer.observe(panel)
  }
  focus()
}

function focus(): void {
  if (panelRef.value) props.initialFocus(panelRef.value)?.focus({ preventScroll: true })
}

defineExpose({ focus })

/** Runs while the panel is still in the page, so focus can move before it is lost. */
function onClose(): void {
  if (!removeLayer) return
  removeLayer()
  removeLayer = null
  observer?.disconnect()
  observer = null
  const active = document.activeElement
  if (active === document.body || panelRef.value?.contains(active)) returnFocus?.focus({ preventScroll: true })
  returnFocus = null
  origin = null
}

watch(() => props.open && Boolean(props.anchor), (open) => {
  if (open) void onOpen()
  else onClose()
}, { immediate: true })

watch(() => props.anchor, () => {
  if (removeLayer) place()
})

onBeforeUnmount(onClose)
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-active-class="transition-opacity duration-100 ease-out"
      enter-from-class="opacity-0"
      leave-active-class="pointer-events-none transition-opacity duration-75 ease-in"
      leave-to-class="opacity-0"
    >
      <div
        v-if="open && anchor"
        ref="panelRef"
        v-bind="$attrs"
        :role="role"
        :aria-label="role === 'none' ? undefined : label"
        tabindex="-1"
        class="fixed z-popover overflow-y-auto rounded-xl border border-theme-700 bg-theme-900 text-theme-200 shadow-2xl shadow-black/40 outline-none"
        :style="style"
      >
        <slot />
      </div>
    </Transition>
  </Teleport>
</template>
