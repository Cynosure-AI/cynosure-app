<script setup lang="ts">
/**
 * Label, hint and error around one TextField, TextAreaField or select. The
 * control inside is linked to them by itself, so it needs no id.
 */
import { computed, provide, useId, useSlots } from 'vue'
import { formFieldKey } from './formField'

const props = defineProps<{
  label: string
  hint?: string
  error?: string
  optional?: boolean
  required?: boolean
  /** Only when something outside has to point at the control. */
  id?: string
}>()

const slots = useSlots()
const ownId = useId()
const controlId = computed(() => props.id ?? `field-${ownId}`)
const noteId = computed(() => `${controlId.value}-note`)

provide(formFieldKey, computed(() => ({
  id: controlId.value,
  describedBy: props.error || props.hint || slots.hint ? noteId.value : undefined,
  invalid: Boolean(props.error),
})))
</script>

<template>
  <div>
    <div class="mb-1.5 flex items-center justify-between gap-3">
      <label
        :for="controlId"
        class="text-sm text-ink-secondary"
      >{{ label }}<span
        v-if="optional"
        class="text-ink-faint"
      > (optional)</span><span
        v-else-if="required"
        class="text-status-danger"
      > *</span></label>
      <slot name="label-end" />
    </div>
    <slot />
    <p
      v-if="error"
      :id="noteId"
      class="mt-1.5 text-xs text-status-danger"
      role="alert"
    >
      {{ error }}
    </p>
    <p
      v-else-if="hint || $slots.hint"
      :id="noteId"
      class="mt-1.5 text-xs leading-relaxed text-ink-muted"
    >
      <slot name="hint">
        {{ hint }}
      </slot>
    </p>
  </div>
</template>
