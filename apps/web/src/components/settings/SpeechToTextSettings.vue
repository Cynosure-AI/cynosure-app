<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { Icon } from '@iconify/vue'
import { usePreferencesStore } from '../../stores/preferences.store'
import { useProviderStore } from '../../stores/provider.store'
import { useWhisper } from '../../composables/useWhisper'
import AdvancedSection from '../shared/AdvancedSection.vue'
import BaseButton from '../shared/BaseButton.vue'
import ToggleSwitch from '../shared/ToggleSwitch.vue'
import FormField from '../shared/FormField.vue'
import SelectField from '../shared/SelectField.vue'
import ProviderModelSelect from '../shared/ProviderModelSelect.vue'
import BaseCard from '../shared/BaseCard.vue'
import type { SelectOption } from '../shared/select'

const prefs = usePreferencesStore()
const providerStore = useProviderStore()
const { status, progress, fileProgress, downloadedModels, errorMessage, loadModel, clearDownloadedModels, dispose } = useWhisper()
const props = withDefaults(defineProps<{
  visibleSections?: string[]
}>(), {
  visibleSections: () => []
})

function showSection(id: string): boolean {
  return props.visibleSections.length === 0 || props.visibleSections.includes(id)
}

function showAnySection(ids: string[]): boolean {
  return ids.some(showSection)
}

const whisperModels: { id: string; label: string; size: string; description: string }[] = [
  { id: 'onnx-community/whisper-tiny', label: 'Whisper Tiny', size: '~75 MB', description: 'Fastest, lower accuracy' },
  { id: 'onnx-community/whisper-base', label: 'Whisper Base', size: '~140 MB', description: 'Good balance of speed and accuracy' },
  { id: 'onnx-community/whisper-small', label: 'Whisper Small', size: '~460 MB', description: 'Better accuracy, slower download' },
  { id: 'onnx-community/whisper-large-v3-turbo', label: 'Whisper Large v3 Turbo', size: '~800 MB', description: 'Best accuracy, optimised large model' },
]

const quantizations: { id: string; label: string; description: string }[] = [
  { id: 'q4', label: 'Q4 (4-bit)', description: 'Smallest size, fastest, slightly lower quality' },
  { id: 'q8', label: 'Q8 (8-bit)', description: 'Good balance of size and quality (recommended)' },
  { id: 'fp16', label: 'FP16 (16-bit)', description: 'High quality, larger download' },
  { id: 'fp32', label: 'FP32 (32-bit)', description: 'Full precision, largest download' },
]

const modelOptions = computed<SelectOption[]>(() => whisperModels.map(m => ({
  value: m.id,
  label: `${m.label}  (${m.size})`,
  tooltip: m.description,
  iconName: 'lucide:audio-waveform',
})))

const quantizationOptions = computed<SelectOption[]>(() => quantizations.map(q => ({
  value: q.id,
  label: q.label,
  tooltip: q.description,
  iconName: 'lucide:gauge',
})))

const transcriptionModeOptions = computed<SelectOption[]>(() => [
  {
    value: 'local',
    label: 'On this device',
    tooltip: 'Your voice stays on this device.',
    iconName: 'lucide:hard-drive',
  },
  {
    value: 'remote',
    label: 'With a provider',
    tooltip: 'Your recording is sent to the provider you choose.',
    iconName: 'lucide:cloud',
  },
])

const languages: { id: string; label: string }[] = [
  { id: 'english', label: 'English' },
  { id: 'german', label: 'German' },
  { id: 'french', label: 'French' },
  { id: 'spanish', label: 'Spanish' },
  { id: 'italian', label: 'Italian' },
  { id: 'portuguese', label: 'Portuguese' },
  { id: 'dutch', label: 'Dutch' },
  { id: 'polish', label: 'Polish' },
  { id: 'russian', label: 'Russian' },
  { id: 'chinese', label: 'Chinese' },
  { id: 'japanese', label: 'Japanese' },
  { id: 'korean', label: 'Korean' },
  { id: 'arabic', label: 'Arabic' },
  { id: 'hindi', label: 'Hindi' },
  { id: 'turkish', label: 'Turkish' },
  { id: 'swedish', label: 'Swedish' },
  { id: 'danish', label: 'Danish' },
  { id: 'norwegian', label: 'Norwegian' },
  { id: 'finnish', label: 'Finnish' },
  { id: 'czech', label: 'Czech' },
  { id: 'romanian', label: 'Romanian' },
  { id: 'hungarian', label: 'Hungarian' },
  { id: 'greek', label: 'Greek' },
  { id: 'ukrainian', label: 'Ukrainian' },
  { id: 'indonesian', label: 'Indonesian' },
  { id: 'vietnamese', label: 'Vietnamese' },
  { id: 'thai', label: 'Thai' },
  { id: 'hebrew', label: 'Hebrew' },
  { id: 'catalan', label: 'Catalan' },
  { id: 'malay', label: 'Malay' },
]

const languageOptions = computed<SelectOption[]>(() => languages.map(l => ({
  value: l.id,
  label: l.label,
  iconName: 'lucide:languages',
})))

function downloadModel(): void {
  loadModel(prefs.whisperModel)
}

function deleteCache(): void {
  if ('caches' in window) {
    caches.keys().then(names => {
      for (const name of names) {
        if (name.includes('transformers')) {
          caches.delete(name)
        }
      }
    })
  }
  indexedDB.databases().then(dbs => {
    for (const db of dbs) {
      if (db.name && (db.name.includes('transformers') || db.name.includes('onnx'))) {
        indexedDB.deleteDatabase(db.name)
      }
    }
  })
  clearDownloadedModels()
  dispose()
}

const DEFAULT_MODEL = 'onnx-community/whisper-base'
const DEFAULT_QUANTIZATION = 'q8'
const changedAdvanced = computed(() =>
  Number(prefs.whisperModel !== DEFAULT_MODEL) + Number(prefs.whisperQuantization !== DEFAULT_QUANTIZATION))
const isModelReady = computed(() => downloadedModels.value
  .some(dl => dl.model === prefs.whisperModel && dl.quantization === prefs.whisperQuantization))
const isLoading = computed(() => status.value === 'loading')
const selectedModelInfo = computed(() => whisperModels.find(m => m.id === prefs.whisperModel))

const fileEntries = computed(() =>
  Object.entries(fileProgress.value).map(([file, p]) => ({
    name: file.split('/').pop() || file,
    file,
    ...p,
  }))
)

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`
}

function modelLabel(modelId: string): string {
  return whisperModels.find(m => m.id === modelId)?.label ?? modelId
}

interface MicDevice { deviceId: string; label: string }
const micDevices = ref<MicDevice[]>([])

async function enumerateMics(): Promise<void> {
  try {
    await navigator.mediaDevices.getUserMedia({ audio: true })
    const devices = await navigator.mediaDevices.enumerateDevices()
    micDevices.value = devices
      .filter(d => d.kind === 'audioinput')
      .map(d => ({ deviceId: d.deviceId, label: d.label || `Microphone ${micDevices.value.length + 1}` }))
  } catch {
    micDevices.value = []
  }
}

const micDeviceOptions = computed<SelectOption[]>(() => [
  { value: '', label: 'Default', iconName: 'lucide:mic' },
  ...micDevices.value.map(d => ({
    value: d.deviceId,
    label: d.label,
    iconName: 'lucide:mic',
  })),
])

onMounted(() => {
  if (prefs.whisperEnabled) enumerateMics()
  if (!providerStore.providers.length) {
    providerStore.loadProviders().catch(() => { })
  }
})
</script>

<template>
  <div class="space-y-4">
    <!-- Enable/Disable -->
    <BaseCard
      v-if="showSection('enable-voice')"
      class="p-5"
    >
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-3">
          <div class="w-9 h-9 rounded-lg bg-theme-900 flex items-center justify-center">
            <Icon
              icon="lucide:mic"
              class="w-5 h-5 text-ink-secondary"
            />
          </div>
          <div>
            <h3 class="text-sm font-medium text-theme-200">
              Voice input
            </h3>
            <p class="text-xs text-ink-muted mt-0.5">
              Adds a microphone button to the chat.
            </p>
          </div>
        </div>
        <ToggleSwitch
          v-model="prefs.whisperEnabled"
          label="Show microphone button"
        />
      </div>
    </BaseCard>

    <!-- Speech recognition -->
    <BaseCard
      v-if="showAnySection(['transcription-engine', 'download-cache'])"
      class="p-5 space-y-4"
    >
      <FormField
        label="Speech recognition"
        :hint="prefs.voiceTranscriptionMode === 'local' ? 'Your voice stays on this device.' : 'Your recording is sent to the provider you choose.'"
      >
        <SelectField
          v-model="prefs.voiceTranscriptionMode"
          :options="transcriptionModeOptions"
        />
      </FormField>

      <FormField
        v-if="prefs.voiceTranscriptionMode === 'remote'"
        label="Model"
      >
        <ProviderModelSelect
          v-model:provider-id="prefs.remoteTranscriptionProviderId"
          v-model:model-value="prefs.remoteTranscriptionModel"
          :providers="providerStore.providers"
          model-type="transcription"
          placeholder="Select a model for speech…"
          only-show-available-models
          hide-empty-providers
          :include-provider-default="false"
        />
      </FormField>

      <template v-else>
        <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-theme-700/50 bg-theme-800/60 p-3">
          <p
            class="flex min-w-0 items-center gap-2 text-xs text-ink-secondary"
            role="status"
          >
            <Icon
              :icon="isLoading ? 'lucide:loader-2' : status === 'error' ? 'lucide:circle-alert' : isModelReady ? 'lucide:check-circle-2' : 'lucide:download'"
              class="h-4 w-4 shrink-0"
              :class="isLoading ? 'animate-spin text-ink-muted' : status === 'error' ? 'text-status-danger' : isModelReady ? 'text-status-success' : 'text-status-warning'"
            />
            <span v-if="isLoading">Downloading… {{ progress }}%</span>
            <span v-else-if="status === 'error'">The download failed: {{ errorMessage }}</span>
            <span v-else-if="isModelReady">Downloaded and ready to use.</span>
            <span v-else>Needs a one-time download of {{ selectedModelInfo?.label ?? 'the model' }}{{ selectedModelInfo ? ` (${selectedModelInfo.size})` : '' }} before you can speak.</span>
          </p>
          <BaseButton
            v-if="!isLoading && (!isModelReady || status === 'error')"
            variant="primary"
            size="sm"
            icon="lucide:download"
            @click="downloadModel"
          >
            {{ status === 'error' ? 'Try again' : 'Download' }}
          </BaseButton>
        </div>

        <div
          v-if="isLoading && fileEntries.length > 0"
          class="space-y-2"
        >
          <div
            v-for="entry in fileEntries"
            :key="entry.file"
            class="space-y-1"
          >
            <div class="flex items-center justify-between text-xs">
              <span class="text-ink-secondary truncate max-w-[60%]">
                {{ entry.name }}
              </span>
              <span class="text-ink-muted tabular-nums">
                <template v-if="entry.done">
                  <Icon
                    icon="lucide:check"
                    class="w-3 h-3 text-status-success inline"
                  />
                </template>
                <template v-else-if="entry.total > 0">
                  {{ formatBytes(entry.loaded) }} / {{ formatBytes(entry.total) }}
                </template>
                <template v-else>
                  waiting...
                </template>
              </span>
            </div>
            <div class="w-full bg-theme-800 rounded-full h-1.5 overflow-hidden">
              <div
                class="h-full rounded-full transition-all duration-300"
                :class="entry.done ? 'bg-status-success' : 'bg-accent-500'"
                :style="{ width: `${Math.round(entry.progress)}%` }"
              />
            </div>
          </div>
        </div>
      </template>
    </BaseCard>

    <!-- Language and microphone -->
    <BaseCard
      v-if="showAnySection(['voice-language', 'microphone'])"
      class="grid gap-4 p-5 sm:grid-cols-2"
    >
      <FormField
        v-if="showSection('voice-language')"
        label="Language you speak"
      >
        <SelectField
          v-model="prefs.whisperLanguage"
          :options="languageOptions"
          filterable
        />
      </FormField>
      <FormField
        v-if="showSection('microphone')"
        label="Microphone"
        :hint="micDevices.length ? undefined : 'No microphone found. Allow microphone access when your browser asks.'"
      >
        <SelectField
          v-model="prefs.whisperMicDeviceId"
          :options="micDeviceOptions"
        />
      </FormField>
    </BaseCard>

    <AdvancedSection
      v-if="showAnySection(['voice-model', 'download-cache']) && prefs.voiceTranscriptionMode === 'local'"
      :open="visibleSections.includes('voice-model') || visibleSections.includes('download-cache')"
      :changed="changedAdvanced"
    >
      <BaseCard class="space-y-4 p-5">
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField
            label="Whisper model"
            :hint="selectedModelInfo ? `${selectedModelInfo.description}.` : undefined"
          >
            <SelectField
              v-model="prefs.whisperModel"
              :options="modelOptions"
            />
          </FormField>
          <FormField
            label="Precision (quantization)"
            hint="Lower is smaller and faster, higher is more exact."
          >
            <SelectField
              v-model="prefs.whisperQuantization"
              :options="quantizationOptions"
            />
          </FormField>
        </div>
        <p class="text-xs text-ink-muted">
          After a change, the new model has to be downloaded once.
        </p>

        <div
          v-if="downloadedModels.length > 0"
          class="border-t border-theme-700 pt-4 space-y-3"
        >
          <h4 class="text-xs font-medium text-ink-muted uppercase tracking-wider">
            Downloaded models
          </h4>
          <div
            v-for="dl in downloadedModels"
            :key="`${dl.model}-${dl.quantization}`"
            class="flex items-center gap-3 rounded-lg bg-theme-800/60 border border-theme-700/40 px-3 py-2"
          >
            <Icon
              icon="lucide:check-circle-2"
              class="w-4 h-4 text-status-success shrink-0"
            />
            <span class="text-xs text-theme-300 flex-1 truncate">
              {{ modelLabel(dl.model) }}
            </span>
            <span class="text-[11px] text-ink-muted bg-theme-700/60 px-1.5 py-0.5 rounded font-mono uppercase">
              {{ dl.quantization }}
            </span>
            <span
              v-if="dl.model === prefs.whisperModel && dl.quantization === prefs.whisperQuantization"
              class="text-xs text-accent-fg font-medium"
            >
              in use
            </span>
          </div>
          <BaseButton
            size="sm"
            icon="lucide:trash-2"
            :disabled="isLoading"
            @click="deleteCache"
          >
            Delete downloaded models
          </BaseButton>
        </div>
      </BaseCard>
    </AdvancedSection>
  </div>
</template>
