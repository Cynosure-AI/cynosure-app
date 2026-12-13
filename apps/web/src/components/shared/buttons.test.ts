import { mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import BaseButton from './BaseButton.vue'
import IconButton from './IconButton.vue'

describe('BaseButton', () => {
  it('does not submit a form unless asked to', () => {
    expect(mount(BaseButton).attributes('type')).toBe('button')
    expect(mount(BaseButton, { props: { type: 'submit' } }).attributes('type')).toBe('submit')
  })

  it('blocks clicks while loading', async () => {
    const wrapper = mount(BaseButton, { props: { loading: true } })
    expect(wrapper.attributes('disabled')).toBeDefined()
    expect(wrapper.attributes('aria-busy')).toBe('true')
    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toBeUndefined()
  })

  it('renders a link when it has a destination', () => {
    const wrapper = mount(BaseButton, {
      props: { to: '/chat' },
      slots: { default: 'Return to chat' },
      global: { stubs: { RouterLink: RouterLinkStub } },
    })
    expect(wrapper.findComponent(RouterLinkStub).props('to')).toBe('/chat')
    expect(wrapper.find('button').exists()).toBe(false)
    expect(wrapper.text()).toBe('Return to chat')
  })
})

describe('IconButton', () => {
  it('uses its label as the accessible name and tooltip', () => {
    const wrapper = mount(IconButton, { props: { icon: 'lucide:x', label: 'Close' } })
    expect(wrapper.attributes('aria-label')).toBe('Close')
    expect(wrapper.attributes('title')).toBe('Close')
    expect(wrapper.attributes('type')).toBe('button')
  })
})
