import { ref } from 'vue'
import { expect, test } from 'vitest'
import { useSelection } from './useSelection'
import { useChatSelection } from './useChatSelection'
import { nameList } from '../utils/selection'

test('Shift extends from the last plain click, in the shown order', () => {
  const order = ref(['a', 'b', 'c', 'd', 'e'])
  const selection = useSelection(() => order.value)
  selection.toggle('b')
  selection.toggle('d', true)
  expect(selection.visibleIds.value).toEqual(['b', 'c', 'd'])
  selection.toggle('a', true)
  expect(selection.visibleIds.value).toEqual(['a', 'b', 'c', 'd'])
  expect(selection.someSelected.value).toBe(true)

  // After clearing there is nothing to extend from.
  selection.clear()
  selection.toggle('e', true)
  expect(selection.selectedIds.value).toEqual(['e'])
})

test('what a filter hides stays selected but is not acted on', () => {
  const order = ref(['a', 'b', 'c'])
  const selection = useSelection(() => order.value)
  selection.selectAll()
  order.value = ['b']
  expect(selection.visibleIds.value).toEqual(['b'])
  expect(selection.allSelected.value).toBe(true)
  selection.toggleAll()
  order.value = ['a', 'b', 'c']
  expect(selection.visibleIds.value).toEqual(['a', 'c'])
})

test('a plain click opens a chat until one is selected, then selects', () => {
  const selection = useChatSelection()
  const list = ['a', 'b', 'c'].map(id => ({ id, title: id, pinned: 0 }))
  const click = (keys: MouseEventInit = {}) => new MouseEvent('click', keys)
  expect(selection.handleClick(click(), list[0], list)).toBe(false)
  expect(selection.handleClick(click({ ctrlKey: true }), list[0], list)).toBe(true)
  expect(selection.handleClick(click({ shiftKey: true }), list[2], list)).toBe(true)
  expect(selection.chats.value.map(chat => chat.id)).toEqual(['a', 'b', 'c'])

  // Every list sees the same selection, and taking back the last one ends it.
  const other = useChatSelection()
  for (const chat of list) expect(other.handleClick(click(), chat, list)).toBe(true)
  expect(selection.selecting.value).toBe(false)
})

test('long name lists are cut short, but never to leave out just one', () => {
  expect(nameList(['a', 'b', 'c', 'd', 'e'])).toBe('a, b, c, d, e')
  expect(nameList(['a', 'b', 'c', 'd', 'e', 'f'])).toBe('a, b, c, d and 2 more')
})
