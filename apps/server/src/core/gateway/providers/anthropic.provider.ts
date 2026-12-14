import Anthropic from '@anthropic-ai/sdk'
import {
  BaseLLMProvider,
  IncompleteModelResponseError,
  type LLMProviderConfig,
  type CompletionRequest,
  type CompletionResponse,
  type StreamChunk,
  type ChatMessage,
  type ContentPart,
  type ModelInfo,
  type ModelListItem,
  type ModelListType,
  type ReasoningReplayPart
} from './base.provider.js'
import { CLAUDE_THINKING_BUDGETS, claudeEffort, claudeModelTraits } from './claude-models.js'
import { assistantTurnParts, reasoningReplay, toolArgumentsObject } from './reasoning-replay.js'

interface AnthropicInputUsage {
  input_tokens: number
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}

/** Anthropic reports cached input separately; promptTokens counts the full input like other providers. */
function toCompletionUsage(usage: AnthropicInputUsage, outputTokens: number): CompletionResponse['usage'] {
  const cacheReadTokens = usage.cache_read_input_tokens ?? undefined
  const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0
  const promptTokens = usage.input_tokens + (cacheReadTokens ?? 0) + cacheWriteTokens
  return {
    promptTokens,
    completionTokens: outputTokens,
    totalTokens: promptTokens + outputTokens,
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
  }
}

/** Lets a request say what happens to replayed thinking whose conversation changed since. */
const THINKING_BINDING_BETA = 'thinking-binding-controls-2026-08-01'
/**
 * Output caps for requests that set none. The SDK refuses non-streaming
 * requests that could run over ten minutes, so those get a lower one.
 */
const DEFAULT_STREAM_MAX_TOKENS = 32_000
const DEFAULT_MAX_TOKENS = 16_000
const UNKNOWN_MODEL_MAX_TOKENS = 4_096
/** The API's smallest thinking budget, and the room always left for the answer after one. */
const MIN_THINKING_BUDGET = 1_024
/** Added to the cap when thinking cannot be switched off, so a short answer is not spent on it. */
const FORCED_THINKING_RESERVE = 4_096

const EPHEMERAL_CACHE: Anthropic.CacheControlEphemeral = { type: 'ephemeral' }

/**
 * Anthropic caches only at explicit breakpoints. Mark the end of the system
 * prompt (which covers the tools too) and the last message the next request
 * repeats, so tool rounds and the next turn reuse the earlier prefix.
 */
function applyPromptCacheBreakpoints(params: Anthropic.MessageCreateParams, stableEnd: number): void {
  if (typeof params.system === 'string' && params.system) {
    params.system = [{ type: 'text', text: params.system, cache_control: EPHEMERAL_CACHE }]
  } else if (params.tools?.length) {
    const last = params.tools.length - 1
    params.tools[last] = { ...params.tools[last], cache_control: EPHEMERAL_CACHE }
  }
  if (stableEnd >= 0) params.messages[stableEnd] = withCacheBreakpoint(params.messages[stableEnd])
}

function withCacheBreakpoint(message: Anthropic.MessageParam): Anthropic.MessageParam {
  const blocks: Anthropic.ContentBlockParam[] = typeof message.content === 'string'
    ? (message.content ? [{ type: 'text', text: message.content }] : [])
    : message.content
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]
    if (block.type === 'thinking' || block.type === 'redacted_thinking') continue
    if (block.type === 'text' && !block.text) continue
    const content = [...blocks]
    content[i] = { ...block, cache_control: EPHEMERAL_CACHE }
    return { ...message, content }
  }
  return message
}

export class AnthropicProvider extends BaseLLMProvider {
  readonly config: LLMProviderConfig
  private client: Anthropic
  private static readonly defaultBaseUrl = 'https://api.anthropic.com'

  constructor(config: LLMProviderConfig) {
    super()
    this.config = { ...config, baseUrl: AnthropicProvider.defaultBaseUrl }
    this.client = new Anthropic({
      apiKey: config.apiKey || 'not-set',
      baseURL: AnthropicProvider.defaultBaseUrl
    })
  }

  private formatMessages(
    messages: ChatMessage[],
    replayTarget: { provider: string; model: string } | null
  ): { system?: string; messages: Anthropic.MessageParam[]; stableEnd: number } {
    let system: string | undefined
    const formatted: Anthropic.MessageParam[] = []
    // Index of the last message before notes that only this request carries.
    let stableEnd: number | undefined

    for (const msg of messages) {
      if (msg.metadata?.ephemeral) stableEnd ??= formatted.length - 1
      if (msg.role === 'system') {
        system = typeof msg.content === 'string' ? msg.content : this.getTextContent(msg.content)
        continue
      }

      if (msg.role === 'tool') {
        const toolResultContent: Anthropic.ToolResultBlockParam['content'] = typeof msg.content === 'string'
          ? msg.content
          : (() => {
            const parts: Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam> = []
            for (const part of msg.content as ContentPart[]) {
              if (part.type === 'text') {
                parts.push({ type: 'text', text: part.text })
              } else if (part.type === 'image_url') {
                const url = part.image_url.url
                if (url.startsWith('data:')) {
                  const match = url.match(/^data:(image\/[^;]+);base64,(.+)$/)
                  if (match) {
                    parts.push({
                      type: 'image',
                      source: {
                        type: 'base64',
                        media_type: match[1] as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
                        data: match[2]
                      }
                    })
                  }
                } else {
                  parts.push({ type: 'image', source: { type: 'url', url } })
                }
              }
            }
            return parts.length ? parts : this.getTextContent(msg.content)
          })()
        const result: Anthropic.ToolResultBlockParam = {
          type: 'tool_result',
          tool_use_id: msg.toolCallId || '',
          content: toolResultContent
        }
        // The results of one round of parallel calls belong in one message.
        const previous = formatted.at(-1)
        if (previous?.role === 'user' && Array.isArray(previous.content) && previous.content[0]?.type === 'tool_result') {
          previous.content.push(result)
        } else {
          formatted.push({ role: 'user', content: [result] })
        }
        continue
      }

      if (msg.role === 'assistant' && (msg.toolCalls?.length || msg.reasoning)) {
        const content = assistantTurnParts(msg, replayTarget).map((part): Anthropic.ContentBlockParam => {
          if (part.type === 'reasoning') return part.value as Anthropic.ThinkingBlockParam | Anthropic.RedactedThinkingBlockParam
          if (part.type === 'text') return { type: 'text', text: part.text }
          return {
            type: 'tool_use',
            id: part.call.id,
            name: part.call.function.name,
            input: toolArgumentsObject(part.call.function.arguments)
          }
        })
        if (content.length) formatted.push({ role: 'assistant', content })
        continue
      }

      if (typeof msg.content === 'string') {
        formatted.push({
          role: msg.role as 'user' | 'assistant',
          content: msg.content
        })
      } else {
        const parts: Anthropic.ContentBlockParam[] = (msg.content as ContentPart[]).map(
          (part) => {
            if (part.type === 'text') {
              return { type: 'text' as const, text: part.text }
            }
            if (part.type === 'audio_url') {
              return { type: 'text' as const, text: '[Audio file attached — audio input is not supported by this provider]' }
            }
            // Convert image URL to base64 source for Anthropic
            const url = part.image_url.url
            if (url.startsWith('data:')) {
              const match = url.match(/^data:(image\/[^;]+);base64,(.+)$/)
              if (match) {
                return {
                  type: 'image' as const,
                  source: {
                    type: 'base64' as const,
                    media_type: match[1] as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
                    data: match[2]
                  }
                }
              }
            }
            return {
              type: 'image' as const,
              source: {
                type: 'url' as const,
                url
              }
            }
          }
        )
        formatted.push({
          role: msg.role as 'user',
          content: parts
        })
      }
    }

    return { system, messages: formatted, stableEnd: stableEnd ?? formatted.length - 1 }
  }

  private assertCompleteStopReason(reason: Anthropic.Messages.StopReason | null, details?: unknown): void {
    if (reason === 'end_turn' || reason === 'tool_use' || reason === 'stop_sequence') return
    const explanation = (details as { explanation?: unknown } | null | undefined)?.explanation
    throw new IncompleteModelResponseError(
      reason || 'missing_stop_reason',
      reason === 'refusal' ? (typeof explanation === 'string' && explanation) || 'Claude declined this request.' : undefined,
    )
  }

  /** The request both call styles share, with its thinking, effort and tool choice in the form the model accepts. */
  private buildRequest(
    request: CompletionRequest,
    defaultMaxTokens: number,
  ): { params: Anthropic.MessageCreateParamsNonStreaming; options: Anthropic.RequestOptions; model: string } {
    const model = request.model || this.config.defaultModel
    const traits = claudeModelTraits(model)
    const thinkingWanted = request.thinkingEnabled !== false
    let maxTokens = request.maxTokens || (traits.thinking === 'none' ? UNKNOWN_MODEL_MAX_TOKENS : defaultMaxTokens)
    let effort = thinkingWanted ? claudeEffort(request.reasoningEffort ?? 'medium', traits) : undefined
    let thinking: Record<string, unknown> | undefined

    if (traits.thinking === 'adaptive') {
      if (thinkingWanted || traits.off === 'never') {
        thinking = {
          type: 'adaptive',
          // Models since 4.7 (which also take no temperature) leave the text empty unless asked for the summary.
          ...(traits.acceptsTemperature ? {} : { display: 'summarized' }),
          // Trimming, newly loaded tools and round notes change the conversation
          // around older thinking. Drop what no longer fits instead of failing.
          ...(traits.bindsThinking ? { block_binding: { prefix_mismatch_behavior: 'drop_block' } } : {}),
        }
        if (!thinkingWanted) {
          effort = 'low'
          maxTokens += FORCED_THINKING_RESERVE
        }
      } else {
        // Without an effort the model uses its default, which is never above the
        // 'high' that switching thinking off allows.
        thinking = { type: traits.off }
      }
    } else if (traits.thinking === 'budget' && thinkingWanted) {
      const budget = Math.min(CLAUDE_THINKING_BUDGETS[request.reasoningEffort ?? 'medium'], maxTokens - MIN_THINKING_BUDGET)
      if (budget >= MIN_THINKING_BUDGET) thinking = { type: 'enabled', budget_tokens: budget }
    }
    const thinks = thinking?.type === 'adaptive' || thinking?.type === 'enabled'

    const { system, messages, stableEnd } = this.formatMessages(
      request.messages, thinks ? { provider: this.config.id, model } : null)
    const params: Anthropic.MessageCreateParamsNonStreaming = { model, messages, max_tokens: maxTokens }
    if (request.temperature != null && traits.acceptsTemperature && !thinks) params.temperature = request.temperature
    if (system) params.system = system
    if (request.tools?.length) params.tools = this.formatTools(request.tools)
    if (thinking) params.thinking = thinking as unknown as Anthropic.ThinkingConfigParam
    if (effort && traits.effortAboveHigh) params.output_config = { effort: effort as Anthropic.OutputConfig['effort'] }

    if (request.toolChoice?.type === 'none') {
      if (params.tools) params.tool_choice = { type: 'none' }
    } else if (request.toolChoice) {
      if (traits.forcedToolChoice && !thinks) {
        params.tool_choice = { type: 'tool', name: request.toolChoice.name }
      } else {
        // A tool cannot be forced here, so ask for it.
        params.tool_choice = { type: 'auto' }
        const instruction = `Respond only by calling the \`${request.toolChoice.name}\` tool.`
        params.system = system ? `${system}\n\n${instruction}` : instruction
      }
    }
    applyPromptCacheBreakpoints(params, stableEnd)

    const binds = thinking?.type === 'adaptive' && traits.bindsThinking
    return {
      params,
      model,
      options: {
        signal: request.signal,
        ...(binds ? { headers: { 'anthropic-beta': THINKING_BINDING_BETA } } : {}),
      },
    }
  }

  private formatTools(
    tools: import('./base.provider.js').ToolDefinition[]
  ): Anthropic.Tool[] {
    return tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters as Anthropic.Tool.InputSchema
    }))
  }

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    const start = Date.now()
    const { params, options } = this.buildRequest(request, DEFAULT_MAX_TOKENS)
    const response = await this.client.messages.create(params, options)
    this.assertCompleteStopReason(response.stop_reason, (response as { stop_details?: unknown }).stop_details)

    let content = ''
    let thinking = ''
    const toolCalls: CompletionResponse['toolCalls'] = []
    for (const block of response.content) {
      if (block.type === 'text') {
        content += block.text
      } else if (block.type === 'thinking') {
        thinking += (block as unknown as { thinking: string }).thinking
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          type: 'function',
          function: {
            name: block.name,
            arguments: JSON.stringify(block.input ?? {})
          }
        })
      }
    }

    return {
      id: response.id,
      content,
      thinking: thinking || undefined,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      usage: toCompletionUsage(response.usage, response.usage.output_tokens),
      model: response.model,
      provider: this.config.id,
      latencyMs: Date.now() - start
    }
  }

  async *streamComplete(
    request: CompletionRequest
  ): AsyncIterable<StreamChunk> {
    const { params, options, model } = this.buildRequest(request, DEFAULT_STREAM_MAX_TOKENS)
    const stream = this.client.messages.stream(params, options)
    const toolCallBuffers = new Map<
      string,
      { id: string; name: string; args: string }
    >()

    let inputUsage: AnthropicInputUsage = { input_tokens: 0 }
    let outputTokens = 0
    let stopReason: Anthropic.Messages.StopReason | null = null
    let stopDetails: unknown
    const replay: ReasoningReplayPart[] = []

    for await (const event of stream) {
      if (event.type === 'message_start') {
        inputUsage = event.message.usage
      }

      if (event.type === 'content_block_start') {
        const block = event.content_block
        if (block.type === 'tool_use') {
          toolCallBuffers.set(block.id, { id: block.id, name: block.name, args: '' })
          replay.push({ type: 'tool_call', id: block.id })
        } else if (block.type === 'text') {
          replay.push({ type: 'text', length: 0 })
        } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
          replay.push({ type: 'reasoning', value: { ...block } })
        }
      }

      if (event.type === 'content_block_delta') {
        const current = replay.at(-1)
        if (event.delta.type === 'text_delta') {
          if (current?.type === 'text') current.length += event.delta.text.length
          yield { content: event.delta.text, done: false }
        } else if (event.delta.type === 'thinking_delta') {
          if (current?.type === 'reasoning') (current.value as { thinking: string }).thinking += event.delta.thinking
          yield { thinking: event.delta.thinking, done: false }
        } else if (event.delta.type === 'signature_delta') {
          if (current?.type === 'reasoning') (current.value as { signature: string }).signature = event.delta.signature
        } else if (event.delta.type === 'input_json_delta') {
          // Find the current tool call being built
          const lastKey = Array.from(toolCallBuffers.keys()).pop()
          if (lastKey) {
            toolCallBuffers.get(lastKey)!.args += event.delta.partial_json
          }
        }
      }

      if (event.type === 'message_delta') {
        outputTokens = event.usage.output_tokens
        stopReason = event.delta.stop_reason
        stopDetails = (event.delta as { stop_details?: unknown }).stop_details
      }

      if (event.type === 'message_stop') {
        // Report the usage first: a reply cut off at a limit was still paid for.
        yield { usage: toCompletionUsage(inputUsage, outputTokens), done: false }
        this.assertCompleteStopReason(stopReason, stopDetails)
        const toolCalls =
          toolCallBuffers.size > 0
            ? Array.from(toolCallBuffers.values()).map((buf) => ({
              id: buf.id,
              type: 'function' as const,
              function: { name: buf.name, arguments: buf.args || '{}' }
            }))
            : undefined

        yield {
          done: true,
          toolCalls,
          reasoning: reasoningReplay(this.config.id, model, replay)
        }
      }
    }
  }

  async listModels(type?: ModelListType): Promise<string[]> {
    return (await this.listModelItems(type)).map((model) => model.id)
  }

  async listModelItems(type?: ModelListType): Promise<ModelListItem[]> {
    if (type === 'video' || type === 'image' || type === 'embedding') return []
    try {
      const models: ModelListItem[] = []
      for await (const model of this.client.models.list()) models.push({ id: model.id, name: model.display_name })
      return models.sort((a, b) => a.id.localeCompare(b.id))
    } catch {
      // Fallback to known models if API doesn't support listing
      return [
        'claude-fable-5-2',
        'claude-haiku-5-5',
        'claude-opus-5-5',
        'claude-sonnet-5-5'
      ].map((id) => ({ id }))
    }
  }

  async testConnection(): Promise<boolean> {
    try {
      await this.client.messages.create({
        model: this.config.defaultModel,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'hi' }]
      })
      return true
    } catch {
      return false
    }
  }

  async getModelInfo(modelId: string): Promise<ModelInfo> {
    try {
      const model = await this.client.models.retrieve(modelId)
      // Returned by the API but not typed by this SDK version.
      const limit = (model as unknown as Record<string, unknown>).max_input_tokens
      if (typeof limit === 'number') return { id: modelId, contextLength: limit }
    } catch { /* ignore */ }
    return { id: modelId }
  }
}
