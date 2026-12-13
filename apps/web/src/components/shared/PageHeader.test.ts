import { mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import PageHeader from './PageHeader.vue'

const global = { stubs: { RouterLink: RouterLinkStub } }

describe('PageHeader', () => {
  it('shows the title, description, actions and tabs of a page', () => {
    const wrapper = mount(PageHeader, {
      props: { title: 'Library', description: 'Your files' },
      slots: { actions: '<button>Refresh</button>', tabs: '<div role="tablist" />' },
      global,
    })
    expect(wrapper.get('h1').text()).toBe('Library')
    expect(wrapper.text()).toContain('Your files')
    expect(wrapper.findAll('button')).toHaveLength(1)
    expect(wrapper.find('[role="tablist"]').exists()).toBe(true)
    expect(wrapper.findComponent(RouterLinkStub).exists()).toBe(false)
  })

  it('links back from a detail page and shows the actions once', () => {
    const wrapper = mount(PageHeader, {
      props: { title: 'Website', backTo: { name: 'projects' }, backLabel: 'Projects' },
      slots: { actions: '<button>New chat</button>' },
      global,
    })
    const back = wrapper.getComponent(RouterLinkStub)
    expect(back.props('to')).toEqual({ name: 'projects' })
    expect(back.attributes('aria-label')).toBe('Back to Projects')
    expect(wrapper.findAll('button')).toHaveLength(1)
  })
})
