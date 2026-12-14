<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Icon } from '@iconify/vue'
import { api } from '../../api/client'
import { useProviderStore } from '../../stores/provider.store'
import BaseCard from '../shared/BaseCard.vue'
import FormField from '../shared/FormField.vue'
import ProviderModelSelect from '../shared/ProviderModelSelect.vue'
import SettingsPersistenceStatus, { type SettingsPersistenceState } from './SettingsPersistenceStatus.vue'

const providerStore = useProviderStore()
const reviewer = ref({ providerId: '', model: '' })
const loaded = ref(false)
const status = ref<SettingsPersistenceState>('idle')
const loadFailed = ref(false)

onMounted(async () => {
  try {
    const { settings } = await api.chat.getRunSettings()
    reviewer.value = { providerId: settings.reviewProviderId, model: settings.reviewModel }
    loaded.value = true
  } catch {
    loadFailed.value = true
  }
})

async function save(selection: { providerId: string; model: string }): Promise<void> {
  const previous = reviewer.value
  reviewer.value = selection
  status.value = 'saving'
  try {
    await api.chat.updateRunSettings({ reviewProviderId: selection.providerId, reviewModel: selection.model })
    status.value = 'saved'
  } catch {
    reviewer.value = previous
    status.value = 'error'
  }
}
</script>

<template>
  <BaseCard class="space-y-4 p-5">
    <div class="flex items-center gap-3">
      <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-theme-900">
        <Icon
          icon="lucide:shield-check"
          class="h-5 w-5 text-ink-secondary"
        />
      </div>
      <div>
        <h3 class="text-sm font-medium text-theme-200">
          Automatic review
        </h3>
        <p class="mt-0.5 text-xs text-ink-muted">
          In chats set to Auto, a model checks shell commands, deletions and external actions, and asks you when in doubt.
        </p>
      </div>
    </div>
    <FormField
      label="Reviewer model"
      hint="Applies to all chats, agents and sub-agents. Choose a model that is reliable at tool calls: a wrong decision can let a harmful command run."
    >
      <ProviderModelSelect
        :provider-id="reviewer.providerId"
        :model-value="reviewer.model"
        :providers="providerStore.providers"
        :disabled="!loaded || status === 'saving'"
        include-default
        default-label="Use chat model"
        placeholder="Use chat model"
        @change="save"
      />
    </FormField>
    <SettingsPersistenceStatus
      v-if="loadFailed"
      state="error"
      message="Could not load the reviewer model."
    />
    <SettingsPersistenceStatus
      v-else
      :state="status"
    />
  </BaseCard>
</template>
