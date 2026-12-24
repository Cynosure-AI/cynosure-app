import { describe, expect, test } from 'vitest'
import { toolInjectionCondition } from './tool-injection-condition'

describe('toolInjectionCondition', () => {
    test.each([
        ['memory_search', 'builtin:memory', 'Memory enabled + folder available'],
        ['conversation_search', 'builtin:memory', 'Memory + conversation search enabled, not incognito'],
        ['todo_update', 'builtin:utility', 'Thinking + execution tools'],
        ['session_content_read', 'builtin:utility', 'Large tool output or files'],
        ['expand_available_toolset', 'builtin:utility', 'Auto-tool routing enabled'],
        ['spawn_subagent', 'builtin:utility', 'Sub-agent assigned'],
        ['ask_user', 'builtin:utility', 'Tool-capable chat, not scheduled'],
        ['schedule_create', 'builtin:scheduling', ''],
        ['manage_mcp', 'builtin:utility', 'Selected explicitly'],
        ['notify_user', 'builtin:notifications', ''],
        ['search', 'mcp:example', 'MCP'],
    ])('%s uses its runtime injection condition', (name, namespace, expected) => {
        expect(toolInjectionCondition(name, namespace)).toBe(expected)
    })
})
