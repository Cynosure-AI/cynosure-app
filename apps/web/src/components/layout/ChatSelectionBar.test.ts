import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  store: {
    activeConversationId: 'open' as string | null,
    conversationListRevision: 0,
    deleteConversation: vi.fn(), pinConversation: vi.fn(), moveConversation: vi.fn(),
  },
  askConfirm: vi.fn(),
}))
vi.mock('../../stores/chat.store', () => ({ useChatStore: () => mocks.store }))
vi.mock('../../stores/projects.store', () => ({ useProjectsStore: () => ({
  activeProjects: [{ id: 'p1', name: 'Garden' }], load: vi.fn().mockResolvedValue(undefined),
}) }))
vi.mock('../../composables/useConfirm', () => ({ askConfirm: mocks.askConfirm }))

import ChatSelectionBar from './ChatSelectionBar.vue'
import { useChatSelection } from '../../composables/useChatSelection'

const selection = useChatSelection()
const select = (id: string, pinned = false) => selection.toggle({ id, title: `Chat ${id}`, pinned })

beforeEach(() => {
  vi.clearAllMocks()
  selection.clear()
  mocks.store.conversationListRevision = 0
})

test('deletes all but pinned chats, the open one last, and can go on after a failure', async () => {
  let answer!: (confirmed: boolean) => void
  mocks.askConfirm.mockReturnValue(new Promise<boolean>(resolve => { answer = resolve }))
  const wrapper = mount(ChatSelectionBar)
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
  select('open'); select('a'); select('kept', true); select('b')
  await flushPromises()
  expect(wrapper.get('[role="status"]').text()).toBe('4 selected')

  await wrapper.get('[aria-label="Delete selected chats"]').trigger('click')
  const question = mocks.askConfirm.mock.calls[0][0]
  expect(question).toMatchObject({ title: 'Delete 3 chats?', detail: 'Chat open, Chat a, Chat b' })
  expect(question.message).toContain('1 pinned chat is kept')

  mocks.store.deleteConversation.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
  await expect(question.action()).rejects.toThrow('offline')
  await question.action()
  expect(mocks.store.deleteConversation.mock.calls.flat()).toEqual(['a', 'b', 'b', 'open'])
  answer(true)
  await flushPromises()
  expect(selection.selecting.value).toBe(false)
  wrapper.unmount()
})

test('pins the rest of a mixed selection and moves chats to a project', async () => {
  const wrapper = mount(ChatSelectionBar, { attachTo: document.body })
  select('a', true); select('b')
  await flushPromises()
  await wrapper.get('[aria-label="Pin selected chats"]').trigger('click')
  await flushPromises()
  expect(mocks.store.pinConversation.mock.calls).toEqual([['b', true]])
  expect(mocks.store.conversationListRevision).toBe(1)

  select('a')
  await flushPromises()
  await wrapper.get('[aria-label="Move selected chats to a project"]').trigger('click')
  await flushPromises()
  ;[...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Garden'))!.click()
  await flushPromises()
  expect(mocks.store.moveConversation).toHaveBeenCalledExactlyOnceWith('a', 'p1')
  wrapper.unmount()
})

test('Escape clears the selection, but not from a text field', async () => {
  const wrapper = mount(ChatSelectionBar, { attachTo: document.body })
  select('a')
  await flushPromises()
  const field = document.body.appendChild(document.createElement('textarea'))
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(selection.selecting.value).toBe(true)
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(selection.selecting.value).toBe(false)
  field.remove()
  wrapper.unmount()
})
