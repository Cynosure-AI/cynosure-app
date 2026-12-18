<script setup lang="ts">
import { Icon } from "@iconify/vue";
import TextField from "../shared/TextField.vue";
import IconButton from "../shared/IconButton.vue";
import ToggleSwitch from "../shared/ToggleSwitch.vue";
import type { MemoryIndexJob } from "../../api/types";
import type { UploadResult } from "./memory-file-explorer-types";

defineProps<{
  description?: string;
  searchLoading: boolean;
  uploading: boolean;
  uploadProgress: { current: number; total: number };
  uploadResults: UploadResult[];
  failedJobs: MemoryIndexJob[];
}>();

const query = defineModel<string>("query", { required: true });
const semantic = defineModel<boolean>("semantic", { required: true });

const emit = defineEmits<{
  searchInput: [];
  clearUploads: [];
  dismissFailure: [jobId: string];
  dismissAllFailures: [];
}>();

function jobKindLabel(kind: MemoryIndexJob["kind"]): string {
  if (kind === "tool-embeddings") return "Tool indexing";
  return "Search indexing";
}
</script>

<template>
  <p
    v-if="description"
    class="mb-3 text-sm text-ink-muted"
  >
    {{ description }}
  </p>
  <div
    id="memory-document-search"
    class="mb-3 rounded-lg border border-theme-700/70 bg-control-surface p-2"
  >
    <div class="flex min-w-0 items-center gap-2">
      <TextField
        v-model="query"
        type="search"
        :loading="searchLoading"
        aria-label="Search this folder and subfolders"
        placeholder="Search this folder and subfolders…"
        class="flex-1"
        @input="emit('searchInput')"
      />
      <label
        class="flex h-9 shrink-0 cursor-pointer items-center gap-2 px-1 text-xs font-medium text-ink-secondary"
        :title="semantic ? 'Finds files by meaning, not only by exact words' : 'Finds files by exact words'"
      >
        <span class="hidden sm:inline">Search by meaning</span>
        <ToggleSwitch
          v-model="semantic"
          size="sm"
          label="Search by meaning"
        />
      </label>
    </div>
  </div>

  <div
    v-if="uploading"
    class="mb-4 rounded-lg border border-accent-500/20 bg-accent-500/10 px-3 py-2 text-xs text-accent-fg"
  >
    Uploading {{ uploadProgress.current }}/{{ uploadProgress.total }}…
  </div>

  <div
    v-if="uploadResults.length > 0"
    class="mb-4 space-y-1"
  >
    <div
      v-for="(result, index) in uploadResults"
      :key="index"
      class="flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs"
      :class="result.error ? 'bg-status-danger/10 text-status-danger' : 'bg-status-success/10 text-status-success'"
    >
      <Icon
        :icon="result.error ? 'lucide:x-circle' : 'lucide:check-circle'"
        class="h-3.5 w-3.5"
      />
      <span class="truncate">{{ result.fileName }}</span>
      <span
        v-if="!result.error"
        class="text-ink-muted"
      >Uploaded — indexing is manual</span>
      <span
        v-else
        class="text-status-danger"
      >{{ result.error }}</span>
    </div>
    <button
      class="hit-area px-1 text-xs text-ink-muted hover:text-theme-300"
      @click="emit('clearUploads')"
    >
      Clear
    </button>
  </div>

  <div
    v-if="failedJobs.length > 0"
    class="mb-4 space-y-1"
  >
    <div
      v-for="job in failedJobs"
      :key="job.id"
      class="flex items-start gap-2 rounded-lg border border-status-danger/20 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
    >
      <Icon
        icon="lucide:circle-alert"
        class="mt-0.5 h-3.5 w-3.5 shrink-0"
      />
      <div class="min-w-0 flex-1">
        <div class="font-medium">
          {{ jobKindLabel(job.kind) }} failed for {{ job.fileName }}
        </div>
        <div class="mt-0.5 break-words text-status-danger">
          {{ job.error || "Unknown error" }}
        </div>
      </div>
      <IconButton
        icon="lucide:x"
        label="Dismiss failure"
        variant="danger"
        size="sm"
        title="Dismiss"
        @click="emit('dismissFailure', job.id)"
      />
    </div>
    <button
      v-if="failedJobs.length > 1"
      type="button"
      class="hit-area px-1 text-xs text-ink-muted transition-colors hover:text-theme-300"
      @click="emit('dismissAllFailures')"
    >
      Clear all
    </button>
  </div>
</template>
