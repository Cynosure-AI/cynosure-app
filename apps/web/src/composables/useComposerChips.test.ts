import { reactive, ref } from 'vue'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const builtIn = { key: 'shell', name: 'shell', namespace: { id: 'builtin:shell', label: 'Shell' } }
const search = { key: 'search', name: 'search', namespace: { id: 'mcp:docs', label: 'docs' } }
const initial = () => ({
  activeAgentId: null as string | null,
  activeProjectId: null as string | null,
  loadingMessages: false,
  messages: [] as unknown[],
  selectedToolNames: ['shell'],
  defaultToolNames: ['shell'],
  agentOverrideFields: [] as string[],
  cynoOverrideFields: [] as string[],
  sessionSubAgentIds: [] as string[],
  sessionMemoryFolderIds: [] as string[],
  memoryFolders: [{ id: 'work', name: 'Work', folderPath: 'Work' }],
  sessionAutoToolRouting: false,
  sessionAutoMemory: false,
})
const chatStore = reactive({
  ...initial(),
  resetChangedField: vi.fn(),
  setSelectedToolNames: vi.fn((names: string[]) => { chatStore.selectedToolNames = names }),
})
const agents = [{ id: 'a', name: 'Researcher' }, { id: 'b', name: 'Writer' }]

vi.mock('../stores/chat.store', () => ({ useChatStore: () => chatStore }))
vi.mock('../stores/agent-runtime.store', () => ({ useAgentStore: () => ({ availableTools: [builtIn, search] }) }))
vi.mock('../stores/agent-definitions.store', () => ({ useAgentDefinitionsStore: () => ({ get: (id: string) => agents.find(agent => agent.id === id) }) }))
vi.mock('../stores/projects.store', () => ({ useProjectsStore: () => ({ get: (id: string | null) => id ? { id, name: 'Garden' } : undefined }) }))
vi.mock('./useMcpServers', () => ({ useMcpServers: () => ({ servers: ref([{ id: 'docs', name: 'Docs', icon_url: '/docs.png' }]) }) }))

import { useComposerChips } from './useComposerChips'

const labels = () => useComposerChips().chips.value.map(chip => chip.label)

describe('useComposerChips', () => {
  beforeEach(() => {
    Object.assign(chatStore, initial())
    vi.clearAllMocks()
  })

  test('shows nothing while the chat uses the defaults', () => {
    const { chips, hasChips } = useComposerChips()
    expect(chips.value).toEqual([])
    expect(hasChips.value).toBe(false)
    chatStore.activeProjectId = 'garden'
    expect(hasChips.value).toBe(true)
  })

  test('names each changed setting and resets only that one', () => {
    chatStore.cynoOverrideFields = ['Tools', 'Sub-agents', 'Memory', 'Instructions', 'Reasoning', 'Automatic tools', 'Automatic memory']
    chatStore.selectedToolNames = []
    chatStore.sessionSubAgentIds = ['a', 'b']
    chatStore.sessionMemoryFolderIds = ['work']
    chatStore.sessionAutoMemory = true
    expect(labels()).toEqual(['Own instructions', 'No tools selected', 'Automatic tools off', 'Work', 'Automatic memory on', 'Researcher + 1 more'])

    const memory = useComposerChips().chips.value[3]
    expect(memory.panel).toBe('memory')
    memory.remove()
    expect(chatStore.resetChangedField).toHaveBeenCalledExactlyOnceWith('Memory')
  })

  test('a server added to a new chat has its own chip instead of a Tools chip', () => {
    chatStore.cynoOverrideFields = ['Tools']
    chatStore.selectedToolNames = ['shell', 'search']
    const [chip, ...rest] = useComposerChips().chips.value
    expect(rest).toEqual([])
    expect(chip).toMatchObject({ label: 'Docs', iconUrl: '/docs.png', panel: 'tools', toolNamespace: 'mcp:docs' })

    // Once the chat has started, the change is summed up.
    chatStore.messages = [{}]
    expect(labels()).toEqual(['2 tools'])
    chatStore.messages = []

    // Taking a default tool away as well is a change no server chip shows.
    chatStore.selectedToolNames = ['search']
    expect(labels()).toEqual(['Docs', '1 tool'])

    chip.remove()
    expect(chatStore.selectedToolNames).toEqual([])
  })

  test('offers to reset everything once two settings differ, also those with a button of their own', () => {
    chatStore.cynoOverrideFields = ['Tools']
    expect(useComposerChips().resettable.value).toEqual([])
    chatStore.cynoOverrideFields = ['Tools', 'Reasoning']
    expect(useComposerChips().resettable.value).toEqual(['Tools', 'Reasoning'])
    chatStore.cynoOverrideFields = ['Reasoning', 'Model / provider']
    const { chips, resettable, hasChips } = useComposerChips()
    expect(chips.value).toEqual([])
    expect(resettable.value).toHaveLength(2)
    expect(hasChips.value).toBe(true)
  })

  test('waits for the agent before comparing with its defaults', () => {
    chatStore.agentOverrideFields = ['Memory']
    chatStore.activeAgentId = 'not-loaded'
    expect(labels()).toEqual([])
    chatStore.activeAgentId = 'a'
    expect(labels()).toEqual(['No memory'])
  })
})
