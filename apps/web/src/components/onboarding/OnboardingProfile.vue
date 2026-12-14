<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Icon } from '@iconify/vue'
import { usePreferencesStore } from '../../stores/preferences.store'
import FormField from '../shared/FormField.vue'
import TextField from '../shared/TextField.vue'
import OnboardingStepHeader from './OnboardingStepHeader.vue'

const prefs = usePreferencesStore()
const input = ref<InstanceType<typeof TextField> | null>(null)

// `autofocus` only applies on page load, not to a step swapped in later.
onMounted(() => input.value?.focus())
</script>

<template>
  <div class="flex min-h-full w-full items-center justify-center px-4 py-8">
    <div class="w-full max-w-lg">
      <OnboardingStepHeader
        icon="lucide:hand"
        title="What should Cyno call you?"
      >
        The name Cyno and your agents use when speaking with you. You can change it later in Settings.
      </OnboardingStepHeader>

      <FormField
        label="Your name"
        optional
      >
        <TextField
          ref="input"
          v-model="prefs.userName"
          size="lg"
          icon="lucide:user-round"
          maxlength="100"
          autocomplete="name"
          data-onboarding-enter
          placeholder="What should we call you?"
        />
      </FormField>

      <div class="mt-4 flex items-center gap-3 rounded-xl border border-theme-700/50 bg-theme-900/40 px-4 py-3">
        <Icon
          icon="lucide:message-circle-heart"
          class="h-4 w-4 shrink-0 text-accent-fg"
        />
        <p class="min-w-0 truncate text-sm text-ink-secondary">
          “Hi <span class="font-medium text-theme-100">{{ prefs.userName.trim() || 'there' }}</span>, how can I help today?”
        </p>
      </div>

      <p class="mt-4 text-xs text-ink-faint">
        Press <kbd class="rounded border border-theme-700 bg-theme-800 px-1.5 py-0.5 font-sans text-[11px] text-ink-secondary">Enter</kbd> to continue.
        Profile images can be added later from Settings → General.
      </p>
    </div>
  </div>
</template>
