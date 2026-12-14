import {
  FunctionCallingConfigMode,
  GoogleGenAI,
  ThinkingLevel,
  type FunctionCall,
  type GenerateContentConfig,
  type ThinkingConfig,
  type Content,
  type Part,
  type FunctionDeclaration
} from '@google/genai'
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
  type ToolDefinition,
  type ModelInfo,
  type ModelListItem,
  type ModelListType
} from './base.provider.js'
import { toolArgumentsObject } from './reasoning-replay.js'
import { ensurePricingLoaded, modelSupportsOutputModality } from '../../model-dev-fetcher.js'

/** Gemini usage; promptTokenCount already includes cachedContentTokenCount. */
function toCompletionUsage(usage: {
  promptTokenCount?: number
  candidatesTokenCount?: number
  thoughtsTokenCount?: number
  totalTokenCount?: number
  cachedContentTokenCount?: number
} | undefined): CompletionResponse['usage'] {
  const cacheReadTokens = usage?.cachedContentTokenCount ?? undefined
  return {
    promptTokens: usage?.promptTokenCount || 0,
    // Thinking is billed as output but counted beside the answer.
    completionTokens: (usage?.candidatesTokenCount || 0) + (usage?.thoughtsTokenCount || 0),
    totalTokens: usage?.totalTokenCount || 0,
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
  }
}

type Effort = NonNullable<CompletionRequest['reasoningEffort']>

/** Thinking budgets for Gemini 2.5, which takes a token count. Pro alone goes above 24,576. */
const THINKING_BUDGETS: Record<Effort, number> = {
  minimal: 1_024, low: 2_048, medium: 8_192, high: 16_384, xhigh: 24_576, max: 32_768,
}

/**
 * Thinking settings in the form the model takes; sending the wrong one is a
 * 400. Gemini 3 and later use a level, 2.5 a token budget, older models none.
 * Pro models cannot switch thinking off, so "off" asks for the least.
 */
export function geminiThinkingConfig(model: string, enabled: boolean, effort: Effort = 'medium'): ThinkingConfig | undefined {
  const match = /gemini-(\d+)(?:\.(\d+))?/.exec(model.toLowerCase())
  if (!match) return undefined
  const [major, minor] = [Number(match[1]), Number(match[2] ?? 0)]
  const pro = /(?:^|-)pro(?:-|$)/.test(model.toLowerCase())

  if (major >= 3) {
    if (!enabled) return { thinkingLevel: pro ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL }
    const level = effort === 'minimal' ? (pro ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL)
      : effort === 'low' ? ThinkingLevel.LOW
        // The first Gemini 3 Pro knows only low and high.
        : effort === 'medium' && !(pro && major === 3 && minor === 0) ? ThinkingLevel.MEDIUM
          : ThinkingLevel.HIGH
    return { thinkingLevel: level, includeThoughts: true }
  }
  if (major === 2 && minor >= 5) {
    if (!enabled) return { thinkingBudget: pro ? 128 : 0 }
    return { thinkingBudget: Math.min(THINKING_BUDGETS[effort], pro ? 32_768 : 24_576), includeThoughts: true }
  }
  return undefined
}

/** Marks call ids made up here for models that send none; Gemini never sees them. */
const LOCAL_CALL_ID = /^call_\d+_[a-z0-9]+$/

function toToolCall(call: FunctionCall, thoughtSignature: string | undefined): ToolCall {
  return {
    id: call.id || `call_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    type: 'function',
    function: { name: call.name || '', arguments: JSON.stringify(call.args ?? {}) },
    thoughtSignature: thoughtSignature || undefined
  }
}

/** The id Gemini gave a call, to repeat on the call and its result. */
function providerCallId(id: string | undefined): { id?: string } {
  return id && !LOCAL_CALL_ID.test(id) ? { id } : {}
}

export class GoogleProvider extends BaseLLMProvider {
  readonly config: LLMProviderConfig
  private client: GoogleGenAI

  constructor(config: LLMProviderConfig) {
    super()
    this.config = { ...config, baseUrl: '' }
    this.client = new GoogleGenAI({ apiKey: config.apiKey || 'not-set' })
  }

  private formatMessages(
    messages: ChatMessage[]
  ): { systemInstruction?: string; contents: Content[] } {
    let systemInstruction: string | undefined
    const contents: Content[] = []
    const toolNames = new Map<string, string>()

    for (const msg of messages) {
      if (msg.role === 'system') {
        systemInstruction = typeof msg.content === 'string'
          ? msg.content
          : this.getTextContent(msg.content)
        continue
      }

      if (msg.role === 'tool') {
        const toolParts: Part[] = [
          {
            functionResponse: {
              ...providerCallId(msg.toolCallId),
              name: toolNames.get(msg.toolCallId || '') || 'unknown',
              response: { result: typeof msg.content === 'string' ? msg.content : this.getTextContent(msg.content) }
            }
          }
        ]
        // Include images as inline data so Gemini can see them
        if (Array.isArray(msg.content)) {
          for (const part of msg.content as ContentPart[]) {
            if (part.type === 'image_url') {
              const url = part.image_url.url
              if (url.startsWith('data:')) {
                const match = url.match(/^data:(image\/[^;]+);base64,(.+)$/)
                if (match) {
                  toolParts.push({ inlineData: { mimeType: match[1], data: match[2] } })
                }
              }
            }
          }
        }
        // Parallel calls need all their results in one turn.
        const previous = contents.at(-1)
        if (previous?.role === 'user' && previous.parts?.[0]?.functionResponse) previous.parts.push(...toolParts)
        else contents.push({ role: 'user', parts: toolParts })
        continue
      }

      if (msg.role === 'assistant' && msg.toolCalls?.length) {
        const parts: Part[] = []
        const text = typeof msg.content === 'string' ? msg.content : this.getTextContent(msg.content)
        if (text) parts.push({ text })
        for (const tc of msg.toolCalls) {
          toolNames.set(tc.id, tc.function.name)
          const fcPart: Part = {
            functionCall: {
              ...providerCallId(tc.id),
              name: tc.function.name,
              args: toolArgumentsObject(tc.function.arguments)
            }
          }
          if (tc.thoughtSignature) {
            fcPart.thoughtSignature = tc.thoughtSignature
          }
          parts.push(fcPart)
        }
        contents.push({ role: 'model', parts })
        continue
      }

      const role = msg.role === 'assistant' ? 'model' : 'user'

      if (typeof msg.content === 'string') {
        contents.push({ role, parts: [{ text: msg.content }] })
      } else {
        const parts: Part[] = (msg.content as ContentPart[]).map((part) => {
          if (part.type === 'text') {
            return { text: part.text }
          }
          if (part.type === 'audio_url') {
            const audioUrl = part.audio_url.url
            if (audioUrl.startsWith('data:')) {
              const audioMatch = audioUrl.match(/^data:(audio\/[^;]+);base64,(.+)$/)
              if (audioMatch) {
                return {
                  inlineData: {
                    mimeType: audioMatch[1],
                    data: audioMatch[2]
                  }
                }
              }
            }
            return { text: `[Audio: ${audioUrl}]` }
          }
          const url = part.image_url.url
          if (url.startsWith('data:')) {
            const match = url.match(/^data:(image\/[^;]+);base64,(.+)$/)
            if (match) {
              return {
                inlineData: {
                  mimeType: match[1],
                  data: match[2]
                }
              }
            }
          }
          return { text: `[Image: ${url}]` }
        })
        contents.push({ role, parts })
      }
    }

    return { systemInstruction, contents }
  }

  private assertCompleteFinishReason(reason: string | undefined): void {
    if (!reason || reason === 'STOP') return
    throw new IncompleteModelResponseError(reason.toLowerCase())
  }

  private formatTools(tools: ToolDefinition[]): FunctionDeclaration[] {
    return tools.map((t) => ({
      name: t.name,
      description: t.description,
      parametersJsonSchema: t.parameters
    }))
  }

  private async supportsImageOutput(model: string): Promise<boolean> {
    await ensurePricingLoaded().catch(() => { /* best-effort capability metadata */ })
    const supportsImageOutput = modelSupportsOutputModality(this.config.type, model, 'image')
    if (supportsImageOutput != null) return supportsImageOutput

    return /(?:^|[-/])image(?:-|$)|image-preview/.test(model.toLowerCase())
  }

  private async buildConfig(
    request: CompletionRequest,
    model: string,
    systemInstruction: string | undefined,
  ): Promise<GenerateContentConfig> {
    const config: GenerateContentConfig = {
      systemInstruction,
      maxOutputTokens: request.maxTokens,
      tools: request.tools?.length ? [{ functionDeclarations: this.formatTools(request.tools) }] : undefined,
      abortSignal: request.signal
    }
    if (request.temperature != null) config.temperature = request.temperature
    // Image models have thinking rules of their own; they keep their defaults.
    if (await this.supportsImageOutput(model)) config.responseModalities = ['TEXT', 'IMAGE']
    else config.thinkingConfig = geminiThinkingConfig(model, request.thinkingEnabled !== false, request.reasoningEffort)
    if (request.toolChoice) {
      config.toolConfig = {
        functionCallingConfig: request.toolChoice.type === 'none'
          ? { mode: FunctionCallingConfigMode.NONE }
          : { mode: FunctionCallingConfigMode.ANY, allowedFunctionNames: [request.toolChoice.name] }
      }
    }
    return config
  }

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    const start = Date.now()
    const { systemInstruction, contents } = this.formatMessages(request.messages)
    const model = request.model || this.config.defaultModel

    const config = await this.buildConfig(request, model, systemInstruction)

    const response = await this.client.models.generateContent({
      model,
      contents,
      config
    })

    for (const candidate of response.candidates || []) {
      this.assertCompleteFinishReason(candidate.finishReason)
    }

    let content = ''
    let thinking = ''
    const toolCalls: CompletionResponse['toolCalls'] = []
    const images: string[] = []

    for (const candidate of response.candidates || []) {
      for (const part of candidate.content?.parts || []) {
        if (part.thought && part.text) {
          thinking += part.text
          continue
        }
        if (part.text) {
          content += part.text
        }
        if (part.inlineData?.data && part.inlineData?.mimeType) {
          images.push(`data:${part.inlineData.mimeType};base64,${part.inlineData.data}`)
        }
        if (part.functionCall) {
          toolCalls.push(toToolCall(part.functionCall, part.thoughtSignature))
        }
      }
    }

    const usage = response.usageMetadata
    return {
      id: `google_${Date.now()}`,
      content,
      thinking: thinking || undefined,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      images: images.length > 0 ? images : undefined,
      usage: toCompletionUsage(usage),
      model,
      provider: this.config.id,
      latencyMs: Date.now() - start
    }
  }

  async *streamComplete(
    request: CompletionRequest
  ): AsyncIterable<StreamChunk> {
    const { systemInstruction, contents } = this.formatMessages(request.messages)
    const model = request.model || this.config.defaultModel

    const config = await this.buildConfig(request, model, systemInstruction)
    // Gemini reports no progress on images, and its image models answer with one.
    if (config.responseModalities?.includes('IMAGE')) yield { imagePending: true, done: false }

    const stream = await this.client.models.generateContentStream({
      model,
      contents,
      config
    })

    const toolCalls: CompletionResponse['toolCalls'] = []
    let lastUsage: StreamChunk['usage']
    const images: string[] = []
    let finishReason: string | undefined

    for await (const chunk of stream) {
      const chunkFinishReason = chunk.candidates?.[0]?.finishReason
      if (chunkFinishReason) finishReason = chunkFinishReason
      for (const part of chunk.candidates?.[0]?.content?.parts || []) {
        if (part.thought && part.text) {
          yield { thinking: part.text, done: false }
          continue
        }
        if (part.text) {
          yield { content: part.text, done: false }
        }
        if (part.inlineData?.data && part.inlineData?.mimeType) {
          const dataUrl = `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`
          images.push(dataUrl)
          yield { images: [dataUrl], done: false }
        }
        if (part.functionCall) {
          toolCalls.push(toToolCall(part.functionCall, part.thoughtSignature))
        }
      }

      if (chunk.usageMetadata) {
        lastUsage = toCompletionUsage(chunk.usageMetadata)
      }
    }

    // Report the usage first: a reply cut off at a limit was still paid for.
    if (lastUsage) yield { usage: lastUsage, done: false }
    this.assertCompleteFinishReason(finishReason)

    yield {
      done: true,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      usage: lastUsage
    }
  }

  async listModels(type?: ModelListType): Promise<string[]> {
    return (await this.listModelItems(type)).map((model) => model.id)
  }

  async listModelItems(type?: ModelListType): Promise<ModelListItem[]> {
    if (type === 'video' || type === 'image') return []
    try {
      const pager = await this.client.models.list()
      const models: ModelListItem[] = []
      for await (const model of pager) {
        const methods = getSupportedGenerationMethods(model)
        if (type === 'embedding' && !supportsGenerationMethod(methods, 'embedContent')) {
          continue
        }
        if (type === 'llm' && methods.length > 0 && !supportsGenerationMethod(methods, 'generateContent')) {
          continue
        }
        if (model.name) {
          // API returns "models/gemini-2.5-flash" — strip the prefix
          models.push({ id: model.name.replace(/^models\//, ''), name: model.displayName || undefined })
        }
      }
      return models.sort((a, b) => a.id.localeCompare(b.id))
    } catch {
      if (type === 'embedding') {
        return [
          'gemini-embedding-001',
          'text-embedding-004',
        ].map((id) => ({ id }))
      }
      return [
        'gemini-3.1-flash-lite-preview',
        'gemini-2.5-flash',
        'gemini-2.5-pro',
      ].map((id) => ({ id }))
    }
  }

  async testConnection(): Promise<boolean> {
    try {
      await this.client.models.generateContent({
        model: this.config.defaultModel,
        contents: 'hi'
      })
      return true
    } catch {
      return false
    }
  }

  async getModelInfo(modelId: string): Promise<ModelInfo> {
    try {
      const model = await this.client.models.get({ model: modelId })
      const limit = (model as unknown as Record<string, unknown>).inputTokenLimit
      return {
        id: modelId,
        contextLength: typeof limit === 'number' ? limit : undefined
      }
    } catch {
      return { id: modelId }
    }
  }
}

function getSupportedGenerationMethods(model: unknown): string[] {
  const raw = model as { supportedGenerationMethods?: unknown; supportedActions?: unknown }
  if (Array.isArray(raw.supportedGenerationMethods)) {
    return raw.supportedGenerationMethods.filter((item): item is string => typeof item === 'string')
  }
  if (Array.isArray(raw.supportedActions)) {
    return raw.supportedActions.filter((item): item is string => typeof item === 'string')
  }
  return []
}

function supportsGenerationMethod(methods: string[], method: string): boolean {
  const wanted = method.toLowerCase()
  return methods.some((m) => m.toLowerCase() === wanted)
}
