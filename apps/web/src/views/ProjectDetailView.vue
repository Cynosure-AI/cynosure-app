<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Icon } from '@iconify/vue'
import AgentSelect from '../components/shared/AgentSelect.vue'
import TextAreaField from '../components/shared/TextAreaField.vue'
import BaseButton from '../components/shared/BaseButton.vue'
import PageHeader from '../components/shared/PageHeader.vue'
import SaveBar from '../components/shared/SaveBar.vue'
import TabBar, { type TabDef } from '../components/shared/TabBar.vue'
import BaseCard from '../components/shared/BaseCard.vue'
import HoverTooltip from '../components/shared/HoverTooltip.vue'
import ProjectBoard from '../components/project/ProjectBoard.vue'
import ProjectTimeline from '../components/project/ProjectTimeline.vue'
import ProjectMemoryTab from '../components/project/ProjectMemoryTab.vue'
import ProjectFolderTab from '../components/project/ProjectFolderTab.vue'
import ProjectIcon from '../components/project/ProjectIcon.vue'
import ProjectForm, { type ProjectDraft } from '../components/project/ProjectForm.vue'
import RichContent from '../components/shared/RichContent.vue'
import { api, type ConversationRow } from '../api/client'
import type { CronJob } from '../api/types'
import { useProjectsStore } from '../stores/projects.store'
import { useAgentDefinitionsStore } from '../stores/agent-definitions.store'
import { useChatStore } from '../stores/chat.store'
import { useAgentStore } from '../stores/agent-runtime.store'
import { useProjectChat } from '../composables/useProjectChat'
import { formatRelativeTime } from '../utils/project-format'
import { cronToHuman } from '../utils/cron-helpers'
import { useCynoStore } from '../stores/cyno.store'
import { useDeleteProject } from '../composables/useDeleteProject'
import { useUnsavedChanges } from '../composables/useUnsavedChanges'

const cyno = useCynoStore()

type ProjectTab = 'overview' | 'chats' | 'board' | 'memories' | 'folder' | 'timeline' | 'settings'

const route = useRoute()
const router = useRouter()
const projectsStore = useProjectsStore()
const agentDefs = useAgentDefinitionsStore()
const chatStore = useChatStore()
const agentStore = useAgentStore()
const { startProjectChat } = useProjectChat()

const projectId = computed(() => route.params.id as string)
const project = computed(() => projectsStore.get(projectId.value))
/** The address decides which tab is open, so anything unsaved in a tab can hold on to it. */
const activeTab = computed<ProjectTab>({
  get: tabFromQuery,
  // The open memory subfolder only means something on the Memory tab.
  set: (tab) => void router.replace({ query: { ...route.query, tab: tab === 'overview' ? undefined : tab, folder: tab === 'memories' ? route.query.folder : undefined } }),
})
const conversations = ref<ConversationRow[]>([])
const cronJobs = ref<CronJob[]>([])
const editingBrief = ref(false)
const briefDraft = ref('')
/** The brief the draft started from, so a save cannot overwrite an agent's newer version unseen. */
const briefBase = ref('')
const settingsDraft = ref<ProjectDraft | null>(null)
/** The settings the draft started from. Only differences are saved, so changes made elsewhere survive. */
const settingsBase = ref<ProjectDraft | null>(null)
const settingsDirty = computed(() => JSON.stringify(settingsDraft.value) !== JSON.stringify(settingsBase.value))
const briefDirty = computed(() => editingBrief.value && briefDraft.value !== briefBase.value)
const saving = ref(false)
const refreshingBrief = ref(false)
const error = ref('')

const memoryFolder = computed(() => chatStore.memoryFolders.find((folder) => folder.id === project.value?.memoryFolderId))
const memoryFileCount = computed(() => (memoryFolder.value?.fileCount ?? 0) + (memoryFolder.value?.descendantFileCount ?? 0))
const defaultAgentIconUrl = computed(() => project.value?.defaultAgentId ? agentIconUrl(project.value.defaultAgentId) : cyno.brandIconUrl)
const tabs = computed<TabDef<ProjectTab>[]>(() => [
  { value: 'overview', label: 'Overview', icon: 'lucide:layout-dashboard' },
  { value: 'board', label: 'Board', icon: 'lucide:square-kanban', badge: project.value?.openTaskCount || undefined, badgeTitle: `${project.value?.openTaskCount ?? 0} open tasks` },
  { value: 'chats', label: 'Chats', icon: 'lucide:message-square', badge: project.value?.conversationCount || undefined },
  { value: 'memories', label: 'Memory', icon: 'lucide:brain', badge: memoryFolder.value ? memoryFileCount.value || undefined : undefined, badgeTitle: `${memoryFileCount.value} memory files` },
  ...(project.value?.rootPath ? [{ value: 'folder' as const, label: 'Folder', icon: 'lucide:folder-code' }] : []),
  { value: 'timeline', label: 'Timeline', icon: 'lucide:history' },
  { value: 'settings', label: 'Settings', icon: 'lucide:settings', warning: settingsDirty.value ? 'Unsaved changes' : undefined },
])

function tabFromQuery(): ProjectTab {
  const tab = route.query.tab
  return tab === 'chats' || tab === 'board' || tab === 'memories' || tab === 'folder' || tab === 'timeline' || tab === 'settings' ? tab : 'overview'
}

function agentIconUrl(agentId: string | null): string | null {
  return agentId ? (agentDefs.get(agentId)?.iconUrl || null) : null
}

function agentName(agentId: string | null): string {
  return agentId ? (agentDefs.get(agentId)?.name ?? 'Unknown agent') : cyno.name
}

function toDraft(): ProjectDraft | null {
  const current = project.value
  if (!current) return null
  return {
    name: current.name,
    description: current.description,
    instructions: current.instructions,
    rootPath: current.rootPath,
    defaultAgentId: current.defaultAgentId ?? '',
    color: current.color,
    icon: current.icon,
    memoryFolderId: current.memoryFolderId ?? '',
    createMemoryFolder: false,
  }
}

async function guarded(action: () => Promise<unknown>): Promise<boolean> {
  saving.value = true
  error.value = ''
  try {
    await action()
    return true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
    return false
  } finally {
    saving.value = false
  }
}

async function loadRelated(): Promise<void> {
  const id = projectId.value
  const [rows, jobs] = await Promise.allSettled([api.chat.listProjectConversations(id), api.cronJobs.list()])
  if (id !== projectId.value) return
  if (rows.status === 'fulfilled') conversations.value = rows.value
  if (jobs.status === 'fulfilled') cronJobs.value = jobs.value.filter((job) => job.projectId === id)
}

/** Waiting for a scheduled wait to resume it, and not doing anything else meanwhile. */
function isWaiting(row: ConversationRow): boolean {
  return Boolean(row.wait_until) && !agentStore.liveExecutionConversationIds.includes(row.id)
}

function resumeLabel(row: ConversationRow): string {
  return `Waiting. Resumes at ${new Date(row.wait_until!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
}

const context = ref<Awaited<ReturnType<typeof api.projects.context>>>()
const preview = ref<Awaited<ReturnType<typeof api.projects.previewBrief>>>()
const inspectedAgent = ref('')
watch([projectId, () => project.value?.defaultAgentId], () => {
  inspectedAgent.value = project.value?.defaultAgentId ?? ''
}, { immediate: true })
let contextRequest = 0
watch([project, () => projectsStore.tasksByProject[projectId.value], activeTab, inspectedAgent], async () => {
  const request = ++contextRequest
  if (!project.value || activeTab.value !== 'overview') return
  try {
    const result = await api.projects.context(projectId.value, inspectedAgent.value)
    if (request === contextRequest) context.value = result
  } catch {
    if (request === contextRequest) context.value = undefined
  }
}, { immediate: true })

async function refreshBrief(): Promise<void> {
  const id = projectId.value
  refreshingBrief.value = true
  await guarded(async () => {
    const proposal = await api.projects.previewBrief(id)
    if (id !== projectId.value || editingBrief.value) return
    preview.value = proposal
    briefBase.value = proposal.base
    briefDraft.value = proposal.brief
    editingBrief.value = true
  })
  refreshingBrief.value = false
}

function startBriefEdit(): void {
  preview.value = undefined
  briefDraft.value = project.value?.brief ?? ''
  briefBase.value = briefDraft.value
  editingBrief.value = true
}

async function saveBrief(): Promise<void> {
  const saved = await guarded(() => projectsStore.update(projectId.value, { brief: briefDraft.value, expectedBrief: briefBase.value }))
  if (saved) {
    editingBrief.value = false
    return
  }
  // After a conflict the user has been told; saving again replaces the newer brief on purpose.
  await projectsStore.refreshProject(projectId.value)
  briefBase.value = project.value?.brief ?? briefBase.value
}

function resetSettings(): void {
  settingsDraft.value = toDraft()
  settingsBase.value = toDraft()
  error.value = ''
}

async function saveSettings(): Promise<void> {
  const draft = settingsDraft.value
  const base = settingsBase.value
  if (!draft?.name.trim() || !base || !settingsDirty.value || saving.value) return
  const values = {
    name: draft.name.trim(),
    description: draft.description,
    instructions: draft.instructions,
    rootPath: draft.rootPath,
    defaultAgentId: draft.defaultAgentId || null,
    memoryFolderId: draft.memoryFolderId || null,
    createMemoryFolder: draft.createMemoryFolder,
    color: draft.color,
    icon: draft.icon,
  }
  const changed = Object.fromEntries(Object.entries(values)
    .filter(([field]) => draft[field as keyof typeof values] !== base[field as keyof typeof values]))
  if (await guarded(async () => {
    await projectsStore.update(projectId.value, changed)
    // A renamed project takes its memory folder along.
    if ('name' in changed) void chatStore.loadMemoryFolders()
    resetSettings()
  })) return
  error.value = `Changes were not saved: ${error.value}`
}

useUnsavedChanges({
  dirty: () => settingsDirty.value || briefDirty.value,
  saving: () => saving.value,
  message: 'This project has changes that have not been saved.',
  discard: () => {
    resetSettings()
    editingBrief.value = false
  },
})

async function toggleArchived(): Promise<void> {
  if (project.value) await guarded(() => projectsStore.update(projectId.value, { archived: !project.value!.archived }))
}

const askDeleteProject = useDeleteProject()
async function deleteProject(): Promise<void> {
  if (project.value && await askDeleteProject(project.value)) await router.push({ name: 'projects' })
}

async function openConversation(row: ConversationRow): Promise<void> {
  await chatStore.selectConversation(row.id, row.agent_id)
  await router.push({ name: 'conversation', params: { conversationId: row.id } })
}

function newChat(): void {
  if (project.value) void startProjectChat(project.value)
}

watch(activeTab, (tab) => {
  if (tab === 'settings' && !settingsDirty.value) resetSettings()
})

watch(projectId, () => {
  context.value = undefined
  editingBrief.value = false
  resetSettings()
  void loadRelated()
})

// The Folder tab disappears when the project directory is removed.
watch(() => project.value?.rootPath, (rootPath) => {
  if (project.value && !rootPath && activeTab.value === 'folder') activeTab.value = 'overview'
}, { immediate: true })

// A new project's memory folder is created after the chat store loaded its folder list.
watch(() => project.value?.memoryFolderId, (folderId) => {
  if (folderId && !chatStore.memoryFolders.some((folder) => folder.id === folderId)) void chatStore.loadMemoryFolders()
}, { immediate: true })

watch(() => project.value?.updatedAt, () => {
  // Keep the settings form current, but never replace what is being typed.
  if (activeTab.value === 'settings' && !saving.value && !settingsDirty.value) resetSettings()
})

onMounted(async () => {
  if (!agentDefs.loaded) void agentDefs.load()
  await projectsStore.ensureLoaded()
  if (!project.value) await projectsStore.refreshProject(projectId.value)
  if (!project.value) {
    await router.replace({ name: 'projects' })
    return
  }
  if (activeTab.value === 'settings') resetSettings()
  void loadRelated()
})

const stopWaitUpdates = api.chat.onWaitsChanged(() => void loadRelated())
onBeforeUnmount(stopWaitUpdates)
</script>

<template>
  <div
    v-if="project"
    class="h-full overflow-y-auto"
  >
    <PageHeader
      :title="project.name"
      :description="project.description"
      :back-to="{ name: 'projects' }"
      back-label="Projects"
    >
      <template #actions>
        <BaseButton
          :to="{ name: 'library', query: { project: project.id } }"
          icon="lucide:library"
        >
          Library
        </BaseButton>
        <BaseButton
          variant="primary"
          icon="lucide:message-circle-plus"
          @click="newChat"
        >
          New chat
        </BaseButton>
      </template>
      <template #icon>
        <ProjectIcon
          :project="project"
          tile
          class="h-12 w-12"
        />
      </template>
      <template
        v-if="project.archived"
        #badge
      >
        <span class="rounded bg-theme-800 px-1.5 py-0.5 text-xs font-medium text-ink-muted">Archived</span>
      </template>
      <template #tabs>
        <TabBar
          v-model="activeTab"
          :tabs="tabs"
        />
      </template>
    </PageHeader>

    <!-- The board gets more room: its four lanes are what need the width. -->
    <main
      class="mx-auto px-4 py-6 sm:px-6 lg:px-8"
      :class="activeTab === 'board' ? 'max-w-384' : 'max-w-7xl'"
    >
      <p
        v-if="error && activeTab !== 'settings'"
        role="alert"
        class="mb-4 rounded-lg bg-status-danger/10 px-3 py-2 text-sm text-status-danger"
      >
        {{ error }}
      </p>

      <!-- Overview -->
      <div
        v-if="activeTab === 'overview'"
        class="grid gap-6 lg:grid-cols-3"
      >
        <BaseCard class="p-5 lg:col-span-2">
          <div class="mb-3 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 class="text-base font-semibold text-theme-100">
                Brief
              </h2>
              <p class="mt-0.5 text-xs text-ink-muted">
                Agents read this summary alongside the live board.
                <template v-if="project.briefUpdatedAt">
                  Updated {{ formatRelativeTime(project.briefUpdatedAt) }}.
                </template>
              </p>
            </div>
            <div
              v-if="!editingBrief"
              class="flex shrink-0 gap-1.5"
            >
              <BaseButton
                size="sm"
                icon="lucide:refresh-cw"
                :loading="refreshingBrief"
                :disabled="saving"
                title="Ask Cyno’s model to draft a revision from the brief and board for your review"
                @click="refreshBrief"
              >
                {{ refreshingBrief ? 'Preparing…' : 'Refresh brief' }}
              </BaseButton>
              <BaseButton
                size="sm"
                icon="lucide:history"
                title="How the brief and project changed over time"
                @click="activeTab = 'timeline'"
              >
                History
              </BaseButton>
              <BaseButton
                size="sm"
                icon="lucide:pencil"
                @click="startBriefEdit"
              >
                Edit
              </BaseButton>
            </div>
          </div>

          <div
            v-if="context?.warnings.length"
            class="mb-3 rounded-lg border border-theme-700 p-3 text-xs text-status-warning"
          >
            {{ context.warnings.join(' ') }}
          </div>
          <form
            v-if="editingBrief"
            class="space-y-3"
            @submit.prevent="saveBrief"
          >
            <details
              v-if="preview && preview.brief === briefDraft"
              open
              class="text-sm"
            >
              <summary class="cursor-pointer">
                Proposed changes · review before saving
              </summary>
              <div class="my-3 max-h-72 overflow-auto whitespace-pre-wrap break-words">
                <span
                  v-for="(segment, index) in preview.diff"
                  :key="index"
                  :class="{ 'text-status-success underline': segment.type === 'added', 'text-status-error line-through': segment.type === 'removed' }"
                >{{ segment.text }}</span>
              </div>
            </details>
            <TextAreaField
              v-model="briefDraft"
              rows="14"
              maxlength="6000"
              aria-label="Project brief"
              mono
            />
            <div class="flex justify-end gap-2">
              <BaseButton
                variant="ghost"
                @click="editingBrief = false"
              >
                Cancel
              </BaseButton>
              <BaseButton
                type="submit"
                variant="primary"
                :disabled="saving"
              >
                Save brief
              </BaseButton>
            </div>
          </form>
          <div
            v-else-if="project.brief"
            class="prose-sm text-sm text-theme-200"
          >
            <RichContent :content="project.brief" />
          </div>
          <p
            v-else
            class="rounded-lg border border-dashed border-theme-700 px-4 py-6 text-center text-sm text-ink-muted"
          >
            No brief yet. Agents write one once the goal is clear, or you can start it yourself.
          </p>
        </BaseCard>

        <div class="space-y-4">
          <BaseCard class="min-w-0 p-5 text-sm">
            <h2 class="text-base font-semibold text-theme-100">
              Context for agents
            </h2>
            <details
              v-if="context"
              class="my-3 text-xs text-ink-muted"
            >
              <summary class="cursor-pointer">
                Inspect new chat context
              </summary>
              <AgentSelect
                v-model="inspectedAgent"
                :agents="agentDefs.agents"
                include-default
                :default-label="cyno.name"
                size="sm"
                class="mt-2"
                aria-label="Preview agent"
              />
              <p class="mt-2">
                Project instructions and state · ~{{ context.estimatedTokens }} tokens
              </p>
              <p class="mt-2">
                Default memory selection · {{ context.memory.join(', ') || 'Off' }}
              </p>
              <p class="mt-2 break-words">
                Project tools · {{ context.tools.join(', ') }}
              </p>
              <pre class="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words">{{ [context.instructions, context.state].join('\n\n') }}</pre>
            </details>
            <dl class="mt-1 divide-y divide-theme-700/60">
              <div class="relative py-4 pl-12">
                <dt class="font-medium text-ink-muted">
                  <span class="absolute left-0 top-4 flex h-9 w-9 items-center justify-center overflow-hidden rounded-lg border border-theme-700/70 bg-theme-900/60">
                    <img
                      v-if="defaultAgentIconUrl"
                      :src="defaultAgentIconUrl"
                      alt=""
                      class="h-full w-full object-cover"
                    >
                    <Icon
                      v-else
                      icon="lucide:bot"
                      class="h-5 w-5"
                      aria-hidden="true"
                    />
                  </span>
                  Default agent
                </dt>
                <dd class="mt-1 break-words text-theme-100">
                  {{ agentName(project.defaultAgentId) }}
                </dd>
              </div>
              <div class="relative py-4 pl-12">
                <dt class="font-medium text-ink-muted">
                  <span class="absolute left-0 top-4 flex h-9 w-9 items-center justify-center rounded-lg border border-theme-700/70 bg-theme-900/60">
                    <Icon
                      icon="lucide:database"
                      class="h-5 w-5"
                      aria-hidden="true"
                    />
                  </span>
                  <span class="inline-flex items-center gap-1.5">
                    Memory folder
                    <HoverTooltip>
                      <Icon
                        icon="lucide:circle-help"
                        class="h-3.5 w-3.5 cursor-help text-ink-faint"
                        role="img"
                        aria-label="About memory folders"
                      />
                      <template #content>
                        Available by default in new project chats. Check the chat’s memory selection for access.
                      </template>
                    </HoverTooltip>
                  </span>
                </dt>
                <dd class="mt-2">
                  <button
                    v-if="memoryFolder"
                    type="button"
                    class="block w-full rounded-lg border border-theme-700/70 bg-theme-900/60 px-3 py-2 text-left font-mono text-xs leading-relaxed text-theme-200 transition-colors [overflow-wrap:anywhere] hover:border-theme-600 hover:text-accent-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
                    :title="`Browse ${memoryFolder.folderPath || memoryFolder.name}`"
                    @click="activeTab = 'memories'"
                  >
                    {{ memoryFolder.folderPath || memoryFolder.name }}
                  </button>
                  <p
                    v-else
                    class="text-xs text-ink-faint"
                  >
                    None
                  </p>
                </dd>
              </div>
              <div class="relative py-4 pl-12">
                <dt class="font-medium text-ink-muted">
                  <span class="absolute left-0 top-4 flex h-9 w-9 items-center justify-center rounded-lg border border-theme-700/70 bg-theme-900/60">
                    <Icon
                      icon="lucide:folder-code"
                      class="h-5 w-5"
                      aria-hidden="true"
                    />
                  </span>
                  Project folder
                </dt>
                <dd class="mt-2">
                  <button
                    v-if="project.rootPath"
                    type="button"
                    class="block w-full rounded-lg border border-theme-700/70 bg-theme-900/60 px-3 py-2 text-left font-mono text-xs leading-relaxed text-theme-200 transition-colors [overflow-wrap:anywhere] hover:border-theme-600 hover:text-accent-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
                    :title="`Browse ${project.rootPath}`"
                    @click="activeTab = 'folder'"
                  >
                    {{ project.rootPath }}
                  </button>
                  <p
                    v-else
                    class="text-xs text-ink-faint"
                  >
                    None
                  </p>
                </dd>
              </div>
              <div class="relative py-4 pl-12">
                <dt class="font-medium text-ink-muted">
                  <span class="absolute left-0 top-4 flex h-9 w-9 items-center justify-center rounded-lg border border-theme-700/70 bg-theme-900/60">
                    <Icon
                      icon="lucide:scroll-text"
                      class="h-5 w-5"
                      aria-hidden="true"
                    />
                  </span>
                  <span class="inline-flex items-center gap-1.5">
                    Instructions
                    <HoverTooltip>
                      <Icon
                        icon="lucide:circle-help"
                        class="h-3.5 w-3.5 cursor-help text-ink-faint"
                        role="img"
                        aria-label="About project instructions"
                      />
                      <template #content>
                        Written by you; followed in every chat of this project
                      </template>
                    </HoverTooltip>
                  </span>
                </dt>
                <dd class="mt-2">
                  <div
                    :class="project.instructions ? 'rounded-lg border border-theme-700/70 bg-theme-900/60 px-3 py-2 text-theme-200' : 'text-ink-faint'"
                  >
                    <p class="line-clamp-4 whitespace-pre-wrap text-xs leading-relaxed [overflow-wrap:anywhere]">
                      {{ project.instructions || 'None' }}
                    </p>
                  </div>
                </dd>
              </div>
            </dl>
            <div class="border-t border-theme-700/60 pt-4">
              <button
                type="button"
                class="hit-area inline-flex items-center gap-1.5 rounded text-xs font-medium text-accent-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
                @click="activeTab = 'settings'"
              >
                Edit project settings
                <Icon
                  icon="lucide:chevron-right"
                  class="h-3.5 w-3.5"
                  aria-hidden="true"
                />
              </button>
            </div>
          </BaseCard>

          <BaseCard
            v-if="cronJobs.length"
            class="space-y-2 p-5 text-sm"
          >
            <h2 class="text-base font-semibold text-theme-100">
              Schedules
            </h2>
            <RouterLink
              v-for="job in cronJobs"
              :key="job.id"
              :to="{ name: 'cron-detail', params: { id: job.id } }"
              class="flex items-center gap-2 rounded-md px-2 py-1.5 text-theme-300 hover:bg-theme-800"
            >
              <Icon
                icon="lucide:calendar-clock"
                class="h-4 w-4 shrink-0"
                :class="job.enabled ? 'text-status-info' : 'text-ink-faint'"
              />
              <span class="min-w-0 flex-1">
                <span class="block truncate">{{ job.name || job.prompt || 'Unnamed schedule' }}</span>
                <span
                  class="block truncate text-xs text-ink-muted"
                  :title="job.schedule"
                >{{ cronToHuman(job.schedule) }}{{ job.enabled ? '' : ' · Paused' }}</span>
              </span>
            </RouterLink>
          </BaseCard>
        </div>
      </div>

      <!-- Chats -->
      <div v-else-if="activeTab === 'chats'">
        <div
          v-if="!conversations.length"
          class="rounded-xl border border-dashed border-theme-700 px-6 py-12 text-center text-sm text-ink-muted"
        >
          No chats yet. Start one here, or move an existing chat in with the project button in the chat header.
        </div>
        <ul
          v-else
          class="divide-y divide-theme-700 overflow-hidden rounded-xl border border-theme-700 bg-theme-800"
        >
          <li
            v-for="row in conversations"
            :key="row.id"
          >
            <button
              type="button"
              class="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-theme-700/60"
              @click="openConversation(row)"
            >
              <span class="relative flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-theme-700 text-ink-muted">
                <img
                  v-if="agentIconUrl(row.agent_id)"
                  :src="agentIconUrl(row.agent_id)!"
                  :alt="`${agentName(row.agent_id)} icon`"
                  class="h-full w-full object-cover"
                  :class="{ 'opacity-15': isWaiting(row) }"
                >
                <Icon
                  v-else
                  :icon="row.origin === 'cron' ? 'lucide:calendar-clock' : row.agent_id ? 'lucide:bot' : 'lucide:message-square'"
                  class="h-4 w-4"
                  :class="{ 'opacity-15': isWaiting(row) }"
                />
                <span
                  v-if="isWaiting(row)"
                  class="absolute inset-0 flex items-center justify-center bg-theme-950/30"
                  role="img"
                  :aria-label="resumeLabel(row)"
                  :title="resumeLabel(row)"
                >
                  <Icon
                    icon="lucide:hourglass"
                    class="h-4 w-4 text-status-info drop-shadow-sm"
                  />
                </span>
              </span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-sm text-theme-200">{{ row.title }}</span>
                <span
                  v-if="row.last_user_message"
                  class="block truncate text-xs text-ink-muted"
                >{{ row.last_user_message }}</span>
              </span>
              <span class="hidden shrink-0 text-xs text-ink-muted sm:block">{{ agentName(row.agent_id) }}</span>
              <span class="shrink-0 text-xs text-ink-faint">{{ formatRelativeTime(row.updated_at) }}</span>
            </button>
          </li>
        </ul>
      </div>

      <!-- Board -->
      <ProjectBoard
        v-else-if="activeTab === 'board'"
        :project="project"
      />

      <!-- Memory -->
      <ProjectMemoryTab
        v-else-if="activeTab === 'memories'"
        :project="project"
        @open-settings="activeTab = 'settings'"
      />

      <!-- Folder -->
      <ProjectFolderTab
        v-else-if="activeTab === 'folder' && project.rootPath"
        :project="project"
      />

      <!-- Timeline -->
      <ProjectTimeline
        v-else-if="activeTab === 'timeline'"
        :project="project"
        @restored="projectsStore.refreshProject(project.id)"
      />

      <!-- Settings -->
      <div
        v-else-if="activeTab === 'settings' && settingsDraft"
        class="max-w-3xl space-y-6"
      >
        <BaseCard class="p-5">
          <form @submit.prevent="saveSettings">
            <ProjectForm
              v-model="settingsDraft"
              show-instructions
            />
          </form>
        </BaseCard>

        <BaseCard class="space-y-4 p-5">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 class="text-sm font-medium text-theme-200">
                {{ project.archived ? 'Restore project' : 'Archive project' }}
              </h3>
              <p class="mt-0.5 text-xs text-ink-muted">
                Archived projects are hidden from the sidebar and the project picker. Their chats keep working.
              </p>
            </div>
            <BaseButton @click="toggleArchived">
              {{ project.archived ? 'Restore' : 'Archive' }}
            </BaseButton>
          </div>
          <div class="flex flex-wrap items-center justify-between gap-3 border-t border-theme-800 pt-4">
            <div>
              <h3 class="text-sm font-medium text-status-danger">
                Delete project
              </h3>
              <p class="mt-0.5 text-xs text-ink-muted">
                Removes the project and its task board. Chats, schedules, and the memory folder are kept.
              </p>
            </div>
            <BaseButton
              variant="danger-soft"
              @click="deleteProject"
            >
              Delete
            </BaseButton>
          </div>
        </BaseCard>

        <SaveBar
          :dirty="settingsDirty"
          :saving="saving && settingsDirty"
          :error="error"
          :problem="settingsDraft.name.trim() ? '' : 'Enter a name.'"
          @save="saveSettings"
          @discard="resetSettings"
          @dismiss-error="error = ''"
        />
      </div>
    </main>
  </div>
</template>
