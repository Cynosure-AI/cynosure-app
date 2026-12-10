<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import { useLocalStorage } from '@vueuse/core'
import { useRoute, useRouter } from 'vue-router'
import type { ArtifactSummary, ArtifactType } from '@shared/types'
import { api } from '../api/client'
import { useArtifactsStore } from '../stores/artifacts.store'
import { useProjectsStore } from '../stores/projects.store'
import { useProjectChat } from '../composables/useProjectChat'
import { ARTIFACT_TYPE_META } from '../components/artifacts/artifact-meta'
import ArtifactThumbnail from '../components/artifacts/ArtifactThumbnail.vue'
import TabBar, { type TabDef } from '../components/shared/TabBar.vue'
import { formatRelativeTime } from '../utils/project-format'
import { SK_ARTIFACT_GALLERY_VIEW } from '../utils/storage-keys'

const PAGE_SIZE = 60

const route = useRoute()
const router = useRouter()
const store = useArtifactsStore()
const projects = useProjectsStore()
const { startProjectChat, startDraftChat } = useProjectChat()
void projects.ensureLoaded().catch(() => undefined)

/** Set when opened from a project: only that project's artifacts. */
const projectId = computed(() => typeof route.query.project === 'string' ? route.query.project : null)
const project = computed(() => projects.get(projectId.value) ?? null)
const projectName = computed(() => project.value?.name ?? 'Project')
const items = ref<ArtifactSummary[]>([])
const total = ref(0)
const loading = ref(true)
const loadingMore = ref(false)
const error = ref<string | null>(null)
const searchQuery = ref('')
const searchOpen = ref(false)
const searchInput = ref<HTMLInputElement | null>(null)
const typeFilter = ref<ArtifactType | 'all'>('all')
const viewMode = useLocalStorage<'grid' | 'list'>(SK_ARTIFACT_GALLERY_VIEW, 'grid')
const startingType = ref<ArtifactType | null>(null)
let searchTimer: ReturnType<typeof setTimeout> | undefined
let requestId = 0

const typeEntries = Object.entries(ARTIFACT_TYPE_META) as [ArtifactType, (typeof ARTIFACT_TYPE_META)[ArtifactType]][]

const tabs: TabDef<ArtifactType | 'all'>[] = [
  { value: 'all', label: 'All', icon: 'lucide:shapes' },
  ...typeEntries.map(([value, meta]) => ({ value, label: meta.plural, icon: meta.icon })),
]
const hasMore = computed(() => items.value.length < total.value)
const isFiltered = computed(() => Boolean(searchQuery.value.trim()) || typeFilter.value !== 'all')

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

async function openSearch(): Promise<void> {
  searchOpen.value = true
  await nextTick()
  searchInput.value?.focus()
}

function closeSearchIfEmpty(): void {
  if (!searchQuery.value) searchOpen.value = false
}

function clearSearch(): void {
  searchQuery.value = ''
  searchOpen.value = false
}

function openArtifact(item: ArtifactSummary): void {
  void router.push({ name: 'artifact-detail', params: { id: item.id } })
}

async function deleteArtifact(item: ArtifactSummary): Promise<void> {
  if (!window.confirm(`Delete "${item.title}" and all its versions? This cannot be undone.`)) return
  await store.remove(item.id)
}

/** Artifacts are made in chats: open one with a request for this type, ready to finish and send. */
async function startArtifact(type: ArtifactType): Promise<void> {
  if (startingType.value) return
  startingType.value = type
  const draft = ARTIFACT_TYPE_META[type].starter
  try {
    if (project.value) await startProjectChat(project.value, { draft })
    else await startDraftChat(draft)
  } finally {
    startingType.value = null
  }
}

function metaLine(item: ArtifactSummary): string {
  const parts = [ARTIFACT_TYPE_META[item.type].label, formatRelativeTime(item.updatedAt)]
  if (item.currentVersion > 1) parts.push(`v${item.currentVersion}`)
  return parts.join(' · ')
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
</script>

<template>
  <div class="h-full overflow-y-auto">
    <header class="page-header z-10 border-b border-theme-800/60 bg-theme-950/95 pt-5 backdrop-blur-sm sm:sticky sm:top-0 md:pt-6">
      <div class="mx-auto flex max-w-7xl flex-col gap-4 px-4 sm:flex-row sm:items-start sm:justify-between sm:px-6 lg:px-8">
        <div class="min-w-0">
          <h1 class="text-2xl font-bold text-theme-100">
            Artifacts
          </h1>
          <p class="mt-1 text-sm leading-relaxed text-ink-muted">
            Apps, pages, diagrams and documents built in your chats.
          </p>
        </div>
        <div class="flex items-center gap-1">
          <label
            v-if="searchOpen || searchQuery"
            class="relative"
          >
            <span class="sr-only">Search artifacts</span>
            <Icon
              icon="lucide:search"
              class="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
            />
            <input
              ref="searchInput"
              v-model="searchQuery"
              type="search"
              placeholder="Search titles or chats"
              class="h-9 w-56 rounded-lg border border-theme-700 bg-theme-950/70 pl-8 pr-8 text-sm text-theme-200 outline-none transition placeholder:text-ink-faint focus:border-accent-500/60 focus:ring-2 focus:ring-accent-500/10 sm:w-72"
              @blur="closeSearchIfEmpty"
              @keydown.esc="clearSearch"
            >
            <button
              v-if="searchQuery"
              type="button"
              class="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-ink-muted hover:text-theme-200"
              aria-label="Clear search"
              @mousedown.prevent
              @click="clearSearch"
            >
              <Icon
                icon="lucide:x"
                class="h-3.5 w-3.5"
              />
            </button>
          </label>
          <button
            v-else
            type="button"
            class="gallery-icon-button"
            title="Search"
            aria-label="Search artifacts"
            @click="openSearch"
          >
            <Icon
              icon="lucide:search"
              class="h-4.5 w-4.5"
            />
          </button>
          <button
            type="button"
            class="gallery-icon-button"
            :title="viewMode === 'grid' ? 'Show as list' : 'Show as grid'"
            :aria-label="viewMode === 'grid' ? 'Show as list' : 'Show as grid'"
            @click="viewMode = viewMode === 'grid' ? 'list' : 'grid'"
          >
            <Icon
              :icon="viewMode === 'grid' ? 'lucide:list' : 'lucide:layout-grid'"
              class="h-4.5 w-4.5"
            />
          </button>
        </div>
      </div>

      <TabBar
        v-model="typeFilter"
        :tabs="tabs"
        class="mx-auto mt-4 max-w-7xl px-4 sm:px-6 lg:px-8"
      />
    </header>

    <div class="isolate mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <RouterLink
        v-if="projectId"
        :to="{ name: 'artifacts' }"
        class="mb-6 inline-flex items-center gap-1.5 rounded-full border border-accent-500/50 bg-accent-500/15 px-3 py-1.5 text-xs font-medium text-accent-fg"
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

      <section
        v-if="!searchQuery"
        aria-labelledby="artifact-create-heading"
      >
        <h2
          id="artifact-create-heading"
          class="mb-2.5 text-xs font-medium text-ink-muted"
        >
          Create something new{{ project ? ` in ${projectName}` : '' }}
        </h2>
        <div class="flex gap-3 overflow-x-auto pb-1">
          <button
            v-for="[type, meta] in typeEntries"
            :key="type"
            type="button"
            class="create-tile group shrink-0 text-left focus-visible:outline-none"
            :style="{ '--type-color': meta.color }"
            :disabled="startingType !== null"
            :aria-label="`New ${meta.label.toLowerCase()}: opens a chat with a request to finish`"
            @click="startArtifact(type)"
          >
            <span class="create-tile-face relative flex h-20 w-32 items-center justify-center overflow-hidden rounded-xl transition sm:w-36">
              <Icon
                :icon="meta.icon"
                class="create-tile-watermark pointer-events-none absolute -right-3 -bottom-4 h-16 w-16"
              />
              <Icon
                :icon="startingType === type ? 'svg-spinners:ring-resize' : meta.icon"
                class="relative h-8 w-8 text-(--type-color) transition-transform group-hover:scale-110"
              />
            </span>
            <span class="mt-1.5 block text-sm font-medium text-theme-200 group-hover:text-theme-100">
              {{ meta.label }}
            </span>
          </button>
        </div>
      </section>

      <div class="mt-8">
        <p
          v-if="error"
          class="rounded-xl border border-red-300/40 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-500/20 dark:bg-red-950/30 dark:text-red-200"
          role="alert"
        >
          {{ error }}
        </p>

        <div
          v-else-if="loading"
          :class="viewMode === 'grid' ? 'grid grid-cols-1 gap-x-5 gap-y-7 sm:grid-cols-2 lg:grid-cols-3' : 'space-y-2'"
        >
          <div
            v-for="index in 6"
            :key="index"
            class="animate-pulse rounded-2xl bg-theme-900/50"
            :class="viewMode === 'grid' ? 'aspect-[16/11]' : 'h-16'"
          />
        </div>

        <div
          v-else-if="!items.length"
          class="flex flex-col items-center px-6 py-16 text-center"
        >
          <span class="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-500/10 text-accent-fg">
            <Icon
              icon="lucide:app-window"
              class="h-7 w-7"
            />
          </span>
          <h2 class="text-base font-medium text-theme-100">
            {{ isFiltered ? 'No matching artifacts' : 'No artifacts yet' }}
          </h2>
          <p class="mt-1 max-w-sm text-sm text-ink-muted">
            {{ isFiltered
              ? 'Try another search or type.'
              : 'Pick a type above, or ask for something like “build a unit converter” in any chat.' }}
          </p>
        </div>

        <ul
          v-else-if="viewMode === 'grid'"
          class="grid grid-cols-1 gap-x-5 gap-y-7 sm:grid-cols-2 lg:grid-cols-3"
        >
          <li
            v-for="item in items"
            :key="item.id"
            class="group relative min-w-0"
          >
            <div class="artifact-card-preview relative aspect-[16/10] overflow-hidden rounded-2xl border border-theme-800/80 bg-theme-900/50 transition group-hover:border-theme-600 group-focus-within:border-theme-600">
              <ArtifactThumbnail
                :artifact-id="item.id"
                :version="item.currentVersion"
                :type="item.type"
              />
            </div>
            <div class="mt-2.5 flex min-w-0 items-start gap-2 px-1">
              <div class="min-w-0 flex-1">
                <button
                  type="button"
                  class="block max-w-full truncate text-left text-sm font-medium text-theme-100 after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent-500/60"
                  :title="item.title"
                  @click="openArtifact(item)"
                >
                  {{ item.title }}
                </button>
                <p
                  class="mt-0.5 truncate text-xs text-ink-muted"
                  :title="`${item.conversationTitle || 'Chat deleted'} · ${formatDate(item.updatedAt)}`"
                >
                  {{ metaLine(item) }}
                </p>
              </div>
            </div>
            <div class="artifact-card-actions absolute right-2.5 top-2.5 z-10 flex gap-1 rounded-lg border border-theme-700/70 bg-theme-950/85 p-0.5 opacity-100 shadow-sm backdrop-blur transition sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
              <RouterLink
                v-if="item.conversationId"
                :to="{ name: 'conversation', params: { conversationId: item.conversationId } }"
                class="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:bg-theme-800 hover:text-theme-100"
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
                class="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:bg-red-500/10 hover:text-red-500"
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

        <ul
          v-else
          class="divide-y divide-theme-800/70 overflow-hidden rounded-2xl border border-theme-800/80"
        >
          <li
            v-for="item in items"
            :key="item.id"
            class="group relative flex min-w-0 items-center gap-3 px-3 py-2.5 transition hover:bg-theme-900/60"
          >
            <span
              class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
              :style="{ backgroundColor: `color-mix(in srgb, ${ARTIFACT_TYPE_META[item.type].color} 14%, transparent)`, color: ARTIFACT_TYPE_META[item.type].color }"
            >
              <Icon
                :icon="ARTIFACT_TYPE_META[item.type].icon"
                class="h-5 w-5"
              />
            </span>
            <div class="min-w-0 flex-1">
              <button
                type="button"
                class="block max-w-full truncate text-left text-sm font-medium text-theme-100 after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent-500/60"
                :title="item.title"
                @click="openArtifact(item)"
              >
                {{ item.title }}
              </button>
              <p class="mt-0.5 truncate text-xs text-ink-muted">
                {{ metaLine(item) }}
              </p>
            </div>
            <span class="hidden max-w-56 shrink truncate text-xs text-ink-faint md:block">
              {{ item.conversationTitle || 'Chat deleted' }}
            </span>
            <div class="relative z-10 flex shrink-0 gap-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
              <RouterLink
                v-if="item.conversationId"
                :to="{ name: 'conversation', params: { conversationId: item.conversationId } }"
                class="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:bg-theme-800 hover:text-theme-100"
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
                class="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:bg-red-500/10 hover:text-red-500"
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
          class="mt-8 flex justify-center"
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
  </div>
</template>

<style scoped>
.gallery-icon-button {
  display: flex;
  height: 2.25rem;
  width: 2.25rem;
  align-items: center;
  justify-content: center;
  border-radius: 0.5rem;
  color: var(--color-ink-muted);
  transition: background-color 150ms, color 150ms;
}

.gallery-icon-button:hover {
  background-color: color-mix(in srgb, var(--color-theme-800) 70%, transparent);
  color: var(--color-theme-100);
}

.create-tile-face {
  background:
    radial-gradient(110% 120% at 100% 100%, color-mix(in srgb, var(--type-color) 30%, transparent), transparent 65%),
    color-mix(in srgb, var(--type-color) 16%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--type-color) 28%, transparent);
}

.create-tile:hover .create-tile-face {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--type-color) 55%, transparent);
}

.create-tile:focus-visible .create-tile-face {
  box-shadow: 0 0 0 2px var(--type-color);
}

.create-tile:disabled {
  cursor: progress;
}

.create-tile-watermark {
  color: var(--type-color);
  opacity: 0.14;
}
</style>
