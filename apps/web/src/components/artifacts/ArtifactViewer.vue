<script setup lang="ts">
/* eslint-disable vue/no-v-html -- renderMarkdown sanitizes the highlighted source. */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import type { ArtifactDetail, ArtifactVersionContent } from '@shared/types'
import { api } from '../../api/client'
import { useArtifactsStore } from '../../stores/artifacts.store'
import { handleMarkdownClick, renderMarkdown } from '../../utils/markdown'
import CustomSelect from '../shared/CustomSelect.vue'
import type { SelectOptionGroup } from '../shared/CustomSelect.vue'
import ArtifactFrame from './ArtifactFrame.vue'
import ArtifactNativeView from './ArtifactNativeView.vue'
import { ARTIFACT_TYPE_META, codeFence, rendersInFrame } from './artifact-meta'

const props = defineProps<{
  artifactId: string
  /** Shown version; null follows the latest. */
  version: number | null
  /** Offer "Fix with AI" for runtime errors (only beside a chat). */
  canFix?: boolean
  closable?: boolean
}>()

const emit = defineEmits<{
  'update:version': [version: number | null]
  close: []
  fix: [text: string]
}>()

const store = useArtifactsStore()
const detail = ref<ArtifactDetail | null>(null)
const content = ref<ArtifactVersionContent | null>(null)
const loadError = ref<string | null>(null)
const runtimeError = ref<{ message: string; detail: string } | null>(null)
const reloadKey = ref(0)
const fullscreen = ref(false)
const renaming = ref(false)
const titleDraft = ref('')
const titleInput = ref<HTMLInputElement | null>(null)
const copied = ref(false)

const shownVersion = computed(() => props.version ?? detail.value?.currentVersion ?? null)
const meta = computed(() => detail.value ? ARTIFACT_TYPE_META[detail.value.type] : null)
const title = computed(() => content.value?.title ?? detail.value?.title ?? 'Artifact')
const isLatest = computed(() => !detail.value || shownVersion.value === detail.value.currentVersion)

const versionGroups = computed<SelectOptionGroup[]>(() => [{
  options: [...(detail.value?.versions ?? [])].reverse().map((entry) => ({
    value: String(entry.version),
    label: `Version ${entry.version}`,
    tag: entry.version === detail.value?.currentVersion ? 'latest' : undefined,
    tooltip: new Date(entry.createdAt).toLocaleString(),
  })),
}])

/** Markdown and Mermaid render without the frame. */
const nativeType = computed(() => content.value?.type === 'mermaid' ? 'mermaid' : 'markdown')

const highlighted = computed(() => content.value && meta.value
  ? renderMarkdown(codeFence(content.value.content, meta.value.codeLanguage))
  : '')

async function loadDetail(force = false): Promise<void> {
  try {
    detail.value = await store.loadDetail(props.artifactId, force)
    loadError.value = null
  } catch {
    detail.value = null
    loadError.value = 'This artifact no longer exists.'
  }
}

async function loadContent(): Promise<void> {
  const version = shownVersion.value
  if (!version) return
  const cached = store.cachedVersion(props.artifactId, version)
  if (cached) {
    content.value = cached
    return
  }
  try {
    content.value = await store.loadVersion(props.artifactId, version)
  } catch {
    loadError.value = `Version ${version} could not be loaded.`
  }
}

watch(() => props.artifactId, async () => {
  detail.value = null
  content.value = null
  runtimeError.value = null
  renaming.value = false
  await loadDetail()
}, { immediate: true })

watch(shownVersion, () => {
  runtimeError.value = null
  void loadContent()
}, { immediate: true })

// A tool changed an artifact: refresh the version list so a new version shows.
watch(() => store.revision, () => { void loadDetail(true) })

function selectVersion(value: string): void {
  const version = Number(value)
  emit('update:version', version === detail.value?.currentVersion ? null : version)
}

function reload(): void {
  runtimeError.value = null
  reloadKey.value++
}

function onFrameError(message: string, errorDetail: string): void {
  // Keep the first error: later ones are usually its consequences.
  if (!runtimeError.value) runtimeError.value = { message, detail: errorDetail }
}

function fixWithAi(): void {
  if (!runtimeError.value || !shownVersion.value) return
  const { message, detail: errorDetail } = runtimeError.value
  emit('fix', [
    `The artifact "${title.value}" (id ${props.artifactId}, version ${shownVersion.value}) shows this error:`,
    '',
    message,
    ...(errorDetail && errorDetail !== message ? ['', errorDetail.split('\n').slice(0, 8).join('\n')] : []),
    '',
    'Please fix it.',
  ].join('\n'))
}

async function startRename(): Promise<void> {
  titleDraft.value = detail.value?.title ?? title.value
  renaming.value = true
  await nextTick()
  titleInput.value?.select()
}

async function commitRename(): Promise<void> {
  if (!renaming.value) return
  renaming.value = false
  const next = titleDraft.value.trim()
  if (!next || next === detail.value?.title) return
  await store.rename(props.artifactId, next)
  await loadDetail(true)
}

async function copySource(): Promise<void> {
  if (!content.value) return
  try {
    await navigator.clipboard.writeText(content.value.content)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  } catch {
    /* clipboard unavailable */
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && fullscreen.value) {
    event.stopPropagation()
    fullscreen.value = false
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true))

const iconButton = 'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-theme-700/60 hover:text-theme-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/60'
</script>

<template>
  <section
    class="flex min-h-0 min-w-0 flex-col bg-theme-900"
    :class="fullscreen ? 'absolute inset-0 z-50' : 'h-full'"
    :aria-label="`Artifact: ${title}`"
  >
    <header class="flex min-w-0 items-center gap-2 border-b border-theme-700/60 px-3 py-2">
      <span
        class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-500/10 text-accent-fg"
        :title="meta?.label"
      >
        <Icon
          :icon="meta?.icon ?? 'lucide:app-window'"
          class="h-4 w-4"
        />
      </span>
      <div class="min-w-0 flex-1">
        <input
          v-if="renaming"
          ref="titleInput"
          v-model="titleDraft"
          class="w-full rounded-md border border-theme-600 bg-theme-800 px-2 py-1 text-sm text-theme-100 focus:border-accent-500 focus:outline-none"
          aria-label="Artifact title"
          maxlength="120"
          @keydown.enter.prevent="commitRename"
          @keydown.esc.stop.prevent="renaming = false"
          @blur="commitRename"
        >
        <button
          v-else
          type="button"
          class="block max-w-full truncate rounded text-left text-sm font-medium text-theme-100 hover:text-accent-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/60"
          :title="`${title} (rename)`"
          @click="startRename"
        >
          {{ title }}
        </button>
        <p class="truncate text-[11px] text-ink-muted">
          {{ meta?.label }}<template v-if="detail?.conversationTitle">
            · {{ detail.conversationTitle }}
          </template>
        </p>
      </div>

      <!-- The select fills its container, so the wrapper sets its width. -->
      <div
        v-if="detail && detail.versions.length > 1"
        class="w-24 shrink-0"
      >
        <CustomSelect
          :model-value="String(shownVersion ?? '')"
          :groups="versionGroups"
          size="sm"
          dropdown-width="min-w-40"
          align="right"
          :show-selected-tag="false"
          :selected-label="`v${shownVersion}`"
          @update:model-value="selectVersion"
        />
      </div>
      <span
        v-else-if="shownVersion"
        class="shrink-0 rounded-md bg-theme-800 px-2 py-1 text-[11px] text-ink-muted"
      >v{{ shownVersion }}</span>
    </header>

    <div class="flex items-center gap-1 border-b border-theme-700/40 px-3 py-1.5">
      <div
        class="flex rounded-lg bg-theme-800/70 p-0.5"
        role="tablist"
        aria-label="Artifact view"
      >
        <button
          v-for="option in (['preview', 'code'] as const)"
          :key="option"
          type="button"
          role="tab"
          :aria-selected="store.tab === option"
          class="rounded-md px-3 py-1 text-xs font-medium capitalize transition-colors"
          :class="store.tab === option ? 'bg-theme-700 text-theme-100 shadow-sm' : 'text-ink-muted hover:text-theme-200'"
          @click="store.tab = option"
        >
          {{ option }}
        </button>
      </div>
      <span
        v-if="!isLatest"
        class="ml-2 truncate text-[11px] text-amber-600 dark:text-amber-300"
      >Earlier version</span>
      <div class="ml-auto flex items-center">
        <button
          v-if="content && rendersInFrame(content.type) && store.tab === 'preview'"
          type="button"
          :class="iconButton"
          title="Reload"
          aria-label="Reload preview"
          @click="reload"
        >
          <Icon
            icon="lucide:rotate-cw"
            class="h-4 w-4"
          />
        </button>
        <button
          type="button"
          :class="iconButton"
          :title="copied ? 'Copied' : 'Copy source'"
          :aria-label="copied ? 'Copied' : 'Copy source'"
          :disabled="!content"
          @click="copySource"
        >
          <Icon
            :icon="copied ? 'lucide:check' : 'lucide:copy'"
            class="h-4 w-4"
          />
        </button>
        <a
          v-if="shownVersion"
          :href="api.artifacts.exportUrl(artifactId, shownVersion)"
          :class="iconButton"
          title="Download as a standalone page"
          aria-label="Download as a standalone page"
          download
        >
          <Icon
            icon="lucide:download"
            class="h-4 w-4"
          />
        </a>
        <a
          v-if="shownVersion"
          :href="api.artifacts.exportUrl(artifactId, shownVersion, 'source')"
          :class="iconButton"
          title="Download source"
          aria-label="Download source"
          download
        >
          <Icon
            icon="lucide:file-code"
            class="h-4 w-4"
          />
        </a>
        <button
          type="button"
          :class="iconButton"
          :title="fullscreen ? 'Exit full screen' : 'Full screen'"
          :aria-label="fullscreen ? 'Exit full screen' : 'Full screen'"
          @click="fullscreen = !fullscreen"
        >
          <Icon
            :icon="fullscreen ? 'lucide:minimize-2' : 'lucide:maximize-2'"
            class="h-4 w-4"
          />
        </button>
        <button
          v-if="closable"
          type="button"
          :class="iconButton"
          title="Close"
          aria-label="Close artifact"
          @click="emit('close')"
        >
          <Icon
            icon="lucide:x"
            class="h-4 w-4"
          />
        </button>
      </div>
    </div>

    <div
      v-if="runtimeError && store.tab === 'preview'"
      class="flex items-start gap-3 border-b border-red-300/40 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-500/20 dark:bg-red-950/30 dark:text-red-200"
      role="alert"
    >
      <Icon
        icon="lucide:triangle-alert"
        class="mt-0.5 h-4 w-4 shrink-0"
      />
      <p class="min-w-0 flex-1 break-words">
        <span class="font-medium">The artifact reported an error:</span> {{ runtimeError.message }}
      </p>
      <button
        v-if="canFix"
        type="button"
        class="shrink-0 rounded-md bg-red-600 px-2 py-1 font-medium text-white hover:bg-red-500"
        @click="fixWithAi"
      >
        Fix with AI
      </button>
      <button
        type="button"
        class="shrink-0 rounded p-0.5 hover:bg-red-500/10"
        aria-label="Dismiss error"
        @click="runtimeError = null"
      >
        <Icon
          icon="lucide:x"
          class="h-3.5 w-3.5"
        />
      </button>
    </div>

    <div class="relative min-h-0 flex-1">
      <div
        v-if="loadError"
        class="flex h-full items-center justify-center p-6 text-sm text-ink-muted"
      >
        {{ loadError }}
      </div>
      <template v-else-if="content && shownVersion">
        <template v-if="store.tab === 'preview'">
          <ArtifactFrame
            v-if="rendersInFrame(content.type)"
            :artifact-id="artifactId"
            :version="shownVersion"
            :reload-key="reloadKey"
            @error="onFrameError"
          />
          <ArtifactNativeView
            v-else
            :type="nativeType"
            :content="content.content"
          />
        </template>
        <div
          v-else
          class="artifact-code msg-markdown h-full overflow-auto p-3 text-[12px]"
          @click="handleMarkdownClick"
          v-html="highlighted"
        />
      </template>
      <div
        v-else
        class="flex h-full items-center justify-center"
      >
        <Icon
          icon="svg-spinners:ring-resize"
          class="h-5 w-5 text-ink-muted"
        />
      </div>
    </div>
  </section>
</template>

<style scoped>
.artifact-code :deep(.code-block-wrapper) {
  margin: 0;
}

.artifact-code :deep(pre) {
  overflow: visible;
}
</style>
