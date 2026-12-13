import { flushPromises, shallowMount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { ChannelDefinition } from '../../api/types'
import ChannelDetailView from './ChannelDetailView.vue'
import ChannelsView from './ChannelsView.vue'

const mocks = vi.hoisted(() => ({
  listChannels: vi.fn(),
  listAgents: vi.fn(),
  push: vi.fn(),
}))
const route = reactive({ query: {} as Record<string, string> })

vi.mock('../../api/client', () => ({
  api: {
    agents: { list: mocks.listAgents },
    channels: {
      list: mocks.listChannels,
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      toggle: vi.fn(),
      testConfig: vi.fn(),
    },
  },
}))

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push: mocks.push }),
}))

const channel: ChannelDefinition = {
  id: 'channel-1',
  name: 'Support bot',
  type: 'telegram',
  agentId: 'agent-1',
  config: { botToken: 'token', allowedUserIds: ['123'] },
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
  status: { connected: true },
}

describe('ChannelsView editing', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    route.query = {}
    mocks.push.mockReset()
    mocks.listChannels.mockReset().mockResolvedValue([channel])
    mocks.listAgents.mockReset().mockResolvedValue([])
  })

  test('opens the channel editor through the address, so Back returns to the list', async () => {
    const wrapper = shallowMount(ChannelsView)
    await flushPromises()

    await wrapper.get('[data-testid="channel-row"]').trigger('click')
    expect(mocks.push).toHaveBeenCalledWith({ query: { category: 'channels', channel: 'channel-1' } })

    route.query = { category: 'channels', channel: 'channel-1' }
    await flushPromises()
    const editor = wrapper.getComponent(ChannelDetailView)
    editor.vm.$emit('dirty-change', true)
    await flushPromises()
    expect(wrapper.emitted('dirty-change')?.at(-1)).toEqual([true])

    route.query = { category: 'channels' }
    await flushPromises()
    expect(wrapper.findComponent(ChannelDetailView).exists()).toBe(false)
    expect(wrapper.find('[data-testid="channel-row"]').exists()).toBe(true)
    expect(wrapper.emitted('dirty-change')?.at(-1)).toEqual([false])
    expect(mocks.listChannels).toHaveBeenCalledTimes(2)
  })

  test('opens a deep-linked channel inside settings', async () => {
    route.query = { channel: 'channel-1' }

    const wrapper = shallowMount(ChannelsView)
    await flushPromises()

    expect(wrapper.getComponent(ChannelDetailView).props('channelId')).toBe('channel-1')
  })
})
