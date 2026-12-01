import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent } from 'vue'
import type { ArtifactDetail, ArtifactVersionContent } from '@shared/types'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  getVersion: vi.fn(),
}))

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      artifacts: {
        ...actual.api.artifacts,
        get: mocks.get,
        getVersion: mocks.getVersion,
      },
    },
  }
})

import ToolExecutionCard, { type ToolExecStep } from '../chat/ToolExecutionCard.vue'
import ArtifactCard from './ArtifactCard.vue'
import ArtifactFrame from './ArtifactFrame.vue'
import ArtifactViewer from './ArtifactViewer.vue'
import { artifactToolAction, codeFence, titleFromArguments } from './artifact-meta'
import { useArtifactsStore } from '../../stores/artifacts.store'

const detail: ArtifactDetail = {
  id: 'a1', title: 'Tip calculator', type: 'html', currentVersion: 2,
  conversationId: 'c1', conversationTitle: 'Dinner', projectId: null, createdAt: 1, updatedAt: 2,
  versions: [
    { version: 1, title: 'Tip calculator', createdAt: 1, messageId: null },
    { version: 2, title: 'Tip calculator', createdAt: 2, messageId: null },
  ],
}

function version(n: number): ArtifactVersionContent {
  return { artifactId: 'a1', type: 'html', version: n, title: 'Tip calculator', content: `<p>v${n}</p>`, createdAt: n, messageId: null }
}

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  mocks.get.mockReset().mockResolvedValue(detail)
  mocks.getVersion.mockReset().mockImplementation(async (_id: string, n: number) => version(n))
})

describe('artifact helpers', () => {
  test('recognize artifact tools, also when namespaced', () => {
    expect(artifactToolAction('artifact_create')).toBe('create')
    expect(artifactToolAction('builtin_artifacts__artifact_update')).toBe('update')
    expect(artifactToolAction('file_write')).toBeNull()
  })

  test('read the title from arguments that are still streaming', () => {
    expect(titleFromArguments('{"title":"Unit converter","type":"react","content":"imp')).toBe('Unit converter')
    expect(titleFromArguments('{"title":"Say \\"hi\\"","type":"html"}')).toBe('Say "hi"')
    expect(titleFromArguments('{"ty')).toBeNull()
  })

  test('fence source longer than any backtick run inside it', () => {
    expect(codeFence('a ```` b', 'md')).toBe('`````md\na ```` b\n`````')
  })
})

describe('artifact cards in the chat', () => {
  const step = (results?: ToolExecStep['results']) => ({
    iteration: 1, status: 'executing', timestamp: Date.now(),
    toolCalls: [{ id: 't1', name: 'artifact_create', arguments: '{"title":"Tip calculator","type":"html"}' }],
    results,
  })

  test('show a building card while running, then open the new artifact', async () => {
    const wrapper = mount(ToolExecutionCard, {
      props: { iteration: 1, isActive: true, steps: [step()] },
      global: { stubs: { Icon: true } },
    })
    const card = wrapper.findComponent(ArtifactCard)
    expect(card.exists()).toBe(true)
    expect(card.text()).toContain('Tip calculator')
    expect(card.text()).toContain('Building')

    await wrapper.setProps({ steps: [step([{ toolCallId: 't1', name: 'artifact_create', success: true, output: 'Created', structuredContent: { artifact: { id: 'a1', version: 1, title: 'Tip calculator', type: 'html' } } }])] })
    const store = useArtifactsStore()
    expect(store.openId).toBe('a1')
    expect(store.openVersion).toBe(1)
    expect(wrapper.findComponent(ArtifactCard).text()).toContain('Page')
  })

  test('do not open artifacts from history', () => {
    mount(ToolExecutionCard, {
      props: { iteration: 1, isActive: false, steps: [step([{ toolCallId: 't1', name: 'artifact_create', success: true, output: 'Created', structuredContent: { artifact: { id: 'a1', version: 1, title: 'Tip calculator', type: 'html' } } }])] },
      global: { stubs: { Icon: true } },
    })
    expect(useArtifactsStore().openId).toBeNull()
  })
})

describe('artifact frame', () => {
  test('is sandboxed without same-origin access and ignores messages from other windows', async () => {
    const wrapper = mount(ArtifactFrame, { props: { artifactId: 'a1', version: 2 }, attachTo: document.body })
    const iframe = wrapper.get('iframe')
    expect(iframe.attributes('sandbox')).toContain('allow-scripts')
    expect(iframe.attributes('sandbox')).not.toContain('allow-same-origin')
    expect(iframe.attributes('src')).toMatch(/\/api\/artifacts\/a1\/versions\/2\/render\?theme=(light|dark)$/)

    window.dispatchEvent(new MessageEvent('message', { data: { source: 'cynosure-artifact', type: 'error', message: 'spoofed' }, source: window }))
    expect(wrapper.emitted('error')).toBeUndefined()

    const frameWindow = (iframe.element as HTMLIFrameElement).contentWindow
    window.dispatchEvent(new MessageEvent('message', { data: { source: 'cynosure-artifact', type: 'error', message: 'boom', detail: 'at line 3' }, source: frameWindow }))
    expect(wrapper.emitted('error')?.[0]).toEqual(['boom', 'at line 3'])
    wrapper.unmount()
  })
})

const FrameStub = defineComponent({ name: 'ArtifactFrameStub', emits: ['error'], template: '<div />' })

describe('artifact viewer', () => {
  test('shows the latest version and switches to an earlier one', async () => {
    const wrapper = mount(ArtifactViewer, {
      props: { artifactId: 'a1', version: null },
      global: { stubs: { Icon: true, ArtifactFrame: true } },
    })
    await flushPromises()
    expect(mocks.getVersion).toHaveBeenLastCalledWith('a1', 2)
    expect(wrapper.text()).toContain('Tip calculator')
    expect(wrapper.text()).toContain('Dinner')

    await wrapper.setProps({ version: 1 })
    await flushPromises()
    expect(mocks.getVersion).toHaveBeenLastCalledWith('a1', 1)
    expect(wrapper.text()).toContain('Earlier version')

    useArtifactsStore().tab = 'code'
    await flushPromises()
    expect(wrapper.text()).toContain('<p>v1</p>')
  })

  test('offers a fix that names the artifact and its error', async () => {
    const wrapper = mount(ArtifactViewer, {
      props: { artifactId: 'a1', version: null, canFix: true },
      global: { stubs: { Icon: true, ArtifactFrame: FrameStub } },
    })
    await flushPromises()
    wrapper.findComponent(FrameStub).vm.$emit('error', 'x is not defined', 'ReferenceError: x is not defined')
    await flushPromises()
    await wrapper.findAll('button').find((button) => button.text() === 'Fix with AI')!.trigger('click')
    const text = wrapper.emitted('fix')?.[0]?.[0] as string
    expect(text).toContain('"Tip calculator" (id a1, version 2)')
    expect(text).toContain('x is not defined')
  })
})
