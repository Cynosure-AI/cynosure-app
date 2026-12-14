import OpenAI from 'openai'
import {
  BaseLLMProvider,
  IncompleteModelResponseError,
  type LLMProviderConfig,
  type CompletionRequest,
  type CompletionResponse,
  type StreamChunk,
  type ChatMessage,
  type ContentPart,
  type ToolCall,
  type ReasoningReplayPart,
  type ModelInfo,
  type ModelListType,
  isEmbeddingModelId
} from './base.provider.js'
import { assistantTurnParts, reasoningReplay } from './reasoning-replay.js'
import { separateThinkTags, ThinkTagStream } from './think-tags.js'
import { ensurePricingLoaded, modelSupportsOutputModality } from '../../model-dev-fetcher.js'

interface ResponsesUsage {
  input_tokens: number
  output_tokens: number
  total_tokens: number
  input_tokens_details?: { cached_tokens?: number }
}

/** Responses API usage; input_tokens already includes cached tokens. */
function toCompletionUsage(usage: ResponsesUsage | undefined): CompletionResponse['usage'] {
  const cacheReadTokens = usage?.input_tokens_details?.cached_tokens ?? undefined
  return {
    promptTokens: usage?.input_tokens || 0,
    completionTokens: usage?.output_tokens || 0,
    totalTokens: usage?.total_tokens || 0,
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
  }
}

interface ResponsesOutputItem {
  type: string
  id?: string
  status?: string
  call_id?: string
  name?: string
  arguments?: string
  result?: string | null
  encrypted_content?: string | null
  content?: Array<{ type: string; text?: string }>
}

/** The order of a round's output, with its reasoning items kept as they came. */
function replayParts(items: ResponsesOutputItem[]): ReasoningReplayPart[] {
  return items.flatMap((item, index): ReasoningReplayPart[] => {
    if (item.type === 'function_call' && item.call_id) return [{ type: 'tool_call', id: item.call_id }]
    if (item.type === 'message') {
      const length = (item.content ?? []).reduce((sum, part) => sum + (part.type === 'output_text' ? part.text?.length ?? 0 : 0), 0)
      return length ? [{ type: 'text', length }] : []
    }
    // A reasoning item is only valid directly before the output it led to,
    // and other output (such as a generated image) is not sent back.
    const next = items[index + 1]?.type
    if (item.type === 'reasoning' && item.encrypted_content && (next === 'message' || next === 'function_call' || next === 'reasoning')) {
      // `status` is output-only; the API rejects it on input.
      const value = { ...item }
      delete value.status
      return [{ type: 'reasoning', value }]
    }
    return []
  })
}

export class OpenAIProvider extends BaseLLMProvider {
  readonly config: LLMProviderConfig
  protected client: OpenAI
  protected get defaultBaseUrl(): string { return 'https://api.openai.com/v1' }
  protected get allowsCustomBaseUrl(): boolean { return false }

  /** Map the common effort scale to values accepted by this provider. */
  protected normalizeReasoningEffort(
    effort: NonNullable<CompletionRequest['reasoningEffort']>,
    _model: string
  ): Exclude<NonNullable<CompletionRequest['reasoningEffort']>, 'max'> {
    // OpenAI's highest native value is xhigh.
    return effort === 'max' ? 'xhigh' : effort
  }

  constructor(config: LLMProviderConfig) {
    super()
    const baseUrl = this.allowsCustomBaseUrl
      ? config.baseUrl || this.defaultBaseUrl
      : this.defaultBaseUrl
    this.config = { ...config, baseUrl }
    this.client = new OpenAI({
      apiKey: config.apiKey || 'not-set',
      baseURL: baseUrl
    })
  }

  /**
   * Nothing is stored on the server, so reasoning comes back encrypted and is
   * sent again with the turn it belongs to. Only OpenAI and xAI document this.
   */
  private get replaysReasoning(): boolean {
    return this.config.type === 'openai' || this.config.type === 'grok'
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  Responses API
  // ═══════════════════════════════════════════════════════════════════════════

  /** Convert internal ChatMessage[] → Responses API input format */
  private formatMessagesForResponses(
    messages: ChatMessage[],
    replayTarget: { provider: string; model: string } | null
  ): { instructions: string | undefined; input: unknown[] } {
    let instructions: string | undefined
    const input: unknown[] = []

    for (const msg of messages) {
      if (msg.role === 'system') {
        instructions = typeof msg.content === 'string'
          ? msg.content
          : this.getTextContent(msg.content)
        continue
      }

      if (msg.role === 'tool') {
        input.push({
          type: 'function_call_output',
          call_id: msg.toolCallId || '',
          output: typeof msg.content === 'string'
            ? msg.content
            : this.getTextContent(msg.content)
        })
        // If the tool returned images, wrap them in a user message so the LLM can see them
        if (Array.isArray(msg.content)) {
          const imageParts = (msg.content as ContentPart[])
            .filter(p => p.type === 'image_url')
            .map(p => ({ type: 'input_image' as const, image_url: (p as { type: 'image_url'; image_url: { url: string } }).image_url.url }))
          if (imageParts.length) {
            input.push({
              role: 'user' as const,
              content: [
                { type: 'input_text' as const, text: 'Here is the visual output from the tool:' },
                ...imageParts
              ]
            })
          }
        }
        continue
      }

      if (msg.role === 'assistant' && (msg.toolCalls?.length || msg.reasoning)) {
        for (const part of assistantTurnParts(msg, replayTarget)) {
          if (part.type === 'reasoning') {
            input.push(part.value)
          } else if (part.type === 'text') {
            input.push({ role: 'assistant', content: part.text })
          } else {
            input.push({
              type: 'function_call',
              call_id: part.call.id,
              name: part.call.function.name,
              arguments: part.call.function.arguments
            })
          }
        }
        continue
      }

      // Regular user / assistant message
      if (typeof msg.content === 'string') {
        input.push({
          role: msg.role as 'user' | 'assistant',
          content: msg.content
        })
      } else {
        // Multimodal content
        const parts = (msg.content as ContentPart[]).map((part) => {
          if (part.type === 'text') {
            return { type: 'input_text' as const, text: part.text }
          }
          if (part.type === 'audio_url') {
            const url = part.audio_url.url
            const audioMatch = url.match(/^data:audio\/([^;]+);base64,(.+)$/)
            if (audioMatch) {
              return { type: 'input_audio' as const, input_audio: { data: audioMatch[2], format: audioMatch[1] } }
            }
            return { type: 'input_text' as const, text: `[Audio: ${url}]` }
          }
          return { type: 'input_image' as const, image_url: part.image_url.url }
        })
        input.push({ role: msg.role as 'user', content: parts })
      }
    }

    return { instructions, input }
  }

  private async supportsResponsesImageGeneration(model: string): Promise<boolean> {
    if (this.config.type !== 'openai') return false
    await ensurePricingLoaded().catch(() => { /* best-effort capability metadata */ })
    const supportsImageOutput = modelSupportsOutputModality(this.config.type, model, 'image')
    if (supportsImageOutput === true) return true

    const match = model.toLowerCase().match(/^gpt-(\d+(?:\.\d+)?)(?:-|$)/)
    if (!match) return false
    return Number(match[1]) >= 5
  }

  /**
   * OpenAI caches automatically, but only when a request reaches a server that
   * holds the prefix; the key keeps one conversation's requests together.
   * Compatible servers (xAI, LM Studio, Ollama) do not document the field.
   */
  private addPromptCacheKey(params: Record<string, unknown>, request: CompletionRequest): void {
    if (this.config.type === 'openai' && request.promptCacheKey) params.prompt_cache_key = request.promptCacheKey
  }

  /** Build the tools array for the Responses API (function tools + image_generation where supported) */
  private formatToolsForResponses(
    supportsImageGeneration: boolean,
    tools?: import('./base.provider.js').ToolDefinition[]
  ): unknown[] | undefined {
    const formatted: unknown[] = tools?.length
      ? tools.map((t) => ({
        type: 'function' as const,
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        strict: false
      }))
      : []

    if (supportsImageGeneration) {
      formatted.push({ type: 'image_generation' })
    }

    return formatted.length ? formatted : undefined
  }

  protected async completeViaResponses(request: CompletionRequest): Promise<CompletionResponse> {
    const start = Date.now()
    const model = request.model || this.config.defaultModel
    const replaysReasoning = this.replaysReasoning && request.thinkingEnabled === true
    const { instructions, input } = this.formatMessagesForResponses(
      request.messages, replaysReasoning ? { provider: this.config.id, model } : null)
    const supportsImageGeneration = await this.supportsResponsesImageGeneration(model)
    const params: Record<string, unknown> = {
      model,
      input,
      max_output_tokens: request.maxTokens,
      store: false,
      stream: false
    }
    this.addPromptCacheKey(params, request)
    if (request.temperature != null) params.temperature = request.temperature
    if (instructions) params.instructions = instructions
    const tools = this.formatToolsForResponses(supportsImageGeneration, request.tools)
    if (tools) params.tools = tools
    if (request.toolChoice) {
      params.tool_choice = request.toolChoice.type === 'none' ? 'none' : {
        type: 'function',
        name: request.toolChoice.name
      }
    }
    if (request.thinkingEnabled) {
      params.reasoning = {
        effort: this.normalizeReasoningEffort(request.reasoningEffort ?? 'medium', model),
        summary: 'auto'
      }
    }

    type ResponsesCreate = (
      requestParams: Record<string, unknown>,
      options: { signal?: AbortSignal }
    ) => Promise<{
      id: string
      status?: 'completed' | 'failed' | 'in_progress' | 'cancelled' | 'queued' | 'incomplete'
      output_text: string
      output: Array<{ type: string; call_id?: string; name?: string; arguments?: string; result?: string | null; id?: string }>
      model: string
      error?: { message?: string } | null
      incomplete_details?: { reason?: string } | null
      usage?: ResponsesUsage
    }>

    const response = await (this.client.responses.create as ResponsesCreate)(params, {
      signal: request.signal
    })

    if (response.status && response.status !== 'completed') {
      const reason = response.incomplete_details?.reason || response.status
      throw new IncompleteModelResponseError(reason, response.error?.message)
    }

    const content = response.output_text || ''
    const toolCalls: ToolCall[] = []
    const images: string[] = []

    for (const item of response.output) {
      if (item.type === 'function_call' && item.call_id) {
        toolCalls.push({
          id: item.call_id,
          type: 'function',
          function: {
            name: item.name || '',
            arguments: item.arguments || '{}'
          }
        })
      } else if (item.type === 'image_generation_call' && item.result) {
        images.push(`data:image/png;base64,${item.result}`)
      }
    }

    const { text, thinking } = separateThinkTags(content)

    return {
      id: response.id,
      content: text,
      thinking: thinking || undefined,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      images: images.length > 0 ? images : undefined,
      usage: toCompletionUsage(response.usage),
      model: response.model || request.model || this.config.defaultModel,
      provider: this.config.id,
      latencyMs: Date.now() - start
    }
  }

  protected async *streamCompleteViaResponses(request: CompletionRequest): AsyncIterable<StreamChunk> {
    const model = request.model || this.config.defaultModel
    const replaysReasoning = this.replaysReasoning && request.thinkingEnabled === true
    const { instructions, input } = this.formatMessagesForResponses(
      request.messages, replaysReasoning ? { provider: this.config.id, model } : null)
    const supportsImageGeneration = await this.supportsResponsesImageGeneration(model)
    const params: Record<string, unknown> = {
      model,
      input,
      max_output_tokens: request.maxTokens,
      store: false
    }
    this.addPromptCacheKey(params, request)
    if (request.temperature != null) params.temperature = request.temperature
    if (instructions) params.instructions = instructions
    const tools = this.formatToolsForResponses(supportsImageGeneration, request.tools)
    if (tools) params.tools = tools
    if (request.toolChoice) {
      params.tool_choice = request.toolChoice.type === 'none' ? 'none' : {
        type: 'function',
        name: request.toolChoice.name
      }
    }
    if (request.thinkingEnabled) {
      params.reasoning = {
        effort: this.normalizeReasoningEffort(request.reasoningEffort ?? 'medium', model),
        summary: 'auto'
      }
    }
    if (replaysReasoning) params.include = ['reasoning.encrypted_content']

    const stream = (this.client.responses as unknown as {
      stream(params: unknown, opts?: unknown): AsyncIterable<{
        type: string
        delta?: string
        item_id?: string
        item?: ResponsesOutputItem
        response?: {
          status?: 'completed' | 'failed' | 'in_progress' | 'cancelled' | 'queued' | 'incomplete'
          usage?: ResponsesUsage
          error?: { message?: string }
          incomplete_details?: { reason?: string } | null
        }
        error?: { message?: string }
        message?: string
      }>
    }).stream(params, { signal: request.signal })

    const completedToolCalls: ToolCall[] = []
    const outputItems: ResponsesOutputItem[] = []
    const thinkTags = new ThinkTagStream()

    for await (const event of stream) {
      switch (event.type) {
        case 'response.output_text.delta': {
          const { text, thinking } = thinkTags.push(event.delta || '')
          if (thinking) yield { thinking, done: false }
          if (text) yield { content: text, done: false }
          break
        }

        case 'response.reasoning_text.delta':
        case 'response.reasoning_summary_text.delta': {
          if (event.delta) yield { thinking: event.delta, done: false }
          break
        }

        case 'response.image_generation_call.in_progress': {
          yield { imagePending: true, done: false }
          break
        }

        case 'response.output_item.done': {
          const item = event.item
          if (!item) break
          outputItems.push(item)
          if (item.type === 'function_call' && item.call_id) {
            completedToolCalls.push({
              id: item.call_id,
              type: 'function',
              function: {
                name: item.name || '',
                arguments: item.arguments || '{}'
              }
            })
          } else if (item.type === 'image_generation_call' && item.result) {
            yield { images: [`data:image/png;base64,${item.result}`], done: false }
          }
          break
        }

        case 'response.completed': {
          const { text, thinking } = thinkTags.flush()
          if (thinking) yield { thinking, done: false }
          if (text) yield { content: text, done: false }

          const usage = event.response?.usage
          yield {
            done: true,
            toolCalls: completedToolCalls.length > 0 ? completedToolCalls : undefined,
            reasoning: replaysReasoning
              ? reasoningReplay(this.config.id, model, replayParts(outputItems))
              : undefined,
            usage: usage ? toCompletionUsage(usage) : undefined
          }
          break
        }

        case 'response.failed': {
          const errMsg = event.response?.error?.message || 'Response generation failed'
          throw new Error(errMsg)
        }

        case 'response.incomplete': {
          if (event.response?.usage) yield { usage: toCompletionUsage(event.response.usage), done: false }
          const reason = event.response?.incomplete_details?.reason || 'incomplete'
          throw new IncompleteModelResponseError(reason, event.response?.error?.message)
        }

        case 'error': {
          throw new Error(event.error?.message || event.message || 'Response stream failed')
        }
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  Public API
  // ═══════════════════════════════════════════════════════════════════════════

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    return this.completeViaResponses(request)
  }

  async *streamComplete(request: CompletionRequest): AsyncIterable<StreamChunk> {
    yield* this.streamCompleteViaResponses(request)
  }

  async listModels(_type?: ModelListType): Promise<string[]> {
    if (_type === 'video' || _type === 'image') return []
    const models = await this.client.models.list()
    const ids = models.data.map((m) => m.id).sort()
    return _type === 'embedding' ? ids.filter(isEmbeddingModelId) : ids
  }

  async testConnection(): Promise<boolean> {
    try {
      await this.client.models.list()
      return true
    } catch {
      return false
    }
  }

  /**
   * Retrieve model metadata from the OpenAI-compatible API.
   * Some providers (OpenAI, compatible APIs) may not expose context_length
   * in the model object — this is a best-effort attempt.
   */
  async getModelInfo(modelId: string): Promise<ModelInfo> {
    try {
      const model = await this.client.models.retrieve(modelId)
      // The OpenAI SDK doesn't type context_length, but some compatible
      // APIs (and OpenAI itself for newer models) include it.
      const raw = model as unknown as Record<string, unknown>
      const ctx = raw.context_length ?? raw.context_window
      return {
        id: modelId,
        contextLength: typeof ctx === 'number' ? ctx : undefined
      }
    } catch {
      return { id: modelId }
    }
  }
}
