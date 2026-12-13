import { mount } from '@vue/test-utils'
import { expect, test } from 'vitest'
import TabBar from './TabBar.vue'

test('arrow keys, Home and End move between tabs and take the focus along', async () => {
  const wrapper = mount(TabBar, { attachTo: document.body, props: {
    tabs: ['one', 'two', 'three'].map((value) => ({ value, label: value })),
    modelValue: 'one',
    'onUpdate:modelValue': (value: string) => wrapper.setProps({ modelValue: value }),
  } })
  const press = async (key: string) => {
    await wrapper.get('[aria-selected="true"]').trigger('keydown', { key })
    await new Promise((resolve) => setTimeout(resolve))
    expect(document.activeElement).toBe(wrapper.get('[aria-selected="true"]').element)
    return wrapper.get('[aria-selected="true"]').text()
  }
  expect(await press('ArrowRight')).toBe('two')
  expect(await press('End')).toBe('three')
  expect(await press('ArrowRight')).toBe('one')
  expect(await press('ArrowLeft')).toBe('three')
  expect(await press('Home')).toBe('one')
  wrapper.unmount()
})
