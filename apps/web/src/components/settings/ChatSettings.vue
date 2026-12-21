<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { Icon } from "@iconify/vue";
import type { ContextStrategy } from "../../stores/preferences.store";
import { api } from "../../api/client";
import type { ChatRunSettings } from "@shared/types";
import type { SelectOption } from "../shared/select";
import AdvancedSection from "../shared/AdvancedSection.vue";
import FormField from "../shared/FormField.vue";
import SelectField from "../shared/SelectField.vue";
import ToggleSwitch from "../shared/ToggleSwitch.vue";
import BaseCard from "../shared/BaseCard.vue";
import ModelSettingsLink from "./ModelSettingsLink.vue";
import SettingsPersistenceStatus from "./SettingsPersistenceStatus.vue";

/** Server-wide settings, so channels and scheduled runs follow the same choices. */
const runSettings = ref<ChatRunSettings>({
  contextStrategy: "compact",
  generateTitle: true,
  generateQuickResponses: false,
  helperProviderId: "",
  helperModel: "",
  titleProviderId: "",
  titleModel: "",
  toolsetProviderId: "",
  toolsetModel: "",
  conditionProviderId: "",
  conditionModel: "",
  dreamCheckProviderId: "",
  dreamCheckModel: "",
  compactProviderId: "",
  compactModel: "",
  reviewProviderId: "",
  reviewModel: "",
});
const runSettingsStatus = ref<"idle" | "saving" | "saved" | "error">("idle");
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

const suggestions = [
  { id: "generated-titles", field: "generateTitle", label: "Chat titles", description: "Names a new chat after your first message.", icon: "lucide:heading" },
  { id: "quick-responses", field: "generateQuickResponses", label: "Quick responses", description: "Suggests up to three replies after each answer. You can edit one before you send it.", icon: "lucide:message-circle-more" },
] as const;

const contextStrategyOptions: SelectOption<ContextStrategy>[] = [
  {
    value: "compact",
    label: "Summarize older messages (recommended)",
    tooltip: "The chat continues from a summary of what was said before.",
  },
  {
    value: "sliding-window",
    label: "Keep only the newest messages",
    tooltip: "Older messages are no longer sent to the model.",
  },
  {
    value: "truncate-middle",
    label: "Keep the first and newest messages",
    tooltip: "Messages in between are no longer sent to the model.",
  },
  {
    value: "none",
    label: "Always send everything",
    tooltip: "Very long chats stop working once the model cannot read them anymore.",
  },
];
const contextStrategyHint = computed(() =>
  contextStrategyOptions.find((option) => option.value === runSettings.value.contextStrategy)?.tooltip,
);

async function updateRunSettings(changes: Partial<ChatRunSettings>): Promise<void> {
  const previous = runSettings.value;
  runSettings.value = { ...previous, ...changes };
  runSettingsStatus.value = "saving";
  try {
    runSettings.value = (await api.chat.updateRunSettings(changes)).settings;
    runSettingsStatus.value = "saved";
  } catch {
    runSettings.value = previous;
    runSettingsStatus.value = "error";
  }
}

onMounted(async () => {
  try {
    runSettings.value = (await api.chat.getRunSettings()).settings;
  } catch {
    runSettingsStatus.value = "error";
  }
});

</script>

<template>
  <div class="space-y-4">
    <BaseCard
      v-if="showAnySection(['generated-titles', 'quick-responses'])"
      class="divide-y divide-theme-700 px-5"
    >
      <div
        v-for="item in suggestions.filter(({ id }) => showSection(id))"
        :key="item.id"
        class="flex items-center justify-between gap-4 py-5"
      >
        <div class="flex items-center gap-3">
          <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-theme-900">
            <Icon
              :icon="item.icon"
              class="h-5 w-5 text-ink-secondary"
            />
          </div>
          <div>
            <h3 class="text-sm font-medium text-theme-200">
              {{ item.label }}
            </h3>
            <p class="mt-0.5 text-xs text-ink-muted">
              {{ item.description }}
            </p>
          </div>
        </div>
        <ToggleSwitch
          :model-value="runSettings[item.field]"
          :label="item.label"
          @update:model-value="updateRunSettings({ [item.field]: $event })"
        />
      </div>
    </BaseCard>

    <AdvancedSection
      v-if="showSection('context-strategy')"
      :open="visibleSections.includes('context-strategy')"
      :changed="runSettings.contextStrategy === 'compact' ? 0 : 1"
    >
      <BaseCard class="p-5">
        <FormField
          label="When a chat gets too long"
          :hint="contextStrategyHint"
        >
          <SelectField
            :model-value="runSettings.contextStrategy"
            :options="contextStrategyOptions"
            @update:model-value="updateRunSettings({ contextStrategy: $event })"
          />
        </FormField>
      </BaseCard>
    </AdvancedSection>

    <div class="flex flex-wrap items-center justify-between gap-3 px-1">
      <ModelSettingsLink text="Titles, replies and summaries can use a model of their own." />
      <SettingsPersistenceStatus
        v-if="runSettingsStatus === 'saving' || runSettingsStatus === 'error'"
        :state="runSettingsStatus"
      />
    </div>
  </div>
</template>
