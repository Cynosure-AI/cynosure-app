import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import FileLibraryModal from './FileLibraryModal.vue'

const mocks = vi.hoisted(() => ({
  listUploads: vi.fn(),
  resolveUploads: vi.fn(),
  resolveMedia: vi.fn(),
  listActivity: vi.fn(),
}))

vi.mock('../../../api/client', () => ({
  api: {
    chat: {
      listUploads: mocks.listUploads,
      resolveUploads: mocks.resolveUploads,
      resolveMedia: mocks.resolveMedia,
    },
    activity: { list: mocks.listActivity },
  },
}))

function mountModal() {
  return mount(FileLibraryModal, {
    props: { show: false },
    global: {
      stubs: {
        Icon: true,
        ModalDialog: { template: '<div><slot /></div>' },
      },
    },
  })
}

describe('FileLibraryModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listUploads.mockResolvedValue({ items: [], total: 0 })
    mocks.listActivity.mockResolvedValue({
      items: [{
        id: 'media:message-1',
        kind: 'media',
        title: 'Generated concept.png',
        description: 'Design chat',
        createdAt: 10,
        agentId: null,
        agentName: null,
        agentIconUrl: null,
        conversationId: 'conversation-1',
        mediaItems: [{ href: '/api/files?path=concept.png', label: 'concept.png', kind: 'image', ext: 'PNG' }],
      }],
      hasMore: false,
    })
    mocks.resolveMedia.mockResolvedValue({
      images: [{ id: 'media:message-1:0', name: 'concept.png', url: 'data:image/png;base64,image' }],
      audio: [],
      files: [],
    })
  })

  test('selects a generated file from the Generated tab', async () => {
    const wrapper = mountModal()
    await wrapper.setProps({ show: true })
    await flushPromises()

    const generatedTab = wrapper.findAll('[role="tab"]').find((button) => button.text().includes('Generated'))
    expect(generatedTab).toBeTruthy()
    await generatedTab!.trigger('click')
    await flushPromises()

    expect(mocks.listActivity).toHaveBeenCalledWith(expect.objectContaining({ types: ['media'] }))
    const mediaButton = wrapper.findAll('button').find((button) => button.text().includes('concept.png'))
    expect(mediaButton).toBeTruthy()
    await mediaButton!.trigger('click')
    const addButton = wrapper.findAll('button').find((button) => button.text().includes('Add (1)'))
    await addButton!.trigger('click')
    await flushPromises()

    expect(mocks.resolveMedia).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media:message-1:0', kind: 'image', label: 'concept.png' }),
    ])
    expect(wrapper.emitted('add')?.[0]).toEqual([{
      images: [{ id: 'media:message-1:0', name: 'concept.png', url: 'data:image/png;base64,image' }],
      audio: [],
      files: [],
    }])
  })

  test('shows videos but prevents selecting them', async () => {
    mocks.listActivity.mockResolvedValue({
      items: [{
        id: 'media:video-message',
        kind: 'media',
        title: 'Generated clip',
        description: 'Video chat',
        createdAt: 10,
        agentId: null,
        agentName: null,
        agentIconUrl: null,
        conversationId: 'conversation-1',
        mediaItems: [{ href: '/api/files?path=clip.mp4', label: 'clip.mp4', kind: 'video', ext: 'MP4' }],
      }],
      hasMore: false,
    })
    const wrapper = mountModal()
    await wrapper.setProps({ show: true })
    await flushPromises()
    await wrapper.findAll('[role="tab"]').find((button) => button.text().includes('Generated'))!.trigger('click')
    await flushPromises()

    const videoButton = wrapper.findAll('button').find((button) => button.text().includes('clip.mp4'))
    expect(videoButton?.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('Video context is not supported yet')
  })
})
