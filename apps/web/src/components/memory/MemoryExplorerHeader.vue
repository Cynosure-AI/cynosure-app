<script setup lang="ts">
import { Icon } from "@iconify/vue";
import IconButton from "../shared/IconButton.vue";

defineProps<{
  segments: Array<{ label: string; disabled?: boolean }>;
  homeDisabled?: boolean;
  /** Accessible name of the Home button; defaults to the memory root. */
  homeLabel?: string;
  canGoBack?: boolean;
  canGoForward?: boolean;
}>();

const emit = defineEmits<{
  home: [];
  back: [];
  forward: [];
  segmentClick: [index: number];
}>();
</script>

<template>
  <div class="mb-3 flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
    <div class="flex min-w-0 items-center gap-2">
      <div class="flex shrink-0 items-center rounded-lg border border-theme-700/70 bg-control-surface p-0.5">
        <IconButton
          icon="lucide:house"
          :label="homeLabel || 'Go to memory root'"
          :disabled="homeDisabled"
          :title="homeLabel || 'Home'"
          @click="emit('home')"
        />
        <IconButton
          icon="lucide:arrow-left"
          label="Go back"
          :disabled="!canGoBack"
          title="Back"
          @click="emit('back')"
        />
        <IconButton
          icon="lucide:arrow-right"
          label="Go forward"
          :disabled="!canGoForward"
          title="Forward"
          @click="emit('forward')"
        />
      </div>

      <nav
        v-if="segments.length"
        class="flex min-w-0 flex-1 items-center overflow-x-auto rounded-lg border border-theme-700/70 bg-control-surface px-3 py-1.5 text-xs"
        aria-label="Memory folder path"
      >
        <template
          v-for="(segment, index) in segments"
          :key="`${segment.label}-${index}`"
        >
          <Icon
            v-if="index > 0"
            icon="lucide:chevron-right"
            class="h-3 w-3 shrink-0 text-theme-700"
          />
          <button
            type="button"
            :disabled="segment.disabled"
            class="shrink-0 rounded px-1.5 py-0.5 transition-colors enabled:text-accent-fg enabled:hover:bg-theme-800 enabled:hover:text-accent-fg disabled:cursor-default disabled:font-medium disabled:text-theme-200"
            @click="emit('segmentClick', index)"
          >
            {{ segment.label }}
          </button>
        </template>
        <slot name="path-actions" />
      </nav>
    </div>
    <div
      v-if="$slots.actions"
      class="flex flex-wrap items-center gap-2 lg:shrink-0 lg:flex-nowrap"
    >
      <slot name="actions" />
    </div>
  </div>
</template>
