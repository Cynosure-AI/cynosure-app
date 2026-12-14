<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { Icon } from "@iconify/vue";
import { api } from "../api/client";
import type { MemoryFolder } from "../api/types";
import IconButton from "../components/shared/IconButton.vue";
import PageHeader from "../components/shared/PageHeader.vue";
import TabBar, { type TabDef } from "../components/shared/TabBar.vue";
import MemoryFolderDialogs from "../components/memory/MemoryFolderDialogs.vue";
import MemoryDocumentSection from "../components/memory/MemoryDocumentSection.vue";

const spaces = ref<MemoryFolder[]>([]);
const spacesLoading = ref(false);
const selectedFolderId = ref<string | null>(null);
const folderDialogs = ref<InstanceType<typeof MemoryFolderDialogs> | null>(null);
const actionError = ref("");
type DocumentView = "folder" | "recent" | "trash";
const DOCUMENT_VIEWS: TabDef<DocumentView>[] = [
  { value: "folder", label: "Folders", icon: "lucide:folder" },
  { value: "recent", label: "Recent", icon: "lucide:history" },
  { value: "trash", label: "Trash", icon: "lucide:trash-2" },
];
const activeDocumentView = ref<DocumentView>("folder");
const documentSection = ref<InstanceType<typeof MemoryDocumentSection> | null>(null);

const route = useRoute();
const router = useRouter();
const linkedFolderId = computed(() => typeof route.query.folder === "string" ? route.query.folder : "");
const linkedFileName = computed(() => typeof route.query.file === "string" ? route.query.file : "");

/** From the tabs, where a document with unsaved changes may be open. */
async function openView(view: DocumentView): Promise<void> {
  if (view === activeDocumentView.value || await documentSection.value?.leaveDocument() !== false) activeDocumentView.value = view;
}

function selectDocumentView(view: DocumentView) {
  activeDocumentView.value = view;
}

function selectFolderView() {
  activeDocumentView.value = "folder";
  clearDocumentLink();
}

const selectedFolder = computed(() =>
  spaces.value.find((s) => s.id === selectedFolderId.value) || null,
);

async function loadFolders() {
  spacesLoading.value = true;
  try {
    const loaded = await api.memoryFolders.list();
    spaces.value = [...loaded].sort((a, b) => {
      if (a.isUncategorized) return -1;
      if (b.isUncategorized) return 1;
      return (a.folderPath || "").localeCompare(b.folderPath || "");
    });
    if (linkedFolderId.value && spaces.value.some(space => space.id === linkedFolderId.value)) {
      selectedFolderId.value = linkedFolderId.value;
    }
    if (!selectedFolderId.value && spaces.value.length > 0) selectedFolderId.value = spaces.value[0].id;
    if (selectedFolderId.value && !spaces.value.some((s) => s.id === selectedFolderId.value)) {
      selectedFolderId.value = spaces.value[0]?.id || null;
    }
  } catch {
    spaces.value = [];
  }
  spacesLoading.value = false;
}

function showFolder(folderId: string): void {
  selectedFolderId.value = folderId;
  void loadFolders();
}

function showError(message: string): void {
  actionError.value = message;
}

function clearDocumentLink(): void {
  if (!linkedFolderId.value && !linkedFileName.value) return;
  const query = { ...route.query };
  delete query.folder;
  delete query.file;
  void router.replace({ path: route.path, query });
}

watch(linkedFolderId, (folderId) => {
  if (folderId && spaces.value.some(space => space.id === folderId)) {
    selectedFolderId.value = folderId;
    activeDocumentView.value = "folder";
  }
});

onMounted(() => loadFolders());
</script>

<template>
  <div class="relative h-full min-w-0 overflow-y-auto">
    <div class="min-h-full min-w-0">
      <main class="flex min-h-full min-w-0 flex-col">
        <PageHeader
          title="Memory"
          description="Browse folders, upload files, and manage indexed memory documents."
        >
          <template #tabs>
            <TabBar
              :model-value="activeDocumentView"
              :tabs="DOCUMENT_VIEWS"
              @update:model-value="openView"
            />
          </template>
        </PageHeader>

        <p
          v-if="actionError"
          role="alert"
          class="mx-auto mt-4 flex w-full max-w-7xl items-center gap-2 px-4 text-sm text-status-danger sm:px-6 lg:px-8"
        >
          <Icon
            icon="lucide:circle-alert"
            class="h-4 w-4 shrink-0"
          />
          <span class="min-w-0 flex-1">{{ actionError }}</span>
          <IconButton
            icon="lucide:x"
            label="Dismiss error"
            size="sm"
            @click="actionError = ''"
          />
        </p>

        <div
          v-if="spacesLoading && spaces.length === 0"
          class="flex items-center gap-2 py-8 justify-center text-ink-muted"
        >
          <Icon
            icon="lucide:loader-2"
            class="w-5 h-5 animate-spin"
          />
          Loading folders...
        </div>

        <MemoryDocumentSection
          v-else
          ref="documentSection"
          v-model:selected-folder-id="selectedFolderId"
          class="mx-auto w-full max-w-7xl p-4 sm:p-6 lg:p-8"
          :spaces="spaces"
          :spaces-loading="spacesLoading"
          :selected-folder="selectedFolder"
          :active-view="activeDocumentView"
          :focus-file="linkedFileName"
          @create-folder="folderDialogs?.openCreate($event ?? selectedFolder)"
          @edit-folder="folderDialogs?.openEdit($event)"
          @delete-folder="folderDialogs?.confirmRemove($event)"
          @toggle-auto-memory-exclusion="folderDialogs?.toggleAutoMemoryExclusion($event)"
          @refresh-spaces="loadFolders"
          @folder-navigation="selectFolderView"
          @select-view="selectDocumentView"
        />
      </main>

      <MemoryFolderDialogs
        ref="folderDialogs"
        :spaces="spaces"
        @saved="showFolder"
        @changed="loadFolders"
        @removed="loadFolders"
        @error="showError"
      />
    </div>
  </div>
</template>
