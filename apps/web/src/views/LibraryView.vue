<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { Icon } from '@iconify/vue'
import { useRoute, useRouter } from 'vue-router'
import type { ArtifactType } from '@shared/types'
import { api } from '../api/client'
import { ARTIFACT_TYPE_META } from '../components/artifacts/artifact-meta'
import CreateArtifactTiles from '../components/library/CreateArtifactTiles.vue'
import LibraryCards from '../components/library/LibraryCards.vue'
import { LIBRARY_SECTIONS, cardFromEntry, cardFromUpload, type LibraryCard, type LibrarySection } from '../components/library/library-items'
import BaseButton from '../components/shared/BaseButton.vue'
import IconButton from '../components/shared/IconButton.vue'
import LibraryPreviewModal from '../components/shared/LibraryPreviewModal.vue'
import PageHeader from '../components/shared/PageHeader.vue'
import SelectionBar from '../components/shared/SelectionBar.vue'
import TabBar, { type TabDef } from '../components/shared/TabBar.vue'
import TextField from '../components/shared/TextField.vue'
import { askConfirm } from '../composables/useConfirm'
import { useSelection } from '../composables/useSelection'
import { nameList } from '../utils/selection'
import { useArtifactsStore } from '../stores/artifacts.store'
import { useProjectsStore } from '../stores/projects.store'
import { SK_LIBRARY_LAYOUT } from '../utils/storage-keys'

const PAGE_SIZE = 60
/** The most one request may return, so a refresh can cover what is already shown. */
const MAX_PAGE_SIZE = 100

const route = useRoute()
const router = useRouter()
const artifacts = useArtifactsStore()
const projects = useProjectsStore()
void projects.ensureLoaded().catch(() => undefined)

// The tab, artifact type and project live in the URL, so links and Back work.
const section = computed(() => LIBRARY_SECTIONS.find((candidate) => candidate.id === (route.params.section || '')) ?? LIBRARY_SECTIONS[0])
const artifactType = computed(() => {
  const type = route.query.type
  return section.value.kind === 'artifact' && typeof type === 'string' && type in ARTIFACT_TYPE_META ? type as ArtifactType : null
})
const projectId = computed(() => typeof route.query.project === 'string' ? route.query.project : null)
const project = computed(() => projects.get(projectId.value) ?? null)

const cards = ref<LibraryCard[]>([])
const total = ref(0)
const loading = ref(true)
const loadingMore = ref(false)
const error = ref<string | null>(null)
const searchQuery = ref('')
const layout = useLocalStorage<'grid' | 'list'>(SK_LIBRARY_LAYOUT, 'grid')
const preview = ref<LibraryCard | null>(null)
let requestId = 0

const tabs: TabDef<LibrarySection['id']>[] = LIBRARY_SECTIONS.map(({ id, label, icon }) => ({ value: id, label, icon }))
const typeFilters = [
  { type: null, label: 'All types', icon: 'lucide:shapes' },
  ...(Object.entries(ARTIFACT_TYPE_META) as [ArtifactType, (typeof ARTIFACT_TYPE_META)[ArtifactType]][])
    .map(([type, meta]) => ({ type, label: meta.plural, icon: meta.icon })),
]
const hasMore = computed(() => cards.value.length < total.value)
const isFiltered = computed(() => Boolean(searchQuery.value.trim()) || artifactType.value !== null)
const showsCreate = computed(() => !searchQuery.value && (section.value.kind === 'all' || section.value.kind === 'artifact'))

function projectQuery(): Record<string, string> {
  return projectId.value ? { project: projectId.value } : {}
}

function selectSection(id: LibrarySection['id']): void {
  void router.push({ name: 'library', params: { section: id }, query: projectQuery() })
}

function selectType(type: ArtifactType | null): void {
  void router.replace({ name: 'library', params: { section: 'artifacts' }, query: { ...projectQuery(), ...(type ? { type } : {}) } })
}

async function fetchCards(limit: number, offset: number): Promise<{ items: LibraryCard[]; total: number }> {
  const search = searchQuery.value
  const inProject = projectId.value ?? undefined
  if (section.value.kind === null) {
    const response = await api.chat.listUploads(limit, offset, search, inProject)
    return { items: response.items.map(cardFromUpload), total: response.total }
  }
  const response = await api.library.list({
    kind: section.value.kind, artifactType: artifactType.value ?? undefined, projectId: inProject, search, limit, offset,
  })
  return { items: response.items.map(cardFromEntry), total: response.total }
}

/** `reset` starts over, `more` adds a page, `refresh` quietly updates what is shown. */
async function load(mode: 'reset' | 'more' | 'refresh'): Promise<void> {
  if (mode === 'more' && (loading.value || loadingMore.value || !hasMore.value)) return
  const shown = cards.value.length
  // A long list is left alone rather than cut back under the reader.
  if (mode === 'refresh' && (loading.value || loadingMore.value || shown > MAX_PAGE_SIZE)) return
  const id = ++requestId
  if (mode === 'reset') loading.value = true
  if (mode === 'more') loadingMore.value = true
  try {
    const response = await fetchCards(mode === 'refresh' ? Math.max(PAGE_SIZE, shown) : PAGE_SIZE, mode === 'more' ? shown : 0)
    if (id !== requestId) return
    // An entry added meanwhile moves the pages, so one may come twice.
    const known = new Set(mode === 'more' ? cards.value.map((card) => card.key) : [])
    cards.value = mode === 'more' ? [...cards.value, ...response.items.filter((card) => !known.has(card.key))] : response.items
    total.value = response.total
    error.value = null
  } catch {
    if (id === requestId && mode !== 'refresh') error.value = 'The Library could not be loaded.'
  } finally {
    if (id === requestId) {
      loading.value = false
      loadingMore.value = false
    }
  }
}

function handleScroll(event: Event): void {
  const element = event.currentTarget as HTMLElement
  if (!error.value && element.scrollHeight - element.scrollTop - element.clientHeight < 500) void load('more')
}

const selection = useSelection(() => cards.value.map((card) => card.key))
const selectedCards = computed(() => cards.value.filter((card) => selection.isSelected(card.key)))
const selectedFiles = computed(() => selectedCards.value.filter((card) => card.media))
const selectedArtifacts = computed(() => selectedCards.value.filter((card) => card.artifact))

watch([section, artifactType, projectId], () => {
  preview.value = null
  selection.clear()
  void load('reset')
}, { immediate: true })

let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(searchQuery, () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => void load('reset'), 250)
})

// Uploads report their progress, and a chat that finishes may have made something new.
let uploadTimer: ReturnType<typeof setTimeout> | undefined
watch(cards, (shown) => {
  clearTimeout(uploadTimer)
  if (shown.some((card) => card.status === 'processing')) uploadTimer = setTimeout(() => void load('refresh'), 1_500)
})
watch(() => artifacts.revision, () => void load('refresh'))
const stopChatEvents = api.chat.onEvent((event) => {
  if (event.type === 'stream-end' && event.scope === 'main') void load('refresh')
})
onUnmounted(() => {
  clearTimeout(searchTimer)
  clearTimeout(uploadTimer)
  stopChatEvents()
})

function openCard(card: LibraryCard): void {
  if (card.artifact) void router.push({ name: 'artifact-detail', params: { id: card.artifact.id } })
  else preview.value = card
}

async function removeArtifact(card: LibraryCard): Promise<void> {
  if (!card.artifact) return
  await artifacts.remove(card.artifact.id)
  // A long list is not reloaded, so the card goes here.
  if (cards.value.some((item) => item.key === card.key)) {
    cards.value = cards.value.filter((item) => item.key !== card.key)
    total.value--
  }
  selection.remove(card.key)
}

function deleteArtifacts(targets: LibraryCard[]): void {
  const single = targets.length === 1
  void askConfirm({
    title: single ? `Delete “${targets[0].title}”?` : `Delete ${targets.length} artifacts?`,
    message: `${single ? 'The artifact and all its versions are' : 'The artifacts and all their versions are'} deleted. This cannot be undone.`,
    detail: single ? undefined : nameList(targets.map((card) => card.title)),
    confirmLabel: single ? 'Delete artifact' : 'Delete artifacts',
    tone: 'danger',
    action: async () => {
      // After a failure, trying again goes on with what is left.
      for (const card of targets) if (cards.value.some((item) => item.key === card.key)) await removeArtifact(card)
    },
  })
}

async function downloadSelected(): Promise<void> {
  for (const { media } of selectedFiles.value) {
    if (!media) continue
    const link = document.createElement('a')
    link.href = media.href
    link.download = media.label
    link.click()
    // Browsers drop downloads that start in the same moment.
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}
</script>

<template>
  <div
    class="h-full overflow-y-auto"
    @scroll="handleScroll"
  >
    <PageHeader
      title="Library"
      :description="section.description"
    >
      <template #actions>
        <TextField
          v-model="searchQuery"
          type="search"
          placeholder="Search names or chats"
          aria-label="Search the Library"
          class="flex-1 sm:w-72 sm:flex-initial"
        />
        <IconButton
          :icon="layout === 'grid' ? 'lucide:list' : 'lucide:layout-grid'"
          :label="layout === 'grid' ? 'Show as list' : 'Show as grid'"
          variant="outline"
          size="lg"
          @click="layout = layout === 'grid' ? 'list' : 'grid'"
        />
      </template>
      <template #tabs>
        <TabBar
          :model-value="section.id"
          :tabs="tabs"
          @update:model-value="selectSection"
        />
      </template>
    </PageHeader>

    <div class="isolate mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <RouterLink
        v-if="projectId"
        :to="{ name: 'library', params: { section: section.id } }"
        class="inline-flex items-center gap-1.5 rounded-full border border-accent-500/50 bg-accent-500/15 px-3 py-1.5 text-xs font-medium text-accent-fg"
        :aria-label="`Show the whole Library, not only ${project?.name ?? 'this project'}`"
      >
        <Icon
          icon="lucide:folder-kanban"
          class="h-3.5 w-3.5"
        />
        {{ project?.name ?? 'Project' }}
        <Icon
          icon="lucide:x"
          class="h-3 w-3"
        />
      </RouterLink>

      <CreateArtifactTiles
        v-if="showsCreate"
        :project="project"
      />

      <div
        v-if="section.kind === 'artifact'"
        class="flex gap-2 overflow-x-auto pb-1"
        role="group"
        aria-label="Artifact type"
      >
        <button
          v-for="filter in typeFilters"
          :key="filter.label"
          type="button"
          class="library-filter-button inline-flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition"
          :aria-pressed="artifactType === filter.type"
          :class="artifactType === filter.type
            ? 'border-accent-500/50 bg-accent-500/15 text-accent-fg'
            : 'border-theme-700 bg-theme-950/50 text-ink-secondary hover:border-theme-600 hover:text-theme-200'"
          @click="selectType(filter.type)"
        >
          <Icon
            :icon="filter.icon"
            class="h-3.5 w-3.5"
          />
          {{ filter.label }}
        </button>
      </div>

      <div
        v-if="error"
        class="flex flex-col items-center px-6 py-16 text-center"
        role="alert"
      >
        <Icon
          icon="lucide:triangle-alert"
          class="mb-3 h-8 w-8 text-status-danger"
        />
        <p class="text-sm text-theme-200">
          {{ error }}
        </p>
        <BaseButton
          class="mt-4"
          @click="load('reset')"
        >
          Try again
        </BaseButton>
      </div>

      <div
        v-else-if="loading"
        :class="layout === 'grid' ? 'grid grid-cols-1 gap-x-5 gap-y-7 sm:grid-cols-2 lg:grid-cols-3' : 'space-y-2'"
        aria-busy="true"
      >
        <div
          v-for="index in 6"
          :key="index"
          class="animate-pulse rounded-2xl bg-theme-900/50"
          :class="layout === 'grid' ? 'aspect-[16/11]' : 'h-16'"
        />
      </div>

      <div
        v-else-if="!cards.length"
        class="flex flex-col items-center px-6 py-16 text-center"
      >
        <span class="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-500/10 text-accent-fg">
          <Icon
            :icon="isFiltered ? 'lucide:search-x' : section.icon"
            class="h-7 w-7"
          />
        </span>
        <h2 class="text-base font-medium text-theme-100">
          {{ isFiltered ? 'Nothing matches' : 'Nothing here yet' }}
        </h2>
        <p class="mt-1 max-w-sm text-sm text-ink-muted">
          {{ isFiltered ? 'Try another search, tab or type.' : section.empty }}
        </p>
      </div>

      <template v-else>
        <LibraryCards
          :cards="cards"
          :layout="layout"
          :is-selected="selection.isSelected"
          @open="openCard"
          @delete="deleteArtifacts([$event])"
          @toggle="(card, range) => selection.toggle(card.key, range)"
        />
        <div
          v-if="hasMore"
          class="flex justify-center pt-2"
        >
          <BaseButton
            :loading="loadingMore"
            @click="load('more')"
          >
            Load more
          </BaseButton>
        </div>
        <SelectionBar
          :count="selectedCards.length"
          :total="cards.length"
          @select-all="selection.selectAll"
          @clear="selection.clear"
        >
          <BaseButton
            v-if="selectedFiles.length"
            variant="ghost"
            size="sm"
            icon="lucide:download"
            class="shrink-0"
            @click="downloadSelected"
          >
            Download {{ selectedFiles.length }} file{{ selectedFiles.length === 1 ? '' : 's' }}
          </BaseButton>
          <BaseButton
            v-if="selectedArtifacts.length"
            variant="danger-soft"
            size="sm"
            icon="lucide:trash-2"
            class="shrink-0"
            @click="deleteArtifacts(selectedArtifacts)"
          >
            Delete {{ selectedArtifacts.length }} artifact{{ selectedArtifacts.length === 1 ? '' : 's' }}
          </BaseButton>
        </SelectionBar>
      </template>
    </div>

    <LibraryPreviewModal
      :item="preview?.media ?? null"
      :title="preview?.title"
      :created-at="preview?.updatedAt"
      :agent-name="preview?.agentName"
      :conversation-title="preview?.conversationTitle"
      :conversation-id="preview?.conversationId"
      @close="preview = null"
    />
  </div>
</template>
