import { flushPromises, shallowMount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { ChannelDefinition } from '../../api/types'
import ChannelDetailView from './ChannelDetailView.vue'

const mocks = vi.hoisted(() => ({
  getChannel: vi.fn(),
  updateChannel: vi.fn(),
  listAgents: vi.fn(),
}))

vi.mock('../../api/client', () => ({
  api: {
    agents: { list: mocks.listAgents },
    channels: {
      get: mocks.getChannel,
      update: mocks.updateChannel,
      testConfig: vi.fn(),
    },
  },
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

describe('ChannelDetailView persistence', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mocks.getChannel.mockReset().mockResolvedValue(channel)
    mocks.updateChannel.mockReset()
    mocks.listAgents.mockReset().mockResolvedValue([{ id: 'agent-1', name: 'Agent' }])
  })

  test('reports dirty state and keeps the draft when saving fails', async () => {
    mocks.updateChannel.mockRejectedValue(new Error('offline'))
    const wrapper = shallowMount(ChannelDetailView, {
      props: { channelId: channel.id },
      global: { stubs: { BaseCard: false, SaveBar: false, BaseButton: false, PageHeader: false, FormField: false, TextField: false } },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="save"]').exists()).toBe(false)

    const nameInput = wrapper.get('input[type="text"]')
    await nameInput.setValue('Renamed bot')

    expect(wrapper.emitted('dirty-change')?.at(-1)).toEqual([true])

    await wrapper.get('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(mocks.updateChannel).toHaveBeenCalledOnce()
    expect((nameInput.element as HTMLInputElement).value).toBe('Renamed bot')
    expect(wrapper.get('[role="alert"]').text()).toBe('Changes were not saved: offline')
    expect(wrapper.emitted('dirty-change')?.at(-1)).toEqual([true])
  })
})
