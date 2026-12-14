<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import { api } from '../../api/client'
import { useProviderLogos } from '../../composables/useProviderLogos'
import BaseButton from '../shared/BaseButton.vue'
import FormField from '../shared/FormField.vue'
import SelectField from '../shared/SelectField.vue'
import TextField from '../shared/TextField.vue'
import {
  DEFAULT_PROVIDER_BASE_URLS,
  DEFAULT_PROVIDER_MODELS,
  PROVIDER_DISPLAY_NAMES,
  PROVIDER_HELP_LINKS,
  PROVIDER_OPTIONS,
  RESPONSE_MODEL_TYPES,
  isLocalProvider,
  providerBaseUrl,
  providerRequiresApiKey,
  providerFormProblem,
  type ProviderType,
} from '../../utils/provider-defaults'

export interface ProviderDraft {
  type: ProviderType
  name: string
  baseUrl: string
  apiKey: string
  defaultModel: string
}

const props = withDefaults(defineProps<{
  /** Values to start from; omit for a new provider. */
  initial?: Partial<ProviderDraft>
  submitLabel: string
  saving?: boolean
  /** Error from the last save attempt, shown above the actions. */
  error?: string
  cancellable?: boolean
  /** Keep the submit button disabled until something changed (editing). */
  requireChanges?: boolean
  /** The provider type is chosen outside the form, e.g. from a picker. */
  hideType?: boolean
  /** Load the model list as soon as the credentials allow it, which also checks the key. */
  autoLoadModels?: boolean
}>(), {
  initial: undefined,
  saving: false,
  error: '',
  cancellable: false,
  requireChanges: false,
  hideType: false,
  autoLoadModels: false,
})

const emit = defineEmits<{
  submit: [draft: ProviderDraft]
  cancel: []
  'dirty-change': [dirty: boolean]
}>()

const { providerLogos } = useProviderLogos()

function startingDraft(): ProviderDraft {
  const type = props.initial?.type ?? 'openai'
  return {
    type,
    name: props.initial?.name ?? PROVIDER_DISPLAY_NAMES[type],
    baseUrl: providerBaseUrl(type, props.initial?.baseUrl),
    apiKey: props.initial?.apiKey ?? '',
    defaultModel: props.initial?.defaultModel ?? DEFAULT_PROVIDER_MODELS[type],
  }
}

const draft = reactive<ProviderDraft>(startingDraft())
const baseline = JSON.stringify(draft)
const dirty = computed(() => JSON.stringify(draft) !== baseline)
watch(dirty, (value) => emit('dirty-change', value), { immediate: true })

const fetchedModels = ref<string[]>([])
const loadingModels = ref(false)
const modelsError = ref('')
const modelsLoadedFor = ref('')

const local = computed(() => isLocalProvider(draft.type))
const keyRequired = computed(() => providerRequiresApiKey(draft.type))
const problem = computed(() => providerFormProblem(draft))
const credentialsKey = computed(() => JSON.stringify([draft.type, draft.baseUrl.trim(), draft.apiKey.trim()]))
const missingBaseUrl = computed(() => local.value && !draft.baseUrl.trim())
const missingApiKey = computed(() => keyRequired.value && !draft.apiKey.trim())
const canFetchModels = computed(() => !missingBaseUrl.value && !missingApiKey.value)
const fetchHint = computed(() => missingBaseUrl.value ? 'Enter the base URL to load models.' : 'Enter an API key to load models.')
const helpLink = computed(() => PROVIDER_HELP_LINKS[draft.type])
const connected = computed(() => fetchedModels.value.length > 0 && modelsLoadedFor.value === credentialsKey.value)
let modelsRequest = 0
let autoLoadTimer: ReturnType<typeof setTimeout> | undefined

// A model list belongs to the credentials it was loaded with.
watch(credentialsKey, (key) => {
  if (key === modelsLoadedFor.value) return
  fetchedModels.value = []
  modelsError.value = ''
})

watch(credentialsKey, () => {
  if (!props.autoLoadModels) return
  clearTimeout(autoLoadTimer)
  // Wait for typing to settle so a pasted key is checked once.
  autoLoadTimer = setTimeout(() => void fetchModels(), 600)
}, { immediate: true })
onBeforeUnmount(() => clearTimeout(autoLoadTimer))

const modelOptions = computed(() => {
  const models = draft.defaultModel && !fetchedModels.value.includes(draft.defaultModel)
    ? [draft.defaultModel, ...fetchedModels.value]
    : fetchedModels.value
  return models.map((model) => ({ value: model, label: model }))
})

function setType(type: ProviderType): void {
  draft.type = type
  const previousDefaultName = Object.values(PROVIDER_DISPLAY_NAMES).includes(draft.name)
  if (!draft.name.trim() || previousDefaultName) draft.name = PROVIDER_DISPLAY_NAMES[draft.type]
  draft.baseUrl = DEFAULT_PROVIDER_BASE_URLS[draft.type]
  draft.defaultModel = DEFAULT_PROVIDER_MODELS[draft.type]
}

async function fetchModels(): Promise<void> {
  if (!canFetchModels.value) return
  const request = ++modelsRequest
  const requestedFor = credentialsKey.value
  loadingModels.value = true
  modelsError.value = ''
  try {
    const models = await api.provider.previewModels({
      type: draft.type,
      baseUrl: providerBaseUrl(draft.type, draft.baseUrl),
      apiKey: draft.apiKey.trim() || undefined,
    }, RESPONSE_MODEL_TYPES)
    if (request !== modelsRequest || requestedFor !== credentialsKey.value) return
    fetchedModels.value = models
    modelsLoadedFor.value = requestedFor
    if (models.length === 0) {
      modelsError.value = 'The provider returned no models. Enter a model name instead.'
    } else if (!draft.defaultModel) {
      draft.defaultModel = models[0]
    }
  } catch (error) {
    if (request !== modelsRequest || requestedFor !== credentialsKey.value) return
    fetchedModels.value = []
    const reason = error instanceof Error ? error.message : 'unknown error'
    modelsError.value = local.value
      ? `Could not reach ${PROVIDER_DISPLAY_NAMES[draft.type]} at ${providerBaseUrl(draft.type, draft.baseUrl)}. Is it running? ${reason}`
      : `Could not load models: ${reason}`
  } finally {
    if (request === modelsRequest) loadingModels.value = false
  }
}

const submitDisabled = computed(() => Boolean(problem.value) || props.saving || (props.requireChanges && !dirty.value))

function submit(): void {
  if (submitDisabled.value) return
  emit('submit', {
    type: draft.type,
    name: draft.name.trim(),
    baseUrl: providerBaseUrl(draft.type, draft.baseUrl),
    apiKey: draft.apiKey.trim(),
    defaultModel: draft.defaultModel.trim(),
  })
}
</script>

<template>
  <form
    class="space-y-4"
    novalidate
    @submit.prevent="submit"
  >
    <div
      class="grid gap-4"
      :class="{ 'sm:grid-cols-2': !hideType }"
    >
      <FormField
        v-if="!hideType"
        label="Provider type"
      >
        <div class="flex items-center gap-2">
          <span
            v-if="providerLogos[draft.type]"
            class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-theme-950 p-1.5 ring-1 ring-theme-700"
          >
            <img
              :src="providerLogos[draft.type].dark"
              alt=""
              class="hidden h-full w-full object-contain dark:block"
            >
            <img
              :src="providerLogos[draft.type].light"
              alt=""
              class="block h-full w-full object-contain dark:hidden"
            >
          </span>
          <SelectField
            :model-value="draft.type"
            :options="PROVIDER_OPTIONS"
            class="flex-1"
            @update:model-value="setType"
          />
        </div>
      </FormField>

      <FormField label="Display name">
        <TextField
          v-model="draft.name"
          autocomplete="off"
          placeholder="e.g. Work OpenAI"
        />
      </FormField>
    </div>

    <FormField
      v-if="local"
      label="Server base URL"
    >
      <template #label-end>
        <a
          v-if="helpLink"
          :href="helpLink.url"
          target="_blank"
          rel="noopener noreferrer"
          class="hit-area inline-flex items-center gap-1 text-xs text-accent-fg hover:underline"
        >
          {{ helpLink.label }}
          <Icon
            icon="lucide:external-link"
            class="h-3 w-3"
          />
        </a>
      </template>
      <TextField
        v-model="draft.baseUrl"
        type="url"
        autocomplete="off"
        :placeholder="DEFAULT_PROVIDER_BASE_URLS[draft.type]"
      />
    </FormField>

    <FormField
      label="API key"
      :optional="!keyRequired"
    >
      <template #label-end>
        <a
          v-if="helpLink && !local"
          :href="helpLink.url"
          target="_blank"
          rel="noopener noreferrer"
          class="hit-area inline-flex items-center gap-1 text-xs text-accent-fg hover:underline"
        >
          {{ helpLink.label }}
          <Icon
            icon="lucide:external-link"
            class="h-3 w-3"
          />
        </a>
      </template>
      <TextField
        v-model="draft.apiKey"
        type="password"
        :placeholder="keyRequired ? 'Paste your API key' : 'Only if your server requires one'"
      />
    </FormField>

    <FormField
      label="Default model"
      :error="modelsError"
    >
      <div class="flex gap-2">
        <SelectField
          v-if="fetchedModels.length > 0"
          v-model="draft.defaultModel"
          :options="modelOptions"
          placeholder="Select a model…"
          filterable
          class="flex-1"
        />
        <TextField
          v-else
          v-model="draft.defaultModel"
          autocomplete="off"
          spellcheck="false"
          :placeholder="DEFAULT_PROVIDER_MODELS[draft.type] || 'Model name'"
          class="flex-1"
        />
        <BaseButton
          icon="lucide:refresh-cw"
          :loading="loadingModels"
          class="shrink-0"
          :disabled="!canFetchModels || loadingModels"
          :title="canFetchModels ? 'Load the models this provider offers' : fetchHint"
          @click="fetchModels"
        >
          {{ loadingModels ? 'Loading…' : 'Load models' }}
        </BaseButton>
      </div>
      <template
        v-if="connected || !canFetchModels"
        #hint
      >
        <span
          v-if="connected"
          class="flex items-center gap-1.5 text-status-success"
          role="status"
        >
          <Icon
            icon="lucide:circle-check"
            class="h-3.5 w-3.5"
          />
          Connected · {{ fetchedModels.length }} {{ fetchedModels.length === 1 ? 'model' : 'models' }} available
        </span>
        <template v-else>
          {{ fetchHint }}
        </template>
      </template>
    </FormField>

    <p
      v-if="error"
      class="rounded-lg border border-status-danger/25 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
      role="alert"
    >
      {{ error }}
    </p>

    <div class="flex flex-wrap items-center justify-end gap-2">
      <slot
        name="status"
        :dirty="dirty"
      />
      <p
        v-if="problem && dirty"
        class="mr-auto text-xs text-ink-muted"
      >
        {{ problem }}
      </p>
      <BaseButton
        v-if="cancellable"
        @click="emit('cancel')"
      >
        Cancel
      </BaseButton>
      <BaseButton
        type="submit"
        variant="primary"
        :loading="saving"
        :disabled="submitDisabled"
      >
        {{ saving ? 'Saving…' : submitLabel }}
      </BaseButton>
    </div>
  </form>
</template>
