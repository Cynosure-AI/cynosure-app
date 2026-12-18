<script setup lang="ts">
import { ref, watch } from 'vue'
import BaseButton from '../../shared/BaseButton.vue'
import ModalDialog from '../../shared/ModalDialog.vue'
import PromptSmartTagPicker from '../../shared/PromptSmartTagPicker.vue'
import TextAreaField from '../../shared/TextAreaField.vue'

const props = defineProps<{
  modelValue: boolean
  systemPrompt: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  'update:systemPrompt': [value: string]
}>()

const draft = ref('')
const textareaRef = ref<InstanceType<typeof TextAreaField> | null>(null)

watch(() => props.modelValue, (open) => {
  if (open) draft.value = props.systemPrompt
})

function save(): void {
  emit('update:systemPrompt', draft.value)
  emit('update:modelValue', false)
}

function close(): void {
  emit('update:modelValue', false)
}

function insertSmartTag(tag: string): void {
  const el = textareaRef.value?.textarea
  if (!el) {
    draft.value = `${draft.value}${tag}`
    return
  }

  const start = el.selectionStart ?? draft.value.length
  const end = el.selectionEnd ?? draft.value.length
  draft.value = `${draft.value.slice(0, start)}${tag}${draft.value.slice(end)}`

  requestAnimationFrame(() => {
    el.focus()
    const cursor = start + tag.length
    el.setSelectionRange(cursor, cursor)
  })
}
</script>

<template>
  <ModalDialog
    :show="modelValue"
    title="Instructions for this chat"
    icon="lucide:scroll-text"
    icon-color="accent"
    max-width="max-w-3xl"
    @close="close"
  >
    <div class="flex items-start justify-between gap-3 mb-3">
      <p class="text-xs text-ink-muted">
        Tell the assistant how to behave in this chat. Cynosure's own instructions still apply.
      </p>
      <PromptSmartTagPicker @insert="insertSmartTag" />
    </div>
    <TextAreaField
      ref="textareaRef"
      v-model="draft"
      mono
      aria-label="Instructions"
      placeholder="e.g. Answer briefly and in German."
      rows="26"
    />

    <template #actions>
      <div class="flex justify-end gap-2">
        <BaseButton @click="close">
          Cancel
        </BaseButton>
        <BaseButton
          variant="primary"
          @click="save"
        >
          Save
        </BaseButton>
      </div>
    </template>
  </ModalDialog>
</template>
