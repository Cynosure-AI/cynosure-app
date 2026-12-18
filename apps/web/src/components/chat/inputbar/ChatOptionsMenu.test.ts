import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import ChatOptionsMenu from './ChatOptionsMenu.vue'

const chatStore = reactive({
  activeAgentId: null as string | null,
  agentOverrideFields: [] as string[],
  cynoOverrideFields: [] as string[],
  sessionAutoToolRouting: false,
  sessionAutoMemory: false,
  sessionThinkingEnabled: false,
  sessionReasoningEffort: 'medium',
  sessionSystemPrompt: '',
  selectedToolNames: [] as string[],
  sessionMemoryFolderIds: [] as string[],
  sessionSubAgentIds: [] as string[],
  memoryFolders: [] as unknown[],
  sessionMemorySelectionInitialized: false,
  markOverridesModified: vi.fn(),
  loadMemoryFolders: vi.fn().mockResolvedValue(undefined),
  setSelectedToolNames: vi.fn((names: string[]) => { chatStore.selectedToolNames = names }),
  setSessionReasoningEffort: vi.fn(),
  activeProjectId: null as string | null,
  setConversationProject: vi.fn(async (projectId: string | null) => { chatStore.activeProjectId = projectId }),
})
const projects = [
  { id: 'project-1', name: 'Garden Planner', description: 'Spring beds', color: '#10b981', archived: false, rootPath: '/srv/garden' },
  { id: 'project-2', name: 'Reading List', description: '', color: '#6366f1', archived: false, rootPath: '' },
]
const projectsStore = reactive({
  activeProjects: projects,
  get: (id: string | null) => projects.find(project => project.id === id),
  ensureLoaded: vi.fn().mockResolvedValue(undefined),
  load: vi.fn().mockResolvedValue(undefined),
})
const agentStore = reactive({ availableTools: [] as unknown[] })
const agentDefs = reactive({ agents: [] as unknown[] })

vi.mock('../../../stores/chat.store', () => ({ useChatStore: () => chatStore }))
vi.mock('../../../stores/agent-runtime.store', () => ({ useAgentStore: () => agentStore }))
vi.mock('../../../stores/agent-definitions.store', () => ({ useAgentDefinitionsStore: () => agentDefs }))
vi.mock('../../../stores/projects.store', () => ({ useProjectsStore: () => projectsStore }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('../../../composables/useMcpServers', () => ({
  useMcpServers: () => ({
    servers: { value: [{ id: 'docs', icon_url: '/docs-icon.png' }] },
    loadServers: vi.fn().mockResolvedValue(undefined),
  }),
}))

describe('ChatOptionsMenu', () => {
  beforeEach(() => {
    chatStore.activeAgentId = null
    chatStore.agentOverrideFields = []
    chatStore.cynoOverrideFields = []
    chatStore.sessionAutoToolRouting = false
    chatStore.sessionAutoMemory = false
    chatStore.selectedToolNames = []
    agentStore.availableTools = []
    chatStore.markOverridesModified.mockClear()
  })

  test.each([
    { agentId: 'agent-1', field: 'Tools', label: 'Tools' },
    { agentId: null, field: 'Memory', label: 'Memory' },
    { agentId: null, field: 'Automatic memory', label: 'Memory' },
    { agentId: null, field: 'Automatic tools', label: 'Tools' },
  ])('colors the $label icon and label when $field differs from the preset', async ({ agentId, field, label }) => {
    chatStore.activeAgentId = agentId
    if (agentId) chatStore.agentOverrideFields = [field]
    else chatStore.cynoOverrideFields = [field]
    const wrapper = mount(ChatOptionsMenu, {
      attachTo: document.body,
      global: { stubs: { SystemPromptModal: true, Icon: { template: '<i />' } } },
    })
    await wrapper.get('[aria-label="Add and configure chat options"]').trigger('click')
    await flushPromises()

    const menu = document.querySelector('[aria-label="Chat options"]') as HTMLElement
    const button = [...menu.querySelectorAll('[aria-label="Chat setup"] button')].find(item => item.textContent?.trim().startsWith(label))!
    expect(button.querySelectorAll('.text-accent-fg')).toHaveLength(2)
    wrapper.unmount()
  })

  test('lists attachments and chat setup in two groups, and attaching takes one click', async () => {
    const wrapper = mount(ChatOptionsMenu, {
      attachTo: document.body,
      global: { stubs: { SystemPromptModal: true } },
    })
    await wrapper.get('[aria-label="Add and configure chat options"]').trigger('click')
    await flushPromises()

    const menu = document.querySelector('[aria-label="Chat options"]') as HTMLElement
    expect(menu.querySelector('input[type="search"]')).toBeNull()
    const labels = (group: string) => [...menu.querySelectorAll(`[role="group"][aria-label="${group}"] button`)]
      .map(button => button.querySelector('.truncate')?.textContent)
    expect(labels('Attach')).toEqual(['Upload', 'Library', 'Memory file'])
    expect(labels('Chat setup')).toEqual(['Project', 'Tools', 'Memory', 'Sub-agents'])

    menu.querySelector<HTMLButtonElement>('[aria-label="Upload files from your device"]')!.click()
    await flushPromises()
    expect(wrapper.emitted('attach')).toHaveLength(1)
    expect(document.querySelector('[aria-label="Chat options"]')).toBeNull()

    await wrapper.get('[aria-label="Add and configure chat options"]').trigger('click')
    await flushPromises()
    const reopened = document.querySelector('[aria-label="Chat options"]') as HTMLElement
    reopened.querySelector<HTMLButtonElement>('[aria-label="Attach a document from Memory"]')!.click()
    await flushPromises()
    expect(wrapper.emitted('browseMemories')).toHaveLength(1)
    wrapper.unmount()
  })

  test('Escape goes up a level, but closes a page that was opened directly', async () => {
    const wrapper = mount(ChatOptionsMenu, {
      attachTo: document.body,
      global: { stubs: { SystemPromptModal: true } },
    })
    const menu = () => document.querySelector('[aria-label="Chat options"]') as HTMLElement | null
    const escape = async () => {
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await flushPromises()
    }
    await wrapper.get('[aria-label="Add and configure chat options"]').trigger('click')
    await flushPromises()
    ;[...menu()!.querySelectorAll<HTMLElement>('[aria-label="Chat setup"] button')].find(button => button.textContent?.trim() === 'Memory')!.click()
    await flushPromises()
    expect(menu()!.querySelector('[aria-label="Search memory"]')).not.toBeNull()
    await escape()
    expect(menu()!.textContent).toContain('Chat setup')
    await escape()
    expect(menu()).toBeNull()

    wrapper.vm.openPanel('agents')
    await flushPromises()
    expect(menu()!.querySelector('[aria-label="Search sub-agents"]')).not.toBeNull()
    await escape()
    expect(menu()).toBeNull()
    wrapper.unmount()
  })

  test.each([
    { projectId: null, shown: false },
    { projectId: 'project-2', shown: false },
    { projectId: 'project-1', shown: true },
  ])('offers project folder files only when the project has a directory ($projectId)', async ({ projectId, shown }) => {
    chatStore.activeProjectId = projectId
    const wrapper = mount(ChatOptionsMenu, {
      attachTo: document.body,
      global: { stubs: { SystemPromptModal: true } },
    })
    await wrapper.get('[aria-label="Add and configure chat options"]').trigger('click')
    await flushPromises()
    const menu = document.querySelector('[aria-label="Chat options"]') as HTMLElement
    const fromProject = menu.querySelector<HTMLButtonElement>('[aria-label="Attach a file from Garden Planner"]')
    expect(Boolean(fromProject)).toBe(shown)
    if (fromProject) {
      fromProject.click()
      await flushPromises()
      expect(wrapper.emitted('browseProject')).toHaveLength(1)
      expect(document.querySelector('[aria-label="Chat options"]')).toBeNull()
    }
    wrapper.unmount()
    chatStore.activeProjectId = null
  })

  test('toggles automatic tools on the Tools page without closing the menu', async () => {
    const wrapper = mount(ChatOptionsMenu, {
      attachTo: document.body,
      global: { stubs: { SystemPromptModal: true } },
    })
    await wrapper.get('[aria-label="Add and configure chat options"]').trigger('click')
    await flushPromises()
    const tools = () => [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Chat setup"] button')]
      .find(button => button.textContent?.trim().startsWith('Tools'))!
    expect(document.querySelector('[role="switch"]')).toBeNull()
    tools().click()
    await flushPromises()
    const toggle = document.querySelector('[aria-label="Automatic tools"]') as HTMLButtonElement
    toggle.click()
    await flushPromises()

    expect(chatStore.sessionAutoToolRouting).toBe(true)
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(chatStore.markOverridesModified).toHaveBeenCalledOnce()
    ;(document.querySelector('[aria-label="Back to chat options"]') as HTMLButtonElement).click()
    await flushPromises()
    expect(tools().textContent).toContain('Automatic')
    wrapper.unmount()
  })

  test('omits automatic memory search while selecting an MCP namespace', async () => {
    agentStore.availableTools = [
      { key: 'search-key', name: 'Search', description: 'Find documents', namespace: { id: 'mcp:docs', label: 'Documents' } },
      { key: 'write-key', name: 'Write', description: 'Create documents', namespace: { id: 'mcp:docs', label: 'Documents' } },
      { key: 'builtin:memory::memory_search', name: 'memory_search', description: 'Automatic memory retrieval', namespace: { id: 'builtin:memory', label: 'Memory' } },
    ]
    const wrapper = mount(ChatOptionsMenu, {
      attachTo: document.body,
      global: { stubs: { SystemPromptModal: true } },
    })
    await wrapper.get('[aria-label="Add and configure chat options"]').trigger('click')
    await flushPromises()
    const menu = document.querySelector('[aria-label="Chat options"]') as HTMLElement
    ;([...menu.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Tools') as HTMLButtonElement).click()
    await flushPromises()
    expect(menu.querySelector('img[src="/docs-icon.png"]')).not.toBeNull()
    expect(menu.textContent).not.toContain('memory_search')
    ;(menu.querySelector('[aria-label="Select all tools in Documents"]') as HTMLButtonElement).click()
    expect(chatStore.selectedToolNames).toEqual(['search-key', 'write-key'])
    ;(menu.querySelector('[aria-label="Open Documents tools"]') as HTMLButtonElement).click()
    await flushPromises()

    const filter = menu.querySelector('[aria-label="Search tools"]') as HTMLInputElement
    filter.value = 'find'
    filter.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    expect(menu.textContent).toContain('Search')
    ;(menu.querySelector('input[type="checkbox"]') as HTMLInputElement).click()
    await flushPromises()
    expect(chatStore.selectedToolNames).toEqual(['write-key'])
    wrapper.unmount()
  })

  test('shows each sub-agent icon and falls back to its generated avatar', async () => {
    agentDefs.agents = [
      { id: 'pictured', name: 'Pictured', iconUrl: '/pictured.png' },
      { id: 'plain', name: 'Plain', iconUrl: null },
    ]
    const wrapper = mount(ChatOptionsMenu, {
      attachTo: document.body,
      global: { stubs: { SystemPromptModal: true, Icon: { template: '<i :data-icon="icon" />', props: ['icon'] } } },
    })
    await wrapper.get('[aria-label="Add and configure chat options"]').trigger('click')
    const menu = document.querySelector('[aria-label="Chat options"]') as HTMLElement
    ;([...menu.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Sub-agents') as HTMLButtonElement).click()
    await flushPromises()
    expect(menu.querySelector('img[src="/pictured.png"]')).not.toBeNull()
    expect(menu.querySelectorAll('img[src^="data:image/svg+xml,"]')).toHaveLength(1)
    expect(menu.querySelectorAll('i[data-icon="lucide:bot"]')).toHaveLength(0)
    wrapper.unmount()
  })

  test('selects a project in chat options and shows its name in the menu', async () => {
    chatStore.activeProjectId = null
    const wrapper = mount(ChatOptionsMenu, {
      attachTo: document.body,
      global: { stubs: { SystemPromptModal: true, Icon: { template: '<i />' } } },
    })
    await wrapper.get('[aria-label="Add and configure chat options"]').trigger('click')
    await flushPromises()
    const mainMenu = document.querySelector('[aria-label="Chat options"]') as HTMLElement
    ;([...mainMenu.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Project') as HTMLButtonElement).click()
    await flushPromises()

    let menu = document.querySelector('[aria-label="Chat options"]') as HTMLElement
    ;([...menu.querySelectorAll('button')].find(button => button.textContent?.includes('Garden Planner')) as HTMLButtonElement).click()
    await flushPromises()

    expect(chatStore.setConversationProject).toHaveBeenCalledWith('project-1')
    expect(document.querySelector('[aria-label="Chat options"]')).toBeNull()
    await wrapper.get('[aria-label="Add and configure chat options"]').trigger('click')
    await flushPromises()
    menu = document.querySelector('[aria-label="Chat options"]') as HTMLElement
    const entry = [...menu.querySelectorAll('[aria-label="Chat setup"] button')].find(button => button.textContent?.trim().startsWith('Project'))!
    expect(entry.textContent).toContain('Garden Planner')
    await wrapper.get('[aria-label="Add and configure chat options"]').trigger('click')
    wrapper.unmount()
    chatStore.activeProjectId = null
  })
})
