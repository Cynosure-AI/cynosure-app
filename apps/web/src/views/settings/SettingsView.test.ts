import { flushPromises, shallowMount } from '@vue/test-utils'
import { afterEach, expect, test, vi } from 'vitest'
import SettingsView from './SettingsView.vue'
import McpSettings from '../../components/settings/McpSettings.vue'
import ToolSettings from '../../components/settings/ToolSettings.vue'
import ChatSettings from '../../components/settings/ChatSettings.vue'
import MemorySettings from '../../components/settings/MemorySettings.vue'
import RemoteAccessSettings from '../../components/settings/RemoteAccessSettings.vue'
import SpeechToTextSettings from '../../components/settings/SpeechToTextSettings.vue'

const route = vi.hoisted(() => ({ query: {} as Record<string, string> }))
const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  askDiscard: vi.fn(),
  guard: undefined as undefined | ((to: { query: Record<string, string> }, from: { query: Record<string, string> }) => unknown),
}))

vi.mock('../../composables/useConfirm', () => ({ askDiscard: mocks.askDiscard }))
vi.mock('vue-router', () => ({
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: (guard: typeof mocks.guard) => { mocks.guard = guard },
  useRoute: () => route,
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
}))

const ResponsiveSectionLayout = {
  props: ['detailOpen'],
  template: '<div :data-detail-open="String(detailOpen)"><slot name="sidebar" /><slot /></div>',
}

function mountSettings() {
  return shallowMount(SettingsView, { global: { stubs: { Teleport: true, ResponsiveSectionLayout } } })
}

afterEach(() => {
  mocks.replace.mockReset()
  route.query = {}
})

test('settings search discovers the experimental Dream section in Memory', async () => {
  route.query = { category: 'memory', search: 'dream' }
  const wrapper = mountSettings()
  await flushPromises()
  expect(wrapper.getComponent(MemorySettings).props('visibleSections')).toContain('dream-mode')
  wrapper.unmount()
})

test('a link to a category opens that category from the top of the content pane', async () => {
  route.query = { category: 'backup' }
  const scrollTo = vi.fn()
  HTMLElement.prototype.scrollTo = scrollTo
  const scrollIntoView = vi.fn()
  HTMLElement.prototype.scrollIntoView = scrollIntoView

  const wrapper = mountSettings()
  await flushPromises()

  expect(wrapper.find('[data-detail-open]').attributes('data-detail-open')).toBe('true')
  expect(wrapper.find('#settings-backup').exists()).toBe(true)
  // Scrolling the section into view would hide its heading under the sticky search bar.
  expect(scrollIntoView).not.toHaveBeenCalled()
  expect(scrollTo).toHaveBeenCalledWith({ top: 0 })
  wrapper.unmount()
})

test('opening settings without a category starts at the category list on narrow screens', async () => {
  const wrapper = mountSettings()
  await flushPromises()

  expect(wrapper.find('[data-detail-open]').attributes('data-detail-open')).toBe('false')
  wrapper.unmount()
})

test.each(['mcp', 'tools'])('searching "%s" lists the MCP and tool sections as links', async (search) => {
  route.query = { category: 'general', search }
  const wrapper = mountSettings()
  await flushPromises()

  expect(wrapper.find('#settings-mcp').exists()).toBe(true)
  expect(wrapper.find('#settings-speech-to-text').exists()).toBe(false)
  // These are pages of their own, so a search only links to them.
  expect(wrapper.findComponent(McpSettings).exists()).toBe(false)
  expect(wrapper.findComponent(ToolSettings).exists()).toBe(false)

  await wrapper.findAll('#settings-mcp button').find(button => button.text().includes('Discover servers'))!.trigger('click')
  expect(mocks.replace).toHaveBeenLastCalledWith({ query: { category: 'mcp', panel: 'browse' } })
  wrapper.unmount()
})

test.each(['helper model', 'title model', 'curation model', 'reviewer model'])('searching "%s" finds the Models page', async (search) => {
  route.query = { category: 'general', search }
  const wrapper = mountSettings()
  await flushPromises()
  expect(wrapper.get('main section').attributes('id')).toBe('settings-models')
  wrapper.unmount()
})

test('asks before leaving an edited server for another part of Settings', async () => {
  route.query = { category: 'mcp', server: 'github' }
  const wrapper = mountSettings()
  await flushPromises()
  const leave = () => mocks.guard!({ query: { category: 'mcp' } }, { query: route.query })

  expect(await leave()).toBe(true)
  expect(mocks.askDiscard).not.toHaveBeenCalled()

  wrapper.getComponent(McpSettings).vm.$emit('dirty-change', true)
  expect(await mocks.guard!({ query: { ...route.query, panel: 'browse' } }, { query: route.query })).toBe(true)
  mocks.askDiscard.mockResolvedValueOnce(false)
  expect(await leave()).toBe(false)
  mocks.askDiscard.mockResolvedValueOnce(true)
  expect(await leave()).toBe(true)
  expect(mocks.askDiscard).toHaveBeenCalledTimes(2)
  wrapper.unmount()
})

test('lists every category once, under a named group', async () => {
  const wrapper = mountSettings()
  await flushPromises()
  const groups = wrapper.findAll('nav [role="group"]').map(group => ({
    name: wrapper.get(`#${group.attributes('aria-labelledby')}`).text(),
    items: group.findAll('button').map(button => button.text()),
  }))
  expect(groups.map(group => group.name)).toEqual(['Personal', 'AI', 'Tools & connections', 'Access & data'])
  expect(groups[1].items).toEqual(['Providers', 'Models', 'Memory'])
  expect(groups.flatMap(group => group.items)).toHaveLength(15)
  wrapper.unmount()
})

test.each([
  ['embedding model', MemorySettings, 'embedding-model'],
  ['reranker', MemorySettings, 'reranker'],
  ['context strategy', ChatSettings, 'context-strategy'],
  ['quantization', SpeechToTextSettings, 'voice-model'],
  ['funnel', RemoteAccessSettings, 'public-access'],
])('the technical name "%s" still finds the renamed setting', async (search, component, section) => {
  route.query = { category: 'general', search }
  const wrapper = mountSettings()
  await flushPromises()
  expect(wrapper.getComponent(component as typeof MemorySettings).props('visibleSections')).toContain(section)
  wrapper.unmount()
})
