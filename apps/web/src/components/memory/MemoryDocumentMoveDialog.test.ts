import { DOMWrapper, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, test } from 'vitest'
import type { MemoryFolder } from '../../api/types'
import MemoryDocumentMoveDialog from './MemoryDocumentMoveDialog.vue'

function folder(id: string, folderPath: string, isUncategorized = false): MemoryFolder {
  return {
    id, name: folderPath.split('/').at(-1) || 'memory', description: '', directoryPath: `/memory/${folderPath}`,
    folderPath, sortOrder: 0, isUncategorized, createdAt: 1, fileCount: 2,
  }
}

const spaces = [
  folder('garden-notes', 'Projects/Garden/Notes'),
  folder('root', '', true),
  folder('people', 'People'),
  folder('garden', 'Projects/Garden'),
  folder('projects', 'Projects'),
  folder('work-notes', 'Work/Notes'),
  folder('work', 'Work'),
]

const body = new DOMWrapper(document.body)
let wrapper: VueWrapper

function open(props: Partial<{ spaces: MemoryFolder[]; sourceFolderId: string; error: string }> = {}): void {
  wrapper = mount(MemoryDocumentMoveDialog, {
    props: { show: true, sourceFolderId: 'people', selectedCount: 3, spaces, moving: false, ...props },
    global: { stubs: { Icon: true } },
  })
}

const rows = () => body.findAll('[data-folder-id]').map((row) => row.attributes('data-folder-id'))
const radio = (id: string) => body.get(`[data-folder-id="${id}"] input[type="radio"]`)
const route = (label: 'From' | 'To') => body.get(`[data-route="${label}"]`).text().replace(/\s+/g, ' ')
const moveButton = () => body.findAll('button').find((button) => button.text().startsWith('Move'))!

describe('MemoryDocumentMoveDialog', () => {
  afterEach(() => wrapper.unmount())

  test('shows the full path of the chosen folder and moves only after confirming', async () => {
    open()
    expect(rows()).toEqual(['root', 'people', 'projects', 'work'])
    expect(route('From')).toBe('Memory root / People')
    expect(route('To')).toBe('Choose a folder above')
    expect(moveButton().attributes('disabled')).toBeDefined()

    await radio('projects').setValue()
    expect(rows()).toContain('garden')
    await radio('garden').setValue()
    await radio('garden-notes').setValue()
    expect(route('To')).toBe('Memory root / Projects / Garden / Notes')
    expect(wrapper.emitted('move')).toBeUndefined()

    expect(moveButton().text()).toBe('Move to Notes')
    await moveButton().trigger('click')
    expect(wrapper.emitted('move')).toEqual([['garden-notes']])
  })

  test('tells folders with the same name apart in search, and keeps the choice in view afterwards', async () => {
    Element.prototype.scrollIntoView ??= () => {}
    open()
    const search = body.get('input[type="search"]')
    await search.setValue('notes')
    expect(rows()).toEqual(['garden-notes', 'work-notes'])
    expect(body.get('[data-folder-id="work-notes"]').text()).toContain('Memory root / Work / Notes')

    await search.trigger('keydown', { key: 'Enter' })
    expect(route('To')).toBe('Memory root / Projects / Garden / Notes')
    await search.setValue('')
    expect(body.get('[data-folder-id="garden-notes"]').attributes('data-state')).toBe('selected')
  })

  test('shows where the items are now without offering it', () => {
    open({ sourceFolderId: 'garden' })
    expect(rows()).toContain('garden')
    expect(radio('garden').attributes('disabled')).toBeDefined()
    expect(body.get('[data-folder-id="garden"]').text()).toContain('Current folder')
  })

  test('starts the tree at the topmost folder it was given', async () => {
    open({ spaces: spaces.filter((item) => item.folderPath.startsWith('Projects/Garden')), sourceFolderId: 'garden-notes' })
    expect(rows()).toEqual(['garden', 'garden-notes'])
    expect(body.findAll('[data-folder-id="garden"] [data-tree-guide]')).toHaveLength(0)
    expect(body.findAll('[data-folder-id="garden-notes"] [data-tree-guide]')).toHaveLength(1)
  })

  test('starts over when it opens again and shows a failed move', async () => {
    open({ error: 'Move failed: exists' })
    expect(body.get('[role="alert"]').text()).toBe('Move failed: exists')
    await radio('work').setValue()
    await wrapper.setProps({ show: false })
    await wrapper.setProps({ show: true })
    expect(route('To')).toBe('Choose a folder above')
  })
})
