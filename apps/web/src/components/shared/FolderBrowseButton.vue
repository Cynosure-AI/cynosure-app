<script setup lang="ts">
import { ref } from 'vue'
import BaseButton from './BaseButton.vue'
import FolderPickerDialog from './FolderPickerDialog.vue'

defineProps<{
  /** Folder the in-app picker opens at. */
  initialPath?: string
}>()

const emit = defineEmits<{
  select: [path: string]
}>()

const electron = (window as unknown as { electron?: { chooseFileAccessDirectory?: () => Promise<string | null> } }).electron
const pickerOpen = ref(false)

/** Desktop builds use the native dialog; the browser falls back to the server-backed picker. */
async function browse(): Promise<void> {
  if (electron?.chooseFileAccessDirectory) {
    const selected = await electron.chooseFileAccessDirectory()
    if (selected) emit('select', selected)
    return
  }
  pickerOpen.value = true
}
</script>

<template>
  <BaseButton
    icon="lucide:folder-open"
    class="shrink-0"
    @click="browse"
  >
    Browse
  </BaseButton>
  <FolderPickerDialog
    :show="pickerOpen"
    :initial-path="initialPath"
    @close="pickerOpen = false"
    @select="emit('select', $event)"
  />
</template>
