import { computed } from 'vue'
import { useChatStore } from '../stores/chat.store'
import { useAgentStore } from '../stores/agent-runtime.store'
import { useAgentDefinitionsStore } from '../stores/agent-definitions.store'
import { useProjectsStore } from '../stores/projects.store'
import { useMcpServers } from './useMcpServers'
import { memoryFolderScopeSummary } from '../utils/memory-folder-selection'
import { getToolNamespaceIcon } from '../utils/tool-namespace-icons'

/** A page of the composer's "+" menu. */
export type ChatOptionsPanel = 'main' | 'project' | 'tools' | 'memory' | 'agents'

/** Where a chip leads: a page of the "+" menu, or the editor for the chat's instructions. */
export type ComposerChipTarget = ChatOptionsPanel | 'instructions'

export interface ComposerChip {
  id: string
  label: string
  title: string
  icon: string
  iconUrl?: string | null
  /** Where a click leads. */
  panel: ComposerChipTarget
  toolNamespace?: string
  removeLabel: string
  remove: () => void
}

/**
 * What is set up for this chat, shown on the composer without opening the "+"
 * menu: its project, the MCP servers of a new chat, and every setting without a
 * button of its own that the user changed. Reasoning and model show theirs.
 */
export function useComposerChips() {
  const chatStore = useChatStore()
  const agentStore = useAgentStore()
  const agentDefs = useAgentDefinitionsStore()
  const projectsStore = useProjectsStore()
  const { servers } = useMcpServers()

  const project = computed(() => projectsStore.get(chatStore.activeProjectId))

  const serverChips = computed<ComposerChip[]>(() => {
    if (chatStore.loadingMessages || chatStore.messages.length > 0) return []
    const selected = new Set(chatStore.selectedToolNames)
    const namespaces = new Map(agentStore.availableTools
      .filter(tool => tool.namespace.id.startsWith('mcp:') && selected.has(tool.key))
      .map(tool => [tool.namespace.id, tool.namespace.label]))
    return [...namespaces].map(([id, namespaceLabel]) => {
      const server = servers.value.find(item => item.id === id.slice(4))
      const label = server?.customName || server?.name || namespaceLabel
      return {
        id,
        label,
        title: `Tools from ${label}`,
        icon: getToolNamespaceIcon(id),
        iconUrl: server?.icon_url,
        panel: 'tools',
        toolNamespace: id,
        removeLabel: `Remove ${label} tools from selection`,
        remove: () => removeServer(id),
      }
    })
  })

  function removeServer(namespaceId: string): void {
    const keys = new Set(agentStore.availableTools
      .filter(tool => tool.namespace.id === namespaceId)
      .map(tool => tool.key))
    chatStore.setSelectedToolNames(chatStore.selectedToolNames.filter(key => !keys.has(key)))
  }

  /** Servers added to a new chat have their own chips, so "Tools" would only repeat them. */
  const toolsCoveredByServers = computed(() => {
    const defaults = new Set(chatStore.defaultToolNames)
    const selected = new Set(chatStore.selectedToolNames)
    if ([...defaults].some(key => !selected.has(key))) return false
    const shown = new Set(serverChips.value.map(chip => chip.id))
    const namespaceOf = new Map(agentStore.availableTools.map(tool => [tool.key, tool.namespace.id]))
    return [...selected].every(key => defaults.has(key) || shown.has(namespaceOf.get(key) ?? ''))
  })

  const subAgentSummary = computed(() => {
    const names = chatStore.sessionSubAgentIds.flatMap(id => agentDefs.get(id)?.name ?? [])
    if (names.length < 2) return names[0] ?? 'No sub-agents'
    return `${names[0]} + ${names.length - 1} more`
  })

  const memorySummary = computed(() => {
    const summary = memoryFolderScopeSummary(chatStore.memoryFolders, chatStore.sessionMemoryFolderIds)
    return summary === 'None' ? 'No memory' : summary
  })

  function settingChip(field: string, label: string, icon: string, panel: ComposerChipTarget): ComposerChip {
    return {
      id: field,
      label,
      title: `${field}: changed for this chat`,
      icon,
      panel,
      removeLabel: `Reset ${field} to the default`,
      remove: () => { void chatStore.resetChangedField(field) },
    }
  }

  const changedFields = computed<string[]>(() => {
    // Without the agent there is nothing to compare with yet.
    if (chatStore.loadingMessages || (chatStore.activeAgentId && !agentDefs.get(chatStore.activeAgentId))) return []
    return chatStore.activeAgentId ? chatStore.agentOverrideFields : chatStore.cynoOverrideFields
  })

  const changedChips = computed<ComposerChip[]>(() => {
    const changed = new Set(changedFields.value)
    const toolCount = chatStore.selectedToolNames.length
    return [
      ...(changed.has('Instructions')
        ? [settingChip('Instructions', 'Own instructions', 'lucide:scroll-text', 'instructions')] : []),
      ...(changed.has('Tools') && !toolsCoveredByServers.value
        ? [settingChip('Tools', toolCount ? `${toolCount} tool${toolCount === 1 ? '' : 's'}` : 'No tools selected', 'lucide:wrench', 'tools')] : []),
      ...(changed.has('Automatic tools')
        ? [settingChip('Automatic tools', `Automatic tools ${chatStore.sessionAutoToolRouting ? 'on' : 'off'}`, 'lucide:sparkles', 'tools')] : []),
      ...(changed.has('Memory')
        ? [settingChip('Memory', memorySummary.value, 'lucide:database', 'memory')] : []),
      ...(changed.has('Automatic memory')
        ? [settingChip('Automatic memory', `Automatic memory ${chatStore.sessionAutoMemory ? 'on' : 'off'}`, 'lucide:database-zap', 'memory')] : []),
      ...(changed.has('Sub-agents')
        ? [settingChip('Sub-agents', subAgentSummary.value, 'lucide:users', 'agents')] : []),
    ]
  })

  const chips = computed(() => [...serverChips.value, ...changedChips.value])
  /** The settings "Reset all" puts back; one change is quicker to take back where it was made. */
  const resettable = computed(() => changedFields.value.length > 1 ? changedFields.value : [])
  const hasChips = computed(() => Boolean(project.value) || chips.value.length > 0 || resettable.value.length > 0)

  return { project, chips, resettable, hasChips }
}
