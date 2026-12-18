import { shallowMount } from '@vue/test-utils'
import { beforeEach, expect, test, vi } from 'vitest'
import PermissionModeSelect from './PermissionModeSelect.vue'

const mocks = vi.hoisted(() => ({
  chatStore: { activeAgentId: null as string | null, permissionMode: 'ask', setPermissionMode: vi.fn(async () => {}) },
  agent: { autoApproveTools: false },
}))
vi.mock('../../../stores/chat.store', () => ({ useChatStore: () => mocks.chatStore }))
vi.mock('../../../stores/agent-definitions.store', () => ({ useAgentDefinitionsStore: () => ({ get: () => mocks.agent }) }))

type Option = { value: string; disabled?: boolean }
const field = () => shallowMount(PermissionModeSelect).getComponent({ name: 'SelectField' })
const options = () => (field().props('groups') as { options: Option[] }[])[0].options

beforeEach(() => {
  mocks.chatStore.activeAgentId = null
  mocks.chatStore.permissionMode = 'ask'
  mocks.agent.autoApproveTools = false
})

test('lists the modes from strict to free', () => {
  expect(options().map(option => option.value)).toEqual(['read-only', 'ask', 'auto', 'full'])
  expect(options().some(option => option.disabled)).toBe(false)
})

test('shows Full Access for an agent that auto-approves all tools, except in Read Only', () => {
  mocks.chatStore.activeAgentId = 'agent'
  mocks.agent.autoApproveTools = true
  expect(field().props('modelValue')).toBe('full')
  expect(options().filter(option => option.disabled).map(option => option.value)).toEqual(['ask', 'auto'])
  mocks.chatStore.permissionMode = 'read-only'
  expect(field().props('modelValue')).toBe('read-only')
})
