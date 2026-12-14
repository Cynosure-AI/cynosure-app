<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { Icon } from "@iconify/vue";
import type { MemoryFolder } from "../../api/types";
import { memoryFolderPathParts, useMemoryFolderTree } from "../../composables/useMemoryFolderTree";
import BaseButton from "../shared/BaseButton.vue";
import ModalDialog from "../shared/ModalDialog.vue";
import TextField from "../shared/TextField.vue";
import MemoryTreeGuides from "./MemoryTreeGuides.vue";

const props = defineProps<{
  show: boolean;
  /** Listed for orientation, but it cannot be chosen. */
  sourceFolderId: string;
  selectedCount: number;
  spaces: MemoryFolder[];
  moving: boolean;
  error?: string;
}>();

const emit = defineEmits<{
  close: [];
  move: [targetFolderId: string];
}>();

const ROOT_LABEL = "Memory root";

const search = ref("");
const targetId = ref<string | null>(null);
const list = ref<HTMLElement | null>(null);
const { query, collapsed, visibleFolders, guidesFor, hasChildren, toggleCollapsed, collapseExcept, reveal } =
  useMemoryFolderTree(() => props.spaces, search);

const source = computed(() => props.spaces.find((folder) => folder.id === props.sourceFolderId));
const target = computed(() => props.spaces.find((folder) => folder.id === targetId.value && !isSource(folder)));
const route = computed(() => [
  { label: "From", folder: source.value },
  { label: "To", folder: target.value },
]);

function isSource(folder: MemoryFolder): boolean {
  return folder.id === props.sourceFolderId;
}

function displayName(folder: MemoryFolder): string {
  return folder.isUncategorized ? ROOT_LABEL : folder.name;
}

function breadcrumb(folder: MemoryFolder): string[] {
  return [ROOT_LABEL, ...memoryFolderPathParts(folder)];
}

function fileCount(folder: MemoryFolder): string {
  return `${folder.fileCount} file${folder.fileCount === 1 ? "" : "s"}`;
}

function choose(folder: MemoryFolder): void {
  if (props.moving || isSource(folder)) return;
  targetId.value = folder.id;
  reveal(folder);
}

function chooseFirstMatch(): void {
  const match = query.value ? visibleFolders.value.find((folder) => !isSource(folder)) : undefined;
  if (match) choose(match);
}

watch(() => props.show, (show) => {
  if (!show) return;
  search.value = "";
  targetId.value = null;
  collapseExcept([props.sourceFolderId]);
}, { immediate: true });

// Back in the tree after a search, the chosen folder may be far down.
watch(query, async (value) => {
  if (value || !target.value) return;
  await nextTick();
  list.value?.querySelector("[data-state=selected]")?.scrollIntoView({ block: "center" });
});
</script>

<template>
  <ModalDialog
    :show="show"
    :title="`Move ${selectedCount} item${selectedCount !== 1 ? 's' : ''}`"
    icon="lucide:folder-input"
    max-width="max-w-xl"
    @close="emit('close')"
  >
    <TextField
      v-model="search"
      type="search"
      placeholder="Search folders…"
      aria-label="Search folders"
      class="mb-3"
      @keydown.enter.prevent="chooseFirstMatch"
    />
    <div
      ref="list"
      class="h-[45vh] overflow-y-auto rounded-lg border border-theme-700"
    >
      <p
        v-if="visibleFolders.length === 0"
        class="px-4 py-6 text-center text-sm text-ink-muted"
      >
        No folders match “{{ search.trim() }}”
      </p>
      <ul
        v-else
        role="radiogroup"
        aria-label="Destination folder"
      >
        <li
          v-for="folder in visibleFolders"
          :key="folder.id"
          role="presentation"
          class="flex min-h-9 items-center px-2 transition-colors has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-accent-500"
          :class="folder.id === target?.id ? 'bg-accent-600/15' : { 'hover:bg-theme-800/60': !isSource(folder) }"
          :data-folder-id="folder.id"
          :data-state="folder.id === target?.id ? 'selected' : isSource(folder) ? 'source' : 'none'"
        >
          <MemoryTreeGuides :guides="guidesFor(folder)" />
          <button
            v-if="!query"
            type="button"
            class="flex h-6 w-6 shrink-0 items-center justify-center rounded text-ink-muted transition-colors hover:text-theme-200"
            :class="{ invisible: !hasChildren(folder) }"
            :aria-label="`${collapsed.has(folder.folderPath) ? 'Expand' : 'Collapse'} ${displayName(folder)}`"
            :aria-expanded="hasChildren(folder) ? !collapsed.has(folder.folderPath) : undefined"
            @click="toggleCollapsed(folder)"
          >
            <Icon
              icon="lucide:chevron-down"
              class="h-3.5 w-3.5 transition-transform"
              :class="{ '-rotate-90': collapsed.has(folder.folderPath) }"
            />
          </button>
          <label
            class="flex min-w-0 flex-1 items-center gap-2 self-stretch py-1.5 pl-1"
            :class="isSource(folder) ? 'cursor-not-allowed' : 'cursor-pointer'"
          >
            <input
              type="radio"
              name="memory-move-target"
              class="sr-only"
              :value="folder.id"
              :checked="folder.id === target?.id"
              :disabled="moving || isSource(folder)"
              @change="choose(folder)"
            >
            <Icon
              :icon="folder.isUncategorized ? 'lucide:hard-drive' : folder.id === target?.id ? 'lucide:folder-open' : 'lucide:folder'"
              class="h-4 w-4 shrink-0"
              :class="folder.id === target?.id ? 'text-accent-fg' : 'text-ink-muted'"
            />
            <span class="min-w-0 flex-1">
              <span
                class="block truncate text-sm"
                :class="isSource(folder) ? 'text-ink-muted' : 'text-theme-200'"
              >{{ displayName(folder) }}</span>
              <span
                v-if="query && !folder.isUncategorized"
                class="block text-xs text-ink-muted wrap-anywhere"
              >{{ breadcrumb(folder).join(" / ") }}</span>
            </span>
            <span class="shrink-0 text-xs text-ink-muted">
              {{ isSource(folder) ? "Current folder" : fileCount(folder) }}
            </span>
            <Icon
              v-if="folder.id === target?.id"
              icon="lucide:check"
              class="h-4 w-4 shrink-0 text-accent-fg"
            />
          </label>
        </li>
      </ul>
    </div>

    <template #actions>
      <dl
        class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-lg border border-theme-700 bg-theme-800/40 px-3 py-2.5 text-sm"
        aria-live="polite"
      >
        <template
          v-for="{ label, folder } in route"
          :key="label"
        >
          <dt class="text-ink-muted">
            {{ label }}
          </dt>
          <dd
            class="min-w-0 wrap-anywhere"
            :data-route="label"
          >
            <template v-if="folder">
              <template
                v-for="(part, index) in breadcrumb(folder)"
                :key="index"
              >
                <span
                  v-if="index"
                  class="text-ink-faint"
                >{{ " / " }}</span>
                <span
                  :class="index < breadcrumb(folder).length - 1
                    ? 'text-ink-secondary'
                    : label === 'To' ? 'font-semibold text-accent-fg' : 'text-theme-200'"
                >{{ part }}</span>
              </template>
            </template>
            <span
              v-else
              class="text-ink-muted"
            >Choose a folder above</span>
          </dd>
        </template>
      </dl>
      <p
        v-if="error"
        role="alert"
        class="text-sm text-status-danger wrap-anywhere"
      >
        {{ error }}
      </p>
      <div class="flex justify-end gap-2">
        <BaseButton
          variant="ghost"
          :disabled="moving"
          @click="emit('close')"
        >
          Cancel
        </BaseButton>
        <BaseButton
          variant="primary"
          icon="lucide:folder-input"
          :loading="moving"
          :disabled="!target"
          class="min-w-0"
          @click="target && emit('move', target.id)"
        >
          <span class="truncate">{{ moving ? "Moving…" : target ? `Move to ${displayName(target)}` : "Move" }}</span>
        </BaseButton>
      </div>
    </template>
  </ModalDialog>
</template>
