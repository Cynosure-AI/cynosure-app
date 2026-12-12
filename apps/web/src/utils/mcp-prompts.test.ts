import { describe, expect, test, vi } from 'vitest'
import type { McpPrompt } from '../api/types'
import { mcpPromptCommands, splitPromptArgs } from './mcp-prompts'
import { slashSuggestions } from './slash-commands'

function prompt(overrides: Partial<McpPrompt> = {}): McpPrompt {
  return {
    serverId: 'gh', serverName: 'GitHub', name: 'review_pr', title: null, description: 'Review a pull request',
    arguments: [{ name: 'number', description: 'PR number', required: true }, { name: 'focus', description: null, required: false }],
    ...overrides,
  }
}

describe('splitPromptArgs', () => {
  test.each([
    ['', {}],
    ['42', { number: '42' }],
    ['42 tests and docs', { number: '42', focus: 'tests and docs' }],
    ['"the last one" security', { number: 'the last one', focus: 'security' }],
  ])('%j', (text, expected) => {
    expect(splitPromptArgs(prompt(), text)).toEqual(expected)
  })
})

describe('mcpPromptCommands', () => {
  test('inserts a prompt with its arguments once the required ones are there', () => {
    const insert = vi.fn()
    const commands = mcpPromptCommands([prompt()], insert)
    expect(commands[0]).toMatchObject({ name: 'github:review-pr', hint: 'number [focus]' })
    expect(commands[0].run).toBeUndefined()

    const [waiting] = slashSuggestions(commands, '/github:review-pr ')
    expect(waiting).toMatchObject({ label: 'Enter number', run: undefined })
    const [ready] = slashSuggestions(commands, '/github:review-pr 42 tests')
    expect(ready.description).toBe('number: 42 · focus: tests')
    void ready.run!()
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ name: 'review_pr' }), { number: '42', focus: 'tests' })
  })

  test('runs directly without required arguments and skips duplicate names', () => {
    const insert = vi.fn()
    const commands = mcpPromptCommands([prompt({ arguments: [] }), prompt({ serverId: 'other', arguments: [] })], insert)
    expect(commands).toHaveLength(1)
    expect(commands[0].args).toBeUndefined()
    void commands[0].run!()
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ serverId: 'gh' }), {})
  })
})
