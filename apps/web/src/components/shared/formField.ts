/** Links a FormField's label and hint to the control inside it. */
import { computed, inject, useAttrs, type ComputedRef, type InjectionKey } from 'vue'

export interface FormFieldContext {
  id: string
  describedBy: string | undefined
  invalid: boolean
}

export const formFieldKey: InjectionKey<ComputedRef<FormFieldContext>> = Symbol('form-field')

/** Attributes for the actual input of a field component. Its own attributes win. */
export function useFieldAttrs(): ComputedRef<Record<string, unknown>> {
  const field = inject(formFieldKey, null)
  const attrs = useAttrs()
  return computed(() => {
    const own: Record<string, unknown> = { ...attrs }
    delete own.class
    delete own.style
    return {
      id: field?.value.id,
      'aria-describedby': field?.value.describedBy,
      'aria-invalid': field?.value.invalid || undefined,
      ...own,
    }
  })
}
