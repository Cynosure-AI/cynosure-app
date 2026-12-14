import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { LibraryEntry } from '@shared/types'

const mocks = vi.hoisted(() => ({
  list: vi.fn(), listUploads: vi.fn(), askConfirm: vi.fn(), removeArtifact: vi.fn(), onEvent: vi.fn((_handler: (event: unknown) => void) => () => {}),
}))
vi.mock('../api/client', () => ({ api: {
  library: { list: mocks.list },
  artifacts: { remove: mocks.removeArtifact },
  chat: { listUploads: mocks.listUploads, onEvent: mocks.onEvent },
  projects: { list: async () => [] },
} }))
vi.mock('../composables/useConfirm', () => ({ askConfirm: mocks.askConfirm }))

import LibraryView from './LibraryView.vue'

const artifact: LibraryEntry = {
  source: 'artifact', id: 'a1', conversationId: 'c1', conversationTitle: 'Budget chat', updatedAt: 2,
  artifact: { id: 'a1', title: 'Planner', type: 'react', currentVersion: 3, conversationId: 'c1', conversationTitle: 'Budget chat', projectId: null, createdAt: 1, updatedAt: 2 },
}
const image: LibraryEntry = {
  source: 'media', id: 'm1:0', conversationId: 'c2', conversationTitle: 'Logo ideas', updatedAt: 1, agentName: 'Designer',
  media: { href: '/api/files?path=x', label: '1797171704712-ZPO2dfLFstiYknV5.png', kind: 'image', ext: 'PNG' },
}

let router: Router
let wrapper: VueWrapper

async function open(path: string): Promise<VueWrapper> {
  router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/library/:section(artifacts|images|videos|audio|files|uploads)?', name: 'library', component: LibraryView },
    { path: '/artifacts/:id', name: 'artifact-detail', component: { template: '<i />' } },
    { path: '/chat/:conversationId', name: 'conversation', component: { template: '<i />' } },
  ] })
  await router.push(path)
  wrapper = mount(LibraryView, { global: {
    plugins: [router], stubs: { ArtifactThumbnail: true, LibraryPreviewModal: true, CreateArtifactTiles: true },
  } })
  await flushPromises()
  return wrapper
}

const card = (title: string) => wrapper.findAll('li button').find((button) => button.text() === title)!
const tab = (label: string) => wrapper.findAll('[role="tab"]').find((item) => item.text() === label)!

beforeEach(() => {
  setActivePinia(createPinia())
  mocks.list.mockReset().mockResolvedValue({ items: [artifact, image], total: 2 })
  mocks.listUploads.mockReset().mockResolvedValue({ items: [], total: 0 })
  mocks.askConfirm.mockReset()
})
afterEach(() => wrapper.unmount())

test('shows artifacts and media together and opens each in its own way', async () => {
  await open('/library')
  expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'all', offset: 0 }))
  expect(wrapper.text()).toContain('App · ')
  // A stored name of digits is replaced by the chat the image came from.
  expect(wrapper.text()).not.toContain('1797171704712')

  await card('Logo ideas').trigger('click')
  expect(wrapper.findComponent({ name: 'LibraryPreviewModal' }).props()).toMatchObject({ item: image.source === 'media' ? image.media : null, title: 'Logo ideas' })

  await card('Planner').trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.fullPath).toBe('/artifacts/a1')
})

test('only artifacts can be deleted', async () => {
  await open('/library')
  expect(wrapper.findAll('[aria-label^="Delete "]')).toHaveLength(1)
  await wrapper.get('[aria-label="Delete Planner"]').trigger('click')
  expect(mocks.askConfirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete “Planner”?' }))
})

test('tabs and artifact types live in the URL and keep the project', async () => {
  await open('/library?project=p1')
  await tab('Artifacts').trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.fullPath).toBe('/library/artifacts?project=p1')
  await wrapper.findAll('[aria-label="Artifact type"] button').find((button) => button.text() === 'Apps')!.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({ project: 'p1', type: 'react' })
  expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'artifact', artifactType: 'react', projectId: 'p1' }))

  await tab('Uploads').trigger('click')
  await flushPromises()
  expect(mocks.listUploads).toHaveBeenLastCalledWith(60, 0, '', 'p1')
  expect(wrapper.text()).toContain('Nothing here yet')
})

test('a finished chat refreshes the list quietly and an error offers a retry', async () => {
  await open('/library')
  mocks.list.mockRejectedValueOnce(new Error('offline'))
  const notify = mocks.onEvent.mock.calls.at(-1)![0]
  notify({ type: 'stream-end', scope: 'main' })
  await flushPromises()
  expect(card('Planner').exists()).toBe(true)

  mocks.list.mockRejectedValueOnce(new Error('offline'))
  await tab('Images').trigger('click')
  await flushPromises()
  expect(wrapper.get('[role="alert"]').text()).toContain('could not be loaded')
  await wrapper.get('[role="alert"] button').trigger('click')
  await flushPromises()
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
})

test('several items can be deleted or downloaded, each where it applies', async () => {
  mocks.removeArtifact.mockResolvedValue(undefined)
  await open('/library')
  await wrapper.get('input[aria-label="Select Planner"]').trigger('click')
  await wrapper.get('input[aria-label="Select Logo ideas"]').trigger('click')
  expect(wrapper.get('[role="status"]').text()).toBe('2 selected')
  const action = (label: string) => wrapper.findAll('[aria-label="Selection"] button').find((button) => button.text() === label)
  expect(action('Download 1 file')).toBeDefined()

  await action('Delete 1 artifact')!.trigger('click')
  mocks.list.mockResolvedValue({ items: [image], total: 1 })
  await mocks.askConfirm.mock.calls[0][0].action()
  await flushPromises()
  expect(mocks.removeArtifact).toHaveBeenCalledExactlyOnceWith('a1')
  expect(wrapper.get('[role="status"]').text()).toBe('1 selected')

  // Another tab shows other items, so it starts without a selection.
  await tab('Images').trigger('click')
  await flushPromises()
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
})
