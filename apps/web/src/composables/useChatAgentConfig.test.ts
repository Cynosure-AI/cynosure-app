import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { useChatAgentConfig } from './useChatAgentConfig'
import { useAgentDefinitionsStore } from '../stores/agent-definitions.store'
import { useAgentStore, type ToolInfo } from '../stores/agent-runtime.store'
import { useCynoStore } from '../stores/cyno.store'
import { SK_ACTIVE_AGENT } from '../utils/storage-keys'
import type { AgentDefinition } from '../api/types'
import type { ConversationExecutionConfig, CynoProfile, CynoProfileView } from '@shared/types'

const CYNO_PROMPT = 'You are Cyno.'

/** The server's default tools for Cyno when its profile has no selection. */
const DEFAULT_TOOL_KEYS = [
  'builtin:utility::manage_mcp', 'builtin:scheduling::schedule_create', 'builtin:scheduling::schedule_list',
  'builtin:scheduling::schedule_update', 'builtin:scheduling::schedule_delete',
]

/** A profile as the API returns it: unset tools and memory resolved to the defaults. */
function cynoProfile(overrides: Partial<CynoProfile> = {}): CynoProfileView {
  const profile: CynoProfile = {
    name: 'Cyno', iconUrl: null, avatar: null, avatarSource: 'generated', systemPrompt: CYNO_PROMPT, providerId: '', model: '',
    tools: null, memoryFolders: null, subAgents: [], thinkingEnabled: true, reasoningEffort: 'medium',
    autoToolRouting: true, autoMemory: true, dreamingEnabled: true, updatedAt: 1, ...overrides,
  }
  return { ...profile, effective: { tools: profile.tools ?? DEFAULT_TOOL_KEYS, memoryFolders: profile.memoryFolders ?? ['uncategorized'] } }
}

describe('chat agent provider defaults', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    useCynoStore().profile = cynoProfile()
  })

  test('preserves and applies a same-provider default override', async () => {
    sessionStorage.setItem(SK_ACTIVE_AGENT, 'agent-1')
    const definitions = useAgentDefinitionsStore()
    definitions.agents = [{
      id: 'agent-1',
      name: 'Agent',
      providerId: 'provider-1',
      model: 'agent-model',
      tools: [],
      subAgents: [],
      memoryFolders: [],
      autoMemory: true,
    } as unknown as AgentDefinition]
    definitions.update = vi.fn().mockResolvedValue(undefined)

    const config = useChatAgentConfig(ref(null), ref([]), ref([]), vi.fn().mockResolvedValue(undefined))
    config.setSessionModel(null, 'provider-1')

    expect(config.sessionProviderOverride.value).toBe('provider-1')
    expect(config.sessionModelOverride.value).toBeNull()

    await config.applyOverridesToAgent()
    expect(definitions.update).toHaveBeenCalledWith('agent-1', {
      model: '',
    })
  })

  test('allows scheduling tools in Cyno chat selections', () => {
    const runtime = useAgentStore()
    runtime.availableTools = [
      tool('builtin::schedule_create', 'schedule_create'),
      tool('builtin::read_file', 'read_file'),
    ]
    const config = useChatAgentConfig(ref(null), ref([]), ref([]), vi.fn().mockResolvedValue(undefined))

    config.setSelectedToolNames(['builtin::schedule_create', 'builtin::read_file'])

    expect(config.selectedToolNames.value).toEqual(['builtin::schedule_create', 'builtin::read_file'])
  })

  test('uses the server\'s default tools (MCP management and scheduling) once tools load', async () => {
    const runtime = useAgentStore()
    const config = useChatAgentConfig(ref(null), ref([]), ref([]), vi.fn().mockResolvedValue(undefined))
    config.ensureCynoPreset()
    const defaultTools = [
      tool('builtin:utility::manage_mcp', 'manage_mcp'),
      tool('builtin:scheduling::schedule_create', 'schedule_create'),
      tool('builtin:scheduling::schedule_list', 'schedule_list'),
      tool('builtin:scheduling::schedule_update', 'schedule_update'),
      tool('builtin:scheduling::schedule_delete', 'schedule_delete'),
    ]
    runtime.availableTools = [...defaultTools, tool('builtin:utility::read_file', 'read_file')]
    await Promise.resolve()

    expect(config.selectedToolNames.value).toEqual(defaultTools.map((item) => item.key))
    expect(config.hasCynoOverrides.value).toBe(false)

    config.setSelectedToolNames([])
    expect(config.selectedToolNames.value).toEqual([])
    config.resetToDefaults()
    expect(config.selectedToolNames.value).toEqual(defaultTools.map((item) => item.key))
  })

  test('preserves an existing Cyno chat tool selection when tools load later', async () => {
    const runtime = useAgentStore()
    const config = useChatAgentConfig(ref(null), ref([]), ref([]), vi.fn().mockResolvedValue(undefined))
    config.restoreConversationConfig({
      allowedTools: [], subAgents: [], memoryFolderIds: [], systemPrompt: CYNO_PROMPT,
      thinkingEnabled: true, reasoningEffort: 'medium', autoToolRouting: true, autoMemory: true,
      model: '', providerId: '',
    } as ConversationExecutionConfig)
    runtime.availableTools = [tool('builtin:utility::manage_mcp', 'manage_mcp')]
    await Promise.resolve()

    expect(config.selectedToolNames.value).toEqual([])
  })

  test('uses the Cyno system prompt for new Cyno chats', () => {
    const config = useChatAgentConfig(ref(null), ref([]), ref([]), vi.fn().mockResolvedValue(undefined))

    config.ensureCynoPreset()

    expect(config.sessionSystemPrompt.value).toBe(CYNO_PROMPT)
    expect(config.hasCynoOverrides.value).toBe(false)
  })

  test('restores the Cyno system prompt when Cyno chat defaults are reset', () => {
    const config = useChatAgentConfig(ref(null), ref([]), ref([]), vi.fn().mockResolvedValue(undefined))
    config.ensureCynoPreset()
    config.sessionSystemPrompt.value = 'Temporary override'

    expect(config.cynoOverrideFields.value).toContain('Instructions')

    config.resetToDefaults()

    expect(config.sessionSystemPrompt.value).toBe(CYNO_PROMPT)
    expect(config.hasCynoOverrides.value).toBe(false)
    expect(config.cynoOverrideFields.value).toEqual([])
  })

  test('resets a single changed setting and keeps the others', () => {
    const config = useChatAgentConfig(ref(null), ref([]), ref([]), vi.fn().mockResolvedValue(undefined))
    config.ensureCynoPreset()
    const autoMemory = config.sessionAutoMemory.value
    config.sessionAutoMemory.value = !autoMemory
    config.sessionSubAgentIds.value = ['researcher']
    expect(config.cynoOverrideFields.value).toEqual(['Sub-agents', 'Automatic memory'])

    config.resetChangedField('Automatic memory')

    expect(config.sessionAutoMemory.value).toBe(autoMemory)
    expect(config.cynoOverrideFields.value).toEqual(['Sub-agents'])
  })

  test('starts a new Cyno chat from its defaults instead of retaining overrides', () => {
    useCynoStore().profile = cynoProfile({ model: 'preferred-model', providerId: 'preferred-provider' })
    const config = useChatAgentConfig(ref(null), ref([]), ref([]), vi.fn().mockResolvedValue(undefined))
    config.ensureCynoPreset()
    config.sessionSystemPrompt.value = 'Temporary override'
    config.sessionThinkingEnabled.value = false
    config.sessionAutoToolRouting.value = false
    config.sessionSubAgentIds.value = ['agent-2']
    config.sessionMemoryFolderIds.value = ['custom-folder']

    config.syncAgentBaseline()

    expect(config.sessionSystemPrompt.value).toBe(CYNO_PROMPT)
    expect(config.sessionThinkingEnabled.value).toBe(true)
    expect(config.sessionAutoToolRouting.value).toBe(true)
    expect(config.sessionSubAgentIds.value).toEqual([])
    expect(config.sessionMemoryFolderIds.value).toEqual(['uncategorized'])
    expect(config.sessionModelOverride.value).toBe('preferred-model')
    expect(config.sessionProviderOverride.value).toBe('preferred-provider')
    expect(config.hasCynoOverrides.value).toBe(false)
  })

  test('Cyno\'s saved selections are its defaults, and an empty memory selection stays off', () => {
    useCynoStore().profile = cynoProfile({ memoryFolders: [], subAgents: [{ agentId: 'researcher' }], autoToolRouting: false })
    const config = useChatAgentConfig(ref(null), ref([]), ref([]), vi.fn().mockResolvedValue(undefined))
    config.ensureCynoPreset()

    expect(config.sessionMemoryFolderIds.value).toEqual([])
    expect(config.sessionSubAgentIds.value).toEqual(['researcher'])
    expect(config.sessionAutoToolRouting.value).toBe(false)
    expect(config.hasCynoOverrides.value).toBe(false)
  })

  test('a new Cyno chat follows profile edits', async () => {
    const cyno = useCynoStore()
    const config = useChatAgentConfig(ref(null), ref([]), ref([]), vi.fn().mockResolvedValue(undefined))
    config.ensureCynoPreset()

    cyno.profile = cynoProfile({ systemPrompt: 'Be brief.', model: 'new-model', providerId: 'p' })
    await Promise.resolve()

    expect(config.sessionSystemPrompt.value).toBe('Be brief.')
    expect(config.sessionModelOverride.value).toBe('new-model')
    expect(config.hasCynoOverrides.value).toBe(false)
  })

  test('applying changes in a Cyno chat saves them to Cyno, and model picks stick', async () => {
    const cyno = useCynoStore()
    cyno.update = vi.fn().mockImplementation(async (changes: Partial<CynoProfile>) => {
      cyno.profile = { ...cyno.profile!, ...changes }
      return cyno.profile
    })
    const config = useChatAgentConfig(ref(null), ref([]), ref([]), vi.fn().mockResolvedValue(undefined))
    config.ensureCynoPreset()

    config.sessionSystemPrompt.value = 'Answer in German.'
    await config.applyOverridesToAgent()
    expect(cyno.update).toHaveBeenCalledWith({ systemPrompt: 'Answer in German.' })
    expect(config.hasCynoOverrides.value).toBe(false)

    config.setSessionModel('glm-5.3', 'openrouter')
    expect(cyno.update).toHaveBeenLastCalledWith({ model: 'glm-5.3', providerId: 'openrouter' })
  })

  test('the first model pick in a new Cyno chat survives the profile save', async () => {
    const cyno = useCynoStore()
    cyno.profile = cynoProfile({ model: 'deepseek-flash', providerId: 'openrouter' })
    cyno.update = vi.fn().mockImplementation(async (changes: Partial<CynoProfile>) => {
      await Promise.resolve()
      cyno.profile = cynoProfile({ ...cyno.profile!, ...changes })
      return cyno.profile
    })
    const config = useChatAgentConfig(ref(null), ref([]), ref([]), vi.fn().mockResolvedValue(undefined))
    config.syncAgentBaseline()

    config.setSessionModel('claude-haiku', 'openrouter')
    await flushPromises()

    expect(config.sessionModelOverride.value).toBe('claude-haiku')
    expect(config.sessionProviderOverride.value).toBe('openrouter')

    config.setSessionModel('glm-5.3', 'openrouter')
    await flushPromises()
    expect(config.sessionModelOverride.value).toBe('glm-5.3')
  })

  test('allows scheduling tools when a saved agent is active', () => {
    sessionStorage.setItem(SK_ACTIVE_AGENT, 'agent-1')
    const definitions = useAgentDefinitionsStore()
    definitions.agents = [{
      id: 'agent-1',
      name: 'Agent',
      tools: [],
      subAgents: [],
      memoryFolders: [],
    } as unknown as AgentDefinition]
    const runtime = useAgentStore()
    runtime.availableTools = [tool('builtin::schedule_create', 'schedule_create')]
    const config = useChatAgentConfig(ref(null), ref([]), ref([]), vi.fn().mockResolvedValue(undefined))

    config.setSelectedToolNames(['builtin::schedule_create'])

    expect(config.selectedToolNames.value).toEqual(['builtin::schedule_create'])
  })
})

describe('what counts as changed', () => {
  const DEFAULTS = { subAgents: [], memoryFolderIds: ['uncategorized'], thinkingEnabled: true, reasoningEffort: 'medium' as const, autoToolRouting: true, autoMemory: true }
  const [MCP] = DEFAULT_TOOL_KEYS
  const SEARCH = 'builtin:web::web_search'
  const saved = (over: Partial<ConversationExecutionConfig> = {}): ConversationExecutionConfig => ({
    ...DEFAULTS, allowedTools: [MCP], systemPrompt: CYNO_PROMPT, model: 'm', providerId: 'p', ...over,
  })
  const create = (conversationId: string | null = 'chat', projectFolder?: () => string | null) =>
    useChatAgentConfig(ref(conversationId), ref([]), ref([]), vi.fn().mockResolvedValue(undefined), projectFolder)
  const agent = (over: Partial<AgentDefinition> = {}) => ({
    id: 'agent-1', name: 'Agent', providerId: 'p', model: 'm', tools: [MCP], memoryFolders: ['uncategorized'],
    systemPrompt: CYNO_PROMPT, thinkingEnabled: true, reasoningEffort: 'medium', autoToolRouting: true, autoMemory: true, subAgents: [], ...over,
  } as unknown as AgentDefinition)
  const useAgent = (over: Partial<AgentDefinition> = {}) => {
    sessionStorage.setItem(SK_ACTIVE_AGENT, 'agent-1')
    const definitions = useAgentDefinitionsStore()
    definitions.agents = [agent(over)]
    return definitions
  }

  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    useCynoStore().profile = cynoProfile({ tools: [MCP], model: 'm', providerId: 'p' })
    useAgentStore().availableTools = [tool(MCP, 'manage_mcp'), tool(SEARCH, 'web_search')]
  })

  test('defaults edited after a chat was saved are not a change of that chat, and it keeps its settings', () => {
    const config = create()
    config.restoreConversationConfig(saved({ systemPrompt: 'Old prompt', changedSettings: [] }))
    expect(config.changedSettings.value).toEqual([])
    expect(config.sessionSystemPrompt.value).toBe('Old prompt')
    // /reset can still move it to the current defaults.
    expect(config.differsFromDefaults.value).toBe(true)

    config.sessionSystemPrompt.value = 'Mine'
    expect(config.cynoOverrideFields.value).toEqual(['Instructions'])
    config.resetChangedField('Instructions')
    expect(config.sessionSystemPrompt.value).toBe(CYNO_PROMPT)
    expect(config.changedSettings.value).toEqual([])
  })

  test('a reopened chat still shows what the user changed', () => {
    const config = create()
    config.restoreConversationConfig(saved({ systemPrompt: 'Mine', autoMemory: false, changedSettings: ['systemPrompt', 'autoMemory'] }))
    expect(config.cynoOverrideFields.value).toEqual(['Instructions', 'Automatic memory'])
  })

  test('chats saved before changes were recorded do not blame the user for what the server wrote', () => {
    const cyno = create()
    cyno.restoreConversationConfig(saved({ allowedTools: [MCP, SEARCH] }))
    expect(cyno.changedSettings.value).toEqual([])
    cyno.restoreConversationConfig(saved({ allowedTools: [SEARCH] }))
    expect(cyno.cynoOverrideFields.value).toEqual(['Tools'])
    cyno.restoreConversationConfig(saved({ allowedTools: [MCP, SEARCH], autoToolRouting: false }))
    expect(cyno.cynoOverrideFields.value).toEqual(['Tools', 'Automatic tools'])

    useAgent({ model: '', providerId: '' })
    const config = create()
    config.restoreConversationConfig(saved())
    expect(config.changedSettings.value).toEqual([])
    expect(config.sessionModelOverride.value).toBe('m')
    config.setSessionModel('other', 'p')
    expect(config.agentOverrideFields.value).toEqual(['Model / provider'])
  })

  test('reasoning is one change, although it is two settings', () => {
    const config = create()
    config.restoreConversationConfig(saved({ thinkingEnabled: false, reasoningEffort: 'high', changedSettings: ['thinkingEnabled', 'reasoningEffort'] }))
    expect(config.cynoOverrideFields.value).toEqual(['Reasoning'])
  })

  test('saving to the agent sends only what the user changed', async () => {
    const definitions = useAgent({ systemPrompt: 'Newer agent prompt' })
    definitions.update = vi.fn(async (_id, changes) => { definitions.agents = [agent({ systemPrompt: 'Newer agent prompt', ...changes })] })
    const config = create('chat', () => 'garden')
    config.restoreConversationConfig(saved({ systemPrompt: 'Old agent prompt', memoryFolderIds: ['uncategorized', 'garden'], changedSettings: [] }))
    config.sessionMemoryFolderIds.value = ['work', 'garden']
    config.setSessionModel('other', 'p')

    await config.applyOverridesToAgent()

    // Neither the outdated prompt nor the project's folder reaches the agent.
    expect(definitions.update).toHaveBeenCalledExactlyOnceWith('agent-1', { memoryFolders: ['work'], model: 'other' })
    expect(config.changedSettings.value).toEqual([])
    expect(config.sessionSystemPrompt.value).toBe('Old agent prompt')
  })

  test('a new chat follows edits of its agent, except where the user changed something', async () => {
    const definitions = useAgent()
    const config = create(null)
    config.syncAgentBaseline()
    config.sessionAutoMemory.value = false
    definitions.agents = [agent({ systemPrompt: 'Edited' })]
    await flushPromises()
    expect(config.sessionSystemPrompt.value).toBe('Edited')
    expect(config.sessionAutoMemory.value).toBe(false)
    expect(config.agentOverrideFields.value).toEqual(['Automatic memory'])
  })

  test('switching to Cyno starts from its defaults instead of the settings of an older chat', async () => {
    const config = create()
    config.restoreConversationConfig(saved({ systemPrompt: 'Old prompt', changedSettings: ['systemPrompt'] }))
    useAgentDefinitionsStore().agents = [agent()]
    await config.setActiveAgent('agent-1')
    await config.setActiveAgent(null)
    expect(config.sessionSystemPrompt.value).toBe(CYNO_PROMPT)
    expect(config.changedSettings.value).toEqual([])
  })

  test('tools survive opening a chat before they are known and a server that drops out', async () => {
    const runtime = useAgentStore()
    const all = runtime.availableTools
    runtime.availableTools = []
    const config = create()
    config.restoreConversationConfig(saved({ allowedTools: [MCP, SEARCH], changedSettings: ['allowedTools'] }))
    runtime.availableTools = all
    await flushPromises()
    expect(config.selectedToolNames.value).toEqual([MCP, SEARCH])
    expect(config.cynoOverrideFields.value).toEqual(['Tools'])

    config.restoreConversationConfig(saved({ allowedTools: [MCP, SEARCH], changedSettings: [] }))
    runtime.availableTools = [all[0]]
    await flushPromises()
    expect(config.selectedToolNames.value).toEqual([MCP])
    runtime.availableTools = all
    await flushPromises()
    expect(config.selectedToolNames.value).toEqual([MCP, SEARCH])
    expect(config.changedSettings.value).toEqual([])
  })
})

function tool(key: string, name: string): ToolInfo {
  return {
    key,
    name,
    executionName: name,
    description: name,
    parameters: {},
    autoApprove: false,
    usesDefaultApproval: true,
    namespace: { id: 'builtin', label: 'Built-In' },
    ambiguous: false,
  }
}
