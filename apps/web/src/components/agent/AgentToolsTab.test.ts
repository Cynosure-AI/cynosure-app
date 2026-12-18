import { shallowMount } from '@vue/test-utils'
import { expect, test, vi } from 'vitest'
import type { AgentDefinition } from '../../api/types'
import AdvancedSection from '../shared/AdvancedSection.vue'
import ToolSelector from '../shared/ToolSelector.vue'
import AgentToolsTab from './AgentToolsTab.vue'

vi.mock('../../stores/agent-health.store', () => ({ useAgentHealthStore: () => ({ validate: () => ({ tools: [] }) }) }))

const render = (changes: Partial<AgentDefinition>) => shallowMount(AgentToolsTab, {
  props: { agent: { tools: [], subAgents: [], memoryFolders: [], autoToolRouting: true, ...changes } as unknown as AgentDefinition },
})

test('automatic tools fold the list away, but say how many tools are always included', async () => {
  const wrapper = render({ tools: ['search', 'shell'] })
  expect(wrapper.getComponent(AdvancedSection).props('summary')).toBe('2 selected')

  await wrapper.findAll('input[type="radio"]')[1].trigger('change')
  expect(wrapper.emitted('update')).toEqual([['autoToolRouting', false]])
})

test('choosing tools by hand shows the list right away', () => {
  const wrapper = render({ autoToolRouting: false, tools: ['search'] })
  expect(wrapper.findComponent(AdvancedSection).exists()).toBe(false)
  expect(wrapper.getComponent(ToolSelector).props('modelValue')).toEqual(['search'])
})
