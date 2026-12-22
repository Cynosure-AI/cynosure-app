import { flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive, ref } from 'vue'
import { beforeEach, expect, test, vi } from 'vitest'
import AppSidebar from './AppSidebar.vue'
import GlobalRecentChats from './GlobalRecentChats.vue'
import SidebarAgents from './SidebarAgents.vue'
import { usePreferencesStore } from '../../stores/preferences.store'
import { SK_SIDEBAR_CHAT_VIEW } from '../../utils/storage-keys'

const collapsed = ref(false)
const currentRoute = reactive({ path: '/chat', name: 'triggers-chat' })
const chatStore = reactive({ lastConversationId: null as string | null, activeProjectId: 'project-1' as string | null, startNewChat: vi.fn(async () => {}) })
const push = vi.fn()
vi.mock('../../composables/useSidebar', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../composables/useSidebar')>(),
  useSidebar: () => ({ sidebarCollapsed: collapsed, close: vi.fn(), toggleCollapse: vi.fn() }),
}))
vi.mock('@vueuse/core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@vueuse/core')>(),
  useMediaQuery: () => ref(true),
}))
vi.mock('vue-router', () => ({
  useRoute: () => currentRoute,
  useRouter: () => ({ push }),
}))
vi.mock('../../api/http', () => ({ wsConnected: ref(true) }))
vi.mock('../../api/client', () => ({ api: {
  instances: { list: async () => [
    { id: 'running', status: 'running', conversationId: 'running-chat' },
    { id: 'awaiting', status: 'awaiting-approval', conversationId: 'awaiting-chat' },
  ] },
  activity: { list: async () => ({ items: [] }) },
  chat: { onEvent: () => () => {} },
  agent: { onHITLRequest: () => () => {} },
  memory: { onDreamUpdated: () => () => {} },
} }))
vi.mock('../../stores/provider.store', () => ({ useProviderStore: () => ({ providers: [] }) }))
vi.mock('../../stores/agent-definitions.store', () => ({ useAgentDefinitionsStore: () => ({}) }))
vi.mock('../../stores/chat.store', () => ({ useChatStore: () => chatStore }))
vi.mock('../../stores/projects.store', () => ({ useProjectsStore: () => ({
  activeProjects: [], ensureLoaded: async () => {},
}) }))
vi.mock('../../stores/memory-jobs.store', () => ({ useMemoryJobsStore: () => ({
  activeJobs: [], hasRunningJobs: false, startPolling: vi.fn(), stopPolling: vi.fn(),
}) }))
vi.mock('../../composables/useCommandPalette', () => ({
  commandPaletteShortcutLabel: 'Ctrl+K', useCommandPalette: () => ({ open: vi.fn() }),
}))

beforeEach(() => {
  setActivePinia(createPinia())
  collapsed.value = false
  Object.assign(currentRoute, { path: '/chat', name: 'triggers-chat' })
  chatStore.lastConversationId = null
  chatStore.startNewChat.mockClear()
  push.mockClear()
})

async function render() {
  const wrapper = shallowMount(AppSidebar, { global: {
    renderStubDefaultSlot: true,
    stubs: { teleport: true, Menu: false, MenuItem: false, PopoverPanel: false, RouterLink: { props: ['to'], template: '<a :href="typeof to === `string` ? to : undefined"><slot /></a>' } },
  } })
  await flushPromises()
  return wrapper
}

test('defaults to global chats and switches views from either section menu', async () => {
  const wrapper = await render()
  const preferences = usePreferencesStore()
  expect(wrapper.findComponent(GlobalRecentChats).exists()).toBe(true)
  expect(wrapper.findComponent(SidebarAgents).exists()).toBe(false)
  expect(wrapper.get('.recent-region .region-toggle').text()).toBe('Chats')

  await wrapper.get('[aria-label="Chats options"]').trigger('click')
  expect(wrapper.get('[role="menuitemradio"][aria-checked="true"]').text()).toBe('Global chats')
  // Filters remain available and carry across both views.
  await wrapper.findAll('[role="menuitemcheckbox"]').find((item) => item.text() === 'Schedules')!.trigger('click')
  expect(wrapper.getComponent(GlobalRecentChats).props('filters')).toEqual(['cron'])
  await wrapper.findAll('[role="menuitemradio"]')[1].trigger('click')

  expect(wrapper.findComponent(GlobalRecentChats).exists()).toBe(false)
  expect(wrapper.get('.recent-region .region-toggle').text()).toBe('Agents')
  expect(wrapper.find('[role="menu"]').exists()).toBe(false)
  expect(preferences.sidebarChatView).toBe('agents')
  expect(localStorage.getItem(SK_SIDEBAR_CHAT_VIEW)).toBe('agents')
  expect(wrapper.getComponent(SidebarAgents).props()).toMatchObject({
    filters: ['cron'], excludeProjectChats: true,
    activeConversationIds: ['running-chat'], awaitingConversationIds: ['awaiting-chat'],
  })

  await wrapper.get('[aria-label="Agents options"]').trigger('click')
  expect(wrapper.get('[role="menuitemradio"][aria-checked="true"]').text()).toBe('Agents')
  await wrapper.findAll('[role="menuitemradio"]')[0].trigger('click')
  expect(wrapper.findComponent(SidebarAgents).exists()).toBe(false)
  expect(wrapper.getComponent(GlobalRecentChats).props()).toMatchObject({
    filters: ['cron'], excludeProjectChats: true,
    activeConversationIds: ['running-chat'], awaitingConversationIds: ['awaiting-chat'],
  })
  expect(localStorage.getItem(SK_SIDEBAR_CHAT_VIEW)).toBe('global')
})

test('Chat leads to the chat opened last and New chat starts another', async () => {
  const wrapper = await render()
  const entry = (label: string) => wrapper.findAll('.nav-item').find((item) => item.text() === label)!
  expect(entry('Chat').attributes('href')).toBe('/chat')
  expect(entry('New chat').classes()).toContain('active')

  chatStore.lastConversationId = 'last'
  Object.assign(currentRoute, { path: '/chat/last', name: 'conversation' })
  await flushPromises()
  expect(entry('Chat').attributes('href')).toBe('/chat/last')
  expect(entry('Chat').classes()).toContain('active')
  expect(entry('New chat').classes()).not.toContain('active')

  // From a project chat on screen the new chat stays in the project; from another page it does not.
  await entry('New chat').trigger('click')
  await flushPromises()
  expect(chatStore.startNewChat).toHaveBeenLastCalledWith({ projectId: 'project-1' })
  expect(push).toHaveBeenCalledWith({ name: 'triggers-chat' })
  Object.assign(currentRoute, { path: '/library/generated', name: 'library' })
  await entry('New chat').trigger('click')
  expect(chatStore.startNewChat).toHaveBeenLastCalledWith({ projectId: null })
})

test('restores Agents after mounting again', async () => {
  localStorage.setItem(SK_SIDEBAR_CHAT_VIEW, 'agents')
  const wrapper = await render()
  expect(wrapper.findComponent(SidebarAgents).exists()).toBe(true)
  expect(wrapper.get('.recent-region .region-toggle').text()).toBe('Agents')
})

test('keeps agent icons in the collapsed rail and hides the global list', async () => {
  const wrapper = await render()
  collapsed.value = true
  await flushPromises()
  expect(wrapper.find('.recent-region').exists()).toBe(false)

  usePreferencesStore().sidebarChatView = 'agents'
  await flushPromises()
  expect(wrapper.getComponent(SidebarAgents).props('collapsed')).toBe(true)
  expect(wrapper.find('[aria-label="Agents options"]').exists()).toBe(false)
})

test('switching views opens a closed section and Escape dismisses its menu', async () => {
  const wrapper = await render()
  await wrapper.get('.recent-region .region-toggle').trigger('click')
  expect(wrapper.findComponent(GlobalRecentChats).exists()).toBe(false)
  await wrapper.get('[aria-label="Chats options"]').trigger('click')
  await wrapper.findAll('[role="menuitemradio"]')[1].trigger('click')
  expect(wrapper.get('.recent-region .region-toggle').attributes('aria-expanded')).toBe('true')

  await wrapper.get('[aria-label="Agents options"]').trigger('click')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await flushPromises()
  expect(wrapper.find('[role="menu"]').exists()).toBe(false)
})

test('makes room for the settings navigation and keeps the status, also when collapsed', async () => {
  collapsed.value = true
  const wrapper = await render()
  const shown = (selector: string) => (wrapper.get(selector).element as HTMLElement).style.display !== 'none'
  expect(wrapper.classes()).toContain('sidebar-collapsed')
  expect(shown('#settings-navigation')).toBe(false)

  Object.assign(currentRoute, { path: '/settings', name: 'settings' })
  await flushPromises()
  expect(shown('#settings-navigation')).toBe(true)
  expect(shown('nav')).toBe(false)
  expect(wrapper.classes()).not.toContain('sidebar-collapsed')
  expect(wrapper.find('[label="Collapse sidebar"], [label="Expand sidebar"]').exists()).toBe(false)
  expect(wrapper.find('.status-trigger').exists()).toBe(true)

  Object.assign(currentRoute, { path: '/chat', name: 'triggers-chat' })
  await flushPromises()
  expect(shown('nav')).toBe(true)
  expect(wrapper.classes()).toContain('sidebar-collapsed')
})
