import { flushPromises, mount } from '@vue/test-utils'
import type { RemoteAccessStatus } from '@shared/types'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../../api/client'
import { mountConfirmDialog } from '../../test/confirm'
import RemoteAccessSettings from './RemoteAccessSettings.vue'

const off: RemoteAccessStatus = { available: true, enabled: false, url: null, public: false, port: 3099, problem: null }
const on: RemoteAccessStatus = { ...off, enabled: true, url: 'https://pc.example.ts.net' }

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

async function open(status: RemoteAccessStatus, passwordSet = false, visibleSections: string[] = []) {
  vi.spyOn(api.login, 'status').mockResolvedValue({ passwordSet, signedIn: true, desktop: false })
  vi.spyOn(api.remoteAccess, 'get').mockResolvedValue(status)
  const wrapper = mount(RemoteAccessSettings, { props: { visibleSections }, global: { stubs: { Icon: true } } })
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

test('warns without a password and lists what public access needs', async () => {
  const unprotected = await open(on)
  expect(unprotected.text()).toContain('No login password is set')
  // Folded away until it is asked for, or in use.
  expect(unprotected.text()).not.toContain('tailscale funnel')
  await unprotected.setProps({ visibleSections: ['public-access'] })
  expect(unprotected.text()).toContain('tailscale funnel --bg 3099')
  unprotected.unmount()
  const open443 = await open({ ...on, public: true }, true)
  expect(open443.text()).not.toContain('No login password is set')
  expect(open443.text()).toContain('This address is public')
  expect(open443.findAll('ol li').every(step => step.text().includes('Done'))).toBe(true)
})
