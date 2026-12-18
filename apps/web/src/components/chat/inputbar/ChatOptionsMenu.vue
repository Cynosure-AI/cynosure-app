<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { ToolInfo } from '../../../stores/agent-runtime.store'
import { Icon } from '@iconify/vue'
import IconButton from '../../shared/IconButton.vue'
import AgentAvatar from '../../shared/AgentAvatar.vue'
import MenuLabel from '../../shared/MenuLabel.vue'
import MenuSeparator from '../../shared/MenuSeparator.vue'
import PopoverPanel from '../../shared/PopoverPanel.vue'
import type { PopoverCloseReason } from '../../shared/popover'
import { useChatStore } from '../../../stores/chat.store'
import { useAgentStore } from '../../../stores/agent-runtime.store'
import { useAgentDefinitionsStore } from '../../../stores/agent-definitions.store'
import { useMcpServers } from '../../../composables/useMcpServers'
import { useProjectsStore } from '../../../stores/projects.store'
import ProjectIcon from '../../project/ProjectIcon.vue'
import { useRouter } from 'vue-router'
import { isBuiltInNamespaceId } from '../../../utils/internal-tools'
import { groupSelectableTools, toolGroupSelectionState, withToolGroup, type ToolGroup } from '../../../utils/tool-groups'
import { getToolNamespaceIcon } from '../../../utils/tool-namespace-icons'
import { memoryFolderScopeSummary } from '../../../utils/memory-folder-selection'
import type { ChatOptionsPanel as Panel } from '../../../composables/useComposerChips'
import MemoryFolderPicker from '../../memory/MemoryFolderPicker.vue'

type FileSource = 'attach' | 'browseLibrary' | 'browseMemories' | 'browseProject'
const emit = defineEmits<{ attach: []; browseLibrary: []; browseMemories: []; browseProject: [] }>()
const chatStore = useChatStore()
const agentStore = useAgentStore()
const agentDefs = useAgentDefinitionsStore()
const { servers, loadServers } = useMcpServers()
const projectsStore = useProjectsStore()
const router = useRouter()

const root = ref<HTMLElement | null>(null)
const open = ref(false)
const panel = ref<Panel>('main')
const search = ref('')
const toolNamespace = ref<string | null>(null)
/** A page opened from a chip, which Escape closes instead of going up a level. */
const directPage = ref<string | null>(null)
const brokenMcpIcons = ref<Set<string>>(new Set())

const setupEntries = computed(() => [
  { id: 'project', label: 'Project', field: '', icon: 'lucide:folder-kanban', value: activeProject.value?.name ?? '' },
  { id: 'tools', label: 'Tools', field: 'Tools', icon: 'lucide:wrench', value: withAutomatic(chatStore.sessionAutoToolRouting, selectedCount(chatStore.selectedToolNames)) },
  { id: 'memory', label: 'Memory', field: 'Memory', icon: 'lucide:database', value: withAutomatic(chatStore.sessionAutoMemory, memoryScopeSummary.value) },
  { id: 'agents', label: 'Sub-agents', field: 'Sub-agents', icon: 'lucide:users', value: selectedCount(chatStore.sessionSubAgentIds) },
] as const)
/** The switch at the top of the Tools and Memory pages. */
const automatic = computed(() => {
  if (search.value || toolNamespace.value) return null
  if (panel.value === 'tools') return { label: 'Automatic tools', detail: 'Finds the right tools for each message. The ones you select below are always included.', on: chatStore.sessionAutoToolRouting, toggle: setAutoTools }
  if (panel.value === 'memory') return { label: 'Automatic memory', detail: 'Looks up what fits your message in the selected folders.', on: chatStore.sessionAutoMemory, toggle: setAutoMemory }
  return null
})
const fileSources = computed(() => {
  const sources: { id: FileSource; label: string; detail: string; icon: string }[] = [
    { id: 'attach', label: 'Upload', detail: 'Upload files from your device', icon: 'lucide:upload' },
    { id: 'browseLibrary', label: 'Library', detail: 'Attach from the Library', icon: 'lucide:library' },
    { id: 'browseMemories', label: 'Memory file', detail: 'Attach a document from Memory', icon: 'lucide:brain' },
  ]
  if (activeProject.value?.rootPath) {
    sources.push({ id: 'browseProject', label: 'Project', detail: `Attach a file from ${activeProject.value.name}`, icon: 'lucide:folder-open' })
  }
  return sources
})
/** "Automatic" alone says enough when nothing is picked by hand. */
function withAutomatic(automatic: boolean, value: string): string {
  return automatic ? ['Automatic', value].filter(Boolean).join(' · ') : value
}
function selectedCount(selected: readonly string[]): string {
  return selected.length ? `${selected.length} selected` : ''
}
const toolGroups = computed(() => {
  const query = search.value.toLowerCase().trim()
  return groupSelectableTools(agentStore.availableTools)
    .filter(group => !query || group.label.toLowerCase().includes(query) || group.tools.some(tool => `${tool.name} ${tool.description}`.toLowerCase().includes(query)))
})
const activeTools = computed(() => {
  const group = toolGroups.value.find(item => item.id === toolNamespace.value)
  if (!group) return []
  const query = search.value.toLowerCase().trim()
  return !query || group.label.toLowerCase().includes(query)
    ? group.tools
    : group.tools.filter(tool => `${tool.name} ${tool.description}`.toLowerCase().includes(query))
})
const visibleAgents = computed(() => agentDefs.agents.filter(agent => `${agent.name} ${agent.internalName || ''} ${agent.description || ''}`.toLowerCase().includes(search.value.toLowerCase().trim())))
const memoryScopeSummary = computed(() => chatStore.memoryFolders.length
  ? memoryFolderScopeSummary(chatStore.memoryFolders, chatStore.sessionMemoryFolderIds)
  : '')
const activeProject = computed(() => projectsStore.get(chatStore.activeProjectId))
const visibleProjects = computed(() => {
  const query = search.value.toLowerCase().trim()
  return projectsStore.activeProjects.filter(project => !query || `${project.name} ${project.description}`.toLowerCase().includes(query))
})
const searchLabels: Record<Panel, string> = { main: '', project: 'projects', tools: 'tools', memory: 'memory', agents: 'sub-agents' }
const projectError = ref('')
async function chooseProject(projectId: string | null): Promise<void> {
  projectError.value = ''
  try {
    await chatStore.setConversationProject(projectId)
    close()
    void projectsStore.load()
  } catch (cause) {
    projectError.value = cause instanceof Error ? cause.message : String(cause)
  }
}
function newProject(): void {
  close()
  void router.push({ name: 'projects', query: { new: '1' } })
}
const changedFields = computed(() => new Set(chatStore.activeAgentId
  ? chatStore.agentOverrideFields : chatStore.cynoOverrideFields))
function entryChanged(field: string): boolean {
  return changedFields.value.has(field) || changedFields.value.has(`Automatic ${field.toLowerCase()}`)
}

function setMemoryFolders(ids: string[]): void {
  chatStore.sessionMemoryFolderIds.splice(0, chatStore.sessionMemoryFolderIds.length, ...ids)
  chatStore.sessionMemorySelectionInitialized = true
  chatStore.markOverridesModified()
}
function toggleTool(tool: ToolInfo): void {
  const selected = new Set(chatStore.selectedToolNames)
  if (selected.has(tool.key)) selected.delete(tool.key)
  else selected.add(tool.key)
  chatStore.setSelectedToolNames([...selected])
}
function groupSelected(group: ToolGroup): boolean {
  return toolGroupSelectionState(group, chatStore.selectedToolNames) === true
}
function groupSelectionState(group: ToolGroup): boolean | 'mixed' {
  return toolGroupSelectionState(group, chatStore.selectedToolNames)
}
function toggleGroup(group: ToolGroup): void {
  chatStore.setSelectedToolNames(withToolGroup(group, chatStore.selectedToolNames, !groupSelected(group)))
}
function namespaceIcon(namespaceId: string): string | null {
  if (!namespaceId.startsWith('mcp:') || brokenMcpIcons.value.has(namespaceId)) return null
  return servers.value.find(server => server.id === namespaceId.slice(4))?.icon_url ?? null
}
function markIconBroken(namespaceId: string): void {
  brokenMcpIcons.value = new Set([...brokenMcpIcons.value, namespaceId])
}
function toggleAgent(id: string): void {
  const index = chatStore.sessionSubAgentIds.indexOf(id)
  if (index < 0) chatStore.sessionSubAgentIds.push(id)
  else chatStore.sessionSubAgentIds.splice(index, 1)
  chatStore.markOverridesModified()
}
function setAutoTools(): void {
  chatStore.sessionAutoToolRouting = !chatStore.sessionAutoToolRouting
  chatStore.markOverridesModified()
}
function setAutoMemory(): void {
  chatStore.sessionAutoMemory = !chatStore.sessionAutoMemory
  chatStore.markOverridesModified()
}
function navigate(next: Panel): void {
  panel.value = next
  search.value = ''
  if (next === 'memory') void chatStore.loadMemoryFolders()
  if (next === 'tools' && !servers.value.length) void loadServers().catch(() => undefined)
  if (next === 'project') {
    projectError.value = ''
    void projectsStore.ensureLoaded().catch(() => undefined)
  }
}
const page = computed(() => `${panel.value}/${toolNamespace.value ?? ''}`)
function openPanel(next: Panel, namespaceId?: string): void {
  toolNamespace.value = namespaceId ?? null
  navigate(next)
  directPage.value = page.value
  open.value = true
}
defineExpose({ openPanel })
function close(): void {
  open.value = false
  directPage.value = null
  panel.value = 'main'
  search.value = ''
  toolNamespace.value = null
}
function back(): void {
  if (panel.value === 'tools' && toolNamespace.value) toolNamespace.value = null
  else navigate('main')
  search.value = ''
}
function onClose(reason: PopoverCloseReason): void {
  if (reason === 'escape' && panel.value !== 'main' && page.value !== directPage.value) back()
  else close()
}
function pickFile(source: FileSource): void {
  close()
  if (source === 'attach') emit('attach')
  else if (source === 'browseLibrary') emit('browseLibrary')
  else if (source === 'browseMemories') emit('browseMemories')
  else emit('browseProject')
}
onMounted(() => {
  void projectsStore.ensureLoaded().catch(() => undefined)
})
</script>

<template>
  <span class="inline-flex min-w-0 items-center gap-1">
    <button
      ref="root"
      type="button"
      class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-theme-700 text-theme-300 transition-colors hover:border-theme-500 hover:bg-theme-700 hover:text-theme-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
      :class="open ? 'bg-theme-700 text-theme-100' : ''"
      aria-label="Add and configure chat options"
      aria-haspopup="dialog"
      :aria-expanded="open"
      @click="open ? close() : open = true"
    >
      <Icon
        icon="lucide:plus"
        class="h-5 w-5"
      />
    </button>
    <slot />
  </span>

  <PopoverPanel
    :open="open"
    :anchor="root"
    label="Chat options"
    placement="above"
    :max-height="520"
    class="flex w-90 max-w-[calc(100vw-1rem)] flex-col"
    @close="onClose"
  >
    <button
      v-if="panel !== 'main'"
      type="button"
      class="flex w-full shrink-0 items-center gap-2 border-b border-theme-700 px-2 py-2 text-left transition-colors hover:bg-theme-800 focus-visible:bg-theme-800 focus-visible:outline-none"
      :aria-label="panel === 'tools' && toolNamespace ? 'Back to tools' : 'Back to chat options'"
      @click="back"
    >
      <span class="p-1.5">
        <Icon
          icon="lucide:chevron-left"
          class="h-4 w-4"
        />
      </span>
      <span class="text-xs font-semibold">{{ panel === 'tools' && toolNamespace ? toolGroups.find(group => group.id === toolNamespace)?.label : setupEntries.find(item => item.id === panel)?.label }}</span>
    </button>
    <div
      v-if="panel !== 'main'"
      class="border-b border-theme-800 p-2"
    >
      <label class="flex items-center gap-2 rounded-lg border border-theme-700 bg-theme-800 px-2.5 py-2 focus-within:border-accent-500">
        <Icon
          icon="lucide:search"
          class="h-4 w-4 text-ink-muted"
        />
        <input
          v-model="search"
          type="search"
          class="min-w-0 flex-1 bg-transparent text-xs text-theme-100 outline-none placeholder:text-ink-muted"
          :placeholder="`Search ${searchLabels[panel]}…`"
          :aria-label="`Search ${searchLabels[panel]}`"
        >
      </label>
    </div>
    <button
      v-if="automatic"
      type="button"
      class="flex w-full shrink-0 items-center gap-3 border-b border-theme-800 px-4 py-2.5 text-left hover:bg-theme-800 focus-visible:bg-theme-800 focus-visible:outline-none"
      role="switch"
      :aria-checked="automatic.on"
      :aria-label="automatic.label"
      @click="automatic.toggle"
    >
      <span class="min-w-0 flex-1">
        <span
          class="block text-sm"
          :class="changedFields.has(automatic.label) ? 'text-accent-fg' : 'text-theme-100'"
        >{{ automatic.label }}</span>
        <span class="block text-xs text-ink-muted">{{ automatic.detail }}</span>
      </span>
      <span
        class="relative h-5 w-9 shrink-0 rounded-full transition-colors"
        :class="automatic.on ? 'bg-accent-600' : 'bg-theme-600'"
      ><span
        class="absolute top-0.5 h-4 w-4 rounded-full transition-all"
        :class="automatic.on ? 'left-4.5 bg-accent-on' : 'left-0.5 bg-white'"
      /></span>
    </button>
    <div class="min-h-0 overflow-y-auto p-1.5">
      <template v-if="panel === 'main'">
        <div
          role="group"
          aria-label="Attach"
        >
          <MenuLabel>Attach</MenuLabel>
          <div class="flex gap-1.5 px-1 pb-1">
            <button
              v-for="source in fileSources"
              :key="source.id"
              type="button"
              class="flex min-w-0 flex-1 flex-col items-center gap-1.5 rounded-lg border border-theme-700 px-1 py-2.5 text-theme-200 transition-colors hover:bg-theme-800 hover:text-theme-100 focus-visible:bg-theme-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
              :title="source.detail"
              :aria-label="source.detail"
              @click="pickFile(source.id)"
            >
              <Icon
                :icon="source.icon"
                class="h-4.5 w-4.5 shrink-0"
              />
              <span class="max-w-full truncate text-xs">{{ source.label }}</span>
            </button>
          </div>
        </div>
        <MenuSeparator />
        <div
          role="group"
          aria-label="Chat setup"
        >
          <MenuLabel>Chat setup</MenuLabel>
          <button
            v-for="entry in setupEntries"
            :key="entry.id"
            type="button"
            class="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-theme-800 focus-visible:bg-theme-800 focus-visible:outline-none"
            @click="navigate(entry.id)"
          >
            <Icon
              :icon="entry.icon"
              class="h-4.5 w-4.5 shrink-0"
              :class="entryChanged(entry.field) ? 'text-accent-fg' : 'text-theme-300'"
            />
            <span
              class="min-w-0 flex-1 truncate text-sm"
              :class="entryChanged(entry.field) ? 'text-accent-fg' : 'text-theme-100'"
            >{{ entry.label }}</span>
            <span
              v-if="entry.value"
              class="max-w-40 truncate text-xs text-ink-muted"
            >{{ entry.value }}</span>
            <Icon
              icon="lucide:chevron-right"
              class="h-4 w-4 text-ink-muted"
            />
          </button>
        </div>
      </template>
      <template v-else-if="panel === 'tools'">
        <template v-if="!toolNamespace">
          <div
            v-for="group in toolGroups"
            :key="group.id"
            class="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-theme-800"
            @click="toggleGroup(group)"
          >
            <button
              type="button"
              class="hit-area flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent-500"
              role="checkbox"
              :aria-checked="groupSelectionState(group)"
              :aria-label="`Select all tools in ${group.label}`"
            >
              <span
                class="flex h-4 w-4 shrink-0 items-center justify-center rounded border"
                :class="groupSelectionState(group) ? 'border-accent-500 accent-action bg-accent-500 text-accent-on' : 'border-theme-600 bg-theme-950'"
              >
                <Icon
                  v-if="groupSelectionState(group)"
                  :icon="groupSelected(group) ? 'lucide:check' : 'lucide:minus'"
                  class="h-3 w-3"
                />
              </span>
              <span class="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-md bg-theme-800">
                <img
                  v-if="namespaceIcon(group.id)"
                  :src="namespaceIcon(group.id)!"
                  alt=""
                  class="h-6 w-6 object-contain"
                  @error="markIconBroken(group.id)"
                >
                <Icon
                  v-else
                  :icon="getToolNamespaceIcon(group.id)"
                  class="h-4 w-4"
                  :class="isBuiltInNamespaceId(group.id) ? 'text-accent-fg' : 'text-ink-secondary'"
                />
              </span>
              <span class="min-w-0 flex-1 truncate text-xs">{{ group.label }}</span>
            </button>
            <span class="text-xs text-ink-muted">{{ group.tools.filter(tool => chatStore.selectedToolNames.includes(tool.key)).length }}/{{ group.tools.length }}</span>
            <IconButton
              icon="lucide:chevron-right"
              :label="`Open ${group.label} tools`"
              size="sm"
              @click.stop="toolNamespace = group.id; search = ''"
            />
          </div>
          <div
            v-if="!toolGroups.length"
            class="px-3 py-5 text-center text-xs text-ink-muted"
          >
            No tools found
          </div>
        </template>
        <template v-else>
          <label
            v-for="tool in activeTools"
            :key="tool.key"
            class="flex cursor-pointer gap-2.5 rounded-lg px-2.5 py-2 hover:bg-theme-800"
          ><input
            type="checkbox"
            class="mt-0.5"
            :checked="chatStore.selectedToolNames.includes(tool.key)"
            @change="toggleTool(tool)"
          ><span class="min-w-0"><span class="block truncate text-xs">{{ tool.name }}</span><span class="block text-xs text-ink-muted">{{ tool.description.replace(/^\[MCP:\s*[^\]]*\]\s*/, '') }}</span></span></label>
          <div
            v-if="!activeTools.length"
            class="px-3 py-5 text-center text-xs text-ink-muted"
          >
            No tools found
          </div>
        </template>
      </template>
      <template v-else-if="panel === 'memory'">
        <p class="px-3 py-2 text-xs text-ink-muted">
          Clear all folders to turn memory off for this chat, its sub-agents and Dream. What was already used stays in the chat.
        </p>
        <MemoryFolderPicker
          :folders="chatStore.memoryFolders"
          :model-value="chatStore.sessionMemoryFolderIds"
          :search="search"
          max-height=""
          class="px-1 pt-1"
          @update:model-value="setMemoryFolders"
        />
      </template>
      <template v-else-if="panel === 'project'">
        <button
          type="button"
          class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-theme-800"
          role="menuitemradio"
          :aria-checked="!activeProject"
          @click="chooseProject(null)"
        >
          <Icon
            icon="lucide:circle-off"
            class="h-4 w-4 shrink-0 text-ink-muted"
          />
          <span class="min-w-0 flex-1 text-xs">No project</span>
          <Icon
            v-if="!activeProject"
            icon="lucide:check"
            class="h-4 w-4 text-accent-fg"
          />
        </button>
        <button
          v-for="project in visibleProjects"
          :key="project.id"
          type="button"
          class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-theme-800"
          role="menuitemradio"
          :aria-checked="project.id === chatStore.activeProjectId"
          @click="chooseProject(project.id)"
        >
          <ProjectIcon
            :project="project"
            class="h-4 w-4"
          />
          <span class="min-w-0 flex-1"><span class="block truncate text-xs">{{ project.name }}</span><span
            v-if="project.description"
            class="block truncate text-xs text-ink-muted"
          >{{ project.description }}</span></span>
          <Icon
            v-if="project.id === chatStore.activeProjectId"
            icon="lucide:check"
            class="h-4 w-4 text-accent-fg"
          />
        </button>
        <div
          v-if="!visibleProjects.length"
          class="px-3 py-3 text-center text-xs text-ink-muted"
        >
          No projects found
        </div>
        <p
          v-if="projectError"
          role="alert"
          class="px-3 py-2 text-xs text-status-danger"
        >
          {{ projectError }}
        </p>
        <div class="mx-2 my-1 border-t border-theme-700/75" />
        <button
          type="button"
          class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-theme-800"
          @click="newProject"
        >
          <Icon
            icon="lucide:plus"
            class="h-4 w-4 text-ink-muted"
          />
          New project…
        </button>
      </template>
      <template v-else-if="panel === 'agents'">
        <label
          v-for="agent in visibleAgents"
          :key="agent.id"
          class="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 hover:bg-theme-800"
        ><input
          type="checkbox"
          :checked="chatStore.sessionSubAgentIds.includes(agent.id)"
          @change="toggleAgent(agent.id)"
        ><span class="h-4 w-4 shrink-0 overflow-hidden rounded-sm"><AgentAvatar
          :name="agent.name"
          :icon-url="agent.iconUrl"
          :avatar="agent.avatar"
        /></span><span class="min-w-0"><span class="block truncate text-xs">{{ agent.name }}</span><span class="block truncate text-xs text-ink-muted">{{ agent.description || agent.internalName }}</span></span></label>
        <div
          v-if="!visibleAgents.length"
          class="px-3 py-5 text-center text-xs text-ink-muted"
        >
          No sub-agents found
        </div>
      </template>
    </div>
  </PopoverPanel>
</template>
