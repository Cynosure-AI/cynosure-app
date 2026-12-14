import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import ProviderModelSelect from './ProviderModelSelect.vue'
import { useProviderStore } from '../../stores/provider.store'
import { api } from '../../api/client'
import type { ModelListItem } from '../../api/types'
import { SK_PROVIDER_MODEL_FAVORITES } from '../../utils/storage-keys'

describe('ProviderModelSelect favorites', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    vi.spyOn(api.modelFavorites, 'get').mockResolvedValue({ favorites: [], initialized: false })
    vi.spyOn(api.modelFavorites, 'save').mockImplementation(async favorites => ({ favorites }))
  })

  test('restores favorites from app storage instead of a stale browser copy', async () => {
    localStorage.setItem(SK_PROVIDER_MODEL_FAVORITES, JSON.stringify([{
      providerId: 'old-provider', model: 'old-model', modelType: 'llm', label: 'old-model',
    }]))
    vi.mocked(api.modelFavorites.get).mockResolvedValue({
      initialized: true,
      favorites: [{ providerId: 'openai-1', model: 'gpt-test', modelType: 'llm', label: 'gpt-test' }],
    })
    const store = useProviderStore()
    store.listModelItems = vi.fn().mockResolvedValue([])
    const wrapper = mount(ProviderModelSelect, {
      props: {
        providerId: 'openai-1', modelValue: '',
        providers: [{ id: 'openai-1', name: 'OpenAI', type: 'openai', defaultModel: 'gpt-test' }],
      },
      global: { stubs: { Icon: true, teleport: true } },
    })
    await flushPromises()
    expect(JSON.parse(localStorage.getItem(SK_PROVIDER_MODEL_FAVORITES) || '[]'))
      .toMatchObject([{ providerId: 'openai-1', model: 'gpt-test' }])
    await wrapper.get('[role="combobox"]').trigger('click')
    expect(wrapper.text()).toContain('Favorites')
  })

  test('imports existing browser favorites when app storage is empty', async () => {
    localStorage.setItem(SK_PROVIDER_MODEL_FAVORITES, JSON.stringify([{
      providerId: 'openai-1', model: 'gpt-test', modelType: 'llm', label: 'gpt-test',
    }]))
    const store = useProviderStore()
    store.listModelItems = vi.fn().mockResolvedValue([])
    mount(ProviderModelSelect, {
      props: {
        providerId: 'openai-1', modelValue: '',
        providers: [{ id: 'openai-1', name: 'OpenAI', type: 'openai', defaultModel: 'gpt-test' }],
      },
      global: { stubs: { Icon: true, teleport: true } },
    })
    await flushPromises()
    expect(api.modelFavorites.save).toHaveBeenCalledWith([
      { providerId: 'openai-1', model: 'gpt-test', modelType: 'llm', label: 'gpt-test' },
    ])
  })

  test('reattaches pricing metadata to a favorited model row', async () => {
    localStorage.setItem(SK_PROVIDER_MODEL_FAVORITES, JSON.stringify([{
      providerId: 'openai-1',
      model: 'gpt-test',
      modelType: 'llm',
      label: 'gpt-test',
    }]))

    const store = useProviderStore()
    store.listModelItems = vi.fn().mockResolvedValue([{
      id: 'gpt-test',
      pricing: { prompt: 0.0000025, completion: 0.00001 },
      inputModalities: ['text', 'image'],
      outputModalities: ['text'],
    }])

    const wrapper = mount(ProviderModelSelect, {
      props: {
        providerId: 'openai-1',
        modelValue: 'gpt-test',
        providers: [{ id: 'openai-1', name: 'OpenAI', type: 'openai', defaultModel: 'gpt-test' }],
      },
      global: {
        stubs: { Icon: true, teleport: true },
      },
    })
    await flushPromises()

    expect(wrapper.get('[role="combobox"]').text()).not.toContain('$2.50')
    await wrapper.get('[role="combobox"]').trigger('click')

    const matchingRows = wrapper.findAll('[role="option"]')
      .filter((row) => row.text().includes('gpt-test'))
    expect(matchingRows.length).toBeGreaterThanOrEqual(2)
    expect(matchingRows[0].text()).toContain('$2.50 / $10.00')
    expect(matchingRows[0].text()).toContain('Understands images')
    expect(wrapper.get('[data-testid="model-details"]').text()).toContain('Input / Output: $2.50 / $10.00 per 1M tokens')
  })

  test('shows the OpenRouter rate and refreshes it after the cache expires', async () => {
    const now = vi.spyOn(Date, 'now')
    now.mockReturnValue(1_000_000)
    const store = useProviderStore()
    store.listModelItems = vi.fn()
      .mockResolvedValueOnce([{
        id: 'deepseek/deepseek-v4.1-flash',
        pricing: { prompt: 0.00000015, completion: 0.0000006 },
      }])
      .mockResolvedValueOnce([{
        id: 'deepseek/deepseek-v4.1-flash',
        pricing: { prompt: 0.00000015, completion: 0.0000005 },
      }])

    const wrapper = mount(ProviderModelSelect, {
      props: {
        providerId: 'openrouter-pricing', modelValue: '',
        providers: [{ id: 'openrouter-pricing', name: 'OpenRouter', type: 'openrouter', defaultModel: '' }],
      },
      global: { stubs: { Icon: true, teleport: true } },
    })
    await flushPromises()
    await wrapper.get('[role="combobox"]').trigger('click')
    expect(wrapper.findAll('[role="option"]')
      .find((row) => row.text().includes('deepseek-v4.1-flash'))?.text())
      .toContain('$0.15 / $0.60')

    await wrapper.get('[role="combobox"]').trigger('click')
    now.mockReturnValue(1_000_000 + 5 * 60 * 1000)
    await wrapper.get('[role="combobox"]').trigger('click')
    await flushPromises()
    expect(store.listModelItems).toHaveBeenCalledTimes(2)
    expect(wrapper.findAll('[role="option"]')
      .find((row) => row.text().includes('deepseek-v4.1-flash'))?.text())
      .toContain('$0.15 / $0.50')
    now.mockRestore()
  })

  test('persists the actual media model type from a combined selector', async () => {
    const store = useProviderStore()
    store.listModelItems = vi.fn().mockImplementation(async (_providerId, type) =>
      type === 'transcription'
        ? [{ id: 'speech/model', outputModalities: ['transcription'], pricing: { prompt: 0.001 } }]
        : []
    )

    const wrapper = mount(ProviderModelSelect, {
      props: {
        providerId: 'openrouter-1',
        modelValue: 'speech/model',
        providers: [{ id: 'openrouter-1', name: 'OpenRouter', type: 'openrouter', defaultModel: 'text/model' }],
        modelTypes: ['llm', 'image', 'video', 'transcription'],
      },
      global: { stubs: { Icon: true, teleport: true } },
    })
    await flushPromises()
    expect(wrapper.get('[role="combobox"]').text()).toContain('model')
    expect(wrapper.get('[role="combobox"]').text()).not.toContain('speech/model')
    await wrapper.get('[role="combobox"]').trigger('click')
    const row = wrapper.findAll('[role="option"]')
      .find((option) => (option.attributes('data-value') || '').includes('speech/model'))!
    expect(row.text()).toContain('speech')
    expect(row.text()).toContain('$')
    await row.get('[aria-label="Add to favorites"]').trigger('click')

    expect(JSON.parse(localStorage.getItem(SK_PROVIDER_MODEL_FAVORITES) || '[]')).toMatchObject([
      { providerId: 'openrouter-1', model: 'speech/model', modelType: 'transcription' },
    ])
  })

  test('shortens agent and provider defaults and shows the vendor separately', async () => {
    const store = useProviderStore()
    store.listModelItems = vi.fn().mockResolvedValue([])

    const wrapper = mount(ProviderModelSelect, {
      props: {
        providerId: '',
        modelValue: '',
        providers: [{
          id: 'openrouter-1',
          name: 'OpenRouter',
          type: 'openrouter',
          defaultModel: 'deepseek/deepseek-v4-flash-0731',
        }],
        includeDefault: true,
        defaultLabel: 'deepseek/deepseek-v4-flash-0731',
      },
      global: { stubs: { Icon: true, teleport: true } },
    })
    await flushPromises()

    expect(wrapper.get('[role="combobox"]').text()).toContain('deepseek-v4-flash-0731')
    expect(wrapper.get('[role="combobox"]').text()).not.toContain('deepseek/deepseek-v4-flash-0731')

    await wrapper.get('[role="combobox"]').trigger('click')
    expect(wrapper.findAll('[role="option"]')[0].text()).toMatch(/^deepseek-v4-flash-0731\s*deepseek$/)

    await wrapper.setProps({ providerId: 'openrouter-1' })
    expect(wrapper.get('[role="combobox"]').text())
      .toContain('deepseek-v4-flash-0731')
    expect(wrapper.get('[role="combobox"]').text())
      .not.toContain('deepseek/deepseek-v4-flash-0731')

    expect(wrapper.get('[role="combobox"]').text()).not.toContain('OpenRouter')
    const defaultTriggerLabel = wrapper.get('[role="combobox"]').text()
    await wrapper.setProps({ modelValue: 'deepseek/deepseek-v4-flash-0731' })
    expect(wrapper.get('[role="combobox"]').text()).toBe(defaultTriggerLabel)

    const providerDefault = wrapper.findAll('[role="option"]')
      .find((option) => option.text().includes('OpenRouter'))!
    expect(providerDefault.text()).toContain('deepseek-v4-flash-0731')
    expect(providerDefault.text()).toContain('Default')
  })

  test('omits a chat provider default from reranker choices', async () => {
    const store = useProviderStore()
    store.listModelItems = vi.fn().mockResolvedValue([{ id: 'cohere/rerank-v3.5' }])
    const wrapper = mount(ProviderModelSelect, {
      props: {
        providerId: 'openrouter-1', modelValue: 'cohere/rerank-v3.5',
        providers: [{ id: 'openrouter-1', name: 'OpenRouter', type: 'openrouter', defaultModel: 'deepseek/deepseek-v4-flash' }],
        modelType: 'reranker', includeProviderDefault: false, onlyShowAvailableModels: true,
      },
      global: { stubs: { Icon: true, teleport: true } },
    })
    await flushPromises()
    await wrapper.get('[role="combobox"]').trigger('click')
    const options = wrapper.findAll('[role="option"]').map(option => option.text())
    expect(options).toHaveLength(1)
    expect(options[0]).toContain('rerank-v3.5')
    expect(options.join(' ')).not.toContain('deepseek')
  })

  test('hides disabled providers unless one is already selected', async () => {
    const store = useProviderStore()
    store.listModelItems = vi.fn().mockImplementation(async (providerId: string) => [{ id: `${providerId}-model` }])
    const providers = [
      { id: 'on', name: 'Enabled', type: 'openai' as const, defaultModel: 'on-model' },
      { id: 'off', name: 'Disabled', type: 'openai' as const, defaultModel: 'off-model', enabled: false },
    ]
    const wrapper = mount(ProviderModelSelect, {
      props: { providerId: '', modelValue: '', providers },
      global: { stubs: { Icon: true, teleport: true } },
    })
    await flushPromises()
    await wrapper.get('[role="combobox"]').trigger('click')
    const options = wrapper.findAll('[role="option"]').map(option => option.text()).join(' ')
    expect(options).toContain('on-model')
    expect(options).not.toContain('off-model')
    expect(store.listModelItems).not.toHaveBeenCalledWith('off', expect.anything(), expect.anything())

    await wrapper.setProps({ providerId: 'off', modelValue: 'off-model' })
    await flushPromises()
    expect(wrapper.findAll('[role="option"]').map(option => option.text()).join(' ')).toContain('off-model')
  })

  test('does not let another mounted selector overwrite a versioned favorite', async () => {
    localStorage.setItem(SK_PROVIDER_MODEL_FAVORITES, JSON.stringify([{
      providerId: 'deepseek-provider',
      model: 'deepseek-v4-flash',
      modelType: 'llm',
      label: 'deepseek-v4-flash',
    }]))

    const store = useProviderStore()
    store.listModelItems = vi.fn().mockResolvedValue([
      { id: 'deepseek-v4-flash' },
      { id: 'deepseek-v4-flash-0731' },
      { id: 'another-model' },
    ])
    const mountSelector = () => mount(ProviderModelSelect, {
      props: {
        providerId: 'deepseek-provider',
        modelValue: '',
        providers: [{
          id: 'deepseek-provider',
          name: 'DeepSeek',
          type: 'openai',
          defaultModel: 'deepseek-v4-flash',
        }],
      },
      global: { stubs: { Icon: true, teleport: true } },
    })

    const first = mountSelector()
    const second = mountSelector()
    await flushPromises()

    await first.get('[role="combobox"]').trigger('click')
    const versionedRow = first.findAll('[role="option"]')
      .find((option) => option.text().includes('deepseek-v4-flash-0731'))!
    await versionedRow.get('[aria-label="Add to favorites"]').trigger('click')

    await second.get('[role="combobox"]').trigger('click')
    const syncedVersionedRow = second.findAll('[role="option"]')
      .find((option) => option.text().includes('deepseek-v4-flash-0731'))!
    expect(syncedVersionedRow.get('button').attributes('aria-label'))
      .toBe('Remove from favorites')

    const anotherRow = second.findAll('[role="option"]')
      .find((option) => option.text().includes('another-model'))!
    await anotherRow.get('[aria-label="Add to favorites"]').trigger('click')

    const storedModels = JSON.parse(
      localStorage.getItem(SK_PROVIDER_MODEL_FAVORITES) || '[]',
    ).map((favorite: { model: string }) => favorite.model)
    expect(storedModels).toEqual([
      'deepseek-v4-flash',
      'deepseek-v4-flash-0731',
      'another-model',
    ])

    first.unmount()
    second.unmount()
  })

  test('renders a small window of a large model list and still finds distant models', async () => {
    const store = useProviderStore()
    store.listModelItems = vi.fn().mockResolvedValue(
      Array.from({ length: 1000 }, (_, index) => ({ id: `model-${String(index).padStart(4, '0')}` })),
    )
    const wrapper = mount(ProviderModelSelect, {
      props: {
        providerId: 'large-provider', modelValue: '',
        providers: [{ id: 'large-provider', name: 'Large Provider', type: 'openai', defaultModel: '' }],
      },
      global: { stubs: { Icon: true, teleport: true } },
    })
    await flushPromises()
    await wrapper.get('[role="combobox"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[role="option"]').length).toBeLessThan(50)

    const scroller = wrapper.get('[role="listbox"]')
    ;(scroller.element as HTMLElement).scrollTop = 900 * 46
    await scroller.trigger('scroll')
    expect(wrapper.text()).toContain('model-0900')
    expect(wrapper.findAll('[role="option"]').length).toBeLessThan(50)

    await wrapper.get('input[placeholder="Search…"]').setValue('model-0999')
    expect(wrapper.findAll('[role="option"]')).toHaveLength(1)
    await wrapper.get('[role="option"]').trigger('click')
    expect(wrapper.emitted('change')?.[0]).toEqual([{ providerId: 'large-provider', model: 'model-0999' }])
    wrapper.unmount()
  })

  test('keeps a minimum-width dropdown stable as virtual rows change', async () => {
    const store = useProviderStore()
    store.listModelItems = vi.fn().mockResolvedValue([{ id: 'short' }, { id: 'a-much-longer-model-name' }])
    const wrapper = mount(ProviderModelSelect, {
      props: {
        providerId: 'width-provider', modelValue: '',
        providers: [{ id: 'width-provider', name: 'Provider', type: 'openai', defaultModel: '' }],
      },
      global: { stubs: { Icon: true, teleport: true } },
    })
    await flushPromises()
    await wrapper.get('[role="combobox"]').trigger('click')
    const panel = wrapper.get('[role="listbox"]').element.parentElement!
    expect([...panel.classList]).toContain('w-[32rem]')
    wrapper.unmount()
  })
})

describe('ProviderModelSelect filters', () => {
  const catalog: Record<string, ModelListItem[]> = {
    llm: [
      { id: 'a/large', contextLength: 1_048_576, supportsToolCalls: true, inputModalities: ['text', 'image'], pricing: { prompt: 0.000004, completion: 0.00002 } },
      { id: 'b/gratis', contextLength: 32_000, pricing: { prompt: 0, completion: 0 } },
      { id: 'c/small', contextLength: 8_192, pricing: { prompt: 0.0000001, completion: 0.0000004 } },
      { id: 'd/router', pricing: { prompt: -1, completion: -1 } },
      { id: 'e/mystery' },
    ],
    image: [{ id: 'f/painter', outputModalities: ['image'], pricing: { image: 0.04 } }],
    embedding: [
      { id: 'g/vectors', pricing: { prompt: 0.00000002, completion: 0 } },
      { id: 'h/free-vectors', pricing: { prompt: 0, completion: 0 } },
    ],
    transcription: [
      { id: 'i/scribe', outputModalities: ['transcription'], pricing: { prompt: 0, completion: 0, skus: { per_audio_minute: 0.0015 } } },
      { id: 'j/free-scribe', outputModalities: ['transcription'], pricing: { prompt: 0, completion: 0 } },
    ],
  }
  const openrouter = { id: 'or', name: 'OpenRouter', type: 'openrouter' as const, defaultModel: '' }

  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    vi.spyOn(api.modelFavorites, 'get').mockResolvedValue({ favorites: [], initialized: false })
    vi.spyOn(api.modelFavorites, 'save').mockImplementation(async favorites => ({ favorites }))
    useProviderStore().listModelItems = vi.fn(async (_id: string, type?: string) => catalog[type ?? 'llm'] ?? [])
  })

  async function openPicker(props: Record<string, unknown> = {}) {
    const wrapper = mount(ProviderModelSelect, {
      props: { providerId: '', modelValue: '', providers: [openrouter], includeProviderDefault: false, ...props },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    await wrapper.get('[role="combobox"]').trigger('click')
    await flushPromises()
    const rows = () => wrapper.findAll('[role="option"]').map(row => JSON.parse(row.attributes('data-value')!).model as string)
    const button = (name: string) => wrapper.findAll('button').find(item => item.text() === name)!
    const highlighted = () => wrapper.get('[data-testid="model-details"]').text()
    const search = wrapper.get('input')
    return { wrapper, rows, button, highlighted, search }
  }

  async function sortBy(wrapper: Awaited<ReturnType<typeof openPicker>>['wrapper'], label: string) {
    await wrapper.get('[aria-haspopup="menu"]').trigger('click')
    await wrapper.findAll('[role="menuitemradio"]').find(item => item.text().startsWith(label))!.trigger('click')
  }

  test('shows only free models, and all of them again after reopening', async () => {
    const { wrapper, rows, button } = await openPicker()
    await button('Free').trigger('click')
    expect(rows()).toEqual(['b/gratis'])
    expect(button('Free').attributes('aria-pressed')).toBe('true')

    const trigger = wrapper.get('[role="combobox"]')
    await trigger.trigger('click')
    await trigger.trigger('click')
    expect(rows()).toHaveLength(5)
  })

  test('counts local models as free, but not the ones Ollama hosts', async () => {
    useProviderStore().listModelItems = vi.fn(async () => [{ id: 'llama:8b' }, { id: 'big-model:cloud' }])
    const { rows, button } = await openPicker({ providers: [{ ...openrouter, type: 'ollama' }] })
    await button('Free').trigger('click')
    expect(rows()).toEqual(['llama:8b'])
  })

  test('filters by model type and combines it with the search', async () => {
    const { rows, button, search } = await openPicker({ modelTypes: ['llm', 'image', 'video'] })
    expect(button('Video')).toBeUndefined()
    await button('Image').trigger('click')
    expect(rows()).toEqual(['f/painter'])
    await search.setValue('gratis')
    expect(rows()).toEqual([])
    await button('Clear filters').trigger('click')
    expect(rows()).toEqual(['b/gratis'])
  })

  test('finds models by what they cost and can do', async () => {
    const { rows, search } = await openPicker()
    await search.setValue('free')
    expect(rows()).toEqual(['b/gratis'])
    await search.setValue('vision')
    expect(rows()).toEqual(['a/large'])
  })

  test('sorts by price and context, with unknown values last, and remembers it', async () => {
    const { wrapper, rows } = await openPicker({ modelTypes: ['llm', 'image'] })
    await sortBy(wrapper, 'Price')
    expect(rows()).toEqual(['b/gratis', 'c/small', 'a/large', 'f/painter', 'd/router', 'e/mystery'])
    await sortBy(wrapper, 'Context')
    expect(rows().slice(0, 3)).toEqual(['a/large', 'b/gratis', 'c/small'])
    wrapper.unmount()
    expect((await openPicker()).rows()[0]).toBe('a/large')
  })

  test.each([
    ['embedding', '$0.02', ['h/free-vectors']],
    ['transcription', '$0.0015/min', ['j/free-scribe']],
  ])('offers prices and the free filter for %s models', async (modelType, price, free) => {
    const { wrapper, rows, button } = await openPicker({ modelType, onlyShowAvailableModels: true })
    expect(wrapper.findAll('[role="option"]').map(row => row.text()).join(' ')).toContain(price)
    await button('Free').trigger('click')
    expect(rows()).toEqual(free)
  })

  test('a filter never hides the chosen model in the closed field', async () => {
    const { wrapper, button } = await openPicker({ providerId: 'or', modelValue: 'a/large' })
    await button('Free').trigger('click')
    expect(wrapper.get('[role="combobox"]').text()).toBe('large')
    expect(wrapper.get('[role="combobox"]').find('img').exists()).toBe(true)
  })

  test('Shift+Enter adds a favorite and the same model stays highlighted', async () => {
    const { wrapper, highlighted, search } = await openPicker()
    await search.trigger('keydown', { key: 'ArrowDown' })
    expect(highlighted()).toContain('a/large')
    await search.trigger('keydown', { key: 'Enter', shiftKey: true })
    await flushPromises()
    expect(wrapper.text()).toContain('Favorites')
    expect(highlighted()).toContain('a/large')
    await search.trigger('keydown', { key: 'ArrowDown' })
    expect(highlighted()).toContain('e/mystery')
    await search.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('change')).toEqual([[{ providerId: 'or', model: 'e/mystery' }]])
  })

  test('shows names instead of ids, in the closed field too, and still finds ids', async () => {
    useProviderStore().listModelItems = vi.fn(async () => [
      { id: 'z-ai/glm-5.3', name: 'Z.AI: GLM 5.3' },
      { id: 'openai/gpt-6-luna', name: 'OpenAI: GPT-6 Luna' },
      { id: 'host/one', name: 'Twin' },
      { id: 'host/two', name: 'Twin' },
    ])
    const { wrapper, rows, search } = await openPicker({ providerId: 'or', modelValue: 'openai/gpt-6-luna' })
    expect(wrapper.get('[role="combobox"]').text()).toBe('GPT-6 Luna')
    const texts = wrapper.findAll('[role="option"]').map(row => row.text())
    expect(texts[0]).toMatch(/^GLM 5\.3\s*Z\.AI/)
    // The same name twice would be a guess.
    expect(texts[2]).toContain('host/one')
    expect(texts[3]).toContain('host/two')
    await search.setValue('openai/gpt-6')
    expect(rows()).toEqual(['openai/gpt-6-luna'])
  })

  test('sorts by release date and shows it, where dates are known', async () => {
    useProviderStore().listModelItems = vi.fn(async () => [
      { id: 'x/alpha' }, { id: 'x/beta', releasedAt: '2025-04' }, { id: 'x/gamma', releasedAt: '2026-11-18' },
    ])
    const { wrapper, rows } = await openPicker()
    await sortBy(wrapper, 'Release date')
    expect(rows()).toEqual(['x/gamma', 'x/beta', 'x/alpha'])
    expect(wrapper.findAll('[role="option"]').map(row => row.text())).toEqual([
      expect.stringContaining('Nov 2026'), expect.stringContaining('Apr 2025'), expect.not.stringContaining('20'),
    ])
    await wrapper.findAll('[role="option"]')[0].trigger('mousemove')
    expect(wrapper.get('[data-testid="model-details"]').text()).toContain('Released Nov 18, 2026')
  })

  test('does not offer release dates when no model has one', async () => {
    const { wrapper } = await openPicker()
    await wrapper.get('[aria-haspopup="menu"]').trigger('click')
    const item = wrapper.findAll('[role="menuitemradio"]').find(entry => entry.text().startsWith('Release date'))!
    expect(item.attributes('disabled')).toBeDefined()
  })

  test('keeps the recommended model available when the provider does not list it', async () => {
    const { wrapper, rows } = await openPicker({ providerId: 'or', modelValue: 'c/small', recommendedModel: 'z/best' })
    expect(rows()).toEqual(['z/best', 'b/gratis', 'a/large', 'e/mystery', 'd/router', 'c/small'])
    expect(wrapper.get('[role="option"]').text()).toContain('Recommended')
  })
})
