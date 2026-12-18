import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { loginRequired } from './api/http'
import AppRoot from './AppRoot.vue'

vi.mock('./App.vue', () => ({ default: { template: '<div>The app</div>' } }))

beforeEach(() => { loginRequired.value = false })
afterEach(() => { vi.unstubAllGlobals() })

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

async function start(fetch: () => Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(fetch))
  const wrapper = mount(AppRoot, { global: { plugins: [createPinia()], stubs: { Icon: true } } })
  expect(wrapper.text()).toBe('')
  await flushPromises()
  return wrapper
}

test('shows the login instead of the app', async () => {
  const wrapper = await start(async () => reply(200, { passwordSet: true, signedIn: false, desktop: false }))
  expect(wrapper.text()).toContain('Sign in to Cynosure')
  expect(wrapper.text()).not.toContain('The app')
})

test('shows the app when signed in, and the login once the session has ended', async () => {
  const wrapper = await start(async () => reply(200, { passwordSet: true, signedIn: true, desktop: false }))
  expect(wrapper.text()).toBe('The app')
  vi.stubGlobal('fetch', vi.fn(async () => reply(401, { error: 'Sign in', loginRequired: true })))
  const { get } = await import('./api/http')
  await expect(get('/api/providers')).rejects.toThrow('Sign in')
  await flushPromises()
  expect(wrapper.text()).not.toContain('The app')
})

test('still opens while the server is not reachable', async () => {
  const wrapper = await start(async () => { throw new TypeError('Failed to fetch') })
  expect(wrapper.text()).toBe('The app')
})
