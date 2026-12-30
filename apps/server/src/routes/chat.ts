import { deliverQueuedChannelReply } from '../core/channels/queued-channel-reply.js'
import { getPendingWait } from '../core/triggers/cron-scheduler.js'
import type { FastifyInstance } from 'fastify'
import { getDb } from '../db/database.js'
import { getGateway } from '../core/gateway/gateway.js'
import { compactConversationNow, NothingToCompactError } from '../core/agent/context-compactor.js'
import { getToolRegistry } from '../core/tools/tool-registry.js'
import { getEventBus } from '../core/telemetry/event-bus.js'
import { TOOL_SEARCH_TOOL_NAME } from '../core/tools/builtin/expand-available-toolset.js'
import { isBuiltInMemoryToolKey } from '../core/tools/built-in-tools.js'
import { getAgent } from '../core/agents/agent-store.js'
import { generateTitle, buildFallbackTitle, generateQuickResponses, getQuickResponses, clearQuickResponses, getActiveActions, getAllActiveActions, cancelPostActions } from '../core/agent/post-execution.js'
import type {
  ChatMessage,
  RegistryAwareToolDefinition,
} from '../core/gateway/providers/base.provider.js'
import { nanoid } from 'nanoid'
import { mediaFileUrlToDataUrl } from '../core/media/media-files.js'
import { materializeFileAttachments } from '../core/media/file-attachments.js'
import { releaseAttachmentAsset } from '../core/media/attachment-asset-references.js'
import { commitStagedChatAttachments, discardStagedChatAttachments, listStagedChatAttachments, releaseStagedChatAttachments, stageChatAttachment, takeStagedChatAttachments } from '../core/media/staged-attachments.js'
import { assignAttachmentSessionRefs, reuseConversationAttachment } from '../core/media/attachment-store.js'
import { listSessionContent } from '../core/tools/session-content.js'
import { makeSessionContentTools } from '../core/tools/builtin/session-content-tools.js'
import {
  cancelExecution,
  cancelExecutionsByConversation,
  cancelPendingExecution,
  getExecutionIdsByConversation,
  registerActiveExecution,
  unregisterActiveExecution,
  updateActiveExecution,
} from '../core/chat/active-executions.js'
import { withConversationLock } from '../core/chat/conversation-locks.js'
import { shouldGenerateConversationTitle } from '../core/chat/conversation-title.js'
import { resolveInlineAttachmentTextLimit } from '../core/chat/attachment-context.js'
import { parseChangedSettings } from '../core/chat/run-config.js'
import { getChatRunSettings, readChatRunSettings, saveChatRunSettings } from '../core/chat/chat-run-settings.js'
import { configuredModel } from '../core/chat/configured-model.js'
import { attachPreviousGeneratedImageToActiveUser, buildConversationHistory, buildRecentImageFilesHint, insertTurnLocalContext } from '../core/chat/message-history.js'
import { getProjectForConversation } from '../core/projects/project-store.js'
import { defaultMemorySelection } from '../core/memory/memory-folder-scope.js'
import { resolveRunSettings } from '../core/agent/run-settings.js'
import { listChatEvents, publishChatEvent } from '../core/chat/transcript.js'
import { publishExecutionFailure } from '../core/chat/execution-events.js'
import { persistAssistantTurn } from '../core/chat/persist-assistant.js'
import { runConversationTurn } from '../core/chat/conversation-turn.js'
import { persistUserTurn, storeInputMedia, userTurnContent } from '../core/chat/user-turn.js'
import { resolveMediaOutput } from '../core/media/media-output.js'
import { executeImageModel, executeTranscriptionModel, executeVideoModel } from '../core/chat/media-execution.js'
import type { ChatEventDraft, ChatEventPayload, ChatRunSettings, ChatSendRequest, ConversationExecutionConfig } from '@shared/types'
import type { ChatQueueRequest } from '@shared/types'
import {
  beginChatQueueTurn,
  configureChatQueue,
  deleteQueuedChatMessage,
  deleteQueuedChatAttachment,
  enqueueChatMessage,
  getChatQueueState,
  markQueuedMessagePromoted,
  pauseChatQueue,
  promoteQueuedMessageToSteering,
  replaceQueuedChatMessage,
  runNextQueuedMessage,
  type QueuedExecutionRequest,
} from '../core/chat/message-queue.js'

type BroadcastFn = (event: string, data: unknown) => void

function usedToolKeysFromNames(
  tools: RegistryAwareToolDefinition[],
  usedToolNames: Set<string>,
  toolRegistry: ReturnType<typeof getToolRegistry>,
): string[] {
  return Array.from(
    new Set(
      tools
        .filter((tool) => usedToolNames.has(tool.name))
        .filter((tool) => tool.name !== TOOL_SEARCH_TOOL_NAME)
        .map((tool) => tool.registryKey)
        .filter((key): key is string => typeof key === 'string' && key.length > 0)
        .filter((key) => toolRegistry.hasKey(key))
        .filter((key) => !isBuiltInMemoryToolKey(key))
    )
  )
}

function persistStickyUsedTools(
  db: ReturnType<typeof getDb>,
  conversationId: string,
  executionConfig: ConversationExecutionConfig,
  tools: RegistryAwareToolDefinition[],
  usedToolNames: Set<string>,
  toolRegistry: ReturnType<typeof getToolRegistry>,
): void {
  const stickyTools = usedToolKeysFromNames(tools, usedToolNames, toolRegistry)
  if (!stickyTools.length) return

  // Kept apart from allowedTools, so the chat never presents them as the user's own selection.
  const known = executionConfig.autoSelectedTools ?? []
  const added = stickyTools.filter((key) => !executionConfig.allowedTools.includes(key) && !known.includes(key))
  if (!added.length) return

  db.prepare('UPDATE conversations SET execution_config_json = ? WHERE id = ?').run(
    JSON.stringify({ ...executionConfig, autoSelectedTools: [...known, ...added] }),
    conversationId
  )
}

function clearPendingHITLForConversation(conversationId: string): void {
  getEventBus().emit('hitl:clear-conversation', { conversationId })
}

export async function registerChatRoutes(app: FastifyInstance, broadcast: BroadcastFn): Promise<void> {
  const gateway = getGateway()

  app.get<{ Params: { id: string }; Querystring: { after?: string; limit?: string; types?: string } }>('/conversations/:id/events', async (req, reply) => {
    const db = getDb()
    if (!db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(req.params.id)) {
      return reply.status(404).send({ error: 'Conversation not found' })
    }
    const after = Number(req.query.after ?? 0)
    const limit = Number(req.query.limit ?? 1000)
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 5000) {
      return reply.status(400).send({ error: 'Invalid event cursor or limit' })
    }
    // Callers that only rebuild tool steps skip the high-volume streaming events.
    const types = req.query.types?.split(',').map((type) => type.trim()).filter(Boolean)
    if (types && (types.length > 32 || types.some((type) => !/^[a-z-]+$/.test(type)))) {
      return reply.status(400).send({ error: 'Invalid event types' })
    }
    const latestSequence = (db.prepare('SELECT MAX(sequence) AS sequence FROM chat_events WHERE conversation_id = ?').get(req.params.id) as { sequence: number | null }).sequence ?? 0
    return { events: listChatEvents(db, req.params.id, after, limit, types), latestSequence }
  })

  // GET /api/chat/run-settings — chat behavior shared by every client, channel, and scheduled run
  app.get('/run-settings', async () => {
    return readChatRunSettings()
  })

  // PUT /api/chat/run-settings — update some or all chat run settings
  app.put<{ Body: Partial<ChatRunSettings> }>('/run-settings', async (req, reply) => {
    if (!req.body || typeof req.body !== 'object') {
      return reply.status(400).send({ error: 'Expected a settings object' })
    }
    return { settings: saveChatRunSettings(req.body), saved: true }
  })

  async function executeSend(conversationId: string, request: QueuedExecutionRequest): Promise<boolean> {
    const finish = beginChatQueueTurn(conversationId)
    let completed = false
    try {
      completed = await executeSendTurn(conversationId, request)
      return completed
    } finally {
      finish(completed)
    }
  }

  async function executeSendTurn(conversationId: string, request: QueuedExecutionRequest): Promise<boolean> {
    const initialConversation = getDb().prepare('SELECT agent_id FROM conversations WHERE id = ?')
      .get(conversationId) as { agent_id: string | null } | undefined
    // A send that lands after its chat was deleted (such as a discarded
    // incognito chat) has nothing to run in and nothing that could stop it.
    if (!initialConversation) return false
    const initialAgentId = initialConversation?.agent_id || null
    const initialAgent = initialAgentId ? getAgent(initialAgentId) : null
    const abortController = new AbortController()
    const streamId = request.messageId && /^[A-Za-z0-9_-]{6,36}$/.test(request.messageId)
      ? request.messageId : nanoid()
    const executionId = streamId
    const executionBroadcast: BroadcastFn = (event, data) => {
      const payload = data && typeof data === 'object'
        ? { ...(data as Record<string, unknown>), executionId }
        : data
      const type = event === 'chat:event' ? (data as ChatEventDraft).payload.type : null
      const terminalEvent = event.endsWith('-end') || event.endsWith('-error') || type === 'stream-end' || type === 'stream-error'
      // After Stop, live progress is muted, but saved transcript rows (such as
      // the stopped partial reply) must still reach clients with their real IDs.
      const savedTranscriptItem = type === 'transcript-item'
      if (abortController.signal.aborted && !terminalEvent && !savedTranscriptItem) return
      broadcast(event, payload)
    }
    const emitChat = (payload: ChatEventPayload) => publishChatEvent(executionBroadcast, { conversationId, executionId, payload })

    // Registration precedes all async preflight work. A Stop that arrives before
    // this request is handled is applied here through the client execution ID.
    registerActiveExecution({
      id: executionId,
      origin: 'chat',
      conversationId,
      agentId: initialAgentId,
      model: request.run.model || initialAgent?.model || null,
      startedAt: Date.now(),
    }, abortController)

    const acquiredAttachments: object[] = []
    const outcome = await withConversationLock(conversationId, async () => {
      abortController.signal.throwIfAborted()
      const { content, messageId: providedMsgId, imageDataUrls, audioDataUrls, files } = request
      const normalizedContent = content.trim() || (audioDataUrls?.length ? 'Transcribe the attached audio.' : content)
      // Browser-facing media URLs are relative API routes. Resolve them for
      // providers as a defensive fallback (edits normally use the dedicated
      // attachment-resolution endpoint before truncating the old message).
      const providerImageDataUrls = imageDataUrls?.map((url) => mediaFileUrlToDataUrl(url) || url)
      const providerAudioDataUrls = audioDataUrls?.map((url) => mediaFileUrlToDataUrl(url) || url)
      const run = request.run
      const {
        model,
        providerOverride,
        allowedTools,
        systemPrompt,
        subAgents: reqSubAgents,
        memoryFolderIds: reqMemoryFolderIds,
        thinkingEnabled: reqThinkingEnabled,
        reasoningEffort: reqReasoningEffort,
        autoToolRouting: reqAutoToolRouting,
        autoMemory: reqAutoMemory,
        autoRouterProviderId: reqAutoRouterProviderId,
        autoRouterModel: reqAutoRouterModel,
        changedSettings: reqChangedSettings,
        mediaGeneration: reqMediaGeneration,
      } = run
      cancelPostActions(conversationId)
      clearQuickResponses(conversationId, broadcast)
      const db = getDb()
      const inlineAttachmentTextLimit = await resolveInlineAttachmentTextLimit({
        gateway,
        baseProviderId: initialAgent?.providerId,
        baseModel: initialAgent?.model,
        providerOverride,
        modelOverride: model,
        maxContextTokens: initialAgent?.maxContextTokens && initialAgent.maxContextTokens > 0 ? initialAgent.maxContextTokens : null,
      })
      const toolRegistry = getToolRegistry()

      // Store inline images and audio as conversation media; the data URLs still go to the model this turn.
      const storedImageUrls = await storeInputMedia('image', providerImageDataUrls, conversationId, abortController.signal)
      const storedAudioUrls = await storeInputMedia('audio', providerAudioDataUrls, conversationId, abortController.signal)

      const stagedIds = files?.flatMap(file => file.stagedId ? [file.stagedId] : []) || []
      const preprocessedAttachments = request.stagedFileAttachments || takeStagedChatAttachments(conversationId, stagedIds)
      const reusedAttachments = request.stagedFileAttachments ? [] : (await Promise.all(
        (files || []).flatMap(file => file.existingAttachmentId ? [reuseConversationAttachment(conversationId, file.existingAttachmentId)] : []),
      )).filter((file): file is NonNullable<typeof file> => Boolean(file))
      acquiredAttachments.push(...reusedAttachments)
      const unstagedFiles = files?.filter(file => !file.stagedId && !file.existingAttachmentId && typeof file.content === 'string')
        .map(file => ({ name: file.name, content: file.content! })) || []
      const storedFileAttachments = request.stagedFileAttachments
        ? request.stagedFileAttachments
        : [...preprocessedAttachments, ...reusedAttachments, ...(unstagedFiles.length ? await materializeFileAttachments(unstagedFiles, conversationId) : [])]
      acquiredAttachments.push(...storedFileAttachments)
      assignAttachmentSessionRefs(db, conversationId, storedFileAttachments)
      abortController.signal.throwIfAborted()

      // Stored URLs give each item its attachment_export handle; they line up with the provider data URLs.
      const userContent = userTurnContent({
        text: normalizedContent,
        images: providerImageDataUrls?.map((dataUrl, index) => ({ dataUrl, storedUrl: storedImageUrls[index] })),
        audio: providerAudioDataUrls?.map((dataUrl, index) => ({ dataUrl, storedUrl: storedAudioUrls[index] })),
        files: storedFileAttachments,
        inlineTextLimit: inlineAttachmentTextLimit,
      })

      // The sender merges the published message into its optimistic one, hydrating
      // durable file links; other connected clients receive it as a new message.
      const { createdAt: now } = persistUserTurn(db, executionBroadcast, {
        conversationId,
        memoryFolderIds: reqMemoryFolderIds,
        id: providedMsgId && /^[A-Za-z0-9_-]{6,36}$/.test(providedMsgId) ? providedMsgId : undefined,
        content: normalizedContent,
        images: storedImageUrls,
        audio: storedAudioUrls,
        files: storedFileAttachments,
        executionId,
        alsoInTransaction: (messageId) => {
          commitStagedChatAttachments(conversationId, stagedIds)
          if (request.fromQueue) markQueuedMessagePromoted(conversationId, messageId)
        },
      })

      // Name new chats and forks from their first new user message without
      // waiting for planning or the assistant response to finish.
      if (shouldGenerateConversationTitle(db, conversationId)) {
        if (getChatRunSettings(db).generateTitle) {
          void generateTitle({
            conversationId,
            userMessage: normalizedContent,
            assistantResponse: '',
            broadcast,
            providerId: providerOverride || initialAgent?.providerId,
            model: model || initialAgent?.model,
          })
        } else {
          const fallback = buildFallbackTitle(normalizedContent)
          if (fallback) {
            db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?').run(fallback, Date.now(), conversationId)
            emitChat({ type: 'title-updated', title: fallback })
          }
        }
      }

      // The conversation's agent (null for Cyno) answers; its settings apply unless the chat overrides them.
      const convRow = db.prepare('SELECT agent_id, execution_config_json FROM conversations WHERE id = ?').get(conversationId) as { agent_id: string | null; execution_config_json: string } | undefined
      const agentId: string | null = convRow?.agent_id || null
      const history = buildConversationHistory({
        db,
        conversationId,
        mainAgentId: agentId,
        inlineAttachmentTextLimit,
      })
      const { filteredRows } = history
      let messages: ChatMessage[] = history.messages

      // Replace last user message with multimodal version if images/files/audio present
      if (providerImageDataUrls?.length || providerAudioDataUrls?.length || storedFileAttachments.length) {
        messages[messages.length - 1] = {
          ...messages[messages.length - 1],
          content: userContent
        }
      }

      // A follow-up to an image-producing assistant turn is an image edit by
      // default. Supply that generated image to the model as the base without
      // duplicating it as a visible/user-owned attachment in conversation data.
      messages = attachPreviousGeneratedImageToActiveUser(filteredRows, messages)

      const resolvedAgent = agentId ? getAgent(agentId) : null
      const savedConfig = JSON.parse(convRow?.execution_config_json || '{}') as Partial<ConversationExecutionConfig>
      // The chat's session settings take precedence over the agent's; a Cyno chat sends all of them.
      const settings = resolveRunSettings(resolvedAgent, {
        providerId: providerOverride,
        model,
        allowedTools,
        systemPrompt,
        subAgents: reqSubAgents,
        memoryFolderIds: reqMemoryFolderIds ?? savedConfig.memoryFolderIds
          ?? defaultMemorySelection(agentId, getProjectForConversation(conversationId)?.memoryFolderId),
        thinkingEnabled: reqThinkingEnabled,
        reasoningEffort: reqReasoningEffort,
        autoToolRouting: typeof reqAutoToolRouting === 'boolean' ? reqAutoToolRouting : undefined,
        autoMemory: reqAutoMemory,
        autoRouterProviderId: reqAutoRouterProviderId,
        autoRouterModel: reqAutoRouterModel,
        autoSelectedTools: savedConfig.autoSelectedTools,
        changedSettings: parseChangedSettings(reqChangedSettings ?? savedConfig.changedSettings),
      }, toolRegistry)

      const usedToolNames = new Set<string>()
      let attemptedVideoOutput = false
      const outcome = await runConversationTurn({
        conversationId,
        streamId,
        broadcast: executionBroadcast,
        signal: abortController.signal,
        gateway,
        toolRegistry,
        settings,
        agentId,
        messages,
        userText: normalizedContent,
        startedAt: now,
        history,
        usedToolNames,
        steerable: true,
        onPlanned: (planned) => updateActiveExecution(executionId, { model: planned.responseModel, planningRunId: planned.planningRunId }),
        describeError: (error) => attemptedVideoOutput ? `Video generation failed: ${error.message}` : error.message,
        prepare: async (planned, plannedMessages) => {
          let turnMessages = plannedMessages
          const { tools, responseProvider, responseModel } = planned
          const responseSupportsToolCalls = await gateway.modelSupportsToolCalls(responseModel, responseProvider)
          abortController.signal.throwIfAborted()
          // Large attachments and saved outputs are read by ref, even by an agent without other tools.
          if (responseSupportsToolCalls && listSessionContent(conversationId).length) {
            tools.push(...makeSessionContentTools(conversationId).filter((tool) => !tools.some((existing) => existing.name === tool.name)))
          }
          const recentImagesHint = buildRecentImageFilesHint(filteredRows)
          if (recentImagesHint) {
            turnMessages = insertTurnLocalContext(turnMessages, [{
              role: 'user', content: recentImagesHint, metadata: { contextKind: 'recent-generated-images' },
            }])
          }

          const mediaOutput = await resolveMediaOutput(gateway, responseModel, responseProvider)
          abortController.signal.throwIfAborted()
          if (!mediaOutput) return turnMessages

          // Media models answer in one request, outside the agent loop.
          if (mediaOutput === 'transcription' && !providerAudioDataUrls?.length) {
            throw new Error('Transcription models require an attached audio file.')
          }
          attemptedVideoOutput = mediaOutput === 'video'
          emitChat({ type: 'stream-start', streamId, scope: 'main', agentId: agentId || undefined,
            agentName: planned.chatAgentName, agentIconUrl: planned.chatAgentIconUrl })
          if (mediaOutput === 'transcription') {
            emitChat({ type: 'content-delta', streamId, scope: 'main', block: { type: 'text', text: 'Transcribing audio...' } })
          } else {
            emitChat({ type: 'media-pending', streamId, scope: 'main', media: {
              kind: mediaOutput,
              aspectRatio: reqMediaGeneration?.aspect_ratio,
              count: mediaOutput === 'video' ? undefined : reqMediaGeneration?.n,
            } })
          }

          const activeUserContent = [...turnMessages].reverse().find((message) => message.role === 'user')?.content
          const activeUserImages = Array.isArray(activeUserContent)
            ? activeUserContent.flatMap((part) => part.type === 'image_url' ? [part.image_url.url] : [])
            : []
          const mediaInput = {
            gateway, conversationId, model: responseModel, providerId: responseProvider,
            prompt: normalizedContent, imageDataUrls: activeUserImages.length ? activeUserImages : providerImageDataUrls,
            audioDataUrls: providerAudioDataUrls, files: storedFileAttachments, mediaSettings: reqMediaGeneration,
            signal: abortController.signal,
          }
          const media = mediaOutput === 'video'
            ? await executeVideoModel(mediaInput)
            : mediaOutput === 'image' ? await executeImageModel(mediaInput) : await executeTranscriptionModel(mediaInput)
          abortController.signal.throwIfAborted()
          if (media.videos?.length) {
            emitChat({ type: 'media-added', streamId, scope: 'main', blocks: media.videos.map((url) => ({ type: 'video', mediaId: url, url })) })
          } else if (media.images?.length) {
            emitChat({ type: 'media-added', streamId, scope: 'main', blocks: media.images.map((url) => ({ type: 'image', mediaId: url, url })) })
          } else {
            emitChat({ type: 'content-delta', streamId, scope: 'main', block: { type: 'text', text: `\n\n${media.content}` } })
          }
          emitChat({ type: 'stream-end', streamId, scope: 'main', model: responseModel })
          abortController.signal.throwIfAborted()

          const assistant = persistAssistantTurn(db, executionBroadcast, {
            conversationId, streamId, content: media.content, videos: media.videos, images: media.images,
            generatedMedia: Boolean(media.videos?.length || media.images?.length), agentId,
            provider: responseProvider, model: responseModel, startedAt: now,
            promptTokens: media.promptTokens || null,
            completionTokens: media.completionTokens || null,
            contextTokens: media.contextTokens || null,
          })
          return { assistantId: assistant.id, content: media.content }
        },
      })

      // Tools the router picked and the agent used stay selected for the rest of the chat.
      if (reqAutoToolRouting === true && outcome.status !== 'cancelled' && outcome.planned) {
        const { planned } = outcome
        persistStickyUsedTools(db, conversationId, settings.persistedConfig(planned.responseModel, planned.responseProvider),
          planned.tools as RegistryAwareToolDefinition[], usedToolNames, toolRegistry)
      }
      if (outcome.status === 'cancelled') return { streamId }
      if (request.fromQueue) {
        await deliverQueuedChannelReply(conversationId, outcome.status === 'completed' ? outcome.reply.content : outcome.error)
      }
      if (outcome.status === 'failed') return { streamId }

      if (getChatRunSettings(db).generateQuickResponses) {
        void generateQuickResponses({
          conversationId,
          messageId: outcome.reply.assistantId,
          userMessage: normalizedContent,
          assistantResponse: outcome.reply.content,
          broadcast,
          providerId: outcome.planned.responseProvider,
          model: outcome.planned.responseModel,
        })
      }
      return { streamId, completed: true }
    }).catch((err: unknown) => {
      if ((err as Error).name === 'AbortError' || abortController.signal.aborted) {
        publishExecutionFailure({ conversationId, executionId }, 'Cancelled')
        emitChat({ type: 'stream-end', streamId, scope: 'main', cancelled: true })
        return { streamId }
      }
      throw err
    }).finally(() => {
      for (const attachment of acquiredAttachments) releaseAttachmentAsset(attachment)
      unregisterActiveExecution(executionId)
    }) // end withConversationLock
    return 'completed' in outcome && outcome.completed === true
  }

  configureChatQueue(executeSend, broadcast)

  // POST /api/chat/conversations/:id/send — send message + stream response
  app.post<{
    Params: { id: string }
    Body: ChatSendRequest
  }>('/conversations/:id/send', async (req) => {
    if (getPendingWait(req.params.id)) {
      await enqueueChatMessage(req.params.id, { ...req.body, delivery: 'next' })
      return { success: true }
    }
    await executeSend(req.params.id, req.body)
    return { success: true }
  })

  app.post<{ Params: { id: string }; Body: { name: string; content: string; clientId?: string } }>(
    '/conversations/:id/attachments/stage',
    async (req, reply) => {
      const staged = await stageChatAttachment(req.params.id, req.body)
      return reply.status(202).send({
        id: staged.id,
        conversationId: staged.conversationId,
        clientId: staged.clientId,
        name: staged.name,
        status: staged.status,
      })
    },
  )

  app.get<{ Params: { id: string } }>('/conversations/:id/attachments/stage', async (req) => {
    return listStagedChatAttachments(req.params.id).map((staged) => ({
      id: staged.id,
      conversationId: staged.conversationId,
      clientId: staged.clientId,
      name: staged.name,
      status: staged.status,
      error: staged.error,
    }))
  })

  app.delete<{ Params: { id: string; attachmentId: string } }>(
    '/conversations/:id/attachments/stage/:attachmentId',
    async (req) => {
      await releaseStagedChatAttachments(req.params.id, [req.params.attachmentId])
      return { success: true }
    },
  )

  app.delete<{ Params: { id: string } }>('/conversations/:id/attachments/stage', async (req) => {
    await discardStagedChatAttachments(req.params.id)
    return { success: true }
  })

  app.get<{ Params: { id: string } }>('/conversations/:id/queue', async (req) => {
    return getChatQueueState(req.params.id)
  })

  app.post<{ Params: { id: string }; Body: ChatQueueRequest }>('/conversations/:id/queue', async (req, reply) => {
    const item = await enqueueChatMessage(req.params.id, req.body)
    return reply.status(201).send(item)
  })

  app.put<{ Params: { id: string; queueId: string }; Body: ChatQueueRequest }>(
    '/conversations/:id/queue/:queueId',
    async (req, reply) => {
      const item = await replaceQueuedChatMessage(req.params.id, req.params.queueId, req.body)
      return item || reply.status(404).send({ error: 'Queued message not found' })
    },
  )

  app.delete<{ Params: { id: string; queueId: string } }>(
    '/conversations/:id/queue/:queueId',
    async (req, reply) => deleteQueuedChatMessage(req.params.id, req.params.queueId)
      ? { success: true }
      : reply.status(404).send({ error: 'Queued message not found' }),
  )

  app.delete<{ Params: { id: string; queueId: string; attachmentId: string } }>(
    '/conversations/:id/queue/:queueId/attachments/:attachmentId',
    async (req, reply) => deleteQueuedChatAttachment(req.params.id, req.params.queueId, req.params.attachmentId)
      ? { success: true }
      : reply.status(404).send({ error: 'Queued attachment not found' }),
  )

  app.post<{ Params: { id: string; queueId: string } }>(
    '/conversations/:id/queue/:queueId/steer',
    async (req, reply) => promoteQueuedMessageToSteering(req.params.id, req.params.queueId)
      ? { success: true }
      : reply.status(404).send({ error: 'Queued message not found' }),
  )

  // POST /api/chat/conversations/:id/compact — summarise the conversation now (the /compact command)
  app.post<{ Params: { id: string }; Body: { providerId?: string; model?: string } | undefined }>(
    '/conversations/:id/compact',
    async (req, reply) => {
      const conversationId = req.params.id
      const db = getDb()
      const conversation = db.prepare('SELECT agent_id FROM conversations WHERE id = ?')
        .get(conversationId) as { agent_id: string | null } | undefined
      if (!conversation) return reply.status(404).send({ error: 'Conversation not found.' })
      if (getExecutionIdsByConversation(conversationId).length) {
        return reply.status(409).send({ error: 'Wait for the current response to finish before compacting.' })
      }

      // The configured compaction model wins, as for automatic compaction;
      // otherwise summarise with the model this chat is using.
      const agent = conversation.agent_id ? getAgent(conversation.agent_id) : null
      const runSettings = getChatRunSettings(db)
      const sessionProviderId = req.body?.providerId || agent?.providerId || undefined
      const summarizer = configuredModel(gateway, runSettings.compactProviderId, runSettings.compactModel, sessionProviderId)
      const providerId = summarizer?.providerId ?? sessionProviderId
      const model = summarizer?.model || req.body?.model || agent?.model
        || (providerId ? gateway.getProvider(providerId)?.config.defaultModel : gateway.getLastUsedProvider().config.defaultModel)
      if (!model) return reply.status(400).send({ error: 'Choose a model before compacting.' })

      try {
        const inlineAttachmentTextLimit = await resolveInlineAttachmentTextLimit({
          gateway, providerOverride: providerId, modelOverride: model, maxContextTokens: null,
        })
        // Under the conversation lock, a message sent meanwhile waits and then
        // builds its context from the new summary.
        const result = await withConversationLock(conversationId, () => compactConversationNow({
          ...buildConversationHistory({
            db,
            conversationId,
            mainAgentId: conversation.agent_id,
            inlineAttachmentTextLimit,
          }),
          gateway,
          providerId,
          model,
          conversationId,
          db,
          broadcast,
        }))
        // The last measured context size predates the summary; the next turn measures it again.
        db.prepare('UPDATE conversations SET last_context_tokens = NULL WHERE id = ?').run(conversationId)
        return result
      } catch (err) {
        if (err instanceof NothingToCompactError) return reply.status(400).send({ error: err.message })
        return reply.status(502).send({ error: `Compaction failed: ${(err as Error).message}` })
      }
    },
  )

  app.post<{ Params: { id: string } }>('/conversations/:id/queue/run-next', async (req) => {
    getDb().prepare(`UPDATE queued_chat_messages SET status = 'pending' WHERE conversation_id = ?`).run(req.params.id)
    void runNextQueuedMessage(req.params.id)
    return { success: true }
  })

  // POST /api/chat/cancel — cancel an active stream / execution
  app.post<{ Body: { streamId?: string; conversationId?: string } }>('/cancel', async (req) => {
    const { streamId, conversationId } = req.body
    const executionIds = new Set<string>()
    if (streamId) {
      if (cancelExecution(streamId)) {
        executionIds.add(streamId)
      } else if (conversationId) {
        // The send may not have registered yet; it stops as soon as it does.
        cancelPendingExecution(streamId, conversationId)
        executionIds.add(streamId)
      }
    }
    // Every turn of the conversation, from the app, a channel or a schedule
    // (also after a reload, when the client no longer knows the stream).
    if (conversationId) {
      pauseChatQueue(conversationId)
      for (const executionId of getExecutionIdsByConversation(conversationId)) executionIds.add(executionId)
      clearPendingHITLForConversation(conversationId)
      cancelExecutionsByConversation(conversationId)
      cancelPostActions(conversationId)
    }
    return { success: true, executionIds: Array.from(executionIds) }
  })

  // ─── Active post-actions query ────────────────────────────

  app.get('/post-actions', async (req) => {
    const { conversationId } = req.query as { conversationId?: string }
    if (conversationId) {
      // Suggestions saved before the setting was turned off stay hidden.
      const quickResponses = getChatRunSettings().generateQuickResponses
        ? getQuickResponses(conversationId)
        : { messageId: null, suggestions: [] }
      return { actions: getActiveActions(conversationId), quickResponses }
    }
    return { actions: getAllActiveActions() }
  })

  // POST /api/chat/post-actions/cancel — cancel post-actions for a conversation
  app.post<{ Body: { conversationId: string } }>('/post-actions/cancel', async (req) => {
    const { conversationId } = req.body
    const cancelled = cancelPostActions(conversationId)
    return { success: cancelled }
  })
}
