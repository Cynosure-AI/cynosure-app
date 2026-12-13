<script setup lang="ts">
/** The standard multi-line field. For a label use FormField. */
import { ref } from 'vue'
import { useFieldAttrs } from './formField'

defineOptions({ inheritAttrs: false })

defineProps<{
  /** For prompts, instructions and code. */
  mono?: boolean
  /** Grow with the text instead of scrolling; set the smallest height with `class`. */
  grow?: boolean
}>()

const model = defineModel<string | null>()

const textarea = ref<HTMLTextAreaElement | null>(null)
const fieldAttrs = useFieldAttrs()

defineExpose({ focus: () => textarea.value?.focus(), textarea })
</script>

<template>
  <textarea
    ref="textarea"
    v-model="model"
    v-bind="fieldAttrs"
    class="field block w-full px-3 py-2 text-sm leading-relaxed"
    :class="[mono && 'font-mono', grow ? 'field-sizing-content resize-none' : 'resize-y', $attrs.class]"
    :style="($attrs.style as string)"
  />
</template>
