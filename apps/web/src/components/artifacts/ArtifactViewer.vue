<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import type { ArtifactDetail, ArtifactVersionContent } from '@shared/types'
import { api } from '../../api/client'
import { askConfirm } from '../../composables/useConfirm'
import { useArtifactsStore } from '../../stores/artifacts.store'
import SelectField from '../shared/SelectField.vue'
import BaseButton from '../shared/BaseButton.vue'
import IconButton from '../shared/IconButton.vue'
import SaveBar from '../shared/SaveBar.vue'
import type { SelectOption } from '../shared/select'
import ArtifactCodeEditor from './ArtifactCodeEditor.vue'
import ArtifactFrame from './ArtifactFrame.vue'
import ArtifactNativeView from './ArtifactNativeView.vue'
import { clearArtifactData, unsavedArtifacts } from './artifact-data'
import { ARTIFACT_TYPE_META, rendersInFrame } from './artifact-meta'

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
const clearingData = ref(false)

const shownVersion = computed(() => props.version ?? detail.value?.currentVersion ?? null)
const meta = computed(() => detail.value ? ARTIFACT_TYPE_META[detail.value.type] : null)
const title = computed(() => content.value?.title ?? detail.value?.title ?? 'Artifact')
const isLatest = computed(() => !detail.value || shownVersion.value === detail.value.currentVersion)

const versionOptions = computed<SelectOption<number>[]>(() =>
  [...(detail.value?.versions ?? [])].reverse().map((entry) => ({
    value: entry.version,
    label: `Version ${entry.version}`,
    tag: entry.version === detail.value?.currentVersion ? 'latest' : undefined,
    tooltip: new Date(entry.createdAt).toLocaleString(),
  })),
)

/** Markdown and Mermaid render without the frame. */
const nativeType = computed(() => content.value?.type === 'mermaid' ? 'mermaid' : 'markdown')

/** Unsaved edits to the shown version. */
const draft = computed(() => shownVersion.value ? store.draft(props.artifactId, shownVersion.value) : undefined)
const source = computed(() => draft.value ?? content.value?.content ?? '')
/** Another version with unsaved edits, for example because the assistant saved a new one meanwhile. */
const otherDraft = computed(() => store.draftVersions(props.artifactId).find((version) => version !== shownVersion.value))
const saving = ref(false)
const saveError = ref('')

const hasSavedData = computed(() => store.details[props.artifactId]?.hasSavedData ?? false)

async function loadDetail(force = false): Promise<void> {
  const id = props.artifactId
  try {
    const loaded = await store.loadDetail(id, force)
    if (id !== props.artifactId) return
    detail.value = loaded
    loadError.value = null
  } catch {
    if (id !== props.artifactId) return
    detail.value = null
    loadError.value = 'This artifact no longer exists.'
  }
}

async function loadContent(): Promise<void> {
  const id = props.artifactId
  const version = shownVersion.value
  if (!version) return
  // Another artifact or version may be selected while this one loads.
  const isCurrent = () => id === props.artifactId && version === shownVersion.value
  const cached = store.cachedVersion(id, version)
  if (cached) {
    content.value = cached
    return
  }
  try {
    const loaded = await store.loadVersion(id, version)
    if (isCurrent()) content.value = loaded
  } catch {
    if (isCurrent()) loadError.value = `Version ${version} could not be loaded.`
  }
}

watch(() => props.artifactId, async () => {
  detail.value = null
  content.value = null
  runtimeError.value = null
  renaming.value = false
  await loadDetail()
}, { immediate: true })

// Two artifacts can have the same version selected, so the number alone does not tell.
watch([() => props.artifactId, shownVersion], () => {
  runtimeError.value = null
  saveError.value = ''
  void loadContent()
}, { immediate: true })

// A tool changed an artifact: refresh the version list so a new version shows.
watch(() => store.revision, () => { void loadDetail(true) })

function selectVersion(version: number): void {
  emit('update:version', version === detail.value?.currentVersion ? null : version)
}

function editSource(text: string): void {
  if (!content.value) return
  saveError.value = ''
  store.setDraft(props.artifactId, content.value.version, text)
}

function discardDraft(): void {
  saveError.value = ''
  if (shownVersion.value) store.setDraft(props.artifactId, shownVersion.value, null)
}

function showOtherDraft(version: number): void {
  selectVersion(version)
  store.tab = 'code'
}

async function saveDraft(): Promise<void> {
  const id = props.artifactId
  const version = shownVersion.value
  if (!version || saving.value) return
  // Another artifact or version may be opened while this one is saved.
  const isCurrent = () => id === props.artifactId && version === shownVersion.value
  saving.value = true
  saveError.value = ''
  try {
    await store.saveDraft(id, version)
    if (!isCurrent()) return
    detail.value = store.details[id] ?? detail.value
    emit('update:version', null)
  } catch (error) {
    if (isCurrent()) saveError.value = error instanceof Error ? error.message : String(error)
  } finally {
    saving.value = false
  }
}

function reload(): void {
  runtimeError.value = null
  reloadKey.value++
}

async function clearSavedData(): Promise<void> {
  const id = props.artifactId
  await askConfirm({
    title: `Clear the saved data of “${title.value}”?`,
    message: 'Everything you entered in this artifact is deleted, for all its versions. The artifact itself stays.',
    confirmLabel: 'Clear data',
    tone: 'danger',
    icon: 'lucide:eraser',
    action: async () => {
      // Take the page away first, so it cannot save again meanwhile.
      clearingData.value = true
      try {
        await clearArtifactData(id)
        store.setHasSavedData(id, false)
        runtimeError.value = null
      } finally {
        clearingData.value = false
      }
    },
  })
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
    await navigator.clipboard.writeText(store.tab === 'code' ? source.value : content.value.content)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  } catch {
    /* clipboard unavailable */
  }
}

function onKeydown(event: KeyboardEvent): void {
  // A menu or dialog on top has already used this key press.
  if (event.key === 'Escape' && fullscreen.value && !event.defaultPrevented) {
    fullscreen.value = false
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

const iconButton = 'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-theme-700/60 hover:text-theme-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/60'
</script>

<template>
  <section
    class="flex min-h-0 min-w-0 flex-col bg-theme-900"
    :class="fullscreen ? 'absolute inset-0 z-cover' : 'h-full'"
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
          class="-my-0.5 block max-w-full truncate rounded py-0.5 text-left text-sm font-medium text-theme-100 hover:text-accent-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/60"
          :title="`${title} (rename)`"
          @click="startRename"
        >
          {{ title }}
        </button>
        <p class="truncate text-xs text-ink-muted">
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
        <SelectField
          :model-value="shownVersion ?? undefined"
          :options="versionOptions"
          :selected-label="`v${shownVersion}`"
          aria-label="Version"
          size="sm"
          panel-class="w-40"
          align="end"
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
        class="ml-2 truncate text-xs text-status-warning"
      >Earlier version</span>
      <span
        v-if="unsavedArtifacts.has(artifactId)"
        class="ml-2 truncate text-xs text-status-warning"
        role="status"
      >Latest changes not saved</span>
      <button
        v-if="otherDraft"
        type="button"
        class="ml-2 truncate rounded text-xs text-status-warning underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/60"
        :title="`Show your unsaved edits to version ${otherDraft}`"
        @click="showOtherDraft(otherDraft)"
      >
        Unsaved edits in v{{ otherDraft }}
      </button>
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
          v-if="hasSavedData && content && rendersInFrame(content.type) && store.tab === 'preview'"
          type="button"
          :class="iconButton"
          title="Clear saved data"
          aria-label="Clear saved data"
          @click="clearSavedData"
        >
          <Icon
            icon="lucide:eraser"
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
      class="flex items-start gap-3 border-b border-status-danger/25 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
      role="alert"
    >
      <Icon
        icon="lucide:triangle-alert"
        class="mt-0.5 h-4 w-4 shrink-0"
      />
      <p class="min-w-0 flex-1 break-words">
        <span class="font-medium">The artifact reported an error:</span> {{ runtimeError.message }}
      </p>
      <BaseButton
        v-if="canFix"
        variant="danger"
        class="shrink-0"
        @click="fixWithAi"
      >
        Fix with AI
      </BaseButton>
      <IconButton
        icon="lucide:x"
        label="Dismiss error"
        variant="danger"
        size="sm"
        @click="runtimeError = null"
      />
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
          <template v-if="clearingData" />
          <ArtifactFrame
            v-else-if="rendersInFrame(content.type)"
            :artifact-id="artifactId"
            :version="shownVersion"
            :reload-key="reloadKey"
            @error="onFrameError"
          />
          <ArtifactNativeView
            v-else
            :type="nativeType"
            :content="content.content"
            @error="onFrameError"
          />
        </template>
        <ArtifactCodeEditor
          v-else
          :key="`${content.artifactId}@${content.version}`"
          :model-value="source"
          :language="ARTIFACT_TYPE_META[content.type].codeLanguage"
          :readonly="saving"
          @update:model-value="editSource"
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

    <SaveBar
      docked
      :dirty="draft !== undefined"
      :saving="saving"
      :error="saveError"
      save-label="Save as new version"
      @save="saveDraft"
      @discard="discardDraft"
      @dismiss-error="saveError = ''"
    />
  </section>
</template>
