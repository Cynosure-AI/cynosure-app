import { flushPromises, shallowMount } from '@vue/test-utils'
import { afterEach, expect, test, vi } from 'vitest'
import { ref } from 'vue'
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
  push: vi.fn(),
  askDiscard: vi.fn(),
  guard: undefined as undefined | ((to: { query: Record<string, string> }, from: { query: Record<string, string> }) => unknown),
}))

vi.mock('../../composables/useConfirm', () => ({ askDiscard: mocks.askDiscard }))
vi.mock('vue-router', () => ({
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: (guard: typeof mocks.guard) => { mocks.guard = guard },
  useRoute: () => route,
  useRouter: () => ({ replace: mocks.replace, push: mocks.push }),
}))

const wide = ref(true)
vi.mock('@vueuse/core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@vueuse/core')>(),
  useMediaQuery: () => wide,
}))

function mountSettings() {
  return shallowMount(SettingsView, { global: { stubs: { Teleport: true } } })
}

type Settings = ReturnType<typeof mountSettings>
const navigationShown = (wrapper: Settings) => wrapper.get('nav').element.style.display !== 'none'
const contentShown = (wrapper: Settings) => wrapper.get('main').element.style.display !== 'none'

afterEach(() => {
  mocks.replace.mockReset()
  mocks.push.mockReset()
  wide.value = true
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
  wide.value = false
  route.query = { category: 'backup' }
  const scrollTo = vi.fn()
  HTMLElement.prototype.scrollTo = scrollTo
  const scrollIntoView = vi.fn()
  HTMLElement.prototype.scrollIntoView = scrollIntoView

  const wrapper = mountSettings()
  await flushPromises()

  expect(contentShown(wrapper)).toBe(true)
  expect(navigationShown(wrapper)).toBe(false)
  expect(wrapper.find('#settings-backup').exists()).toBe(true)
  // Scrolling the section into view would hide it under the sticky page header.
  expect(scrollIntoView).not.toHaveBeenCalled()
  expect(scrollTo).toHaveBeenCalledWith({ top: 0 })
  wrapper.unmount()
})

test('opening settings without a category starts at the category list on phones', async () => {
  wide.value = false
  const wrapper = mountSettings()
  await flushPromises()
  expect(navigationShown(wrapper)).toBe(true)
  expect(contentShown(wrapper)).toBe(false)

  // General is already the active category, so the address does not change.
  await wrapper.findAll('nav button').find(button => button.text() === 'General')!.trigger('click')
  expect(navigationShown(wrapper)).toBe(false)
  expect(contentShown(wrapper)).toBe(true)
  wrapper.unmount()
})

test('the navigation goes into the sidebar and stays beside the content', async () => {
  const wrapper = mountSettings()
  await flushPromises()
  expect(navigationShown(wrapper)).toBe(true)
  expect(contentShown(wrapper)).toBe(true)
  expect(wrapper.get('nav [aria-current="page"]').text()).toBe('General')
  wrapper.unmount()
})

test('Escape leaves settings, but not from a field or while a dialog is open', async () => {
  const wrapper = mountSettings()
  await flushPromises()
  const escape = (target: EventTarget) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))

  const field = document.body.appendChild(document.createElement('input'))
  escape(field)
  field.remove()
  const dialog = document.body.appendChild(document.createElement('div'))
  dialog.setAttribute('aria-modal', 'true')
  escape(document.body)
  dialog.remove()
  // What a menu or dialog does with the Escape that closes it.
  document.addEventListener('keydown', event => event.preventDefault(), { once: true })
  escape(document.body)
  expect(mocks.push).not.toHaveBeenCalled()

  escape(document.body)
  expect(mocks.push).toHaveBeenCalledWith('/chat')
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
