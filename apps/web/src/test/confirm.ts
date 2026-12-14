import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import ConfirmDialog from '../components/shared/ConfirmDialog.vue'
import { dismissConfirm } from '../composables/useConfirm'

/**
 * Mounts the dialog that App.vue provides, so `askConfirm` can be answered. Call it after
 * mounting the page: the stubs of the last mount apply to everything.
 */
export function mountConfirmDialog() {
  dismissConfirm()
  mount(ConfirmDialog, { attachTo: document.body })
  const dialog = () => {
    const dialogs = new DOMWrapper(document.body).findAll('[role="dialog"]')
    const last = dialogs.at(-1)
    if (!last) throw new Error('No question is open')
    return last
  }
  return {
    isOpen: () => document.querySelector('[role="dialog"]') !== null,
    text: () => dialog().text(),
    buttons: () => dialog().findAll('button').map(button => button.text()),
    async click(label: string) {
      const button = dialog().findAll('button').find(item => item.text() === label)
      if (!button) throw new Error(`No button "${label}" in the question`)
      await button.trigger('click')
      await flushPromises()
    },
  }
}
