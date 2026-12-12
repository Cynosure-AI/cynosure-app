import type { McpPrompt } from '../api/types'
import { slashName, type SlashArgOption, type SlashCommand, type SlashResult } from './slash-commands'

/** Split typed text over a prompt's arguments: quotes group words, the last argument takes the rest. */
export function splitPromptArgs(prompt: McpPrompt, text: string): Record<string, string> {
  const values: Record<string, string> = {}
  let rest = text.trim()
  prompt.arguments.forEach(({ name }, index) => {
    if (!rest) return
    const quoted = /^"([^"]*)"(?:\s+|$)/.exec(rest)
    const last = index === prompt.arguments.length - 1
    const word = quoted ?? (last ? null : /^(\S+)\s*/.exec(rest))
    values[name] = word ? word[1] : rest
    rest = word ? rest.slice(word[0].length) : ''
  })
  return values
}

/**
 * One command per prompt offered by a connected MCP server, e.g.
 * `/github:review-pr 42`. Running it puts the prompt's text in the composer.
 */
export function mcpPromptCommands(
  prompts: McpPrompt[],
  insert: (prompt: McpPrompt, args: Record<string, string>) => Promise<SlashResult>,
): SlashCommand[] {
  const taken = new Set<string>()
  return prompts.flatMap((prompt) => {
    const server = slashName(prompt.serverName)
    const name = `${server}:${slashName(prompt.name)}`
    if (name.startsWith(':') || name.endsWith(':') || taken.has(name)) return []
    taken.add(name)

    const option = (query: string): SlashArgOption => {
      const values = splitPromptArgs(prompt, query)
      const missing = prompt.arguments.find(arg => arg.required && !values[arg.name])
      return {
        key: 'insert',
        label: missing ? `Enter ${missing.name}` : 'Insert prompt',
        value: query,
        description: missing
          ? missing.description ?? undefined
          : prompt.arguments.filter(arg => values[arg.name]).map(arg => `${arg.name}: ${values[arg.name]}`).join(' · ') || undefined,
        icon: 'lucide:message-square-quote',
        run: missing ? undefined : () => insert(prompt, values),
      }
    }

    return [{
      name,
      description: prompt.description || prompt.title || `Prompt from ${prompt.serverName}`,
      icon: 'lucide:message-square-quote',
      group: 'MCP prompts',
      hint: prompt.arguments.map(arg => arg.required ? arg.name : `[${arg.name}]`).join(' ') || undefined,
      ...(prompt.arguments.some(arg => arg.required) ? {} : { run: () => insert(prompt, {}) }),
      ...(prompt.arguments.length ? { args: (query: string) => [option(query)] } : {}),
    }]
  })
}
