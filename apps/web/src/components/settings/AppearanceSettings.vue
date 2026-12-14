<script setup lang="ts">
import { Icon } from '@iconify/vue'
import { usePreferencesStore } from '../../stores/preferences.store'
import { THEMES } from '../../themes'
import ToggleSwitch from '../shared/ToggleSwitch.vue'
import BaseCard from '../shared/BaseCard.vue'
import SettingsSubheading from './SettingsSubheading.vue'

const prefs = usePreferencesStore()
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
</script>

<template>
  <div class="space-y-4">
    <SettingsSubheading
      v-if="showAnySection(['theme'])"
      label="Theme"
    />

    <!-- Theme -->
    <BaseCard
      v-if="showSection('theme')"
      class="p-5 space-y-4"
    >
      <div class="flex items-center gap-3">
        <div class="w-9 h-9 rounded-lg bg-theme-900 flex items-center justify-center">
          <Icon
            icon="lucide:palette"
            class="w-5 h-5 text-ink-secondary"
          />
        </div>
        <div>
          <h3 class="text-sm font-medium text-theme-200">
            Theme
          </h3>
          <p class="text-xs text-ink-muted mt-0.5">
            Choose your visual style
          </p>
        </div>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
        <button
          v-for="t in THEMES"
          :key="t.id"
          type="button"
          :aria-pressed="prefs.theme === t.id"
          :aria-label="`${t.label} theme${prefs.theme === t.id ? ', selected' : ''}`"
          class="group relative flex justify-center rounded-lg border-2 p-3 transition-all duration-200 text-left"
          :class="prefs.theme === t.id
            ? 'border-accent-500 ring-1 ring-accent-500/30'
            : 'border-theme-700 hover:border-theme-600'"
          @click="prefs.setTheme(t.id)"
        >
          <div class="w-fit flex flex-col items-start">
            <!-- data-theme gives the preview that theme's own palette, so it cannot drift from it. -->
            <div
              :data-theme="t.id"
              aria-hidden="true"
              class="mb-2.5 flex h-16 w-28 gap-1 overflow-hidden rounded-md bg-theme-950 p-1.5"
            >
              <div class="w-5 rounded-sm bg-theme-800" />
              <div class="flex flex-1 flex-col gap-0.5">
                <div class="h-2 w-3/4 rounded-sm bg-theme-800" />
                <div class="h-1.5 w-1/2 rounded-sm bg-theme-100 opacity-50" />
                <div class="flex-1" />
                <div class="h-2 w-1/3 rounded-sm bg-accent-500" />
              </div>
            </div>

            <div class="flex items-center gap-2">
              <Icon
                :icon="t.icon"
                class="w-3.5 h-3.5 text-ink-secondary"
              />
              <span class="text-xs font-medium text-theme-200">{{ t.label }}</span>
            </div>
          </div>

          <div
            v-if="prefs.theme === t.id"
            class="absolute top-1.5 right-1.5"
          >
            <Icon
              icon="lucide:check-circle-2"
              class="w-4 h-4 text-accent-fg"
            />
          </div>
        </button>
      </div>
    </BaseCard>

    <SettingsSubheading
      v-if="showAnySection(['ai-message-bubbles', 'auto-expand-thinking'])"
      label="Chat Display"
    />

    <BaseCard
      v-if="showSection('ai-message-bubbles')"
      class="p-5"
    >
      <div class="flex items-center justify-between gap-4">
        <div class="flex items-center gap-3">
          <div class="w-9 h-9 rounded-lg bg-theme-900 flex items-center justify-center">
            <Icon
              icon="lucide:message-square"
              class="w-5 h-5 text-ink-secondary"
            />
          </div>
          <div>
            <h3 class="text-sm font-medium text-theme-200">
              AI Message Bubbles
            </h3>
            <p class="text-xs text-ink-muted mt-0.5">
              Show backgrounds and borders around AI messages and thinking blocks
            </p>
          </div>
        </div>
        <ToggleSwitch
          v-model="prefs.aiMessageBubbles"
          label="AI message bubbles"
        />
      </div>
    </BaseCard>

    <!-- Auto-expand Thinking -->
    <BaseCard
      v-if="showSection('auto-expand-thinking')"
      class="p-5"
    >
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-3">
          <div class="w-9 h-9 rounded-lg bg-theme-900 flex items-center justify-center">
            <Icon
              icon="lucide:list-tree"
              class="w-5 h-5 text-ink-secondary"
            />
          </div>
          <div>
            <h3 class="text-sm font-medium text-theme-200">
              Auto-expand Thinking
            </h3>
            <p class="text-xs text-ink-muted mt-0.5">
              Automatically expand thinking / reasoning blocks
            </p>
          </div>
        </div>
        <ToggleSwitch
          v-model="prefs.autoExpandSteps"
          label="Auto-expand thinking"
        />
      </div>
    </BaseCard>
  </div>
</template>
