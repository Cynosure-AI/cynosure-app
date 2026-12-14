<template>
  <div class="max-w-2xl mx-auto px-4 py-8 w-full">
    <OnboardingStepHeader
      icon="lucide:brain"
      title="Set Up Memory"
      optional
    >
      Let your agents remember documents and past conversations. We picked a sensible default, so in most cases you can just continue.
    </OnboardingStepHeader>

    <div class="grid gap-2 sm:grid-cols-3 mb-5">
      <div
        v-for="benefit in benefits"
        :key="benefit.text"
        class="flex items-center gap-2.5 rounded-xl border border-theme-700/50 bg-theme-900/40 px-3 py-2.5 text-xs text-ink-secondary"
      >
        <Icon
          :icon="benefit.icon"
          class="h-4 w-4 shrink-0 text-accent-fg"
        />
        {{ benefit.text }}
      </div>
    </div>

    <div class="bg-theme-800/50 border border-theme-700/60 rounded-2xl p-5 space-y-4 mb-4">
      <FormField
        label="Memory embedding provider"
        hint="OpenAI, Google, and OpenRouter have recommended defaults. Other providers work when they offer embedding models."
      >
        <SelectField
          v-model="embProviderId"
          :options="providerOptions"
        />
      </FormField>

      <div v-if="embProviderId">
        <FormField label="Embedding model">
          <template
            v-if="embDimensions"
            #label-end
          >
            <span class="whitespace-nowrap text-xs text-ink-muted">{{ embDimensions }} dimensions</span>
          </template>
          <ProviderModelSelect
            :provider-id="embProviderId"
            :model-value="embModel"
            :providers="selectedProviders"
            model-type="embedding"
            :include-provider-default="false"
            :recommended-model="recommendedModel"
            :disabled="resolvingModel || !availableModels.length"
            :placeholder="resolvingModel ? 'Finding embedding models…' : 'No embedding model found'"
            @change="selectEmbeddingModel($event.model)"
          />
        </FormField>

        <p
          v-if="recommendedModel"
          class="mt-2 flex items-start gap-1.5 text-xs leading-relaxed text-ink-muted"
        >
          <Icon
            icon="lucide:sparkles"
            class="mt-0.5 h-3 w-3 shrink-0 text-accent-fg"
          />
          We recommend <span class="font-mono text-ink-secondary">{{ recommendedModel }}</span> for this provider.
        </p>
        <p
          v-else-if="!resolvingModel && !availableModels.length"
          class="mt-2 text-xs text-ink-muted"
        >
          This provider did not return an embedding model. You can configure one later in Settings → Memory.
        </p>
      </div>

      <p
        v-if="saveError"
        class="rounded-lg border border-status-danger/25 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
        role="alert"
      >
        {{ saveError }}
      </p>
      <p
        v-else-if="!embProviderId"
        class="text-xs text-ink-muted"
      >
        Memory search stays off until an embedding model is configured. You can set it up later in Settings → Memory.
      </p>
    </div>

    <Transition name="fade">
      <div
        v-if="embConfigured"
        class="flex items-start gap-3 bg-accent-500/10 border border-accent-500/30 rounded-xl px-4 py-3.5"
      >
        <Icon
          icon="lucide:check-circle-2"
          class="w-5 h-5 text-accent-fg shrink-0 mt-0.5"
        />
        <div>
          <p class="text-sm font-medium text-accent-fg">
            Memory embeddings are ready
          </p>
          <p class="text-xs text-ink-secondary mt-0.5">
            Cynosure can now index memory folders and retrieve relevant knowledge for your agents.
          </p>
        </div>
      </div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch, onMounted } from 'vue'
import { Icon } from '@iconify/vue'
import { useProviderStore } from '../../stores/provider.store'
import OnboardingStepHeader from './OnboardingStepHeader.vue'
import FormField from '../shared/FormField.vue'
import ProviderModelSelect from '../shared/ProviderModelSelect.vue'
import SelectField from '../shared/SelectField.vue'
import { api } from '../../api/client'
import {
  defaultEmbeddingModelForProviderId,
  withDefaultEmbeddingModel,
} from '../../utils/embedding-defaults'

const providerStore = useProviderStore()

const benefits = [
  { icon: 'lucide:file-search', text: 'Search your documents' },
  { icon: 'lucide:history', text: 'Recall past chats' },
  { icon: 'lucide:sparkles', text: 'Better, grounded answers' },
]

const embProviderId = ref('')
const embModel = ref('')
const availableModels = ref<string[]>([])
const recommendedModel = ref('')
const embDimensions = ref(0)
const savingEmb = ref(false)
const saveError = ref('')
const embConfigured = ref(false)
const loadingInitialConfig = ref(true)
const resolvingModel = ref(false)
let modelRequest = 0

const providerOptions = computed(() => [
  { value: '', label: 'Set up memory later' },
  ...providerStore.enabledProviders.map(provider => ({ value: provider.id, label: provider.name })),
])
const selectedProviders = computed(() => providerStore.providers.filter(provider => provider.id === embProviderId.value))

const emit = defineEmits<{ 'state-change': [state: { pending: boolean; busy: boolean }] }>()

/** A provider and model are chosen but not saved yet; Continue saves them. */
const pending = computed(() => Boolean(embProviderId.value && embModel.value && !embConfigured.value))
watch(
  () => ({ pending: pending.value, busy: resolvingModel.value || savingEmb.value || loadingInitialConfig.value }),
  (state) => emit('state-change', state),
  { immediate: true }
)

onMounted(async () => {
  await providerStore.loadProviders()
  try {
    const cfg = await api.memory.getEmbeddingConfig()
    if (cfg.providerId) embProviderId.value = cfg.providerId
    embDimensions.value = cfg.dimensions
    if (cfg.providerId) {
      embConfigured.value = true
      await resolveEmbeddingModel(cfg.providerId, cfg.model)
    } else {
      applyDefaultEmbeddingConfig()
    }
  } catch {
    applyDefaultEmbeddingConfig()
  }
  loadingInitialConfig.value = false
})

watch(embProviderId, (id) => {
  if (loadingInitialConfig.value) return
  embDimensions.value = 0
  availableModels.value = []
  recommendedModel.value = ''
  embConfigured.value = false
  saveError.value = ''
  void resolveEmbeddingModel(id)
})

async function resolveEmbeddingModel(providerId: string, preferredModel = '') {
  const requestId = ++modelRequest
  if (!providerId) {
    embModel.value = ''
    availableModels.value = []
    recommendedModel.value = ''
    resolvingModel.value = false
    return
  }

  resolvingModel.value = true
  embModel.value = preferredModel
  const defaultModel = defaultEmbeddingModelForProviderId(providerId, providerStore.providers)
  recommendedModel.value = defaultModel
  try {
    const models = await providerStore.listModels(providerId, 'embedding')
    if (requestId !== modelRequest) return
    const suggestedModels = withDefaultEmbeddingModel(models, defaultModel)
    availableModels.value = preferredModel && !suggestedModels.includes(preferredModel)
      ? [...suggestedModels, preferredModel]
      : suggestedModels
    embModel.value = preferredModel || availableModels.value[0] || ''
  } catch {
    if (requestId !== modelRequest) return
    availableModels.value = preferredModel
      ? [preferredModel, ...(defaultModel && defaultModel !== preferredModel ? [defaultModel] : [])]
      : defaultModel ? [defaultModel] : []
    embModel.value = preferredModel || defaultModel
  } finally {
    if (requestId === modelRequest) resolvingModel.value = false
  }
}

function selectEmbeddingModel(model: string) {
  embModel.value = model
  embDimensions.value = 0
  embConfigured.value = false
  saveError.value = ''
}

function applyDefaultEmbeddingConfig() {
  const providerId = providerStore.lastUsedProviderId || providerStore.enabledProviders[0]?.id || ''
  if (!providerId) return
  embProviderId.value = providerId
  embDimensions.value = 0
  void resolveEmbeddingModel(providerId)
}

/** Save the chosen embedding model. Returns false when the step should not advance. */
async function save(): Promise<boolean> {
  if (!pending.value) return true
  savingEmb.value = true
  saveError.value = ''
  try {
    const res = await api.memory.configureEmbeddings({
      providerId: embProviderId.value,
      model: embModel.value,
    })
    embDimensions.value = res.dimensions
    embConfigured.value = true
    return true
  } catch (error) {
    saveError.value = `Memory could not be configured: ${error instanceof Error ? error.message : 'unknown error'}. Choose another model, or select "Set up memory later".`
    return false
  } finally {
    savingEmb.value = false
  }
}

defineExpose({ save })
</script>

<style scoped>
.fade-enter-from { opacity: 0; transform: translateY(-6px); }
.fade-enter-active { transition: opacity 0.3s ease, transform 0.3s ease; }
.fade-leave-to { opacity: 0; }
.fade-leave-active { transition: opacity 0.2s ease; }
</style>
