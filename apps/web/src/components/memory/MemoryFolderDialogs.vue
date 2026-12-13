<script setup lang="ts">
import { ref } from "vue";
import { api } from "../../api/client";
import type { MemoryFolder } from "../../api/types";
import FormField from "../shared/FormField.vue";
import TextField from "../shared/TextField.vue";
import BaseButton from "../shared/BaseButton.vue";
import ModalDialog from "../shared/ModalDialog.vue";

/** Create, rename, remove, and opt-in dialogs shared by every memory folder browser. */
const props = defineProps<{
  spaces: MemoryFolder[];
}>();

const emit = defineEmits<{
  /** A folder was created; the id is the folder to show. */
  saved: [folderId: string];
  /** A folder was edited or a setting changed; the current view stays where it is. */
  changed: [];
  removed: [folder: MemoryFolder];
  error: [message: string];
}>();

const showFolderDialog = ref(false);
const editingFolder = ref<MemoryFolder | null>(null);
const parentForCreate = ref<MemoryFolder | null>(null);
const folderName = ref("");
const folderDescription = ref("");
const saving = ref(false);
const saveError = ref("");
const pendingDeleteFolder = ref<MemoryFolder | null>(null);

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function openCreate(parent: MemoryFolder | null): void {
  editingFolder.value = null;
  parentForCreate.value = parent;
  folderName.value = "";
  folderDescription.value = "";
  saveError.value = "";
  showFolderDialog.value = true;
}

function openEdit(folder: MemoryFolder): void {
  if (folder.isUncategorized) return;
  editingFolder.value = folder;
  parentForCreate.value = null;
  folderName.value = folder.name;
  folderDescription.value = folder.description;
  saveError.value = "";
  showFolderDialog.value = true;
}

function closeFolderDialog(): void {
  if (!saving.value) showFolderDialog.value = false;
}

function relativePathForName(folder: MemoryFolder, name: string): string {
  const current = folder.folderPath || "";
  const slash = current.lastIndexOf("/");
  return slash >= 0 ? `${current.slice(0, slash)}/${name}` : name;
}

async function saveFolder(): Promise<void> {
  const name = folderName.value.trim();
  if (!name || saving.value) return;
  saving.value = true;
  saveError.value = "";
  try {
    if (editingFolder.value) {
      await api.memoryFolders.update(editingFolder.value.id, {
        name,
        description: folderDescription.value,
        folderPath: relativePathForName(editingFolder.value, name),
      });
      emit("changed");
    } else {
      const created = await api.memoryFolders.create(name, folderDescription.value, parentForCreate.value?.folderPath || "");
      emit("saved", created.id);
    }
    showFolderDialog.value = false;
  } catch (cause) {
    saveError.value = messageOf(cause) || "The folder could not be saved.";
  } finally {
    saving.value = false;
  }
}

function confirmRemove(folder: MemoryFolder): void {
  const prefix = folder.folderPath ? `${folder.folderPath}/` : "";
  const hasSubfolders = Boolean(prefix && props.spaces.some(candidate => candidate.folderPath?.startsWith(prefix)));
  if (folder.fileCount === 0 && !hasSubfolders) {
    void removeFolder(folder);
    return;
  }
  pendingDeleteFolder.value = folder;
}

async function removeFolder(folder: MemoryFolder): Promise<void> {
  pendingDeleteFolder.value = null;
  try {
    await api.memoryFolders.remove(folder.id);
    emit("removed", folder);
  } catch (cause) {
    emit("error", `Could not remove ${folder.name}: ${messageOf(cause)}`);
  }
}

async function toggleAutoMemoryExclusion(folder: MemoryFolder): Promise<void> {
  try {
    await api.memoryFolders.update(folder.id, { autoMemoryExcluded: !folder.autoMemoryExcluded });
    emit("changed");
  } catch (cause) {
    emit("error", `Could not update ${folder.name}: ${messageOf(cause)}`);
  }
}

defineExpose({ openCreate, openEdit, confirmRemove, toggleAutoMemoryExclusion });
</script>

<template>
  <ModalDialog
    :show="showFolderDialog"
    :title="editingFolder ? 'Edit folder' : 'New memory folder'"
    :icon="editingFolder ? 'lucide:folder-pen' : 'lucide:folder-plus'"
    @close="closeFolderDialog"
  >
    <form
      class="space-y-3"
      @submit.prevent="saveFolder"
    >
      <div
        v-if="!editingFolder"
        class="text-xs text-ink-muted"
      >
        Inside: <span class="text-theme-300">{{ parentForCreate?.folderPath || parentForCreate?.name || "Memory root" }}</span>
      </div>
      <FormField
        label="Name"
        :hint="editingFolder ? undefined : 'New folders are included in automatic memory routing by default. You can exclude them from the folder menu at any time.'"
      >
        <TextField
          v-model="folderName"
          placeholder="e.g. Project Notes"
          :disabled="saving"
        />
      </FormField>
      <FormField
        label="Description"
        optional
      >
        <TextField
          v-model="folderDescription"
          :disabled="saving"
        />
      </FormField>
      <p
        v-if="saveError"
        role="alert"
        class="text-sm text-status-danger"
      >
        {{ saveError }}
      </p>
      <div class="flex justify-end gap-2 pt-2">
        <BaseButton
          variant="ghost"
          :disabled="saving"
          @click="closeFolderDialog"
        >
          Cancel
        </BaseButton>
        <BaseButton
          type="submit"
          variant="primary"
          :disabled="!folderName.trim() || saving"
        >
          {{ saving ? "Saving…" : editingFolder ? "Save" : "Create" }}
        </BaseButton>
      </div>
    </form>
  </ModalDialog>

  <ModalDialog
    :show="Boolean(pendingDeleteFolder)"
    title="Remove memory folder"
    icon="lucide:trash-2"
    icon-color="red"
    @close="pendingDeleteFolder = null"
  >
    <p class="leading-relaxed text-ink-secondary">
      Remove <strong class="text-theme-200">{{ pendingDeleteFolder?.name }}</strong>? Its folder will be moved to the memory trash and its indexes will be removed.
    </p>
    <template #actions>
      <BaseButton
        variant="danger"
        size="lg"
        class="w-full"
        @click="removeFolder(pendingDeleteFolder!)"
      >
        Remove folder
      </BaseButton>
      <BaseButton
        size="lg"
        class="w-full"
        @click="pendingDeleteFolder = null"
      >
        Cancel
      </BaseButton>
    </template>
  </ModalDialog>
</template>
