<script setup lang="ts">
/** One choice on the composer: click to change it, × to take it back. */
import { Icon } from '@iconify/vue'

defineProps<{
  label: string
  title: string
  removeLabel: string
  icon?: string
  iconUrl?: string | null
  removing?: boolean
}>()

defineEmits<{ open: []; remove: [] }>()
</script>

<template>
  <span
    class="inline-flex h-full min-w-0 shrink-0 items-center gap-1 px-1 text-xs text-theme-200"
    data-composer-chip
  >
    <button
      type="button"
      class="hit-area inline-flex min-w-0 items-center gap-1.5 rounded-sm transition-colors hover:text-theme-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
      :title="title"
      @click="$emit('open')"
    >
      <slot name="icon">
        <img
          v-if="iconUrl"
          :src="iconUrl"
          alt=""
          class="h-3.5 w-3.5 shrink-0 rounded-full object-cover"
        >
        <Icon
          v-else-if="icon"
          :icon="icon"
          class="h-3.5 w-3.5 shrink-0 text-ink-secondary"
        />
      </slot>
      <span class="max-w-48 truncate">{{ label }}</span>
    </button>
    <button
      type="button"
      class="hit-area flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-theme-700 hover:text-theme-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 disabled:opacity-50"
      :aria-label="removeLabel"
      :title="removeLabel"
      :disabled="removing"
      @click="$emit('remove')"
    >
      <Icon
        icon="lucide:x"
        class="h-3 w-3"
      />
    </button>
  </span>
</template>
