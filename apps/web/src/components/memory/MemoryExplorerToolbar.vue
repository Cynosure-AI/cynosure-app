<script setup lang="ts">
import { Icon } from "@iconify/vue";
import IconButton from "../shared/IconButton.vue";

defineProps<{
  searching: boolean;
  resultCount: number;
  folderName?: string;
  folderCount: number;
  fileCount: number;
  runningJobCount: number;
  filesLoading: boolean;
}>();

const view = defineModel<"list" | "grid">("view", { required: true });

const emit = defineEmits<{
  refresh: [];
}>();
</script>

<template>
  <div class="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
    <div class="text-xs text-ink-muted">
      <template v-if="searching">
        {{ resultCount }} result{{ resultCount !== 1 ? "s" : "" }} in {{ folderName || "this folder" }} and subfolders
      </template>
      <template v-else>
        {{ folderCount }} folder{{ folderCount !== 1 ? "s" : "" }} · {{ fileCount }} file{{ fileCount !== 1 ? "s" : "" }}
      </template>
      <template v-if="runningJobCount > 0">
        · {{ runningJobCount }} job{{ runningJobCount !== 1 ? "s" : "" }} active
      </template>
    </div>
    <div class="flex items-center gap-2">
      <div
        v-if="!searching"
        class="flex items-center rounded-lg border border-theme-700/70 bg-control-surface p-0.5"
        aria-label="Explorer view"
      >
        <button
          type="button"
          class="flex h-7 w-7 items-center justify-center rounded-md transition-colors"
          :class="view === 'list' ? 'bg-theme-700 text-theme-100' : 'text-ink-muted hover:text-theme-200'"
          title="List view"
          aria-label="List view"
          :aria-pressed="view === 'list'"
          @click="view = 'list'"
        >
          <Icon
            icon="lucide:list"
            class="h-3.5 w-3.5"
          />
        </button>
        <button
          type="button"
          class="flex h-7 w-7 items-center justify-center rounded-md transition-colors"
          :class="view === 'grid' ? 'bg-theme-700 text-theme-100' : 'text-ink-muted hover:text-theme-200'"
          title="Grid view"
          aria-label="Grid view"
          :aria-pressed="view === 'grid'"
          @click="view = 'grid'"
        >
          <Icon
            icon="lucide:grid-2x2"
            class="h-3.5 w-3.5"
          />
        </button>
      </div>
      <IconButton
        icon="lucide:refresh-cw"
        :loading="filesLoading"
        label="Refresh documents"
        size="sm"
        :disabled="filesLoading"
        title="Refresh"
        @click="emit('refresh')"
      />
    </div>
  </div>
</template>
