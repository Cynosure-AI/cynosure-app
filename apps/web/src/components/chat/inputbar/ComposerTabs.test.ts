import { flushPromises, mount } from '@vue/test-utils'
import { expect, test, vi } from 'vitest'
import type { ProjectDto } from '@shared/types'

const setConversationProject = vi.hoisted(() => vi.fn())
vi.mock('../../../stores/chat.store', () => ({ useChatStore: () => ({ activeProjectId: 'garden', setConversationProject }) }))
vi.mock('../../../stores/projects.store', () => ({ useProjectsStore: () => ({ load: vi.fn().mockResolvedValue(undefined) }) }))

import ComposerTabs from './ComposerTabs.vue'

const project = { id: 'garden', name: 'Garden Planner' } as ProjectDto

test('a chip opens its page of the menu, and its × takes the choice back', async () => {
  const remove = vi.fn()
  const wrapper = mount(ComposerTabs, { props: { project, chips: [
    { id: 'mcp:docs', label: 'Docs', title: 'Tools from Docs', icon: 'lucide:plug', panel: 'tools', toolNamespace: 'mcp:docs', removeLabel: 'Remove Docs', remove },
  ] } })
  await wrapper.get('[title="Project: Garden Planner"]').trigger('click')
  await wrapper.get('[title="Tools from Docs"]').trigger('click')
  expect(wrapper.emitted('open')).toEqual([['project'], ['tools', 'mcp:docs']])
  expect(remove).not.toHaveBeenCalled()
  await wrapper.get('[aria-label="Remove Docs"]').trigger('click')
  expect(remove).toHaveBeenCalledOnce()
})

test('says why a project could not be removed', async () => {
  setConversationProject.mockRejectedValueOnce(new Error('Server unreachable'))
  const wrapper = mount(ComposerTabs, { props: { project, chips: [] } })
  await wrapper.get('[aria-label="Remove project Garden Planner from this chat"]').trigger('click')
  await flushPromises()
  expect(setConversationProject).toHaveBeenCalledWith(null)
  expect(wrapper.get('[role="alert"]').text()).toBe('Server unreachable')
})
