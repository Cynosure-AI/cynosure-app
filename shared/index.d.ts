export type ChatRole = 'user' | 'assistant' | 'system' | 'tool'

/** Provider-neutral, persisted content. URLs point to Cynosure media files. */
export type ContentBlock =
  | { type: 'text' | 'reasoning'; text: string }
  | { type: 'image' | 'video' | 'audio'; mediaId: string; url: string }
  | { type: 'file'; mediaId: string; name: string; url?: string }
  | { type: 'structured'; value: unknown }

/** Saved call identity and arguments, independent of execution-event history. */
export interface MessageToolCall {
  id: string
  name: string
  arguments: string
}

export interface MessageItem {
  type: 'message'
  id: string
  role: ChatRole
  isError?: boolean
  /** The reply was stopped by the user before the model finished it. */
  stopped?: boolean
  content: ContentBlock[]
  createdAt: number
  executionId?: string
  agentId?: string
  invocationId?: string
  agentName?: string
  agentIconUrl?: string | null
  maCodename?: string
  maAgentName?: string
  /** Sequence of the event that first published this persisted message. */
  sequence?: number
  /** Tool calls requested by this assistant message, for transcript ordering. */
  toolCallIds?: string[]
  toolCalls?: MessageToolCall[]
  toolCallId?: string
  toolSuccess?: boolean
  contextEvidence?: ContextEvidence[]
  provider?: string | null
  model?: string | null
  promptTokens?: number | null
  completionTokens?: number | null
  contextTokens?: number | null
  /** Input tokens read from the provider's prompt cache; unset when it did not report any figure. */
  cacheReadTokens?: number | null
  latencyMs?: number | null
}

export interface ToolCallItem {
  type: 'tool-call'
  id: string
  executionId: string
  taskId?: string
  iteration?: number
  callId: string
  name: string
  arguments: string
  parentInvocationId?: string
  invocationId?: string
  createdAt: number
}

export interface ToolResultItem {
  type: 'tool-result'
  id: string
  executionId: string
  taskId?: string
  iteration?: number
  callId: string
  name: string
  invocationId?: string
  content: ContentBlock[]
  success: boolean
  createdAt: number
}

export interface ExecutionMarkerItem {
  type: 'execution-marker'
  id: string
  executionId: string
  taskId?: string
  status: 'started' | 'completed' | 'cancelled' | 'failed' | 'compacted'
  createdAt: number
  parentInvocationId?: string
  maCodename?: string
  detail?: string
}

export type TranscriptItem = MessageItem | ToolCallItem | ToolResultItem | ExecutionMarkerItem

export interface ChatEventBase {
  version: 1
  conversationId: string
  executionId: string
  sequence: number
  createdAt: number
}

export type ChatEvent = ChatEventBase & (
  | { type: 'transcript-item'; item: TranscriptItem }
  | { type: 'tool-calls'; items: ToolCallItem[] }
  | { type: 'tool-results'; items: ToolResultItem[] }
  | { type: 'routing-decision'; taskId: string; phase: 'task-context' | 'toolsets' | 'tools' | 'memory-candidates' | 'memory-context'; entries: Array<{ name: string; details: Record<string, unknown> }>; maCodename?: string; maAgentName?: string; parentInvocationId?: string }
  | { type: 'execution-step'; taskId: string; iteration: number; status: string; message?: string; maCodename?: string; maAgentName?: string; invocationId?: string }
  | { type: 'stream-start'; streamId: string; scope: 'main' | 'subagent'; agentId?: string; agentName?: string; agentIconUrl?: string | null; invocationId?: string; maCodename?: string; maAgentName?: string; parentInvocationId?: string }
  | { type: 'content-delta'; streamId: string; scope: 'main' | 'subagent'; block: { type: 'text' | 'reasoning'; text: string } }
  /** The model started on an image or video that a later `media-added` delivers. */
  | { type: 'media-pending'; streamId: string; scope: 'main' | 'subagent'; media: PendingMedia }
  | { type: 'media-added'; streamId: string; scope: 'main' | 'subagent'; blocks: ContentBlock[] }
  | { type: 'stream-reset' | 'stream-discard'; streamId: string; scope: 'main' | 'subagent' }
  | { type: 'stream-end'; streamId: string; scope: 'main' | 'subagent'; cancelled?: boolean; model?: string; usage?: { promptTokens: number; completionTokens: number; totalTokens: number; cacheReadTokens?: number }; contextTokens?: number; contextWindow?: number; images?: string[] }
  | { type: 'stream-error'; streamId: string; scope: 'main' | 'subagent'; error: string }
  | { type: 'usage'; scope?: 'main' | 'subagent'; promptTokens: number; completionTokens: number; totalTokens: number; cacheReadTokens?: number; contextTokens?: number; contextWindow?: number; model?: string }
  | { type: 'execution-state'; agentId: string | null; state: 'running' | 'stopped' | 'finished' }
  | { type: 'queue-changed' }
  | { type: 'title-updated'; title: string }
  | { type: 'post-action'; action: string; status: 'started' | 'completed' }
  | { type: 'quick-responses'; messageId: string | null; suggestions: string[] }
  | { type: 'compact-start' }
  | { type: 'compact-error'; error: string }
  | { type: 'compact-event'; messageId: string; summary: string; compactedMessageCount: number; model: string }
)

export type ChatEventPayload = ChatEvent extends infer Event
  ? Event extends ChatEvent ? Omit<Event, keyof ChatEventBase> : never
  : never

export interface ChatEventDraft {
  conversationId: string
  executionId: string
  payload: ChatEventPayload
}

export type ContextStrategy = 'sliding-window' | 'truncate-middle' | 'compact' | 'none'

/**
 * What a chat's runs may do with tools, from strict to free: only read (read-only);
 * ask before anything that changes something, unless the user allowed the tool (ask);
 * make local changes and have a model review the rest, asking when in doubt (auto);
 * or run every tool without asking (full).
 */
export type PermissionMode = 'read-only' | 'ask' | 'auto' | 'full'

export type ReasoningEffort ='minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** Server-wide chat behavior, shared by the web UI, channels, and scheduled runs. */
export interface ChatRunSettings {
  contextStrategy: ContextStrategy
  generateTitle: boolean
  /** Suggest up to three user follow-ups after each chat turn. */
  generateQuickResponses: boolean
  /** Does small jobs beside the replies. Empty uses the conversation's model. */
  helperProviderId: string
  helperModel: string
  /** Empty uses the helper model. */
  titleProviderId: string
  titleModel: string
  /** A decision model that picks toolsets. Empty, or any other model, leaves that to the planning call. */
  toolsetProviderId: string
  toolsetModel: string
  /** Checks the notification conditions of schedules; may be a decision model. Empty uses the helper model. */
  conditionProviderId: string
  conditionModel: string
  /** A decision model that skips Dream reviews of chats with nothing to remember. Empty, or any other model, reviews every chat. */
  dreamCheckProviderId: string
  dreamCheckModel: string
  /** Summarizes long chats. Empty uses the conversation's model. */
  compactProviderId: string
  compactModel: string
  /** Reviews tool calls of chats in Auto mode. Empty uses the conversation's model. */
  reviewProviderId: string
  reviewModel: string
}

export type ContextEvidenceKind = 'memory-chunk' | 'attachment-chunk'
export type ContextVerificationStatus = 'verified' | 'ranked-fallback'

export interface ContextEvidence {
  kind: ContextEvidenceKind
  sourceId: string
  documentId?: string
  revision?: string
  chunkIndex?: number
  retrievalMethod: string
  selectionMethod: string
  relevance?: number
  verificationStatus: ContextVerificationStatus
}

export interface SubAgentAssignmentDto {
  agentId: string
}

/** A chat setting, named as in ConversationExecutionConfig. `model` includes the provider. */
export type ChatSettingKey =
  | 'allowedTools' | 'subAgents' | 'memoryFolderIds' | 'systemPrompt' | 'model'
  | 'thinkingEnabled' | 'reasoningEffort' | 'autoToolRouting' | 'autoMemory'

export interface ChatRunConfig {
  model?: string
  providerOverride?: string
  allowedTools?: string[]
  systemPrompt?: string
  subAgents?: SubAgentAssignmentDto[]
  memoryFolderIds?: string[]
  thinkingEnabled?: boolean
  reasoningEffort?: ReasoningEffort
  autoToolRouting?: boolean
  autoMemory?: boolean
  autoRouterProviderId?: string
  autoRouterModel?: string
  /** The settings the user changed for this chat. */
  changedSettings?: ChatSettingKey[]
  /** Settings chosen for this message's image or video generation. */
  mediaGeneration?: MediaGenerationSettings
}

export interface PendingMedia {
  kind: 'image' | 'video'
  /** The requested shape, such as "16:9"; unset when the model decides. */
  aspectRatio?: string
  /** How many are being made, when more than one. */
  count?: number
}

export interface MediaGenerationSettings {
  kind: 'image' | 'video'
  resolution?: string
  aspect_ratio?: string
  /** Images per call (image models only). */
  n?: number
  /** Seconds (video models only). */
  duration?: number
  generate_audio?: boolean
  /** How attached images should be used for video generation. */
  frame_mode?: 'auto' | 'first' | 'last' | 'first_last' | 'reference'
  /** What to do with an attached video; unset edits it where the model can. */
  video_task?: 'generate' | 'edit' | 'extend'
}

export interface ChatAttachmentInput {
  name: string
  content?: string
  /** Server-side preprocessed draft attachment. Content is omitted when this is set. */
  stagedId?: string
  /** Persisted attachment selected from the library; its parsed text and vectors are reused. */
  existingAttachmentId?: string
}

export interface ChatResendAttachments {
  imageDataUrls?: string[]
  audioDataUrls?: string[]
  files?: ChatAttachmentInput[]
}

export interface ChatSendRequest {
  content: string
  messageId?: string
  imageDataUrls?: string[]
  audioDataUrls?: string[]
  files?: ChatAttachmentInput[]
  run: ChatRunConfig
}

export type ChatQueueDelivery = 'next' | 'steer'
export type ChatQueueStatus = 'pending' | 'paused'

export interface QueuedChatAttachment {
  id: string
  kind: 'image' | 'audio' | 'file'
  name: string
  url?: string
}

export interface QueuedChatMessageDto {
  id: string
  conversationId: string
  content: string
  delivery: ChatQueueDelivery
  status: ChatQueueStatus
  position: number
  attachments: QueuedChatAttachment[]
  run: ChatRunConfig
  createdAt: number
  updatedAt: number
}

export interface ChatQueueStateDto {
  conversationId: string
  paused: boolean
  items: QueuedChatMessageDto[]
}

export interface ChatQueueRequest extends ChatSendRequest {
  delivery: ChatQueueDelivery
}

/** Which face an assistant shows: its uploaded image or its generated avatar. */
export type AvatarSource = 'image' | 'generated'

/** The ten blobatar silhouettes, in band order. */
export type AvatarShape = 'round' | 'organic' | 'boxy' | 'capsule' | 'nub' | 'cloud' | 'droplet' | 'hexagon' | 'sun' | 'triangle'

/**
 * How an assistant's generated avatar looks when no image is uploaded.
 * Every null field comes from the seed, so an empty config is the plain name-derived face.
 */
export interface AvatarConfig {
  /** String the face is generated from; null means the assistant's name. */
  seed: string | null
  /** Hue in degrees, 0–359. */
  hue: number | null
  /** Swatch position, 0 (pale) to 1 (ink). */
  tone: number | null
  shape: AvatarShape | null
}

/**
 * Cyno: the default assistant used for new chats, and (when no agent is
 * chosen) for messaging channels and scheduled jobs. Stored server-side.
 */
export interface CynoProfile {
  name: string
  /** Image data URL, or null for the app logo. */
  iconUrl: string | null
  /** Generated avatar settings; null uses the face derived from the name. */
  avatar: AvatarConfig | null
  /** Shows `iconUrl` when 'image' and one is uploaded, the generated avatar otherwise. */
  avatarSource: AvatarSource
  systemPrompt: string
  /** Empty means the app's default provider and model. */
  providerId: string
  model: string
  /** Selected tool keys; null means the default tools (MCP management and scheduling). */
  tools: string[] | null
  /** Selected memory folder ids; null means All Memory, an empty list means memory off. */
  memoryFolders: string[] | null
  subAgents: SubAgentAssignmentDto[]
  thinkingEnabled: boolean
  reasoningEffort: ReasoningEffort
  autoToolRouting: boolean
  autoMemory: boolean
  dreamingEnabled: boolean
  updatedAt: number
}

/** The Cyno profile as the API returns it, with its defaults resolved. */
export interface CynoProfileView extends CynoProfile {
  /** What unset fields mean right now: the default tool keys and the All Memory folder. */
  effective: {
    tools: string[]
    memoryFolders: string[]
  }
}

export interface ConversationExecutionConfig {
  allowedTools: string[]
  subAgents: SubAgentAssignmentDto[]
  memoryFolderIds: string[]
  systemPrompt: string
  model: string
  providerId: string
  thinkingEnabled: boolean
  reasoningEffort: ReasoningEffort
  autoToolRouting: boolean
  autoMemory: boolean
  autoRouterProviderId?: string
  autoRouterModel?: string
  /** Tools automatic routing found and the assistant used, kept apart from the user's selection. */
  autoSelectedTools?: string[]
  /** The settings the user changed for this chat. Unset in chats saved before this was recorded. */
  changedSettings?: ChatSettingKey[]
}

export interface ConversationDto {
  id: string
  title: string
  agentId: string | null
  maWorkspaceId: string | null
  projectId: string | null
  origin: string
  /** An incognito chat: hidden from every list and discarded on leave unless saved. */
  temporary?: boolean
  createdAt: number
  updatedAt: number
}

/** Memory setting: whether models get tools to search and read past conversations. */
export interface ConversationSearchConfig {
  enabled: boolean
}

/** The best matching message of one conversation in a full-text message search. */
export interface MessageSearchHit {
  conversationId: string
  title: string | null
  agentId: string | null
  projectId: string | null
  origin: string
  updatedAt: number
  messageId: string
  role: 'user' | 'assistant'
  createdAt: number
  /** Excerpt around the best match; matched terms are wrapped in U+0002 … U+0003. */
  snippet: string
  /** Messages in this conversation that match the query. */
  matchCount: number
}

export interface ConversationMessagesResponse {
  /** A summary is currently being generated for this conversation. */
  compactionInProgress?: boolean
  conversationAgentId: string | null
  messages: MessageItem[]
  /** Highest persisted message event included in this snapshot; later stream events must replay. */
  latestEventSequence: number
  lastContextTokens: number | null
  executionConfig: ConversationExecutionConfig
  conversationProjectId?: string | null
  /** The conversation is an unsaved incognito chat. */
  temporary?: boolean
  permissionMode: PermissionMode
}

export type ProjectTaskStatus = 'todo' | 'in_progress' | 'blocked' | 'done'

export interface ProjectDto {
  id: string
  name: string
  description: string
  /** User-authored instructions added to every run in the project. */
  instructions: string
  /** Living summary of goal, state, decisions, and next steps, maintained by agents. */
  brief: string
  briefUpdatedAt: number | null
  /** Optional working directory; file tools may access it and the shell starts there. */
  rootPath: string
  memoryFolderId: string | null
  defaultAgentId: string | null
  color: string
  /** Iconify icon name, e.g. `lucide:sprout`; empty uses the default project icon. */
  icon: string
  archived: boolean
  sortOrder: number
  createdAt: number
  updatedAt: number
  conversationCount?: number
  openTaskCount?: number
  lastActivityAt?: number | null
}

export interface ProjectTaskDto {
  acceptanceCriteria?: string
  blockedReason?: string
  completionSummary?: string
  id: string
  projectId: string
  title: string
  notes: string
  status: ProjectTaskStatus
  sortOrder: number
  assigneeAgentId: string | null
  conversationId: string | null
  createdBy: 'user' | 'agent'
  createdAt: number
  updatedAt: number
  completedAt: number | null
  /** Steps of the newest run plan that worked on the task; set on API responses, null when no run has. */
  progress?: ProjectTaskProgress | null
  /** Number of attached files; set on API responses. */
  attachmentCount?: number
  /** A non-SVG image attachment for the board thumbnail; null when none exists. */
  imageAttachmentId?: string | null
}

export interface ProjectTaskAttachmentDto {
  id: string
  taskId: string
  projectId: string
  name: string
  mimeType: string
  sizeBytes: number
  /** Sent in a chat; deleting the task then keeps the file. */
  usedInChat: boolean
  createdAt: number
}

export interface ProjectTaskProgress {
  runId: string
  status: 'running' | 'completed' | 'cancelled' | 'error'
  completed: number
  total: number
}

/** Who changed a project: the user, an agent in a chat, the Dream reviewer, a restore, or the pre-history baseline. */
export type ProjectChangeSource = 'user' | 'ai' | 'dream' | 'restore' | 'initial'

export interface ProjectBriefRevisionDto {
  id: string
  revisionNumber: number
  content: string
  source: ProjectChangeSource
  conversationId: string | null
  agentId: string | null
  createdAt: number
  isCurrent: boolean
}

export interface ProjectDiffSegment {
  type: 'unchanged' | 'added' | 'removed'
  text: string
}

interface ProjectTimelineBase {
  id: string
  createdAt: number
  source: ProjectChangeSource
  conversationId: string | null
  conversationTitle: string | null
  agentId: string | null
}

export type ProjectTimelineEntry =
  | (ProjectTimelineBase & { kind: 'brief'; revisionNumber: number; isCurrent: boolean })
  | (ProjectTimelineBase & {
    kind: 'task_created' | 'task_updated' | 'task_deleted'
    taskId: string | null
    taskTitle: string
    fromStatus: ProjectTaskStatus | null
    toStatus: ProjectTaskStatus | null
  })
  | (ProjectTimelineBase & { kind: 'chat_started'; origin: string })

/** A question an MCP server asks the user while one of its tools runs. */
export interface UserQuestion {
  question: string
  /** The topic in a word or two, for the question's tab. */
  header?: string
  /** Suggested answers; the user can always type another one. */
  options?: { label: string; description?: string }[]
  multiSelect?: boolean
}

export interface McpElicitation {
  serverName: string
  message: string
  mode: 'form' | 'url'
  /** Form mode: a flat JSON Schema object describing the fields. */
  schema?: Record<string, unknown>
  /** URL mode: the page to open before continuing. */
  url?: string
}

/** Public startup diagnostics. Contains display names and timings, never MCP credentials or stderr. */
export interface McpStartupServer {
  id: string
  name: string
  status: 'connecting' | 'connected' | 'auth-required' | 'error'
  elapsedMs: number
  toolCount?: number
}

export interface ServerStartupProgress {
  phase: 'providers' | 'memory' | 'tools' | 'conversations' | 'folders' | 'mcp' | 'channels' | 'ready'
  message: string
  elapsedMs: number
  mcpServers: McpStartupServer[]
}

// ─── Artifacts ────────────────────────────────────────────

/** What an artifact's source is and how it is shown. */
export type ArtifactType = 'html' | 'react' | 'svg' | 'mermaid' | 'markdown'

export interface ArtifactSummary {
  id: string
  title: string
  type: ArtifactType
  currentVersion: number
  conversationId: string | null
  conversationTitle: string | null
  projectId: string | null
  createdAt: number
  updatedAt: number
}

/** A file shown in the Library or the activity log. */
export interface MediaItem {
  href: string
  label: string
  kind: 'file' | 'image' | 'video' | 'audio'
  ext: string
}

export type LibraryKind = 'all' | 'artifact' | MediaItem['kind']

/** One entry of the Library: an artifact, or a file made in a chat. */
export type LibraryEntry = {
  id: string
  conversationId: string | null
  conversationTitle: string | null
  /** When a file was made, or an artifact last changed. */
  updatedAt: number
} & (
  | { source: 'artifact'; artifact: ArtifactSummary }
  | { source: 'media'; media: MediaItem; agentName: string | null }
)

export interface ArtifactVersionInfo {
  version: number
  title: string
  createdAt: number
  messageId: string | null
}

export interface ArtifactDetail extends ArtifactSummary {
  versions: ArtifactVersionInfo[]
  /** The artifact saved something with localStorage. */
  hasSavedData: boolean
}

/** A key an artifact wrote to its localStorage, with its new value, or null when it was removed. */
export type ArtifactDataChange = [key: string, value: string | null]

/** Event `artifact:check`: asks a window that follows the chat to run a new version and report its errors. */
export interface ArtifactCheckRequest {
  checkId: string
  conversationId: string
  artifactId: string
  version: number
  type: ArtifactType
}

export interface ArtifactCheckError {
  message: string
  detail?: string
}

export interface ArtifactVersionContent extends ArtifactVersionInfo {
  artifactId: string
  type: ArtifactType
  content: string
}

/** Attached to artifact tool results so the chat can show the artifact card. */
export interface ArtifactToolResultRef {
  id: string
  version: number
  title: string
  type: ArtifactType
}

export type StorageCategoryId = 'media' | 'chats' | 'embeddings' | 'memories' | 'other'

/** Estimated size of the data folder, from file sizes. */
export interface StorageUsage {
  totalBytes: number
  categories: { id: StorageCategoryId; bytes: number }[]
  /** Names of the larger files and folders counted as "other", largest first. */
  otherEntries: string[]
}

/** What the user has to do before remote access works. */
export interface RemoteAccessProblem {
  message: string
  /** To run in a terminal on the server's computer. */
  command?: string
  /** Page to open. */
  link?: string
}

/** Access from the user's other devices through Tailscale. */
export interface RemoteAccessStatus {
  /** Tailscale is installed and connected. */
  available: boolean
  enabled: boolean
  /** Address to open on other devices while enabled. */
  url: string | null
  /** Tailscale Funnel opens the address to the whole internet. */
  public: boolean
  /** Port of this server, for commands. */
  port: number
  problem: RemoteAccessProblem | null
}

export interface LoginStatus {
  passwordSet: boolean
  /** Also true while no password is set. */
  signedIn: boolean
  /** The desktop app, which needs no password. */
  desktop: boolean
}
