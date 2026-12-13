import { flushPromises } from '@vue/test-utils'
import { expect, test, vi } from 'vitest'
import { mountConfirmDialog } from '../test/confirm'
import { askConfirm, dismissConfirm } from './useConfirm'

const question = { title: 'Delete “Notes”?', message: 'This cannot be undone.', confirmLabel: 'Delete', tone: 'danger' } as const
const focused = () => document.activeElement?.textContent?.trim()

test('answers with the button that was clicked', async () => {
  const dialog = mountConfirmDialog()
  const first = askConfirm(question)
  await flushPromises()
  expect(dialog.text()).toContain('Delete “Notes”?')
  await dialog.click('Delete')
  expect(await first).toBe(true)
  expect(dialog.isOpen()).toBe(false)

  const second = askConfirm(question)
  await flushPromises()
  await dialog.click('Cancel')
  expect(await second).toBe(false)
})

test('Escape cancels, and Enter cannot delete by accident', async () => {
  mountConfirmDialog()
  const answer = askConfirm(question)
  await flushPromises()
  expect(focused()).toBe('Cancel')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(await answer).toBe(false)

  void askConfirm({ ...question, tone: undefined, confirmLabel: 'Restore' })
  await flushPromises()
  expect(focused()).toBe('Restore')
})

test('stays open while the action runs, shows why it failed and can be retried', async () => {
  const dialog = mountConfirmDialog()
  let fail!: (error: Error) => void
  const action = vi.fn()
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    .mockResolvedValueOnce(undefined)
  const answered = vi.fn()
  void askConfirm({ ...question, action }).then(answered)
  await flushPromises()

  await dialog.click('Delete')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  await dialog.click('Delete')
  expect(action).toHaveBeenCalledOnce()
  expect(dialog.isOpen()).toBe(true)

  fail(new Error('Server not reachable'))
  await flushPromises()
  expect(dialog.text()).toContain('Server not reachable')
  expect(focused()).toBe('Cancel')
  expect(answered).not.toHaveBeenCalled()

  await dialog.click('Delete')
  expect(answered).toHaveBeenCalledExactlyOnceWith(true)
  expect(dialog.isOpen()).toBe(false)
})

test('a new question or leaving the page cancels the open one', async () => {
  const dialog = mountConfirmDialog()
  const first = askConfirm(question)
  const second = askConfirm({ ...question, title: 'Delete “Ideas”?' })
  expect(await first).toBe(false)
  await flushPromises()
  expect(dialog.text()).toContain('Delete “Ideas”?')
  dismissConfirm()
  expect(await second).toBe(false)
})
