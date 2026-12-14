import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, test, vi } from 'vitest'
import { mountConfirmDialog } from '../../test/confirm'
import SaveBar from './SaveBar.vue'

const press = (key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true, ...init })
  window.dispatchEvent(event)
  return event
}

afterEach(() => { vi.useRealTimers(); document.body.innerHTML = '' })

test('shows only while there is something to save, and confirms a save briefly', async () => {
  vi.useFakeTimers()
  const wrapper = mount(SaveBar, { props: { dirty: false } })
  expect(wrapper.find('[role="group"]').exists()).toBe(false)

  await wrapper.setProps({ dirty: true })
  expect(wrapper.get('[role="status"]').text()).toBe('Unsaved changes')
  await wrapper.get('[data-testid="save"]').trigger('click')
  expect(wrapper.emitted('save')).toHaveLength(1)

  await wrapper.setProps({ saving: true })
  expect(wrapper.get('[data-testid="save"]').attributes('disabled')).toBeDefined()
  await wrapper.setProps({ saving: false, dirty: false })
  await wrapper.vm.$nextTick()
  expect(wrapper.get('[role="status"]').text()).toBe('Saved')
  expect(wrapper.find('button').exists()).toBe(false)
  vi.advanceTimersByTime(2000)
  await wrapper.vm.$nextTick()
  expect(wrapper.find('[role="group"]').exists()).toBe(false)
  wrapper.unmount()
})

test('a failed save shows why instead of "Saved"', async () => {
  const wrapper = mount(SaveBar, { props: { dirty: true, saving: true } })
  await wrapper.setProps({ saving: false, error: 'Changes were not saved: offline' })
  expect(wrapper.get('[role="alert"]').text()).toBe('Changes were not saved: offline')
  expect(wrapper.text()).not.toContain('Saved')
  wrapper.unmount()
})

test('Ctrl+S saves, but not while something is missing', async () => {
  const wrapper = mount(SaveBar, { props: { dirty: false } })
  expect(press('s', { ctrlKey: true }).defaultPrevented).toBe(false)
  await wrapper.setProps({ dirty: true, problem: 'Enter a name.' })
  expect(wrapper.text()).toContain('Enter a name.')
  expect(press('s', { ctrlKey: true }).defaultPrevented).toBe(true)
  expect(wrapper.emitted('save')).toBeUndefined()
  await wrapper.setProps({ problem: '' })
  press('s', { metaKey: true })
  expect(wrapper.emitted('save')).toHaveLength(1)
  wrapper.unmount()
})

test('discarding asks first', async () => {
  const wrapper = mount(SaveBar, { props: { dirty: true } })
  const question = mountConfirmDialog()
  const discard = () => wrapper.findAll('button').find(button => button.text() === 'Discard')!.trigger('click')
  await discard()
  await flushPromises()
  await question.click('Keep editing')
  expect(wrapper.emitted('discard')).toBeUndefined()
  await discard()
  await flushPromises()
  await question.click('Discard changes')
  expect(wrapper.emitted('discard')).toHaveLength(1)
  wrapper.unmount()
})
