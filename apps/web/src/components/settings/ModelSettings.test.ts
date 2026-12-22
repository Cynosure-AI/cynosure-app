import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatRunSettings } from '@shared/types'
import { api } from '../../api/client'
import type { LLMProviderConfig } from '../../api/types'
import { useProviderStore } from '../../stores/provider.store'
import ModelSettings from './ModelSettings.vue'

const settings: ChatRunSettings = {
  contextStrategy: 'compact', generateTitle: true, generateQuickResponses: false,
  helperProviderId: '', helperModel: '', titleProviderId: '', titleModel: '',
  toolsetProviderId: '', toolsetModel: '', conditionProviderId: '', conditionModel: '',
  dreamCheckProviderId: '', dreamCheckModel: '',
  compactProviderId: '', compactModel: '', reviewProviderId: 'openai', reviewModel: 'careful',
}
let update: ReturnType<typeof vi.spyOn>
let wrapper: ReturnType<typeof mount>

beforeEach(() => {
  setActivePinia(createPinia())
  useProviderStore().providers = [{ id: 'openai', name: 'OpenAI', type: 'openai', defaultModel: 'big' } as LLMProviderConfig]
  vi.spyOn(api.memory, 'getRerankerConfig').mockResolvedValue({ enabled: false, model: '', curationModel: '' })
  vi.spyOn(api.memory, 'getDreamConfig').mockResolvedValue({ providerId: '', model: '', windowId: '', enabledAt: 0, startSequence: 0 })
  update = vi.spyOn(api.chat, 'updateRunSettings').mockImplementation(async (changes) => ({ settings: { ...settings, ...changes }, saved: true }))
})
afterEach(() => {
  wrapper.unmount()
  vi.restoreAllMocks()
})

async function mountSettings(current: Partial<ChatRunSettings> = {}, visibleSections = ['helper-model', 'job-models']) {
  vi.spyOn(api.chat, 'getRunSettings').mockResolvedValue({ settings: { ...settings, ...current }, saved: true })
  wrapper = mount(ModelSettings, {
    props: { visibleSections },
    global: { stubs: { ProviderModelSelect: true, Icon: true, RouterLink: { template: '<a><slot /></a>' } } },
  })
  await flushPromises()
}
const job = (id: string) => wrapper.get(`[data-job="${id}"]`)
const picker = (id: string) => job(id).findComponent({ name: 'ProviderModelSelect' })

test('the single jobs stay folded until they are opened', async () => {
  await mountSettings({}, [])
  expect(wrapper.find('[data-job]').exists()).toBe(false)
  expect(wrapper.get('button[aria-expanded]').text()).toContain('1 changed')
  await wrapper.get('button[aria-expanded]').trigger('click')
  expect(wrapper.findAll('[data-job]')).toHaveLength(10)
})

test('shows which model each job uses, and follows the helper model', async () => {
  await mountSettings()
  expect(picker('titles').props('defaultLabel')).toBe('Helper model (chat model)')
  expect(picker('schedules').props()).toMatchObject({ defaultLabel: 'Helper model (chat model)', modelTypes: ['llm', 'decision'] })
  expect(picker('summaries').props('defaultLabel')).toBe('Chat model')
  expect(picker('review').props()).toMatchObject({ providerId: 'openai', modelValue: 'careful', defaultLabel: 'Chat model' })
  expect(job('quick-responses').text()).toContain('Off in Chat')
  expect(job('dream').text()).toContain('Off')
  expect(job('dream-check').text()).toContain('Dream is off')

  wrapper.findComponent({ name: 'ProviderModelSelect' }).vm.$emit('change', { providerId: 'openai', model: 'vendor/small' })
  await flushPromises()
  expect(update).toHaveBeenCalledExactlyOnceWith({ helperProviderId: 'openai', helperModel: 'vendor/small' })
  expect(picker('titles').props('defaultLabel')).toBe('Helper model (small)')
  expect(picker('schedules').props('defaultLabel')).toBe('Helper model (small)')
  // Jobs where a weak model does harm do not follow the helper.
  expect(picker('summaries').props('defaultLabel')).toBe('Chat model')
  expect(picker('review').props('defaultLabel')).toBe('Chat model')
})

test.each([
  ['titles', { titleProviderId: 'openai', titleModel: 'x' }],
  ['toolsets', { toolsetProviderId: 'openai', toolsetModel: 'x' }],
  ['schedules', { conditionProviderId: 'openai', conditionModel: 'x' }],
  ['dream-check', { dreamCheckProviderId: 'openai', dreamCheckModel: 'x' }],
  ['summaries', { compactProviderId: 'openai', compactModel: 'x' }],
  ['review', { reviewProviderId: 'openai', reviewModel: 'x' }],
])('saves an own model for %s only', async (id, changes) => {
  await mountSettings()
  picker(id).vm.$emit('change', { providerId: 'openai', model: 'x' })
  await flushPromises()
  expect(update).toHaveBeenCalledExactlyOnceWith(changes)
  expect(picker(id).props()).toMatchObject({ providerId: 'openai', modelValue: 'x' })
})

test.each(['toolsets', 'dream-check'])('offers only decision models of OpenRouter for %s', async (id) => {
  useProviderStore().providers.push({ id: 'router', name: 'OpenRouter', type: 'openrouter', defaultModel: 'x' } as LLMProviderConfig)
  await mountSettings()
  expect(picker(id).props('modelTypes')).toEqual(['decision'])
  expect((picker(id).props('providers') as LLMProviderConfig[]).map((provider) => provider.id)).toEqual(['router'])
})

test('saves the memory selection model without touching the reranker', async () => {
  const configure = vi.spyOn(api.memory, 'configureReranker').mockResolvedValue({ success: true, enabled: false, model: '', curationProviderId: 'openai', curationModel: 'x' })
  await mountSettings()
  picker('memories').vm.$emit('change', { providerId: 'openai', model: 'x' })
  await flushPromises()
  expect(configure).toHaveBeenCalledExactlyOnceWith({ curationProviderId: 'openai', curationModel: 'x' })
  expect(picker('memories').props('modelValue')).toBe('x')
})

test('keeps the saved model and says so when saving fails', async () => {
  await mountSettings()
  update.mockRejectedValue(new Error('offline'))
  picker('review').vm.$emit('change', { providerId: 'openai', model: 'other' })
  await flushPromises()
  expect(picker('review').props('modelValue')).toBe('careful')
  expect(job('review').text()).toContain('Could not save')
  expect(job('titles').text()).not.toContain('Could not save')
})
