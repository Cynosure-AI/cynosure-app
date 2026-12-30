import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import { beforeEach, expect, test, vi } from 'vitest'
import ChatSettingsMenu from './ChatSettingsMenu.vue'
import { confirmRequest } from '../../composables/useConfirm'

const chatStore = reactive({
  activeConversationId: null as string | null,
  activeConversation: null,
  activeAgentId: null as string | null,
  activeProjectId: null as string | null,
  agentOverrideFields: [] as string[],
  cynoOverrideFields: [] as string[],
  selectedToolNames: ['a'] as string[],
  sessionSubAgentIds: [] as string[],
  sessionSystemPrompt: '',
  applyOverridesToAgent: vi.fn(async () => {}),
})

vi.mock('../../stores/chat.store', () => ({ useChatStore: () => chatStore }))
vi.mock('../../stores/cyno.store', () => ({ useCynoStore: () => ({ name: 'Cyno' }) }))
vi.mock('../../stores/provider.store', () => ({ useProviderStore: () => ({ providers: [] }) }))
vi.mock('../../stores/agent-definitions.store', () => ({ useAgentDefinitionsStore: () => ({ get: () => ({ name: 'Researcher' }) }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))

beforeEach(() => {
  document.body.innerHTML = ''
  Object.assign(chatStore, { activeAgentId: null, activeProjectId: null, agentOverrideFields: [], cynoOverrideFields: [] })
  chatStore.applyOverridesToAgent.mockReset()
})

async function openMenu() {
  const wrapper = mount(ChatSettingsMenu, { attachTo: document.body, global: { stubs: { Icon: true, ModalDialog: true } } })
  await wrapper.get('[aria-label="Chat / Agent Settings"]').trigger('click')
  const items = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
  return { wrapper, labels: items.map((item) => item.textContent!.trim()), items }
}

test('an unchanged chat offers nothing to save, also in a project', async () => {
  chatStore.activeProjectId = 'project-1'
  const { wrapper, labels } = await openMenu()
  expect(labels).toEqual([])
  wrapper.unmount()
})

test.each([
  ['Cyno', null, 'cynoOverrideFields'],
  ['Researcher', 'agent-1', 'agentOverrideFields'],
] as const)('changes can be saved to %s after a confirmation that names them', async (name, agentId, field) => {
  chatStore.activeAgentId = agentId
  chatStore[field] = ['Tools', 'Instructions']
  const { wrapper, labels, items } = await openMenu()
  expect(labels).toEqual([`Save to ${name}`, 'Save as New Agent'])

  items[0].click()
  await flushPromises()
  expect(chatStore.applyOverridesToAgent).not.toHaveBeenCalled()
  expect(confirmRequest.value).toMatchObject({ title: `Save to ${name}?`, detail: 'Changes: Tools, Instructions' })
  await confirmRequest.value!.action!()
  expect(chatStore.applyOverridesToAgent).toHaveBeenCalledOnce()
  confirmRequest.value!.answer(true)
  wrapper.unmount()
})
