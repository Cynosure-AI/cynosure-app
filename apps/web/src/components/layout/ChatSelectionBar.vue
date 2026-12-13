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
import { askConfirm } from '../../composables/useConfirm'
import { useChatStore } from '../../stores/chat.store'
import { useProjectsStore } from '../../stores/projects.store'
import { nameList } from '../../utils/selection'

const chatStore = useChatStore()
const projectsStore = useProjectsStore()
const { chats, isSelected, remove, clear } = useChatSelection()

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

function confirmDelete(): void {
  error.value = ''
  const targets = chats.value.filter((chat) => !chat.pinned)
  const kept = chats.value.length - targets.length
  const single = targets.length === 1
  void askConfirm({
    title: single ? `Delete “${targets[0].title}”?` : `Delete ${targets.length} chats?`,
    message: `${single ? 'The chat is' : 'The chats are'} deleted with all messages. This cannot be undone.${
      kept ? ` ${kept} pinned ${kept === 1 ? 'chat is' : 'chats are'} kept.` : ''}`,
    detail: single ? undefined : nameList(targets.map((chat) => chat.title)),
    confirmLabel: single ? 'Delete chat' : 'Delete chats',
    tone: 'danger',
    action: async () => {
      // The open chat goes last: deleting it opens the next one, which must not be deleted too.
      const open = chatStore.activeConversationId
      for (const { id } of [...targets].sort((a, b) => Number(a.id === open) - Number(b.id === open))) {
        // After a failure, trying again goes on with what is left.
        if (!isSelected(id)) continue
        await chatStore.deleteConversation(id)
        remove(id)
      }
      clear()
    },
  }).then(() => { chatStore.conversationListRevision++ })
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
        @click="confirmDelete"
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
