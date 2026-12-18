<script setup lang="ts">
import { ref, watch, computed, onMounted } from "vue";
import type { AgentDefinition } from "../../api/types";
import { Icon } from "@iconify/vue";
import FormField from "../shared/FormField.vue";
import TextField from "../shared/TextField.vue";
import ToggleSwitch from "../shared/ToggleSwitch.vue";
import ProviderModelSelect from "../shared/ProviderModelSelect.vue";
import ReasoningSlider from "../shared/ReasoningSlider.vue";
import { useProviderStore } from "../../stores/provider.store";

/** `cyno` edits the default assistant, which only has a reasoning level here. */
const props = defineProps<{ agent: AgentDefinition; cyno?: boolean }>();
const emit = defineEmits<{
  update: [field: string, value: unknown];
  updateReasoning: [enabled: boolean, effort: AgentDefinition['reasoningEffort']];
}>();

const AGENT_ROUTER_PROVIDER = "__agent_provider__";
const AGENT_ROUTER_MODEL = "__agent_model__";

const providerStore = useProviderStore();
const MIN_CONTEXT_TOKENS = 2048;
const DEFAULT_CONTEXT_TOKENS = 30720;
const CONTEXT_TOKEN_STEP = 2048;
const DEFAULT_MAX_CONTEXT_TOKENS = 262144;
const autoRouterLeadingSelections = [
  {
    providerId: AGENT_ROUTER_PROVIDER,
    model: AGENT_ROUTER_MODEL,
    label: "Use helper model",
    iconName: "lucide:sparkles",
  },
];

const REASONING_LEVELS: Array<{
  value: AgentDefinition['reasoningEffort'] | 'off';
  label: string;
  description: string;
}> = [
  { value: 'off', label: 'Off', description: 'Disables reasoning when the selected model permits it. Also disables the task planner.' },
  { value: 'minimal', label: 'Minimal', description: 'Minimal reasoning for the lowest latency and token use.' },
  { value: 'low', label: 'Low', description: 'Quick reasoning for straightforward tasks.' },
  { value: 'medium', label: 'Medium', description: 'Balanced reasoning, speed, and token use.' },
  { value: 'high', label: 'High', description: 'Deep reasoning for complex tasks.' },
  { value: 'xhigh', label: 'Extra high', description: 'Extra reasoning for especially difficult tasks.' },
  { value: 'max', label: 'Maximum', description: "The provider's maximum available reasoning effort." },
];
const selectedReasoning = computed(() => props.agent.thinkingEnabled === false ? 'off' : props.agent.reasoningEffort || 'medium');
const selectedReasoningOption = computed(() => REASONING_LEVELS.find(level => level.value === selectedReasoning.value) || REASONING_LEVELS[3]);

function onReasoningChange(value: AgentDefinition['reasoningEffort'] | 'off'): void {
  const level = REASONING_LEVELS.find(item => item.value === value);
  if (!level) return;
  emit('updateReasoning', level.value !== 'off', level.value === 'off' ? props.agent.reasoningEffort || 'medium' : level.value);
}

onMounted(() => {
  if (providerStore.providers.length === 0) {
    providerStore.loadProviders();
  }
});

function onAutoRouterSelection(selection: {
  providerId: string;
  model: string;
}): void {
  emit("update", "autoRouterProviderId", selection.providerId);
  emit("update", "autoRouterModel", selection.model);
}

// ── Chat length limit: local state ──
const maxCtxEnabled = computed(
  () =>
    typeof props.agent.maxContextTokens === "number" &&
    props.agent.maxContextTokens > 0,
);
const maxCtxInput = ref<number | "">(props.agent.maxContextTokens ?? "");
const maxCtxSliderMax = computed(() => {
  const value =
    typeof maxCtxInput.value === "number" ? maxCtxInput.value : DEFAULT_CONTEXT_TOKENS;
  return Math.max(DEFAULT_MAX_CONTEXT_TOKENS, Math.ceil(value / CONTEXT_TOKEN_STEP) * CONTEXT_TOKEN_STEP);
});

watch(
  () => props.agent.maxContextTokens,
  (v) => {
    maxCtxInput.value = typeof v === "number" && v > 0 ? v : "";
  },
);

function onMaxCtxToggle(enabled: boolean) {
  if (enabled) {
    const val = Number(maxCtxInput.value) || DEFAULT_CONTEXT_TOKENS;
    maxCtxInput.value = val;
    emit("update", "maxContextTokens", val);
  } else {
    maxCtxInput.value = "";
    emit("update", "maxContextTokens", null);
  }
}

function onMaxCtxBlur() {
  const val = Number(maxCtxInput.value);
  if (val >= MIN_CONTEXT_TOKENS) {
    const rounded = Math.round(val / CONTEXT_TOKEN_STEP) * CONTEXT_TOKEN_STEP;
    maxCtxInput.value = rounded;
    emit("update", "maxContextTokens", rounded);
  } else {
    maxCtxInput.value = "";
    emit("update", "maxContextTokens", null);
  }
}

function onMaxCtxSliderInput(event: Event) {
  const val = Number((event.target as HTMLInputElement).value);
  maxCtxInput.value = val;
  emit("update", "maxContextTokens", val);
}
</script>

<template>
  <div class="space-y-4">
    <!-- Reasoning -->
    <div class="bg-theme-800 border border-theme-700 rounded-xl p-5">
      <div class="flex items-center gap-2 mb-1">
        <Icon
          icon="lucide:lightbulb"
          class="w-4 h-4 text-hue-indigo"
        />
        <h3 class="text-sm font-medium text-theme-200">
          Reasoning level
        </h3>
      </div>
      <p class="text-xs text-ink-muted leading-relaxed">
        How much the model thinks before it answers. Higher levels help with hard questions, but take longer and cost more.
      </p>
      <div class="mt-4 max-w-md">
        <ReasoningSlider
          id="agent-reasoning-level"
          :model-value="selectedReasoning"
          :levels="REASONING_LEVELS"
          @update:model-value="onReasoningChange"
        />
        <p class="mt-3 min-h-4 text-xs text-ink-muted">
          {{ selectedReasoningOption.description }}
        </p>
      </div>
    </div>

    <!-- Auto-approve tools -->
    <div
      v-if="!cyno"
      class="bg-theme-800 border border-theme-700 rounded-xl p-5"
    >
      <div class="flex items-start justify-between gap-4">
        <div class="flex-1">
          <div class="flex items-center gap-2 mb-1">
            <Icon
              icon="lucide:shield-check"
              class="w-4 h-4 text-status-warning"
            />
            <h3 class="text-sm font-medium text-theme-200">
              Run all tools without asking
            </h3>
          </div>
          <p class="text-xs text-ink-muted leading-relaxed">
            Skips tool approval in chats, as a sub-agent and in scheduled runs.
            When off, the chat's permission mode and Settings → Tool permissions decide.
          </p>
        </div>
        <ToggleSwitch
          :model-value="agent.autoApproveTools"
          label="Run all tools without asking"
          color="warning"
          class="mt-0.5"
          @update:model-value="emit('update', 'autoApproveTools', $event)"
        />
      </div>
    </div>

    <!-- Context Routing -->
    <div
      v-if="!cyno"
      class="bg-theme-800 border border-theme-700 rounded-xl p-5"
    >
      <div class="flex items-center gap-2 mb-1">
        <Icon
          icon="lucide:sparkles"
          class="w-4 h-4 text-accent-fg"
        />
        <h3 class="text-sm font-medium text-theme-200">
          Model for finding tools and memories
        </h3>
      </div>
      <p class="text-xs text-ink-muted leading-relaxed">
        Picks the tools and memories each message needs. The helper model from Settings → Models
        does this unless you choose another.
      </p>

      <FormField
        class="mt-4"
        label="Model"
      >
        <ProviderModelSelect
          :provider-id="agent.autoRouterProviderId || AGENT_ROUTER_PROVIDER"
          :model-value="agent.autoRouterModel || AGENT_ROUTER_MODEL"
          :providers="providerStore.providers"
          :leading-selections="autoRouterLeadingSelections"
          placeholder="Use helper model"
          @change="onAutoRouterSelection"
        />
      </FormField>
    </div>

    <!-- Chat length limit -->
    <div
      v-if="!cyno"
      class="bg-theme-800 border border-theme-700 rounded-xl p-5"
    >
      <div class="flex items-start justify-between gap-4">
        <div class="flex-1">
          <div class="flex items-center gap-2 mb-1">
            <Icon
              icon="lucide:ruler"
              class="w-4 h-4 text-status-warning"
            />
            <h3 class="text-sm font-medium text-theme-200">
              Limit chat length sent to the model
            </h3>
          </div>
          <p class="text-xs text-ink-muted leading-relaxed">
            Treats a chat as full at this many tokens, even if the model could read more.
            This saves cost in long chats.
          </p>
          <div
            v-if="maxCtxEnabled"
            class="mt-4 space-y-3"
          >
            <div class="flex items-center gap-3">
              <input
                :value="Number(maxCtxInput) || DEFAULT_CONTEXT_TOKENS"
                type="range"
                :min="MIN_CONTEXT_TOKENS"
                :max="maxCtxSliderMax"
                :step="CONTEXT_TOKEN_STEP"
                class="h-2 min-w-0 flex-1 cursor-pointer accent-status-warning"
                @input="onMaxCtxSliderInput"
              >
              <div class="flex shrink-0 items-center gap-2">
                <TextField
                  v-model.number="maxCtxInput"
                  type="number"
                  :min="MIN_CONTEXT_TOKENS"
                  :step="CONTEXT_TOKEN_STEP"
                  placeholder="e.g. 16384"
                  class="w-28"
                  @blur="onMaxCtxBlur"
                />
                <span class="text-xs text-ink-faint">tokens</span>
              </div>
            </div>
            <div class="flex items-center justify-between text-xs text-ink-faint">
              <span>{{ MIN_CONTEXT_TOKENS.toLocaleString() }}</span>
              <span>{{ maxCtxSliderMax.toLocaleString() }}</span>
            </div>
          </div>
        </div>
        <ToggleSwitch
          :model-value="maxCtxEnabled"
          label="Limit chat length sent to the model"
          color="warning"
          class="mt-0.5"
          @update:model-value="onMaxCtxToggle"
        />
      </div>
    </div>

    <!-- Internal name -->
    <div
      v-if="!cyno"
      class="bg-theme-800 border border-theme-700 rounded-xl p-5"
    >
      <FormField
        label="Internal name"
        hint="The short name other agents and channel commands use for this agent. Made from the name if left empty."
      >
        <TextField
          :model-value="agent.internalName"
          mono
          placeholder="e.g. web_researcher"
          @update:model-value="emit('update', 'internalName', String($event ?? ''))"
        />
      </FormField>
    </div>
  </div>
</template>
