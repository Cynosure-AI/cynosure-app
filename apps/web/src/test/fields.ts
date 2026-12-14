import { DOMWrapper, flushPromises, type VueWrapper } from '@vue/test-utils'

/** What `wrapper.get()` returns. */
type Field = Omit<DOMWrapper<Element>, 'exists'>

/** The control that a visible label names, the way people find it. */
export function fieldByLabel(wrapper: VueWrapper | DOMWrapper<Element>, label: string): Field {
  const match = wrapper.findAll('label[for]').find(item => item.text().replace(/ (\*|\(optional\))$/, '') === label)
  if (!match) throw new Error(`No field with the label "${label}"`)
  return wrapper.get(`[id="${match.attributes('for')}"]`)
}

/** The options of an open SelectField. They render into <body>, outside the mounted component. */
export function selectOptions(field: Field): DOMWrapper<Element>[] {
  const list = document.getElementById(field.attributes('aria-controls') ?? '')
  if (!list) throw new Error('The select is not open')
  return new DOMWrapper(list).findAll('[role="option"]')
}

/** Opens a SelectField through its button and clicks the option with this value. */
export async function chooseOption(field: Field, value: string | number): Promise<void> {
  await field.trigger('click')
  const option = selectOptions(field).find(item => item.attributes('data-value') === String(value))
  if (!option) throw new Error(`No option with the value "${value}"`)
  await option.trigger('click')
  await flushPromises()
}
