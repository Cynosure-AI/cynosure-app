/**
 * Shared behaviour behind PopoverPanel and Menu: where a floating panel goes,
 * and which open panel reacts to Escape, outside clicks, scrolling and resizing.
 */
import type { InjectionKey } from 'vue'

/** Lets a MenuItem close the menu it is in. */
export const menuCloseKey: InjectionKey<() => void> = Symbol('menu-close')

export interface PopoverPoint { x: number; y: number }
/** An element to sit next to, or the pointer position of a right-click. */
export type PopoverAnchor = HTMLElement | PopoverPoint
export type PopoverPlacement = 'below' | 'above' | 'right'
export type PopoverAlign = 'start' | 'center' | 'end'
export type PopoverCloseReason = 'escape' | 'outside' | 'scroll' | 'resize' | 'select' | 'tab'

/** Smallest distance between a panel and the window edge. */
const EDGE = 8
const GAP = 6
/** With less room than this on both sides, a taller panel covers its anchor instead. */
const MIN_ROOM = 240
/** How far a submenu overlaps its parent, so the pointer never crosses a gap. */
const SUBMENU_OVERLAP = 4

interface Box { left: number; top: number; right: number; bottom: number }
interface Size { width: number; height: number }

export interface PopoverPosition {
  left: number
  top?: number
  bottom?: number
  maxHeight: number
}

/**
 * Panels above their anchor are positioned from the bottom, so they keep
 * touching it when their content grows.
 */
export function placePopover(
  anchor: Box | PopoverPoint,
  panel: Size,
  viewport: Size,
  placement: PopoverPlacement = 'below',
  align: PopoverAlign = 'start',
): PopoverPosition {
  const clampLeft = (left: number): number => Math.max(EDGE, Math.min(left, viewport.width - panel.width - EDGE))
  const clampTop = (top: number): number => Math.max(EDGE, Math.min(top, viewport.height - panel.height - EDGE))
  const fullHeight = viewport.height - EDGE * 2

  // A DOMRect also has x and y, so look for what only a box has.
  if (!('right' in anchor)) return { left: clampLeft(anchor.x), top: clampTop(anchor.y), maxHeight: fullHeight }

  if (placement === 'right') {
    const right = anchor.right - SUBMENU_OVERLAP
    const fits = right + panel.width + EDGE <= viewport.width
    return {
      left: clampLeft(fits ? right : anchor.left - panel.width + SUBMENU_OVERLAP),
      top: clampTop(anchor.top - SUBMENU_OVERLAP),
      maxHeight: fullHeight,
    }
  }

  const room = {
    above: Math.max(0, anchor.top - GAP - EDGE),
    below: Math.max(0, viewport.height - anchor.bottom - GAP - EDGE),
  }
  const mostRoom = Math.max(room.above, room.below)
  const covers = mostRoom < MIN_ROOM && panel.height > mostRoom
  const other = placement === 'above' ? 'below' : 'above'
  const side = panel.height > room[placement] && room[other] > room[placement] ? other : placement
  const left = clampLeft(
    align === 'end' ? anchor.right - panel.width
      : align === 'center' ? (anchor.left + anchor.right - panel.width) / 2
        : anchor.left,
  )
  if (covers) return { left, top: clampTop(anchor.top), maxHeight: fullHeight }
  return side === 'above'
    ? { left, bottom: viewport.height - anchor.top + GAP, maxHeight: room.above }
    : { left, top: anchor.bottom + GAP, maxHeight: room.below }
}

/** Where a context menu opens. Keyboard-opened ones carry no pointer position and use the element. */
export function contextMenuAnchor(event: MouseEvent | KeyboardEvent): PopoverAnchor {
  return event instanceof MouseEvent && (event.clientX || event.clientY)
    ? { x: event.clientX, y: event.clientY }
    : event.currentTarget as HTMLElement
}

export interface PopoverLayer {
  contains: (target: Node) => boolean
  dismiss: (reason: PopoverCloseReason) => void
  onScroll: (target: Node) => void
  onResize: () => void
}

/** Open panels, oldest first. A submenu sits above the menu it belongs to. */
const layers: PopoverLayer[] = []

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing) return
  // Only the topmost panel closes; a dialog underneath must not see the key.
  event.preventDefault()
  event.stopImmediatePropagation()
  layers[layers.length - 1]?.dismiss('escape')
}

function dismissOutside(target: Node): void {
  for (const layer of [...layers].reverse()) {
    if (layer.contains(target)) return
    layer.dismiss('outside')
  }
}

function onPointerDown(event: Event): void {
  if (event.target instanceof Node) dismissOutside(event.target)
}

/** Clicks inside an iframe (artifacts) never reach this window, but they take its focus. */
function onWindowBlur(): void {
  if (document.activeElement instanceof HTMLIFrameElement) dismissOutside(document.activeElement)
}

function onScroll(event: Event): void {
  if (event.target instanceof Node) for (const layer of [...layers]) layer.onScroll(event.target)
}

function onResize(): void {
  for (const layer of [...layers]) layer.onResize()
}

/** Registers an open panel and returns the function that removes it again. */
export function addPopoverLayer(layer: PopoverLayer): () => void {
  if (!layers.length) {
    window.addEventListener('keydown', onKeydown, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
  }
  layers.push(layer)
  return () => {
    const index = layers.indexOf(layer)
    if (index < 0) return
    layers.splice(index, 1)
    if (layers.length) return
    window.removeEventListener('keydown', onKeydown, true)
    window.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('resize', onResize)
  }
}
