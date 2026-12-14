<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAgentStore, type ToolInfo, type ToolNamespace } from '../../stores/agent-runtime.store'
import { useMcpServers } from '../../composables/useMcpServers'
import { Icon } from '@iconify/vue'
import CollapsibleSection from './CollapsibleSection.vue'
import TextField from './TextField.vue'
import BaseButton from './BaseButton.vue'
import ToolBehaviorBadges from './ToolBehaviorBadges.vue'
import { isAutoManagedBuiltInToolName, isBuiltInNamespaceId } from '../../utils/internal-tools'
import { getToolNamespaceIcon } from '../../utils/tool-namespace-icons'

const props = withDefaults(
  defineProps<{
    modelValue: string[]
    automaticToolStates?: Record<string, { active: boolean; criteria: string }>
  }>(),
  { automaticToolStates: () => ({}) }
)

const emit = defineEmits<{
  'update:modelValue': [value: string[]]
}>()

const agentStore = useAgentStore()
const { servers, loadServers } = useMcpServers()

const toolFilterText = ref('')
const brokenIcons = ref<Set<string>>(new Set())
const expandedNamespaces = ref<Set<string>>(new Set())
const debouncedSearchExpansion = ref(false)
let searchExpansionTimer: number | undefined

const selectedSet = computed(() => new Set(props.modelValue))
const selectableToolCount = computed(() => selectableTools(agentStore.availableTools).length)

/**
 * Composite key uniquely identifies a tool across namespaces.
 * Format matches the server-side ToolRegistry composite key: "namespaceId::toolName"
 */
function toolKey(tool: ToolInfo): string {
  return tool.key
}

function isSelected(tool: ToolInfo): boolean {
  if (isAutoManagedTool(tool)) return automaticToolState(tool).active
  return selectedSet.value.has(toolKey(tool))
}

function isAutoManagedTool(tool: ToolInfo): boolean {
  if (!isBuiltInNamespaceId(tool.namespace.id)) return false
  return isAutoManagedBuiltInToolName(tool.name)
}

function automaticToolState(tool: ToolInfo): { active: boolean; criteria: string } {
  return props.automaticToolStates[tool.name] ?? { active: false, criteria: automaticToolCriteria(tool.name) }
}

function automaticToolCriteria(toolName: string): string {
  if (toolName.startsWith('todo_')) return 'thinking mode and visible execution tools'
  if (toolName.startsWith('memory_')) return 'memory folder selected'
  if (toolName.startsWith('attachment_')) return 'large indexed attachment available'
  if (toolName === 'expand_available_toolset') return 'auto tool mode enabled'
  if (toolName === 'spawn_subagent' || toolName === 'continue_subagent') return 'sub-agent selected'
  return 'runtime criteria met'
}

function automaticToolBadge(tool: ToolInfo): string {
  return `automatic: ${automaticToolState(tool).criteria}`
}

function selectableTools(tools: ToolInfo[]): ToolInfo[] {
  return tools.filter((tool) => !isAutoManagedTool(tool))
}

function toggleTool(tool: ToolInfo): void {
  if (isAutoManagedTool(tool)) return
  const key = toolKey(tool)
  if (isSelected(tool)) {
    emit('update:modelValue', props.modelValue.filter((n) => n !== key))
  } else {
    emit('update:modelValue', [...props.modelValue, key])
  }
}

function selectAllTools(): void {
  emit('update:modelValue', selectableTools(agentStore.availableTools).map((t) => toolKey(t)))
}

function clearAllTools(): void {
  emit('update:modelValue', [])
}

const filteredTools = computed(() => {
  const query = toolFilterText.value.trim().toLowerCase()
  if (!query) return agentStore.availableTools
  return agentStore.availableTools.filter(
    (tool) =>
      tool.name.toLowerCase().includes(query) ||
      tool.description.toLowerCase().includes(query) ||
      tool.namespace.label.toLowerCase().includes(query)
  )
})

interface NamespaceGroup {
  namespace: ToolNamespace
  tools: ToolInfo[]
}

const groupedTools = computed<NamespaceGroup[]>(() => {
  const groups = new Map<string, NamespaceGroup>()
  for (const tool of filteredTools.value) {
    const key = tool.namespace.id
    if (!groups.has(key)) {
      groups.set(key, { namespace: tool.namespace, tools: [] })
    }
    groups.get(key)!.tools.push(tool)
  }
  return Array.from(groups.values()).sort((a, b) => {
    // Built-in tools always appear first
    if (isBuiltInNamespaceId(a.namespace.id) && !isBuiltInNamespaceId(b.namespace.id)) return -1
    if (!isBuiltInNamespaceId(a.namespace.id) && isBuiltInNamespaceId(b.namespace.id)) return 1
    return a.namespace.label.localeCompare(b.namespace.label)
  })
})

function namespaceIcon(namespaceId: string): string | null {
  if (!namespaceId.startsWith('mcp:') || brokenIcons.value.has(namespaceId)) return null
  return servers.value.find((server) => server.id === namespaceId.slice(4))?.icon_url ?? null
}

function markIconBroken(namespaceId: string): void {
  brokenIcons.value = new Set([...brokenIcons.value, namespaceId])
}

function isAutoApproved(tool: ToolInfo): boolean {
  return agentStore.isToolAutoApproved(tool.executionName)
}

function toggleApproval(tool: ToolInfo): void {
  agentStore.setToolApproval(tool.executionName, !isAutoApproved(tool))
}

function displayToolDescription(tool: ToolInfo): string {
  return tool.description.replace(/^\[MCP:\s*[^\]]*\]\s*/, '')
}

function toggleNamespace(group: NamespaceGroup): void {
  const allSelected = isNamespaceAllSelected(group)
  const current = new Set(props.modelValue)
  const tools = selectableTools(group.tools)
  if (allSelected) {
    for (const tool of tools) current.delete(toolKey(tool))
  } else {
    for (const tool of tools) current.add(toolKey(tool))
  }
  emit('update:modelValue', Array.from(current))
}

function isNamespaceAllSelected(group: NamespaceGroup): boolean {
  const tools = selectableTools(group.tools)
  return tools.length > 0 && tools.every((t) => isSelected(t))
}

function isNamespacePartiallySelected(group: NamespaceGroup): boolean {
  const tools = selectableTools(group.tools)
  const selectedCount = tools.filter((t) => isSelected(t)).length
  return selectedCount > 0 && selectedCount < tools.length
}

function selectedCount(group: NamespaceGroup): number {
  return selectableTools(group.tools).filter((t) => isSelected(t)).length
}

function selectableCount(group: NamespaceGroup): number {
  return selectableTools(group.tools).length
}

function autoManagedCount(group: NamespaceGroup): number {
  return group.tools.filter(isAutoManagedTool).length
}

function isNamespaceExpanded(namespaceId: string): boolean {
  return debouncedSearchExpansion.value || expandedNamespaces.value.has(namespaceId)
}

function setNamespaceExpanded(namespaceId: string, expanded: boolean): void {
  if (expanded) {
    expandedNamespaces.value.add(namespaceId)
  } else {
    expandedNamespaces.value.delete(namespaceId)
  }
}

watch(toolFilterText, (value) => {
  window.clearTimeout(searchExpansionTimer)
  if (!value.trim()) {
    debouncedSearchExpansion.value = false
    return
  }
  searchExpansionTimer = window.setTimeout(() => {
    debouncedSearchExpansion.value = true
  }, 150)
})

onBeforeUnmount(() => {
  window.clearTimeout(searchExpansionTimer)
})

onMounted(() => {
  if (servers.value.length === 0) void loadServers().catch(() => undefined)
})
</script>

<template>
  <div class="min-w-0 overflow-hidden rounded-xl border border-theme-700 bg-theme-900">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-theme-700 p-3 sm:px-4">
      <TextField
        v-model="toolFilterText"
        type="search"
        placeholder="Search tools and MCP servers…"
        aria-label="Search tools and MCP servers"
        class="min-w-0 flex-1 basis-60"
      />
      <span class="text-xs tabular-nums text-ink-muted">
        {{ modelValue.length }}/{{ selectableToolCount }} enabled
      </span>
      <div class="ml-auto flex items-center gap-1">
        <BaseButton
          variant="ghost"
          size="sm"
          @click="selectAllTools"
        >
          Enable all
        </BaseButton>
        <BaseButton
          variant="ghost"
          size="sm"
          @click="clearAllTools"
        >
          Disable all
        </BaseButton>
      </div>
    </div>

    <div class="divide-y divide-theme-800">
      <section
        v-for="group in groupedTools"
        :key="group.namespace.id"
        :aria-label="group.namespace.label"
      >
        <CollapsibleSection
          :model-value="isNamespaceExpanded(group.namespace.id)"
          @update:model-value="setNamespaceExpanded(group.namespace.id, $event)"
        >
          <template #trigger="{ expanded, toggle, triggerAttrs }">
            <div
              class="flex min-w-0 items-center transition-colors hover:bg-theme-800/50"
              :class="{ 'bg-theme-800/30': expanded }"
            >
              <!-- The padding makes the whole left edge of the row the checkbox's target. -->
              <label
                class="flex shrink-0 self-stretch items-center pl-3 pr-2 sm:pl-4"
                :class="selectableCount(group) ? 'cursor-pointer' : 'cursor-not-allowed'"
              >
                <input
                  type="checkbox"
                  :checked="isNamespaceAllSelected(group)"
                  :indeterminate="isNamespacePartiallySelected(group)"
                  :disabled="selectableCount(group) === 0"
                  :aria-label="`Toggle all ${group.namespace.label} tools`"
                  @change="toggleNamespace(group)"
                >
              </label>
              <button
                v-bind="triggerAttrs"
                class="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-1 pr-3 text-left focus-visible:-outline-offset-2 sm:pr-4"
                @click="toggle"
              >
                <span class="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-theme-800">
                  <img
                    v-if="namespaceIcon(group.namespace.id)"
                    :src="namespaceIcon(group.namespace.id)!"
                    alt=""
                    class="h-6 w-6 object-contain"
                    @error="markIconBroken(group.namespace.id)"
                  >
                  <Icon
                    v-else
                    :icon="getToolNamespaceIcon(group.namespace.id)"
                    class="h-4 w-4 text-ink-secondary"
                  />
                </span>
                <span class="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-3">
                  <span
                    class="min-w-0 text-sm font-medium wrap-anywhere"
                    :class="isBuiltInNamespaceId(group.namespace.id) ? 'text-accent-fg' : 'text-theme-200'"
                  >{{ group.namespace.label }}</span>
                  <span class="shrink-0 text-xs tabular-nums text-ink-muted sm:ml-auto">
                    <template v-if="selectableCount(group)">{{ selectedCount(group) }}/{{ selectableCount(group) }} enabled</template><template v-if="selectableCount(group) && autoManagedCount(group)"> · </template><template v-if="autoManagedCount(group)">{{ autoManagedCount(group) }} automatic</template>
                  </span>
                </span>
                <Icon
                  icon="lucide:chevron-down"
                  class="h-4 w-4 shrink-0 text-ink-muted transition-transform"
                  :class="{ 'rotate-180': expanded }"
                />
              </button>
            </div>
          </template>

          <ul class="divide-y divide-theme-800/70 border-t border-theme-800 bg-theme-950/40">
            <li
              v-for="tool in group.tools"
              :key="toolKey(tool)"
              class="flex items-start gap-3 pr-3 transition-colors hover:bg-theme-800/30 sm:pr-4"
            >
              <label
                class="flex min-w-0 flex-1 items-start gap-3 py-2.5 pl-3 sm:pl-4"
                :class="isAutoManagedTool(tool) ? 'cursor-not-allowed' : 'cursor-pointer'"
              >
                <input
                  type="checkbox"
                  class="mt-0.5"
                  :checked="isSelected(tool)"
                  :disabled="isAutoManagedTool(tool)"
                  :title="isAutoManagedTool(tool) ? automaticToolBadge(tool) : undefined"
                  @change="toggleTool(tool)"
                >
                <span class="min-w-0 flex-1">
                  <span class="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span class="min-w-0 font-mono text-sm text-theme-200 wrap-anywhere">{{ tool.name }}</span>
                    <span
                      v-if="isAutoManagedTool(tool)"
                      class="rounded px-1.5 py-0.5 text-[11px]"
                      :class="automaticToolState(tool).active ? 'bg-status-success/10 text-status-success' : 'bg-theme-800 text-ink-secondary'"
                    >{{ automaticToolBadge(tool) }}</span>
                    <ToolBehaviorBadges :annotations="tool.annotations" />
                  </span>
                  <span
                    class="mt-0.5 line-clamp-2 text-xs leading-relaxed text-ink-muted wrap-anywhere"
                    :title="displayToolDescription(tool)"
                  >{{ displayToolDescription(tool) }}</span>
                </span>
              </label>

              <button
                type="button"
                class="mt-2 inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs transition-colors"
                :class="isAutoApproved(tool)
                  ? 'bg-status-success/10 text-status-success hover:bg-status-success/20'
                  : 'bg-status-warning/10 text-status-warning hover:bg-status-warning/20'"
                :aria-label="`${tool.name}: ${isAutoApproved(tool) ? 'runs without asking' : 'asks before running'}`"
                :title="isAutoApproved(tool)
                  ? 'Runs without asking, for every agent. Click to require approval.'
                  : 'Asks before running, for every agent. Click to always allow it.'"
                @click="toggleApproval(tool)"
              >
                <Icon
                  :icon="isAutoApproved(tool) ? 'lucide:shield-check' : 'lucide:hand'"
                  class="h-3.5 w-3.5"
                />
                {{ isAutoApproved(tool) ? 'Allow' : 'Ask' }}
              </button>
            </li>
          </ul>
        </CollapsibleSection>
      </section>

      <p
        v-if="filteredTools.length === 0"
        class="px-4 py-8 text-center text-sm text-ink-muted"
      >
        {{ toolFilterText
          ? `No tools match "${toolFilterText}"`
          : 'No tools available. Configure MCP servers to add external tools.' }}
      </p>
    </div>
  </div>
</template>
