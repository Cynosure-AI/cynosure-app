import { BASE_URL, get, post, put, patch, del, onWsEvent, sendWsMessage, subscribeWsConversations } from './http'
import type {
  ConversationSearchConfig, DreamConfig, LLMProviderConfig, McpServerInfo, McpPrompt, McpRegistryResponse, MemoryRerankerConfig,
  AgentDefinition, MemoryFolder, MemoryFileStatus, MemoryFileSearchResult, MemoryIndexJob, MemoryDocumentChunks, RuntimeLimits,
  AgentInstance, ActivityItem, ActivityKind, ActivityTotalsByKind, StopAllActivityResult, ConversationUpload, CronJob, ChannelDefinition, ChannelType,
  MetricsSummary, PlanningState,
  ModelListType,
  ModelInfo,
  ModelListItem, StagedChatAttachment, ProjectFileContent, ProjectFileListing,
  VideoGenerationJob,
  VideoGenerationModelInfo,
  ImageGenerationModelInfo,
  VideoGenerationRequest,
  TranscriptionRequest,
  TranscriptionResponse,
  UserProfile,
} from './types'
import type { WsHandler } from './http'
import type { ArtifactCheckError, ArtifactCheckRequest, ArtifactDataChange, ArtifactDetail, ArtifactSummary, ArtifactType, ArtifactVersionContent, ChatEvent, ChatQueueRequest, ChatQueueStateDto, ChatResendAttachments, ChatRunSettings, ChatSendRequest, ConversationDto, ConversationMessagesResponse, LibraryEntry, LibraryKind, McpElicitation, MessageSearchHit, PermissionMode, CynoProfile, CynoProfileView, ProjectBriefRevisionDto, ProjectDiffSegment, ProjectDto, ProjectTaskAttachmentDto, ProjectTaskDto, ProjectTimelineEntry, ProjectTaskStatus, QueuedChatMessageDto, LoginStatus, RemoteAccessStatus, StorageUsage, UserQuestion } from '@shared/types'

export interface ConversationRow {
  id: string
  title: string
  agent_id: string | null
  ma_workspace_id: string | null
  project_id?: string | null
  origin: string
  pinned: number
  last_read_at: number | null
  created_at: number
  updated_at: number
  last_user_message: string | null
  /** When a pending schedule_wait resumes this conversation. */
  wait_until?: number | null
}

/** A schedule_wait that will resume a conversation. */
export interface PendingWait {
  jobId: string
  resumesAt: number
  note: string
}

export type ProjectInput = Partial<Pick<ProjectDto, 'name' | 'description' | 'instructions' | 'brief' | 'rootPath' | 'memoryFolderId' | 'defaultAgentId' | 'color' | 'icon' | 'archived' | 'sortOrder'>> & {
  createMemoryFolder?: boolean
  /** The brief the edit started from; the server rejects the save (409) if it changed since. */
  expectedBrief?: string
}

export type ProjectTaskInput = Partial<Pick<ProjectTaskDto, 'title' | 'notes' | 'status' | 'sortOrder' | 'assigneeAgentId' | 'conversationId' | 'acceptanceCriteria' | 'blockedReason' | 'completionSummary'>> & { expectedUpdatedAt?: number }

function memoryFolderPathId(id: string): string {
  return encodeURIComponent(encodeURIComponent(id))
}

// ---- API object (same shape as window.api from preload) ----

export const api = {
  fileAccess: {
    list: () => get<{ folders: string[] }>('/api/file-access'),
    add: (path: string) => post<{ folders: string[] }>('/api/file-access', { path }),
    remove: (path: string) => del<{ folders: string[] }>(`/api/file-access?path=${encodeURIComponent(path)}`),
    directories: (path?: string, showHidden = false) => {
      const params = new URLSearchParams()
      if (path) params.set('path', path)
      if (showHidden) params.set('showHidden', 'true')
      const qs = params.toString()
      return get<{ path: string; parent: string | null; home: string; directories: { name: string; path: string }[] }>(
        `/api/file-access/directories${qs ? `?${qs}` : ''}`
      )
    },
  },
  login: {
    status: (signal?: AbortSignal) => get<LoginStatus>('/api/login', signal),
    signIn: (password: string) => post<LoginStatus>('/api/login', { password }),
    signOut: () => post<{ success: boolean }>('/api/login/sign-out'),
    setPassword: (password: string | null, currentPassword?: string) =>
      put<LoginStatus>('/api/login/password', { password, currentPassword }),
  },
  remoteAccess: {
    get: () => get<RemoteAccessStatus>('/api/remote-access'),
    setEnabled: (enabled: boolean) => put<RemoteAccessStatus>('/api/remote-access', { enabled }),
  },
  modelFavorites: {
    get: () => get<{ favorites: Array<{ providerId: string; model: string; modelType: ModelListType; label: string }>; initialized: boolean }>('/api/model-favorites'),
    save: (favorites: Array<{ providerId: string; model: string; modelType: ModelListType; label: string }>) =>
      put<{ favorites: Array<{ providerId: string; model: string; modelType: ModelListType; label: string }> }>('/api/model-favorites', { favorites }),
  },
  cyno: {
    get: () => get<CynoProfileView>('/api/cyno'),
    defaults: () => get<CynoProfileView>('/api/cyno/defaults'),
    update: (changes: Partial<Omit<CynoProfile, 'updatedAt'>>) => put<CynoProfileView>('/api/cyno', changes),
  },
  userSettings: {
    get: () => get<UserProfile>('/api/user-settings'),
    update: (profile: Partial<UserProfile>) => put<UserProfile>('/api/user-settings', profile),
  },
  provider: {
    list: () => get<LLMProviderConfig[]>('/api/providers'),
    add: (config: LLMProviderConfig) => post<{ id: string }>('/api/providers', config).then((r) => r.id),
    remove: (id: string) => del<void>(`/api/providers/${encodeURIComponent(id)}`),
    setLastUsed: (id: string) => put<void>('/api/providers/active', { id }),
    setEnabled: (id: string, enabled: boolean) => put<void>(`/api/providers/${encodeURIComponent(id)}/enabled`, { enabled }),
    getLastUsed: () => get<{ id: string }>('/api/providers/active').then((r) => r.id),
    test: (id: string) => post<{ success: boolean; error?: string }>(`/api/providers/${encodeURIComponent(id)}/test`),
    /** List the models of a provider config that has not been saved yet. */
    previewModels: (config: Pick<LLMProviderConfig, 'type' | 'baseUrl' | 'apiKey'>, types: ModelListType[]) =>
      post<{ models: string[] }>('/api/providers/models/preview', { config, types }).then((r) => r.models),
    /** `refresh` bypasses the server's model list cache. */
    listModels: (id: string, type?: ModelListType, refresh = false) => {
      const params = new URLSearchParams()
      if (type) params.set('type', type)
      if (refresh) params.set('refresh', 'true')
      const query = params.toString() ? `?${params}` : ''
      return get<string[]>(`/api/providers/${encodeURIComponent(id)}/models${query}`)
    },
    listModelItems: (id: string, type?: ModelListType, refresh = false) => {
      const params = new URLSearchParams({ details: 'true' })
      if (type) params.set('type', type)
      if (refresh) params.set('refresh', 'true')
      return get<ModelListItem[]>(`/api/providers/${encodeURIComponent(id)}/models?${params}`)
    },
    listVideoModels: (id: string) =>
      get<VideoGenerationModelInfo[]>(`/api/providers/${encodeURIComponent(id)}/videos/models`),
    listImageGenerationModels: (id: string) =>
      get<ImageGenerationModelInfo[]>(`/api/providers/${encodeURIComponent(id)}/images/models`),
    generateVideo: (id: string, request: VideoGenerationRequest) =>
      post<VideoGenerationJob>(`/api/providers/${encodeURIComponent(id)}/videos`, request),
    getVideoJob: (id: string, jobId: string) =>
      get<VideoGenerationJob>(`/api/providers/${encodeURIComponent(id)}/videos/${encodeURIComponent(jobId)}`),
    getVideoContentUrl: (id: string, jobId: string, index = 0) =>
      `${BASE_URL}/api/providers/${encodeURIComponent(id)}/videos/${encodeURIComponent(jobId)}/content?index=${encodeURIComponent(String(index))}`,
    transcribeAudio: (id: string, request: TranscriptionRequest) =>
      post<TranscriptionResponse>(`/api/providers/${encodeURIComponent(id)}/transcriptions`, request),
    getModelInfo: (providerId: string, modelId: string) =>
      get<ModelInfo>(`/api/providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(modelId)}/info`),
    loadSaved: () => Promise.resolve() // no-op in web — server loads on startup
  },

  chat: {
    createConversation: (title?: string, agentId?: string, maWorkspaceId?: string, projectId?: string | null, temporary?: boolean, permissionMode?: PermissionMode) =>
      post<ConversationDto>(
        '/api/chat/conversations',
        { title, agentId, maWorkspaceId, projectId: projectId || undefined, temporary: temporary || undefined, permissionMode }
      ),
    setPermissionMode: (conversationId: string, mode: PermissionMode) =>
      put<{ permissionMode: PermissionMode }>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/permission-mode`, { mode }),
    saveConversation: (conversationId: string) =>
      post<{ success: boolean }>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/save`),
    /** Delete an incognito chat. `keepalive` lets the request outlive a closing tab. */
    discardConversation: async (conversationId: string, options: { keepalive?: boolean } = {}): Promise<void> => {
      await fetch(`${BASE_URL}/api/chat/conversations/${encodeURIComponent(conversationId)}/discard`, {
        method: 'POST',
        keepalive: options.keepalive,
      })
    },
    setProject: (conversationId: string, projectId: string | null) =>
      patch<{ success: boolean; projectId: string | null }>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/project`, { projectId }),
    listProjectConversations: (projectId: string) =>
      get<ConversationRow[]>(`/api/chat/conversations?projectId=${encodeURIComponent(projectId)}&sort=updated`),
    listConversations: (agentId?: string | null, maWorkspaceId?: string | null) => {
      const params = new URLSearchParams()
      if (maWorkspaceId) {
        params.set('maWorkspaceId', maWorkspaceId)
      } else if (agentId !== undefined) {
        params.set('agentId', agentId ?? '')
      }
      const qs = params.toString()
      return get<ConversationRow[]>(
        `/api/chat/conversations${qs ? `?${qs}` : ''}`
      )
    },
    listConversationsPaginated: (limit: number, offset: number, sort?: 'updated' | 'sidebar', search?: string, agentId?: string | null, filters?: string[], scope: { projectId?: string; excludeProjects?: boolean } = {}) => {
      const params = new URLSearchParams({ limit: String(limit), offset: String(offset) })
      if (scope.projectId) params.set('projectId', scope.projectId)
      else if (scope.excludeProjects) params.set('excludeProjects', '1')
      if (sort) params.set('sort', sort)
      if (search) params.set('search', search)
      if (agentId !== undefined) params.set('agentId', agentId ?? '')
      if (filters?.length && !filters.includes('all')) params.set('filters', filters.join(','))
      return get<{ items: ConversationRow[]; total: number }>(
        `/api/chat/conversations?${params}`
      )
    },
    /** Full-text search over message text; one best match per conversation. */
    searchMessages: (query: string, limit: number) => {
      const params = new URLSearchParams({ q: query, limit: String(limit) })
      return get<{ items: MessageSearchHit[] }>(`/api/chat/message-search?${params}`)
    },
    listUploads: (limit: number, offset: number, search?: string, projectId?: string) => {
      const params = new URLSearchParams({ limit: String(limit), offset: String(offset) })
      if (search?.trim()) params.set('search', search.trim())
      if (projectId) params.set('projectId', projectId)
      return get<{ items: ConversationUpload[]; total: number }>(`/api/chat/uploads?${params}`)
    },
    resolveUploads: (ids: string[]) =>
      post<{ files: { id: string; name: string; existingAttachmentId: string }[] }>('/api/chat/uploads/resolve', { ids }),
    resolveMedia: (items: { id: string; href: string; label: string; kind: 'file' | 'image' | 'video' | 'audio' }[]) =>
      post<{
        images: { id: string; name: string; url: string }[]
        audio: { id: string; name: string; url: string }[]
        files: { id: string; name: string; content: string }[]
      }>('/api/chat/media/resolve', { items }),
    getMessages: (conversationId: string) =>
      get<ConversationMessagesResponse>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/messages`),
    getEvents: (conversationId: string, after = 0, limit = 1000, types?: readonly ChatEvent['type'][]) =>
      get<{ events: ChatEvent[]; latestSequence: number }>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/events?after=${after}&limit=${limit}${types?.length ? `&types=${types.join(',')}` : ''}`),
    onEvent: (cb: (event: ChatEvent) => void) => onWsEvent('chat:event', cb as WsHandler),
    getPendingHITL: (conversationId: string) =>
      get<{ taskId: string; toolCalls: { name: string; arguments: string; fileAccess?: { path: string; folder: string; toolName: string }; shell?: { command: string; explanation?: string; cwd?: string; readOnly: boolean; reasons: string[] }; reviewReason?: string; elicitation?: McpElicitation; questions?: UserQuestion[] }[] }[]>(
        `/api/chat/conversations/${encodeURIComponent(conversationId)}/hitl`
      ),
    getPlanningState: (conversationId: string) =>
      get<PlanningState | null>(
        `/api/chat/conversations/${encodeURIComponent(conversationId)}/planning-state`
      ),
    getPendingWait: (conversationId: string) =>
      get<PendingWait | null>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/wait`),
    deleteConversation: (conversationId: string) =>
      del<void>(`/api/chat/conversations/${encodeURIComponent(conversationId)}`),
    deleteAllConversations: (agentId?: string | null) => {
      const params = new URLSearchParams()
      if (agentId !== undefined) params.set('agentId', agentId ?? '')
      const qs = params.toString()
      return del<void>(`/api/chat/conversations${qs ? `?${qs}` : ''}`)
    },
    updateTitle: (conversationId: string, title: string) =>
      patch<void>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/title`, { title }),
    pinConversation: (conversationId: string, pinned: boolean) =>
      patch<void>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/pin`, { pinned }),
    markConversationRead: (conversationId: string) =>
      patch<void>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/read`),
    send: (conversationId: string, request: ChatSendRequest) =>
      post<void>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/send`, request),
    stageAttachment: (conversationId: string, file: { name: string; content: string; clientId?: string }, signal?: AbortSignal) =>
      post<StagedChatAttachment>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/attachments/stage`, file, signal),
    listStagedAttachments: (conversationId: string) =>
      get<StagedChatAttachment[]>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/attachments/stage`),
    removeStagedAttachment: (conversationId: string, attachmentId: string) =>
      del<{ success: boolean }>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/attachments/stage/${encodeURIComponent(attachmentId)}`),
    discardStagedAttachments: (conversationId: string) =>
      del<{ success: boolean }>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/attachments/stage`),
    getQueue: (conversationId: string) =>
      get<ChatQueueStateDto>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/queue`),
    enqueue: (conversationId: string, request: ChatQueueRequest) =>
      post<QueuedChatMessageDto>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/queue`, request),
    updateQueued: (conversationId: string, queueId: string, request: ChatQueueRequest) =>
      put<QueuedChatMessageDto>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/queue/${encodeURIComponent(queueId)}`, request),
    removeQueued: (conversationId: string, queueId: string) =>
      del<{ success: boolean }>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/queue/${encodeURIComponent(queueId)}`),
    removeQueuedAttachment: (conversationId: string, queueId: string, attachmentId: string) =>
      del<{ success: boolean }>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/queue/${encodeURIComponent(queueId)}/attachments/${encodeURIComponent(attachmentId)}`),
    steerQueued: (conversationId: string, queueId: string) =>
      post<{ success: boolean }>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/queue/${encodeURIComponent(queueId)}/steer`),
    runNextQueued: (conversationId: string) =>
      post<{ success: boolean }>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/queue/run-next`),
    compact: (conversationId: string, model: { providerId?: string; model?: string }) =>
      post<{ messageId: string; compactedMessageCount: number; model: string }>(`/api/chat/conversations/${encodeURIComponent(conversationId)}/compact`, model),
    getRunSettings: () =>
      get<{ settings: ChatRunSettings; saved: boolean }>('/api/chat/run-settings'),
    updateRunSettings: (settings: Partial<ChatRunSettings>) =>
      put<{ settings: ChatRunSettings; saved: boolean }>('/api/chat/run-settings', settings),
    getMessageAttachments: (conversationId: string, messageId: string) =>
      get<ChatResendAttachments>(
        `/api/chat/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/attachments`
      ),
    truncateFrom: (conversationId: string, messageId: string) =>
      post<{ success: boolean; deleted: number }>(
        `/api/chat/conversations/${encodeURIComponent(conversationId)}/truncate`,
        { messageId }
      ),
    forkConversation: (conversationId: string, messageId: string) =>
      post<{ id: string; title: string; agentId: string | null; maWorkspaceId: string | null; projectId: string | null; origin: string; createdAt: number; updatedAt: number }>(
        `/api/chat/conversations/${encodeURIComponent(conversationId)}/fork`,
        { messageId }
      ),
    cancelStream: (streamId: string, conversationId?: string) => post<{ success: boolean; executionIds: string[] }>('/api/chat/cancel', { streamId: streamId || undefined, conversationId: conversationId || undefined }),
    subscribeLiveConversations: (conversationIds: string[]) => subscribeWsConversations(conversationIds),
    /** A channel or a schedule started or finished a turn somewhere (agentId is null for Cyno). */
    onRunStateChanged: (
      cb: (data: { conversationId: string; agentId: string | null; running: boolean }) => void
    ) => onWsEvent('conversation:run-state', cb as WsHandler),
    /** A wait was scheduled or ended somewhere; refetch to see which chats are waiting. */
    onWaitsChanged: (cb: () => void) => onWsEvent('cron:waits-changed', cb),
    getPostActions: (conversationId: string) =>
      get<{ actions: string[]; quickResponses: { messageId: string | null; suggestions: string[] } }>(`/api/chat/post-actions?conversationId=${encodeURIComponent(conversationId)}`),
    cancelPostActions: (conversationId: string) =>
      post<{ success: boolean }>('/api/chat/post-actions/cancel', { conversationId })
  },

  agent: {
    onToolsChanged: (cb: () => void) => onWsEvent('tools:registry-changed', cb),
    onHITLRequest: (cb: (data: unknown) => void) =>
      onWsEvent('agent:hitl-request', cb),
    onHITLResolved: (cb: (data: unknown) => void) =>
      onWsEvent('agent:hitl-resolved', cb),
    respondHITL: (taskId: string, approved: boolean, reason?: string, approvalType?: 'once' | 'session' | 'always', conversationId?: string, toolNames?: string[], content?: Record<string, unknown>) => {
      sendWsMessage('hitl:response', { taskId, approved, reason, approvalType, conversationId, toolNames, content })
      return Promise.resolve()
    },
    getToolApprovals: () =>
      get<Record<string, boolean>>('/api/agents/tool-approvals'),
    setToolApproval: (toolName: string, autoApprove: boolean) =>
      put<{ success: boolean }>(`/api/agents/tool-approvals/${encodeURIComponent(toolName)}`, { autoApprove }),
    setToolApprovalsBulk: (approvals: Record<string, boolean>) =>
      put<{ success: boolean }>('/api/agents/tool-approvals', approvals),
    resetToolApprovalsToDefaults: (toolNames: string[]) =>
      post<{ success: boolean }>('/api/agents/tool-approvals/defaults', { toolNames }),
    listTools: () =>
      get<{ key: string; name: string; executionName: string; description: string; parameters: Record<string, unknown>; annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }; autoApprove: boolean; usesDefaultApproval: boolean; namespace: { id: string; label: string }; ambiguous: boolean }[]>('/api/agents/tools'),
    listPolicyTools: () =>
      get<{ key: string; name: string; executionName: string; description: string; parameters: Record<string, unknown>; annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }; autoApprove: boolean; usesDefaultApproval: boolean; namespace: { id: string; label: string }; ambiguous: boolean }[]>('/api/agents/tools'),
    onPlanningStateUpdated: (cb: (data: unknown) => void) =>
      onWsEvent('planning:state-updated', cb)
  },

  agents: {
    list: () =>
      get<AgentDefinition[]>('/api/agents'),
    get: (id: string) =>
      get<AgentDefinition>(`/api/agents/${encodeURIComponent(id)}`),
    create: (data: Partial<Omit<AgentDefinition, 'id' | 'createdAt' | 'updatedAt'>>) =>
      post<AgentDefinition>('/api/agents', data),
    update: (id: string, data: Partial<Omit<AgentDefinition, 'id' | 'createdAt' | 'updatedAt'>>) =>
      put<AgentDefinition>(`/api/agents/${encodeURIComponent(id)}`, data),
    remove: (id: string) =>
      del<{ success: boolean }>(`/api/agents/${encodeURIComponent(id)}`),
    duplicate: (id: string) =>
      post<AgentDefinition>(`/api/agents/${encodeURIComponent(id)}/duplicate`)
  },

  memory: {
    getLimits: () => get<RuntimeLimits>('/api/memory/limits'),
    getDreamConfig: () => get<DreamConfig>('/api/memory/dream/config'),
    configureDream: (config: Pick<DreamConfig, 'providerId' | 'model'>) => post<DreamConfig>('/api/memory/dream/configure', config),
    getConversationSearchConfig: () => get<ConversationSearchConfig>('/api/memory/conversation-search/config'),
    configureConversationSearch: (config: ConversationSearchConfig) => post<ConversationSearchConfig>('/api/memory/conversation-search/configure', config),
    cancelDreamRun: (id: string) => post<{ success: boolean }>(`/api/memory/dream/runs/${encodeURIComponent(id)}/cancel`, {}),
    onDreamUpdated: (cb: (data: { id: string; status: string }) => void) => onWsEvent('memory:dream-updated', cb as WsHandler),
    search: (query: string, topK?: number, folderId?: string) =>
      post<unknown[]>('/api/memory/search', { query, topK, folderId }),
    aggregate: (
      query: string,
      opts?: { conversationId?: string }
    ) =>
      post<{
        permanent: unknown[]
        formatted: string
      }>('/api/memory/aggregate', { query, opts }),
    getHistory: (conversationId: string) =>
      get<unknown[]>(`/api/memory/history/${encodeURIComponent(conversationId)}`),
    configureEmbeddings: (opts: {
      providerId?: string
      baseUrl?: string
      apiKey?: string
      model?: string
      dimensions?: number
      reembed?: boolean
    }) => post<{ success: boolean; vectorsDropped: boolean; reembedded: boolean; reembeddedCount: number; dimensions: number }>('/api/memory/embeddings/configure', opts),
    getEmbeddingConfig: () =>
      get<{ providerId?: string; baseUrl?: string; model: string; dimensions: number }>('/api/memory/embeddings/config'),
    dropVectors: () =>
      post<{ success: boolean }>('/api/memory/embeddings/drop', {}),
    probeEmbedding: (opts: { providerId?: string; model: string }) =>
      post<{ dimensions: number }>('/api/memory/embeddings/probe', opts),
    getRerankerConfig: () =>
      get<MemoryRerankerConfig>('/api/memory/reranker/config'),
    configureReranker: (opts: Partial<MemoryRerankerConfig>) =>
      post<{ success: boolean } & MemoryRerankerConfig>('/api/memory/reranker/configure', opts),
    onReembedProgress: (cb: (data: { current: number; total: number; status: string }) => void) =>
      onWsEvent('memory:reembed-progress', cb as WsHandler),
  },

  memoryFolders: {
    list: () =>
      get<MemoryFolder[]>('/api/memory-folders'),
    create: (name: string, description?: string, parentFolderPath?: string) =>
      post<MemoryFolder>('/api/memory-folders', { name, description, parentFolderPath }),
    update: (id: string, data: { name?: string; description?: string; folderPath?: string; autoMemoryExcluded?: boolean }) =>
      put<MemoryFolder>(`/api/memory-folders/${memoryFolderPathId(id)}`, data),
    remove: (id: string) =>
      del<{ success: boolean }>(`/api/memory-folders/${memoryFolderPathId(id)}`),
    reorder: (ids: string[]) =>
      put<{ success: boolean }>('/api/memory-folders/reorder', { ids }),
    listAllJobs: () =>
      get<MemoryIndexJob[]>('/api/memory-folders/jobs'),
    /** List files in the space folder with their index status. Hash computation is async server-side. */
    listFiles: (folderId: string) =>
      get<MemoryFileStatus[]>(`/api/memory-folders/${memoryFolderPathId(folderId)}/files`),
    searchFiles: (query: string, opts?: { folderId?: string; semantic?: boolean }) => {
      const params = new URLSearchParams({ query })
      if (opts?.folderId) params.set('folderId', opts.folderId)
      if (opts?.semantic) params.set('semantic', 'true')
      return get<MemoryFileSearchResult[]>(`/api/memory-folders/file-search?${params.toString()}`)
    },
    /** Most recently modified files across every folder, or one folder and its descendants. */
    listRecentFiles: (opts?: { folderId?: string; limit?: number }) => {
      const params = new URLSearchParams()
      if (opts?.folderId) params.set('folderId', opts.folderId)
      if (opts?.limit) params.set('limit', String(opts.limit))
      return get<MemoryFileSearchResult[]>(`/api/memory-folders/recent-files?${params.toString()}`)
    },
    /** A memory file in the form the chat composer attaches. */
    readAttachment: (folderId: string, fileName: string) =>
      get<ProjectFileContent>(
        `/api/memory-folders/${memoryFolderPathId(folderId)}/files/${encodeURIComponent(fileName)}/attachment`
      ),
    getDocumentChunks: (folderId: string, fileName: string) =>
      get<MemoryDocumentChunks>(
        `/api/memory-folders/${memoryFolderPathId(folderId)}/files/${encodeURIComponent(fileName)}/chunks`
      ),
    listJobs: (folderId: string) =>
      get<MemoryIndexJob[]>(`/api/memory-folders/${memoryFolderPathId(folderId)}/jobs`),
    getJob: (jobId: string) =>
      get<MemoryIndexJob>(`/api/memory-folders/jobs/${encodeURIComponent(jobId)}`),
    cancelJob: (jobId: string) =>
      post<MemoryIndexJob>(`/api/memory-folders/jobs/${encodeURIComponent(jobId)}/cancel`, {}),
    discardJob: (jobId: string) =>
      del<{ success: boolean }>(`/api/memory-folders/jobs/${encodeURIComponent(jobId)}`),
    dismissJobFailures: (folderId?: string) =>
      del<{ success: boolean; dismissed: number }>(
        `/api/memory-folders/jobs/failures${folderId ? `?folderId=${encodeURIComponent(folderId)}` : ''}`
      ),
    onJobUpdated: (cb: (data: MemoryIndexJob) => void) =>
      onWsEvent('memory:job-updated', cb as WsHandler),
    reindexFile: (folderId: string, fileName: string) =>
      post<{ success: boolean; chunksStored: number; fileName: string }>(
        `/api/memory-folders/${memoryFolderPathId(folderId)}/reingest-file`,
        { fileName }
      ),
    startReindexFile: (folderId: string, fileName: string) =>
      post<MemoryIndexJob<{ success: boolean; chunksStored: number; fileName: string }>>(
        `/api/memory-folders/${memoryFolderPathId(folderId)}/files/${encodeURIComponent(fileName)}/reindex-job`,
        {}
      ),
    deleteFile: (folderId: string, fileName: string) =>
      del<{ success: boolean }>(
        `/api/memory-folders/${memoryFolderPathId(folderId)}/files/${encodeURIComponent(fileName)}`
      ),
    getFileContent: (folderId: string, fileName: string) =>
      get<{ fileName: string; content: string; revision: string; documentRef?: string }>(
        `/api/memory-folders/${memoryFolderPathId(folderId)}/files/${encodeURIComponent(fileName)}/content`
      ),
    updateFileContent: (folderId: string, fileName: string, content: string, expectedRevision?: string) =>
      put<{ success: boolean; fileName: string; revision: string }>(
        `/api/memory-folders/${memoryFolderPathId(folderId)}/files/${encodeURIComponent(fileName)}/content`,
        { content, expectedRevision }
      ),
    renameFile: (folderId: string, fileName: string, nextFileName: string) =>
      put<{ success: boolean; fileName: string }>(
        `/api/memory-folders/${memoryFolderPathId(folderId)}/files/${encodeURIComponent(fileName)}/name`,
        { fileName: nextFileName }
      ),
    listRevisions: (documentRef: string) =>
      get<import('./types').MemoryRevisionSummary[]>(`/api/memory-folders/documents/${encodeURIComponent(documentRef)}/revisions`),
    getRevision: (documentRef: string, revisionId: string) =>
      get<import('./types').MemoryRevisionSummary & { content: string; documentId: string }>(`/api/memory-folders/documents/${encodeURIComponent(documentRef)}/revisions/${encodeURIComponent(revisionId)}`),
    getRevisionDiff: (documentRef: string, from: string, to: string) =>
      get<{ format: 'unified'; diff: string; segments: import('./types').MemoryDiffSegment[] }>(`/api/memory-folders/documents/${encodeURIComponent(documentRef)}/diff?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    restoreRevision: (documentRef: string, revisionId: string, expectedRevision?: string) =>
      post<{ success: boolean; documentRef: string; revision: string; chunksStored: number }>(`/api/memory-folders/documents/${encodeURIComponent(documentRef)}/revisions/${encodeURIComponent(revisionId)}/restore`, { expectedRevision }),
    listDeleted: () =>
      get<Array<{ documentRef: string; folderId: string; fileName: string; revision: string; deletedAt: number }>>('/api/memory-folders/deleted'),
    emptyTrash: () =>
      del<{ success: boolean; deleted: number }>('/api/memory-folders/deleted'),
    permanentlyDelete: (documentRef: string) =>
      del<{ success: boolean }>(`/api/memory-folders/deleted/${encodeURIComponent(documentRef)}`),
    listRecentChanges: (limit = 20) =>
      get<import('./types').RecentMemoryChange[]>(`/api/memory-folders/recent-changes?limit=${limit}`),
    ingestFile: (folderId: string, fileName: string, content: string) =>
      post<{ success: boolean; chunksStored: number; fileName: string; job?: MemoryIndexJob<{ success: boolean; chunksStored: number; fileName: string }> }>(
        `/api/memory-folders/${memoryFolderPathId(folderId)}/ingest-file`, { fileName, content }
      ),
    reingestFile: (folderId: string, fileName: string) =>
      post<{ success: boolean; chunksStored: number; fileName: string }>(
        `/api/memory-folders/${memoryFolderPathId(folderId)}/reingest-file`, { fileName }
      ),
    deleteDocuments: (folderId: string, sourceFiles: string[]) =>
      post<{ success: boolean }>(
        `/api/memory-folders/${memoryFolderPathId(folderId)}/delete-documents`, { sourceFiles }
      ),
    forgetMemories: (folderId: string, sourceFiles: string[]) =>
      post<{ success: boolean; filesReset: number; chunksDeleted: number }>(
        `/api/memory-folders/${memoryFolderPathId(folderId)}/drop-indexes`, { sourceFiles }
      ),
    moveDocuments: (folderId: string, sourceFiles: string[], targetFolderId: string) =>
      post<{ success: boolean; moved: number }>(
        `/api/memory-folders/${memoryFolderPathId(folderId)}/move-documents`, { sourceFiles, targetFolderId }
      ),
  },

  mcp: {
    listServers: () =>
      get<McpServerInfo[]>('/api/mcp/servers'),
    addServer: (config: { name?: string; originalName?: string; customName?: string | null; command: string; args?: string[]; env?: Record<string, string>; enabled?: boolean; icon_url?: string; origin?: string; description?: string; env_hints?: { name: string; description?: string; required: boolean; sensitive?: boolean }[] }) =>
      post<{ id: string; connected: boolean; toolCount?: number; error?: string; pendingAuthUrl?: string }>('/api/mcp/servers', config),
    updateServer: (id: string, config: { name?: string; originalName?: string; customName?: string | null; command?: string; args?: string[]; env?: Record<string, string>; description?: string }) =>
      put<{ success: boolean; connected: boolean; toolCount?: number; error?: string }>(`/api/mcp/servers/${encodeURIComponent(id)}`, config),
    removeServer: (id: string) =>
      del<{ success: boolean }>(`/api/mcp/servers/${encodeURIComponent(id)}`),
    toggleServer: (id: string) =>
      post<{ enabled: boolean; connected: boolean; toolCount?: number; error?: string }>(`/api/mcp/servers/${encodeURIComponent(id)}/toggle`),
    reconnectServer: (id: string) =>
      post<{ connected: boolean; toolCount?: number; error?: string }>(`/api/mcp/servers/${encodeURIComponent(id)}/reconnect`),
    reauthServer: (id: string) =>
      post<{ connected: boolean; authRequired?: boolean; toolCount?: number; error?: string; clearedTokenFiles?: number }>(`/api/mcp/servers/${encodeURIComponent(id)}/reauth`),
    oauthRedirectUrl: () =>
      get<{ redirectUrl: string }>('/api/mcp/oauth/redirect-url'),
    listPrompts: () =>
      get<McpPrompt[]>('/api/mcp/prompts'),
    renderPrompt: (serverId: string, name: string, args: Record<string, string>) =>
      post<{ text: string }>(`/api/mcp/servers/${encodeURIComponent(serverId)}/prompts/render`, { name, arguments: args }),
    searchRegistry: (opts?: { search?: string; cursor?: string; limit?: number; registry?: string; signal?: AbortSignal }) => {
      const params = new URLSearchParams()
      if (opts?.search) params.set('search', opts.search)
      if (opts?.cursor) params.set('cursor', opts.cursor)
      if (opts?.limit) params.set('limit', String(opts.limit))
      if (opts?.registry) params.set('registry', opts.registry)
      const qs = params.toString()
      return get<McpRegistryResponse>(`/api/mcp/registry${qs ? `?${qs}` : ''}`, opts?.signal)
    },
    onAuthNeeded: (cb: (data: { serverId: string; serverName: string; authUrl: string }) => void) =>
      onWsEvent('mcp-auth-needed', cb as WsHandler),
    onAuthComplete: (cb: (data: { serverId: string; serverName: string; toolCount: number }) => void) =>
      onWsEvent('mcp-auth-complete', cb as WsHandler),
    /** Background connection changes: unexpected disconnect, auto-reconnect, tools/list_changed. */
    onServerStatus: (cb: (data: { serverId: string; connected: boolean; toolCount?: number }) => void) =>
      onWsEvent('mcp-server-status', cb as WsHandler)
  },

  activity: {
    /** `totals: false` skips per-kind counts, so only the listed kinds are computed. */
    list: (opts?: { limit?: number; offset?: number; types?: ActivityKind[]; search?: string; totals?: boolean; status?: string }) => {
      const params = new URLSearchParams()
      if (opts?.limit) params.set('limit', String(opts.limit))
      if (opts?.offset) params.set('offset', String(opts.offset))
      if (opts?.types?.length) params.set('types', opts.types.join(','))
      if (opts?.search?.trim()) params.set('search', opts.search.trim())
      if (opts?.totals === false) params.set('totals', '0')
      if (opts?.status) params.set('status', opts.status)
      const qs = params.toString()
      return get<{ items: ActivityItem[]; hasMore?: boolean; total?: number; totalsByKind?: ActivityTotalsByKind }>(`/api/activity${qs ? `?${qs}` : ''}`)
    },
    stopAll: () => post<StopAllActivityResult>('/api/activity/stop-all', {}),
  },

  library: {
    /** Artifacts and files made in chats, newest first. */
    list: (opts: { kind: LibraryKind; artifactType?: ArtifactType; projectId?: string; search?: string; limit: number; offset: number }) => {
      const params = new URLSearchParams({ kind: opts.kind, limit: String(opts.limit), offset: String(opts.offset) })
      if (opts.artifactType) params.set('artifactType', opts.artifactType)
      if (opts.projectId) params.set('projectId', opts.projectId)
      if (opts.search?.trim()) params.set('search', opts.search.trim())
      return get<{ items: LibraryEntry[]; total: number }>(`/api/library?${params}`)
    },
  },

  artifacts: {
    list: (opts?: { conversationId?: string; projectId?: string; type?: ArtifactType; search?: string; limit?: number; offset?: number }) => {
      const params = new URLSearchParams()
      if (opts?.conversationId) params.set('conversationId', opts.conversationId)
      if (opts?.projectId) params.set('projectId', opts.projectId)
      if (opts?.type) params.set('type', opts.type)
      if (opts?.search?.trim()) params.set('search', opts.search.trim())
      if (opts?.limit) params.set('limit', String(opts.limit))
      if (opts?.offset) params.set('offset', String(opts.offset))
      const qs = params.toString()
      return get<{ items: ArtifactSummary[]; total: number }>(`/api/artifacts${qs ? `?${qs}` : ''}`)
    },
    get: (id: string) => get<ArtifactDetail>(`/api/artifacts/${encodeURIComponent(id)}`),
    getVersion: (id: string, version: number) =>
      get<ArtifactVersionContent>(`/api/artifacts/${encodeURIComponent(id)}/versions/${version}`),
    /** Save edited source as a new version, which becomes the latest. */
    addVersion: (id: string, content: string) =>
      post<ArtifactVersionContent>(`/api/artifacts/${encodeURIComponent(id)}/versions`, { content }),
    rename: (id: string, title: string) => patch<ArtifactSummary>(`/api/artifacts/${encodeURIComponent(id)}`, { title }),
    remove: (id: string) => del<void>(`/api/artifacts/${encodeURIComponent(id)}`),
    /** Changes to what the artifact keeps in localStorage. */
    saveData: (id: string, changes: ArtifactDataChange[], keepalive?: boolean) =>
      patch<void>(`/api/artifacts/${encodeURIComponent(id)}/data`, { changes }, keepalive),
    clearData: (id: string) => del<void>(`/api/artifacts/${encodeURIComponent(id)}/data`),
    onCheckRequest: (cb: (request: ArtifactCheckRequest) => void) => onWsEvent('artifact:check', cb as WsHandler),
    /** The errors a new version reported; null when it could not be checked. */
    reportCheck: (checkId: string, errors: ArtifactCheckError[] | null) =>
      post<void>(`/api/artifacts/checks/${encodeURIComponent(checkId)}`, { errors }),
    /** The sandboxed page for an iframe; it always runs at an opaque origin. */
    renderUrl: (id: string, version: number, theme: 'light' | 'dark') =>
      `${BASE_URL}/api/artifacts/${encodeURIComponent(id)}/versions/${version}/render?theme=${theme}`,
    exportUrl: (id: string, version: number, format: 'page' | 'source' = 'page') =>
      `${BASE_URL}/api/artifacts/${encodeURIComponent(id)}/versions/${version}/export${format === 'source' ? '?format=source' : ''}`,
  },

  projects: {
    list: (includeArchived = false) => get<ProjectDto[]>(`/api/projects${includeArchived ? '?includeArchived=1' : ''}`),
    get: (id: string) => get<ProjectDto>(`/api/projects/${encodeURIComponent(id)}`),
    create: (input: ProjectInput & { name: string }) => post<ProjectDto>('/api/projects', input),
    update: (id: string, input: ProjectInput) => put<ProjectDto>(`/api/projects/${encodeURIComponent(id)}`, input),
    remove: (id: string) => del<{ success: boolean }>(`/api/projects/${encodeURIComponent(id)}`),
    reorder: (ids: string[]) => put<{ success: boolean }>('/api/projects/reorder', { ids }),
    context: (id: string, agentId: string) =>
      get<{ state: string; warnings: string[]; instructions: string; memory: string[]; tools: string[]; estimatedTokens: number }>(
        `/api/projects/${encodeURIComponent(id)}/context?agentId=${encodeURIComponent(agentId)}`,
      ),
    previewBrief: (id: string) => post<{ brief: string; base: string; diff: ProjectDiffSegment[] }>(`/api/projects/${encodeURIComponent(id)}/brief/preview`, {}),
    listTasks: (id: string, statuses?: ProjectTaskStatus[]) =>
      get<ProjectTaskDto[]>(`/api/projects/${encodeURIComponent(id)}/tasks${statuses?.length ? `?status=${statuses.join(',')}` : ''}`),
    createTask: (id: string, input: ProjectTaskInput & { title: string }) =>
      post<ProjectTaskDto>(`/api/projects/${encodeURIComponent(id)}/tasks`, input),
    updateTask: (id: string, taskId: string, input: ProjectTaskInput) =>
      put<ProjectTaskDto>(`/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}`, input),
    removeTask: (id: string, taskId: string) =>
      del<{ success: boolean }>(`/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}`),
    listTaskAttachments: (id: string, taskId: string) =>
      get<ProjectTaskAttachmentDto[]>(`/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/attachments`),
    /** `content` is the file as a data URL. */
    addTaskAttachment: (id: string, taskId: string, file: { name: string; content: string }) =>
      post<ProjectTaskAttachmentDto>(`/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/attachments`, file),
    removeTaskAttachment: (id: string, taskId: string, attachmentId: string) =>
      del<{ success: boolean }>(`/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/attachments/${encodeURIComponent(attachmentId)}`),
    /** URL that opens the file in the browser, or downloads it when it can't be shown safely. */
    taskAttachmentHref: (id: string, taskId: string, attachmentId: string) =>
      `${BASE_URL}/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/attachments/${encodeURIComponent(attachmentId)}`,
    /** The attachment in the form the chat composer attaches it. */
    taskAttachmentContent: (id: string, taskId: string, attachmentId: string) =>
      get<ProjectFileContent>(`/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/attachments/${encodeURIComponent(attachmentId)}/content`),
    markTaskAttachmentsUsed: (id: string, ids: string[]) =>
      post<{ success: boolean }>(`/api/projects/${encodeURIComponent(id)}/task-attachments/used`, { ids }),
    /** Todo lists of the runs that worked on the task, newest first. */
    taskWorkLog: (id: string, taskId: string) =>
      get<PlanningState[]>(`/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/work-log`),
    timeline: (id: string, before?: number) =>
      get<ProjectTimelineEntry[]>(`/api/projects/${encodeURIComponent(id)}/timeline?limit=50${before ? `&before=${before}` : ''}`),
    getBriefRevision: (id: string, revisionId: string) =>
      get<ProjectBriefRevisionDto>(`/api/projects/${encodeURIComponent(id)}/brief/revisions/${encodeURIComponent(revisionId)}`),
    /** Without `fromId`, the changes that revision made; with it, the changes from `fromId` to `revisionId`. */
    diffBriefRevision: (id: string, revisionId: string, fromId?: string) =>
      get<{ segments: ProjectDiffSegment[] }>(`/api/projects/${encodeURIComponent(id)}/brief/revisions/${encodeURIComponent(revisionId)}/diff${fromId ? `?from=${encodeURIComponent(fromId)}` : ''}`),
    restoreBriefRevision: (id: string, revisionId: string) =>
      post<ProjectDto>(`/api/projects/${encodeURIComponent(id)}/brief/revisions/${encodeURIComponent(revisionId)}/restore`),
    /** Browse a folder of the project directory, or search it by path when `query` is given. */
    listFiles: (id: string, opts: { path?: string; query?: string; showHidden?: boolean } = {}) => {
      const params = new URLSearchParams()
      if (opts.path) params.set('path', opts.path)
      if (opts.query?.trim()) params.set('q', opts.query.trim())
      if (opts.showHidden) params.set('showHidden', 'true')
      const qs = params.toString()
      return get<ProjectFileListing>(`/api/projects/${encodeURIComponent(id)}/files${qs ? `?${qs}` : ''}`)
    },
    readFile: (id: string, path: string) =>
      get<ProjectFileContent>(`/api/projects/${encodeURIComponent(id)}/files/content?path=${encodeURIComponent(path)}`),
    onUpdated: (cb: (data: { id: string }) => void) => onWsEvent('project:updated', cb as WsHandler),
    onTasksUpdated: (cb: (data: { projectId: string }) => void) => onWsEvent('project:tasks-updated', cb as WsHandler),
  },

  instances: {
    list: () =>
      get<AgentInstance[]>('/api/instances'),
    stop: (id: string) =>
      post<{ success: boolean }>(`/api/instances/${encodeURIComponent(id)}/stop`),
  },

  cronJobs: {
    list: () =>
      get<CronJob[]>('/api/cron-jobs'),
    create: (input: { name?: string; agentId: string; schedule: string; prompt: string; enabled?: boolean; oneOff?: boolean; outputChannelId?: string; notificationMode?: 'always' | 'conditional'; notificationCondition?: string; projectId?: string | null }) =>
      post<CronJob>('/api/cron-jobs', input),
    update: (id: string, input: { name?: string; agentId?: string; schedule?: string; prompt?: string; enabled?: boolean; oneOff?: boolean; outputChannelId?: string; notificationMode?: 'always' | 'conditional'; notificationCondition?: string; projectId?: string | null }) =>
      put<CronJob>(`/api/cron-jobs/${encodeURIComponent(id)}`, input),
    delete: (id: string) =>
      del<{ success: boolean }>(`/api/cron-jobs/${encodeURIComponent(id)}`),
    runNow: (id: string) =>
      post<{ queued: boolean }>(`/api/cron-jobs/${encodeURIComponent(id)}/run`),
  },

  system: {
    health: () => get<{ status: string; name: string; version: string; timestamp: string; uptimeSeconds: number }>('/api/health'),
  },

  backup: {
    getSummary: () =>
      get<{ modules: Record<string, { count: number; details?: Record<string, number> }> }>('/api/backup/summary'),
    getStorageUsage: () =>
      get<StorageUsage>('/api/backup/storage'),
    exportBackup: async (modules: string[]): Promise<{ blob: Blob; warningCount: number }> => {
      const params = new URLSearchParams({ modules: modules.join(',') })
      const res = await fetch(`${BASE_URL}/api/backup/export?${params}`)
      if (!res.ok) {
        const body = await res.json().catch(() => null) as { message?: string; error?: string } | null
        throw new Error(`Export failed: ${body?.message || body?.error || res.statusText}`)
      }
      return { blob: await res.blob(), warningCount: Number(res.headers.get('X-Backup-Warning-Count')) || 0 }
    },
    importBackup: async (file: File, modules?: string[]): Promise<{ success: boolean; results: Record<string, { restored: number; errors: string[]; warnings?: string[] }> }> => {
      const form = new FormData()
      form.append('file', file)
      if (modules) form.append('modules', modules.join(','))
      const res = await fetch(`${BASE_URL}/api/backup/import`, { method: 'POST', body: form })
      if (!res.ok) throw new Error(`Import failed: ${res.statusText}`)
      return res.json()
    },
    previewBackup: async (file: File): Promise<{ version: number; createdAt: string; modules: Record<string, { count: number }> }> => {
      const form = new FormData()
      form.append('file', file)
      const res = await fetch(`${BASE_URL}/api/backup/preview`, { method: 'POST', body: form })
      if (!res.ok) throw new Error(`Preview failed: ${res.statusText}`)
      return res.json()
    },
    resetApp: (modules?: string[]) =>
      post<{ success: boolean; results?: Record<string, { reset: boolean; errors: string[] }> }>('/api/backup/reset', modules ? { modules } : undefined),
    onRestoreProgress: (cb: (data: { module: string; status: 'started' | 'completed' | 'failed'; current: number; total: number; errors?: string[] }) => void) =>
      onWsEvent('backup:restore-progress', cb as WsHandler)
  },

  channels: {
    list: () =>
      get<ChannelDefinition[]>('/api/channels'),
    get: (id: string) =>
      get<ChannelDefinition>(`/api/channels/${encodeURIComponent(id)}`),
    create: (data: { name: string; type: ChannelType; agentId: string; config: Record<string, unknown>; enabled?: boolean }) =>
      post<ChannelDefinition>('/api/channels', data),
    update: (id: string, data: { name?: string; agentId?: string; config?: Record<string, unknown>; enabled?: boolean }) =>
      put<ChannelDefinition>(`/api/channels/${encodeURIComponent(id)}`, data),
    remove: (id: string) =>
      del<{ success: boolean }>(`/api/channels/${encodeURIComponent(id)}`),
    toggle: (id: string) =>
      post<ChannelDefinition>(`/api/channels/${encodeURIComponent(id)}/toggle`),
    test: (id: string) =>
      post<{ success: boolean; username?: string; error?: string }>(`/api/channels/${encodeURIComponent(id)}/test`),
    testConfig: (data: { type: ChannelType; agentId: string; config: Record<string, unknown> }) =>
      post<{ success: boolean; username?: string; error?: string }>('/api/channels/test', data),
    targets: (id: string) =>
      get<{ target: string; label: string; channelKey: string }[]>(`/api/channels/${encodeURIComponent(id)}/targets`),
  },


  metrics: {
    get: (days = 30) =>
      get<MetricsSummary>(`/api/metrics?days=${days}`),
    reset: () =>
      del<{ success: boolean }>('/api/metrics'),
  },
}
