<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import { api } from '../../api/client'
import type { AgentDefinition, ChannelDefinition, ChannelType } from '../../api/types'
import FormField from '../../components/shared/FormField.vue'
import TextField from '../../components/shared/TextField.vue'
import PageHeader from '../../components/shared/PageHeader.vue'
import AgentSelect from '../../components/shared/AgentSelect.vue'
import MultiSelect from '../../components/shared/MultiSelect.vue'
import type { MultiSelectOption } from '../../components/shared/MultiSelect.vue'
import ToggleSwitch from '../../components/shared/ToggleSwitch.vue'
import BaseCard from '../../components/shared/BaseCard.vue'
import SaveBar from '../../components/shared/SaveBar.vue'
import { useCynoStore } from '../../stores/cyno.store'

const cyno = useCynoStore()

const props = defineProps<{
  channelId: string
}>()

const emit = defineEmits<{
  close: []
  saved: [channel: ChannelDefinition]
  'dirty-change': [dirty: boolean]
}>()

const channel = ref<ChannelDefinition | null>(null)
const allAgents = ref<AgentDefinition[]>([])
const loading = ref(true)
const saving = ref(false)
const testing = ref(false)
const saveError = ref('')
const testResult = ref<{ success: boolean; username?: string; error?: string } | null>(null)

const dlgName = ref('')
const dlgAgentId = ref('')
const dlgBotToken = ref('')
const dlgAppToken = ref('')
const dlgEnabled = ref(true)
const dlgAllowedAgentIds = ref<string[]>([])
const dlgAllowedUserIds = ref('')
/** Matches the server default for channels saved without the setting. */
const DEFAULT_SESSION_IDLE_HOURS = 4
const dlgSessionIdleHours = ref<number | ''>(DEFAULT_SESSION_IDLE_HOURS)
const draftBaseline = ref('')

const agentOptions = computed<MultiSelectOption[]>(() =>
  allAgents.value.map(a => ({ value: a.id, label: a.name }))
)

function parseUserIds(value: string): string[] {
  return [...new Set(value.split(/[\s,]+/).map(id => id.trim()).filter(id => /^\d+$/.test(id) && id !== '0'))]
}

const channelTypeOptions = [
  { value: 'telegram' as ChannelType, label: 'Telegram', icon: 'mdi:telegram', color: 'sky' },
  { value: 'discord' as ChannelType, label: 'Discord', icon: 'ic:baseline-discord', color: 'indigo' },
  { value: 'slack' as ChannelType, label: 'Slack', icon: 'mdi:slack', color: 'purple' }
]

const channelTypeMeta = computed(() => {
  const type = channel.value?.type
  return channelTypeOptions.find(opt => opt.value === type) || channelTypeOptions[0]
})

const selectedAgent = computed(() =>
  allAgents.value.find(a => a.id === dlgAgentId.value)
)

const stateMeta = computed(() => {
  if (!dlgEnabled.value) {
    return {
      label: 'Disabled',
      description: 'This channel is disabled and will not listen for messages.',
      icon: 'lucide:pause-circle',
      color: 'text-ink-muted',
      bg: 'bg-theme-800',
      border: 'border-theme-700',
      spin: false,
    }
  }
  if (channel.value?.status?.connected) {
    return {
      label: 'Connected',
      description: 'This channel is online and listening for messages.',
      icon: 'lucide:radio',
      color: 'text-status-success',
      bg: 'bg-status-success/10',
      border: 'border-status-success/25',
      spin: false,
    }
  }
  if (channel.value?.status?.error) {
    return {
      label: 'Error',
      description: channel.value.status.error,
      icon: 'lucide:circle-alert',
      color: 'text-status-danger',
      bg: 'bg-status-danger/10',
      border: 'border-status-danger/25',
      spin: false,
    }
  }
  return {
    label: 'Starting',
    description: 'This channel is enabled and waiting for a connection.',
    icon: 'lucide:loader-2',
    color: 'text-status-warning',
    bg: 'bg-status-warning/10',
    border: 'border-status-warning/25',
    spin: true,
  }
})

/** What is missing before the channel can be saved or tested. */
const problem = computed(() => {
  const type = channel.value?.type
  if (!dlgName.value.trim()) return 'Enter a name.'
  if ((type === 'telegram' || type === 'discord') && !parseUserIds(dlgAllowedUserIds.value).length) return 'Enter at least one allowed user ID.'
  if (!dlgBotToken.value.trim()) return 'Enter the bot token.'
  if (type === 'slack' && !dlgAppToken.value.trim()) return 'Enter the app token.'
  return ''
})

const serializedDraft = computed(() => JSON.stringify({
  name: dlgName.value,
  agentId: dlgAgentId.value,
  botToken: dlgBotToken.value,
  appToken: dlgAppToken.value,
  enabled: dlgEnabled.value,
  allowedAgentIds: dlgAllowedAgentIds.value,
  allowedUserIds: dlgAllowedUserIds.value,
  sessionIdleHours: dlgSessionIdleHours.value,
}))
const isDirty = computed(() => !loading.value && serializedDraft.value !== draftBaseline.value)

function populateFields(ch: ChannelDefinition) {
  dlgName.value = ch.name || ''
  dlgAgentId.value = ch.agentId
  dlgBotToken.value = (ch.config.botToken as string) || ''
  dlgAppToken.value = (ch.config.appToken as string) || ''
  dlgAllowedAgentIds.value = (ch.config.allowedAgentIds as string[]) || []
  dlgAllowedUserIds.value = Array.isArray(ch.config.allowedUserIds)
    ? ch.config.allowedUserIds.map(String).join(', ')
    : ''
  dlgSessionIdleHours.value = typeof ch.config.sessionIdleHours === 'number' ? ch.config.sessionIdleHours : DEFAULT_SESSION_IDLE_HOURS
  dlgEnabled.value = ch.enabled
  testResult.value = null
  draftBaseline.value = serializedDraft.value
  saveError.value = ''
}

function buildConfig(): Record<string, unknown> {
  const config: Record<string, unknown> = {}
  if (!channel.value) return config

  if (channel.value.type === 'telegram' || channel.value.type === 'discord') {
    config.botToken = dlgBotToken.value.trim()
  }
  if (channel.value.type === 'telegram' || channel.value.type === 'discord') {
    config.allowedUserIds = parseUserIds(dlgAllowedUserIds.value)
  }
  if (channel.value.type === 'slack') {
    config.botToken = dlgBotToken.value.trim()
    config.appToken = dlgAppToken.value.trim()
  }
  if (dlgAllowedAgentIds.value.length > 0) {
    config.allowedAgentIds = dlgAllowedAgentIds.value
  }
  const idleHours = Number(dlgSessionIdleHours.value)
  config.sessionIdleHours = dlgSessionIdleHours.value !== '' && Number.isFinite(idleHours) && idleHours >= 0
    ? idleHours
    : DEFAULT_SESSION_IDLE_HOURS
  return config
}

async function loadChannel() {
  loading.value = true
  try {
    const [found, agents] = await Promise.all([
      api.channels.get(props.channelId),
      api.agents.list(),
    ])
    allAgents.value = agents
    channel.value = found
    populateFields(found)
  } catch {
    emit('close')
  } finally {
    loading.value = false
  }
}

async function save() {
  if (!channel.value || saving.value || problem.value || !isDirty.value) return
  saving.value = true
  saveError.value = ''
  try {
    const updated = await api.channels.update(props.channelId, {
      name: dlgName.value.trim(),
      agentId: dlgAgentId.value,
      config: buildConfig(),
      enabled: dlgEnabled.value,
    })
    channel.value = updated
    populateFields(updated)
    emit('saved', updated)
  } catch (error) {
    saveError.value = `Changes were not saved: ${error instanceof Error ? error.message : String(error)}`
  } finally {
    saving.value = false
  }
}

async function testConnection() {
  if (!channel.value) return
  testing.value = true
  testResult.value = null
  try {
    testResult.value = await api.channels.testConfig({
      type: channel.value.type,
      agentId: dlgAgentId.value || channel.value.agentId,
      config: buildConfig(),
    })
  } catch (err) {
    testResult.value = { success: false, error: (err as Error).message }
  } finally {
    testing.value = false
  }
}

watch(() => props.channelId, loadChannel, { immediate: true })
watch(isDirty, (dirty) => emit('dirty-change', dirty), { immediate: true })
</script>

<template>
  <div class="mx-auto max-w-3xl">
    <div
      v-if="loading"
      class="text-center py-12 text-ink-secondary"
    >
      Loading...
    </div>

    <template v-else-if="channel">
      <PageHeader
        embedded
        :title="channel.name || 'Unnamed channel'"
        :description="`Agent: ${selectedAgent?.name || channel.agentId || cyno.name}`"
        :back-to="{ name: 'settings-channels' }"
        back-label="Channels"
      >
        <template #icon>
          <div
            class="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg"
            :class="channel.type === 'telegram' ? 'bg-hue-sky/20' : channel.type === 'discord' ? 'bg-hue-indigo/20' : 'bg-hue-violet/20'"
          >
            <Icon
              :icon="channelTypeMeta.icon"
              class="h-6 w-6"
              :class="channel.type === 'telegram' ? 'text-hue-sky' : channel.type === 'discord' ? 'text-hue-indigo' : 'text-hue-violet'"
            />
          </div>
        </template>
      </PageHeader>

      <div class="space-y-4">
        <!-- Identity: Name + Agent -->
        <BaseCard class="p-5 space-y-4">
          <div class="flex items-center gap-2">
            <Icon
              icon="lucide:tag"
              class="w-4 h-4 text-status-info"
            />
            <h3 class="text-sm font-medium text-theme-200">
              Identity
            </h3>
          </div>
          <FormField label="Name">
            <TextField
              v-model="dlgName"
              placeholder="e.g. Support Bot"
            />
          </FormField>
          <FormField label="Agent">
            <AgentSelect
              v-model="dlgAgentId"
              :agents="allAgents"
              include-default
              :default-label="cyno.name"
              :default-img-src="cyno.brandIconUrl"
              agents-group-label="Agents"
              placeholder="Select an agent…"
            />
          </FormField>
        </BaseCard>

        <!-- Platform (read-only) -->
        <BaseCard class="p-5">
          <div class="flex items-center gap-2 mb-1">
            <Icon
              icon="lucide:plug"
              class="w-4 h-4 text-hue-violet"
            />
            <h3 class="text-sm font-medium text-theme-200">
              Platform
            </h3>
          </div>
          <p class="text-xs text-ink-muted leading-relaxed mb-4">
            The messaging platform for this channel. Cannot be changed after creation.
          </p>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="opt in channelTypeOptions"
              :key="opt.value"
              type="button"
              disabled
              class="flex items-center gap-2 px-4 py-2.5 rounded-lg border text-sm transition-colors"
              :class="channel.type === opt.value
                ? 'border-accent-500 bg-accent-500/10 text-accent-fg'
                : 'border-theme-700 bg-theme-900 text-ink-muted opacity-40'"
            >
              <Icon
                :icon="opt.icon"
                class="w-5 h-5"
              />
              {{ opt.label }}
            </button>
          </div>
        </BaseCard>

        <!-- Credentials -->
        <BaseCard class="p-5 space-y-4">
          <div class="flex items-center gap-2">
            <Icon
              icon="lucide:key-round"
              class="w-4 h-4 text-status-warning"
            />
            <h3 class="text-sm font-medium text-theme-200">
              Credentials
            </h3>
          </div>

          <template v-if="channel.type === 'telegram'">
            <FormField
              label="Allowed Telegram User IDs"
              hint="Required. Only these numeric Telegram user IDs can use the bot. Separate multiple IDs with commas. Group chats are blocked."
            >
              <TextField
                v-model="dlgAllowedUserIds"
                inputmode="numeric"
                placeholder="e.g. 123456789"
                mono
              />
            </FormField>
            <FormField label="Bot Token">
              <template #hint>
                Get your bot token from <span class="text-ink-secondary">@BotFather</span> on Telegram.
              </template>
              <TextField
                v-model="dlgBotToken"
                type="password"
                placeholder="123456:ABC-DEF…"
              />
            </FormField>
          </template>

          <template v-else-if="channel.type === 'discord'">
            <FormField
              label="Allowed Discord User IDs"
              hint="Required. Only these Discord user IDs can message the bot or approve tools, in servers and DMs. Separate multiple IDs with commas."
            >
              <TextField
                v-model="dlgAllowedUserIds"
                inputmode="numeric"
                placeholder="e.g. 123456789012345678"
                mono
              />
            </FormField>
            <FormField
              label="Bot Token"
              hint="Ensure the Message Content intent is enabled in the Discord Developer Portal."
            >
              <TextField
                v-model="dlgBotToken"
                type="password"
                autocomplete="off"
                placeholder="MTIz…abc"
              />
            </FormField>
          </template>

          <template v-else-if="channel.type === 'slack'">
            <FormField label="Bot Token">
              <TextField
                v-model="dlgBotToken"
                type="password"
                placeholder="xoxb-…"
              />
            </FormField>
            <FormField label="App Token">
              <template #hint>
                Enable Socket Mode and generate an app-level token with <span class="text-ink-secondary">connections:write</span> scope.
              </template>
              <TextField
                v-model="dlgAppToken"
                type="password"
                placeholder="xapp-…"
              />
            </FormField>
          </template>
        </BaseCard>

        <!-- Allowed Agents -->
        <BaseCard class="p-5">
          <div class="flex items-center gap-2 mb-1">
            <Icon
              icon="lucide:users"
              class="w-4 h-4 text-status-success"
            />
            <h3 class="text-sm font-medium text-theme-200">
              Allowed Agents
            </h3>
          </div>
          <p class="text-xs text-ink-muted leading-relaxed mb-4">
            Restrict which agents users can switch to via commands. Leave empty to allow all agents.
          </p>
          <MultiSelect
            v-model="dlgAllowedAgentIds"
            :options="agentOptions"
            placeholder="All agents"
            aria-label="Allowed agents"
          />
        </BaseCard>

        <!-- Conversations -->
        <BaseCard class="p-5">
          <div class="flex items-center gap-2 mb-1">
            <Icon
              icon="lucide:message-square-dashed"
              class="w-4 h-4 text-accent-fg"
            />
            <h3 class="text-sm font-medium text-theme-200">
              Conversations
            </h3>
          </div>
          <p class="text-xs text-ink-muted leading-relaxed mb-4">
            A chat ends on its own after this many hours without a message from you, so old topics don't carry into new ones.
            Reply to an earlier message to pick that conversation back up. Set 0 to keep chats until <span class="font-mono text-ink-secondary">/new</span>.
          </p>
          <FormField label="Start a new chat after (hours idle)">
            <TextField
              v-model.number="dlgSessionIdleHours"
              type="number"
              min="0"
              step="0.5"
              inputmode="decimal"
              class="w-32"
            />
          </FormField>
        </BaseCard>

        <!-- Status & Connection -->
        <BaseCard class="p-5">
          <div class="flex items-center gap-2 mb-1">
            <Icon
              icon="lucide:radio"
              class="w-4 h-4 text-status-success"
            />
            <h3 class="text-sm font-medium text-theme-200">
              Status
            </h3>
          </div>
          <p class="text-xs text-ink-muted leading-relaxed mb-4">
            Enable or disable this channel, and test the connection with the current credentials.
          </p>

          <div class="space-y-3">
            <div class="flex items-start justify-between gap-4">
              <div class="min-w-0">
                <p class="text-sm font-medium text-theme-200">
                  Enabled / State
                </p>
                <p class="text-xs text-ink-muted">
                  Start listening for messages on this channel.
                </p>
              </div>
              <ToggleSwitch
                v-model="dlgEnabled"
                label="Enable channel"
                size="md"
                color="success"
                class="mt-0.5 shrink-0"
              />
            </div>
            <div
              class="flex min-w-0 items-center gap-2 rounded-lg border px-3 py-2"
              :class="[stateMeta.border, stateMeta.bg]"
            >
              <Icon
                :icon="stateMeta.icon"
                class="w-4 h-4 shrink-0"
                :class="[stateMeta.color, { 'animate-spin': stateMeta.spin }]"
              />
              <div class="min-w-0">
                <p
                  class="text-sm font-medium leading-tight"
                  :class="stateMeta.color"
                >
                  {{ stateMeta.label }}
                </p>
                <p class="truncate text-[11px] text-ink-muted leading-tight">
                  {{ stateMeta.description }}
                </p>
              </div>
            </div>
          </div>

          <div class="mt-4 pt-4 border-t border-theme-700 flex items-center justify-between gap-4">
            <p class="text-xs text-ink-muted">
              Verify that the bot token(s) are valid and the bot can connect.
            </p>
            <button
              :disabled="testing || Boolean(problem)"
              class="flex items-center gap-2 px-3 py-2 rounded-lg border text-sm transition-colors disabled:opacity-40 shrink-0"
              :class="testResult?.success
                ? 'border-status-success/30 bg-status-success/5 text-status-success'
                : testResult && !testResult.success
                  ? 'border-status-danger/30 bg-status-danger/5 text-status-danger'
                  : 'border-theme-700 bg-theme-900 text-ink-secondary hover:text-theme-200 hover:border-theme-600'"
              @click="testConnection"
            >
              <Icon
                :icon="testing ? 'lucide:loader-2' : testResult?.success ? 'lucide:check-circle' : 'lucide:zap'"
                class="w-4 h-4"
                :class="{ 'animate-spin': testing }"
              />
              <template v-if="testing">
                Testing...
              </template>
              <template v-else-if="testResult?.success">
                Connected as @{{ testResult.username }}
              </template>
              <template v-else-if="testResult && !testResult.success">
                {{ testResult.error }}
              </template>
              <template v-else>
                Test Connection
              </template>
            </button>
          </div>

          <div
            v-if="channel.status?.error"
            class="mt-3 rounded-lg border border-status-danger/20 bg-status-danger/5 px-3 py-2 text-sm text-status-danger"
          >
            {{ channel.status.error }}
          </div>
        </BaseCard>
      </div>

      <SaveBar
        :dirty="isDirty"
        :saving="saving"
        :error="saveError"
        :problem="problem"
        @save="save"
        @discard="populateFields(channel)"
      />
    </template>
  </div>
</template>
