import { flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatRunSettings } from '@shared/types'
import { api } from '../../api/client'
import ApprovalReviewSettings from './ApprovalReviewSettings.vue'

const settings = { reviewProviderId: 'openai', reviewModel: 'careful' } as ChatRunSettings

beforeEach(() => setActivePinia(createPinia()))
afterEach(() => vi.restoreAllMocks())

async function mountSettings() {
  vi.spyOn(api.chat, 'getRunSettings').mockResolvedValue({ settings, saved: true })
  const wrapper = shallowMount(ApprovalReviewSettings, { global: { renderStubDefaultSlot: true } })
  await flushPromises()
  return { wrapper, select: wrapper.findComponent({ name: 'ProviderModelSelect' }) }
}

test('shows the saved reviewer and saves another one, or the chat model', async () => {
  const { select } = await mountSettings()
  const update = vi.spyOn(api.chat, 'updateRunSettings').mockResolvedValue({ settings, saved: true })
  expect(select.props()).toMatchObject({ providerId: 'openai', modelValue: 'careful', disabled: false })
  select.vm.$emit('change', { providerId: '', model: '' })
  await flushPromises()
  expect(update).toHaveBeenCalledWith({ reviewProviderId: '', reviewModel: '' })
  expect(select.props()).toMatchObject({ providerId: '', modelValue: '' })
})

test('returns to the saved reviewer when saving fails', async () => {
  const { wrapper, select } = await mountSettings()
  vi.spyOn(api.chat, 'updateRunSettings').mockRejectedValue(new Error('offline'))
  select.vm.$emit('change', { providerId: 'other', model: 'x' })
  await flushPromises()
  expect(select.props()).toMatchObject({ providerId: 'openai', modelValue: 'careful' })
  expect(wrapper.findComponent({ name: 'SettingsPersistenceStatus' }).props('state')).toBe('error')
})
