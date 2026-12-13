<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import AgentAvatar from '../shared/AgentAvatar.vue'
import Menu from '../shared/Menu.vue'
import MenuItem from '../shared/MenuItem.vue'
import MenuLabel from '../shared/MenuLabel.vue'
import MenuSeparator from '../shared/MenuSeparator.vue'
import type { PopoverAnchor } from '../shared/popover'
import type { ProjectTaskDto } from '@shared/types'
import type { AgentDefinition } from '../../api/types'

export interface TaskContextMenu {
  task: ProjectTaskDto
  anchor: PopoverAnchor
}

const props = defineProps<{
  menu: TaskContextMenu | null
  agents: AgentDefinition[]
}>()

const emit = defineEmits<{
  close: []
  run: [task: ProjectTaskDto]
  assign: [task: ProjectTaskDto, agentId: string | null]
  done: [task: ProjectTaskDto]
  delete: [task: ProjectTaskDto]
}>()

/** How long the agent list survives the pointer crossing other items on its way there. */
const AGENTS_CLOSE_DELAY = 300

const assignItem = ref<InstanceType<typeof MenuItem> | null>(null)
const agentsOpen = ref(false)
/** Only a list opened by click or keyboard takes focus; hovering must not steal it. */
const focusAgents = ref(false)
let agentsCloseTimer: ReturnType<typeof setTimeout> | null = null

const isDone = computed(() => props.menu?.task.status === 'done')

/** Same order as the agent picker: favorites first, then the user's order. */
const sortedAgents = computed(() => [...props.agents].sort((a, b) => {
  if (a.favorite !== b.favorite) return a.favorite ? -1 : 1
  return (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name)
}))

function openAgents(focus = false): void {
  cancelCloseAgents()
  focusAgents.value = focus
  agentsOpen.value = true
}

function closeAgents(): void {
  cancelCloseAgents()
  agentsOpen.value = false
}

function cancelCloseAgents(): void {
  if (agentsCloseTimer) clearTimeout(agentsCloseTimer)
  agentsCloseTimer = null
}

function scheduleCloseAgents(): void {
  if (!agentsOpen.value || agentsCloseTimer) return
  agentsCloseTimer = setTimeout(closeAgents, AGENTS_CLOSE_DELAY)
}

function assign(agentId: string | null): void {
  emit('assign', props.menu!.task, agentId)
  emit('close')
}

watch(() => props.menu, closeAgents)
onBeforeUnmount(cancelCloseAgents)
</script>

<template>
  <Menu
    :open="Boolean(menu)"
    :anchor="menu?.anchor"
    :label="`Actions for ${menu?.task.title}`"
    data-task-context-menu
    data-testid="task-context-menu"
    class="w-52"
    @close="emit('close')"
  >
    <MenuLabel>{{ menu?.task.title }}</MenuLabel>
    <MenuItem
      icon="lucide:play"
      :disabled="isDone"
      :title="isDone ? 'This task is already done' : 'Start a chat for this task'"
      @select="emit('run', menu!.task)"
      @mouseenter="scheduleCloseAgents"
    >
      Run
    </MenuItem>
    <MenuItem
      ref="assignItem"
      icon="lucide:bot"
      keep-open
      aria-haspopup="menu"
      :aria-expanded="agentsOpen"
      :class="{ 'bg-theme-800': agentsOpen }"
      @select="openAgents(true)"
      @mouseenter="openAgents()"
      @keydown.right.prevent="openAgents(true)"
    >
      Assign agent
      <template #trailing>
        <Icon
          icon="lucide:chevron-right"
          class="h-4 w-4 shrink-0 text-ink-muted"
        />
      </template>
    </MenuItem>
    <MenuItem
      icon="lucide:circle-check"
      :disabled="isDone"
      @select="emit('done', menu!.task)"
      @mouseenter="scheduleCloseAgents"
    >
      Mark as done
    </MenuItem>
    <MenuSeparator />
    <MenuItem
      icon="lucide:trash-2"
      tone="danger"
      @select="emit('delete', menu!.task)"
      @mouseenter="scheduleCloseAgents"
    >
      Delete
    </MenuItem>
  </Menu>

  <Menu
    :open="Boolean(menu) && agentsOpen"
    :anchor="assignItem?.element"
    label="Assign agent"
    placement="right"
    :max-height="288"
    :autofocus="focusAgents"
    data-task-agent-menu
    class="w-56"
    @close="closeAgents"
    @mouseenter="cancelCloseAgents"
    @keydown.left.prevent="closeAgents"
  >
    <MenuItem
      icon="lucide:message-square"
      :checked="!menu?.task.assigneeAgentId"
      radio
      @select="assign(null)"
    >
      Project default
    </MenuItem>
    <MenuSeparator v-if="sortedAgents.length" />
    <MenuItem
      v-for="agent in sortedAgents"
      :key="agent.id"
      :checked="menu?.task.assigneeAgentId === agent.id"
      radio
      :title="agent.description || undefined"
      @select="assign(agent.id)"
    >
      <template #icon>
        <span class="h-4 w-4 shrink-0 overflow-hidden rounded">
          <AgentAvatar
            :name="agent.name"
            :icon-url="agent.iconUrl"
            :avatar="agent.avatar"
          />
        </span>
      </template>
      {{ agent.name }}
    </MenuItem>
  </Menu>
</template>
