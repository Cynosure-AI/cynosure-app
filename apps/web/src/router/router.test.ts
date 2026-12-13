import { beforeEach, describe, expect, test, vi } from 'vitest'
import { SK_ONBOARDING_COMPLETE } from '@/utils/storage-keys'

describe('router onboarding guard', () => {
  beforeEach(() => {
    vi.resetModules()
    localStorage.clear()
    window.history.replaceState({}, '', '/')
  })

  test('redirects a new installation to onboarding', async () => {
    const { default: router } = await import('./index')
    await router.push('/settings')
    expect(router.currentRoute.value.name).toBe('onboarding')
  })

  test('allows normal navigation after onboarding is complete', async () => {
    localStorage.setItem(SK_ONBOARDING_COMPLETE, 'true')
    const { default: router } = await import('./index')
    await router.push('/settings')
    expect(router.currentRoute.value.name).toBe('settings')
  })

  test('exposes the library workspace route and redirects legacy library URLs', async () => {
    localStorage.setItem(SK_ONBOARDING_COMPLETE, 'true')
    const { default: router } = await import('./index')
    await router.push('/library')
    expect(router.currentRoute.value.name).toBe('library')
    expect(router.currentRoute.value.path).toBe('/library')

    for (const old of ['/library/generated', '/artifacts/generated']) {
      await router.push('/agents')
      await router.push(old)
      expect(router.currentRoute.value.name).toBe('library')
      expect(router.currentRoute.value.path).toBe('/library')
    }

    await router.push('/artifacts/uploads')
    expect(router.currentRoute.value.name).toBe('library')
    expect(router.currentRoute.value.path).toBe('/library/uploads')
  })

  test('/artifacts opens the Library on its artifacts, with a page per artifact', async () => {
    localStorage.setItem(SK_ONBOARDING_COMPLETE, 'true')
    const { default: router } = await import('./index')
    await router.push('/artifacts?project=p1')
    expect(router.currentRoute.value.fullPath).toBe('/library/artifacts?project=p1')
    await router.push('/artifacts/abc123')
    expect(router.currentRoute.value.name).toBe('artifact-detail')
    expect(router.currentRoute.value.params.id).toBe('abc123')
  })

  test('uses clean canonical URLs for chat and schedules, with old schedule links redirected', async () => {
    localStorage.setItem(SK_ONBOARDING_COMPLETE, 'true')
    const { default: router } = await import('./index')

    await router.push('/chat/conversation-1')
    expect(router.currentRoute.value.name).toBe('conversation')
    expect(router.currentRoute.value.path).toBe('/chat/conversation-1')

    await router.push('/cron/job-1')
    expect(router.currentRoute.value.name).toBe('cron-detail')
    expect(router.currentRoute.value.path).toBe('/schedules/job-1')
    await router.push('/cron')
    expect(router.currentRoute.value.path).toBe('/schedules')
  })

  test('keeps channel details inside the settings dialog', async () => {
    localStorage.setItem(SK_ONBOARDING_COMPLETE, 'true')
    const { default: router } = await import('./index')

    await router.push('/settings/channels/channel-1')

    expect(router.currentRoute.value.name).toBe('settings')
    expect(router.currentRoute.value.query).toMatchObject({
      category: 'channels',
      channel: 'channel-1',
    })
  })

  test.each([
    ['/settings/mcp', { category: 'mcp' }],
    ['/settings/mcp?panel=browse', { category: 'mcp', panel: 'browse' }],
    ['/settings/mcp/github', { category: 'mcp', server: 'github' }],
    ['/settings/tools', { category: 'tools' }],
    ['/tools-policy', { category: 'tools' }],
  ])('%s opens its section in Settings', async (path, query) => {
    localStorage.setItem(SK_ONBOARDING_COMPLETE, 'true')
    const { default: router } = await import('./index')

    await router.push(path)

    expect(router.currentRoute.value.name).toBe('settings')
    expect(router.currentRoute.value.query).toEqual(query)
  })
})
