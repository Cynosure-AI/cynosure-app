<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useProviderStore } from '../../stores/provider.store'
import { api } from '../../api/client'
import { Icon } from '@iconify/vue'
import FormField from '../shared/FormField.vue'
import BaseButton from '../shared/BaseButton.vue'
import ModalDialog from '../shared/ModalDialog.vue'
import ProviderModelSelect from '../shared/ProviderModelSelect.vue'
import AdvancedSection from '../shared/AdvancedSection.vue'
import BaseCard from '../shared/BaseCard.vue'
import ToggleSwitch from '../shared/ToggleSwitch.vue'
import ModelSettingsLink from './ModelSettingsLink.vue'
import SettingsPersistenceStatus, { type SettingsPersistenceState } from './SettingsPersistenceStatus.vue'
import {
  defaultEmbeddingModelForProviderId,
} from '../../utils/embedding-defaults'
import { isLocalProvider } from '../../utils/provider-defaults'

const providerStore = useProviderStore()
const props = withDefaults(defineProps<{
  visibleSections?: string[]
}>(), {
  visibleSections: () => []
})

function showSection(id: string): boolean {
  return props.visibleSections.length === 0 || props.visibleSections.includes(id)
}

// Everything here saves as soon as it changes. A choice that is still incomplete waits.
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

// Dream state
const dream = ref({ providerId: '', model: '' })
const dreamLoaded = ref(false)
const dreamError = ref('')
const dreamStatus = ref<SettingsPersistenceState>('idle')

async function loadDreamConfig() {
  try {
    const { providerId, model } = await api.memory.getDreamConfig()
    dream.value = { providerId, model }
    dreamLoaded.value = true
  } catch (error) {
    dreamError.value = `Could not load this setting: ${errorText(error)}`
  }
}

async function saveDream(selection: { providerId: string; model: string }) {
  const previous = dream.value
  dream.value = selection
  dreamStatus.value = 'saving'
  dreamError.value = ''
  try {
    const { providerId, model } = await api.memory.configureDream(selection)
    dream.value = { providerId, model }
    dreamStatus.value = 'saved'
  } catch (error) {
    dream.value = previous
    dreamError.value = `Could not save: ${errorText(error)}`
    dreamStatus.value = 'idle'
  }
}

// Embedding state
const embProviderId = ref('')
const embModel = ref('')
// Known only once a model is configured or probed; 0 hides the label.
const embDimensions = ref(0)
const embModelRefreshKey = ref(0)

const embSaving = ref(false)
const savedEmbedding = ref({ providerId: '', model: '', dimensions: 0 })
const embStatus = ref<SettingsPersistenceState>('idle')
const embError = ref('')
const embProbing = ref(false)
const loadingEmbeddingConfig = ref(true)

const embConfigured = computed(() => Boolean(savedEmbedding.value.providerId))

/** A provider that was removed leaves its model behind, which then cannot be used. */
const embReady = computed(() => embConfigured.value
  && providerStore.providers.some(provider => provider.id === savedEmbedding.value.providerId))
const embEditing = ref(false)
/** Once memory search works, its model is only shown on request. */
const embExpanded = computed(() => !loadingEmbeddingConfig.value
  && (!embReady.value || embEditing.value || props.visibleSections.includes('embedding-model')))

const rerank = ref({ enabled: false, providerId: '', model: '' })
const savedRerank = ref({ ...rerank.value })
const rerankLoaded = ref(false)
const rerankError = ref('')
const rerankStatus = ref<SettingsPersistenceState>('idle')
const rerankIncomplete = computed(() => rerank.value.enabled && (!rerank.value.providerId || !rerank.value.model))

const hasLocalProvider = computed(() =>
  providerStore.providers.some((provider) => isLocalProvider(provider.type))
)

const openRouterProviders = computed(() =>
  providerStore.providers.filter((provider) => provider.type === 'openrouter')
)

// Confirmation dialog
const showDropConfirm = ref(false)

// Re-embed progress
const reembedProgress = ref<{ current: number; total: number; status: string } | null>(null)
const reembedPercent = computed(() => {
  if (!reembedProgress.value || reembedProgress.value.total === 0) return 0
  return Math.round((reembedProgress.value.current / reembedProgress.value.total) * 100)
})

let unsubReembed: (() => void) | null = null
onMounted(() => {
  unsubReembed = api.memory.onReembedProgress((data) => {
    reembedProgress.value = data
    if (data.status === 'completed') {
      setTimeout(() => { reembedProgress.value = null }, 2000)
    }
  })
})
onUnmounted(() => {
  unsubReembed?.()
})

// Past conversation search saves as soon as it is toggled.
const conversationSearchEnabled = ref(false)
const conversationSearchLoaded = ref(false)
const conversationSearchStatus = ref<SettingsPersistenceState>('idle')

async function loadConversationSearchConfig() {
  try {
    conversationSearchEnabled.value = (await api.memory.getConversationSearchConfig()).enabled
    conversationSearchLoaded.value = true
  } catch {
    conversationSearchStatus.value = 'error'
  }
}

async function saveConversationSearch(enabled: boolean) {
  const previous = conversationSearchEnabled.value
  conversationSearchEnabled.value = enabled
  conversationSearchStatus.value = 'saving'
  try {
    conversationSearchEnabled.value = (await api.memory.configureConversationSearch({ enabled })).enabled
    conversationSearchStatus.value = 'saved'
  } catch {
    conversationSearchEnabled.value = previous
    conversationSearchStatus.value = 'error'
  }
}

onMounted(async () => {
  // Embedding and reranker defaults fall back to the provider list; Dream does not.
  await Promise.all([
    loadDreamConfig(),
    loadConversationSearchConfig(),
    providerStore.loadProviders().then(() => Promise.all([loadEmbeddingConfig(), loadRerankerConfig()])),
  ])
})

async function loadEmbeddingConfig() {
  loadingEmbeddingConfig.value = true
  let persisted = false
  try {
    const config = await api.memory.getEmbeddingConfig()
    if (config.providerId) {
      embProviderId.value = config.providerId
      embModel.value = config.model
      embDimensions.value = config.dimensions
      persisted = true
    } else {
      applyDefaultEmbeddingConfig()
    }
  } catch {
    applyDefaultEmbeddingConfig()
  }
  savedEmbedding.value = persisted
    ? { providerId: embProviderId.value, model: embModel.value, dimensions: embDimensions.value }
    : { providerId: '', model: '', dimensions: 0 }
  loadingEmbeddingConfig.value = false
}

function rerankFrom(config: Awaited<ReturnType<typeof api.memory.getRerankerConfig>>) {
  return {
    enabled: config.enabled,
    providerId: config.providerId || openRouterProviders.value.find((provider) => provider.enabled !== false)?.id || '',
    model: config.model,
  }
}

async function loadRerankerConfig() {
  try {
    savedRerank.value = rerankFrom(await api.memory.getRerankerConfig())
    rerank.value = { ...savedRerank.value }
    rerankLoaded.value = true
  } catch (error) {
    rerankError.value = `Could not load this setting: ${errorText(error)}`
  }
}

async function changeReranker(change: Partial<typeof rerank.value>) {
  rerank.value = { ...rerank.value, ...change }
  rerankError.value = ''
  // Reranking cannot run without a model, so it only turns on once one is chosen.
  if (rerankIncomplete.value || JSON.stringify(rerank.value) === JSON.stringify(savedRerank.value)) return
  rerankStatus.value = 'saving'
  try {
    savedRerank.value = rerankFrom(await api.memory.configureReranker(rerank.value))
    rerankStatus.value = 'saved'
  } catch (error) {
    rerankError.value = `Could not save: ${errorText(error)}`
    rerankStatus.value = 'idle'
  }
  rerank.value = { ...savedRerank.value }
}

function changeEmbeddingModel(selection: { providerId: string; model: string }) {
  embProviderId.value = selection.providerId
  embModel.value = selection.model
  embDimensions.value = 0
  embError.value = ''
  if (selection.providerId === savedEmbedding.value.providerId && selection.model === savedEmbedding.value.model) resetEmbeddings()
  else void saveEmbeddings()
}

/** Back to the model in use. Without one, the choice stays so it can be tried again. */
function resetEmbeddings() {
  if (!embConfigured.value) return
  embProviderId.value = savedEmbedding.value.providerId
  embModel.value = savedEmbedding.value.model
  embDimensions.value = savedEmbedding.value.dimensions
}

function applyDefaultEmbeddingConfig() {
  const providerId = providerStore.lastUsedProviderId || providerStore.enabledProviders[0]?.id || ''
  const defaultModel = defaultEmbeddingModelForProviderId(providerId, providerStore.providers)
  if (!providerId || !defaultModel) return
  embProviderId.value = providerId
  embModel.value = defaultModel
  embDimensions.value = 0
}

/** Ask the model for its vector size. Returns false when the model could not be reached. */
async function probeDimensions(): Promise<boolean> {
  if (!embModel.value) return false
  embProbing.value = true
  try {
    const res = await api.memory.probeEmbedding({
      providerId: embProviderId.value || undefined,
      model: embModel.value
    })
    embDimensions.value = res.dimensions
    return true
  } catch (error) {
    embError.value = `The embedding model did not respond: ${errorText(error)}${embConfigured.value ? ' The previous model is still used.' : ''}`
    resetEmbeddings()
    return false
  } finally {
    embProbing.value = false
  }
}

async function saveEmbeddings() {
  embError.value = ''
  // Saving an unreachable model would leave memory unable to index or search.
  if (!await probeDimensions()) return
  // Check if model changed — warn about vector drop
  try {
    const current = await api.memory.getEmbeddingConfig()
    if (
      (current.providerId || '') !== embProviderId.value ||
      current.model !== embModel.value ||
      current.dimensions !== embDimensions.value
    ) {
      showDropConfirm.value = true
      return
    }
  } catch { /* no current config, safe to save */ }
  await doSaveEmbeddings(false)
}

async function doSaveEmbeddings(reembed: boolean) {
  embSaving.value = true
  embStatus.value = 'saving'
  try {
    const res = await api.memory.configureEmbeddings({
      providerId: embProviderId.value || undefined,
      model: embModel.value,
      reembed
    })
    embDimensions.value = res.dimensions
    savedEmbedding.value = { providerId: embProviderId.value, model: embModel.value, dimensions: res.dimensions }
    embStatus.value = 'saved'
    embError.value = ''
  } catch (error) {
    embStatus.value = 'idle'
    embError.value = `The embedding model was not changed: ${errorText(error)}`
    resetEmbeddings()
  }
  embSaving.value = false
  showDropConfirm.value = false
}

async function confirmReembed() {
  await doSaveEmbeddings(true)
}

async function confirmDrop() {
  await doSaveEmbeddings(false)
}

function cancelDrop() {
  showDropConfirm.value = false
  resetEmbeddings()
}

</script>

<template>
  <div class="space-y-4">
    <!-- Memory search -->
    <BaseCard
      v-if="showSection('embedding-model')"
      class="p-5 space-y-4"
    >
      <div class="flex items-start gap-3">
        <div class="w-9 h-9 rounded-lg bg-theme-900 flex items-center justify-center shrink-0">
          <Icon
            icon="lucide:file-search"
            class="w-5 h-5 text-ink-secondary"
          />
        </div>
        <div class="min-w-0 flex-1">
          <h3 class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-theme-200">
            Memory search
            <span
              v-if="!loadingEmbeddingConfig"
              class="rounded-full px-2 py-0.5 text-[11px] font-normal"
              :class="embReady ? 'bg-status-success/10 text-status-success' : 'bg-status-warning/10 text-status-warning'"
            >{{ embReady ? 'Ready' : 'Needs setup' }}</span>
          </h3>
          <p class="text-xs text-ink-muted mt-0.5">
            <template v-if="embReady && !embExpanded">
              Your agents can find what is in your notes. Uses <span class="text-theme-300">{{ savedEmbedding.model }}</span>.
            </template>
            <template v-else-if="embReady">
              The model that makes your notes searchable. After a change, your notes have to be prepared again.
            </template>
            <template v-else>
              Choose a model that makes your notes searchable. Until then, agents cannot find anything in memory.
            </template>
          </p>
        </div>
        <BaseButton
          v-if="embReady && !visibleSections.includes('embedding-model')"
          size="sm"
          :aria-expanded="embExpanded"
          :disabled="embSaving || embProbing"
          @click="embEditing = !embEditing"
        >
          {{ embEditing ? 'Close' : 'Change model' }}
        </BaseButton>
      </div>

      <div v-if="embExpanded">
        <div class="flex items-center justify-between gap-3 mb-1">
          <label class="block text-xs text-ink-secondary">Model</label>
          <span
            v-if="embDimensions"
            class="text-xs text-ink-muted whitespace-nowrap"
          >
            {{ embDimensions }} dimensions
          </span>
        </div>
        <div class="flex gap-2">
          <ProviderModelSelect
            class="flex-1"
            :provider-id="embProviderId"
            :model-value="embModel"
            :providers="providerStore.providers"
            model-type="embedding"
            :include-provider-default="false"
            hide-empty-providers
            :refresh-key="embModelRefreshKey"
            placeholder="Select embedding model"
            :disabled="embSaving || embProbing"
            @change="changeEmbeddingModel"
          />
          <button
            :disabled="providerStore.providers.length === 0"
            class="px-3 py-2 bg-theme-700 hover:bg-theme-600 disabled:bg-theme-800 disabled:text-ink-faint text-theme-300 text-sm rounded-lg transition-colors"
            title="Refresh embedding models"
            aria-label="Refresh embedding models"
            @click="embModelRefreshKey += 1"
          >
            <Icon
              icon="lucide:refresh-cw"
              class="w-4 h-4"
            />
          </button>
        </div>
        <p
          v-if="hasLocalProvider"
          class="mt-1.5 text-xs text-ink-muted"
        >
          Local providers only list models they have installed. Add an embedding model there, such as mxbai-embed-large, then refresh.
        </p>
      </div>

      <p
        v-if="embError"
        class="rounded-lg border border-status-danger/25 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
        role="alert"
      >
        {{ embError }}
      </p>
      <div
        v-if="embProbing || embSaving || (!embConfigured && embModel)"
        class="flex items-center justify-between gap-3"
      >
        <SettingsPersistenceStatus
          state="saving"
          :class="{ invisible: !embProbing && !embSaving }"
          :message="embProbing ? 'Checking the model…' : ''"
        />
        <!-- The suggested model is not in use yet. -->
        <BaseButton
          v-if="!embConfigured"
          variant="primary"
          :disabled="embSaving || embProbing"
          @click="saveEmbeddings"
        >
          Use this model
        </BaseButton>
      </div>
    </BaseCard>

    <!-- Past conversation search -->
    <BaseCard
      v-if="showSection('conversation-search')"
      class="p-6 space-y-4"
    >
      <div class="flex items-start justify-between">
        <div>
          <h3 class="text-sm font-medium text-theme-200 flex items-center gap-2">
            <Icon
              icon="lucide:messages-square"
              class="w-5 h-5"
            />
            Past conversations
          </h3>
          <p class="text-xs text-ink-muted mt-1">
            Lets the assistant search your earlier chats, so it can pick up what you discussed before.
            Cyno can search all of them, an agent only its own. Works in chats with memory; incognito chats are left out.
          </p>
        </div>
        <ToggleSwitch
          :model-value="conversationSearchEnabled"
          label="Let models search past conversations"
          :disabled="!conversationSearchLoaded || conversationSearchStatus === 'saving'"
          class="shrink-0 ml-4"
          @update:model-value="saveConversationSearch"
        />
      </div>
      <SettingsPersistenceStatus
        :state="conversationSearchStatus"
      />
    </BaseCard>

    <!-- Dream Mode -->
    <BaseCard
      v-if="showSection('dream-mode')"
      class="p-6 space-y-4 bg-dream-card"
    >
      <div>
        <h3 class="text-sm font-medium text-white flex items-center gap-2">
          <Icon
            icon="lucide:moon-star"
            class="w-5 h-5"
          />
          Dream Mode
        </h3>
        <p class="text-xs text-white/75 mt-1">
          Learns from your chats: once a chat has been quiet for 5 minutes, a model saves useful facts to memory.
          You can turn this off for single agents in their Memory tab. The extra requests may cause provider costs.
        </p>
      </div>
      <ProviderModelSelect
        :provider-id="dream.providerId"
        :model-value="dream.model"
        :disabled="!dreamLoaded || dreamStatus === 'saving'"
        :providers="providerStore.providers"
        include-default
        default-label="Off (no Dream model)"
        default-icon="lucide:circle-off"
        placeholder="Select Dream provider and model"
        @change="saveDream"
      />
      <p
        v-if="dreamError"
        role="alert"
        class="text-xs text-status-danger"
      >
        {{ dreamError }}
      </p>
      <SettingsPersistenceStatus :state="dreamStatus" />
    </BaseCard>

    <AdvancedSection
      v-if="showSection('reranker')"
      :open="visibleSections.includes('reranker')"
      :changed="savedRerank.enabled ? 1 : 0"
    >
      <BaseCard class="p-5 space-y-4">
        <div class="flex items-center justify-between">
          <div class="flex items-start gap-3 min-w-0">
            <div class="w-9 h-9 rounded-lg bg-theme-900 flex items-center justify-center shrink-0">
              <Icon
                icon="lucide:list-filter"
                class="w-5 h-5 text-ink-secondary"
              />
            </div>
            <div>
              <h3 class="text-sm font-medium text-theme-200">
                Improve memory search results
              </h3>
              <p class="text-xs text-ink-muted mt-0.5">
                A ranking model from OpenRouter puts the best matches first. Adds one request to each search.
              </p>
            </div>
          </div>
          <ToggleSwitch
            :model-value="rerank.enabled"
            label="Enable memory reranking"
            :disabled="!rerankLoaded || rerankStatus === 'saving'"
            class="shrink-0 ml-4"
            @update:model-value="changeReranker({ enabled: $event })"
          />
        </div>

        <div
          v-if="rerank.enabled"
          class="space-y-3"
        >
          <FormField label="Ranking model">
            <ProviderModelSelect
              :provider-id="rerank.providerId"
              :model-value="rerank.model"
              :disabled="rerankStatus === 'saving'"
              :providers="openRouterProviders"
              model-type="reranker"
              :include-provider-default="false"
              placeholder="Select a ranking model"
              only-show-available-models
              @change="changeReranker($event)"
            />
            <p
              v-if="openRouterProviders.length === 0"
              class="text-xs text-status-warning mt-1"
            >
              This needs an OpenRouter provider. Add one under Providers.
            </p>
            <p
              v-else-if="rerankIncomplete"
              class="text-xs text-status-warning mt-1"
            >
              Choose a model to turn this on.
            </p>
          </FormField>
        </div>

        <ModelSettingsLink
          v-else
          text="When off, the helper model picks the memories, unless another model is chosen for it."
        />

        <p
          v-if="rerankError"
          role="alert"
          class="text-xs text-status-danger"
        >
          {{ rerankError }}
        </p>
        <SettingsPersistenceStatus :state="rerankStatus" />
      </BaseCard>
    </AdvancedSection>

    <!-- Model change confirmation modal -->
    <ModalDialog
      :show="showDropConfirm"
      title="Use another memory model?"
      icon="lucide:alert-triangle"
      icon-color="warning"
      @close="cancelDrop"
    >
      <p class="text-ink-secondary leading-relaxed">
        Memory search only works with notes prepared by the same model.
        <strong class="text-theme-200">Prepare all notes again</strong> keeps everything searchable.
        Without it, your notes stay saved, but search does not find them until they are indexed again.
      </p>

      <!-- Re-embed progress bar -->
      <div
        v-if="reembedProgress"
        class="mt-4 space-y-2"
      >
        <div class="flex items-center justify-between text-xs text-ink-secondary">
          <span>Preparing your notes…</span>
          <span>{{ reembedProgress.current }} / {{ reembedProgress.total }} ({{ reembedPercent }}%)</span>
        </div>
        <div class="w-full h-2 bg-theme-700 rounded-full overflow-hidden">
          <div
            class="h-full bg-accent-500 rounded-full transition-all duration-300"
            :style="{ width: `${reembedPercent}%` }"
          />
        </div>
      </div>

      <template #actions>
        <BaseButton
          variant="primary"
          size="lg"
          class="w-full"
          :disabled="embSaving"
          @click="confirmReembed"
        >
          {{ embSaving ? 'Preparing…' : 'Prepare all notes again' }}
        </BaseButton>
        <BaseButton
          variant="danger"
          size="lg"
          class="w-full"
          :disabled="embSaving"
          @click="confirmDrop"
        >
          {{ embSaving ? 'Saving…' : 'Change without preparing' }}
        </BaseButton>
        <BaseButton
          size="lg"
          class="w-full"
          :disabled="embSaving"
          @click="cancelDrop"
        >
          Cancel
        </BaseButton>
      </template>
    </ModalDialog>
  </div>
</template>

<style scoped>
.bg-dream-card {
  background: url("../../assets/img/settings/bg-dream.svg") no-repeat center;
  background-size: cover;
}

/*
.bg-knowledge-card
{
  background: url("../../assets/img/settings/bg-knowledge.png") no-repeat center center;
  background-size: cover;
  background-position: top center;
}
  */
</style>
