import { mount } from '@vue/test-utils'
import { expect, test } from 'vitest'
import AdvancedSection from './AdvancedSection.vue'

const render = (props = {}) => mount(AdvancedSection, {
  props,
  slots: { default: '<p>Hidden setting</p>' },
  global: { stubs: { Icon: true } },
})

test('stays folded, says how many settings were changed, and opens when a search asks for it', async () => {
  const wrapper = render({ changed: 2 })
  expect(wrapper.text()).toContain('Advanced')
  expect(wrapper.text()).toContain('2 changed')
  expect(wrapper.get('button').attributes('aria-expanded')).toBe('false')

  // The same instance is reused when the search changes.
  await wrapper.setProps({ open: true })
  expect(wrapper.get('button').attributes('aria-expanded')).toBe('true')
  expect(wrapper.text()).toContain('Hidden setting')
})

test('shows no count when nothing was changed, and prefers a summary', async () => {
  const wrapper = render()
  expect(wrapper.text()).not.toContain('changed')
  await wrapper.setProps({ changed: 1, summary: '3 selected' })
  expect(wrapper.text()).toContain('3 selected')
  expect(wrapper.text()).not.toContain('changed')
})
