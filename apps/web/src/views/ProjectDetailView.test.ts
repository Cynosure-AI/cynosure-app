import type { ProjectDto } from '@shared/types'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, test, vi } from 'vitest'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { useProjectsStore } from '../stores/projects.store'
import { mountConfirmDialog } from '../test/confirm'
import { fieldByLabel } from '../test/fields'
import ProjectDetailView from './ProjectDetailView.vue'

const mocks = vi.hoisted(() => ({ update: vi.fn(), previewBrief: vi.fn() }))
vi.mock('../api/client', () => ({ api: {
  projects: {
    update: mocks.update,
    context: async () => ({ warnings: ['Check board'], state: 'Board snapshot', memory: ['Garden'], tools: [], instructions: '' }),
    previewBrief: mocks.previewBrief,
  },
  cronJobs: { list: vi.fn(async () => []) },
  chat: { listProjectConversations: vi.fn(async () => []), onWaitsChanged: () => () => {} },
} }))
vi.mock('../stores/chat.store', () => ({ useChatStore: () => ({ memoryFolders: [], loadMemoryFolders: vi.fn() }) }))
vi.mock('../stores/agent-definitions.store', () => ({ useAgentDefinitionsStore: () => ({ loaded: true, agents: [], get: () => undefined }) }))
vi.mock('../stores/agent-runtime.store', () => ({ useAgentStore: () => ({ liveExecutionConversationIds: [] }) }))
vi.mock('../composables/useProjectChat', () => ({ useProjectChat: () => ({ startProjectChat: vi.fn() }) }))

const project = {
  id: 'p1', name: 'Garden', description: 'Beds', instructions: '', brief: '', briefUpdatedAt: null, rootPath: '', memoryFolderId: null,
  defaultAgentId: null, color: '', icon: '', archived: false, sortOrder: 0, createdAt: 1, updatedAt: 1,
} as unknown as ProjectDto

const proposal = { brief: 'New brief', base: '', diff: [{ type: 'added', text: 'New brief' }] }

beforeEach(() => {
  mocks.update.mockReset()
  mocks.previewBrief.mockReset().mockResolvedValue(proposal)
})

async function setup() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useProjectsStore()
  store.ensureLoaded = vi.fn(async () => {})
  store.projects = [{ ...project }]
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/projects/:id', name: 'project-detail', component: ProjectDetailView },
    { path: '/projects', name: 'projects', component: { template: '<div>Projects</div>' } },
    { path: '/library', name: 'library', component: { template: '<div />' } },
  ] })
  await router.push('/projects/p1?tab=settings')
  const wrapper = mount(RouterView, { attachTo: document.body, global: { plugins: [pinia, router], stubs: { Icon: true } } })
  await flushPromises()
  return { wrapper, router, store, question: mountConfirmDialog(), name: () => fieldByLabel(wrapper, 'Name') }
}

test('settings being edited survive updates from elsewhere and a look at another tab', async () => {
  const { wrapper, router, store, name } = await setup()
  await name().setValue('Kitchen garden')
  // For example an agent that just changed the project.
  store.projects = [{ ...project, description: 'Raised beds', updatedAt: 2 }]
  await flushPromises()
  expect(name().element).toHaveProperty('value', 'Kitchen garden')

  await wrapper.findAll('[role="tab"]').find(tab => tab.text().startsWith('Chats'))!.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.query.tab).toBe('chats')
  await wrapper.findAll('[role="tab"]').find(tab => tab.text().startsWith('Settings'))!.trigger('click')
  await flushPromises()
  expect(name().element).toHaveProperty('value', 'Kitchen garden')

  mocks.update.mockResolvedValue({ ...project, name: 'Kitchen garden', description: 'Raised beds', updatedAt: 3 })
  await wrapper.get('[data-testid="save"]').trigger('click')
  await flushPromises()
  // Only what was edited is sent, so the agent's change is kept.
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith('p1', { name: 'Kitchen garden' })
  expect(wrapper.find('[data-testid="save"]').exists()).toBe(false)
  wrapper.unmount()
})

test('leaving with unsaved settings asks first', async () => {
  const { wrapper, router, question, name } = await setup()
  await name().setValue('Kitchen garden')
  const leaving = router.push('/projects')
  await flushPromises()
  await question.click('Keep editing')
  await leaving
  expect(router.currentRoute.value.path).toBe('/projects/p1')
  const left = router.push('/projects')
  await flushPromises()
  await question.click('Discard changes')
  await left
  expect(router.currentRoute.value.path).toBe('/projects')
  expect(mocks.update).not.toHaveBeenCalled()
  wrapper.unmount()
})

test('brief refresh previews changes and waits for an explicit save', async () => {
  const { wrapper, router } = await setup()
  await router.push('/projects/p1')
  await flushPromises()
  expect(wrapper.text()).toContain('Check board')
  expect(wrapper.text()).toContain('Board snapshot')
  await wrapper.findAll('button').find(button => button.text() === 'Refresh brief')!.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('Proposed changes')
  expect(mocks.update).not.toHaveBeenCalled()
  mocks.update.mockResolvedValue({ ...project, brief: 'New brief' })
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(mocks.update).toHaveBeenCalledWith('p1', { brief: 'New brief', expectedBrief: '' })
  wrapper.unmount()
})

test('brief refresh shows it is working until the proposal or an error arrives', async () => {
  const { wrapper, router } = await setup()
  await router.push('/projects/p1')
  await flushPromises()
  let fail!: (cause: Error) => void
  mocks.previewBrief.mockReturnValue(new Promise((_, reject) => { fail = reject }))
  await wrapper.findAll('button').find(button => button.text() === 'Refresh brief')!.trigger('click')
  const busy = wrapper.findAll('button').find(button => button.text() === 'Preparing…')!
  expect(busy.attributes('aria-busy')).toBe('true')

  fail(new Error('Model unavailable'))
  await flushPromises()
  expect(wrapper.get('[role="alert"]').text()).toBe('Model unavailable')
  expect(wrapper.findAll('button').find(button => button.text() === 'Refresh brief')!.attributes('aria-busy')).toBeUndefined()
  wrapper.unmount()
})
