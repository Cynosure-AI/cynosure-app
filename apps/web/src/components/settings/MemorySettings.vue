<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useProviderStore } from '../../stores/provider.store'
import { api } from '../../api/client'
import { Icon } from '@iconify/vue'
import FormField from '../shared/FormField.vue'
import BaseButton from '../shared/BaseButton.vue'
import ModalDialog from '../shared/ModalDialog.vue'
import ProviderModelSelect from '../shared/ProviderModelSelect.vue'
import BaseCard from '../shared/BaseCard.vue'
import ToggleSwitch from '../shared/ToggleSwitch.vue'
import SettingsSubheading from './SettingsSubheading.vue'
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

function showAnySection(ids: string[]): boolean {
  return ids.some(showSection)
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

// Reranker state. The curation model is used instead while reranking is off; empty = conversation model.
const rerank = ref({ enabled: false, providerId: '', model: '', curationProviderId: '', curationModel: '' })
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
    curationProviderId: config.curationProviderId || '',
    curationModel: config.curationModel || '',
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
    savedRerank.value = rerankFrom(await api.memory.configureReranker({
      ...rerank.value,
      providerId: rerank.value.providerId || undefined,
      curationProviderId: rerank.value.curationProviderId || undefined,
    }))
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
    <SettingsSubheading
      v-if="showAnySection(['embedding-model', 'reranker'])"
      label="Retrieval"
    />

    <!-- Embedding Model -->
    <BaseCard
      v-if="showSection('embedding-model')"
      class="p-5 space-y-4"
    >
      <div class="flex items-start gap-3">
        <div class="w-9 h-9 rounded-lg bg-theme-900 flex items-center justify-center shrink-0">
          <Icon
            icon="lucide:layers"
            class="w-5 h-5 text-ink-secondary"
          />
        </div>
        <div>
          <h3 class="text-sm font-medium text-theme-200">
            Embedding Model
          </h3>
          <p class="text-xs text-ink-muted mt-0.5">
            Select the model for vector embeddings. Changing the model will offer to re-embed existing memories or drop them.
            For local embeddings, <span class="text-theme-300 font-medium">mxbai-embed-large</span> gives the best retrieval quality.
          </p>
        </div>
      </div>

      <div>
        <div class="flex items-center justify-between gap-3 mb-1">
          <label class="block text-xs text-ink-secondary">Model</label>
          <span
            v-if="embDimensions"
            class="text-[11px] text-ink-muted whitespace-nowrap"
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
          class="mt-1.5 text-[11px] text-ink-muted"
        >
          Local providers only list models they have installed. Add an embedding model there, then refresh.
        </p>
      </div>

      <p
        v-if="embError"
        class="rounded-lg border border-red-400/25 bg-red-400/10 px-3 py-2 text-xs text-status-danger"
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

    <!-- Reranking -->
    <BaseCard
      v-if="showSection('reranker')"
      class="p-5 space-y-4"
    >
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
              Retrieval Reranker
            </h3>
            <p class="text-xs text-ink-muted mt-0.5">
              Optionally send the best hybrid-search candidates to an OpenRouter rerank model before memory is injected into chat context.
              This can improve relevance at the cost of one extra search request.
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
        <FormField label="OpenRouter Provider / Model">
          <ProviderModelSelect
            :provider-id="rerank.providerId"
            :model-value="rerank.model"
            :disabled="rerankStatus === 'saving'"
            :providers="openRouterProviders"
            model-type="reranker"
            :include-provider-default="false"
            placeholder="Select OpenRouter rerank model"
            only-show-available-models
            @change="changeReranker($event)"
          />
          <p
            v-if="openRouterProviders.length === 0"
            class="text-xs text-status-warning mt-1"
          >
            Add an OpenRouter provider before enabling reranking.
          </p>
          <p
            v-else-if="rerankIncomplete"
            class="text-xs text-status-warning mt-1"
          >
            Choose a model to turn reranking on.
          </p>
        </FormField>
      </div>

      <FormField
        v-else
        label="Curation Model"
        hint="Without a reranker, this model reviews the retrieved candidates and picks the memories to inject. OpenRouter decision models are listed too: they judge each candidate directly and are fast and cheap, but cannot suggest a retry query."
      >
        <ProviderModelSelect
          :provider-id="rerank.curationProviderId"
          :model-value="rerank.curationModel"
          :disabled="!rerankLoaded || rerankStatus === 'saving'"
          :providers="providerStore.providers"
          :model-types="['llm', 'decision']"
          :include-provider-default="false"
          include-default
          default-label="Use conversation model"
          placeholder="Use conversation model"
          @change="changeReranker({ curationProviderId: $event.providerId, curationModel: $event.model })"
        />
      </FormField>

      <p
        v-if="rerankError"
        role="alert"
        class="text-xs text-status-danger"
      >
        {{ rerankError }}
      </p>
      <SettingsPersistenceStatus :state="rerankStatus" />
    </BaseCard>

    <SettingsSubheading
      v-if="showAnySection(['dream-mode', 'conversation-search'])"
      label="Building Knowledge"
    />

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
            Past Conversations
          </h3>
          <p class="text-xs text-ink-muted mt-1">
            Gives models two read-only tools to search your earlier conversations and read the messages around a match,
            so they can pick up what was discussed before. Cyno can search all conversations; an agent only its own.
            Only offered in chats with memory enabled. Incognito chats are never searched and never get these tools.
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
        <h3 class="text-sm font-medium text-gray-200 flex items-center gap-2">
          <Icon
            icon="lucide:moon-star"
            class="w-5 h-5"
          />
          Dream Mode
        </h3>
        <p class="text-xs text-gray-500 mt-1">
          Automatically reviews new conversations to learn useful facts and update memory. Whether a conversation is reviewed follows the
          Dreaming option of its agent or the default chat, which scheduled runs and projects inherit.
          Checks every minute after a conversation has been inactive for 5 minutes, while the server is running.
          Uses model requests and may incur provider costs. Existing history is used only as context.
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
    
    <!-- Model change confirmation modal -->
    <ModalDialog
      :show="showDropConfirm"
      title="Embedding Model Changed"
      icon="lucide:alert-triangle"
      icon-color="amber"
      @close="cancelDrop"
    >
      <p class="text-ink-secondary leading-relaxed">
        Changing the embedding provider or model makes existing vectors incompatible.
        You can <strong class="text-theme-200">re-embed</strong> all stored memories with the new model to preserve your data,
        or <strong class="text-theme-200">drop</strong> all vectors and re-upload files manually.
      </p>

      <!-- Re-embed progress bar -->
      <div
        v-if="reembedProgress"
        class="mt-4 space-y-2"
      >
        <div class="flex items-center justify-between text-xs text-ink-secondary">
          <span>Re-embedding...</span>
          <span>{{ reembedProgress.current }} / {{ reembedProgress.total }} chunks ({{ reembedPercent }}%)</span>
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
          {{ embSaving ? 'Re-Embedding...' : 'Re-Embed All Memories' }}
        </BaseButton>
        <button
          :disabled="embSaving"
          class="w-full px-4 py-3 bg-amber-600 hover:bg-amber-500 disabled:bg-theme-700 text-white rounded-xl text-center font-medium transition-colors"
          @click="confirmDrop"
        >
          {{ embSaving ? 'Saving...' : 'Drop & Save' }}
        </button>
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
