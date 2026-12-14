import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import Menu from './Menu.vue'
import MenuItem from './MenuItem.vue'
import ModalDialog from './ModalDialog.vue'

const onSelect = vi.fn()
const onDialogClose = vi.fn()

const Host = defineComponent({
  components: { SharedMenu: Menu, MenuItem, ModalDialog },
  props: { inDialog: Boolean },
  setup() {
    return { open: ref(false), subOpen: ref(false), button: ref(null), sub: ref(null), onSelect, onDialogClose }
  },
  template: `
    <ModalDialog :show="inDialog" title="Dialog" @close="onDialogClose" />
    <button ref="button" data-test="trigger" @click="open = !open">Options</button>
    <button data-test="elsewhere">Elsewhere</button>
    <SharedMenu :open="open" :anchor="button" label="Options" data-test="menu" @close="open = false">
      <MenuItem @select="onSelect('first')">First</MenuItem>
      <MenuItem disabled @select="onSelect('disabled')">Disabled</MenuItem>
      <MenuItem :checked="true" keep-open @select="onSelect('toggle')">Toggle</MenuItem>
      <MenuItem ref="sub" keep-open @select="subOpen = true">More</MenuItem>
    </SharedMenu>
    <SharedMenu :open="open && subOpen" :anchor="sub?.element" label="More" data-test="submenu" @close="subOpen = false">
      <MenuItem @select="onSelect('nested')">Nested</MenuItem>
    </SharedMenu>
  `,
})

const find = (name: string) => document.querySelector<HTMLElement>(`[data-test="${name}"]`)
const item = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')]
  .find((element) => element.textContent?.trim() === label)!
const focused = () => document.activeElement?.textContent?.trim()
let wrapper: ReturnType<typeof mount>

async function press(key: string): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  document.activeElement!.dispatchEvent(event)
  await flushPromises()
  return event
}

async function openMenu(inDialog = false): Promise<void> {
  wrapper = mount(Host, { attachTo: document.body, props: { inDialog }, global: { stubs: { Icon: true } } })
  await flushPromises()
  find('trigger')!.focus()
  find('trigger')!.click()
  await flushPromises()
}

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { wrapper.unmount() })

test('focuses the first item and moves with the arrow keys, skipping disabled items', async () => {
  await openMenu()
  expect(focused()).toBe('First')
  expect((await press('ArrowDown')).defaultPrevented).toBe(true)
  expect(focused()).toBe('Toggle')
  await press('End')
  expect(focused()).toBe('More')
  await press('ArrowDown')
  expect(focused()).toBe('First')
  await press('ArrowUp')
  expect(focused()).toBe('More')
  await press('Home')
  expect(focused()).toBe('First')
})

test('choosing an item runs it, closes the menu and returns focus to the button', async () => {
  await openMenu()
  item('First').click()
  await flushPromises()
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('first')
  expect(find('menu')).toBeNull()
  expect(document.activeElement).toBe(find('trigger'))
})

test('a keep-open choice leaves the menu open', async () => {
  await openMenu()
  expect(item('Toggle').getAttribute('role')).toBe('menuitemcheckbox')
  expect(item('Toggle').getAttribute('aria-checked')).toBe('true')
  item('Toggle').click()
  await flushPromises()
  expect(onSelect).toHaveBeenCalledWith('toggle')
  expect(find('menu')).not.toBeNull()
})

test('Escape works wherever focus is and closes only the topmost layer', async () => {
  await openMenu(true)
  expect(focused()).toBe('First')
  item('More').click()
  await flushPromises()
  expect(focused()).toBe('Nested')

  // Back to the item it belongs to, even if another one had focus when it opened.
  await press('Escape')
  expect(find('submenu')).toBeNull()
  expect(focused()).toBe('More')

  ;(document.activeElement as HTMLElement).blur()
  await press('Escape')
  expect(find('menu')).toBeNull()
  expect(onDialogClose).not.toHaveBeenCalled()

  await press('Escape')
  expect(onDialogClose).toHaveBeenCalledOnce()
})

test('closes on an outside press, but the trigger toggles and a submenu counts as inside', async () => {
  await openMenu()
  item('More').click()
  await flushPromises()
  const down = async (element: HTMLElement) => {
    element.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await flushPromises()
  }
  await down(item('Nested'))
  expect(find('menu')).not.toBeNull()
  await down(item('First'))
  expect(find('submenu')).toBeNull()
  expect(find('menu')).not.toBeNull()

  await down(find('trigger')!)
  expect(find('menu')).not.toBeNull()
  find('trigger')!.click()
  await flushPromises()
  expect(find('menu')).toBeNull()

  find('trigger')!.click()
  await flushPromises()
  await down(find('elsewhere')!)
  expect(find('menu')).toBeNull()
})

test('closes on Tab and when the page around its button scrolls, not when something else does', async () => {
  await openMenu()
  find('elsewhere')!.dispatchEvent(new Event('scroll'))
  await flushPromises()
  expect(find('menu')).not.toBeNull()
  document.dispatchEvent(new Event('scroll'))
  await flushPromises()
  expect(find('menu')).toBeNull()

  find('trigger')!.click()
  await flushPromises()
  expect((await press('Tab')).defaultPrevented).toBe(false)
  expect(find('menu')).toBeNull()
})
