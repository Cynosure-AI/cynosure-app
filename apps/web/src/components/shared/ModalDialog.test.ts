import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, test } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { useDialog } from '../../composables/useDialog'
import ModalDialog from './ModalDialog.vue'

const wrappers: { unmount: () => void }[] = []

function dialog(title: string, show = true) {
  const wrapper = mount(ModalDialog, { attachTo: document.body, props: { show, title }, slots: { default: `<button>${title} button</button>` } })
  wrappers.push(wrapper)
  return wrapper
}

const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))

afterEach(() => {
  wrappers.splice(0).reverse().forEach(wrapper => wrapper.unmount())
  document.body.innerHTML = ''
})

describe('ModalDialog stacking', () => {
  test('lies in the order the dialogs opened, not the order they were created', async () => {
    const layers: Record<string, { zIndex: string }> = {}
    const opened = { first: ref(false), second: ref(false) }
    const Probe = defineComponent({
      props: { name: { type: String, required: true } },
      setup(props) {
        const { layerStyle } = useDialog({
          open: () => opened[props.name as 'first' | 'second'].value,
          panel: ref(null),
          onEscape: () => undefined,
        })
        return () => { layers[props.name] = layerStyle.value; return h('div') }
      },
    })
    wrappers.push(mount(Probe, { props: { name: 'first' } }), mount(Probe, { props: { name: 'second' } }))

    opened.second.value = true
    await nextTick()
    opened.first.value = true
    await nextTick()
    expect(layers.second.zIndex).toBe('calc(var(--z-index-dialog) + 0)')
    expect(layers.first.zIndex).toBe('calc(var(--z-index-dialog) + 1)')
  })

  test('only the topmost dialog closes on Escape', async () => {
    const later = dialog('Opened last', false)
    const below = dialog('Opened first')
    await later.setProps({ show: true })

    escape()
    expect(later.emitted('close')).toHaveLength(1)
    expect(below.emitted('close')).toBeUndefined()

    await later.setProps({ show: false })
    escape()
    expect(below.emitted('close')).toHaveLength(1)
  })

  test('gives focus back to where it was', async () => {
    const opener = document.body.appendChild(document.createElement('button'))
    opener.focus()
    const wrapper = dialog('Question')
    await nextTick()
    expect(document.activeElement?.textContent).toBe('Question button')
    await wrapper.setProps({ show: false })
    expect(document.activeElement).toBe(opener)
  })
})
