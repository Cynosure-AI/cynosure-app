<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from "vue-router";
import { api } from "../../api/client";
import type {
  AgentDefinition,
  ChannelDefinition,
  CronJob,
} from "../../api/types";
import { Icon } from "@iconify/vue";
import BaseButton from "../../components/shared/BaseButton.vue";
import AgentSelect from "../../components/shared/AgentSelect.vue";
import FormField from "../../components/shared/FormField.vue";
import SelectField from "../../components/shared/SelectField.vue";
import TextAreaField from "../../components/shared/TextAreaField.vue";
import TextField from "../../components/shared/TextField.vue";
import CronScheduleEditor from "../../components/cron/CronScheduleEditor.vue";
import type { SelectOption } from "../../components/shared/select";
import type { ProjectDto } from "@shared/types";
import BaseCard from "../../components/shared/BaseCard.vue";
import { buildCronExpr, parseCronExpr } from "../../utils/cron-helpers";
import ToggleSwitch from "@/components/shared/ToggleSwitch.vue";
import ModalDialog from "@/components/shared/ModalDialog.vue";
import { useCynoStore } from '../../stores/cyno.store'
import { useAgentDefinitionsStore } from '../../stores/agent-definitions.store'
import AgentAvatar from '../../components/shared/AgentAvatar.vue'

const cyno = useCynoStore()
const agentDefs = useAgentDefinitionsStore()
// Avatar settings live on the definitions; load them if this page opened first.
if (!agentDefs.loaded) void agentDefs.load()

const route = useRoute();
const router = useRouter();

const job = ref<CronJob | null>(null);
const allAgents = ref<AgentDefinition[]>([]);
const allChannels = ref<ChannelDefinition[]>([]);
const loading = ref(true);
const saving = ref(false);
const saveMessage = ref("");
const saveError = ref("");
const loadError = ref("");
const showDiscardConfirm = ref(false);
let pendingLeave: string | null = null;
let allowLeave = false;

// Editable fields
const cronName = ref("");
const cronAgentId = ref("");
const cronPrompt = ref("");
const cronEnabled = ref(true);
const cronOneOff = ref(false);
const cronOutputChannelId = ref("");
const cronNotificationMode = ref<"always" | "conditional">("always");
const cronNotificationCondition = ref("");
const cronProjectId = ref("");
const allProjects = ref<ProjectDto[]>([]);
const projectOptions = computed<SelectOption[]>(() => [
  { value: "", label: "No project", iconName: "lucide:circle-off" },
  ...allProjects.value
    .filter((project) => !project.archived || project.id === cronProjectId.value)
    .map((project) => ({ value: project.id, label: project.name, iconName: "lucide:folder-kanban" })),
]);
const channelOptions = computed<SelectOption[]>(() => [
  { value: "", label: "None" },
  ...allChannels.value.map((channel) => ({ value: channel.id, label: `${channel.name} (${channel.type})` })),
]);
const NOTIFICATION_OPTIONS: SelectOption<"always" | "conditional">[] = [
  { value: "always", label: "Always" },
  { value: "conditional", label: "Conditional" },
];

const schedule = ref(parseCronExpr(""));
const scheduleExpression = computed(() => buildCronExpr(schedule.value).trim());

const jobId = computed(() => route.params.id as string);

function formatTimestamp(timestamp: number): string {
  return new Date(timestamp).toLocaleString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Everything Save sends, so unsaved edits can be detected and protected. */
const editableSnapshot = computed(() => JSON.stringify({
  name: cronName.value.trim(),
  agentId: cronAgentId.value,
  schedule: scheduleExpression.value,
  prompt: cronPrompt.value,
  enabled: cronEnabled.value,
  oneOff: cronOneOff.value,
  outputChannelId: cronOutputChannelId.value,
  notificationMode: cronNotificationMode.value,
  notificationCondition: cronNotificationCondition.value,
  projectId: cronProjectId.value,
}));
const savedSnapshot = ref("");
const isDirty = computed(() => Boolean(job.value) && editableSnapshot.value !== savedSnapshot.value);
const stateMeta = computed(() => {
  if (job.value?.isRunning) {
    return {
      label: "Executing",
      description: "A run is currently in progress.",
      icon: "lucide:loader-2",
      color: "text-status-success",
      bg: "bg-emerald-500/10",
      border: "border-emerald-500/25",
      spin: true,
    };
  }
  const enabledChange = job.value && cronEnabled.value !== job.value.enabled
    ? cronEnabled.value ? " It will be enabled when you save." : " It will be paused when you save."
    : "";
  if (job.value?.enabled) {
    return {
      label: "Scheduled",
      description: `This job is enabled and will run on schedule.${enabledChange}`,
      icon: "lucide:calendar-check",
      color: "text-status-info",
      bg: "bg-sky-500/10",
      border: "border-sky-500/25",
      spin: false,
    };
  }
  return {
    label: "Paused",
    description: `This job is disabled and will not run automatically.${enabledChange}`,
    icon: "lucide:pause-circle",
    color: "text-ink-muted",
    bg: "bg-theme-800",
    border: "border-theme-700",
    spin: false,
  };
});

function populateFields(j: CronJob) {
  cronName.value = j.name || "";
  cronAgentId.value = j.agentId;
  cronPrompt.value = j.prompt || "";
  cronEnabled.value = j.enabled;
  cronOneOff.value = j.oneOff;
  cronOutputChannelId.value = j.outputChannelId || "";
  cronNotificationMode.value = j.notificationMode === "conditional" ? "conditional" : "always";
  cronNotificationCondition.value = j.notificationCondition || "";
  cronProjectId.value = j.projectId || "";

  schedule.value = parseCronExpr(j.schedule);
  savedSnapshot.value = editableSnapshot.value;
}

async function loadJob() {
  loading.value = true;
  loadError.value = "";
  try {
    const [jobs, agents, channels, projects] = await Promise.all([
      api.cronJobs.list(),
      api.agents.list(),
      api.channels.list(),
      // Projects are optional for a job; a failed list leaves only "No project".
      api.projects.list(true).catch(() => [] as ProjectDto[]),
    ]);
    allProjects.value = projects;
    allAgents.value = agents;
    allChannels.value = channels;
    const found = jobs.find((j) => j.id === jobId.value);
    if (!found) {
      router.push("/cron");
      return;
    }
    job.value = found;
    populateFields(found);
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : "The scheduled job could not be loaded.";
  } finally {
    loading.value = false;
  }
}

async function save() {
  if (!job.value || saving.value || !isDirty.value) return;
  if (!scheduleExpression.value) return;

  saving.value = true;
  saveError.value = "";
  saveMessage.value = "";
  try {
    const updated = await api.cronJobs.update(jobId.value, {
      name: cronName.value.trim(),
      // Jobs saved from a chat keep that chat's settings; others run as an agent or as Cyno ('').
      ...(!job.value.executionConfig ? { agentId: cronAgentId.value } : {}),
      schedule: scheduleExpression.value,
      prompt: cronPrompt.value,
      enabled: cronEnabled.value,
      oneOff: cronOneOff.value,
      outputChannelId: cronOutputChannelId.value,
      notificationMode: cronNotificationMode.value,
      notificationCondition: cronNotificationCondition.value,
      projectId: cronProjectId.value || null,
    });
    // The update response is authoritative; a second list request could fail after a successful save.
    const selectedAgent = allAgents.value.find(agent => agent.id === updated.agentId);
    const sameAgent = updated.agentId === job.value.agentId;
    job.value = {
      ...job.value, ...updated,
      agentName: sameAgent ? job.value.agentName : selectedAgent?.name ?? (updated.agentId ? '' : cyno.name),
      agentIconUrl: sameAgent ? job.value.agentIconUrl : selectedAgent?.iconUrl ?? null,
    };
    populateFields(job.value);
    saveMessage.value = "Saved";
    setTimeout(() => (saveMessage.value = ""), 2000);
  } catch (error) {
    saveError.value = `Changes were not saved: ${error instanceof Error ? error.message : "unknown error"}`;
  } finally {
    saving.value = false;
  }
}

onBeforeRouteLeave((to) => {
  if (saving.value) return false;
  if (allowLeave || !isDirty.value) return true;
  pendingLeave = to.fullPath;
  showDiscardConfirm.value = true;
  return false;
});

onBeforeRouteUpdate(() => !saving.value);

function keepEditing() {
  pendingLeave = null;
  showDiscardConfirm.value = false;
}

function discardAndLeave() {
  if (saving.value) return;
  const target = pendingLeave;
  showDiscardConfirm.value = false;
  pendingLeave = null;
  if (!target) return;
  allowLeave = true;
  void router.push(target);
}

function beforeUnload(event: BeforeUnloadEvent): void {
  if (!isDirty.value && !saving.value) return;
  event.preventDefault();
  event.returnValue = '';
}
onMounted(() => window.addEventListener('beforeunload', beforeUnload));
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload));
onMounted(loadJob);
</script>

<template>
  <div class="h-full overflow-y-auto">
    <header
      v-if="job"
      class="page-header z-10 border-b border-theme-800/60 bg-theme-950/95 py-4 backdrop-blur-sm sm:sticky sm:top-0 sm:py-5"
    >
      <div class="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <BaseButton
            variant="ghost"
            icon="lucide:arrow-left"
            :disabled="saving"
            aria-label="Back to scheduled jobs"
            @click="router.push('/cron')"
          >
            <span>Scheduled Jobs</span>
          </BaseButton>
          <div class="flex flex-wrap items-center justify-end gap-3">
            <div class="flex items-center gap-2">
              <span class="text-sm text-theme-300">Enabled</span>
              <ToggleSwitch
                :model-value="cronEnabled"
                :disabled="saving"
                label="Enable scheduled job"
                size="md"
                color="emerald"
                @update:model-value="!saving && (cronEnabled = $event)"
              />
            </div>
            <span
              v-if="saveMessage && !isDirty"
              class="text-sm text-status-green"
              role="status"
            >{{ saveMessage }}</span>
            <span
              v-else-if="isDirty"
              class="text-sm text-status-warning"
            >Unsaved changes</span>
            <BaseButton
              variant="primary"
              class="header-save-action"
              :disabled="saving || !isDirty || !scheduleExpression"
              @click="save"
            >
              {{ saving ? "Saving…" : "Save Changes" }}
            </BaseButton>
          </div>
        </div>

        <div class="mt-3 flex min-w-0 items-center gap-3">
          <button
            type="button"
            class="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-linear-to-br from-sky-500/20 to-indigo-500/20 transition-shadow hover:ring-2 hover:ring-accent-500/60"
            :disabled="saving"
            :title="`Open ${job.agentName} agent details`"
            :aria-label="`Open ${job.agentName} agent details`"
            @click="router.push(job.agentId ? `/agents/${job.agentId}` : { name: 'cyno' })"
          >
            <AgentAvatar
              :name="job.agentName || cyno.name"
              :icon-url="job.agentIconUrl"
              :avatar="job.agentId ? agentDefs.get(job.agentId)?.avatar : cyno.avatar"
              :pending="job.agentId ? !agentDefs.loaded : !cyno.profile"
              :mood="job.conversationId ? 'sleepy' : 'idle'"
              animate="always"
            />
          </button>
          <div class="min-w-0">
            <h1 class="break-words text-2xl font-bold leading-tight text-theme-100">
              {{ cronName || "Unnamed scheduled job" }}
            </h1>
            <div
              class="flex mt-1 items-center gap-2 text-xs"
              :class="stateMeta.color"
            >
              <Icon
                :icon="stateMeta.icon"
                class="h-4 w-4"
                :class="{ 'animate-spin': stateMeta.spin }"
              />
              <span>{{ stateMeta.label }}</span>
              <span class="text-ink-muted">{{ stateMeta.description }}</span>
            </div>
          </div>
        </div>


        <p
          v-if="saveError"
          class="mt-3 rounded-lg border border-red-400/25 bg-red-400/10 px-3 py-2 text-sm text-status-danger"
          role="alert"
        >
          {{ saveError }}
        </p>

        <dl class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted">
          <div class="flex items-center gap-1">
            <dt>Created</dt><dd class="text-ink-secondary">
              {{ formatTimestamp(job.createdAt) }}
            </dd>
          </div>
          <div class="flex items-center gap-1">
            <dt>Last changed</dt><dd class="text-ink-secondary">
              {{ formatTimestamp(job.updatedAt) }}
            </dd>
          </div>
        </dl>
      </div>
    </header>

    <main class="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <div
        v-if="loading"
        class="py-12 text-center text-ink-secondary"
      >
        Loading…
      </div>
      <div
        v-else-if="loadError"
        class="mx-auto max-w-md rounded-xl border border-red-400/25 bg-red-400/10 px-5 py-8 text-center"
        role="alert"
      >
        <p class="text-sm text-status-danger">
          {{ loadError }}
        </p>
        <BaseButton
          class="mt-4"
          @click="loadJob"
        >
          Try again
        </BaseButton>
      </div>
      <fieldset
        v-else-if="job"
        :disabled="saving"
        :inert="saving"
        :aria-busy="saving"
        class="min-w-0 grid gap-4 lg:grid-cols-2 lg:items-start"
      >
        <div class="min-w-0 space-y-4">
          <!-- Identity: Name + Agent -->
          <BaseCard class="p-5 space-y-4">
            <div class="flex items-center gap-2">
              <Icon
                icon="lucide:tag"
                class="w-4 h-4 text-ink-secondary"
              />
              <h3 class="text-sm font-medium text-theme-200">
                Identity
              </h3>
            </div>
            <FormField label="Name">
              <TextField
                v-model="cronName"
                placeholder="e.g. Daily health check"
              />
            </FormField>
            <FormField label="Agent">
              <AgentSelect
                v-if="!job.executionConfig"
                :model-value="cronAgentId"
                :agents="allAgents"
                include-default
                :default-label="cyno.name"
                :default-img-src="cyno.brandIconUrl"
                agents-group-label="Agents"
                :disabled="saving"
                @update:model-value="!saving && (cronAgentId = $event)"
              />
              <div
                v-else
                class="flex items-center gap-2 rounded-lg border border-theme-700 bg-theme-900 px-3 py-2 text-sm text-theme-300"
              >
                <Icon
                  icon="lucide:message-square"
                  class="h-4 w-4 text-accent-fg"
                />
                Settings saved from the chat that created it
              </div>
            </FormField>
            <FormField
              label="Project"
              hint="Runs start inside the project, with its instructions, brief, tasks, memory folder, and project folder."
            >
              <SelectField
                :model-value="cronProjectId"
                :options="projectOptions"
                :disabled="saving"
                @update:model-value="!saving && (cronProjectId = $event)"
              />
            </FormField>
          </BaseCard>

          <!-- Schedule -->
          <BaseCard class="p-5">
            <div class="flex items-center gap-2 mb-1">
              <Icon
                icon="lucide:calendar-clock"
                class="w-4 h-4 text-ink-secondary"
              />
              <h3 class="text-sm font-medium text-theme-200">
                Schedule
              </h3>
            </div>
            <p class="text-xs text-ink-muted leading-relaxed mb-4">
              Define when this job should run. Choose a frequency and configure the timing below.
            </p>

            <CronScheduleEditor
              :model-value="schedule"
              :disabled="saving"
              @update:model-value="!saving && (schedule = $event)"
            />

            <!-- One-off -->
            <div class="mt-4 pt-4 border-t border-theme-700 flex items-start justify-between gap-4">
              <div class="flex-1">
                <div class="flex items-center gap-2 mb-1">
                  <Icon
                    icon="lucide:circle-play"
                    class="w-4 h-4 text-ink-secondary"
                  />
                  <h3 class="text-sm font-medium text-theme-200">
                    One-off
                  </h3>
                </div>
                <p class="text-xs text-ink-muted leading-relaxed">
                  When enabled, the job will automatically disable itself after the first successful run.
                </p>
              </div>
              <ToggleSwitch
                :model-value="cronOneOff"
                :disabled="saving"
                label="Disable after first successful run"
                size="md"
                color="amber"
                class="mt-0.5"
                @update:model-value="!saving && (cronOneOff = $event)"
              />
            </div>
          </BaseCard>

          <!-- Output Channel -->
          <BaseCard class="p-5">
            <div class="flex items-center gap-2 mb-1">
              <Icon
                icon="lucide:send"
                class="w-4 h-4 text-ink-secondary"
              />
              <h3 class="text-sm font-medium text-theme-200">
                Output Channel
              </h3>
              <span class="text-[10px] text-ink-faint font-mono ml-1">optional</span>
            </div>
            <p class="text-xs text-ink-muted leading-relaxed mb-4">
              Send the agent's result to a messaging channel after each run.
            </p>
            <SelectField
              v-model="cronOutputChannelId"
              :options="channelOptions"
              :disabled="saving"
              aria-label="Output channel"
            />
            <div
              v-if="cronOutputChannelId"
              class="mt-4 space-y-3"
            >
              <FormField label="Notify">
                <SelectField
                  v-model="cronNotificationMode"
                  :options="NOTIFICATION_OPTIONS"
                  :disabled="saving"
                />
              </FormField>
              <FormField
                v-if="cronNotificationMode === 'conditional'"
                label="Condition"
              >
                <TextAreaField
                  v-model="cronNotificationCondition"
                  placeholder="If the webpage mentions topic XY, which I'm interested in"
                  rows="3"
                />
              </FormField>
            </div>
          </BaseCard>
        </div>
        <div class="min-w-0">
          <!-- Cron Prompt -->
          <BaseCard class="p-5">
            <div class="flex items-center gap-2 mb-1">
              <Icon
                icon="lucide:file-clock"
                class="w-4 h-4 text-ink-secondary"
              />
              <h3 class="text-sm font-medium text-theme-200">
                Instructions
              </h3>
            </div>
            <p class="text-xs text-ink-muted leading-relaxed mb-4">
              What the agent should do on each run, such as checking a source, processing data, or writing a summary.
            </p>
            <TextAreaField
              v-model="cronPrompt"
              mono
              grow
              placeholder="Describe what the agent should do on each run…"
              aria-label="Instructions"
              class="min-h-20"
            />
          </BaseCard>
        </div>
      </fieldset>
    </main>

    <ModalDialog
      :show="showDiscardConfirm"
      title="Discard unsaved changes?"
      icon="lucide:triangle-alert"
      icon-color="amber"
      @close="keepEditing"
    >
      <p class="text-sm leading-relaxed text-ink-secondary">
        This scheduled job has changes that have not been saved.
      </p>
      <template #actions>
        <BaseButton
          variant="danger"
          size="lg"
          class="w-full"
          @click="discardAndLeave"
        >
          Discard
        </BaseButton>
        <BaseButton
          size="lg"
          class="w-full"
          @click="keepEditing"
        >
          Continue editing
        </BaseButton>
      </template>
    </ModalDialog>
  </div>
</template>
