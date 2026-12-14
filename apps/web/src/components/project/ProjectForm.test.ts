import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import ProjectForm, { type ProjectDraft } from './ProjectForm.vue'
import type { SelectOption } from '../shared/select'

vi.mock('../../stores/chat.store', () => ({ useChatStore: () => ({ memoryFolders: [
  { id: 'root', name: 'Uncategorized', folderPath: '', isUncategorized: true },
  { id: 'cooking', name: 'Cooking', folderPath: 'Areas/Cooking', isUncategorized: false },
] }) }))
vi.mock('../../stores/agent-definitions.store', () => ({ useAgentDefinitionsStore: () => ({ agents: [] }) }))
vi.mock('../../stores/cyno.store', () => ({ useCynoStore: () => ({ name: 'Cyno', brandIconUrl: '' }) }))

const draft = ref<ProjectDraft>()

function mountForm() {
  const wrapper = mount(ProjectForm, {
    props: { modelValue: draft.value! },
    global: { stubs: { Icon: true, AgentSelect: true, FolderBrowseButton: true, SelectField: { name: 'SelectField', props: ['modelValue', 'options'], template: '<div />' } } },
  })
  return wrapper.getComponent({ name: 'SelectField' })
}

describe('ProjectForm memory folder', () => {
  beforeEach(() => {
    draft.value = {
      name: 'Kitchen', description: '', instructions: '', rootPath: '', defaultAgentId: '', color: '', icon: '',
      memoryFolderId: '', createMemoryFolder: true,
    }
  })

  test('offers a new folder, none, or an existing one, but never the memory root', () => {
    const select = mountForm()
    expect(select.props('modelValue')).toBe('create')
    expect((select.props('options') as SelectOption[]).map((option) => option.label))
      .toEqual(['New folder: Projects/Kitchen', 'No memory folder', 'Areas/Cooking'])
  })

  test('an existing folder replaces the new one, and back', async () => {
    const select = mountForm()
    select.vm.$emit('update:modelValue', 'cooking')
    await nextTick()
    expect(draft.value).toMatchObject({ createMemoryFolder: false, memoryFolderId: 'cooking' })
    expect(select.props('modelValue')).toBe('cooking')

    select.vm.$emit('update:modelValue', 'create')
    await nextTick()
    expect(draft.value).toMatchObject({ createMemoryFolder: true, memoryFolderId: '' })
  })
})
