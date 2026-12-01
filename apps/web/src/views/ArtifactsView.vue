<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import { useRoute, useRouter } from 'vue-router'
import type { ArtifactSummary, ArtifactType } from '@shared/types'
import { api } from '../api/client'
import { useArtifactsStore } from '../stores/artifacts.store'
import { useProjectsStore } from '../stores/projects.store'
import { ARTIFACT_TYPE_META } from '../components/artifacts/artifact-meta'

const PAGE_SIZE = 60

const route = useRoute()
const router = useRouter()
const store = useArtifactsStore()
const projects = useProjectsStore()
void projects.ensureLoaded().catch(() => undefined)

/** Set when opened from a project: only that project's artifacts. */
const projectId = computed(() => typeof route.query.project === 'string' ? route.query.project : null)
const projectName = computed(() => projects.get(projectId.value)?.name ?? 'Project')
const items = ref<ArtifactSummary[]>([])
const total = ref(0)
const loading = ref(true)
const loadingMore = ref(false)
const error = ref<string | null>(null)
const searchQuery = ref('')
const typeFilter = ref<ArtifactType | 'all'>('all')
let searchTimer: ReturnType<typeof setTimeout> | undefined
let requestId = 0

const filterOptions = computed(() => [
  { value: 'all' as const, label: 'All', icon: 'lucide:layout-grid' },
  ...(Object.entries(ARTIFACT_TYPE_META) as [ArtifactType, (typeof ARTIFACT_TYPE_META)[ArtifactType]][])
    .map(([value, meta]) => ({ value, label: `${meta.label}s`, icon: meta.icon })),
])
const hasMore = computed(() => items.value.length < total.value)

async function load(reset: boolean): Promise<void> {
  const id = ++requestId
  if (reset) loading.value = true
  else loadingMore.value = true
  try {
    const response = await api.artifacts.list({
      search: searchQuery.value,
      type: typeFilter.value === 'all' ? undefined : typeFilter.value,
      projectId: projectId.value ?? undefined,
      limit: PAGE_SIZE,
      offset: reset ? 0 : items.value.length,
    })
    if (id !== requestId) return
    items.value = reset ? response.items : [...items.value, ...response.items]
    total.value = response.total
    error.value = null
  } catch {
    if (id === requestId) error.value = 'Artifacts could not be loaded.'
  } finally {
    if (id === requestId) {
      loading.value = false
      loadingMore.value = false
    }
  }
}

watch([typeFilter, projectId], () => void load(true), { immediate: true })
watch(searchQuery, () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => void load(true), 250)
})
watch(() => store.revision, () => void load(true))
onUnmounted(() => clearTimeout(searchTimer))

function openArtifact(item: ArtifactSummary): void {
  void router.push({ name: 'artifact-detail', params: { id: item.id } })
}

async function deleteArtifact(item: ArtifactSummary): Promise<void> {
  if (!window.confirm(`Delete "${item.title}" and all its versions? This cannot be undone.`)) return
  await store.remove(item.id)
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
</script>

<template>
  <div class="h-full overflow-y-auto">
    <header class="page-header z-10 border-b border-theme-800/60 bg-theme-950/95 pt-5 pb-4 backdrop-blur-sm sm:sticky sm:top-0 md:pt-6">
      <div class="mx-auto flex max-w-7xl flex-col gap-4 px-4 sm:flex-row sm:items-start sm:justify-between sm:px-6 lg:px-8">
        <div class="min-w-0">
          <h1 class="text-2xl font-bold text-theme-100">
            Artifacts
          </h1>
          <p class="mt-1 text-sm leading-relaxed text-ink-muted">
            Apps, pages, diagrams and documents built in your chats. Ask in any chat to create one.
          </p>
        </div>
        <label class="relative w-full shrink-0 sm:w-80">
          <span class="sr-only">Search artifacts</span>
          <Icon
            icon="lucide:search"
            class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
          />
          <input
            v-model="searchQuery"
            type="search"
            placeholder="Search titles or chats"
            class="h-10 w-full rounded-xl border border-theme-700 bg-theme-950/70 pl-9 pr-3 text-sm text-theme-200 outline-none transition placeholder:text-ink-faint focus:border-accent-500/60 focus:ring-2 focus:ring-accent-500/10"
          >
        </label>
      </div>
      <div
        class="mx-auto mt-4 flex max-w-7xl items-center gap-2 overflow-x-auto px-4 pb-1 sm:px-6 lg:px-8"
        role="group"
        aria-label="Filter by type"
      >
        <RouterLink
          v-if="projectId"
          :to="{ name: 'artifacts' }"
          class="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-accent-500/50 bg-accent-500/15 px-3 py-1.5 text-xs font-medium text-accent-fg"
          :aria-label="`Show all artifacts, not only ${projectName}`"
        >
          <Icon
            icon="lucide:folder-kanban"
            class="h-3.5 w-3.5"
          />
          {{ projectName }}
          <Icon
            icon="lucide:x"
            class="h-3 w-3"
          />
        </RouterLink>
        <button
          v-for="option in filterOptions"
          :key="option.value"
          type="button"
          class="inline-flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition"
          :aria-pressed="typeFilter === option.value"
          :class="typeFilter === option.value
            ? 'border-accent-500/50 bg-accent-500/15 text-accent-fg'
            : 'border-theme-700 bg-theme-950/50 text-ink-secondary hover:border-theme-600 hover:text-theme-200'"
          @click="typeFilter = option.value"
        >
          <Icon
            :icon="option.icon"
            class="h-3.5 w-3.5"
          />
          {{ option.label }}
        </button>
      </div>
    </header>

    <div class="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <p
        v-if="error"
        class="rounded-xl border border-red-300/40 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-500/20 dark:bg-red-950/30 dark:text-red-200"
        role="alert"
      >
        {{ error }}
      </p>

      <div
        v-else-if="loading"
        class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3"
      >
        <div
          v-for="index in 6"
          :key="index"
          class="h-28 animate-pulse rounded-2xl border border-theme-800 bg-theme-950/40"
        />
      </div>

      <div
        v-else-if="!items.length"
        class="flex flex-col items-center px-6 py-20 text-center"
      >
        <span class="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-500/10 text-accent-fg">
          <Icon
            icon="lucide:app-window"
            class="h-7 w-7"
          />
        </span>
        <h2 class="text-base font-medium text-theme-100">
          {{ searchQuery || typeFilter !== 'all' ? 'No matching artifacts' : 'No artifacts yet' }}
        </h2>
        <p class="mt-1 max-w-sm text-sm text-ink-muted">
          Ask for something like “build a unit converter” or “chart these numbers” in a chat, and it appears here.
        </p>
      </div>

      <ul
        v-else
        class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3"
      >
        <li
          v-for="item in items"
          :key="item.id"
          class="group relative flex min-w-0 gap-3 rounded-2xl border border-theme-800 bg-theme-950/40 p-4 transition hover:border-theme-600 hover:bg-theme-900/60"
        >
          <span class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-500/10 text-accent-fg">
            <Icon
              :icon="ARTIFACT_TYPE_META[item.type].icon"
              class="h-5 w-5"
            />
          </span>
          <div class="min-w-0 flex-1">
            <button
              type="button"
              class="block max-w-full truncate text-left text-sm font-medium text-theme-100 after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent-500/60"
              :title="item.title"
              @click="openArtifact(item)"
            >
              {{ item.title }}
            </button>
            <p class="mt-0.5 truncate text-xs text-ink-muted">
              {{ ARTIFACT_TYPE_META[item.type].label }}<template v-if="item.currentVersion > 1">
                · {{ item.currentVersion }} versions
              </template>
            </p>
            <p class="mt-2 truncate text-[11px] text-ink-faint">
              {{ item.conversationTitle || 'Chat deleted' }} · {{ formatDate(item.updatedAt) }}
            </p>
          </div>
          <div class="relative z-10 flex shrink-0 flex-col gap-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
            <RouterLink
              v-if="item.conversationId"
              :to="{ name: 'conversation', params: { conversationId: item.conversationId } }"
              class="flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted hover:bg-theme-800 hover:text-theme-100"
              title="Open chat"
              :aria-label="`Open the chat of ${item.title}`"
            >
              <Icon
                icon="lucide:message-circle"
                class="h-4 w-4"
              />
            </RouterLink>
            <button
              type="button"
              class="flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted hover:bg-red-500/10 hover:text-red-500"
              title="Delete"
              :aria-label="`Delete ${item.title}`"
              @click="deleteArtifact(item)"
            >
              <Icon
                icon="lucide:trash-2"
                class="h-4 w-4"
              />
            </button>
          </div>
        </li>
      </ul>

      <div
        v-if="hasMore && !loading"
        class="mt-6 flex justify-center"
      >
        <button
          type="button"
          class="rounded-lg border border-theme-700 px-4 py-2 text-sm text-theme-200 hover:border-theme-600"
          :disabled="loadingMore"
          @click="load(false)"
        >
          {{ loadingMore ? 'Loading…' : 'Load more' }}
        </button>
      </div>
    </div>
  </div>
</template>
