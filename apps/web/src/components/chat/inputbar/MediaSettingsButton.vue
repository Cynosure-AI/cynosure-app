<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import { api } from '../../../api/client'
import FormField from '../../shared/FormField.vue'
import PopoverPanel from '../../shared/PopoverPanel.vue'
import SelectField from '../../shared/SelectField.vue'
import TextField from '../../shared/TextField.vue'
import type { SelectOption } from '../../shared/select'
import type { ImageGenerationModelInfo, VideoGenerationModelInfo } from '../../../api/types'
import type { MediaGenerationSettings } from '@shared/types'

const props = defineProps<{
  kind: 'image' | 'video'
  providerId: string
  model: string
  value: MediaGenerationSettings | null
}>()
const emit = defineEmits<{ change: [value: MediaGenerationSettings | null] }>()
const buttonRef = ref<HTMLElement | null>(null)
const open = ref(false)
const loading = ref(false)
const videoModel = ref<VideoGenerationModelInfo | null>(null)
const imageModel = ref<ImageGenerationModelInfo | null>(null)

const hasSettings = computed(() => Boolean(props.value && Object.keys(props.value).some((key) => key !== 'kind')))
const videoResolutions = computed(() => videoModel.value?.supported_resolutions?.length
  ? videoModel.value.supported_resolutions : ['480p', '720p', '768p', '1080p', '1K', '2K', '4K'])
const videoRatios = computed(() => videoModel.value?.supported_aspect_ratios?.length
  ? videoModel.value.supported_aspect_ratios : ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9', '9:21'])
const imageResolutions = computed(() => imageModel.value?.supported_parameters
  ? (imageModel.value.supported_parameters.resolution?.values || []) : ['512', '1K', '2K', '4K'])
const imageRatios = computed(() => imageModel.value?.supported_parameters
  ? (imageModel.value.supported_parameters.aspect_ratio?.values || [])
  : ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3'])
const imageCount = computed(() => imageModel.value?.supported_parameters?.n)
const imageCountOptions = computed(() => {
  const descriptor = imageCount.value
  if (!descriptor && imageModel.value?.supported_parameters) return []
  const min = Math.max(1, Math.ceil(descriptor?.min ?? 1))
  const max = Math.min(10, Math.floor(descriptor?.max ?? 10))
  return Array.from({ length: Math.max(0, max - min + 1) }, (_, index) => min + index)
})
const frameOptions = computed(() => {
  const supported = videoModel.value?.supported_frame_images
  return [
    { value: '', label: 'Automatic' },
    ...(supported == null || supported.includes('first_frame') ? [{ value: 'first', label: 'First frame' }] : []),
    ...(supported == null || supported.includes('last_frame') ? [{ value: 'last', label: 'Last frame' }] : []),
    ...(supported == null || (supported.includes('first_frame') && supported.includes('last_frame'))
      ? [{ value: 'first_last', label: 'First and last frames' }] : []),
    { value: 'reference', label: 'Style references' },
  ] satisfies SelectOption[]
})

const VIDEO_TASK_LABELS: Record<string, string> = {
  edit: 'Edit it', extend: 'Continue it', generate: 'Use as reference for a new video',
}
const videoTaskOptions = computed<SelectOption[]>(() => {
  const tasks = Object.keys(VIDEO_TASK_LABELS).filter((task) => videoModel.value?.supported_tasks?.includes(task))
  return tasks.length ? [{ value: '', label: 'Automatic' }, ...tasks.map((value) => ({ value, label: VIDEO_TASK_LABELS[value] }))] : []
})

/** The first choice leaves the setting out, so the model decides. */
function withDefault<T extends string | number>(values: T[], suffix = ''): SelectOption<T | ''>[] {
  return [{ value: '', label: 'Default' }, ...values.map(value => ({ value, label: `${value}${suffix}` }))]
}
const resolutionOptions = computed(() => withDefault(props.kind === 'video' ? videoResolutions.value : imageResolutions.value))
const ratioOptions = computed(() => withDefault(props.kind === 'video' ? videoRatios.value : imageRatios.value))
const countOptions = computed(() => withDefault(imageCountOptions.value))
const durationOptions = computed(() => withDefault(videoModel.value?.supported_durations ?? [], 's'))
const AUDIO_OPTIONS: SelectOption[] = [
  { value: '', label: 'Default' },
  { value: 'true', label: 'On' },
  { value: 'false', label: 'Off' },
]

watch(() => [props.kind, props.providerId, props.model] as const, async (_next, _previous, onCleanup) => {
  let cancelled = false
  onCleanup(() => { cancelled = true })
  videoModel.value = null
  imageModel.value = null
  if (!props.providerId || !props.model) return
  loading.value = true
  try {
    if (props.kind === 'video') {
      const models = await api.provider.listVideoModels(props.providerId)
      if (!cancelled) videoModel.value = models.find((item) => item.id === props.model || item.canonical_slug === props.model) || null
    } else {
      const models = await api.provider.listImageGenerationModels(props.providerId)
      if (!cancelled) imageModel.value = models.find((item) => item.id === props.model) || null
    }
  } catch {
    // Server validation still checks any manually selected fallback values.
  } finally {
    if (!cancelled) loading.value = false
  }
}, { immediate: true })

function update(key: keyof MediaGenerationSettings, value: string | number | boolean | undefined): void {
  const next: Record<string, unknown> = { ...(props.value || { kind: props.kind }) }
  if (value === undefined || value === '') delete next[key]
  else next[key] = value
  emit('change', Object.keys(next).length === 1 ? null : next as unknown as MediaGenerationSettings)
}

function reset(): void { emit('change', null) }
</script>

<template>
  <div class="shrink-0">
    <button
      ref="buttonRef"
      type="button"
      class="relative flex h-8 w-8 items-center justify-center rounded-full border border-theme-700 text-accent-fg transition-colors hover:border-theme-500 hover:bg-theme-700 hover:text-theme-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
      :aria-label="`${kind === 'video' ? 'Video' : 'Image'} generation settings`"
      aria-haspopup="dialog"
      :aria-expanded="open"
      :title="`${kind === 'video' ? 'Video' : 'Image'} generation settings`"
      @click="open = !open"
    >
      <Icon
        :icon="kind === 'video' ? 'lucide:video' : 'lucide:image'"
        class="h-4 w-4"
      />
      <span
        v-if="hasSettings"
        class="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-accent-500"
      />
    </button>

    <PopoverPanel
      :open="open"
      :anchor="buttonRef"
      :label="`${kind === 'video' ? 'Video' : 'Image'} generation settings`"
      placement="above"
      class="w-80 max-w-[calc(100vw-1rem)] p-3"
      @close="open = false"
    >
      <div class="mb-3 flex items-center justify-between gap-2">
        <h3 class="text-sm font-medium text-theme-100">
          {{ kind === 'video' ? 'Video' : 'Image' }} settings
        </h3>
        <button
          type="button"
          class="hit-area text-xs text-ink-secondary hover:text-theme-100"
          @click="reset"
        >
          Reset
        </button>
      </div>
      <p
        v-if="loading"
        class="mb-2 text-xs text-ink-muted"
      >
        Loading model options…
      </p>
      <div class="grid gap-3 text-xs">
        <FormField
          v-if="videoTaskOptions.length"
          label="Source video"
        >
          <SelectField
            :model-value="value?.video_task || ''"
            :options="videoTaskOptions"
            size="sm"
            @update:model-value="update('video_task', $event)"
          />
        </FormField>
        <FormField label="Resolution">
          <SelectField
            :model-value="value?.resolution || ''"
            :options="resolutionOptions"
            :disabled="kind === 'image' && !imageResolutions.length"
            size="sm"
            @update:model-value="update('resolution', $event)"
          />
        </FormField>
        <FormField label="Aspect ratio">
          <SelectField
            :model-value="value?.aspect_ratio || ''"
            :options="ratioOptions"
            :disabled="kind === 'image' && !imageRatios.length"
            size="sm"
            @update:model-value="update('aspect_ratio', $event)"
          />
        </FormField>

        <FormField
          v-if="kind === 'image'"
          label="Images per call"
        >
          <SelectField
            :model-value="value?.n ?? ''"
            :options="countOptions"
            :disabled="!imageCountOptions.length"
            size="sm"
            @update:model-value="update('n', $event)"
          />
        </FormField>

        <template v-else>
          <FormField label="Duration (seconds)">
            <SelectField
              v-if="videoModel?.supported_durations?.length"
              :model-value="value?.duration ?? ''"
              :options="durationOptions"
              size="sm"
              @update:model-value="update('duration', $event)"
            />
            <TextField
              v-else
              type="number"
              min="1"
              step="1"
              :model-value="value?.duration ?? ''"
              placeholder="Default"
              size="sm"
              @update:model-value="update('duration', $event ?? undefined)"
            />
          </FormField>
          <FormField label="Audio">
            <SelectField
              :model-value="value?.generate_audio == null ? '' : String(value.generate_audio)"
              :options="AUDIO_OPTIONS"
              size="sm"
              @update:model-value="update('generate_audio', $event === '' ? undefined : $event === 'true')"
            />
          </FormField>
          <FormField label="Attached images">
            <SelectField
              :model-value="value?.frame_mode || ''"
              :options="frameOptions"
              size="sm"
              @update:model-value="update('frame_mode', $event)"
            />
          </FormField>
          <p class="text-ink-muted">
            For first and last frames, attach two images in that order.
          </p>
        </template>
      </div>
    </PopoverPanel>
  </div>
</template>
