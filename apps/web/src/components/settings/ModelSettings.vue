<script setup lang="ts">
/** Which model does which job beside the replies. Each choice saves on its own. */
import { computed, onMounted, ref } from 'vue'
import { Icon } from '@iconify/vue'
import type { ChatRunSettings } from '@shared/types'
import { api } from '../../api/client'
import type { ModelListType } from '../../api/types'
import { useProviderStore } from '../../stores/provider.store'
import { shortModelLabel } from '../../utils/model-label'
import BaseCard from '../shared/BaseCard.vue'
import AdvancedSection from '../shared/AdvancedSection.vue'
import FormField from '../shared/FormField.vue'
import ProviderModelSelect from '../shared/ProviderModelSelect.vue'
import SettingsPersistenceStatus, { type SettingsPersistenceState } from './SettingsPersistenceStatus.vue'

interface Selection {
  providerId: string
  model: string
}

interface Job {
  id: string
  label: string
  description: string
  /** Why the job does not run at the moment. */
  off?: string
  /** What it uses without a model of its own. */
  fallback: string
  selection?: Selection
  modelTypes?: ModelListType[]
  /** Only OpenRouter has decision models; other providers would show empty lists. */
  decisionOnly?: boolean
  save?: (selection: Selection) => Promise<void>
  /** The settings section that decides it, for jobs that are not set here. */
  link?: { label: string; category: string }
}

const props = withDefaults(defineProps<{ visibleSections?: string[] }>(), { visibleSections: () => [] })
const showSection = (id: string) => props.visibleSections.length === 0 || props.visibleSections.includes(id)

const providerStore = useProviderStore()
const settings = ref<ChatRunSettings>()
const reranker = ref<Awaited<ReturnType<typeof api.memory.getRerankerConfig>>>()
const dream = ref<Selection>()
const loadFailed = ref(false)
/** The choice saved last, so its state shows next to it. */
const saved = ref<{ id: string; state: SettingsPersistenceState }>({ id: '', state: 'idle' })
const saving = computed(() => saved.value.state === 'saving')

onMounted(async () => {
  try {
    [settings.value, reranker.value, dream.value] = await Promise.all([
      api.chat.getRunSettings().then((result) => result.settings),
      api.memory.getRerankerConfig(),
      api.memory.getDreamConfig(),
    ])
  } catch {
    loadFailed.value = true
  }
})

async function save(id: string, request: () => Promise<void>): Promise<void> {
  saved.value = { id, state: 'saving' }
  try {
    await request()
    saved.value = { id, state: 'saved' }
  } catch {
    saved.value = { id, state: 'error' }
  }
}

const saveRunSettings = (id: string, changes: Partial<ChatRunSettings>) => save(id, async () => {
  settings.value = (await api.chat.updateRunSettings(changes)).settings
})

const saveCuration = ({ providerId, model }: Selection) => save('memories', async () => {
  reranker.value = await api.memory.configureReranker({ curationProviderId: providerId, curationModel: model })
})

function modelName({ providerId, model }: Selection): string {
  const provider = providerStore.providers.find((item) => item.id === providerId)
  return provider ? shortModelLabel(model || provider.defaultModel || provider.name) : ''
}

const helper = computed<Selection>(() => ({
  providerId: settings.value?.helperProviderId ?? '',
  model: settings.value?.helperModel ?? '',
}))
/** Names the model behind the helper, which is the chat's own until one is chosen. */
const helperLabel = computed(() => `Helper model (${modelName(helper.value) || 'chat model'})`)

const jobs = computed<Job[]>(() => {
  const run = settings.value
  const memory = reranker.value
  if (!run || !memory || !dream.value) return []
  return [
    {
      id: 'titles',
      label: 'Chat titles',
      description: 'Names a new chat after your first message.',
      off: run.generateTitle ? '' : 'Off in Chat',
      fallback: helperLabel.value,
      selection: { providerId: run.titleProviderId, model: run.titleModel },
      save: ({ providerId, model }) => saveRunSettings('titles', { titleProviderId: providerId, titleModel: model }),
    },
    {
      id: 'quick-responses',
      label: 'Quick responses',
      description: 'Suggests follow-up messages after a reply.',
      off: run.generateQuickResponses ? '' : 'Off in Chat',
      fallback: helperLabel.value,
    },
    {
      id: 'routing',
      label: 'Tool and memory search',
      description: 'Plans which tools and memories a message needs. Agents can use a model of their own, under Advanced in the agent.',
      fallback: helperLabel.value,
    },
    {
      id: 'toolsets',
      label: 'Tool selection',
      description: 'Picks the tool groups a message needs. An OpenRouter decision model is fast and cheap.',
      fallback: 'Tool and memory search does this',
      selection: { providerId: run.toolsetProviderId, model: run.toolsetModel },
      modelTypes: ['decision'],
      decisionOnly: true,
      save: ({ providerId, model }) => saveRunSettings('toolsets', { toolsetProviderId: providerId, toolsetModel: model }),
    },
    {
      id: 'memories',
      label: 'Memory selection',
      description: 'Picks the memories that answer your message. OpenRouter decision models work too and are fast and cheap.',
      off: memory.enabled ? 'The reranker does this' : '',
      fallback: helperLabel.value,
      selection: { providerId: memory.curationProviderId ?? '', model: memory.curationModel },
      modelTypes: ['llm', 'decision'],
      save: saveCuration,
    },
    {
      id: 'schedules',
      label: 'Schedule conditions',
      description: 'Decides whether a scheduled run should notify you, if you set a condition. OpenRouter decision models work too and are fast and cheap.',
      fallback: helperLabel.value,
      selection: { providerId: run.conditionProviderId, model: run.conditionModel },
      modelTypes: ['llm', 'decision'],
      save: ({ providerId, model }) => saveRunSettings('schedules', { conditionProviderId: providerId, conditionModel: model }),
    },
    {
      id: 'summaries',
      label: 'Summaries of long chats',
      description: 'Replaces earlier messages when a chat no longer fits. What a weak model leaves out is lost to the chat.',
      off: run.contextStrategy === 'compact' ? '' : 'Only for /compact',
      fallback: 'Chat model',
      selection: { providerId: run.compactProviderId, model: run.compactModel },
      save: ({ providerId, model }) => saveRunSettings('summaries', { compactProviderId: providerId, compactModel: model }),
    },
    {
      id: 'review',
      label: 'Automatic review',
      description: 'Checks tool calls in chats set to Auto. Choose a reliable model: a wrong decision can let a harmful command run.',
      fallback: 'Chat model',
      selection: { providerId: run.reviewProviderId, model: run.reviewModel },
      save: ({ providerId, model }) => saveRunSettings('review', { reviewProviderId: providerId, reviewModel: model }),
    },
    {
      id: 'dream',
      label: 'Dream',
      description: 'Learns from your chats in the background. It only runs with a model of its own.',
      fallback: modelName(dream.value) || 'Off',
      link: { label: 'Change in Memory', category: 'memory' },
    },
    {
      id: 'dream-check',
      label: 'Dream check',
      description: 'Skips the Dream review of chats with nothing to remember. An OpenRouter decision model is fast and cheap, but it reads parts of every chat Dream would review.',
      off: dream.value.providerId ? '' : 'Dream is off',
      fallback: 'Review every chat',
      selection: { providerId: run.dreamCheckProviderId, model: run.dreamCheckModel },
      modelTypes: ['decision'],
      decisionOnly: true,
      save: ({ providerId, model }) => saveRunSettings('dream-check', { dreamCheckProviderId: providerId, dreamCheckModel: model }),
    },
  ]
})
const openRouterProviders = computed(() => providerStore.providers.filter(({ type }) => type === 'openrouter'))
const ownModels = computed(() => jobs.value.filter((job) => job.selection?.providerId).length)
</script>

<template>
  <div class="space-y-4">
    <SettingsPersistenceStatus
      v-if="loadFailed"
      state="error"
      message="Could not load the model settings."
    />

    <BaseCard
      v-if="showSection('helper-model')"
      class="space-y-4 p-5"
    >
      <div class="flex items-center gap-3">
        <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-theme-900">
          <Icon
            icon="lucide:sparkles"
            class="h-5 w-5 text-ink-secondary"
          />
        </div>
        <div>
          <h3 class="text-sm font-medium text-theme-200">
            Helper model
          </h3>
          <p class="mt-0.5 text-xs text-ink-muted">
            Does the small jobs around your chats: titles, quick responses, finding tools and memories, and schedule conditions.
          </p>
        </div>
      </div>
      <FormField
        label="Model"
        hint="A fast, inexpensive model that can use tools is enough. It reads parts of every chat, also of those with a local model."
      >
        <ProviderModelSelect
          :provider-id="helper.providerId"
          :model-value="helper.model"
          :providers="providerStore.providers"
          :disabled="!settings || saving"
          include-default
          default-label="Use chat model"
          placeholder="Use chat model"
          @change="saveRunSettings('helper', { helperProviderId: $event.providerId, helperModel: $event.model })"
        />
      </FormField>
      <SettingsPersistenceStatus :state="saved.id === 'helper' ? saved.state : 'idle'" />
    </BaseCard>

    <AdvancedSection
      v-if="showSection('job-models') && jobs.length"
      :open="visibleSections.includes('job-models')"
      label="Advanced: model for each job"
      :changed="ownModels"
    >
      <BaseCard class="divide-y divide-theme-700 px-5">
        <div
          v-for="job in jobs"
          :key="job.id"
          :data-job="job.id"
          class="grid gap-x-6 gap-y-2 py-4 md:grid-cols-2 md:items-center"
        >
          <div class="min-w-0">
            <h4 class="flex flex-wrap items-center gap-x-2 text-sm font-medium text-theme-200">
              {{ job.label }}
              <span
                v-if="job.off"
                class="rounded-full bg-theme-900 px-2 py-0.5 text-[11px] font-normal text-ink-muted"
              >{{ job.off }}</span>
            </h4>
            <p class="mt-0.5 text-xs leading-relaxed text-ink-muted">
              {{ job.description }}
            </p>
          </div>
          <div class="min-w-0">
            <ProviderModelSelect
              v-if="job.selection && job.save"
              :aria-label="`Model for ${job.label}`"
              :provider-id="job.selection.providerId"
              :model-value="job.selection.model"
              :providers="job.decisionOnly ? openRouterProviders : providerStore.providers"
              :model-types="job.modelTypes"
              :disabled="saving"
              include-default
              :default-label="job.fallback"
              :placeholder="job.fallback"
              @change="job.save"
            />
            <p
              v-else
              class="flex flex-wrap items-center gap-x-3 text-sm text-ink-secondary md:px-3"
            >
              {{ job.fallback }}
              <RouterLink
                v-if="job.link"
                :to="{ name: 'settings', query: { category: job.link.category } }"
                class="text-xs text-accent-fg hover:underline"
              >
                {{ job.link.label }}
              </RouterLink>
            </p>
            <SettingsPersistenceStatus
              class="mt-1.5"
              :state="saved.id === job.id ? saved.state : 'idle'"
            />
          </div>
        </div>
      </BaseCard>
      <p class="px-1 text-xs leading-relaxed text-ink-muted">
        Embedding and reranking models are set in
        <RouterLink
          :to="{ name: 'settings', query: { category: 'memory' } }"
          class="text-accent-fg hover:underline"
        >
          Memory
        </RouterLink>
        and the transcription model in
        <RouterLink
          :to="{ name: 'settings', query: { category: 'speech-to-text' } }"
          class="text-accent-fg hover:underline"
        >
          Voice
        </RouterLink>
      </p>
    </AdvancedSection>
  </div>
</template>
