import { describe, expect, test } from 'vitest'
import { contextMenuAnchor, placePopover } from './popover'

const viewport = { width: 1000, height: 800 }
const panel = { width: 200, height: 300 }
const box = (left: number, top: number, width = 40, height = 20) => new DOMRect(left, top, width, height)

describe('placePopover', () => {
  test('opens below its button, and above it when there is no room', () => {
    expect(placePopover(box(100, 100), panel, viewport)).toEqual({ left: 100, top: 126, maxHeight: 666 })
    // Positioned from the bottom edge, so a growing panel keeps touching its button.
    expect(placePopover(box(100, 700), panel, viewport)).toEqual({ left: 100, bottom: 106, maxHeight: 686 })
  })

  test('takes the roomier side when neither fits, and limits the height to it', () => {
    const tall = { width: 200, height: 900 }
    expect(placePopover(box(100, 300), tall, viewport, 'above')).toMatchObject({ top: 326, maxHeight: 466 })
  })

  test('covers its button when neither side has room for a useful panel', () => {
    const phone = { width: 800, height: 380 }
    expect(placePopover(box(100, 180), panel, phone, 'above')).toEqual({ left: 100, top: 72, maxHeight: 364 })
    // A small menu still fits next to it.
    expect(placePopover(box(100, 180), { width: 200, height: 120 }, phone, 'above')).toMatchObject({ bottom: 206 })
  })

  test('aligns to either edge or the centre and stays inside the window', () => {
    expect(placePopover(box(500, 100), panel, viewport, 'below', 'end').left).toBe(340)
    expect(placePopover(box(500, 100), panel, viewport, 'below', 'center').left).toBe(420)
    expect(placePopover(box(980, 100), panel, viewport).left).toBe(792)
    expect(placePopover(box(0, 100), panel, viewport, 'below', 'end').left).toBe(8)
  })

  test('opens at the pointer, shifted to fit', () => {
    expect(placePopover({ x: 50, y: 60 }, panel, viewport)).toMatchObject({ left: 50, top: 60 })
    expect(placePopover({ x: 990, y: 790 }, panel, viewport)).toMatchObject({ left: 792, top: 492 })
  })

  test('puts a submenu on whichever side has room', () => {
    expect(placePopover(box(100, 100, 200), panel, viewport, 'right').left).toBe(296)
    expect(placePopover(box(780, 100, 200), panel, viewport, 'right').left).toBe(584)
  })
})

test('a context menu opened by keyboard is anchored to its element', () => {
  const row = document.createElement('div')
  let anchor: unknown
  row.addEventListener('contextmenu', (event) => { anchor = contextMenuAnchor(event) })
  row.dispatchEvent(new MouseEvent('contextmenu', { clientX: 12, clientY: 34 }))
  expect(anchor).toEqual({ x: 12, y: 34 })
  row.dispatchEvent(new MouseEvent('contextmenu'))
  expect(anchor).toBe(row)
})
