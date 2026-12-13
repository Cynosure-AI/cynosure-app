import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { expect, test, vi } from 'vitest'
import { chooseOption, selectOptions } from '../../test/fields'
import DataTable from './DataTable.vue'
import FormField from './FormField.vue'
import ModalDialog from './ModalDialog.vue'
import SelectField from './SelectField.vue'
import TextField from './TextField.vue'

const fruits = [
  { value: '', label: 'None' },
  { value: 'apple', label: 'Apple' },
  { value: 'banana', label: 'Banana', disabled: true },
  { value: 'blueberry', label: 'Blueberry' },
  { value: 'cherry', label: 'Cherry' },
]

function mountSelect(props: Record<string, unknown> = {}) {
  const wrapper = mount(SelectField<string>, {
    attachTo: document.body,
    props: { modelValue: 'apple', options: fruits, ...props },
  })
  const field = wrapper.get('button')
  const press = (key: string) => field.trigger('keydown', { key })
  const highlighted = () => document.getElementById(field.attributes('aria-activedescendant') ?? '')?.textContent?.trim()
  return { wrapper, field, press, highlighted }
}

test('a form field links its label, hint and error to the control inside', async () => {
  const Host = defineComponent({
    components: { FormField, TextField },
    props: { error: { type: String, default: undefined } },
    template: '<FormField label="Name" hint="Shown in the sidebar" :error="error"><TextField model-value="Ada" /></FormField>',
  })
  const host = mount(Host)
  const input = host.get('input')
  const note = () => host.get(`[id="${input.attributes('aria-describedby')}"]`).text()
  expect(host.get('label').attributes('for')).toBe(input.attributes('id'))
  expect(note()).toBe('Shown in the sidebar')
  expect(input.attributes('aria-invalid')).toBeUndefined()

  await host.setProps({ error: 'Required' })
  expect(note()).toBe('Required')
  expect(input.attributes('aria-invalid')).toBe('true')
})

test('Escape clears a search first and only then reaches the surroundings', async () => {
  const onKeydown = vi.fn()
  const Host = defineComponent({
    components: { TextField },
    setup: () => ({ query: ref(''), onKeydown }),
    template: '<div @keydown.escape="onKeydown"><TextField v-model="query" type="search" aria-label="Search" /></div>',
  })
  const wrapper = mount(Host)
  const input = wrapper.get('input')
  expect(wrapper.find('button').exists()).toBe(false)
  await input.setValue('notes')
  expect(wrapper.get('button').attributes('aria-label')).toBe('Clear search')

  await input.trigger('keydown', { key: 'Escape' })
  expect(input.element.value).toBe('')
  expect(onKeydown).not.toHaveBeenCalled()
  await input.trigger('keydown', { key: 'Escape' })
  expect(onKeydown).toHaveBeenCalledOnce()
})

test('a password can be shown and hidden', async () => {
  const wrapper = mount(TextField, { props: { modelValue: 'secret', type: 'password' } })
  expect(wrapper.get('input').attributes('type')).toBe('password')
  await wrapper.get('button').trigger('click')
  expect(wrapper.get('input').attributes('type')).toBe('text')
})

test('a select is fully usable with the keyboard, including options with an empty value', async () => {
  const { wrapper, press, highlighted } = mountSelect()
  await press('ArrowDown')
  await flushPromises()
  expect(highlighted()).toBe('Apple')

  await press('ArrowUp')
  expect(highlighted()).toBe('None')
  await press('ArrowUp')
  expect(highlighted()).toBe('Cherry')
  await press('Home')
  await press('ArrowDown')
  await press('ArrowDown')
  expect(highlighted()).toBe('Blueberry')

  await press('Home')
  await press('Enter')
  expect(wrapper.emitted('update:modelValue')).toEqual([['']])
})

test('typing in a closed select jumps to the matching option', async () => {
  const { press, highlighted } = mountSelect()
  await press('b')
  await flushPromises()
  expect(highlighted()).toBe('Blueberry')
})

test('an option that is listed twice does not trap the arrow keys', async () => {
  const { press, highlighted, field } = mountSelect({
    options: undefined,
    groups: [
      { label: 'Favorites', options: [{ value: 'apple', label: 'Apple' }] },
      { label: 'All', options: [{ value: 'apple', label: 'Apple' }, { value: 'cherry', label: 'Cherry' }] },
    ],
  })
  await field.trigger('click')
  await flushPromises()
  await press('ArrowDown')
  await press('ArrowDown')
  expect(highlighted()).toBe('Cherry')
})

test('choosing the current or a disabled option changes nothing', async () => {
  const { wrapper, field } = mountSelect()
  await chooseOption(field, 'apple')
  expect(field.attributes('aria-expanded')).toBe('false')
  await chooseOption(field, 'banana')
  expect(field.attributes('aria-expanded')).toBe('true')
  expect(wrapper.emitted('update:modelValue')).toBeUndefined()
})

test('a select closes when the form is locked', async () => {
  const { wrapper, field } = mountSelect()
  await field.trigger('click')
  await wrapper.setProps({ disabled: true })
  expect(field.attributes('aria-expanded')).toBe('false')
})

test('a filter narrows the list and Enter takes the first match', async () => {
  const { wrapper, field } = mountSelect({ filterable: true })
  await field.trigger('click')
  await flushPromises()
  const search = new DOMWrapper(document.body).get('input[aria-label="Search options"]')
  expect(document.activeElement).toBe(search.element)
  await search.setValue('cher')
  expect(selectOptions(field).map(option => option.text())).toEqual(['Cherry'])
  await search.trigger('keydown', { key: 'Enter' })
  expect(wrapper.emitted('update:modelValue')).toEqual([['cherry']])
})

test('typing on a closed select with a filter starts the search', async () => {
  const { field, press } = mountSelect({ filterable: true })
  await press('c')
  await flushPromises()
  expect(new DOMWrapper(document.body).get<HTMLInputElement>('input[aria-label="Search options"]').element.value).toBe('c')
  expect(selectOptions(field).map(option => option.text())).toEqual(['Cherry'])
})

test('choosing from a list inside the table editor keeps the editor open', async () => {
  const onChoose = vi.fn()
  const Host = defineComponent({
    components: { DataTable, SelectField },
    setup: () => ({ fruits, onChoose, items: [{ id: 'a', fruit: 'apple' }], columns: [{ key: 'fruit', label: 'Fruit', editable: true }] }),
    template: `<DataTable :items="items" :columns="columns">
      <template #edit-col-fruit><SelectField model-value="apple" :options="fruits" data-test="editor" @update:model-value="onChoose" /></template>
    </DataTable>`,
  })
  const wrapper = mount(Host, { attachTo: document.body })
  await wrapper.get('.dt-cell-editable').trigger('dblclick')
  await flushPromises()
  const field = new DOMWrapper(document.body).get('[data-test="editor"]')
  expect(document.activeElement).toBe(field.element)
  await field.trigger('click')
  const option = selectOptions(field)[4]
  option.element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  await option.trigger('click')
  expect(onChoose).toHaveBeenCalledWith('cherry')
  expect(document.querySelector('[data-test="editor"]')).not.toBeNull()

  document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  await flushPromises()
  expect(document.querySelector('[data-test="editor"]')).toBeNull()
})

test('Escape closes only the topmost of two dialogs', async () => {
  const closed = vi.fn()
  mount(defineComponent({
    components: { ModalDialog },
    setup: () => ({ closed }),
    template: `
      <ModalDialog show title="Below" @close="closed('below')" />
      <ModalDialog show title="Above" layer="nested" @close="closed('above')" />`,
  }), { attachTo: document.body })
  await flushPromises()
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  expect(closed.mock.calls).toEqual([['above']])
})
