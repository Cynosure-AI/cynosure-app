<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter, type LocationQueryRaw } from 'vue-router'
import { Icon } from '@iconify/vue'
import TextField from '../../components/shared/TextField.vue'
import IconButton from '../../components/shared/IconButton.vue'
import ProviderSettings from '../../components/settings/ProviderSettings.vue'
import MemorySettings from '../../components/settings/MemorySettings.vue'
import ChatSettings from '../../components/settings/ChatSettings.vue'
import SpeechToTextSettings from '../../components/settings/SpeechToTextSettings.vue'
import GeneralSettings from '../../components/settings/GeneralSettings.vue'
import AppearanceSettings from '../../components/settings/AppearanceSettings.vue'
import DesktopSettings from '../../components/settings/DesktopSettings.vue'
import FileAccessSettings from '../../components/settings/FileAccessSettings.vue'
import RemoteAccessSettings from '../../components/settings/RemoteAccessSettings.vue'
import BackupSettings from '../../components/settings/BackupSettings.vue'
import ResetDataSettings from '../../components/settings/ResetDataSettings.vue'
import AboutSettings from '../../components/settings/AboutSettings.vue'
import ModelSettings from '../../components/settings/ModelSettings.vue'
import McpSettings from '../../components/settings/McpSettings.vue'
import ToolSettings from '../../components/settings/ToolSettings.vue'
import ResponsiveSectionLayout from '../../components/shared/ResponsiveSectionLayout.vue'
import ChannelsView from '../triggers/ChannelsView.vue'
import { THEMES } from '../../themes'
import { askDiscard } from '../../composables/useConfirm'
import { useDialog } from '../../composables/useDialog'

type SettingsCategoryId = 'providers' | 'models' | 'mcp' | 'tools' | 'memory' | 'chat' | 'speech-to-text' | 'channels' | 'general' | 'appearance' | 'file-access' | 'remote-access' | 'desktop-application' | 'backup' | 'reset-data' | 'about'

type SettingsGroupId = 'personal' | 'ai' | 'connections' | 'system'

interface SettingsCategory {
  id: SettingsCategoryId
  group: SettingsGroupId
  label: string
  description: string
  icon: string
  component: unknown
  /** A long page of its own: search lists its sections as links instead of showing it. */
  fullPage?: boolean
}

interface SettingsSection {
  id: string
  categoryId: SettingsCategoryId
  label: string
  description: string
  terms: string[]
  /** What to add to the address to open this part of the category. */
  query?: LocationQueryRaw
}

const route = useRoute()
const router = useRouter()

/** The page behind Settings. Moving between sections must not change where closing leads. */
const openedFrom: unknown = window.history.state?.back

const searchInputRef = ref<InstanceType<typeof TextField> | null>(null)
const settingsPanelRef = ref<HTMLElement | null>(null)
const contentScrollRef = ref<HTMLElement | null>(null)
const mobileDetailOpen = ref(false)
const dirtySources = ref<Record<string, boolean>>({})

const hasUnsavedChanges = computed(() => Object.values(dirtySources.value).some(Boolean))
const isElectronBuild = Boolean((window as unknown as { electron?: unknown }).electron)

const categoryGroups: { id: SettingsGroupId; label: string }[] = [
  { id: 'personal', label: 'Personal' },
  { id: 'ai', label: 'AI' },
  { id: 'connections', label: 'Tools & connections' },
  { id: 'system', label: 'Access & data' },
]

const categories: SettingsCategory[] = [
  {
    id: 'general',
    group: 'personal',
    label: 'General',
    description: 'Your name, picture and the instructions Cyno follows.',
    icon: 'lucide:sliders-horizontal',
    component: GeneralSettings
  },
  {
    id: 'appearance',
    group: 'personal',
    label: 'Appearance',
    description: 'Choose your theme and how chat messages look.',
    icon: 'lucide:palette',
    component: AppearanceSettings
  },
  {
    id: 'chat',
    group: 'personal',
    label: 'Chat',
    description: 'Chat titles, suggested replies, and what happens when a chat gets too long.',
    icon: 'lucide:message-square',
    component: ChatSettings
  },
  {
    id: 'speech-to-text',
    group: 'personal',
    label: 'Voice',
    description: 'Speak your messages instead of typing them.',
    icon: 'lucide:mic',
    component: SpeechToTextSettings
  },
  ...(isElectronBuild ? [{
    id: 'desktop-application' as const,
    group: 'personal' as const,
    label: 'Desktop Application',
    description: 'Start with your computer and open a chat with a shortcut.',
    icon: 'lucide:monitor-cog',
    component: DesktopSettings
  }] : []),
  {
    id: 'providers',
    group: 'ai',
    label: 'Providers',
    description: 'Connect the AI services and local models you want to use.',
    icon: 'lucide:cpu',
    component: ProviderSettings
  },
  {
    id: 'models',
    group: 'ai',
    label: 'Models',
    description: 'Choose which model does the small jobs around your chats.',
    icon: 'lucide:sparkles',
    component: ModelSettings
  },
  {
    id: 'memory',
    group: 'ai',
    label: 'Memory',
    description: 'What Cynosure remembers, and how it finds it again.',
    icon: 'lucide:database',
    component: MemorySettings
  },
  {
    id: 'mcp',
    group: 'connections',
    label: 'MCP Servers',
    description: 'Connect apps and services that give your agents extra tools.',
    icon: 'lucide:plug',
    component: McpSettings,
    fullPage: true
  },
  {
    id: 'tools',
    group: 'connections',
    label: 'Tool permissions',
    description: 'Choose which tools may run without asking you.',
    icon: 'lucide:shield-check',
    component: ToolSettings,
    fullPage: true
  },
  {
    id: 'channels',
    group: 'connections',
    label: 'Channels',
    description: 'Chat with your agents from Telegram, Discord or Slack.',
    icon: 'lucide:radio',
    component: ChannelsView
  },
  {
    id: 'file-access',
    group: 'system',
    label: 'File Access',
    description: 'Choose which local folders AI file tools may access.',
    icon: 'lucide:folder-lock',
    component: FileAccessSettings
  },
  {
    id: 'remote-access',
    group: 'system',
    label: 'Remote Access',
    description: 'Use Cynosure from your phone or another computer.',
    icon: 'lucide:monitor-smartphone',
    component: RemoteAccessSettings
  },
  {
    id: 'backup',
    group: 'system',
    label: 'Backup & Restore',
    description: 'See the storage used, save a backup file, or restore one.',
    icon: 'lucide:archive',
    component: BackupSettings
  },
  {
    id: 'reset-data',
    group: 'system',
    label: 'Reset Data',
    description: 'Delete selected data, or start over completely.',
    icon: 'lucide:trash-2',
    component: ResetDataSettings
  },
  {
    id: 'about',
    group: 'system',
    label: 'About',
    description: 'See your version and check for updates.',
    icon: 'lucide:info',
    component: AboutSettings
  }
]

const sections: SettingsSection[] = [
  {
    id: 'allowed-folders',
    categoryId: 'file-access',
    label: 'Allowed Folders',
    description: 'Add or remove folders that AI file tools can access recursively.',
    terms: ['files', 'disk', 'folders', 'directories', 'allowlist', 'whitelist', 'permissions', 'browse']
  },
  {
    id: 'tailscale',
    categoryId: 'remote-access',
    label: 'Tailscale',
    description: 'Open Cynosure on your other devices through your private Tailscale network.',
    terms: ['remote', 'remote access', 'tailscale', 'expose', 'share', 'web', 'network', 'phone', 'mobile', 'other devices', 'vpn', 'url', 'https', 'hostname']
  },
  {
    id: 'login-password',
    categoryId: 'remote-access',
    label: 'Login Password',
    description: 'Ask for a password before anyone can use Cynosure.',
    terms: ['login', 'password', 'sign in', 'sign out', 'log out', 'lock', 'security', 'protect', 'master password']
  },
  {
    id: 'public-access',
    categoryId: 'remote-access',
    label: 'Public Access',
    description: 'Open Cynosure in any browser, also without Tailscale.',
    terms: ['funnel', 'public', 'internet', 'public address']
  },
  {
    id: 'remote-alternatives',
    categoryId: 'remote-access',
    label: 'Other Ways to Connect',
    description: 'Use an SSH tunnel, Cloudflare Tunnel, reverse proxy or another VPN.',
    terms: ['ssh', 'tunnel', 'cloudflare', 'reverse proxy', 'caddy', 'nginx', 'traefik', 'wireguard', 'zerotier', 'netbird', 'vpn', 'allowed origins', 'host']
  },
  {
    id: 'user-profile',
    categoryId: 'general',
    label: 'User Profile',
    description: 'Set your name, profile image, and the instructions Cyno follows in every chat.',
    terms: ['name', 'user name', 'profile', 'identity', 'smart tag', 'username', 'avatar', 'profile image', 'user image', 'instructions', 'custom instructions', 'preferences', 'personalization']
  },
  ...(isElectronBuild ? [{
    id: 'autostart',
    categoryId: 'desktop-application' as const,
    label: 'Autostart',
    description: 'Start the desktop app when you sign in to your computer.',
    terms: ['autostart', 'auto start', 'startup', 'launch at login', 'open at login', 'desktop', 'electron']
  }, {
    id: 'global-hotkey',
    categoryId: 'desktop-application' as const,
    label: 'New Chat Shortcut',
    description: 'Turn on or off, and choose, the global keyboard shortcut that opens a fresh empty chat in a compact window near the mouse cursor.',
    terms: ['desktop', 'electron', 'global hotkey', 'keyboard shortcut', 'new chat', 'main window', 'ctrl space', 'compact window', 'enable shortcut', 'disable shortcut', 'turn off shortcut']
  }] : []),
  {
    id: 'provider-actions',
    categoryId: 'providers',
    label: 'Provider management',
    description: 'Add, edit, test, enable or disable, remove, and configure LLM providers.',
    terms: ['ai', 'llm', 'provider', 'providers', 'add provider', 'edit provider', 'remove provider', 'enable provider', 'disable provider', 'hide provider', 'test connection', 'api key', 'base url', 'default model', 'models', 'openai', 'anthropic', 'google', 'gemini', 'grok', 'lm studio', 'ollama', 'openrouter', 'requesty', 'groq', 'mistral', 'unsloth', 'unsloth studio']
  },
  {
    id: 'mcp-servers',
    categoryId: 'mcp',
    label: 'Installed servers',
    description: 'Configure, sign in to, turn off or remove the servers you have added.',
    terms: ['mcp', 'mcp servers', 'servers', 'tools', 'integrations', 'plugins', 'connectors', 'connected apps', 'oauth', 'sign in', 'environment variables', 'reconnect']
  },
  {
    id: 'mcp-discover',
    categoryId: 'mcp',
    label: 'Discover servers',
    description: 'Find and add servers from the directory.',
    terms: ['mcp', 'add server', 'install tools', 'add tools', 'registry', 'directory', 'marketplace', 'browse'],
    query: { panel: 'browse' }
  },
  {
    id: 'tool-approval',
    categoryId: 'tools',
    label: 'Tool approval',
    description: 'Set for each tool whether it is allowed, asks first, or follows its default.',
    terms: ['tool permissions', 'tools', 'tool policy', 'approval', 'approvals', 'approve', 'allow', 'ask', 'permissions', 'auto approve', 'built-in tools']
  },
  {
    id: 'helper-model',
    categoryId: 'models',
    label: 'Helper Model',
    description: 'Choose one model for the small jobs around your chats.',
    terms: ['helper', 'helper model', 'small model', 'fast model', 'cheap model', 'background model', 'task model', 'auxiliary']
  },
  {
    id: 'job-models',
    categoryId: 'models',
    label: 'Model for Each Job',
    description: 'See which model titles, memory selection, summaries and the automatic review use, or choose another.',
    terms: ['title model', 'summarization model', 'compaction model', 'curation model', 'context routing model', 'reviewer', 'reviewer model', 'automatic review', 'auto mode', 'schedule conditions', 'dream check', 'decision model']
  },
  {
    id: 'embedding-model',
    categoryId: 'memory',
    label: 'Memory Search',
    description: 'Choose the model that makes your notes searchable.',
    terms: ['memory search', 'semantic search', 'embedding', 'embeddings', 'embedding model', 'embedding provider', 'dimensions', 'detect dimensions', 'vector', 'mxbai', 're embed', 'drop vectors']
  },
  {
    id: 'reranker',
    categoryId: 'memory',
    label: 'Improve Memory Search Results',
    description: 'Let a ranking model sort what memory search finds.',
    terms: ['reranker', 'reranking', 'retrieval', 'cohere', 'openrouter', 'rank', 'relevance']
  },
  {
    id: 'generated-titles',
    categoryId: 'chat',
    label: 'Generate Chat Titles',
    description: 'Name a new chat after your first message.',
    terms: ['generate chat titles', 'titles', 'chat titles', 'conversation titles', 'pre-response action']
  },
  {
    id: 'quick-responses',
    categoryId: 'chat',
    label: 'Quick Responses',
    description: 'Suggest replies you can send next.',
    terms: ['quick responses', 'suggestions', 'follow-up', 'follow up', 'post-turn action', 'experimental']
  },
  {
    id: 'dream-mode',
    categoryId: 'memory',
    label: 'Dream Mode',
    description: 'Choose the model that learns from your chats in the background.',
    terms: ['dream', 'dreaming', 'background', 'learn', 'remember', 'conversations']
  },
  {
    id: 'conversation-search',
    categoryId: 'memory',
    label: 'Past Conversations',
    description: 'Let the assistant search and read your earlier chats.',
    terms: ['past conversations', 'chat history', 'history', 'search chats', 'previous chats', 'reference', 'recall']
  },
  {
    id: 'context-strategy',
    categoryId: 'chat',
    label: 'When a Chat Gets Too Long',
    description: 'Choose what happens to older messages the model can no longer read.',
    terms: ['long chats', 'chat length', 'context strategy', 'context window', 'sliding window', 'truncate middle', 'compact', 'summarize', 'summarization', 'no trimming', 'conversation history']
  },
  {
    id: 'enable-voice',
    categoryId: 'speech-to-text',
    label: 'Enable Voice Input',
    description: 'Show the microphone button in the chat input bar.',
    terms: ['enable voice', 'voice input', 'microphone button', 'mic button', 'speech input', 'enable microphone']
  },
  {
    id: 'transcription-engine',
    categoryId: 'speech-to-text',
    label: 'Speech Recognition',
    description: 'Choose whether speech is recognized on this device or by a provider.',
    terms: ['speech recognition', 'whisper', 'privacy', 'transcription engine', 'remote transcription', 'local whisper', 'speech to text provider', 'voice provider', 'stt model']
  },
  {
    id: 'voice-model',
    categoryId: 'speech-to-text',
    label: 'Whisper Model',
    description: 'Choose the size and precision of the model on this device.',
    terms: ['whisper', 'model', 'quantization', 'q4', 'q8', 'fp16', 'fp32', 'tiny', 'base', 'small', 'large', 'transcription']
  },
  {
    id: 'voice-language',
    categoryId: 'speech-to-text',
    label: 'Language',
    description: 'The language you speak.',
    terms: ['language', 'speech recognition language', 'english', 'german', 'french', 'spanish', 'automatic language']
  },
  {
    id: 'microphone',
    categoryId: 'speech-to-text',
    label: 'Microphone',
    description: 'Select which microphone to use for voice input.',
    terms: ['microphone', 'mic', 'input device', 'audio input', 'device']
  },
  {
    id: 'download-cache',
    categoryId: 'speech-to-text',
    label: 'Voice Model Download',
    description: 'Download the model for this device, or delete downloaded ones.',
    terms: ['download', 'cache', 'clear cache', 'cached models', 'hugging face', 'transformers', 'model ready']
  },
  {
    id: 'channel-management',
    categoryId: 'channels',
    label: 'Channel Management',
    description: 'Add, edit, test, enable, disable, and remove messaging channels.',
    terms: ['channels', 'channel', 'messaging', 'telegram', 'discord', 'slack', 'bot token', 'app token', 'socket mode', 'message content intent', 'allowed agents', 'remote agents']
  },
  {
    id: 'theme',
    categoryId: 'appearance',
    label: 'Theme',
    description: 'Choose your visual style.',
    terms: ['theme', 'themes', 'visual style', 'palette', 'appearance', ...THEMES.flatMap((theme) => [theme.label, ...theme.searchTerms])]
  },
  {
    id: 'ai-message-bubbles',
    categoryId: 'appearance',
    label: 'AI Message Bubbles',
    description: 'Show backgrounds and borders around AI messages and thinking blocks.',
    terms: ['chat display', 'ai', 'assistant', 'message bubbles', 'thinking', 'reasoning', 'transparent', 'background', 'border', 'shadow']
  },
  {
    id: 'auto-expand-thinking',
    categoryId: 'appearance',
    label: 'Auto-expand Thinking',
    description: 'Automatically expand thinking and reasoning blocks.',
    terms: ['auto expand thinking', 'thinking', 'reasoning', 'reasoning blocks', 'expand steps']
  },
  {
    id: 'setup-guide',
    categoryId: 'general',
    label: 'Setup Guide',
    description: 'Re-run onboarding to configure providers, memory, and tools.',
    terms: ['setup guide', 'onboarding', 'redo setup', 'configure providers', 'memory', 'mcps']
  },
  {
    id: 'backup-storage',
    categoryId: 'backup',
    label: 'Storage Used',
    description: 'See how much disk space Cynosure uses and what takes it up.',
    terms: ['storage', 'disk space', 'disk usage', 'size', 'uploads', 'media', 'artifacts', 'embeddings', 'database', 'memories']
  },
  {
    id: 'backup-export',
    categoryId: 'backup',
    label: 'Export Backup',
    description: 'Download your configuration as a zip file.',
    terms: ['backup', 'export', 'download', 'zip', 'agents', 'providers', 'settings', 'conversations', 'memory folders']
  },
  {
    id: 'backup-import',
    categoryId: 'backup',
    label: 'Import & Restore',
    description: 'Restore from a previous backup zip file.',
    terms: ['backup', 'import', 'restore', 'upload', 'zip']
  },
  {
    id: 'reset-data',
    categoryId: 'reset-data',
    label: 'Reset Data',
    description: 'Permanently delete selected data areas or return Cynosure to a clean state.',
    terms: ['reset', 'factory reset', 'wipe', 'delete all', 'clean state', 'start over', 'clear data', 'partial reset', 'memory reset', 'clear vector database', 'vector indexes', 'vectors', 'delete embeddings', 'drop vectors']
  },
  {
    id: 'about',
    categoryId: 'about',
    label: 'About Cynosure',
    description: 'View the current version and check, download, or install desktop updates.',
    terms: ['about', 'version', 'update', 'updates', 'upgrade', 'download update', 'install update', 'up to date']
  }
]

const categoryIds = new Set(categories.map((category) => category.id))
const sectionsByCategory = computed(() => {
  const result = new Map<SettingsCategoryId, SettingsSection[]>()
  for (const category of categories) result.set(category.id, [])
  for (const section of sections) result.get(section.categoryId)?.push(section)
  return result
})

const searchQuery = computed({
  get: () => String(route.query.search || ''),
  set: async (value: string) => {
    const search = value.trim() ? value : undefined
    const failure = await router.replace({ query: { category: activeCategoryId.value, search } })
    // Kept the unsaved changes, so there is no search.
    if (failure && searchInputRef.value?.input) searchInputRef.value.input.value = searchQuery.value
  }
})

const activeCategoryId = computed<SettingsCategoryId>(() => {
  const category = route.query.category
  return typeof category === 'string' && categoryIds.has(category as SettingsCategoryId)
    ? category as SettingsCategoryId
    : 'general'
})

const normalizedSearch = computed(() => normalize(searchQuery.value))
const isSearching = computed(() => normalizedSearch.value.length > 0)

const matchingSections = computed(() => {
  if (!isSearching.value) return sections

  const results = sections.map((section) => ({
    section,
    score: scoreSection(section, normalizedSearch.value)
  }))
  // Loose matches ("mcp" in "microphone") only help when nothing contains the words.
  const threshold = results.some((result) => result.score >= CONTAINS_QUERY) ? CONTAINS_QUERY : 1
  return results
    .filter((result) => result.score >= threshold)
    .sort((a, b) => b.score - a.score)
    .map((result) => result.section)
})

const visibleCategoryGroups = computed(() => {
  // The category with the best match comes first.
  const visibleCategories = isSearching.value
    ? [...new Set(matchingSections.value.map((section) => section.categoryId))]
      .flatMap((id) => categories.find((category) => category.id === id) ?? [])
    : categories.filter((category) => category.id === activeCategoryId.value)

  return visibleCategories
    .map((category) => {
      const visibleSections = isSearching.value
        ? matchingSections.value.filter((section) => section.categoryId === category.id)
        : sectionsByCategory.value.get(category.id) || []

      return {
        category,
        visibleSections,
        visibleSectionIds: isSearching.value ? visibleSections.map((section) => section.id) : []
      }
    })
    .filter((group) => group.visibleSections.length > 0)
})

const resultCountLabel = computed(() => {
  const count = matchingSections.value.length
  if (!isSearching.value) return ''
  return `${count} matching setting${count === 1 ? '' : 's'}`
})

const matchCountByCategory = computed(() => {
  const counts = new Map<SettingsCategoryId, number>()
  if (!isSearching.value) return counts
  for (const section of matchingSections.value) {
    counts.set(section.categoryId, (counts.get(section.categoryId) ?? 0) + 1)
  }
  return counts
})

/** A single server or channel is open and brings its own header. */
const itemOpen = computed(() => Boolean(route.query.server || route.query.channel) && !isSearching.value)

// Read before the watcher below fills in the default category.
const openedWithCategory = typeof route.query.category === 'string'

watch(activeCategoryId, (category) => {
  if (route.query.category === category) return
  router.replace({ query: { ...route.query, category } })
}, { immediate: true })

watch(() => [activeCategoryId.value, route.query.server, route.query.channel, isSearching.value].join(), () => {
  mobileDetailOpen.value = true
  void showCategoryFromTop()
})

onMounted(() => {
  document.addEventListener('keydown', onGlobalKeydown)
  window.addEventListener('beforeunload', onBeforeUnload)
  if (openedWithCategory) {
    // A link to a specific category opens it directly on narrow screens
    // instead of stopping at the category list.
    mobileDetailOpen.value = true
    void showCategoryFromTop()
  }
})

onUnmounted(() => {
  document.removeEventListener('keydown', onGlobalKeydown)
  window.removeEventListener('beforeunload', onBeforeUnload)
})

function selectCategory(category: SettingsCategoryId, query: LocationQueryRaw = {}): void {
  if (category === activeCategoryId.value && !isSearching.value) mobileDetailOpen.value = true
  void router.replace({ query: { category, ...query } })
}

// Outside search only one category is rendered, directly below the sticky
// search bar. Scrolling the section into view would tuck its heading under
// that bar, so the content pane is returned to its top instead.
async function showCategoryFromTop(): Promise<void> {
  await nextTick()
  contentScrollRef.value?.scrollTo({ top: 0 })
}

function clearSearch(): void {
  searchQuery.value = ''
}

function categoryButtonClass(id: SettingsCategoryId): string {
  if (!isSearching.value) {
    return activeCategoryId.value === id
      ? 'bg-theme-800 text-theme-100 shadow-[inset_3px_0_0_var(--color-accent-500,#3b82f6)]'
      : 'text-ink-secondary hover:bg-theme-800/70 hover:text-theme-200'
  }
  return matchCountByCategory.value.get(id)
    ? 'text-theme-300 hover:bg-theme-800/70 hover:text-theme-200'
    : 'opacity-40 text-ink-faint pointer-events-none'
}

const { layerStyle, isTopmost } = useDialog({
  open: () => true,
  panel: settingsPanelRef,
  focusPanel: true,
  onEscape: () => {
    if (!isSearching.value) return closeSettings()
    clearSearch()
    searchInputRef.value?.input?.blur()
  },
})

function onGlobalKeydown(event: KeyboardEvent): void {
  if (event.key === '/' && isTopmost() && !['INPUT', 'TEXTAREA'].includes((event.target as Element).tagName)) {
    event.preventDefault()
    searchInputRef.value?.focus()
  }
}

function closeSettings(): void {
  // Leaving asks about unsaved changes.
  const canReturn = typeof openedFrom === 'string'
    && openedFrom.startsWith('/')
    && !openedFrom.startsWith('/settings')
  void router.push(canReturn ? openedFrom : '/chat')
}

function setDirtySource(category: SettingsCategoryId, dirty: boolean): void {
  dirtySources.value = { ...dirtySources.value, [category]: dirty }
}

async function confirmDiscard(): Promise<boolean> {
  if (!hasUnsavedChanges.value) return true
  if (!await askDiscard('Some settings have not been saved.')) return false
  dirtySources.value = {}
  return true
}

function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (!hasUnsavedChanges.value) return
  event.preventDefault()
  event.returnValue = ''
}

onBeforeRouteLeave(confirmDiscard)
onBeforeRouteUpdate((to, from) => {
  const sameView = ['category', 'server', 'channel'].every(key => (to.query[key] ?? '') === (from.query[key] ?? ''))
    && Boolean(to.query.search) === Boolean(from.query.search)
  return sameView || confirmDiscard()
})

function normalize(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function acronym(value: string): string {
  return normalize(value)
    .split(' ')
    .filter(Boolean)
    .map((word) => word[0])
    .join('')
}

function isSubsequence(needle: string, haystack: string): boolean {
  if (!needle) return true
  let index = 0
  for (const char of haystack) {
    if (char === needle[index]) index += 1
    if (index === needle.length) return true
  }
  return false
}

/** The score of a text that contains the query as typed. */
const CONTAINS_QUERY = 110

function scoreText(query: string, text: string, allowSubsequence = true): number {
  const normalizedText = normalize(text)
  if (!normalizedText) return 0
  if (normalizedText === query) return 160
  if (normalizedText.startsWith(query)) return 130
  if (normalizedText.includes(query)) return CONTAINS_QUERY

  const queryTokens = query.split(' ').filter(Boolean)
  const textTokens = normalizedText.split(' ').filter(Boolean)
  const tokenMatches = queryTokens.filter((queryToken) =>
    textTokens.some((textToken) => textToken.startsWith(queryToken) || isSubsequence(queryToken, textToken))
  )

  if (tokenMatches.length === queryTokens.length) return 85 + tokenMatches.length
  if (acronym(normalizedText).startsWith(query.replace(/\s/g, ''))) return 70
  if (allowSubsequence && query.length >= 3 && isSubsequence(query.replace(/\s/g, ''), normalizedText.replace(/\s/g, ''))) return 35
  return 0
}

function scoreSection(section: SettingsSection, query: string): number {
  const category = categories.find((item) => item.id === section.categoryId)

  // Labels and terms use full fuzzy scoring (including global subsequence)
  const preciseTargets = [
    section.label,
    category?.label || '',
    ...section.terms
  ]

  // Long descriptions: exact/prefix/token only — no global subsequence (too many false positives)
  const broadTargets = [
    section.description
  ]

  const score = Math.max(
    ...preciseTargets.map((text) => scoreText(query, text, true)),
    ...broadTargets.map((text) => scoreText(query, text, false))
  )
  // The section that has this very name wins over others that only mention it.
  return normalize(category?.label ?? '') === query ? score + 10 : score
}
</script>

<template>
  <Teleport to="body">
    <div
      class="fixed inset-0 flex items-center justify-center bg-black/65 p-2 backdrop-blur-sm sm:p-5"
      :style="layerStyle"
      @click.self="closeSettings"
    >
      <section
        ref="settingsPanelRef"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        tabindex="-1"
        class="relative h-full w-full sm:max-h-[80vh] max-w-7xl overflow-hidden rounded-2xl border border-theme-700 bg-theme-950 shadow-2xl outline-none"
      >
        <ResponsiveSectionLayout
          :detail-open="mobileDetailOpen"
          mobile-back-label="All settings"
          @back="mobileDetailOpen = false"
        >
          <template #sidebar>
            <header class="p-4">
              <div class="flex items-start justify-between gap-3">
                <div>
                  <h1 class="text-2xl font-bold text-theme-100">
                    Settings
                  </h1>
                </div>
                <IconButton
                  icon="lucide:x"
                  label="Close settings"
                  variant="outline"
                  size="lg"
                  class="lg:hidden"
                  @click="closeSettings"
                />
              </div>
            </header>
            <nav
              class="space-y-4 px-4 pb-4"
              aria-label="Settings sections"
            >
              <div
                v-for="group in categoryGroups"
                :key="group.id"
                class="space-y-0.5"
                role="group"
                :aria-labelledby="`settings-group-${group.id}`"
              >
                <p
                  :id="`settings-group-${group.id}`"
                  class="px-3 pb-1 text-xs font-semibold uppercase tracking-wider text-ink-muted"
                >
                  {{ group.label }}
                </p>
                <button
                  v-for="category in categories.filter((item) => item.group === group.id)"
                  :key="category.id"
                  class="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium transition-all"
                  :class="categoryButtonClass(category.id)"
                  @click="selectCategory(category.id)"
                >
                  <Icon
                    :icon="category.icon"
                    class="h-4.5 w-4.5 shrink-0"
                  />
                  <span class="whitespace-nowrap">{{ category.label }}</span>
                  <span class="ml-auto flex items-center gap-2">
                    <span
                      v-if="isSearching && matchCountByCategory.get(category.id)"
                      class="rounded-full bg-accent-600/20 px-1.5 py-0.5 text-[11px] font-medium leading-none text-accent-fg"
                    >
                      {{ matchCountByCategory.get(category.id) }}
                    </span>
                    <Icon
                      icon="lucide:chevron-right"
                      class="h-4 w-4 text-ink-faint lg:hidden"
                    />
                  </span>
                </button>
              </div>
            </nav>
          </template>

          <main
            ref="contentScrollRef"
            class="h-full min-w-0 overflow-y-auto"
          >
            <!-- Settings search bar -->
            <div class="z-sticky border-b border-theme-800/60 bg-theme-950/95 backdrop-blur-sm px-4 py-3 sm:sticky sm:top-0 sm:px-6 lg:px-8">
              <div class="mx-auto flex max-w-5xl items-start gap-2">
                <div class="min-w-0 flex-1">
                  <TextField
                    ref="searchInputRef"
                    v-model="searchQuery"
                    type="search"
                    aria-label="Search settings"
                    placeholder="Search settings…"
                  >
                    <template #suffix>
                      <kbd
                        v-if="!isSearching"
                        class="pointer-events-none hidden items-center rounded border border-theme-700 bg-theme-800 px-1.5 py-0.5 font-mono text-[11px] text-ink-faint lg:inline-flex"
                      >
                        /
                      </kbd>
                    </template>
                  </TextField>
                  <p
                    v-if="isSearching"
                    class="mt-2 text-xs text-ink-muted"
                  >
                    {{ resultCountLabel }}
                  </p>
                </div>
                <IconButton
                  icon="lucide:x"
                  label="Close settings"
                  variant="outline"
                  size="lg"
                  @click="closeSettings"
                />
              </div>
            </div>

            <div class="mx-auto max-w-5xl px-4 pt-6 pb-8 sm:px-6 lg:px-8">
              <div
                v-if="visibleCategoryGroups.length === 0"
                class="rounded-xl border border-theme-800 bg-theme-900/50 px-5 py-10 text-center"
              >
                <Icon
                  icon="lucide:search-x"
                  class="mx-auto h-8 w-8 text-ink-faint"
                />
                <h2 class="mt-3 text-sm font-semibold text-theme-200">
                  No settings found
                </h2>
                <p class="mt-1 text-sm text-ink-muted">
                  Try a different term or clear the search.
                </p>
              </div>

              <div
                v-else
                class="space-y-10"
              >
                <section
                  v-for="{ category, visibleSections, visibleSectionIds } in visibleCategoryGroups"
                  :id="`settings-${category.id}`"
                  :key="category.id"
                >
                  <div
                    v-if="!itemOpen"
                    class="mb-5 flex items-start gap-3"
                  >
                    <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-theme-900 text-ink-secondary ring-1 ring-theme-800">
                      <Icon
                        :icon="category.icon"
                        class="h-5 w-5"
                      />
                    </div>
                    <div class="min-w-0">
                      <h2 class="text-xl font-bold text-theme-100">
                        {{ category.label }}
                      </h2>
                      <p class="mt-1 text-sm leading-relaxed text-ink-muted">
                        {{ category.description }}
                      </p>
                    </div>
                  </div>

                  <div
                    v-if="category.fullPage && isSearching"
                    class="space-y-2"
                  >
                    <button
                      v-for="section in visibleSections"
                      :key="section.id"
                      type="button"
                      class="flex w-full items-center gap-3 rounded-xl border border-theme-800 bg-theme-900 px-4 py-3 text-left transition-colors hover:border-theme-700 hover:bg-theme-800/70"
                      @click="selectCategory(category.id, section.query)"
                    >
                      <span class="min-w-0 flex-1">
                        <span class="block text-sm font-medium text-theme-100">{{ section.label }}</span>
                        <span class="mt-0.5 block text-sm text-ink-muted">{{ section.description }}</span>
                      </span>
                      <Icon
                        icon="lucide:chevron-right"
                        class="h-4 w-4 shrink-0 text-ink-faint"
                      />
                    </button>
                  </div>
                  <component
                    :is="category.component"
                    v-else
                    v-bind="category.fullPage ? {} : { visibleSections: visibleSectionIds }"
                    @dirty-change="setDirtySource(category.id, $event)"
                  />
                </section>
              </div>
            </div>
          </main>
        </ResponsiveSectionLayout>
      </section>
    </div>
  </Teleport>
</template>
