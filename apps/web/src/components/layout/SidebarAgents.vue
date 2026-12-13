<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Icon } from '@iconify/vue'

import { api, type ConversationRow } from '../../api/client'
import { wsConnected } from '../../api/http'
import { useChatStore } from '../../stores/chat.store'
import { useAgentStore } from '../../stores/agent-runtime.store'
import { useAgentDefinitionsStore } from '../../stores/agent-definitions.store'
import { useCynoStore } from '../../stores/cyno.store'
import { useProviderStore } from '../../stores/provider.store'
import type { AvatarConfig } from '../../utils/avatar'
import IconButton from '../shared/IconButton.vue'
import ChatActionsMenu from '../chat/ChatActionsMenu.vue'
import SelectionCheckbox from '../shared/SelectionCheckbox.vue'
import { useChatSelection } from '../../composables/useChatSelection'
import AgentAvatar from '../shared/AgentAvatar.vue'
import DreamingBadge from '../shared/DreamingBadge.vue'
import HoverTooltip from '../shared/HoverTooltip.vue'
import Menu from '../shared/Menu.vue'
import MenuItem from '../shared/MenuItem.vue'
import { contextMenuAnchor, type PopoverAnchor } from '../shared/popover'

/** Recent chats scanned to order agents by last use and to place live chats under them. */
const RECENT_SCAN_SIZE = 200
const INITIAL_CHATS = 5
const MORE_CHATS_PAGE_SIZE = 20
/** Cyno's chats have no agent id; the API takes an empty string for them. */
const CYNO_KEY = ''

type AgentChats = {
  items: ConversationRow[]
  total: number
  loading: boolean
}

type AgentEntry = {
  key: string
  name: string
  iconUrl: string | null
  avatar: AvatarConfig | null
  pending: boolean
  favorite: boolean
  lastUsedAt: number
}

const props = withDefaults(defineProps<{
  collapsed?: boolean
  activeConversationIds?: string[]
  awaitingConversationIds?: string[]
  /** Chats Dream is reviewing in the background. */
  dreamingConversationIds?: string[]
  filters?: string[]
  /** Leave out chats that belong to a project; they are listed under their project. */
  excludeProjectChats?: boolean
}>(), {
  collapsed: false,
  activeConversationIds: () => [],
  awaitingConversationIds: () => [],
  dreamingConversationIds: () => [],
  filters: () => ['all'],
})

const route = useRoute()
const router = useRouter()
const chatStore = useChatStore()
const agentStore = useAgentStore()
const selection = useChatSelection()
const agentDefs = useAgentDefinitionsStore()
const cyno = useCynoStore()
const providerStore = useProviderStore()

const recentChats = ref<ConversationRow[]>([])
const recentLoaded = ref(false)
const chatsByAgent = ref<Record<string, AgentChats>>({})
const expanded = ref(new Set<string>())
/** The open menu: a chat's when it has an id, otherwise its agent's. */
const openMenu = ref<{ key: string; id?: string; anchor: PopoverAnchor } | null>(null)
const editingId = ref<string | null>(null)
const editingTitle = ref('')
const titleInputRef = ref<HTMLInputElement | null>(null)
let refreshTimer: ReturnType<typeof setTimeout> | undefined
let recentToken = 0
const liveCleanups: Array<() => void> = []

const filterAll = computed(() => !props.filters.length || props.filters.includes('all'))

function keyOf(agentId: string | null | undefined): string {
  return agentId ?? CYNO_KEY
}

const lastUsedByAgent = computed(() => {
  const latest = new Map<string, number>()
  for (const chat of recentChats.value) {
    const key = keyOf(chat.agent_id)
    latest.set(key, Math.max(latest.get(key) ?? 0, chat.updated_at))
  }
  return latest
})

// Every agent: favorites first, then most recently used; unused ones follow by name.
// A narrowed filter lists only the agents that have matching chats.
const agents = computed<AgentEntry[]>(() => {
  const entries: AgentEntry[] = [
    {
      key: CYNO_KEY,
      name: cyno.name,
      iconUrl: cyno.iconUrl,
      avatar: cyno.avatar,
      pending: !cyno.profile,
      favorite: false,
      lastUsedAt: lastUsedByAgent.value.get(CYNO_KEY) ?? 0,
    },
    ...agentDefs.agents.map((agent) => ({
      key: agent.id,
      name: agent.name,
      iconUrl: agent.iconUrl,
      avatar: agent.avatar,
      pending: false,
      favorite: agent.favorite,
      lastUsedAt: lastUsedByAgent.value.get(agent.id) ?? 0,
    })),
  ]
  return entries
    .filter((entry) => filterAll.value || entry.lastUsedAt > 0)
    .sort((a, b) =>
      Number(b.favorite) - Number(a.favorite) ||
      (b.lastUsedAt - a.lastUsedAt) ||
      a.name.localeCompare(b.name))
})

const menuAgent = computed(() => openMenu.value?.id ? undefined : agents.value.find((entry) => entry.key === openMenu.value?.key))
const menuChat = computed(() => openMenu.value?.id
  ? chatsByAgent.value[openMenu.value.key]?.items.find((chat) => chat.id === openMenu.value?.id)
  : undefined)

const runningIds = computed(() => {
  const ids = new Set([
    ...props.activeConversationIds,
    ...agentStore.liveExecutionConversationIds,
  ])
  if (chatStore.activeConversationIsStreaming && chatStore.activeConversationId) {
    ids.add(chatStore.activeConversationId)
  }
  return ids
})

const dreamingIds = computed(() => new Set(props.dreamingConversationIds))

const awaitingIds = computed(() => new Set([
  ...props.awaitingConversationIds,
  ...agentStore.awaitingHITLConvIds,
]))

function agentKeysWith(conversationIds: Set<string>): Set<string> {
  const keys = new Set<string>()
  for (const chat of recentChats.value) {
    if (conversationIds.has(chat.id)) keys.add(keyOf(chat.agent_id))
  }
  for (const [key, chats] of Object.entries(chatsByAgent.value)) {
    if (chats.items.some((chat) => conversationIds.has(chat.id))) keys.add(key)
  }
  return keys
}

const runningAgentKeys = computed(() => agentKeysWith(runningIds.value))
const awaitingAgentKeys = computed(() => agentKeysWith(awaitingIds.value))
const dreamingAgentKeys = computed(() => agentKeysWith(dreamingIds.value))
const waitingAgentKeys = computed(() => {
  const keys = new Set<string>()
  const chats = [...recentChats.value, ...Object.values(chatsByAgent.value).flatMap((group) => group.items)]
  for (const chat of chats) {
    if (isWaiting(chat)) keys.add(keyOf(chat.agent_id))
  }
  return keys
})

/** The agent of the open chat, or of the fresh chat being started on /chat. */
const activeAgentKey = computed(() => {
  const id = chatStore.activeConversationId
  if (!id) return route.name === 'triggers-chat' ? keyOf(chatStore.activeAgentId) : null
  const chat = recentChats.value.find((item) => item.id === id) ??
    Object.values(chatsByAgent.value).flatMap((chats) => chats.items).find((item) => item.id === id)
  return chat ? keyOf(chat.agent_id) : null
})

/** Waiting for a scheduled wait to resume it, and not doing anything else meanwhile. */
function isWaiting(chat: ConversationRow): boolean {
  return Boolean(chat.wait_until) && !runningIds.value.has(chat.id)
}

function resumeLabel(chat: ConversationRow): string {
  return `Waiting. Resumes at ${new Date(chat.wait_until!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
}

// Data
function listChats(key: string, limit: number, offset: number, sort: 'updated' | 'sidebar' = 'sidebar') {
  return api.chat.listConversationsPaginated(
    limit,
    offset,
    sort,
    undefined,
    key === CYNO_KEY ? null : key,
    props.filters,
    { excludeProjects: props.excludeProjectChats },
  )
}

async function loadRecent(): Promise<void> {
  const token = ++recentToken
  try {
    const { items } = await api.chat.listConversationsPaginated(
      RECENT_SCAN_SIZE,
      0,
      'updated',
      undefined,
      undefined,
      props.filters,
      { excludeProjects: props.excludeProjectChats },
    )
    if (token !== recentToken) return
    recentChats.value = items
    recentLoaded.value = true
  } catch {
    // Keep the last known order until the next refresh.
  }
}

/** Reloads an agent's chats, keeping as many rows as are already shown. */
async function loadChats(key: string): Promise<void> {
  const current = chatsByAgent.value[key]
  const limit = Math.max(INITIAL_CHATS, current?.items.length ?? 0)
  try {
    const { items, total } = await listChats(key, limit, 0)
    chatsByAgent.value = { ...chatsByAgent.value, [key]: { items, total, loading: false } }
  } catch {
    // Keep cached chats until the next refresh.
  }
}

async function loadMore(key: string): Promise<void> {
  const current = chatsByAgent.value[key]
  if (!current || current.loading) return
  current.loading = true
  try {
    const { items, total } = await listChats(key, MORE_CHATS_PAGE_SIZE, current.items.length)
    const known = new Set(current.items.map((chat) => chat.id))
    current.items = [...current.items, ...items.filter((chat) => !known.has(chat.id))]
    current.total = total
  } catch {
    // The button stays so the user can try again.
  } finally {
    current.loading = false
  }
}

function refresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined
    void loadRecent()
    for (const key of expanded.value) void loadChats(key)
  }, 200)
}

// Expand/collapse animation: height runs between 0 and the measured content height.
function expandHeight(el: Element): void {
  const list = el as HTMLElement
  list.style.height = '0px'
  void list.offsetHeight
  list.style.height = `${list.scrollHeight}px`
}

function collapseHeight(el: Element): void {
  const list = el as HTMLElement
  list.style.height = `${list.scrollHeight}px`
  void list.offsetHeight
  list.style.height = '0px'
}

function clearHeight(el: Element): void {
  (el as HTMLElement).style.height = ''
}

function setExpanded(key: string, open: boolean): void {
  // One agent is open at a time, like projects.
  expanded.value = open ? new Set([key]) : new Set()
  if (open) void loadChats(key)
}

// Navigation and interaction
function onChatClick(event: MouseEvent | KeyboardEvent, row: ConversationRow, list: ConversationRow[]): void {
  closeMenu()
  if (!selection.handleClick(event, row, list)) void openChat(row)
}

async function openChat(row: ConversationRow): Promise<void> {
  closeMenu()
  await chatStore.selectConversation(row.id, row.agent_id)
  await router.push({ name: 'conversation', params: { conversationId: row.id } })
}

/** Opens a folded agent's pending approval chat, otherwise starts a fresh chat; a second click folds it away. */
async function selectAgent(entry: AgentEntry): Promise<void> {
  closeMenu()
  const awaitingChat = props.collapsed || !expanded.value.has(entry.key)
    ? [...recentChats.value, ...(chatsByAgent.value[entry.key]?.items ?? [])]
      .find((chat) => keyOf(chat.agent_id) === entry.key && awaitingIds.value.has(chat.id))
    : undefined
  if (
    !props.collapsed && expanded.value.has(entry.key) &&
    activeAgentKey.value === entry.key && !chatStore.activeConversationId
  ) {
    setExpanded(entry.key, false)
    return
  }
  if (!props.collapsed) setExpanded(entry.key, true)
  if (awaitingChat) {
    await openChat(awaitingChat)
    return
  }
  await startAgentChat(entry)
}

async function startAgentChat(entry: AgentEntry): Promise<void> {
  closeMenu()
  await chatStore.setActiveAgent(entry.key === CYNO_KEY ? null : entry.key)
  const providerId = entry.key !== CYNO_KEY ? agentDefs.get(entry.key)?.providerId : undefined
  if (providerId) providerStore.setLastUsed(providerId)
  await chatStore.startNewChat()
  await router.push({ name: 'triggers-chat' })
}

function closeMenu(): void {
  openMenu.value = null
}

function toggleMenu(id: string, key: string, event: MouseEvent): void {
  openMenu.value = openMenu.value?.id === id ? null : { id, key, anchor: event.currentTarget as HTMLElement }
}

function openContextMenu(id: string, key: string, event: MouseEvent): void {
  editingId.value = null
  openMenu.value = { id, key, anchor: contextMenuAnchor(event) }
}

function openAgentMenu(entry: AgentEntry, event: MouseEvent | KeyboardEvent): void {
  openMenu.value = { key: entry.key, anchor: contextMenuAnchor(event) }
}

async function toggleAgentFavorite(entry: AgentEntry): Promise<void> {
  await agentDefs.update(entry.key, { favorite: !entry.favorite })
}

async function editAgent(entry: AgentEntry): Promise<void> {
  await router.push(entry.key === CYNO_KEY
    ? { name: 'cyno', query: { returnTo: route.fullPath } }
    : { name: 'agent-detail', params: { id: entry.key }, query: { returnTo: route.fullPath } })
}

function setTitleInput(element: unknown): void {
  titleInputRef.value = element as HTMLInputElement | null
}

async function togglePin(chat: ConversationRow, key: string): Promise<void> {
  const pinned = !chat.pinned
  await chatStore.pinConversation(chat.id, pinned)
  chat.pinned = Number(pinned)
  await loadChats(key)
}

function startRename(chat: ConversationRow): void {
  editingId.value = chat.id
  editingTitle.value = chat.title
  void nextTick(() => titleInputRef.value?.select())
}

async function commitRename(chat: ConversationRow): Promise<void> {
  if (editingId.value !== chat.id) return
  const title = editingTitle.value.trim()
  editingId.value = null
  if (!title || title === chat.title) return
  await chatStore.renameConversation(chat.id, title)
  chat.title = title
}

async function deleteConversation(chat: ConversationRow, key: string): Promise<void> {
  if (chat.pinned) return
  await chatStore.deleteConversation(chat.id)
  selection.remove(chat.id)
  const chats = chatsByAgent.value[key]
  if (chats) {
    chats.items = chats.items.filter((item) => item.id !== chat.id)
    chats.total = Math.max(0, chats.total - 1)
  }
  recentChats.value = recentChats.value.filter((item) => item.id !== chat.id)
}

// The open chat's agent unfolds on its own, like the current project does.
watch(activeAgentKey, (key) => {
  if (key !== null && !props.collapsed && !expanded.value.has(key)) setExpanded(key, true)
})

watch(
  [
    () => chatStore.activeConversationId,
    () => chatStore.activeProjectId,
    () => chatStore.conversationListRevision,
    () => props.activeConversationIds.join('|'),
  ],
  refresh,
)

watch(() => props.filters, () => {
  chatsByAgent.value = {}
  refresh()
}, { deep: true })

watch(wsConnected, (connected) => {
  if (connected) refresh()
})

onMounted(() => {
  liveCleanups.push(
    api.chat.onEvent((event) => {
      if (event.type === 'title-updated' || (event.type === 'transcript-item' && event.item.type === 'message')) {
        refresh()
      }
    }),
    api.chat.onRunStateChanged(refresh),
    api.chat.onWaitsChanged(refresh),
    api.agent.onHITLRequest(refresh),
  )
  if (!agentDefs.loaded) void agentDefs.load().catch(() => undefined)
  void loadRecent()
})

onBeforeUnmount(() => {
  if (refreshTimer) clearTimeout(refreshTimer)
  recentToken++
  liveCleanups.forEach((cleanup) => cleanup())
})
</script>

<template>
  <div
    class="min-h-0 flex-1 space-y-0.5 overflow-y-auto"
    :class="{ 'agents-collapsed': collapsed }"
  >
    <div
      v-for="entry in agents"
      :key="entry.key || 'cyno'"
      class="space-y-0.5"
    >
      <!-- Agent row -->
      <div
        class="group/agent relative"
        @contextmenu.prevent.stop="openAgentMenu(entry, $event)"
      >
        <HoverTooltip
          placement="right"
          block
          :disabled="!collapsed"
        >
          <button
            type="button"
            class="agent-row flex min-h-9 w-full items-center gap-2.5 rounded-lg py-2 pl-3 pr-10 text-left text-[0.8125rem] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent-500"
            :class="
              activeAgentKey === entry.key
                ? 'agent-row--active text-theme-100'
                : 'text-ink-secondary hover:bg-theme-800 hover:text-theme-100'
            "
            :aria-expanded="collapsed ? undefined : expanded.has(entry.key)"
            :aria-label="entry.name"
            :title="collapsed ? undefined : entry.name"
            @click="selectAgent(entry)"
            @keydown.shift.f10.prevent.stop="openAgentMenu(entry, $event)"
          >
            <span class="relative h-5 w-5 shrink-0">
              <span class="relative flex h-5 w-5 items-center justify-center overflow-hidden rounded-lg bg-theme-800">
                <span
                  class="h-full w-full"
                  :class="{ 'opacity-15': !expanded.has(entry.key) && (runningAgentKeys.has(entry.key) || waitingAgentKeys.has(entry.key)) }"
                >
                  <AgentAvatar
                    :name="entry.name"
                    :icon-url="entry.iconUrl"
                    :avatar="entry.avatar"
                    :pending="entry.pending"
                  />
                </span>
                <!-- A folded agent shows its chats' status over its face. -->
                <span
                  v-if="!expanded.has(entry.key) && runningAgentKeys.has(entry.key) && !awaitingAgentKeys.has(entry.key)"
                  class="absolute inset-0 flex items-center justify-center bg-theme-950/30"
                  role="img"
                  :aria-label="`A chat with ${entry.name} is running`"
                >
                  <Icon
                    icon="lucide:loader-circle"
                    class="h-3.5 w-3.5 animate-spin text-accent-fg drop-shadow-sm"
                  />
                </span>
                <span
                  v-else-if="!expanded.has(entry.key) && waitingAgentKeys.has(entry.key) && !awaitingAgentKeys.has(entry.key)"
                  class="absolute inset-0 flex items-center justify-center bg-theme-950/30"
                  role="img"
                  :aria-label="`A chat with ${entry.name} is waiting to resume`"
                  :title="`A chat with ${entry.name} is waiting to resume`"
                >
                  <Icon
                    icon="lucide:hourglass"
                    class="h-3.5 w-3.5 text-status-info drop-shadow-sm"
                  />
                </span>
                <span
                  v-if="!expanded.has(entry.key) && awaitingAgentKeys.has(entry.key)"
                  class="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-amber-400 ring-2 ring-theme-900 animate-pulse"
                  :title="`A chat with ${entry.name} is waiting for your approval`"
                />
                <DreamingBadge
                  v-else-if="!expanded.has(entry.key) && dreamingAgentKeys.has(entry.key)"
                  :label="`Dreaming over a chat with ${entry.name}`"
                />
              </span>
              <!-- Favorites sort to the top; the star says why. -->
              <span
                v-if="entry.favorite && (expanded.has(entry.key) || (!awaitingAgentKeys.has(entry.key) && !dreamingAgentKeys.has(entry.key)))"
                class="pointer-events-none absolute -bottom-1 -right-1 flex h-2.5 w-2.5 items-center justify-center rounded-full bg-theme-900"
                role="img"
                aria-label="Favorite"
                title="Favorite"
              >
                <Icon
                  icon="lucide:star"
                  class="h-2 w-2 fill-current text-status-warning"
                />
              </span>
            </span>

            <span
              v-if="!collapsed"
              class="min-w-0 flex-1 truncate"
              :class="{ 'text-amber-200': awaitingAgentKeys.has(entry.key) }"
            >
              {{ entry.name }}
            </span>
          </button>
          <template #content>
            {{ entry.name }}
          </template>
        </HoverTooltip>

        <!-- New chat with this agent -->
        <IconButton
          v-if="!collapsed"
          icon="lucide:plus"
          :label="`New chat with ${entry.name}`"
          size="sm"
          class="absolute right-2 top-1/2 -translate-y-1/2 opacity-0 group-hover/agent:opacity-100 group-focus-within/agent:opacity-100 focus-visible:opacity-100 max-md:opacity-100"
          title="New chat"
          @click="startAgentChat(entry)"
        />
      </div>

      <!-- Recent chats; shown once loaded so the list opens to its full height -->
      <Transition
        name="agent-chats"
        @enter="expandHeight"
        @after-enter="clearHeight"
        @leave="collapseHeight"
        @after-leave="clearHeight"
      >
        <ul
          v-if="!collapsed && expanded.has(entry.key) && chatsByAgent[entry.key]"
          class="mb-1 ml-[1.15rem] space-y-0.5 border-l border-theme-800 pl-2"
        >
          <li
            v-for="chat in chatsByAgent[entry.key].items"
            :key="chat.id"
            class="group/chat relative"
          >
            <div
              role="button"
              tabindex="0"
              class="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-theme-800/70"
              :class="[
                chat.id === chatStore.activeConversationId
                  ? 'bg-theme-800 text-theme-100'
                  : 'text-theme-300',
                {
                  'bg-amber-500/20 font-medium text-amber-200 hover:bg-amber-500/25':
                    awaitingIds.has(chat.id),
                },
              ]"
              :title="chat.title"
              @click="onChatClick($event, chat, chatsByAgent[entry.key].items)"
              @mousedown.shift.prevent
              @contextmenu.prevent.stop="openContextMenu(chat.id, entry.key, $event)"
              @keydown.enter.self.prevent="onChatClick($event, chat, chatsByAgent[entry.key].items)"
              @keydown.space.self.prevent="onChatClick($event, chat, chatsByAgent[entry.key].items)"
            >
              <SelectionCheckbox
                v-if="selection.selecting.value"
                :checked="selection.isSelected(chat.id)"
                :label="`Select ${chat.title}`"
                @toggle="selection.toggle(chat, chatsByAgent[entry.key].items, $event)"
              />
              <span
                v-if="awaitingIds.has(chat.id)"
                class="h-2 w-2 shrink-0 rounded-full bg-amber-400 animate-pulse"
                aria-label="Waiting for your approval"
              />
              <Icon
                v-else-if="runningIds.has(chat.id)"
                icon="lucide:loader-circle"
                class="h-3 w-3 shrink-0 animate-spin text-accent-fg"
              />
              <Icon
                v-else-if="isWaiting(chat)"
                icon="lucide:hourglass"
                class="h-3 w-3 shrink-0 text-status-info"
                role="img"
                :aria-label="resumeLabel(chat)"
                :title="resumeLabel(chat)"
              />
              <DreamingBadge
                v-else-if="dreamingIds.has(chat.id)"
                variant="inline"
              />
              <Icon
                v-else-if="chat.origin === 'cron'"
                icon="lucide:calendar-clock"
                class="h-3 w-3 shrink-0 text-ink-faint"
              />

              <Icon
                v-if="chat.pinned"
                icon="lucide:pin"
                class="h-3 w-3 shrink-0 text-status-warning"
              />
              <input
                v-if="editingId === chat.id"
                :ref="setTitleInput"
                v-model="editingTitle"
                class="min-w-0 flex-1 rounded border border-theme-600 bg-theme-900 px-1 py-0.5 text-xs text-theme-100 outline-none"
                aria-label="Conversation title"
                @click.stop
                @blur="commitRename(chat)"
                @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
                @keydown.escape.prevent="editingId = null"
              >
              <span
                v-else
                class="min-w-0 flex-1 truncate"
              >
                {{ chat.title }}
              </span>
              <button
                type="button"
                class="shrink-0 rounded-md p-1 text-ink-muted opacity-0 transition hover:bg-theme-700 hover:text-theme-200 group-hover/chat:opacity-100 focus-visible:opacity-100"
                :class="{ 'bg-theme-700 text-theme-200 opacity-100': openMenu?.id === chat.id }"
                aria-label="Chat options"
                aria-haspopup="menu"
                :aria-expanded="openMenu?.id === chat.id"
                @click.stop="toggleMenu(chat.id, entry.key, $event)"
              >
                <Icon
                  icon="lucide:ellipsis"
                  class="h-3.5 w-3.5"
                />
              </button>
            </div>
          </li>

          <!-- Empty state -->
          <li
            v-if="!chatsByAgent[entry.key].items.length"
            class="px-2 py-1 text-[11px] text-ink-faint"
          >
            No chats yet
          </li>

          <!-- Next page -->
          <li v-if="chatsByAgent[entry.key].items.length < chatsByAgent[entry.key].total">
            <button
              type="button"
              class="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] text-ink-muted transition-colors hover:bg-theme-800/70 hover:text-theme-200 disabled:opacity-60"
              :disabled="chatsByAgent[entry.key].loading"
              @click="loadMore(entry.key)"
            >
              <Icon
                v-if="chatsByAgent[entry.key].loading"
                icon="lucide:loader-circle"
                class="h-3 w-3 animate-spin"
              />
              Load more ({{ chatsByAgent[entry.key].total - chatsByAgent[entry.key].items.length }})
            </button>
          </li>
        </ul>
      </Transition>
    </div>

    <!-- Loading skeleton -->
    <template v-if="!recentLoaded && !collapsed">
      <div
        v-for="index in 4"
        :key="`skeleton-${index}`"
        class="flex min-h-9 animate-pulse items-center gap-2.5 px-3 py-2"
      >
        <div class="h-5 w-5 shrink-0 rounded-lg bg-theme-800" />
        <div
          class="h-2.5 rounded bg-theme-800"
          :class="index % 2 === 0 ? 'w-1/2' : 'w-2/3'"
        />
      </div>
    </template>

    <div
      v-else-if="!agents.length && !collapsed"
      class="px-3 py-2 text-[11px] text-ink-faint"
    >
      No matching chats
    </div>

    <ChatActionsMenu
      :anchor="menuChat && openMenu ? openMenu.anchor : null"
      :title="menuChat?.title"
      :pinned="Boolean(menuChat?.pinned)"
      @close="closeMenu"
      @pin="togglePin(menuChat!, openMenu!.key)"
      @rename="startRename(menuChat!)"
      @select="selection.toggle(menuChat!)"
      @delete="deleteConversation(menuChat!, openMenu!.key)"
    />

    <Menu
      :open="Boolean(menuAgent)"
      :anchor="openMenu?.anchor"
      :label="`${menuAgent?.name} options`"
      class="w-40"
      @close="closeMenu"
    >
      <MenuItem
        v-if="menuAgent?.key !== CYNO_KEY"
        :icon="menuAgent?.favorite ? 'lucide:star-off' : 'lucide:star'"
        @select="toggleAgentFavorite(menuAgent!)"
      >
        {{ menuAgent?.favorite ? 'Unfavorite' : 'Favorite' }}
      </MenuItem>
      <MenuItem
        icon="lucide:pencil"
        @select="editAgent(menuAgent!)"
      >
        Edit
      </MenuItem>
    </Menu>
  </div>
</template>

<style scoped>
.agents-collapsed {
  scrollbar-width: none;
}

.agents-collapsed::-webkit-scrollbar {
  display: none;
}

.agents-collapsed .agent-row {
  display: flex;
  justify-content: center;
  gap: 0;
  width: 2.5rem;
  min-height: 2.25rem;
  margin-inline: auto;
  padding: 0.5rem;
}

.agent-chats-enter-active,
.agent-chats-leave-active {
  overflow: hidden;
  transition:
    height 200ms cubic-bezier(0.22, 1, 0.36, 1),
    margin-bottom 200ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 160ms ease;
}

.agent-chats-enter-from,
.agent-chats-leave-to {
  margin-bottom: 0;
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .agent-chats-enter-active,
  .agent-chats-leave-active {
    transition: none;
  }
}

.agent-row--active {
  background: var(
    --theme-nav-active-background,
    color-mix(
      in srgb,
      var(--color-accent-500) 10%,
      var(--color-theme-800)
    )
  );

  box-shadow: var(
    --theme-nav-active-shadow,
    inset 3px 0 0 var(--color-accent-500)
  );
}
</style>
