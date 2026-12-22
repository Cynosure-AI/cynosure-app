import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { ArtifactDetail, ProjectDto } from '@shared/types'

const mocks = vi.hoisted(() => ({ startProjectChat: vi.fn(), startDraftChat: vi.fn() }))

vi.mock('vue-router', async (importOriginal) => ({
  ...await importOriginal<typeof import('vue-router')>(),
  useRoute: () => ({ params: { id: 'a1' } }),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('../composables/useProjectChat', () => ({ useProjectChat: () => mocks }))

import ArtifactDetailView from './ArtifactDetailView.vue'
import { useArtifactsStore } from '../stores/artifacts.store'
import { useProjectsStore } from '../stores/projects.store'

const detail: ArtifactDetail = {
  id: 'a1', title: 'Tip calculator', type: 'html', currentVersion: 2,
  conversationId: null, conversationTitle: null, projectId: null, createdAt: 1, updatedAt: 2, hasSavedData: false,
  versions: [],
}

const viewer = { name: 'ArtifactViewer', props: ['version', 'artifactId'], emits: ['update:version'], template: '<div />' }

function mountView(artifact: ArtifactDetail) {
  useArtifactsStore().details = { a1: artifact }
  return mount(ArtifactDetailView, { global: { stubs: { ArtifactViewer: viewer, RouterLink: true, Icon: true } } })
}

async function clickEdit(wrapper: ReturnType<typeof mountView>) {
  await wrapper.findAll('button').find((button) => button.text() === 'Edit in new chat')!.trigger('click')
  await flushPromises()
}

beforeEach(() => {
  setActivePinia(createPinia())
  mocks.startProjectChat.mockReset().mockResolvedValue(undefined)
  mocks.startDraftChat.mockReset().mockResolvedValue(undefined)
})

describe('Edit in new chat', () => {
  test('drafts a request naming the artifact, also when its chat is deleted', async () => {
    await clickEdit(mountView(detail))
    const draft = mocks.startDraftChat.mock.calls[0][0] as string
    expect(draft).toContain('"Tip calculator" (id a1)')
    expect(draft).toContain('current source')
  })

  test('starts from the earlier version on screen', async () => {
    const wrapper = mountView(detail)
    wrapper.findComponent(viewer).vm.$emit('update:version', 1)
    await clickEdit(wrapper)
    expect(mocks.startDraftChat.mock.calls[0][0]).toContain('Start from version 1')
  })

  test('opens the chat in the artifact\'s project', async () => {
    const project = { id: 'p1', name: 'Dinner' } as ProjectDto
    const projects = useProjectsStore()
    projects.projects = [project]
    projects.loaded = true
    await clickEdit(mountView({ ...detail, projectId: 'p1' }))
    expect(mocks.startProjectChat).toHaveBeenCalledWith(project, { draft: expect.stringContaining('(id a1)') })
    expect(mocks.startDraftChat).not.toHaveBeenCalled()
  })
})
