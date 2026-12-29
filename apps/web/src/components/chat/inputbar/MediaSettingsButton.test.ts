import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { api } from '../../../api/client'
import MediaSettingsButton from './MediaSettingsButton.vue'
import { chooseOption, selectOptions } from '../../../test/fields'

describe('MediaSettingsButton', () => {
  afterEach(() => { vi.restoreAllMocks() })

  test('shows supported video values and emits an explicit choice', async () => {
    vi.spyOn(api.provider, 'listVideoModels').mockResolvedValue([{
      id: 'video-model', supported_durations: [4, 8], supported_resolutions: ['720p', '1080p'],
      supported_aspect_ratios: ['16:9'], supported_frame_images: ['first_frame', 'last_frame'],
    }])
    const wrapper = mount(MediaSettingsButton, {
      attachTo: document.body,
      props: { kind: 'video', providerId: 'p1', model: 'video-model', value: null },
      global: { stubs: { Icon: true, teleport: true } },
    })
    await flushPromises()
    await wrapper.get('button[aria-label="Video generation settings"]').trigger('click')
    const fields = wrapper.findAll('[role="combobox"]')
    await fields[0].trigger('click')
    expect(selectOptions(fields[0]).map((option) => option.text())).toEqual(['Default', '720p', '1080p'])
    await fields.at(-1)!.trigger('click')
    expect(selectOptions(fields.at(-1)!).map((option) => option.text())).toContain('First and last frames')
    await chooseOption(fields[2], 8)
    expect(wrapper.emitted('change')?.at(-1)?.[0]).toEqual({ kind: 'video', duration: 8 })
  })

  test('offers the source video tasks the model supports', async () => {
    vi.spyOn(api.provider, 'listVideoModels').mockResolvedValue([{ id: 'editor', supported_tasks: ['generate', 'edit'] }])
    const wrapper = mount(MediaSettingsButton, {
      attachTo: document.body,
      props: { kind: 'video', providerId: 'p1', model: 'editor', value: null },
      global: { stubs: { Icon: true, teleport: true } },
    })
    await flushPromises()
    await wrapper.get('button[aria-label="Video generation settings"]').trigger('click')
    const task = wrapper.findAll('[role="combobox"]')[0]
    await task.trigger('click')
    expect(selectOptions(task).map((option) => option.text())).toEqual(['Automatic', 'Edit it', 'Use as reference for a new video'])
    await task.trigger('click')
    await chooseOption(task, 'edit')
    expect(wrapper.emitted('change')?.at(-1)?.[0]).toEqual({ kind: 'video', video_task: 'edit' })
  })

  test('limits image count to the model capability', async () => {
    vi.spyOn(api.provider, 'listImageGenerationModels').mockResolvedValue([{
      id: 'image-model', supported_parameters: {
        resolution: { type: 'enum', values: ['1K', '2K'] },
        aspect_ratio: { type: 'enum', values: ['1:1'] },
        n: { type: 'range', min: 1, max: 2 },
      },
    }])
    const wrapper = mount(MediaSettingsButton, {
      attachTo: document.body,
      props: { kind: 'image', providerId: 'p1', model: 'image-model', value: null },
      global: { stubs: { Icon: true, teleport: true } },
    })
    await flushPromises()
    await wrapper.get('button[aria-label="Image generation settings"]').trigger('click')
    const count = wrapper.findAll('[role="combobox"]')[2]
    await count.trigger('click')
    expect(selectOptions(count).map((option) => option.text())).toEqual(['Default', '1', '2'])
    await count.trigger('click')
    await chooseOption(count, 2)
    expect(wrapper.emitted('change')?.at(-1)?.[0]).toEqual({ kind: 'image', n: 2 })
  })
})
