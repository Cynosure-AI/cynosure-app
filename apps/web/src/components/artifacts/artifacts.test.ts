import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent } from 'vue'
import type { ArtifactCheckRequest, ArtifactDetail, ArtifactVersionContent } from '@shared/types'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  getVersion: vi.fn(),
  addVersion: vi.fn(),
  saveData: vi.fn(),
  clearData: vi.fn(),
  reportCheck: vi.fn(),
  checkRequest: undefined as ((request: ArtifactCheckRequest) => void) | undefined,
  mermaidError: vi.fn(),
}))

vi.mock('../../utils/mermaid', () => ({ mermaidError: mocks.mermaidError, renderMermaidBlocks: vi.fn(async () => undefined) }))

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
        addVersion: mocks.addVersion,
        saveData: mocks.saveData,
        clearData: mocks.clearData,
        reportCheck: mocks.reportCheck,
        onCheckRequest: (cb: (request: ArtifactCheckRequest) => void) => { mocks.checkRequest = cb; return () => undefined },
      },
    },
  }
})

import ToolExecutionCard, { type ToolExecStep } from '../chat/ToolExecutionCard.vue'
import ArtifactCard from './ArtifactCard.vue'
import ArtifactChecker from './ArtifactChecker.vue'
import ArtifactFrame from './ArtifactFrame.vue'
import ArtifactPanel from './ArtifactPanel.vue'
import ArtifactViewer from './ArtifactViewer.vue'
import { artifactToolAction, codeFence, titleFromArguments } from './artifact-meta'
import { clearArtifactData, flushArtifactData, saveArtifactData, unsavedArtifacts } from './artifact-data'
import { useArtifactsStore } from '../../stores/artifacts.store'
import { mountConfirmDialog } from '../../test/confirm'

const detail: ArtifactDetail = {
  id: 'a1', title: 'Tip calculator', type: 'html', currentVersion: 2,
  conversationId: 'c1', conversationTitle: 'Dinner', projectId: null, createdAt: 1, updatedAt: 2, hasSavedData: false,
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
  mocks.addVersion.mockReset()
  mocks.saveData.mockReset().mockResolvedValue(undefined)
  mocks.clearData.mockReset().mockResolvedValue(undefined)
  mocks.reportCheck.mockReset().mockResolvedValue(undefined)
  mocks.mermaidError.mockReset().mockResolvedValue(null)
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

describe('editing the source', () => {
  async function openCode(shown: number | null = null) {
    const wrapper = mount(ArtifactViewer, {
      props: { artifactId: 'a1', version: shown, 'onUpdate:version': (next: number | null) => wrapper.setProps({ version: next }) },
      global: { stubs: { Icon: true, ArtifactFrame: true } },
    })
    useArtifactsStore().tab = 'code'
    await flushPromises()
    return wrapper
  }
  const sourceOf = (wrapper: Awaited<ReturnType<typeof openCode>>) => (wrapper.get('textarea').element as HTMLTextAreaElement).value

  test('saves edits as a new version and shows it', async () => {
    const wrapper = await openCode(1)
    expect(wrapper.find('[data-testid="save"]').exists()).toBe(false)
    await wrapper.get('textarea').setValue('<p>mine</p>')
    expect(wrapper.get('pre').text()).toBe('<p>mine</p>')

    const saved = { ...version(3), content: '<p>mine</p>' }
    mocks.addVersion.mockResolvedValue(saved)
    mocks.get.mockResolvedValue({ ...detail, currentVersion: 3, versions: [...detail.versions, { version: 3, title: detail.title, createdAt: 3, messageId: null }] })
    await wrapper.get('[data-testid="save"]').trigger('click')
    await flushPromises()
    expect(mocks.addVersion).toHaveBeenCalledExactlyOnceWith('a1', '<p>mine</p>')
    expect(wrapper.props('version')).toBeNull()
    expect(sourceOf(wrapper)).toBe('<p>mine</p>')
    expect(wrapper.text()).toContain('v3')
    expect(wrapper.text()).not.toContain('Earlier version')
    expect(wrapper.find('[data-testid="save"]').exists()).toBe(false)
  })

  test('keeps the edits and says why when they cannot be saved', async () => {
    const wrapper = await openCode()
    await wrapper.get('textarea').setValue('<p>broken')
    mocks.addVersion.mockRejectedValue(new Error('Unexpected token (3:1)'))
    await wrapper.get('[data-testid="save"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Unexpected token (3:1)')
    expect(sourceOf(wrapper)).toBe('<p>broken')
  })

  test('typing the saved source again leaves nothing to save', async () => {
    const wrapper = await openCode()
    await wrapper.get('textarea').setValue('<p>x</p>')
    await wrapper.get('textarea').setValue('<p>v2</p>')
    expect(wrapper.find('[data-testid="save"]').exists()).toBe(false)
  })

  test('edits survive closing the panel and a new version from the assistant', async () => {
    const first = await openCode()
    await first.get('textarea').setValue('<p>mine</p>')
    first.unmount()

    const wrapper = await openCode()
    expect(sourceOf(wrapper)).toBe('<p>mine</p>')
    mocks.get.mockResolvedValue({ ...detail, currentVersion: 3, versions: [...detail.versions, { version: 3, title: detail.title, createdAt: 3, messageId: null }] })
    useArtifactsStore().noteToolResult({ id: 'a1', version: 3, title: detail.title, type: 'html' }, false)
    await flushPromises()
    expect(sourceOf(wrapper)).toBe('<p>v3</p>')
    await wrapper.findAll('button').find((button) => button.text() === 'Unsaved edits in v2')!.trigger('click')
    await flushPromises()
    expect(sourceOf(wrapper)).toBe('<p>mine</p>')
  })

  test('Tab indents the selected lines', async () => {
    const wrapper = await openCode()
    await wrapper.get('textarea').setValue('a\nb\n\nc')
    const area = wrapper.get('textarea').element as HTMLTextAreaElement
    area.setSelectionRange(2, 6)
    await wrapper.get('textarea').trigger('keydown', { key: 'Tab' })
    expect(area.value).toBe('a\n  b\n\n  c')
  })
})

describe('switching artifacts', () => {
  const page = (id: string): ArtifactDetail => ({ ...detail, id, title: id, currentVersion: 1, versions: [{ version: 1, title: id, createdAt: 1, messageId: null }] })

  test('loads the next artifact also when both show version 1', async () => {
    mocks.get.mockImplementation(async (id: string) => page(id))
    mocks.getVersion.mockImplementation(async (id: string) => ({ ...version(1), artifactId: id, title: id, content: `source of ${id}` }))
    const store = useArtifactsStore()
    store.open('alpha', 1)
    const wrapper = mount(ArtifactPanel, { global: { stubs: { Icon: true, ArtifactFrame: true } } })
    await flushPromises()
    store.open('beta', 1)
    store.tab = 'code'
    await flushPromises()
    expect(wrapper.text()).toContain('source of beta')
  })

  test('ignores a slow answer for the artifact that was open before', async () => {
    mocks.get.mockImplementation(async (id: string) => page(id))
    let answerAlpha!: (value: ArtifactVersionContent) => void
    mocks.getVersion.mockImplementation((id: string) => id === 'alpha'
      ? new Promise((resolve) => { answerAlpha = resolve })
      : Promise.resolve({ ...version(1), artifactId: id, content: 'source of beta' }))
    const store = useArtifactsStore()
    store.open('alpha', 1)
    const wrapper = mount(ArtifactPanel, { global: { stubs: { Icon: true, ArtifactFrame: true } } })
    await flushPromises()
    store.open('beta', 1)
    store.tab = 'code'
    await flushPromises()
    answerAlpha({ ...version(1), artifactId: 'alpha', content: 'source of alpha' })
    await flushPromises()
    expect(wrapper.text()).toContain('source of beta')
  })

  test('shows why a diagram cannot be drawn', async () => {
    mocks.get.mockResolvedValue({ ...page('flow'), type: 'mermaid' })
    mocks.getVersion.mockResolvedValue({ ...version(1), artifactId: 'flow', type: 'mermaid', content: 'graph TD\nA[' })
    mocks.mermaidError.mockResolvedValue('Parse error on line 2:\nA[\n--^')
    const wrapper = mount(ArtifactViewer, { props: { artifactId: 'flow', version: null, canFix: true }, global: { stubs: { Icon: true } } })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Parse error on line 2:')
  })
})

describe('saved data', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(async () => {
    await vi.runAllTimersAsync()
    vi.useRealTimers()
    unsavedArtifacts.clear()
  })
  const fromFrame = (frame: Element, data: object) => window.dispatchEvent(new MessageEvent('message', {
    data: { source: 'cynosure-artifact', ...data }, source: (frame as HTMLIFrameElement).contentWindow,
  }))

  test('sends the first change at once and groups the ones that follow', async () => {
    saveArtifactData('s1', [['a', '1']])
    expect(mocks.saveData).toHaveBeenLastCalledWith('s1', [['a', '1']], false)
    saveArtifactData('s1', [['a', '2']])
    saveArtifactData('s1', [['b', 'x'], ['a', null]])
    await vi.advanceTimersByTimeAsync(300)
    expect(mocks.saveData.mock.calls.slice(1)).toEqual([['s1', [['a', null], ['b', 'x']], false]])
  })

  test('keeps a change that could not be saved and tries again, newer values first', async () => {
    mocks.saveData.mockRejectedValueOnce(new Error('offline'))
    saveArtifactData('s2', [['a', '1'], ['b', '1']])
    saveArtifactData('s2', [['a', '2']])
    await vi.advanceTimersByTimeAsync(10)
    expect(unsavedArtifacts.has('s2')).toBe(true)
    await vi.advanceTimersByTimeAsync(3000)
    expect(mocks.saveData).toHaveBeenLastCalledWith('s2', [['a', '2'], ['b', '1']], false)
    expect(unsavedArtifacts.has('s2')).toBe(false)
  })

  test('does not repeat changes that are too large or belong to a deleted artifact', async () => {
    mocks.saveData.mockRejectedValueOnce(Object.assign(new Error('full'), { status: 413 }))
    saveArtifactData('s3', [['a', '1']])
    await vi.runAllTimersAsync()
    expect(mocks.saveData).toHaveBeenCalledOnce()
    expect(unsavedArtifacts.has('s3')).toBe(true)

    saveArtifactData('s4', [['a', '1']])
    saveArtifactData('s4', [['a', '2']])
    await clearArtifactData('s4')
    await vi.runAllTimersAsync()
    expect(mocks.saveData.mock.calls.filter(([id]) => id === 's4')).toHaveLength(1)
    expect(mocks.clearData).toHaveBeenCalledWith('s4')
  })

  test('is taken only from the own frame, and is saved before the page loads again', async () => {
    const wrapper = mount(ArtifactFrame, { props: { artifactId: 's5', version: 1, reloadKey: 0 }, attachTo: document.body })
    window.dispatchEvent(new MessageEvent('message', { data: { source: 'cynosure-artifact', type: 'storage', changes: [['a', 'spoofed']] }, source: window }))
    expect(mocks.saveData).not.toHaveBeenCalled()

    let saved!: () => void
    mocks.saveData.mockReturnValueOnce(new Promise<void>((resolve) => { saved = resolve }))
    const before = wrapper.get('iframe').element
    fromFrame(before, { type: 'storage', changes: [['a', '1'], ['b', 2]] })
    expect(mocks.saveData).toHaveBeenCalledWith('s5', [['a', '1']], false)
    await wrapper.setProps({ reloadKey: 1 })
    expect(wrapper.get('iframe').element).toBe(before)
    saved()
    await flushArtifactData('s5')
    await vi.advanceTimersByTimeAsync(1)
    expect(wrapper.get('iframe').element).not.toBe(before)
    wrapper.unmount()
  })

  test('can be cleared from the viewer', async () => {
    mocks.get.mockResolvedValue({ ...detail, hasSavedData: true })
    const wrapper = mount(ArtifactViewer, { props: { artifactId: 'a1', version: null }, global: { stubs: { Icon: true, ArtifactFrame: true } } })
    const dialog = mountConfirmDialog()
    await vi.advanceTimersByTimeAsync(1)
    await wrapper.get('[aria-label="Clear saved data"]').trigger('click')
    await vi.advanceTimersByTimeAsync(1)
    const answered = dialog.click('Clear data')
    await vi.runAllTimersAsync()
    await answered
    expect(mocks.clearData).toHaveBeenCalledWith('a1')
    expect(wrapper.find('[aria-label="Clear saved data"]').exists()).toBe(false)
  })
})

describe('artifact checks', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const request = (type: ArtifactCheckRequest['type']): ArtifactCheckRequest => ({ checkId: 'k1', conversationId: 'c1', artifactId: 'a1', version: 2, type })

  test('run the page out of sight, report its errors once and never save its data', async () => {
    const wrapper = mount(ArtifactChecker, { attachTo: document.body })
    mocks.checkRequest!(request('react'))
    await vi.advanceTimersByTimeAsync(1)
    const frame = wrapper.get('iframe')
    expect(frame.attributes('sandbox')).toBe('allow-scripts')
    const post = (data: object) => window.dispatchEvent(new MessageEvent('message', {
      data: { source: 'cynosure-artifact', ...data }, source: (frame.element as HTMLIFrameElement).contentWindow,
    }))
    post({ type: 'storage', changes: [['a', '1']] })
    post({ type: 'ready' })
    post({ type: 'error', message: 'boom', detail: 'at App' })
    post({ type: 'error', message: 'boom', detail: 'again' })
    post({ type: 'console-error', message: 'bad prop\nstack' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(mocks.reportCheck).toHaveBeenCalledExactlyOnceWith('k1', [
      { message: 'boom', detail: 'at App' }, { message: 'console.error: bad prop', detail: 'stack' },
    ])
    expect(mocks.saveData).not.toHaveBeenCalled()
    expect(wrapper.find('iframe').exists()).toBe(false)
    wrapper.unmount()
  })

  test('make no claim about a page that never finished loading', async () => {
    const wrapper = mount(ArtifactChecker)
    mocks.checkRequest!(request('html'))
    await vi.advanceTimersByTimeAsync(6100)
    expect(mocks.reportCheck).toHaveBeenCalledExactlyOnceWith('k1', null)
    wrapper.unmount()
  })

  test('read diagrams without a page', async () => {
    const wrapper = mount(ArtifactChecker)
    mocks.mermaidError.mockResolvedValue('Parse error on line 2:\nA[')
    mocks.checkRequest!(request('mermaid'))
    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.reportCheck).toHaveBeenCalledExactlyOnceWith('k1', [{ message: 'Parse error on line 2:', detail: 'A[' }])
    wrapper.unmount()
  })
})
