<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '../../api/client'
import type { AgentDefinition, CronJob } from '../../api/types'
import type { ProjectDto } from '@shared/types'
import { Icon } from '@iconify/vue'
import BaseButton from '../../components/shared/BaseButton.vue'
import PageHeader from '../../components/shared/PageHeader.vue'
import IconButton from '../../components/shared/IconButton.vue'
import ModalDialog from '../../components/shared/ModalDialog.vue'
import SelectionBar from '../../components/shared/SelectionBar.vue'
import SelectionCheckbox from '../../components/shared/SelectionCheckbox.vue'
import ToggleSwitch from '../../components/shared/ToggleSwitch.vue'
import BaseCard from '../../components/shared/BaseCard.vue'
import AgentSelect from '../../components/shared/AgentSelect.vue'
import FormField from '../../components/shared/FormField.vue'
import TextAreaField from '../../components/shared/TextAreaField.vue'
import TextField from '../../components/shared/TextField.vue'
import CronScheduleEditor from '../../components/cron/CronScheduleEditor.vue'
import ProjectIcon from '../../components/project/ProjectIcon.vue'
import { buildCronExpr, cronToHuman, parseCronExpr } from '../../utils/cron-helpers'
import { groupByNextRun, type ScheduleGroup } from '../../utils/schedule-groups'
import { useCynoStore } from '../../stores/cyno.store'
import { useAgentDefinitionsStore } from '../../stores/agent-definitions.store'
import AgentAvatar from '../../components/shared/AgentAvatar.vue'
import { askConfirm } from '../../composables/useConfirm'
import { useSelection } from '../../composables/useSelection'
import { nameList } from '../../utils/selection'

const cyno = useCynoStore()
const agentDefs = useAgentDefinitionsStore()
// Avatar settings live on the definitions; load them if this page opened first.
if (!agentDefs.loaded) void agentDefs.load()

const router = useRouter()

const cronJobs = ref<CronJob[]>([])
const projects = ref<ProjectDto[]>([])
const projectsById = computed(() => new Map(projects.value.map(project => [project.id, project])))
function jobProject(job: CronJob): ProjectDto | undefined {
  return job.projectId ? projectsById.value.get(job.projectId) : undefined
}
function projectName(job: CronJob): string {
  return jobProject(job)?.name || ''
}
const allAgents = ref<AgentDefinition[]>([])
const loading = ref(true)
const cronFilter = ref('')
let pollTimer: ReturnType<typeof setInterval> | undefined

// Simplified dialog state — name, agent, schedule only
const showAddCron = ref(false)
const cronName = ref('')
const cronAgentId = ref('')
const cronPrompt = ref('')
const cronSaving = ref(false)
/** Why creating the job in the dialog failed. */
const createError = ref('')
/** Why the last list action (toggle, run, duplicate, delete) failed. */
const actionError = ref('')

function errorText(action: string, error: unknown): string {
  return `${action}: ${error instanceof Error ? error.message : 'unknown error'}`
}

const schedule = ref(parseCronExpr(''))
const scheduleExpression = computed(() => buildCronExpr(schedule.value).trim())

function resetDlg() {
  cronName.value = ''
  cronAgentId.value = ''
  cronPrompt.value = ''
  schedule.value = parseCronExpr('')
}

async function openAddCronDialog() {
  actionError.value = ''
  try {
    allAgents.value = await api.agents.list()
  } catch (error) {
    actionError.value = errorText('Agents could not be loaded', error)
    return
  }
  resetDlg()
  createError.value = ''
  showAddCron.value = true
}

async function saveCronJob() {
  if (!scheduleExpression.value) return
  cronSaving.value = true
  createError.value = ''
  try {
    const created = await api.cronJobs.create({
      name: cronName.value.trim(),
      agentId: cronAgentId.value,
      schedule: scheduleExpression.value,
      prompt: cronPrompt.value,
      enabled: true,
    })
    showAddCron.value = false
    router.push(`/schedules/${encodeURIComponent(created.id)}`)
  } catch (error) {
    createError.value = errorText('The schedule was not created', error)
  } finally {
    cronSaving.value = false
  }
}

async function toggleCronJob(jobId: string, enabled: boolean) {
  actionError.value = ''
  try {
    await api.cronJobs.update(jobId, { enabled })
  } catch (error) {
    actionError.value = errorText(enabled ? 'The schedule could not be enabled' : 'The schedule could not be paused', error)
  }
  // Reload either way so the switch reflects the saved state.
  await loadSchedules()
}

const runningNow = ref(new Set<string>())
const duplicatingNow = ref(new Set<string>())

async function runJobNow(jobId: string) {
  runningNow.value = new Set([...runningNow.value, jobId])
  actionError.value = ''
  try {
    await api.cronJobs.runNow(jobId)
    await loadSchedules()
  } catch (error) {
    actionError.value = errorText('The run could not be started', error)
  } finally {
    runningNow.value.delete(jobId)
    runningNow.value = new Set(runningNow.value)
  }
}

async function duplicateCronJob(job: CronJob) {
  duplicatingNow.value = new Set([...duplicatingNow.value, job.id])
  actionError.value = ''
  try {
    const created = await api.cronJobs.create({
      name: `${job.name || job.agentName} Copy`,
      agentId: job.agentId,
      schedule: job.schedule,
      prompt: job.prompt || '',
      enabled: false,
      oneOff: job.oneOff,
      outputChannelId: job.outputChannelId,
      notificationMode: job.notificationMode,
      notificationCondition: job.notificationCondition,
      executionConfig: job.executionConfig || undefined,
    })
    await loadSchedules()
    router.push(`/schedules/${encodeURIComponent(created.id)}`)
  } catch (error) {
    actionError.value = errorText('The schedule could not be duplicated', error)
  } finally {
    duplicatingNow.value.delete(job.id)
    duplicatingNow.value = new Set(duplicatingNow.value)
  }
}

function jobName(job: CronJob): string {
  return job.name?.trim() || `${job.agentName} schedule`
}

function confirmDeleteCron(job: CronJob): void {
  actionError.value = ''
  void askConfirm({
    title: `Delete “${jobName(job)}”?`,
    message: 'The schedule is deleted and no longer runs. Chats from earlier runs are kept.',
    confirmLabel: 'Delete schedule',
    tone: 'danger',
    action: () => api.cronJobs.delete(job.id),
  }).then((deleted) => { if (deleted) void loadSchedules() })
}

function matchesCronFilter(job: CronJob, q: string): boolean {
  return (
    (job.name || '').toLowerCase().includes(q)
    || job.agentName.toLowerCase().includes(q)
    || cronToHuman(job.schedule).toLowerCase().includes(q)
    || (job.prompt || '').toLowerCase().includes(q)
    || projectName(job).toLowerCase().includes(q)
  )
}

function openCronJob(job: CronJob) {
  router.push(`/schedules/${encodeURIComponent(job.id)}`)
}

function openAgentDetails(agentId: string) {
  router.push(agentId ? `/agents/${agentId}` : { name: 'cyno' })
}

// ─── Ticking countdown ───────────────────────────────────

const now = ref(Date.now())
let tickTimer: ReturnType<typeof setInterval> | undefined

function formatCountdown(nextRunAt: number | null): string {
  if (!nextRunAt) return ''
  const diff = nextRunAt - now.value
  if (diff <= 0) return 'any moment'
  const totalSec = Math.floor(diff / 1000)
  const days = Math.floor(totalSec / 86400)
  const hours = Math.floor((totalSec % 86400) / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  if (days > 0) return `in ${days}d ${hours}h ${minutes}m`
  if (hours > 0) return `in ${hours}h ${minutes}m ${seconds}s`
  if (minutes > 0) return `in ${minutes}m ${seconds}s`
  return `in ${seconds}s`
}

// ─── Grouping by next run ────────────────────────────────

const jobGroups = computed(() => {
  const q = cronFilter.value.trim().toLowerCase()
  const jobs = q ? cronJobs.value.filter(job => matchesCronFilter(job, q)) : cronJobs.value
  return groupByNextRun(jobs, now.value)
})

// ─── Several at once ─────────────────────────────────────

const visibleJobs = computed(() => jobGroups.value.flatMap(group => group.items))
const selection = useSelection(() => visibleJobs.value.map(job => job.id))
const selectedJobs = computed(() => visibleJobs.value.filter(job => selection.isSelected(job.id)))
const switching = ref(false)

async function setSelectedEnabled(enabled: boolean): Promise<void> {
  const jobs = selectedJobs.value.filter(job => job.enabled !== enabled)
  switching.value = true
  actionError.value = ''
  try {
    for (const job of jobs) await api.cronJobs.update(job.id, { enabled })
  } catch (error) {
    actionError.value = errorText(enabled ? 'Not every schedule could be enabled' : 'Not every schedule could be paused', error)
  }
  await loadSchedules()
  switching.value = false
}

function confirmDeleteSelected(): void {
  const jobs = selectedJobs.value
  if (jobs.length === 1) return confirmDeleteCron(jobs[0])
  actionError.value = ''
  void askConfirm({
    title: `Delete ${jobs.length} schedules?`,
    message: 'They are deleted and no longer run. Chats from earlier runs are kept.',
    detail: nameList(jobs.map(jobName)),
    confirmLabel: 'Delete schedules',
    tone: 'danger',
    action: async () => {
      for (const job of jobs) {
        // After a failure, trying again goes on with what is left.
        if (!selection.isSelected(job.id)) continue
        await api.cronJobs.delete(job.id)
        selection.remove(job.id)
      }
    },
  }).then(() => loadSchedules())
}

const weekdayFormat = new Intl.DateTimeFormat([], { weekday: 'short' })
const dayFormat = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' })
const timeFormat = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' })
const rangeFormat = new Intl.DateTimeFormat([], { weekday: 'short', month: 'short', day: 'numeric' })

function groupRange(group: ScheduleGroup<CronJob>): string {
  if (group.start == null) return ''
  const first = rangeFormat.format(group.start)
  if (group.end == null) return `From ${first}`
  const last = rangeFormat.format(group.end - 1)
  return first === last ? first : `${first} – ${last}`
}

async function loadSchedules() {
  try {
    const [jobs, projectList] = await Promise.all([
      api.cronJobs.list(),
      api.projects.list(true).catch(() => projects.value),
    ])
    cronJobs.value = jobs
    projects.value = projectList
  } catch {
    // silently ignore
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  loadSchedules()
  pollTimer = setInterval(loadSchedules, 10_000)
  tickTimer = setInterval(() => { now.value = Date.now() }, 1000)
})

onUnmounted(() => {
  clearInterval(pollTimer)
  clearInterval(tickTimer)
})
</script>

<template>
  <div class="h-full overflow-y-auto">
    <PageHeader
      title="Schedules"
      description="Run agents automatically, once or repeatedly."
    >
      <template #actions>
        <TextField
          v-model="cronFilter"
          type="search"
          placeholder="Filter schedules…"
          aria-label="Search schedules"
          class="flex-1 sm:w-72 sm:flex-initial"
        />
        <BaseButton
          variant="primary"
          icon="lucide:plus"
          class="shrink-0"
          @click="openAddCronDialog"
        >
          New schedule
        </BaseButton>
      </template>
    </PageHeader>

    <div class="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <p
        v-if="actionError"
        class="mb-4 flex items-start justify-between gap-3 rounded-lg border border-status-danger/25 bg-status-danger/10 px-3 py-2 text-sm text-status-danger"
        role="alert"
      >
        <span>{{ actionError }}</span>
        <IconButton
          icon="lucide:x"
          label="Dismiss error"
          variant="danger"
          size="sm"
          @click="actionError = ''"
        />
      </p>
      <!-- Loading -->
      <BaseCard
        v-if="loading"
        class="p-12 text-center"
      >
        <Icon
          icon="lucide:loader-2"
          class="w-8 h-8 text-ink-muted animate-spin mx-auto mb-3"
        />
        <p class="text-sm text-ink-muted">
          Loading schedules…
        </p>
      </BaseCard>
      <template v-else>
        <!-- Empty -->
        <BaseCard
          v-if="cronJobs.length === 0"
          class="p-12 text-center"
        >
          <div class="w-16 h-16 rounded-2xl bg-theme-800 flex items-center justify-center mx-auto mb-4">
            <Icon
              icon="lucide:clock"
              class="w-8 h-8 text-ink-faint"
            />
          </div>
          <h3 class="text-lg font-medium text-theme-200 mb-2">
            No schedules yet
          </h3>
          <p class="text-sm text-ink-muted max-w-md mx-auto mb-4">
            Create a schedule to run an agent automatically.
          </p>
          <BaseButton
            variant="primary"
            icon="lucide:plus"
            @click="openAddCronDialog"
          >
            New schedule
          </BaseButton>
        </BaseCard>

        <BaseCard
          v-else-if="jobGroups.length === 0"
          class="p-8 text-center text-sm text-ink-muted"
        >
          No schedules match the current filter
        </BaseCard>

        <div
          v-else
          class="space-y-8"
        >
          <section
            v-for="group in jobGroups"
            :key="group.key"
            :aria-labelledby="`schedule-group-${group.key}`"
          >
            <div class="mb-3 flex items-center gap-3">
              <h2
                :id="`schedule-group-${group.key}`"
                class="shrink-0 text-sm font-semibold uppercase tracking-[0.14em] text-theme-100"
              >
                {{ group.label }}
              </h2>
              <span
                v-if="groupRange(group)"
                class="shrink-0 rounded-md border border-theme-700 bg-theme-800/60 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wider text-ink-muted"
              >{{ groupRange(group) }}</span>
              <span
                class="h-px flex-1 bg-theme-800"
                aria-hidden="true"
              />
              <span class="shrink-0 text-xs tabular-nums text-ink-faint">{{ group.items.length }}</span>
            </div>

            <ul class="space-y-2">
              <li
                v-for="job in group.items"
                :key="job.id"
                class="grid cursor-pointer grid-cols-[1rem_4.5rem_2.5rem_minmax(0,1fr)_auto] items-center gap-x-3 sm:gap-x-4 gap-y-3 rounded-xl border border-l-2 border-theme-700/70 bg-theme-900/60 px-4 py-3 transition-colors hover:border-theme-600 hover:bg-theme-800/60 lg:grid-cols-[1rem_5rem_2.75rem_minmax(0,1fr)_11rem_6rem_auto_auto] 2xl:grid-cols-[1rem_5rem_2.75rem_minmax(0,1fr)_13rem_9rem_auto_auto]"
                :class="[
                  job.isRunning ? 'border-l-status-success/80' : job.enabled ? 'border-l-accent-500/70' : 'border-l-theme-600',
                  { 'ring-1 ring-accent-500/60': selection.isSelected(job.id) },
                ]"
                @click="openCronJob(job)"
              >
                <SelectionCheckbox
                  :checked="selection.isSelected(job.id)"
                  :label="`Select ${jobName(job)}`"
                  @toggle="selection.toggle(job.id, $event)"
                />

                <!-- When -->
                <div class="flex h-full flex-col justify-center border-r border-theme-700/70 pr-3 leading-tight">
                  <template v-if="job.isRunning">
                    <Icon
                      icon="lucide:activity"
                      class="mb-1 h-4 w-4 text-status-success"
                    />
                    <span class="text-xs font-semibold uppercase tracking-wider text-status-success">Now</span>
                  </template>
                  <template v-else-if="job.enabled && job.nextRunAt">
                    <span class="text-[11px] font-semibold uppercase tracking-wider text-accent-fg">{{ weekdayFormat.format(job.nextRunAt) }}</span>
                    <span class="text-sm font-semibold uppercase tabular-nums text-theme-100">{{ dayFormat.format(job.nextRunAt) }}</span>
                    <span class="text-xs tabular-nums text-ink-muted">{{ timeFormat.format(job.nextRunAt) }}</span>
                  </template>
                  <template v-else>
                    <Icon
                      :icon="job.enabled ? 'lucide:calendar-off' : 'lucide:pause'"
                      class="mb-1 h-4 w-4 text-ink-faint"
                    />
                    <span class="text-xs font-semibold uppercase tracking-wider text-ink-faint">{{ job.enabled ? 'None' : 'Paused' }}</span>
                  </template>
                </div>

                <!-- Agent -->
                <div class="relative h-10 w-10 shrink-0 lg:h-11 lg:w-11">
                  <button
                    type="button"
                    class="flex h-full w-full items-center justify-center overflow-hidden rounded-full transition-shadow hover:ring-2 hover:ring-accent-500/60"
                    :class="[job.agentIconUrl ? 'bg-theme-700' : 'bg-theme-800/60', { 'opacity-60 grayscale': !job.enabled }]"
                    :title="`Open ${job.agentName} agent details`"
                    :aria-label="`Open ${job.agentName} agent details`"
                    @click.stop="openAgentDetails(job.agentId)"
                  >
                    <AgentAvatar
                      :name="job.agentName || cyno.name"
                      :icon-url="job.agentIconUrl"
                      :avatar="job.agentId ? agentDefs.get(job.agentId)?.avatar : cyno.avatar"
                      :pending="job.agentId ? !agentDefs.loaded : !cyno.profile"
                      :mood="job.conversationId ? 'sleepy' : 'idle'"
                      animate="hover"
                    />
                  </button>
                  <RouterLink
                    v-if="jobProject(job)"
                    :to="`/projects/${encodeURIComponent(job.projectId!)}`"
                    class="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border bg-theme-900 ring-2 ring-theme-900 transition-shadow hover:ring-accent-500/60 focus-visible:outline-none focus-visible:ring-accent-500/60"
                    :style="{ borderColor: jobProject(job)!.color || 'var(--color-accent-500)' }"
                    :title="`Project: ${projectName(job)}`"
                    :aria-label="`Open project ${projectName(job)}`"
                    @click.stop
                  >
                    <ProjectIcon
                      :project="jobProject(job)!"
                      class="h-3 w-3"
                    />
                  </RouterLink>
                </div>

                <!-- Name, instructions -->
                <div class="min-w-0">
                  <RouterLink
                    :to="`/schedules/${encodeURIComponent(job.id)}`"
                    class="block truncate font-medium hover:text-accent-fg"
                    :class="job.enabled ? 'text-theme-100' : 'text-theme-300'"
                    @click.stop
                  >
                    {{ jobName(job) }}
                  </RouterLink>
                  <p
                    v-if="job.prompt"
                    class="mt-0.5 truncate text-xs text-ink-muted"
                  >
                    {{ job.prompt }}
                  </p>
                </div>

                <!-- Below lg this wraps onto a second line; from lg on its children are grid cells. -->
                <div class="col-span-full flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-theme-800/70 pt-3 lg:contents">
                  <!-- Schedule -->
                  <div class="min-w-0 text-xs text-theme-300">
                    <div class="flex items-center gap-1.5">
                      <Icon
                        icon="lucide:clock"
                        class="h-3.5 w-3.5 shrink-0"
                        :class="job.enabled ? 'text-status-info' : 'text-ink-muted'"
                      />
                      <span class="truncate">{{ cronToHuman(job.schedule) }}</span>
                    </div>
                    <div
                      v-if="job.enabled && job.nextRunAt && !job.isRunning"
                      class="mt-1 flex items-center gap-1.5 tabular-nums text-status-success"
                    >
                      <Icon
                        icon="lucide:timer"
                        class="h-3.5 w-3.5 shrink-0"
                      />
                      {{ formatCountdown(job.nextRunAt) }}
                    </div>
                  </div>

                  <!-- Status -->
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span
                      v-if="job.isRunning"
                      class="rounded-md px-2 py-0.5 text-[10px] font-semibold tracking-wider bg-status-success/15 text-status-success ring-1 ring-inset ring-status-success/30"
                    >EXECUTING</span>
                    <span
                      v-else-if="job.enabled"
                      class="rounded-md px-2 py-0.5 text-[10px] font-semibold tracking-wider bg-status-info/15 text-status-info ring-1 ring-inset ring-status-info/30"
                    >SCHEDULED</span>
                    <span
                      v-else
                      class="rounded-md px-2 py-0.5 text-[10px] font-semibold tracking-wider bg-theme-500/15 text-ink-muted ring-1 ring-inset ring-theme-500/30"
                    >PAUSED</span>
                    <button
                      v-if="job.conversationId"
                      type="button"
                      class="rounded-md px-2 py-0.5 text-[10px] font-medium bg-status-info/10 text-status-info ring-1 ring-inset ring-status-info/20 transition-colors hover:bg-status-info/20"
                      title="Resumes its conversation. Click to open it."
                      @click.stop="router.push(`/chat/${encodeURIComponent(job.conversationId)}`)"
                    >
                      Wait
                    </button>
                    <span
                      v-else-if="job.oneOff"
                      class="rounded-md px-2 py-0.5 text-[10px] font-medium bg-status-warning/10 text-status-warning ring-1 ring-inset ring-status-warning/25"
                    >One-off</span>
                  </div>

                  <!-- Actions -->
                  <div class="flex items-center gap-1">
                    <button
                      type="button"
                      class="rounded-lg p-1.5 text-ink-secondary transition-colors hover:bg-status-success/10 hover:text-status-success disabled:opacity-40"
                      title="Execute now"
                      aria-label="Execute now"
                      :disabled="runningNow.has(job.id) || job.isRunning"
                      @click.stop="runJobNow(job.id)"
                    >
                      <Icon
                        :icon="runningNow.has(job.id) ? 'lucide:loader-2' : 'lucide:play'"
                        class="h-4 w-4"
                        :class="{ 'animate-spin': runningNow.has(job.id) }"
                      />
                    </button>
                    <IconButton
                      icon="lucide:pencil"
                      label="Edit"
                      @click.stop="openCronJob(job)"
                    />
                    <button
                      type="button"
                      class="rounded-lg p-1.5 text-ink-secondary transition-colors hover:bg-status-info/10 hover:text-status-info disabled:opacity-40"
                      title="Duplicate schedule"
                      aria-label="Duplicate schedule"
                      :disabled="duplicatingNow.has(job.id)"
                      @click.stop="duplicateCronJob(job)"
                    >
                      <Icon
                        :icon="duplicatingNow.has(job.id) ? 'lucide:loader-2' : 'lucide:copy-plus'"
                        class="h-4 w-4"
                        :class="{ 'animate-spin': duplicatingNow.has(job.id) }"
                      />
                    </button>
                    <IconButton
                      icon="lucide:trash-2"
                      label="Delete"
                      variant="danger"
                      @click.stop="confirmDeleteCron(job)"
                    />
                  </div>
                </div>

                <!-- Enable: top right below lg, last column from lg on -->
                <div class="col-start-5 row-start-1 flex items-center lg:col-start-auto lg:row-start-auto lg:h-full lg:border-l lg:border-theme-700/70 lg:pl-4">
                  <ToggleSwitch
                    :model-value="job.enabled"
                    :label="job.enabled ? `Pause ${job.name}` : `Enable ${job.name}`"
                    size="sm"
                    color="success"
                    :title="job.enabled ? 'Pause schedule' : 'Enable schedule'"
                    @update:model-value="toggleCronJob(job.id, !job.enabled)"
                    @click.stop
                  />
                </div>
              </li>
            </ul>
          </section>
        </div>

        <SelectionBar
          :count="selectedJobs.length"
          :total="visibleJobs.length"
          @select-all="selection.selectAll"
          @clear="selection.clear"
        >
          <BaseButton
            variant="ghost"
            size="sm"
            icon="lucide:play"
            class="shrink-0"
            :disabled="switching || selectedJobs.every(job => job.enabled)"
            @click="setSelectedEnabled(true)"
          >
            Enable
          </BaseButton>
          <BaseButton
            variant="ghost"
            size="sm"
            icon="lucide:pause"
            class="shrink-0"
            :disabled="switching || selectedJobs.every(job => !job.enabled)"
            @click="setSelectedEnabled(false)"
          >
            Pause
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
      </template>
    </div>

    <ModalDialog
      :show="showAddCron"
      title="New schedule"
      icon="lucide:calendar-clock"
      max-width="max-w-lg"
      @close="showAddCron = false"
    >
      <div class="space-y-4">
        <FormField label="Name">
          <TextField
            v-model="cronName"
            placeholder="e.g. Daily health check"
          />
        </FormField>

        <FormField label="Agent">
          <AgentSelect
            v-model="cronAgentId"
            :agents="allAgents"
            include-default
            :default-label="cyno.name"
            :default-img-src="cyno.brandIconUrl"
            agents-group-label="Agents"
          />
        </FormField>

        <div
          role="group"
          aria-labelledby="new-schedule-timing"
        >
          <p
            id="new-schedule-timing"
            class="mb-1.5 text-sm text-ink-secondary"
          >
            Timing
          </p>
          <CronScheduleEditor v-model="schedule" />
        </div>

        <FormField
          label="Instructions"
          optional
          hint="Without instructions, the agent follows its own system prompt."
        >
          <TextAreaField
            v-model="cronPrompt"
            rows="3"
            placeholder="Describe what the agent should do on each run…"
          />
        </FormField>

        <p
          v-if="createError"
          class="rounded-lg border border-status-danger/25 bg-status-danger/10 px-3 py-2 text-sm text-status-danger"
          role="alert"
        >
          {{ createError }}
        </p>
      </div>

      <template #actions>
        <div class="flex justify-end gap-3">
          <BaseButton
            variant="ghost"
            @click="showAddCron = false"
          >
            Cancel
          </BaseButton>
          <BaseButton
            variant="primary"
            :disabled="!scheduleExpression"
            :loading="cronSaving"
            @click="saveCronJob"
          >
            {{ cronSaving ? 'Creating…' : 'Create' }}
          </BaseButton>
        </div>
      </template>
    </ModalDialog>
  </div>
</template>
