import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import DesktopSettings from './DesktopSettings.vue'

const electron = {
  getGlobalHotkey: vi.fn(),
  setGlobalHotkey: vi.fn(),
  setGlobalHotkeyEnabled: vi.fn(),
  getAutostart: vi.fn(),
  setAutostart: vi.fn(),
}

async function mountSettings(): Promise<VueWrapper> {
  const wrapper = mount(DesktopSettings, {
    props: { visibleSections: ['global-hotkey'] },
    global: { stubs: { Icon: true } },
  })
  await flushPromises()
  return wrapper
}

const toggle = (wrapper: VueWrapper) => wrapper.get('[role="switch"]')
const recorder = (wrapper: VueWrapper) => wrapper.get('button.font-mono')

describe('DesktopSettings global shortcut', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    electron.getAutostart.mockResolvedValue({ enabled: false })
    vi.stubGlobal('electron', electron)
  })
  afterEach(() => vi.unstubAllGlobals())

  test('turning the shortcut off keeps its keys and locks the recorder', async () => {
    electron.getGlobalHotkey.mockResolvedValue({ enabled: true, success: true, accelerator: 'Alt+N' })
    electron.setGlobalHotkeyEnabled.mockResolvedValue({ enabled: false, success: true, accelerator: 'Alt+N' })
    const wrapper = await mountSettings()
    expect(toggle(wrapper).attributes('aria-checked')).toBe('true')

    await toggle(wrapper).trigger('click')
    await flushPromises()

    expect(electron.setGlobalHotkeyEnabled).toHaveBeenCalledWith(false)
    expect(toggle(wrapper).attributes('aria-checked')).toBe('false')
    expect(recorder(wrapper).text()).toBe('Alt + N')
    expect(recorder(wrapper).attributes('disabled')).toBeDefined()
  })

  test('a shortcut that cannot be registered stays on so another can be chosen', async () => {
    electron.getGlobalHotkey.mockResolvedValue({ enabled: false, success: true, accelerator: 'Alt+N' })
    electron.setGlobalHotkeyEnabled.mockResolvedValue({ enabled: true, success: false, accelerator: 'Alt+N', error: 'Already used.' })
    const wrapper = await mountSettings()

    await toggle(wrapper).trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Already used.')
    expect(recorder(wrapper).attributes('disabled')).toBeUndefined()
  })
})
