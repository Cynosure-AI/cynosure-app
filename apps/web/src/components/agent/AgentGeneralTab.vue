<script setup lang="ts">
import { ref, computed, nextTick, useId } from "vue";
import { useProviderStore } from "../../stores/provider.store";
import { useCynoStore } from "../../stores/cyno.store";
import type { AgentDefinition } from "../../api/types";
import AgentAvatarPicker from "./AgentAvatarPicker.vue";
import FormField from "../shared/FormField.vue";
import TextAreaField from "../shared/TextAreaField.vue";
import TextField from "../shared/TextField.vue";
import ProviderModelSelect from "../shared/ProviderModelSelect.vue";
import BaseCard from "../shared/BaseCard.vue";
import BaseButton from "../shared/BaseButton.vue";
import IconButton from "../shared/IconButton.vue";
import AgentAvatar from "../shared/AgentAvatar.vue";
import PromptSmartTagPicker from "../shared/PromptSmartTagPicker.vue";
import { displayedIconUrl } from "../../utils/avatar";

/** `cyno` edits the default assistant: identity fields that only agents have are hidden. */
const props = defineProps<{ agent: AgentDefinition; cyno?: boolean }>();
const emit = defineEmits<{
  update: [field: string, value: unknown];
}>();

const providerStore = useProviderStore();
const cynoStore = useCynoStore();
const systemPromptRef = ref<InstanceType<typeof TextAreaField> | null>(null);
const instructionsId = useId();
const avatarPanelId = useId();
const editingAvatar = ref(false);
const avatarImageUrl = computed(() => displayedIconUrl(props.agent.avatarSource, props.agent.imageUrl));

function formatTimestamp(timestamp: number): string {
  return new Date(timestamp).toLocaleString([], {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
  })
}

function insertSystemPromptTag(tag: string): void {
  const el = systemPromptRef.value?.textarea;
  if (!el) {
    emit("update", "systemPrompt", `${props.agent.systemPrompt}${tag}`);
    return;
  }

  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  const next = `${el.value.slice(0, start)}${tag}${el.value.slice(end)}`;
  emit("update", "systemPrompt", next);

  nextTick(() => {
    el.focus();
    const cursor = start + tag.length;
    el.setSelectionRange(cursor, cursor);
  });
}
</script>

<template>
  <div class="space-y-4 mb-6">
    <!-- ── Who it is ─────────────────────────────────────────── -->
    <BaseCard class="p-5 space-y-4">
      <div class="flex items-end gap-4">
        <div class="h-16 w-16 shrink-0 overflow-hidden rounded-lg">
          <AgentAvatar
            :name="agent.name"
            :icon-url="avatarImageUrl"
            :avatar="agent.avatar"
            animate="hover"
          />
        </div>
        <FormField
          label="Name"
          class="min-w-0 flex-1"
        >
          <TextField
            :model-value="agent.name"
            @update:model-value="emit('update', 'name', String($event ?? ''))"
          />
        </FormField>
        <IconButton
          v-if="!cyno"
          icon="lucide:star"
          size="lg"
          :label="agent.favorite ? 'Remove from favorites' : 'Add to favorites'"
          :aria-pressed="agent.favorite"
          :class="{ 'text-status-warning! [&_path]:fill-current': agent.favorite }"
          @click="emit('update', 'favorite', !agent.favorite)"
        />
      </div>

      <div>
        <BaseButton
          size="sm"
          icon="lucide:smile"
          :aria-expanded="editingAvatar"
          :aria-controls="avatarPanelId"
          @click="editingAvatar = !editingAvatar"
        >
          {{ editingAvatar ? 'Close avatar' : 'Change avatar' }}
        </BaseButton>
        <div
          v-if="editingAvatar"
          :id="avatarPanelId"
          class="mt-4 border-t border-theme-700 pt-4"
        >
          <AgentAvatarPicker
            :name="agent.name"
            :avatar-source="agent.avatarSource"
            :avatar="agent.avatar"
            :image-url="agent.imageUrl"
            :default-avatar="cyno ? cynoStore.defaults?.avatar : null"
            @update="(field, value) => emit('update', field, value)"
          />
        </div>
      </div>

      <FormField
        v-if="!cyno"
        label="Description"
        hint="What this agent is good at. Other agents read it to decide when to hand work over."
      >
        <TextAreaField
          :model-value="agent.description"
          class="h-20"
          @update:model-value="emit('update', 'description', $event ?? '')"
        />
      </FormField>
    </BaseCard>

    <!-- ── Instructions ──────────────────────────────────────── -->
    <BaseCard class="p-5">
      <div class="flex items-center justify-between gap-3 mb-1.5">
        <label
          :for="instructionsId"
          class="block text-sm text-ink-secondary"
        >Instructions</label>
        <PromptSmartTagPicker @insert="insertSystemPromptTag" />
      </div>
      <p class="text-xs text-ink-muted mb-2">
        How {{ agent.name.trim() || 'this agent' }} should work: its role, tone and rules. Followed in every chat.
      </p>
      <TextAreaField
        :id="instructionsId"
        ref="systemPromptRef"
        :model-value="agent.systemPrompt"
        placeholder="e.g. You research topics for me. Always name your sources and keep answers short."
        mono
        grow
        class="min-h-64"
        @update:model-value="emit('update', 'systemPrompt', $event ?? '')"
      />
    </BaseCard>

    <!-- ── Model ─────────────────────────────────────────────── -->
    <BaseCard class="p-5">
      <FormField
        label="Model"
        hint="Without a choice, your provider's default model is used."
      >
        <ProviderModelSelect
          :provider-id="agent.providerId"
          :model-value="agent.model || ''"
          :providers="providerStore.providers"
          :model-types="['llm', 'image', 'video', 'transcription']"
          placeholder="Use provider default"
          @change="
            (selection) => {
              emit('update', 'providerId', selection.providerId);
              emit('update', 'model', selection.model);
            }
          "
        />
      </FormField>
    </BaseCard>

    <dl
      v-if="!cyno"
      class="flex flex-wrap gap-x-4 gap-y-1 px-1 text-xs text-ink-muted"
    >
      <div class="flex items-center gap-1">
        <dt>Created</dt>
        <dd class="text-ink-secondary">
          {{ formatTimestamp(agent.createdAt) }}
        </dd>
      </div>
      <div class="flex items-center gap-1">
        <dt>Last changed</dt>
        <dd class="text-ink-secondary">
          {{ formatTimestamp(agent.updatedAt) }}
        </dd>
      </div>
    </dl>
  </div>
</template>
