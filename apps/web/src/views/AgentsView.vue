<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Icon } from '@iconify/vue'
import { useAgentHealthStore } from '../stores/agent-health.store'
import { useAgentDefinitionsStore } from '../stores/agent-definitions.store'
import { useAgentStore } from '../stores/agent-runtime.store'
import { useProviderStore } from '../stores/provider.store'
import { useProviderLogos } from '../composables/useProviderLogos'
import { useCynoStore } from '../stores/cyno.store'
import { useMcpServers } from '../composables/useMcpServers'
import FormField from '../components/shared/FormField.vue'
import TextAreaField from '../components/shared/TextAreaField.vue'
import SelectField from '../components/shared/SelectField.vue'
import TextField from '../components/shared/TextField.vue'
import BaseButton from '../components/shared/BaseButton.vue'
import PageHeader from '../components/shared/PageHeader.vue'
import IconButton from '../components/shared/IconButton.vue'
import DataTable from '../components/shared/DataTable.vue'
import SelectionBar from '../components/shared/SelectionBar.vue'
import BaseCard from '../components/shared/BaseCard.vue'
import HoverTooltip from '../components/shared/HoverTooltip.vue'
import ModalDialog from '../components/shared/ModalDialog.vue'
import AgentAvatar from '../components/shared/AgentAvatar.vue'
import ProviderModelSelect from '../components/shared/ProviderModelSelect.vue'
import type { Column } from '../components/shared/DataTable.vue'
import type { AgentDefinition } from '../api/types'
import type { SelectOption } from '../components/shared/select'
import { NEW_AGENT_BEHAVIOR } from '../utils/agent-defaults'
import { askConfirm } from '../composables/useConfirm'
import { useSelection } from '../composables/useSelection'
import { nameList } from '../utils/selection'

const agentDefs = useAgentDefinitionsStore()
const agentStore = useAgentStore()
const agentHealth = useAgentHealthStore()
const providerStore = useProviderStore()
const router = useRouter()
const cyno = useCynoStore()
const { logoUrl } = useProviderLogos()
const { servers, loadServers } = useMcpServers()
const TOOLTIP_MAX_TOOLS = 20

const showCreateDialog = ref(false)
const newName = ref('')
const newDescription = ref('')
const searchQuery = ref('')
type StateFilter = 'all' | 'ready' | 'warning'
const stateFilter = ref<StateFilter>('all')
const STATE_FILTERS: SelectOption<StateFilter>[] = [
  { value: 'all', label: 'All states' },
  { value: 'ready', label: 'Ready' },
  { value: 'warning', label: 'Needs attention' },
]
const page = ref(0)
const activeSortKey = ref<string | null>(null)
const editProviderId = ref('')
const editModel = ref('')
const editSaving = ref(false)
const dragReorderId = ref<string | null>(null)
const dropTargetId = ref<string | null>(null)
const brokenIcons = ref<Set<string>>(new Set())

onMounted(() => {
  if (!cyno.profile) void cyno.load()
  void agentDefs.load()
  void agentHealth.loadMemoryFolders()
  if (servers.value.length === 0) void loadServers().catch(() => undefined)
})

function getProviderName(agent: AgentDefinition): string {
  return providerStore.providers.find(provider => provider.id === agent.providerId)?.name || 'Unknown'
}
function getModelDisplayName(agent: AgentDefinition): string {
  if (!agent.model) return 'No model selected'
  return agent.model.split('/').filter(Boolean).at(-1) || agent.model
}
function getProviderLogoUrl(agent: AgentDefinition): string | null {
  const provider = providerStore.providers.find(item => item.id === agent.providerId)
  return provider ? logoUrl(provider.type) : null
}
function matchesSearch(agent: AgentDefinition, query: string): boolean {
  return [agent.name, agent.description || '', agent.model || '', getProviderName(agent)]
    .some(value => value.toLocaleLowerCase().includes(query))
}
function defaultAgentSort(a: AgentDefinition, b: AgentDefinition): number {
  if (a.favorite !== b.favorite) return a.favorite ? -1 : 1
  return (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name)
}

const tableAgents = computed(() => [...agentDefs.agents].sort(defaultAgentSort))
const hasAnyAgents = computed(() => agentDefs.agents.length > 0)
const hasFilters = computed(() => Boolean(searchQuery.value.trim()) || stateFilter.value !== 'all')
const agentColumns: Column<AgentDefinition>[] = [
  { key: 'favorite', label: '', ariaLabel: 'Favorite', width: '36px', sortable: true, sortValue: agent => agent.favorite },
  { key: 'name', label: 'Name', width: 'minmax(240px, 1.45fr)', sortable: true, sortValue: agent => agent.name },
  { key: 'model', label: 'Model / Provider', width: 'minmax(200px, 0.85fr)', sortable: true, editable: true, sortValue: agent => `${getModelDisplayName(agent)}\u0000${getProviderName(agent)}` },
  { key: 'info', label: 'Info', width: '130px' },
  { key: 'date', label: 'Date', width: '140px', sortable: true, sortValue: agent => agent.createdAt },
  { key: 'actions', label: 'Actions', width: '84px', class: 'text-right' },
]
const agentIssues = computed(() => new Map(
  [...agentHealth.healthByAgent].map(([id, health]) => [id, health.issues]),
))
const filteredTableAgents = computed(() => tableAgents.value.filter(agent => {
  if (stateFilter.value === 'all') return true
  const hasIssues = Boolean(agentIssues.value.get(agent.id)?.length)
  return stateFilter.value === 'warning' ? hasIssues : agentHealth.healthByAgent.get(agent.id)?.status === 'ready'
}))

const tableRef = ref<{ editSelected: (columnKey: string, anchor: HTMLElement) => void } | null>(null)
/** The agents on all pages that the search and filter let through. */
const matchingAgents = computed(() => {
  const query = searchQuery.value.trim().toLocaleLowerCase()
  return query ? filteredTableAgents.value.filter(agent => matchesSearch(agent, query)) : filteredTableAgents.value
})
const selection = useSelection(() => matchingAgents.value.map(agent => agent.id))
const { selectedIds: selectedAgentIds, visibleIds: selectedVisibleIds } = selection

watch([searchQuery, stateFilter], () => { page.value = 0 })

function clearFilters(): void {
  searchQuery.value = ''
  stateFilter.value = 'all'
}

function startInlineEdit(item: AgentDefinition, column: Column<AgentDefinition>): void {
  editSaving.value = false
  if (column.key === 'model') {
    editProviderId.value = item.providerId
    editModel.value = item.model
  }
}

function toolNamespaces(agent: AgentDefinition): { mcps: { id: string; label: string }[]; categories: string[] } {
  const namespaces = new Map<string, { id: string; label: string }>()
  for (const key of agent.tools) {
    const namespace = agentStore.availableTools.find(tool => tool.key === key)?.namespace
    if (namespace) namespaces.set(namespace.id, namespace)
  }
  const values = [...namespaces.values()]
  return {
    mcps: values.filter(namespace => namespace.id.startsWith('mcp:')),
    categories: values
      .filter(namespace => !namespace.id.startsWith('mcp:'))
      .map(namespace => namespace.label.replace(/^Built-In:\s*/i, '')),
  }
}
function namespaceIcon(namespaceId: string): string | null {
  if (brokenIcons.value.has(namespaceId)) return null
  return servers.value.find(server => server.id === namespaceId.slice(4))?.icon_url ?? null
}
function markIconBroken(namespaceId: string): void {
  brokenIcons.value = new Set([...brokenIcons.value, namespaceId])
}
async function saveInlineModel(items: AgentDefinition[], finish: () => void): Promise<void> {
  if (!editProviderId.value || editSaving.value) return
  editSaving.value = true
  try {
    await Promise.all(items.map(agent => agentDefs.update(agent.id, { providerId: editProviderId.value, model: editModel.value })))
    finish()
  } finally { editSaving.value = false }
}
async function createAgent(): Promise<void> {
  if (!newName.value.trim()) return
  const agent = await agentDefs.create({
    name: newName.value.trim(), internalName: '', description: newDescription.value.trim(), category: '',
    favorite: false, iconUrl: null, providerId: providerStore.lastUsedProviderId || '',
    model: providerStore.lastUsedProvider?.defaultModel || '', systemPrompt: '', tools: [],
    ...NEW_AGENT_BEHAVIOR,
  })
  showCreateDialog.value = false
  newName.value = ''
  newDescription.value = ''
  router.push(`/agents/${agent.id}`)
}
function confirmDelete(agent: AgentDefinition): void {
  void askConfirm({
    title: `Delete “${agent.name}”?`,
    message: 'The agent and its settings are deleted. This cannot be undone.',
    confirmLabel: 'Delete agent',
    tone: 'danger',
    action: async () => {
      await agentDefs.remove(agent.id)
      selection.remove(agent.id)
    },
  })
}
function confirmDeleteSelected(): void {
  const agents = matchingAgents.value.filter(agent => selection.isSelected(agent.id))
  if (agents.length === 1) return confirmDelete(agents[0])
  void askConfirm({
    title: `Delete ${agents.length} agents?`,
    message: 'The agents and their settings are deleted. This cannot be undone.',
    detail: nameList(agents.map(agent => agent.name)),
    confirmLabel: 'Delete agents',
    tone: 'danger',
    action: async () => {
      for (const agent of agents) {
        // After a failure, trying again goes on with what is left.
        if (!selection.isSelected(agent.id)) continue
        await agentDefs.remove(agent.id)
        selection.remove(agent.id)
      }
    },
  })
}
async function duplicateAgent(id: string): Promise<void> { await agentDefs.duplicate(id) }
async function toggleFavorite(agent: AgentDefinition): Promise<void> { await agentDefs.update(agent.id, { favorite: !agent.favorite }) }

function onReorderDragStart(event: DragEvent, agentId: string): void {
  if (activeSortKey.value) return
  dragReorderId.value = agentId
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', agentId)
  }
}
function onReorderDragOver(event: DragEvent, targetId: string): void {
  if (activeSortKey.value) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  if (!dragReorderId.value || dragReorderId.value === targetId) {
    dropTargetId.value = null
    return
  }
  dropTargetId.value = targetId
}
function onReorderDragLeave(event: DragEvent, targetId: string): void {
  const related = event.relatedTarget as HTMLElement | null
  const current = event.currentTarget as HTMLElement
  if ((!related || !current.contains(related)) && dropTargetId.value === targetId) dropTargetId.value = null
}
async function onReorderDrop(event: DragEvent, targetId: string): Promise<void> {
  event.preventDefault()
  const draggedId = dragReorderId.value
  dragReorderId.value = null
  dropTargetId.value = null
  if (!draggedId || draggedId === targetId) return
  const list = [...tableAgents.value]
  const fromIndex = list.findIndex(agent => agent.id === draggedId)
  const targetIndex = list.findIndex(agent => agent.id === targetId)
  if (fromIndex < 0 || targetIndex < 0) return
  const [moved] = list.splice(fromIndex, 1)
  // Keep the target's original numeric position. This makes dropping onto an
  // adjacent row exchange their positions in either direction.
  list.splice(targetIndex, 0, moved)
  await Promise.all(list.map((agent, index) => agent.sortOrder === index ? Promise.resolve() : agentDefs.update(agent.id, { sortOrder: index })))
}
function onReorderDragEnd(): void {
  dragReorderId.value = null
  dropTargetId.value = null
}
function agentRowClass(agent: AgentDefinition): string | undefined {
  if (dragReorderId.value === agent.id) return 'opacity-60'
  if (dropTargetId.value === agent.id) return 'ring-1 ring-inset ring-accent-500/70'
  return undefined
}
function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
}
</script>

<template>
  <div class="h-full overflow-y-auto">
    <PageHeader
      title="Agents"
      description="Create and manage your AI agents."
    >
      <template #actions>
        <TextField
          v-if="hasAnyAgents"
          v-model="searchQuery"
          type="search"
          aria-label="Search agents"
          placeholder="Search agents, providers, or models…"
          class="flex-1 basis-full sm:w-72 sm:flex-initial sm:basis-auto"
        />
        <SelectField
          v-if="hasAnyAgents"
          v-model="stateFilter"
          :options="STATE_FILTERS"
          aria-label="Filter agents by state"
          class="w-40"
        />
        <BaseButton
          variant="primary"
          icon="lucide:plus"
          class="shrink-0"
          @click="showCreateDialog = true"
        >
          New Agent
        </BaseButton>
      </template>
    </PageHeader>

    <div class="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <!-- Cyno, the default assistant, is configured like an agent but is always present. -->
      <RouterLink
        :to="{ name: 'cyno' }"
        class="mb-4 flex items-center gap-3 rounded-xl border border-accent-500/25 bg-accent-500/5 px-4 py-3 transition-colors hover:bg-accent-500/10"
      >
        <span class="h-10 w-10 shrink-0 overflow-hidden rounded-lg">
          <AgentAvatar
            :name="cyno.name"
            :icon-url="cyno.iconUrl"
            :avatar="cyno.avatar"
            :pending="!cyno.profile"
            animate="hover"
          />
        </span>
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2 text-sm font-medium text-theme-100">
            {{ cyno.name }}
            <span class="rounded bg-accent-500/15 px-1.5 py-0.5 text-[11px] font-medium text-accent-fg">Default</span>
          </div>
          <p class="mt-0.5 text-xs text-ink-muted">
            Your default assistant. New chats start with these settings.
          </p>
        </div>
        <Icon
          icon="lucide:chevron-right"
          class="h-4 w-4 shrink-0 text-ink-muted"
        />
      </RouterLink>

      <DataTable
        v-if="hasAnyAgents"
        ref="tableRef"
        v-model:selected-ids="selectedAgentIds"
        v-model:page="page"
        :items="filteredTableAgents"
        :columns="agentColumns"
        :filter-text="searchQuery"
        :filter-predicate="matchesSearch"
        selectable
        pagination
        :page-size="30"
        pagination-position="both"
        row-clickable
        :row-draggable="() => !activeSortKey"
        :row-class="agentRowClass"
        :empty-message="hasFilters ? 'No agents match the current filters.' : 'No agents found.'"
        @row-click="router.push(`/agents/${$event.id}`)"
        @sort-change="activeSortKey = $event; onReorderDragEnd()"
        @cell-edit-start="startInlineEdit"
        @row-dragstart="(item, event) => onReorderDragStart(event, item.id)"
        @row-dragover="(item, event) => onReorderDragOver(event, item.id)"
        @row-dragleave="(item, event) => onReorderDragLeave(event, item.id)"
        @row-drop="(item, event) => onReorderDrop(event, item.id)"
        @row-dragend="onReorderDragEnd"
      >
        <template #col-favorite="{ item }">
          <button
            class="rounded-md p-1"
            :class="item.favorite ? 'text-status-warning [&_path]:fill-current' : 'text-ink-faint hover:text-status-warning'"
            :title="item.favorite ? 'Remove from favorites' : 'Add to favorites'"
            @click.stop="toggleFavorite(item)"
          >
            <Icon
              icon="lucide:star"
              class="h-4 w-4"
            />
          </button>
        </template>
        <template #col-name="{ item }">
          <div
            class="flex min-w-0 items-start gap-3"
            :class="activeSortKey ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing'"
          >
            <div class="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg">
              <AgentAvatar
                :name="item.name"
                :icon-url="item.iconUrl"
                :avatar="item.avatar"
                animate="hover"
              />
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1 text-sm font-medium text-theme-100">
                <span class="truncate">{{ item.name }}</span><Icon
                  v-if="agentIssues.get(item.id)?.length"
                  icon="lucide:alert-triangle"
                  class="h-3.5 w-3.5 shrink-0 text-status-warning"
                  :title="agentIssues.get(item.id)?.join('\n')"
                  :aria-label="`Unavailable assignments: ${agentIssues.get(item.id)?.join(', ')}`"
                />
              </div>
              <div
                v-if="item.description"
                class="mt-0.5 line-clamp-2 text-xs text-ink-muted"
              >
                {{ item.description }}
              </div>
            </div>
          </div>
        </template>
        <template #col-model="{ item }">
          <div class="flex min-w-0 items-center gap-2 pr-4">
            <img
              v-if="getProviderLogoUrl(item)"
              :src="getProviderLogoUrl(item) || ''"
              :alt="getProviderName(item)"
              class="h-5 w-5 shrink-0 rounded object-contain"
            >
            <div class="min-w-0">
              <div class="truncate text-[13px] font-medium text-theme-200">
                {{ getModelDisplayName(item) }}
              </div>
            </div>
          </div>
        </template>
        <template #edit-col-model="{ items, finish, cancel }">
          <ProviderModelSelect
            v-model:provider-id="editProviderId"
            v-model="editModel"
            :providers="providerStore.providers"
            :model-types="['llm', 'image', 'video', 'transcription']"
            placeholder="Choose the new model"
          />
          <div class="mt-3 flex justify-end gap-2">
            <BaseButton
              variant="ghost"
              size="sm"
              @click="cancel"
            >
              Cancel
            </BaseButton>
            <BaseButton
              variant="primary"
              size="sm"
              :disabled="!editProviderId || editSaving"
              @click="saveInlineModel(items, finish)"
            >
              {{ editSaving ? 'Saving…' : `Apply to ${items.length}` }}
            </BaseButton>
          </div>
        </template>
        <template #col-info="{ item }">
          <div class="flex items-center gap-2 text-xs text-ink-muted">
            <HoverTooltip
              placement="mouse"
              :max-width="220"
            >
              <span
                class="flex items-center gap-1 rounded px-1.5 py-0.5"
                :class="item.autoToolRouting ? 'bg-status-success/15 text-status-success' : 'bg-theme-700/50 text-ink-muted'"
              ><Icon
                icon="lucide:wrench"
                class="h-3 w-3"
              />{{ item.tools.length }}</span>
              <template #content>
                <div
                  class="mb-2 font-medium"
                  :class="item.autoToolRouting ? 'text-status-success' : 'text-ink-secondary'"
                >
                  {{ item.autoToolRouting ? 'Finds its tools automatically' : 'Only uses selected tools' }}
                </div>
                <div v-if="toolNamespaces(item).mcps.length">
                  <div class="mb-1 font-medium text-ink-secondary">
                    MCP servers
                  </div>
                  <div
                    v-for="namespace in toolNamespaces(item).mcps"
                    :key="namespace.id"
                    class="flex items-center gap-1.5 py-0.5 text-xs text-theme-300"
                  >
                    <span class="flex h-4 w-4 shrink-0 items-center justify-center overflow-hidden rounded bg-theme-800">
                      <img
                        v-if="namespaceIcon(namespace.id)"
                        :src="namespaceIcon(namespace.id)!"
                        alt=""
                        class="h-3.5 w-3.5 object-contain"
                        @error="markIconBroken(namespace.id)"
                      >
                      <Icon
                        v-else
                        icon="lucide:plug"
                        class="h-3 w-3 text-ink-secondary"
                      />
                    </span>
                    <span class="truncate">{{ namespace.label }}</span>
                  </div>
                </div>
                <div
                  v-if="toolNamespaces(item).categories.length"
                  :class="toolNamespaces(item).mcps.length ? 'mt-2' : ''"
                >
                  <div class="mb-1 font-medium text-ink-secondary">
                    Categories
                  </div>
                  <div
                    v-for="name in toolNamespaces(item).categories"
                    :key="`category:${name}`"
                    class="truncate py-0.5 text-xs text-theme-300"
                  >
                    {{ name }}
                  </div>
                </div>
              </template>
            </HoverTooltip>
            <HoverTooltip
              :disabled="!item.subAgents?.length"
              placement="mouse"
              :max-width="220"
            >
              <span class="flex items-center gap-1 rounded bg-theme-700/50 px-1.5 py-0.5"><Icon
                icon="lucide:users"
                class="h-3 w-3"
              />{{ item.subAgents?.length || 0 }}</span>
              <template #content>
                <div class="mb-1.5 font-medium text-theme-300">
                  {{ item.subAgents?.length }} sub-agent{{ item.subAgents?.length === 1 ? '' : 's' }}
                </div><div
                  v-for="subAgent in item.subAgents?.slice(0, TOOLTIP_MAX_TOOLS)"
                  :key="subAgent.agentId"
                  class="truncate py-0.5 text-xs text-theme-300"
                >
                  {{ agentDefs.get(subAgent.agentId)?.name ?? subAgent.agentId }}
                </div>
              </template>
            </HoverTooltip>
            <HoverTooltip
              placement="mouse"
              :max-width="220"
            >
              <span
                class="flex items-center rounded px-1.5 py-1"
                :class="item.autoMemory ? 'bg-status-success/15 text-status-success' : 'bg-theme-700/50 text-ink-faint'"
              ><Icon
                icon="lucide:database"
                class="h-3 w-3"
              /></span>
              <template #content>
                <div
                  class="font-medium"
                  :class="item.autoMemory ? 'text-status-success' : 'text-ink-secondary'"
                >
                  Auto memory is {{ item.autoMemory ? 'enabled' : 'disabled' }}
                </div>
              </template>
            </HoverTooltip>
          </div>
        </template>
        <template #col-date="{ item }">
          <div class="flex items-center gap-1 whitespace-nowrap text-xs text-ink-muted">
            <Icon
              icon="lucide:calendar"
              class="h-3 w-3"
            />{{ formatDate(item.createdAt) }}
          </div>
        </template>
        <template #col-actions="{ item }">
          <div class="flex items-center justify-end gap-1">
            <IconButton
              icon="lucide:copy"
              label="Duplicate agent"
              @click.stop="duplicateAgent(item.id)"
            />
            <IconButton
              icon="lucide:trash-2"
              label="Delete agent"
              variant="danger"
              @click.stop="confirmDelete(item)"
            />
          </div>
        </template>
      </DataTable>

      <BaseCard
        v-else
        class="p-12 text-center"
        aria-labelledby="agents-empty-title"
      >
        <div class="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-theme-800">
          <Icon
            icon="lucide:bot"
            class="h-8 w-8 text-ink-faint"
          />
        </div>
        <h3
          id="agents-empty-title"
          class="mb-2 text-lg font-medium text-theme-200"
        >
          No agents yet
        </h3>
        <p class="mx-auto mb-4 max-w-md text-sm text-ink-muted">
          Create an agent with the model, instructions, and tools for the way you work.
        </p>
        <BaseButton
          variant="primary"
          icon="lucide:plus"
          @click="showCreateDialog = true"
        >
          Create Agent
        </BaseButton>
      </BaseCard>
      <div
        v-if="hasAnyAgents && hasFilters"
        class="mt-4 flex items-center justify-between text-sm text-ink-muted"
      >
        <span>Filters active</span><button
          class="hit-area text-ink-secondary hover:text-theme-200"
          @click="clearFilters"
        >
          Clear filters
        </button>
      </div>

      <SelectionBar
        :count="selectedVisibleIds.length"
        :total="matchingAgents.length"
        @select-all="selection.selectAll"
        @clear="selection.clear"
      >
        <BaseButton
          variant="ghost"
          size="sm"
          icon="lucide:cpu"
          class="shrink-0"
          @click="tableRef?.editSelected('model', $event.currentTarget as HTMLElement)"
        >
          Change model
        </BaseButton>
        <BaseButton
          variant="danger-soft"
          size="sm"
          icon="lucide:trash-2"
          class="shrink-0"
          @click="confirmDeleteSelected"
        >
          Delete
        </BaseButton>
      </SelectionBar>

      <ModalDialog
        :show="showCreateDialog"
        title="Create New Agent"
        icon="lucide:bot"
        icon-color="accent"
        @close="showCreateDialog = false"
      >
        <div class="space-y-4">
          <FormField label="Name">
            <TextField
              v-model="newName"
              autocomplete="off"
              placeholder="My Agent"
              @keydown.enter="createAgent"
            />
          </FormField>
          <FormField
            label="Description"
            optional
          >
            <TextAreaField
              v-model="newDescription"
              placeholder="What does this agent do?"
              class="h-20"
            />
          </FormField>
        </div>
        <template #actions>
          <div class="flex justify-end gap-2">
            <BaseButton
              variant="ghost"
              @click="showCreateDialog = false"
            >
              Cancel
            </BaseButton><BaseButton
              variant="primary"
              :disabled="!newName.trim()"
              @click="createAgent"
            >
              Create Agent
            </BaseButton>
          </div>
        </template>
      </ModalDialog>
    </div>
  </div>
</template>
