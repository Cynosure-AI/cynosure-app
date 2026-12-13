import { mount } from '@vue/test-utils'
import { afterEach, expect, test, vi } from 'vitest'
import MediaGenerationPreview from './MediaGenerationPreview.vue'

const render = (media: InstanceType<typeof MediaGenerationPreview>['$props']['media'], startedAt?: number) =>
  mount(MediaGenerationPreview, { props: { media, startedAt }, global: { stubs: { Icon: true } } })

afterEach(() => vi.useRealTimers())

test('takes the requested shape, and a default one when the model decides', () => {
  const shape = (media: Parameters<typeof render>[0]) => {
    const tile = render(media).get<HTMLElement>('canvas').element.parentElement!
    return parseFloat(tile.style.aspectRatio)
  }
  expect(shape({ kind: 'image', aspectRatio: '9:16' })).toBeCloseTo(9 / 16)
  expect(shape({ kind: 'image' })).toBeCloseTo(4 / 3)
  expect(shape({ kind: 'image', aspectRatio: 'auto' })).toBeCloseTo(4 / 3)
  expect(shape({ kind: 'video' })).toBeCloseTo(16 / 9)
})

test('shows one tile per image and announces what is being made', () => {
  const wrapper = render({ kind: 'image', count: 3 })
  expect(wrapper.findAll('canvas')).toHaveLength(3)
  expect(wrapper.get('[role="status"]').text()).toBe('Generating 3 images')
})

test('counts the time since it started and stops its clock when removed', async () => {
  vi.useFakeTimers()
  const wrapper = render({ kind: 'video' }, Date.now())
  await vi.advanceTimersByTimeAsync(65_000)
  expect(wrapper.text()).toContain('1m 5s')
  wrapper.unmount()
  expect(vi.getTimerCount()).toBe(0)
})
