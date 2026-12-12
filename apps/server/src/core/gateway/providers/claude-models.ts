import type { CompletionRequest } from './base.provider.js'

type Effort = NonNullable<CompletionRequest['reasoningEffort']>

/** What a Claude model accepts for reasoning and tool choice. A wrong combination is a 400, not a warning. */
export interface ClaudeModelTraits {
  /**
   * 'adaptive': the model decides, guided by an effort level.
   * 'budget': older models with a fixed thinking token budget.
   * 'none': no thinking, or a model this build does not know.
   */
  thinking: 'adaptive' | 'budget' | 'none'
  /** How thinking is switched off. 'never': it always runs, so only the effort can be lowered. */
  off: 'disabled' | 'between_tools' | 'never'
  /** Highest effort levels beyond 'high' the model knows; null when it takes no effort at all. */
  effortAboveHigh: ReadonlyArray<'xhigh' | 'max'> | null
  /** Whether tool_choice may name a tool. */
  forcedToolChoice: boolean
  /** Whether replayed thinking is checked against an unchanged conversation. */
  bindsThinking: boolean
  acceptsTemperature: boolean
}

const UNKNOWN: ClaudeModelTraits = {
  thinking: 'none', off: 'disabled', effortAboveHigh: null, forcedToolChoice: true, bindsThinking: false, acceptsTemperature: true,
}

/** Traits by family and version. A newer version than listed gets its family's latest rules. */
export function claudeModelTraits(model: string): ClaudeModelTraits {
  const match = /claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:[-.](\d{1,2}))?(?!\d)/.exec(model.toLowerCase())
  if (!match) return UNKNOWN
  const family = match[1]
  const version = Number(match[2]) + Number(match[3] ?? 0) / 100
  const atLeast = (major: number, minor = 0) => version >= major + minor / 100

  if (family === 'fable' || family === 'mythos') {
    return {
      thinking: 'adaptive', off: 'never', effortAboveHigh: ['xhigh', 'max'],
      forcedToolChoice: !atLeast(5, 1), bindsThinking: atLeast(5, 1), acceptsTemperature: false,
    }
  }
  if (atLeast(5, 5)) {
    return {
      thinking: 'adaptive', off: family === 'opus' ? 'never' : family === 'sonnet' ? 'between_tools' : 'disabled',
      effortAboveHigh: ['xhigh', 'max'], forcedToolChoice: family === 'haiku', bindsThinking: true, acceptsTemperature: false,
    }
  }
  const adaptive = { ...UNKNOWN, thinking: 'adaptive' as const }
  if (atLeast(4, 7)) return { ...adaptive, effortAboveHigh: ['xhigh', 'max'], acceptsTemperature: false }
  if (atLeast(4, 6)) return { ...adaptive, effortAboveHigh: ['max'] }
  return { ...UNKNOWN, thinking: 'budget', effortAboveHigh: family === 'opus' && atLeast(4, 5) ? [] : null }
}

/** The nearest effort level the model accepts. */
export function claudeEffort(effort: Effort, traits: ClaudeModelTraits): 'low' | 'medium' | 'high' | 'xhigh' | 'max' {
  if (effort === 'minimal') return 'low'
  if ((effort === 'xhigh' || effort === 'max') && !traits.effortAboveHigh?.includes(effort)) return 'high'
  return effort
}

/** Thinking budgets for models that take a token count instead of an effort level. */
export const CLAUDE_THINKING_BUDGETS: Record<Effort, number> = {
  minimal: 1_024, low: 2_048, medium: 8_192, high: 16_384, xhigh: 24_576, max: 32_000,
}
