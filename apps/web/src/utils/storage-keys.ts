/**
 * Centralised localStorage keys used across the app.
 * Import from here to avoid typos and make keys easy to discover.
 */

// ── UI preferences (synced to Electron JSON file) ──────────────────────────────
export const SK_THEME = 'cy-theme'
export const SK_AUTO_EXPAND = 'cy-auto-expand'
export const SK_AI_MESSAGE_BUBBLES = 'cy-ai-message-bubbles'
export const SK_GENERATE_TITLE = 'cy-generate-title'
export const SK_QUICK_RESPONSES = 'cy-quick-responses'
export const SK_TITLE_PROVIDER = 'cy-title-provider'
export const SK_TITLE_MODEL = 'cy-title-model'
export const SK_AUTO_ROUTER_PROVIDER = 'cy-auto-router-provider'
export const SK_AUTO_ROUTER_MODEL = 'cy-auto-router-model'
export const SK_CONTEXT_STRATEGY = 'cy-context-strategy'
export const SK_INLINE_ATTACHMENT_TEXT_LIMIT = 'cy-inline-attachment-text-limit'
export const SK_COMPACT_PROVIDER = 'cy-compact-provider'
export const SK_COMPACT_MODEL = 'cy-compact-model'
export const SK_PROVIDER_MODEL_FAVORITES = 'cy-provider-model-favorites'
/** Legacy: Free Chat's model before it moved to the server-side Cyno profile. Read once, then removed. */
export const SK_FREE_CHAT_PROVIDER = 'cy-free-chat-provider'
export const SK_FREE_CHAT_MODEL = 'cy-free-chat-model'
export const SK_GLOBAL_HOTKEY = 'cy-global-hotkey'
export const SK_AGENT_CATEGORIES = 'cy-agent-categories'
export const SK_MA_CATEGORIES = 'cy-ma-categories'

// ── Whisper / STT ──────────────────────────────────────────────────────────────
export const SK_WHISPER_MODEL = 'cy-whisper-model'
export const SK_WHISPER_ENABLED = 'cy-whisper-enabled'
export const SK_WHISPER_QUANTIZATION = 'cy-whisper-quantization'
export const SK_WHISPER_LANGUAGE = 'cy-whisper-language'
export const SK_WHISPER_DOWNLOADED = 'cy-whisper-downloaded'
export const SK_WHISPER_MIC_DEVICE = 'cy-whisper-mic-device'
export const SK_VOICE_TRANSCRIPTION_MODE = 'cy-voice-transcription-mode'
export const SK_REMOTE_TRANSCRIPTION_PROVIDER = 'cy-remote-transcription-provider'
export const SK_REMOTE_TRANSCRIPTION_MODEL = 'cy-remote-transcription-model'

// ── Onboarding ─────────────────────────────────────────────────────────────────
export const SK_ONBOARDING_COMPLETE = 'cy-onboarding-complete'

// ── Layout state ───────────────────────────────────────────────────────────────
export const SK_SIDEBAR_COLLAPSED = 'sidebar-collapsed'
export const SK_ACTIVE_AGENT = 'cy-active-agent'
export const SK_LAST_CHAT = 'cy-last-chat'
export const SK_ACTIVITY_LOG_FILTERS = 'cy-activity-log-filters'
export const SK_RECENT_CHAT_FILTER = 'cy-recent-chat-filter'
export const SK_SIDEBAR_CHAT_VIEW = 'cy-sidebar-chat-view'
/** Order of the model picker: name, price or context. */
export const SK_MODEL_SORT = 'cy-model-sort'
export const SK_CHAT_DRAFT_PREFIX = 'cy-chat-draft:'

/**
 * All preference keys that should be synced to Electron's reliable JSON store.
 * Keep in sync when adding new keys above.
 */
export const ELECTRON_SYNCED_KEYS = [
    SK_THEME,
    SK_AUTO_EXPAND,
    SK_AI_MESSAGE_BUBBLES,
    SK_AUTO_ROUTER_PROVIDER,
    SK_AUTO_ROUTER_MODEL,
    SK_PROVIDER_MODEL_FAVORITES,
    SK_FREE_CHAT_PROVIDER,
    SK_FREE_CHAT_MODEL,
    SK_GLOBAL_HOTKEY,
    SK_ACTIVE_AGENT,
    SK_AGENT_CATEGORIES,
    SK_MA_CATEGORIES,
    SK_RECENT_CHAT_FILTER,
    SK_SIDEBAR_CHAT_VIEW,
    SK_MODEL_SORT,
    SK_WHISPER_MODEL,
    SK_WHISPER_ENABLED,
    SK_WHISPER_QUANTIZATION,
    SK_WHISPER_LANGUAGE,
    SK_WHISPER_MIC_DEVICE,
    SK_VOICE_TRANSCRIPTION_MODE,
    SK_REMOTE_TRANSCRIPTION_PROVIDER,
    SK_REMOTE_TRANSCRIPTION_MODEL,
] as const

// ── Artifacts ──────────────────────────────────────────────────────────────────
/** Width of the artifact panel beside the chat, in pixels. */
export const SK_ARTIFACT_PANEL_WIDTH = 'cy-artifact-panel-width'
/** Grid or list layout of the Artifacts gallery. */
/** Named after the Artifacts page the Library took over, so the chosen layout is kept. */
export const SK_LIBRARY_LAYOUT = 'cy-artifact-gallery-view'
