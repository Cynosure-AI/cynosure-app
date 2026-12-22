import type { ReasoningEffort } from '@shared/types'
import type { LLMGateway } from '../../gateway/gateway.js'
import type { ChatMessage, CompletionResponse, ReasoningReplay, ToolCall, ToolDefinition, ToolResultContent } from '../../gateway/providers/base.provider.js'
import type { ContextStrategy } from '../context-trimmer.js'

type BroadcastFn = (event: string, data: unknown) => void

export interface AgentExecutorConfig {
    /** LLM gateway instance */
    gateway: LLMGateway
    /** Tools available for the agent */
    tools: ToolDefinition[]
    /** Conversation ID to save messages and emit events for */
    conversationId: string
    /** WebSocket broadcast function for streaming to UI */
    broadcast: BroadcastFn
    /** Provider ID override */
    providerId?: string
    /** Model override */
    model?: string
    /** Whether tool calls follow the approval policy (default: false). Read Only chats are enforced either way. */
    hitl?: boolean
    /** Tool-calling rounds per budget; unfinished task lists may continue (default: 50). */
    maxRounds?: number
    /** LLM temperature (default: provider default) */
    temperature?: number
    /** Enable reasoning/thinking tokens (default: true) */
    thinkingEnabled?: boolean
    /** Amount of model reasoning work requested when thinking is enabled. */
    reasoningEffort?: ReasoningEffort
    /** AbortSignal for cancellation */
    signal?: AbortSignal
    /** Whether to save messages to the database (default: true) */
    saveMessages?: boolean
    /**
     * Stream mode for multi-round tool calls:
     * - 'single': Keeps one streamId across all rounds, uses stream-reset between rounds (chat-style)
     * - 'per-round': Creates a new streamId per round (cron-style)
     * Default: 'single'
     */
    streamMode?: 'single' | 'per-round'
    /** Caller-provided streamId (used in single mode so the caller can reference it for cancel/error handling). Generated internally if not provided. */
    streamId?: string
    /** Agent identity — attached to stream events and saved messages for attribution (e.g. MA sub-agents) */
    agentId?: string
    agentName?: string
    agentIconUrl?: string | null
    /** Whether to emit EventBus execution step events (default: true). Set to false for sub-agent executors to avoid polluting the parent timeline. */
    emitEvents?: boolean
    /** Extra metadata to merge into all emitted EventBus events (e.g. { maCodename, maAgentName } for sub-agent attribution) */
    eventMeta?: Record<string, unknown>
    /** Explicit stream ownership keeps sub-agent events separate from the main response. */
    streamScope?: 'main' | 'subagent'
    /** Context window size (max tokens) for the model being used.
     *  Included in stream-end events so the UI can display context usage. */
    contextWindow?: number
    /** Context window management strategy (default: 'sliding-window'). 'compact' also needs `summarizeHistory`. */
    contextStrategy?: ContextStrategy
    /** Summarizes older messages when a long run outgrows the context window. Without it, they are trimmed. */
    summarizeHistory?: SummarizeHistory
    /** Maximum completion tokens requested from the provider and reserved in the context budget. */
    maxOutputTokens?: number
    /** Mutable set populated with tool names invoked during this execution turn. */
    usedToolNames?: Set<string>
    /** Checked before each round of tool calls: once true, the model has to answer with what it has. */
    outOfTime?: () => boolean
    /** Durable planning run for the top-level chat executor. */
    planningRunId?: string
    /** The run was started with `/goal`: an empty todo list counts as open work. */
    planningGoal?: boolean
    /** True only for the top-level chat executor that owns conversation-level progress persistence. */
    isPrimaryExecutor?: boolean
    /** Promote durable steering messages into this run at model boundaries. */
    takeSteeringMessages?: () => Promise<ChatMessage[]>
}

/** A saved message, by its database row. */
export interface SavedRow {
    id: string
    createdAt: number
}

/** `through` is the last summarized message, if it was saved during this run. */
export type SummarizeHistory = (input: { messages: ChatMessage[]; through?: SavedRow }) => Promise<string>

/** The executor's configuration with its defaults filled in. All parts of one run share this object, including its growing tool list. */
export type ResolvedExecutorConfig = Required<Pick<AgentExecutorConfig, 'hitl' | 'maxRounds' | 'saveMessages' | 'streamMode' | 'emitEvents'>> & AgentExecutorConfig

export interface AgentExecutorResult {
    /** Final text response from the LLM */
    content: string
    /** Token usage from the last LLM call */
    usage?: CompletionResponse['usage']
    /** Projected input tokens of the next model request (context window usage) */
    contextTokens?: number
    /** Number of tool-calling rounds executed */
    toolRounds: number
    /** Images generated by the model or by non-read-only media tools. */
    images: string[]
    /** Thinking content from the LLM */
    thinking: string
    /** Provider ID used for the LLM call */
    provider?: string
    /** Model requested for the LLM call; follow-up requests can use it again. */
    model?: string
    /** Model that gave the final reply. Differs from `model` when that is a router such as openrouter/free. */
    answeredModel?: string
    /** The final reply's reasoning, for the model to see again on later turns. */
    reasoning?: ReasoningReplay
    /** Replies given and saved before open tasks continued the run, oldest first. */
    earlierReplies?: string[]
    /** The run ended at a limit instead of finishing; `content` is what it has until then. */
    limitReached?: RunLimit
}

export type RunLimit = 'tool-rounds' | 'output' | 'time'

export type Usage = AgentExecutorResult['usage']

export interface ToolCallResult {
    toolCallId: string
    name: string
    output: string
    success: boolean
    /** Media URLs for UI display */
    images?: string[]
    /** Base64 data-URL images for LLM vision */
    imageDataUrls?: string[]
    /** Base64 data-URL audio for multimodal models and UI playback. */
    audioDataUrls?: string[]
    /** Local media URLs used for persistence and UI playback. */
    audioFileUrls?: string[]
    /** Whether returned media is newly generated output rather than reference context. */
    generatedMedia?: boolean
    /** Original MCP result values retained for structured consumers. */
    structuredContent?: unknown
    content?: ToolResultContent[]
}

/** What one model round produced. */
export interface RoundResult {
    content: string
    thinking: string
    images: string[]
    toolCalls: ToolCall[] | undefined
    reasoning?: ReasoningReplay
    usage: Usage
    /** The model that answered, when the provider routed the request to another one. */
    model?: string
    /** The output limit cut the reply off. */
    truncated?: boolean
    /** Set when the round streamed under its own id ('per-round' mode). */
    streamId?: string
}

/** Everything a run accumulates across its model rounds. */
export interface RunState {
    /** Identifies the run in the execution timeline. */
    taskId: string
    /** The latest round's reply; earlier rounds' text was shown and saved with their tool calls. */
    content: string
    /** Reasoning of every round, in order. */
    thinking: string
    lastRoundThinking: string
    images: string[]
    pendingToolCalls: ToolCall[] | undefined
    /** The latest round's reasoning, replayed with its assistant turn. */
    reasoning: ReasoningReplay | undefined
    /** Replies already saved because open tasks continued the run. */
    earlierReplies: string[]
    limitReached: RunLimit | undefined
    usage: Usage
    /** The model that gave the latest round's reply. */
    answeredModel: string | undefined
    contextTokens: number
    /** The stream the run currently writes to. */
    streamId: string
    /** Open-plan prompts so far; for a `/goal`, since the last tool call. */
    recoveryAttempts: number
    toolRounds: number
    toolRoundLimit: number
    toolRoundContinuations: number
}
