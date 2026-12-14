/**
 * What every dialog needs: it lies above the dialogs that were open before it,
 * only the topmost one reacts to the keyboard, Tab stays inside, and the focus
 * goes back to where it was.
 */
import { computed, nextTick, onBeforeUnmount, shallowRef, watch, type ComputedRef, type Ref } from 'vue'

/** Open dialogs, topmost last. */
const openDialogs = shallowRef<readonly symbol[]>([])

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

interface DialogOptions {
  open: () => boolean
  panel: Ref<HTMLElement | null>
  onEscape: () => void
  /** Focus the panel itself instead of its first control. It needs `tabindex="-1"`. */
  focusPanel?: boolean
}

export function useDialog({ open, panel, onEscape, focusPanel }: DialogOptions): {
  /** For the element that covers the window. */
  layerStyle: ComputedRef<{ zIndex: string }>
  isTopmost: () => boolean
} {
  const key = Symbol('dialog')
  let previouslyFocused: HTMLElement | null = null

  const isTopmost = (): boolean => openDialogs.value.at(-1) === key

  function onKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || !isTopmost()) return
    if (event.key === 'Escape') {
      event.preventDefault()
      onEscape()
      return
    }
    if (event.key !== 'Tab' || !panel.value) return

    const focusable = [...panel.value.querySelectorAll<HTMLElement>(FOCUSABLE)]
      .filter((element) => !element.hidden && element.getClientRects().length > 0)
    const first = focusable[0] ?? panel.value
    const last = focusable.at(-1) ?? panel.value
    const active = document.activeElement
    const outside = !panel.value.contains(active)
    if (event.shiftKey ? active === first || active === panel.value || outside : active === last || outside) {
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus()
    }
  }

  function show(): void {
    openDialogs.value = [...openDialogs.value, key]
    document.addEventListener('keydown', onKeydown)
    void nextTick(() => {
      if (!openDialogs.value.includes(key)) return
      // Only now: a menu that opened this dialog has just closed and given focus back to its button.
      previouslyFocused = document.activeElement as HTMLElement | null
      // `data-autofocus` marks a better start than the first control.
      const first = focusPanel
        ? null
        : panel.value?.querySelector<HTMLElement>('[data-autofocus]') ?? panel.value?.querySelector<HTMLElement>(FOCUSABLE)
      ;(first ?? panel.value)?.focus()
    })
  }

  function hide(): void {
    if (!openDialogs.value.includes(key)) return
    openDialogs.value = openDialogs.value.filter((other) => other !== key)
    document.removeEventListener('keydown', onKeydown)
    previouslyFocused?.focus()
    previouslyFocused = null
  }

  watch(open, (value) => value ? show() : hide(), { immediate: true })
  onBeforeUnmount(hide)

  return {
    layerStyle: computed(() => ({
      zIndex: `calc(var(--z-index-dialog) + ${Math.max(0, openDialogs.value.indexOf(key))})`,
    })),
    isTopmost,
  }
}
