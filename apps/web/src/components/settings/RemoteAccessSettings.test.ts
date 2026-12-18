import { flushPromises, mount } from '@vue/test-utils'
import type { RemoteAccessStatus } from '@shared/types'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../../api/client'
import { mountConfirmDialog } from '../../test/confirm'
import RemoteAccessSettings from './RemoteAccessSettings.vue'

const off: RemoteAccessStatus = { available: true, enabled: false, url: null, problem: null }
const on: RemoteAccessStatus = { available: true, enabled: true, url: 'https://pc.example.ts.net', problem: null }

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

async function open(status: RemoteAccessStatus) {
  vi.spyOn(api.remoteAccess, 'get').mockResolvedValue(status)
  const wrapper = mount(RemoteAccessSettings, { global: { stubs: { Icon: true } } })
  await flushPromises()
  return wrapper
}

test('turns on and shows the address', async () => {
  const setEnabled = vi.spyOn(api.remoteAccess, 'setEnabled').mockResolvedValue(on)
  const wrapper = await open(off)
  await wrapper.get('[role="switch"]').trigger('click')
  await flushPromises()
  expect(setEnabled).toHaveBeenCalledWith(true)
  expect(wrapper.get('a').attributes('href')).toBe(on.url)
  expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe('true')
})

test('stays off and shows the command when Tailscale needs permission', async () => {
  vi.spyOn(api.remoteAccess, 'setEnabled').mockResolvedValue({
    ...off, problem: { message: 'Run this once.', command: 'sudo tailscale set --operator=me' },
  })
  const wrapper = await open(off)
  await wrapper.get('[role="switch"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('[role="alert"]').text()).toContain('sudo tailscale set --operator=me')
  expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe('false')
  expect(wrapper.get('[role="switch"]').attributes('disabled')).toBeUndefined()
})

test('cannot be turned on without Tailscale', async () => {
  const wrapper = await open({ ...off, available: false, problem: { message: 'Not installed.', link: 'https://tailscale.com/download' } })
  expect(wrapper.get('[role="switch"]').attributes('disabled')).toBeDefined()
  expect(wrapper.get('a').attributes('href')).toBe('https://tailscale.com/download')
  expect(wrapper.text()).toContain('Check again')
})

test('asks before cutting off the page it is used from', async () => {
  const setEnabled = vi.spyOn(api.remoteAccess, 'setEnabled').mockResolvedValue(off)
  const wrapper = await open({ ...on, url: `https://${window.location.host}` })
  const question = mountConfirmDialog()
  await wrapper.get('[role="switch"]').trigger('click')
  await flushPromises()
  expect(setEnabled).not.toHaveBeenCalled()
  await question.click('Turn off')
  expect(setEnabled).toHaveBeenCalledWith(false)
})
