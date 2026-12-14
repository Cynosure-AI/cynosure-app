import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import MemorySettings from './MemorySettings.vue'
import ProviderModelSelect from '../shared/ProviderModelSelect.vue'

const mocks = vi.hoisted(() => ({
  getEmbeddingConfig: vi.fn(),
  getDreamConfig: vi.fn(),
  configureDream: vi.fn(),
  probeEmbedding: vi.fn(),
  getRerankerConfig: vi.fn().mockResolvedValue({ enabled: false, providerId: '', model: '' }),
  configureReranker: vi.fn(),
  configureEmbeddings: vi.fn(),
  getConversationSearchConfig: vi.fn(),
  configureConversationSearch: vi.fn(),
}))

vi.mock('../../api/client', () => ({
  api: {
    provider: {
      loadSaved: vi.fn().mockResolvedValue(undefined),
      list: vi.fn().mockResolvedValue([{
        id: 'provider-1',
        name: 'Provider',
        type: 'openai',
        baseUrl: 'https://example.com',
        defaultModel: 'chat-model',
        availableModels: [],
        supportsStreaming: true,
        supportsToolCalls: true,
        supportsVision: false,
      }, {
        id: 'provider-2',
        name: 'Unsloth Studio',
        type: 'unsloth',
        baseUrl: 'http://localhost:8888/v1',
        defaultModel: '',
        availableModels: [],
        supportsStreaming: true,
        supportsToolCalls: true,
        supportsVision: false,
      }]),
      getLastUsed: vi.fn().mockResolvedValue('provider-1'),
    },
    memory: {
      onReembedProgress: vi.fn(() => () => undefined),
      getLimits: vi.fn().mockResolvedValue({
        analysisChunkLimit: 20,
        chunking: { minChunkSize: 64, maxChunkSize: 4096, defaultChunkSize: 512, defaultChunkOverlap: 64 },
        attachments: { minInlineTextLimit: 2_000, maxInlineTextLimit: 500_000, defaultInlineTextLimit: 24_000 },
        chunkReadLimit: 20,
        graph: { maxNodes: 5000, defaultNodes: 80, maxSuggestions: 20, defaultSuggestions: 8, maxSeedNodes: 50, maxFolders: 100 },
      }),
      getDreamConfig: mocks.getDreamConfig,
      configureDream: mocks.configureDream,
      getConversationSearchConfig: mocks.getConversationSearchConfig,
      configureConversationSearch: mocks.configureConversationSearch,
      getEmbeddingConfig: mocks.getEmbeddingConfig,
      probeEmbedding: mocks.probeEmbedding,
      configureEmbeddings: mocks.configureEmbeddings,
      getDeepResearchConfig: vi.fn().mockResolvedValue({ providerId: '', model: '' }),
      getRerankerConfig: mocks.getRerankerConfig,
      configureReranker: mocks.configureReranker,
    },
  },
}))

vi.mock('../../utils/electron-prefs', () => ({
  syncPrefsToElectron: vi.fn(),
}))

const createDreamSettings = () => mount(MemorySettings, {
  props: { visibleSections: ['dream-mode'] },
  global: {
    plugins: [createPinia()],
    stubs: { ProviderModelSelect: true, Icon: true },
  },
})

describe('Dream settings', () => {
  beforeEach(() => {
    mocks.getEmbeddingConfig.mockReset().mockResolvedValue({ providerId: 'provider-1', model: 'embed-small', dimensions: 768 })
    mocks.getDreamConfig.mockReset().mockResolvedValue({ providerId: '', model: '' })
    mocks.configureDream.mockReset().mockImplementation(async (config) => config)
  })

  test('has no separate on/off switch and saves a model as soon as it is selected', async () => {
    const wrapper = createDreamSettings()
    await flushPromises()
    expect(wrapper.text()).toContain('Building Knowledge')
    expect(wrapper.text()).toContain('Dream Mode')
    expect(wrapper.text()).not.toContain('Experimental')
    expect(wrapper.text()).toContain('provider costs')
    expect(wrapper.find('[role="switch"]').exists()).toBe(false)
    wrapper.getComponent(ProviderModelSelect).vm.$emit('change', { providerId: 'provider', model: 'model' })
    await flushPromises()
    expect(mocks.configureDream).toHaveBeenCalledWith({ providerId: 'provider', model: 'model' })
    wrapper.unmount()
  })
  test('goes back to the saved model when saving fails', async () => {
    mocks.getDreamConfig.mockResolvedValue({ providerId: 'provider', model: 'model' })
    mocks.configureDream.mockRejectedValue(new Error('Provider unavailable'))
    const wrapper = createDreamSettings()
    await flushPromises()
    expect(wrapper.getComponent(ProviderModelSelect).props('modelValue')).toBe('model')
    wrapper.getComponent(ProviderModelSelect).vm.$emit('change', { providerId: 'provider', model: 'other-model' })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Could not save: Provider unavailable')
    expect(wrapper.getComponent(ProviderModelSelect).props('modelValue')).toBe('model')
    wrapper.unmount()
  })
  test('allows a provider default with no explicit model', async () => {
    const wrapper = createDreamSettings()
    await flushPromises()
    wrapper.getComponent(ProviderModelSelect).vm.$emit('change', { providerId: 'provider-1', model: '' })
    await flushPromises()
    expect(mocks.configureDream).toHaveBeenCalledWith({ providerId: 'provider-1', model: '' })
    wrapper.unmount()
  })
  test('turns Dream off by clearing the model', async () => {
    mocks.getDreamConfig.mockResolvedValue({ providerId: 'provider', model: 'model' })
    const wrapper = createDreamSettings()
    await flushPromises()
    expect(wrapper.getComponent(ProviderModelSelect).props('includeDefault')).toBe(true)
    wrapper.getComponent(ProviderModelSelect).vm.$emit('change', { providerId: '', model: '' })
    await flushPromises()
    expect(mocks.configureDream).toHaveBeenCalledWith({ providerId: '', model: '' })
    wrapper.unmount()
  })
  test('does not overwrite settings when loading failed', async () => {
    mocks.getDreamConfig.mockRejectedValue(new Error('Settings unavailable'))
    const wrapper = createDreamSettings()
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Could not load this setting: Settings unavailable')
    expect(wrapper.getComponent(ProviderModelSelect).props('disabled')).toBe(true)
    expect(mocks.configureDream).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('Past conversation settings', () => {
  const createSettings = () => mount(MemorySettings, {
    props: { visibleSections: ['conversation-search'] },
    global: { plugins: [createPinia()], stubs: { ProviderModelSelect: true, Icon: true } },
  })

  beforeEach(() => {
    mocks.getDreamConfig.mockReset().mockResolvedValue({ providerId: '', model: '' })
    mocks.getConversationSearchConfig.mockReset().mockResolvedValue({ enabled: false })
    mocks.configureConversationSearch.mockReset().mockImplementation(async (config) => config)
  })

  test('loads the saved state and saves as soon as it is toggled', async () => {
    const wrapper = createSettings()
    await flushPromises()
    expect(wrapper.text()).toContain('Past Conversations')
    expect(wrapper.text()).not.toContain('Dream Mode')
    const toggle = wrapper.get('[role="switch"]')
    expect(toggle.attributes('aria-checked')).toBe('false')
    await toggle.trigger('click')
    await flushPromises()
    expect(mocks.configureConversationSearch).toHaveBeenCalledWith({ enabled: true })
    expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe('true')
    wrapper.unmount()
  })

  test('reverts the switch when saving fails', async () => {
    mocks.getConversationSearchConfig.mockResolvedValue({ enabled: true })
    mocks.configureConversationSearch.mockRejectedValue(new Error('offline'))
    const wrapper = createSettings()
    await flushPromises()
    await wrapper.get('[role="switch"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe('true')
    expect(wrapper.text()).toContain('Could not save')
    wrapper.unmount()
  })
})

describe('Embedding model settings', () => {
  beforeEach(() => {
    mocks.getEmbeddingConfig.mockReset().mockResolvedValue({ providerId: 'provider-1', model: 'embed-small', dimensions: 768 })
    mocks.getDreamConfig.mockReset().mockResolvedValue({ providerId: '', model: '' })
    mocks.probeEmbedding.mockReset()
    mocks.configureEmbeddings.mockReset()
  })

  test('an unreachable embedding model is reported and not saved', async () => {
    mocks.probeEmbedding.mockRejectedValue(new Error('404 model not found'))
    const wrapper = mount(MemorySettings, {
      props: { visibleSections: ['embedding-model'] },
      global: { plugins: [createPinia()], stubs: { ProviderModelSelect: true, Icon: true } },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('768 dimensions')

    wrapper.getComponent(ProviderModelSelect).vm.$emit('change', { providerId: 'provider-1', model: 'embed-missing' })
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toBe('The embedding model did not respond: 404 model not found The previous model is still used.')
    expect(wrapper.getComponent(ProviderModelSelect).props('modelValue')).toBe('embed-small')
    expect(mocks.configureEmbeddings).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  test('one selector lists embedding models from every provider', async () => {
    const wrapper = mount(MemorySettings, {
      props: { visibleSections: ['embedding-model'] },
      global: { plugins: [createPinia()], stubs: { ProviderModelSelect: true, Icon: true } },
    })
    await flushPromises()
    const modelSelect = () => wrapper.getComponent(ProviderModelSelect)

    expect(modelSelect().props('providers').map((provider: { id: string }) => provider.id)).toEqual(['provider-1', 'provider-2'])
    expect(modelSelect().props('hideEmptyProviders')).toBe(true)

    wrapper.unmount()
  })

  test('asks what to do with the existing vectors before another model is used', async () => {
    mocks.probeEmbedding.mockResolvedValue({ dimensions: 1024 })
    mocks.configureEmbeddings.mockResolvedValue({ dimensions: 1024 })
    const wrapper = mount(MemorySettings, {
      attachTo: document.body,
      props: { visibleSections: ['embedding-model'] },
      global: { plugins: [createPinia()], stubs: { ProviderModelSelect: true, Icon: true } },
    })
    await flushPromises()
    const modelSelect = () => wrapper.getComponent(ProviderModelSelect)
    const press = async (label: string) => {
      [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === label)!.click()
      await flushPromises()
    }

    modelSelect().vm.$emit('change', { providerId: 'provider-2', model: 'embed-local' })
    await flushPromises()
    expect(mocks.configureEmbeddings).not.toHaveBeenCalled()
    await press('Cancel')
    expect(modelSelect().props('modelValue')).toBe('embed-small')
    expect(wrapper.text()).toContain('768 dimensions')

    modelSelect().vm.$emit('change', { providerId: 'provider-2', model: 'embed-local' })
    await flushPromises()
    await press('Re-Embed All Memories')
    expect(mocks.configureEmbeddings).toHaveBeenCalledExactlyOnceWith({ providerId: 'provider-2', model: 'embed-local', reembed: true })
    expect(modelSelect().props('modelValue')).toBe('embed-local')
    expect(wrapper.text()).toContain('1024 dimensions')
    wrapper.unmount()
  })

  test('a suggested model is only used once confirmed', async () => {
    mocks.getEmbeddingConfig.mockResolvedValue({ providerId: '', model: '', dimensions: 0 })
    const wrapper = mount(MemorySettings, {
      props: { visibleSections: ['embedding-model'] },
      global: { plugins: [createPinia()], stubs: { ProviderModelSelect: true, Icon: true } },
    })
    await flushPromises()
    expect(wrapper.getComponent(ProviderModelSelect).props('modelValue')).not.toBe('')
    expect(wrapper.findAll('button').some(button => button.text() === 'Use this model')).toBe(true)
    expect(mocks.probeEmbedding).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('Reranker settings', () => {
  test('turns on once a model is chosen, and saves every change', async () => {
    mocks.getRerankerConfig.mockResolvedValue({ enabled: false, providerId: '', model: '' })
    mocks.configureReranker.mockReset().mockImplementation(async (config) => config)
    const wrapper = mount(MemorySettings, {
      props: { visibleSections: ['reranker'] },
      global: { plugins: [createPinia()], stubs: { ProviderModelSelect: true, Icon: true } },
    })
    await flushPromises()
    await wrapper.get('[role="switch"]').trigger('click')
    await flushPromises()
    expect(mocks.configureReranker).not.toHaveBeenCalled()

    wrapper.getComponent(ProviderModelSelect).vm.$emit('change', { providerId: 'router', model: 'rerank-1' })
    await flushPromises()
    expect(mocks.configureReranker).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ enabled: true, providerId: 'router', model: 'rerank-1' }))

    mocks.configureReranker.mockRejectedValueOnce(new Error('offline'))
    await wrapper.get('[role="switch"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Could not save: offline')
    expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe('true')
    wrapper.unmount()
  })
})
