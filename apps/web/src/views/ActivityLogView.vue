<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useThrottleFn } from "@vueuse/core";
import { Icon } from "@iconify/vue";
import { api } from "../api/client";
import type { ActivityItem, ActivityKind, ActivityTotalsByKind, AgentInstance, MemoryIndexJob } from "../api/types";
import { useAgentDefinitionsStore } from "../stores/agent-definitions.store";
import { useMemoryJobsStore } from "../stores/memory-jobs.store";
import { SK_ACTIVITY_LOG_FILTERS } from "../utils/storage-keys";
import TextField from "../components/shared/TextField.vue";
import BaseButton from "../components/shared/BaseButton.vue";
import PageHeader from "../components/shared/PageHeader.vue";
import Menu from "../components/shared/Menu.vue";
import MenuItem from "../components/shared/MenuItem.vue";
import MenuSeparator from "../components/shared/MenuSeparator.vue";
import MemoryInlineDiff from "../components/memory/MemoryInlineDiff.vue";
import { askConfirm } from "../composables/useConfirm";

const router = useRouter();
const agentDefs = useAgentDefinitionsStore();
const memoryJobsStore = useMemoryJobsStore();

const items = ref<ActivityItem[]>([]);
const activeInstances = ref<AgentInstance[]>([]);
/** A first load, or one for other filters. Background reloads stay silent. */
const loading = ref(true);
/** Reloading because Refresh was clicked. */
const refreshing = ref(false);
const loadingMore = ref(false);
const hasMore = ref(false);
const scrollerRef = ref<HTMLElement | null>(null);
const searchQuery = ref("");
const kindFilterOpen = ref(false);
const kindFilterButtonRef = ref<HTMLElement | null>(null);
const now = ref(Date.now());
const stoppingIds = ref<Set<string>>(new Set());
const cancellingJobIds = ref<Set<string>>(new Set());
const stopAllMessage = ref("");
const PAGE_SIZE = 30;
/** The most entries the server returns at once. */
const MAX_RELOAD_SIZE = 500;
/** How far above the end of the list the next page starts loading. */
const LOAD_AHEAD_PX = 800;
let refreshTimer: ReturnType<typeof setInterval> | undefined;
let tickTimer: ReturnType<typeof setInterval> | undefined;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let unsubDreamUpdate: (() => void) | undefined;
let unsubMemoryJobUpdate: (() => void) | undefined;
let unsubHITLRequest: (() => void) | undefined;
let unsubChatExecutionState: (() => void) | undefined;
let activityLoadPromise: Promise<void> | undefined;
let liveWorkRefreshPromise: Promise<void> | undefined;
let activityLoadQueued = false;
/** Counts filter and search changes, so answers to an earlier query are dropped. */
let queryVersion = 0;
/** The query that `items` answers. */
let shownQueryVersion = -1;
/** The search the list is loaded with; follows `searchQuery` once typing pauses. */
let appliedSearch = "";
let stopAllMessageTimer: ReturnType<typeof setTimeout> | undefined;

const filterOptions: { value: ActivityKind; label: string; icon: string }[] = [
  { value: "instance", label: "Active", icon: "lucide:square-activity" },
  { value: "media", label: "Generated files", icon: "lucide:file-output" },
  { value: "chat", label: "Chats", icon: "lucide:message-circle" },
  { value: "channels", label: "Channels", icon: "lucide:radio" },
  { value: "cron", label: "Schedules", icon: "lucide:calendar-clock" },
  { value: "dream", label: "Dream", icon: "lucide:moon-star" },
  { value: "memory", label: "Memory", icon: "lucide:database" },
];

/** What one entry of each kind is called. */
const kindLabels: Record<ActivityKind, string> = {
  instance: "Active",
  media: "Generated",
  chat: "Chat",
  channels: "Channel",
  cron: "Schedule",
  dream: "Dream",
  memory: "Memory",
};

const defaultSelectedKinds: ActivityKind[] = filterOptions.map((option) => option.value);
// The full selection saved while the Channels filter was missing; it still means "everything".
const previousDefaultKinds: ActivityKind[] = ["instance", "media", "chat", "cron", "dream", "memory"];
const selectableKinds = new Set<ActivityKind>(filterOptions.map((option) => option.value));
const selectedKinds = ref<ActivityKind[]>(readSelectedKinds());

function readSelectedKinds(): ActivityKind[] {
  try {
    const raw = sessionStorage.getItem(SK_ACTIVITY_LOG_FILTERS);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(parsed)) return [...defaultSelectedKinds];

    // Selections saved before 1.0.2 call generated media "artifact".
    const migrated = parsed.map((value) => value === "artifact" ? "media" : value);
    const validKinds = [...new Set(migrated.filter((value): value is ActivityKind =>
      typeof value === "string" && selectableKinds.has(value as ActivityKind),
    ))];
    const isPreviousDefault = validKinds.length === previousDefaultKinds.length
      && previousDefaultKinds.every((kind) => validKinds.includes(kind));
    return isPreviousDefault ? [...defaultSelectedKinds] : validKinds;
  } catch {
    return [...defaultSelectedKinds];
  }
}

function writeSelectedKinds(): void {
  try {
    sessionStorage.setItem(SK_ACTIVITY_LOG_FILTERS, JSON.stringify(selectedKinds.value));
  } catch {
    /* ignore storage failures */
  }
}

function emptyTotalsByKind(): ActivityTotalsByKind {
  return {
    instance: 0,
    media: 0,
    cron: 0,
    memory: 0,
    chat: 0,
    channels: 0,
    dream: 0,
  };
}

const serverTotalsByKind = ref<ActivityTotalsByKind>(emptyTotalsByKind());
const totalByKind = computed(() => totalsWithLiveWork(serverTotalsByKind.value));

function instanceIdentity(item: Pick<ActivityItem, "id" | "conversationId" | "sourceId">): string {
  return item.conversationId ? `conversation:${item.conversationId}` : `instance:${item.sourceId || item.id}`;
}

function instanceActivityItem(instance: AgentInstance): ActivityItem {
  const typeLabel = instance.type === "multi-agent"
    ? "Multi-agent"
    : kindLabels[instance.type === "channel" ? "channels" : instance.type];
  return {
    id: `live-instance:${instance.id}`,
    kind: "instance",
    title: instance.agentName,
    description: instance.model || "Model unknown",
    createdAt: instance.startedAt,
    agentId: instance.agentId || null,
    agentName: instance.agentName,
    agentIconUrl: instance.agentIconUrl,
    conversationId: instance.conversationId,
    status: instance.status,
    sourceId: instance.id,
    sourceLabel: typeLabel,
    instanceType: instance.type,
    model: instance.model,
  };
}

function memoryJobActivityItem(job: MemoryIndexJob): ActivityItem {
  const toolJob = job.kind === "tool-embeddings";
  return {
    id: `live-memory:${job.id}`,
    kind: "memory",
    title: toolJob ? "Indexing tool capabilities" : `Search-indexing ${job.fileName}`,
    description: toolJob ? `${job.progressCurrent ?? 0}/${job.progressTotal ?? 0} embeddings` : job.fileName,
    createdAt: job.createdAt,
    agentId: null,
    agentName: null,
    agentIconUrl: null,
    conversationId: null,
    status: job.status,
    sourceId: job.id,
    sourceLabel: toolJob ? "Tool indexing" : "Search indexing",
    memoryFolderId: toolJob ? undefined : job.folderId,
    memoryFileName: toolJob ? undefined : job.fileName,
  };
}

function matchesLiveFilters(item: ActivityItem): boolean {
  if (!selectedKinds.value.includes(item.kind)) return false;
  const query = searchQuery.value.trim().toLowerCase();
  if (!query) return true;
  return [item.kind, item.title, item.description, item.agentName, item.status, item.sourceLabel]
    .filter((value): value is string => typeof value === "string")
    .some((value) => value.toLowerCase().includes(query));
}

/** Lets a reload without news keep the old array, so the list is not rendered again. */
function sameEntries(a: ActivityItem[], b: ActivityItem[]): boolean {
  return a.length === b.length && JSON.stringify(a) === JSON.stringify(b);
}

const liveItems = computed<ActivityItem[]>((previous) => {
  const byIdentity = new Map<string, ActivityItem>();
  for (const instance of activeInstances.value) {
    const item = instanceActivityItem(instance);
    const identity = instanceIdentity(item);
    const existing = byIdentity.get(identity);
    if (!existing || item.status === "awaiting-approval") byIdentity.set(identity, item);
  }
  const next = [
    ...byIdentity.values(),
    ...memoryJobsStore.activeJobs.map(memoryJobActivityItem),
  ].filter(matchesLiveFilters);
  return previous && sameEntries(previous, next) ? previous : next;
});

const filteredItems = computed(() => {
  const liveInstanceIdentities = new Set(
    liveItems.value.filter((item) => item.kind === "instance").map(instanceIdentity),
  );
  const activeConversationIds = new Set(
    liveItems.value
      .filter((item) => item.kind === "instance" && item.conversationId)
      .map((item) => item.conversationId!),
  );
  const history = items.value.filter((item) => {
    if (item.kind === "instance") return !liveInstanceIdentities.has(instanceIdentity(item));
    if (
      item.conversationId
      && activeConversationIds.has(item.conversationId)
      && (item.kind === "chat" || item.kind === "cron" || item.kind === "channels")
    ) return false;
    return true;
  });
  return [...liveItems.value, ...history];
});

const allKindsSelected = computed(() => selectedKinds.value.length === filterOptions.length);
const defaultKindsSelected = computed(() =>
  selectedKinds.value.length === defaultSelectedKinds.length
  && defaultSelectedKinds.every((kind) => selectedKinds.value.includes(kind)),
);

const allActivityTotal = computed(() =>
  defaultSelectedKinds.reduce((total, kind) => total + totalByKind.value[kind], 0),
);

const selectedKindSummary = computed(() => {
  if (allKindsSelected.value || defaultKindsSelected.value) return "All Activity";
  if (selectedKinds.value.length === 0) return "No filters";
  if (selectedKinds.value.length === 1) {
    return filterOptions.find((option) => option.value === selectedKinds.value[0])?.label || "1 filter";
  }
  return `${selectedKinds.value.length} filters`;
});

function toggleKind(kind: ActivityKind): void {
  selectedKinds.value = selectedKinds.value.includes(kind)
    ? selectedKinds.value.filter((selected) => selected !== kind)
    : [...selectedKinds.value, kind];
}

function toggleAllKinds(): void {
  selectedKinds.value = allKindsSelected.value || defaultKindsSelected.value
    ? []
    : [...defaultSelectedKinds];
}

function activityRequestOptions(offset = 0) {
  return {
    limit: PAGE_SIZE,
    offset,
    types: selectedKinds.value,
    search: appliedSearch,
  };
}

function totalsWithLiveWork(totals: ActivityTotalsByKind): ActivityTotalsByKind {
  const uniqueInstances = new Set(
    activeInstances.value.map((instance) =>
      instance.conversationId ? `conversation:${instance.conversationId}` : `instance:${instance.id}`,
    ),
  );
  return {
    ...totals,
    instance: uniqueInstances.size,
    memory: totals.memory + memoryJobsStore.activeJobs.length,
  };
}

async function refreshLiveWork(): Promise<void> {
  if (liveWorkRefreshPromise) return liveWorkRefreshPromise;

  const requests: Promise<unknown>[] = [
    api.instances.list().then((instances) => {
      activeInstances.value = instances;
    }),
    memoryJobsStore.refresh(),
  ];

  const refresh = Promise.allSettled(requests).then(() => undefined).finally(() => {
    if (liveWorkRefreshPromise === refresh) liveWorkRefreshPromise = undefined;
  });
  liveWorkRefreshPromise = refresh;
  return refresh;
}

function withoutShown(entries: ActivityItem[], shown: ActivityItem[]): ActivityItem[] {
  const shownIds = new Set(shown.map((item) => item.id));
  return entries.filter((item) => !shownIds.has(item.id));
}

async function performActivityLoad(): Promise<void> {
  const version = queryVersion;
  if (selectedKinds.value.length === 0) {
    items.value = [];
    hasMore.value = false;
    shownQueryVersion = version;
    loading.value = false;
    return;
  }

  // Live-work requests enrich the timeline but should not hold up its first paint.
  void refreshLiveWork();
  // Reload everything scrolled to so far. Going back to the first page would
  // shorten the list under the reader and throw them to the top.
  const limit = shownQueryVersion === version
    ? Math.min(MAX_RELOAD_SIZE, Math.max(PAGE_SIZE, items.value.length))
    : PAGE_SIZE;
  try {
    const response = await api.activity.list({ ...activityRequestOptions(0), limit });
    if (version !== queryVersion) return;
    // Entries past the reloaded part: a page that arrived meanwhile, or a very long list.
    const rest = shownQueryVersion === version
      ? withoutShown(items.value.slice(limit), response.items)
      : [];
    const next = [...response.items, ...rest];
    if (!sameEntries(items.value, next)) items.value = next;
    if (rest.length === 0) hasMore.value = Boolean(response.hasMore);
    if (response.totalsByKind) serverTotalsByKind.value = response.totalsByKind;
    shownQueryVersion = version;
  } catch {
    // Keep the last successful list visible during a transient refresh failure.
  } finally {
    if (version === queryVersion) loading.value = false;
  }
}

/** Brings the list up to date. A call during a running load starts one more after it. */
function loadActivity(): Promise<void> {
  if (activityLoadPromise) {
    activityLoadQueued = true;
    return activityLoadPromise;
  }

  const load = performActivityLoad().finally(() => {
    if (activityLoadPromise === load) activityLoadPromise = undefined;
    if (activityLoadQueued) {
      activityLoadQueued = false;
      void loadActivity();
    }
  });
  activityLoadPromise = load;
  return load;
}

/** Starts over at the top with the current filters and search. */
function restartActivity(): void {
  queryVersion += 1;
  appliedSearch = searchQuery.value;
  loading.value = true;
  if (scrollerRef.value) scrollerRef.value.scrollTop = 0;
  void loadActivity();
}

async function refreshActivity(): Promise<void> {
  refreshing.value = true;
  try {
    await loadActivity();
  } finally {
    refreshing.value = false;
  }
}

async function loadMoreActivity(): Promise<void> {
  if (loading.value || loadingMore.value || !hasMore.value || shownQueryVersion !== queryVersion) return;
  const version = queryVersion;
  loadingMore.value = true;
  try {
    const response = await api.activity.list({ ...activityRequestOptions(items.value.length), totals: false });
    if (version !== queryVersion) return;
    // New activity moves entries down, so a page can repeat some already shown.
    items.value = [...items.value, ...withoutShown(response.items, items.value)];
    hasMore.value = Boolean(response.hasMore);
  } catch {
    // "Load more" stays available, and scrolling tries again.
  } finally {
    loadingMore.value = false;
  }
}

function handleScroll(event: Event): void {
  const el = event.currentTarget as HTMLElement | null;
  if (!el) return;
  const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
  if (distanceToBottom < LOAD_AHEAD_PX) void loadMoreActivity();
}

function formatTimeAgo(ts: number): string {
  const mins = Math.floor(Math.max(0, now.value - ts) / 60_000);
  const hrs = Math.floor(mins / 60);
  const days = Math.floor(hrs / 24);
  if (days > 0) return `${days}d ago`;
  if (hrs > 0) return `${hrs}h ago`;
  if (mins > 0) return `${mins}m ago`;
  return "Just now";
}

function formatDateLabel(ts: number): string {
  const date = new Date(ts);
  const today = new Date(now.value);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: date.getFullYear() !== today.getFullYear() ? "numeric" : undefined,
  });
}

function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatTimestamp(ts: number): string {
  return `${formatDateLabel(ts)}, ${formatClock(ts)}`;
}

type ActivityGroupKind = "attention" | "active" | "queued" | "history";

const groupedItems = computed(() => {
  const groups: { label: string; kind: ActivityGroupKind; items: ActivityItem[] }[] = [];
  const hitlItems = filteredItems.value.filter((item) => item.status === "awaiting-approval");
  const queuedItems = filteredItems.value.filter((item) => isActiveWork(item) && item.status === "queued");
  const activeItems = filteredItems.value.filter((item) =>
    isActiveWork(item) && item.status !== "awaiting-approval" && item.status !== "queued",
  );
  if (hitlItems.length) groups.push({ label: "Needs your input", kind: "attention", items: hitlItems });
  if (activeItems.length) groups.push({ label: "Active Now", kind: "active", items: activeItems });
  if (queuedItems.length) groups.push({ label: "Queued", kind: "queued", items: queuedItems });
  for (const item of filteredItems.value.filter((entry) => !isActiveWork(entry))) {
    const label = formatDateLabel(item.createdAt);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.items.push(item);
    else groups.push({ label, kind: "history", items: [item] });
  }
  return groups;
});

function kindIcon(kind: ActivityKind): string {
  if (kind === "dream") return "lucide:moon-star";
  switch (kind) {
    case "instance":
      return "lucide:square-activity";
    case "media":
      return "lucide:file-output";
    case "cron":
      return "lucide:calendar-clock";
    case "memory":
      return "lucide:database";
    case "chat":
      return "lucide:message-circle";
    case "channels":
      return "lucide:radio";
    default:
      return "lucide:activity";
  }
}

function kindClass(item: ActivityItem): string {
  if (item.kind === "instance") return "activity-instance";
  if (item.kind === "dream") return "activity-dream";
  if (item.kind === "media") return "activity-media";
  if (item.kind === "cron") return "activity-cron";
  if (item.kind === "memory") return "activity-memory";
  if (item.kind === "chat") return "activity-chat";
  if (item.kind === "channels") return "activity-channels";
  return "activity-info";
}

function agentIcon(item: ActivityItem): string | null {
  if (item.agentIconUrl) return item.agentIconUrl;
  const icon = item.agentId ? agentDefs.get(item.agentId)?.iconUrl : undefined;
  return icon || null;
}

function showAgentIcon(item: ActivityItem): boolean {
  return Boolean(agentIcon(item));
}

function agentLabel(item: ActivityItem): string {
  if (item.agentName) return item.agentName;
  if (item.agentId) return agentDefs.get(item.agentId)?.name || "Agent";
  return item.kind === "memory" ? "Memory" : "System";
}

async function openItem(item: ActivityItem) {
  if (item.sourceLabel === "Tool indexing") {
    router.push({ name: "settings-tools" });
    return;
  }
  const dreamMemoryChange = item.kind === "dream"
    ? item.dreamChanges?.find((change) => change.memoryFolderId && change.memoryFileName)
    : undefined;
  const memoryFolderId = dreamMemoryChange?.memoryFolderId || item.memoryFolderId;
  const memoryFileName = dreamMemoryChange?.memoryFileName || item.memoryFileName;
  if (memoryFolderId && memoryFileName) {
    router.push({ path: "/memory-folders/documents", query: { folder: memoryFolderId, file: memoryFileName } });
    return;
  }
  if (item.conversationId) {
    router.push(`/chat/${encodeURIComponent(item.conversationId)}`);
  } else if (item.agentId) {
    router.push(`/agents/${item.agentId}`);
  }
}

function openMemoryLocation(folderId: string | undefined, fileName: string | undefined) {
  if (!folderId || !fileName) return;
  router.push({ path: "/memory-folders/documents", query: { folder: folderId, file: fileName } });
}

function isActiveInstance(item: ActivityItem): boolean {
  return item.kind === "instance" && (item.status === "running" || item.status === "awaiting-approval");
}

function isActiveMemoryJob(item: ActivityItem): boolean {
  return item.id.startsWith("live-memory:")
    && (item.status === "running" || item.status === "retrying" || item.status === "queued");
}

function isActiveDream(item: ActivityItem): boolean {
  return item.kind === "dream" && item.status === "running";
}

function isActiveWork(item: ActivityItem): boolean {
  if (isActiveDream(item)) return true;
  return isActiveInstance(item) || isActiveMemoryJob(item);
}

const emptyStateMessage = computed(() => {
  if (searchQuery.value.trim()) return "No activity matches your search.";
  if (selectedKinds.value.length === 0) return "Select at least one activity type to see the timeline.";
  if (allKindsSelected.value) return "No activity yet. Chats, scheduled runs, and indexing will appear here as they happen.";
  return "No activity of the selected types yet.";
});

const knownActiveWorkCount = computed(() => activeInstances.value.length + memoryJobsStore.activeJobs.length + items.value.filter(isActiveDream).length);

async function stopAllActivity(): Promise<void> {
  const count = knownActiveWorkCount.value;
  let stopped = 0;
  const confirmed = await askConfirm({
    title: "Stop all activity?",
    message: "This cancels everything running on the server: chats, scheduled runs, channel agents, search indexing and re-embedding.",
    detail: `${count > 0 ? `${count} active operation${count === 1 ? " is" : "s are"} visible here.` : "The server also checks for background work that is not visible here."} Schedules and channel connections stay enabled.`,
    confirmLabel: "Stop everything",
    cancelLabel: "Keep running",
    tone: "danger",
    icon: "lucide:square-stop",
    action: async () => { stopped = (await api.activity.stopAll()).total; },
  });
  if (!confirmed) return;
  stopAllMessage.value = stopped > 0
    ? `Stopped ${stopped} active operation${stopped === 1 ? "" : "s"}.`
    : "No active operations were running.";
  clearTimeout(stopAllMessageTimer);
  stopAllMessageTimer = setTimeout(() => {
    stopAllMessage.value = "";
  }, 4_000);
  stoppingIds.value.clear();
  cancellingJobIds.value.clear();
  await loadActivity();
}

async function stopInstance(item: ActivityItem, event: Event): Promise<void> {
  event.stopPropagation();
  if (!item.sourceId || stoppingIds.value.has(item.sourceId)) return;
  stoppingIds.value.add(item.sourceId);
  try {
    await api.instances.stop(item.sourceId);
  } finally {
    stoppingIds.value.delete(item.sourceId);
    await loadActivity();
  }
}

async function cancelMemoryJob(item: ActivityItem, event: Event): Promise<void> {
  event.stopPropagation();
  if (!item.sourceId || cancellingJobIds.value.has(item.sourceId)) return;
  cancellingJobIds.value.add(item.sourceId);
  try {
    if (item.kind === "dream") await api.memory.cancelDreamRun(item.sourceId);
    else await memoryJobsStore.cancelJob(item.sourceId);
  } finally {
    cancellingJobIds.value.delete(item.sourceId);
    await loadActivity();
  }
}

function mediaIcon(kind: string): string {
  if (kind === "image") return "lucide:image";
  if (kind === "video") return "lucide:film";
  if (kind === "audio") return "lucide:audio-lines";
  return "lucide:file";
}

function mediaTypeLabel(kind: string): string {
  if (kind === "video") return "Video";
  if (kind === "image") return "Image";
  if (kind === "audio") return "Audio";
  return "File";
}

function isImageFile(kind: string): boolean {
  return kind === "image";
}

// A working chat reports every step; once a second is enough for this page.
const loadActivityForChat = useThrottleFn(() => void loadActivity(), 1_000, true);

onMounted(() => {
  void loadActivity();
  refreshTimer = setInterval(() => {
    if (!document.hidden) void loadActivity();
  }, 5_000);
  tickTimer = setInterval(() => {
    now.value = Date.now();
  }, 30_000);
  unsubDreamUpdate = api.memory.onDreamUpdated(() => void loadActivity());
  unsubMemoryJobUpdate = api.memoryFolders.onJobUpdated(() => void loadActivity());
  unsubHITLRequest = api.agent.onHITLRequest(() => void loadActivity());
  unsubChatExecutionState = api.chat.onEvent((event) => {
    if (event.type === 'execution-state' || event.type === 'execution-step' || event.type === 'tool-results' ||
      event.type === 'transcript-item' && event.item.type === 'execution-marker' && event.item.status === 'completed') void loadActivityForChat();
  });
});

onUnmounted(() => {
  clearInterval(refreshTimer);
  clearInterval(tickTimer);
  clearTimeout(searchTimer);
  clearTimeout(stopAllMessageTimer);
  unsubDreamUpdate?.();
  unsubMemoryJobUpdate?.();
  unsubHITLRequest?.();
  unsubChatExecutionState?.();
});

watch(selectedKinds, () => {
  writeSelectedKinds();
  restartActivity();
});

watch(searchQuery, () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(restartActivity, 250);
});
</script>

<template>
  <div
    ref="scrollerRef"
    class="h-full overflow-y-auto"
    @scroll.passive="handleScroll"
  >
    <PageHeader
      title="Activity Log"
      description="Running work, and a timeline of chats, scheduled runs, memory indexing and generated files."
    >
      <template #actions>
        <BaseButton
          :variant="knownActiveWorkCount > 0 ? 'danger-soft' : 'secondary'"
          icon="lucide:square-stop"
          class="flex-1 sm:flex-none"
          :class="{ 'border border-status-danger/35': knownActiveWorkCount > 0 }"
          @click="stopAllActivity"
        >
          Stop All
        </BaseButton>
        <BaseButton
          icon="lucide:refresh-cw"
          :loading="refreshing"
          class="flex-1 sm:flex-none"
          @click="refreshActivity"
        >
          Refresh
        </BaseButton>
      </template>
      <p
        v-if="stopAllMessage"
        class="mt-2 text-xs text-ink-secondary sm:text-right"
        role="status"
      >
        {{ stopAllMessage }}
      </p>
    </PageHeader>

    <div class="mx-auto max-w-7xl px-4 py-6 pb-12 sm:px-6 lg:px-8">
      <div class="mb-5 mx-auto flex max-w-7xl flex-col gap-2 sm:flex-row sm:items-center">
        <button
          ref="kindFilterButtonRef"
          type="button"
          class="inline-flex w-full items-center justify-between gap-3 rounded-lg border border-theme-800 bg-theme-900/80 px-3 py-2 text-[13px] text-theme-300 transition hover:border-theme-700 hover:bg-theme-800 hover:text-theme-100 sm:w-48"
          :class="{ 'filter-chip-active text-accent-700 dark:text-accent-fg': selectedKinds.length > 0 }"
          aria-haspopup="menu"
          :aria-expanded="kindFilterOpen"
          @click="kindFilterOpen = !kindFilterOpen"
        >
          <span class="inline-flex min-w-0 items-center gap-2">
            <Icon
              icon="lucide:list-filter"
              class="h-4 w-4 shrink-0"
            />
            <span class="truncate">{{ selectedKindSummary }}</span>
          </span>
          <span class="inline-flex shrink-0 items-center gap-1.5">
            <span class="rounded-full bg-theme-700/55 px-1.5 py-0.5 text-[11px] tabular-nums text-theme-300">
              {{ selectedKinds.length }}/{{ filterOptions.length }}
            </span>
            <Icon
              icon="lucide:chevron-down"
              class="h-3.5 w-3.5 text-ink-muted transition"
              :class="{ 'rotate-180': kindFilterOpen }"
            />
          </span>
        </button>
        <Menu
          :open="kindFilterOpen"
          :anchor="kindFilterButtonRef"
          label="Activity types"
          class="w-72"
          @close="kindFilterOpen = false"
        >
          <MenuItem
            icon="lucide:list-filter"
            :checked="allKindsSelected || defaultKindsSelected"
            keep-open
            @select="toggleAllKinds"
          >
            All Activity
            <template #trailing>
              <span class="rounded-full bg-theme-700/55 px-1.5 py-0.5 text-[11px] tabular-nums text-ink-secondary">{{ allActivityTotal }}</span>
            </template>
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            v-for="option in filterOptions"
            :key="option.value"
            :icon="option.icon"
            :checked="selectedKinds.includes(option.value)"
            keep-open
            @select="toggleKind(option.value)"
          >
            {{ option.label }}
            <template #trailing>
              <span class="rounded-full bg-theme-700/55 px-1.5 py-0.5 text-[11px] tabular-nums text-ink-secondary">{{ totalByKind[option.value] }}</span>
            </template>
          </MenuItem>
        </Menu>

        <TextField
          v-model="searchQuery"
          type="search"
          placeholder="Search activity…"
          aria-label="Search activity"
          class="sm:flex-1"
        />
      </div>

      <div
        v-if="loading && items.length === 0"
        class="flex min-h-80 flex-col items-center justify-center gap-3 text-sm text-ink-muted"
      >
        <Icon
          icon="lucide:loader-2"
          class="w-8 h-8 animate-spin text-ink-muted"
        />
        <p>Loading activity...</p>
      </div>

      <div
        v-else-if="filteredItems.length === 0"
        class="flex min-h-80 flex-col items-center justify-center gap-3 text-sm text-ink-muted"
      >
        <Icon
          icon="lucide:inbox"
          class="w-9 h-9 text-ink-faint"
        />
        <p>{{ emptyStateMessage }}</p>
      </div>

      <div
        v-else
        class="mx-auto max-w-7xl"
      >
        <section
          v-for="group in groupedItems"
          :key="group.label"
          class="mb-2.5"
        >
          <div class="sticky -top-6 z-1 flex items-center gap-2 bg-theme-900 py-1.5 text-xs font-bold uppercase tracking-[0.065em] text-ink-muted">
            <span
              class="text-[13px]"
              :class="{
                'text-status-success': group.kind === 'active',
                'text-status-warning': group.kind === 'attention',
                'text-ink-secondary': group.kind === 'queued',
              }"
            >{{ group.label }}</span>
            <span class="font-semibold text-ink-faint">{{ group.items.length }}</span>
          </div>

          <div class="flex flex-col gap-1">
            <article
              v-for="item in group.items"
              :key="item.id"
              class="activity-row grid grid-cols-[1.5rem_minmax(0,1fr)] items-stretch gap-2 sm:grid-cols-[3.35rem_1.5rem_minmax(0,1fr)]"
              :class="[kindClass(item), {
                'cursor-pointer': item.conversationId || item.agentId || item.memoryFileName,
                'activity-requires-attention': item.status === 'awaiting-approval',
              }]"
              @click="openItem(item)"
            >
              <div class="hidden pt-2 text-right text-xs tabular-nums text-ink-muted sm:block">
                <span>{{ formatClock(item.createdAt) }}</span>
                <small class="block text-xs text-ink-faint">{{ formatTimeAgo(item.createdAt) }}</small>
              </div>

              <div class="relative mt-1.5 flex h-6 w-6 items-center justify-center overflow-hidden rounded-full border text-[var(--activity-color)] activity-marker">
                <img
                  v-if="showAgentIcon(item)"
                  :src="agentIcon(item) || undefined"
                  :alt="agentLabel(item)"
                  loading="lazy"
                  class="h-full w-full object-cover ring-1 ring-inset ring-theme-900/60"
                >
                <Icon
                  v-else
                  :icon="kindIcon(item.kind)"
                  class="relative h-3 w-3"
                />
              </div>

              <div class="activity-card min-w-0 rounded-md border border-theme-800 bg-theme-950 px-2.5 py-1.5 transition">
                <div class="flex items-start justify-between gap-2">
                  <div class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <div class="flex shrink-0 items-center gap-1 text-xs text-ink-faint">
                      <span class="font-bold uppercase tracking-[0.055em] text-[var(--activity-color)]">
                        {{ kindLabels[item.kind] }}
                      </span>
                      <span v-if="item.sourceLabel && item.sourceLabel !== kindLabels[item.kind]">
                        {{ item.sourceLabel }}
                      </span>
                    </div>

                    <h2 class="min-w-0 text-[13px] font-semibold leading-snug text-theme-100">
                      {{ item.title }}
                    </h2>
                  </div>

                  <div class="flex shrink-0 items-center gap-1.5 pl-1">
                    <BaseButton
                      v-if="isActiveInstance(item)"
                      variant="danger-soft"
                      size="sm"
                      icon="lucide:square"
                      :loading="Boolean(item.sourceId && stoppingIds.has(item.sourceId))"
                      @click="stopInstance(item, $event)"
                    >
                      Stop
                    </BaseButton>
                    <BaseButton
                      v-else-if="isActiveMemoryJob(item) || isActiveDream(item)"
                      size="sm"
                      icon="lucide:x"
                      :loading="Boolean(item.sourceId && cancellingJobIds.has(item.sourceId))"
                      @click="cancelMemoryJob(item, $event)"
                    >
                      Cancel
                    </BaseButton>
                    <span
                      v-if="item.status"
                      class="status-pill shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold lowercase"
                      :class="{ 'attention-pill': item.status === 'awaiting-approval' }"
                    >
                      {{ item.status }}
                    </span>
                  </div>
                </div>

                <p
                  v-if="item.description"
                  class="mt-0.5 line-clamp-1 text-xs leading-4 text-ink-secondary wrap-break-word"
                >
                  {{ item.description }}
                </p>

                <p
                  v-if="item.kind === 'dream'"
                  class="mt-0.5 flex items-center gap-1 text-xs leading-4 text-ink-muted"
                >
                  <time
                    :datetime="new Date(item.createdAt).toISOString()"
                    class="shrink-0 tabular-nums"
                  >
                    {{ formatTimestamp(item.createdAt) }}
                  </time>
                  <span
                    v-if="item.conversationTitle"
                    class="truncate"
                  >
                    · {{ item.conversationTitle }}
                  </span>
                </p>

                <details
                  v-if="item.dreamChanges?.length"
                  class="mt-2 text-xs text-ink-secondary"
                  @click.stop
                >
                  <summary class="hit-area cursor-pointer">
                    Memory changes
                  </summary>
                  <ul class="mt-2 space-y-2">
                    <li
                      v-for="(change, index) in item.dreamChanges"
                      :key="index"
                      class="overflow-hidden rounded-lg border border-status-success/20 bg-status-success/5"
                    >
                      <div class="flex items-center gap-2 px-3 py-2 text-status-success">
                        <Icon
                          icon="lucide:circle-check"
                          class="h-3.5 w-3.5 shrink-0"
                        />
                        <button
                          v-if="change.memoryFolderId && change.memoryFileName"
                          type="button"
                          class="-my-1 min-w-0 truncate py-1 text-left font-medium hover:underline"
                          @click="openMemoryLocation(change.memoryFolderId, change.memoryFileName)"
                        >
                          {{ change.summary }}
                        </button>
                        <span
                          v-else
                          class="font-medium"
                        >{{ change.summary }}</span>
                      </div>
                      <MemoryInlineDiff
                        v-if="change.diffSegments"
                        :segments="change.diffSegments"
                        class="m-2 mt-0 max-h-72"
                      />
                    </li>
                  </ul>
                </details>

                <div
                  v-if="item.mediaItems?.length"
                  class="mt-2 flex flex-wrap gap-1.5"
                >
                  <a
                    v-for="media in item.mediaItems"
                    :key="media.href"
                    :href="media.href"
                    target="_blank"
                    rel="noreferrer"
                    class="media-link inline-flex max-w-72 items-center gap-2 overflow-hidden rounded-md border px-2 py-1.5 text-xs text-theme-200"
                    :class="{ 'min-h-16 pr-3': isImageFile(media.kind) }"
                    @click.stop
                  >
                    <img
                      v-if="isImageFile(media.kind)"
                      :src="media.href"
                      :alt="media.label"
                      loading="lazy"
                      class="h-12 w-16 shrink-0 rounded object-cover"
                    >
                    <Icon
                      v-else
                      :icon="mediaIcon(media.kind)"
                      class="h-3.5 w-3.5 shrink-0"
                    />
                    <span class="shrink-0 text-xs uppercase text-ink-muted">{{ mediaTypeLabel(media.kind) }}</span>
                    <span class="min-w-0 truncate">{{ media.label }}</span>
                    <span class="shrink-0 text-xs uppercase text-ink-muted">{{ media.ext }}</span>
                  </a>
                </div>

                <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-ink-muted">
                  <span class="inline-flex items-center gap-1">
                    <Icon
                      icon="lucide:user-round"
                      class="w-3 h-3"
                    />
                    {{ agentLabel(item) }}
                  </span>

                  <span
                    v-if="item.conversationId || item.agentId"
                    class="inline-flex items-center gap-1"
                  >
                    <Icon
                      icon="lucide:external-link"
                      class="w-3 h-3"
                    />
                    Open
                  </span>
                </div>
              </div>
            </article>
          </div>
        </section>

        <div
          v-if="loadingMore"
          class="flex items-center justify-center gap-2 py-6 text-sm text-ink-muted"
        >
          <Icon
            icon="lucide:loader-2"
            class="h-4 w-4 animate-spin"
          />
          Loading more activity...
        </div>

        <div
          v-else-if="hasMore"
          class="flex justify-center py-6"
        >
          <BaseButton
            size="sm"
            icon="lucide:chevrons-down"
            @click="loadMoreActivity"
          >
            Load more
          </BaseButton>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.filter-chip-active {
  border-color: color-mix(in srgb, var(--color-accent-500) 50%, transparent);
  background: color-mix(in srgb, var(--color-accent-500) 13%, transparent);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-accent-500) 12%, transparent) inset;
}

.activity-marker {
  background: var(--activity-bg);
  border: 1px solid var(--activity-border);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--activity-color) 5%, transparent);
}

.activity-row {
  content-visibility: auto;
  contain-intrinsic-size: auto 78px;
}

.activity-card {
  border-left: 3px solid var(--activity-color);
}

.activity-requires-attention .activity-card {
  border-color: color-mix(in srgb, var(--activity-color) 44%, var(--color-theme-800));
  background:
    linear-gradient(
      90deg,
      color-mix(in srgb, var(--activity-color) 14%, transparent),
      transparent 42%
    ),
    var(--color-theme-950);
  box-shadow:
    0 0 0 1px color-mix(in srgb, var(--activity-color) 22%, transparent),
    0 14px 32px color-mix(in srgb, var(--activity-color) 9%, transparent);
}

article.cursor-pointer:hover .activity-card {
  border-color: color-mix(in srgb, var(--activity-color) 35%, var(--color-theme-800));
  background:
    linear-gradient(
      90deg,
      color-mix(in srgb, var(--activity-color) 10%, transparent),
      transparent 36%
    ),
    var(--color-theme-900);
}

.status-pill {
  color: var(--activity-color);
  background: color-mix(in srgb, var(--activity-color) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--activity-color) 28%, transparent);
}

.attention-pill {
  color: var(--color-status-warning);
  background: color-mix(in srgb, var(--color-status-warning) 18%, transparent);
  border: 1px solid color-mix(in srgb, var(--color-status-warning) 44%, transparent);
}

.media-link {
  background: color-mix(in srgb, var(--activity-color) 9%, var(--color-theme-800));
  border: 1px solid color-mix(in srgb, var(--activity-color) 18%, transparent);
}

.activity-info,
.activity-instance,
.activity-media,
.activity-cron,
.activity-chat,
.activity-channels,
.activity-memory,
.activity-warning,
.activity-critical {
  --activity-color: var(--color-accent-400);
  --activity-bg: color-mix(in srgb, var(--color-accent-500) 12%, var(--color-theme-950));
  --activity-border: color-mix(in srgb, var(--color-accent-500) 35%, var(--color-theme-800));
}

/* Red */
.activity-instance {
  --activity-color: var(--color-hue-red);
  --activity-bg: color-mix(in srgb, var(--color-hue-red) 15%, var(--color-theme-950));
  --activity-border: color-mix(in srgb, var(--color-hue-red) 42%, var(--color-theme-800));
}

.activity-instance .activity-card {
  background:
    linear-gradient(90deg, color-mix(in srgb, var(--color-hue-red) 12%, transparent), transparent 42%),
    var(--color-theme-950);

  box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-hue-red) 12%, transparent);
}

/* Indigo */
.activity-cron {
  --activity-color: var(--color-hue-indigo);
  --activity-bg: color-mix(in srgb, var(--color-hue-indigo) 12%, var(--color-theme-950));
  --activity-border: color-mix(in srgb, var(--color-hue-indigo) 35%, var(--color-theme-800));
}

/* Green */
.activity-media {
  --activity-color: var(--color-hue-green);
  --activity-bg: color-mix(in srgb, var(--color-hue-green) 12%, var(--color-theme-950));
  --activity-border: color-mix(in srgb, var(--color-hue-green) 35%, var(--color-theme-800));
}

/* Violet */
.activity-memory {
  --activity-color: var(--color-hue-violet);
  --activity-bg: color-mix(in srgb, var(--color-hue-violet) 12%, var(--color-theme-950));
  --activity-border: color-mix(in srgb, var(--color-hue-violet) 35%, var(--color-theme-800));
}

/* Amber */
.activity-dream {
  --activity-color: var(--color-hue-amber);
  --activity-bg: color-mix(in srgb, var(--color-hue-amber) 12%, var(--color-theme-950));
  --activity-border: color-mix(in srgb, var(--color-hue-amber) 38%, var(--color-theme-800));
}

/* Sky */
.activity-chat {
  --activity-color: var(--color-hue-sky);
  --activity-bg: color-mix(in srgb, var(--color-hue-sky) 12%, var(--color-theme-950));
  --activity-border: color-mix(in srgb, var(--color-hue-sky) 35%, var(--color-theme-800));
}

/* Cyan */
.activity-channels {
  --activity-color: var(--color-hue-cyan);
  --activity-bg: color-mix(in srgb, var(--color-hue-cyan) 12%, var(--color-theme-950));
  --activity-border: color-mix(in srgb, var(--color-hue-cyan) 35%, var(--color-theme-800));
}
</style>
