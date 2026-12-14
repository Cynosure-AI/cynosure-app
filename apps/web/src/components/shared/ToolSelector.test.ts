import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { useAgentStore, type ToolInfo } from '../../stores/agent-runtime.store'
import ToolSelector from './ToolSelector.vue'
import { memoryAutomaticToolStates } from '../../utils/internal-tools'

describe('ToolSelector', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  test('supports keyboard-accessible group selection with mixed and checked states', async () => {
    const store = useAgentStore()
    store.availableTools = [tool('builtin::read_file', 'read_file'), tool('builtin::write_file', 'write_file')]
    const wrapper = mount(ToolSelector, { props: { modelValue: ['builtin::read_file'] } })
    const group = wrapper.get<HTMLInputElement>('input[aria-label="Toggle all Built-In tools"]')

    expect(group.element.indeterminate).toBe(true)
    await group.trigger('change')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([['builtin::read_file', 'builtin::write_file']])
    await wrapper.setProps({ modelValue: ['builtin::read_file', 'builtin::write_file'] })
    expect(group.element.indeterminate).toBe(false)
    expect(group.element.checked).toBe(true)
    await group.trigger('change')
    expect(wrapper.emitted('update:modelValue')?.[1]).toEqual([[]])
  })

  test('shows each tool with its description and approval, and enables all selectable ones', async () => {
    const store = useAgentStore()
    const approve = vi.spyOn(store, 'setToolApproval').mockResolvedValue()
    store.availableTools = [tool('builtin::read_file', 'read_file'), tool('builtin::memory_create', 'memory_create')]
    const wrapper = mount(ToolSelector, { props: { modelValue: [] } })

    await wrapper.get('button[aria-expanded="false"]').trigger('click')
    expect(wrapper.get('li').text()).toContain('What read_file does')
    await wrapper.get('button[aria-label="read_file: asks before running"]').trigger('click')
    expect(approve).toHaveBeenCalledWith('read_file', true)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    await wrapper.findAll('button').find(button => button.text() === 'Enable all')!.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[['builtin::read_file']]])
  })

  test.each(['memory_create', 'memory_patch', 'memory_move', 'memory_delete', 'memory_folder'])('automatically enables %s with a memory folder', async (name) => {
    const store = useAgentStore()
    store.availableTools = [tool(`builtin:memory::${name}`, name)]
    const wrapper = mount(ToolSelector, {
      props: {
        modelValue: [],
        automaticToolStates: memoryAutomaticToolStates(true),
      },
    })

    await wrapper.get('section button').trigger('click')
    const checkbox = wrapper.get('li input[type="checkbox"]')
    expect(checkbox.attributes('disabled')).toBeDefined()
    expect((checkbox.element as HTMLInputElement).checked).toBe(true)

    await wrapper.setProps({ automaticToolStates: memoryAutomaticToolStates(false) })
    expect((checkbox.element as HTMLInputElement).checked).toBe(false)
  })
})

function tool(key: string, name: string): ToolInfo {
  return {
    key,
    name,
    executionName: name,
    description: `What ${name} does`,
    parameters: {},
    autoApprove: false,
    usesDefaultApproval: true,
    namespace: { id: 'builtin', label: 'Built-In' },
    ambiguous: false,
  }
}
