<script setup lang="ts">
import Menu from "../shared/Menu.vue";
import MenuItem from "../shared/MenuItem.vue";
import MenuLabel from "../shared/MenuLabel.vue";
import MenuSeparator from "../shared/MenuSeparator.vue";
import type { MemoryFileStatus, MemoryFolder } from "../../api/types";
import type { ExplorerContextMenu } from "./memory-file-explorer-types";
import { OPT_IN_MEMORY_FOLDER_HINT } from "../../utils/memory-folder-selection";

defineProps<{
  menu: ExplorerContextMenu | null;
  spaceCount: number;
}>();

const emit = defineEmits<{
  close: [];
  openFolder: [folder: MemoryFolder];
  createFolder: [folder: MemoryFolder];
  editFolder: [folder: MemoryFolder];
  toggleAutoMemoryExclusion: [folder: MemoryFolder];
  deleteFolder: [folder: MemoryFolder];
  openDocument: [file: MemoryFileStatus];
  moveDocument: [file: MemoryFileStatus];
  indexDocument: [file: MemoryFileStatus];
  forgetDocument: [file: MemoryFileStatus];
  removeDocument: [file: MemoryFileStatus];
}>();
</script>

<template>
  <Menu
    :open="Boolean(menu)"
    :anchor="menu"
    :label="`${menu?.folder?.name ?? menu?.file?.fileName} options`"
    data-memory-context-menu
    data-testid="memory-explorer-context-menu"
    class="w-72"
    @close="emit('close')"
  >
    <template v-if="menu?.kind === 'folder' && menu.folder">
      <MenuItem
        icon="lucide:folder-open"
        @select="emit('openFolder', menu.folder)"
      >
        Open
      </MenuItem>
      <MenuItem
        icon="lucide:folder-plus"
        @select="emit('createFolder', menu.folder)"
      >
        Add subfolder
      </MenuItem>
      <MenuItem
        icon="lucide:folder-pen"
        @select="emit('editFolder', menu.folder)"
      >
        Rename Folder
      </MenuItem>
      <MenuItem
        :icon="menu.folder.autoMemoryExcluded ? 'lucide:folder-check' : 'lucide:folder-minus'"
        :title="menu.folder.autoMemoryExcluded
          ? 'Agents and chats with All Memory can read this folder again.'
          : OPT_IN_MEMORY_FOLDER_HINT"
        @select="emit('toggleAutoMemoryExclusion', menu.folder)"
      >
        {{ menu.folder.autoMemoryExcluded ? 'Include in All Memory' : 'Make opt-in (leave out of All Memory)' }}
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        icon="lucide:trash-2"
        tone="danger"
        @select="emit('deleteFolder', menu.folder)"
      >
        Delete folder
      </MenuItem>
    </template>
    <template v-else-if="menu?.kind === 'document' && menu.file">
      <MenuLabel>{{ menu.file.fileName }}</MenuLabel>
      <MenuItem
        v-if="menu.file.textDirect"
        icon="lucide:file-pen-line"
        @select="emit('openDocument', menu.file)"
      >
        Open
      </MenuItem>
      <MenuItem
        v-if="spaceCount > 1"
        icon="lucide:folder-input"
        @select="emit('moveDocument', menu.file)"
      >
        Move
      </MenuItem>
      <MenuItem
        v-if="menu.file.supported && (menu.file.status === 'needs_reindex' || menu.file.status === 'not_indexed')"
        icon="lucide:search-check"
        tone="warning"
        @select="emit('indexDocument', menu.file)"
      >
        Index files
      </MenuItem>
      <MenuItem
        v-if="menu.file.supported && menu.file.status !== 'not_indexed'"
        icon="lucide:brain-circuit"
        tone="warning"
        @select="emit('forgetDocument', menu.file)"
      >
        Drop Index
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        icon="lucide:trash-2"
        tone="danger"
        @select="emit('removeDocument', menu.file)"
      >
        Remove
      </MenuItem>
    </template>
  </Menu>
</template>
