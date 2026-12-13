<script setup lang="ts">
/** Pin, move or delete the chats selected in the sidebar. */
import { computed, ref } from 'vue'
import IconButton from '../shared/IconButton.vue'
import Menu from '../shared/Menu.vue'
import MenuItem from '../shared/MenuItem.vue'
import MenuLabel from '../shared/MenuLabel.vue'
import SelectionBar from '../shared/SelectionBar.vue'
import ProjectIcon from '../project/ProjectIcon.vue'
import { useChatSelection, type SelectableChat } from '../../composables/useChatSelection'
import { useDeleteChats } from '../../composables/useDeleteChats'
import { useChatStore } from '../../stores/chat.store'
import { useProjectsStore } from '../../stores/projects.store'

const chatStore = useChatStore()
const projectsStore = useProjectsStore()
const { chats, clear } = useChatSelection()
const deleteChats = useDeleteChats()

const projectMenu = ref<HTMLElement | null>(null)
const busy = ref(false)
const error = ref('')
const allPinned = computed(() => chats.value.every((chat) => chat.pinned))

/** Runs one step per chat, then lets the lists reload once. */
async function run(failure: string, targets: SelectableChat[], step: (id: string) => Promise<void>): Promise<void> {
  busy.value = true
  error.value = ''
  try {
    for (const chat of targets) await step(chat.id)
    clear()
  } catch (cause) {
    error.value = `${failure}: ${cause instanceof Error ? cause.message : String(cause)}`
  } finally {
    busy.value = false
    chatStore.conversationListRevision++
  }
}

function togglePins(): void {
  const pinned = !allPinned.value
  void run(`Not every chat could be ${pinned ? 'pinned' : 'unpinned'}`, chats.value.filter((chat) => Boolean(chat.pinned) !== pinned), (id) => chatStore.pinConversation(id, pinned))
}

async function move(projectId: string | null): Promise<void> {
  await run('Not every chat could be moved', chats.value, (id) => chatStore.moveConversation(id, projectId))
  void projectsStore.load().catch(() => undefined)
}

async function deleteSelected(): Promise<void> {
  error.value = ''
  if (await deleteChats(chats.value)) clear()
}
</script>

<template>
  <div>
    <p
      v-if="error"
      role="alert"
      class="px-3 pb-2 text-xs text-status-danger"
    >
      {{ error }}
    </p>
    <SelectionBar
      :count="chats.length"
      docked
      @clear="clear"
    >
      <IconButton
        :icon="allPinned ? 'lucide:pin-off' : 'lucide:pin'"
        :label="allPinned ? 'Unpin selected chats' : 'Pin selected chats'"
        :disabled="busy"
        @click="togglePins"
      />
      <IconButton
        icon="lucide:folder-input"
        label="Move selected chats to a project"
        aria-haspopup="menu"
        :aria-expanded="Boolean(projectMenu)"
        :active="Boolean(projectMenu)"
        :disabled="busy"
        @click="projectMenu = projectMenu ? null : $event.currentTarget as HTMLElement"
      />
      <IconButton
        icon="lucide:trash-2"
        variant="danger"
        :label="allPinned ? 'Unpin these chats before deleting them' : 'Delete selected chats'"
        :disabled="busy || allPinned"
        @click="deleteSelected"
      />
    </SelectionBar>
    <Menu
      :open="Boolean(projectMenu)"
      :anchor="projectMenu"
      label="Move to project"
      placement="above"
      align="end"
      :max-height="320"
      class="w-56"
      @close="projectMenu = null"
    >
      <MenuLabel>Move to</MenuLabel>
      <MenuItem
        icon="lucide:circle-off"
        @select="move(null)"
      >
        No project
      </MenuItem>
      <MenuItem
        v-for="project in projectsStore.activeProjects"
        :key="project.id"
        @select="move(project.id)"
      >
        <template #icon>
          <ProjectIcon
            :project="project"
            class="h-4 w-4 shrink-0"
          />
        </template>
        {{ project.name }}
      </MenuItem>
    </Menu>
  </div>
</template>
