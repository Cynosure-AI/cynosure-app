<script setup lang="ts">
/* eslint-disable vue/no-v-html -- renderMarkdown sanitizes untrusted content before rendering. */
import { computed, ref, watch } from 'vue'
import type { ArtifactType } from '@shared/types'
import { handleMarkdownClick, renderMarkdown } from '../../utils/markdown'
import { useMermaidDiagrams } from '../../composables/useMermaidDiagrams'
import { mermaidError } from '../../utils/mermaid'
import { codeFence } from './artifact-meta'
import { splitErrorText } from './frame-messages'

/** Markdown and Mermaid artifacts, rendered with the app's own sanitized renderer. */
const props = defineProps<{
  type: Extract<ArtifactType, 'markdown' | 'mermaid'>
  content: string
}>()

const emit = defineEmits<{ error: [message: string, detail: string] }>()

const rootRef = ref<HTMLElement | null>(null)
const rendered = computed(() => renderMarkdown(props.type === 'mermaid' ? codeFence(props.content, 'mermaid') : props.content))
useMermaidDiagrams(rootRef, () => rendered.value)

// A diagram that cannot be drawn stays visible as code, so say why.
watch(() => [props.type, props.content] as const, async ([type, content]) => {
  const error = type === 'mermaid' ? await mermaidError(content) : null
  if (!error || content !== props.content) return
  const { message, detail } = splitErrorText(error)
  emit('error', message, detail)
}, { immediate: true })
</script>

<template>
  <div class="h-full overflow-auto">
    <div
      ref="rootRef"
      class="msg-markdown artifact-document mx-auto min-w-0 max-w-3xl px-6 py-6 leading-relaxed text-theme-200"
      :class="{ 'artifact-document--diagram': type === 'mermaid' }"
      @click="handleMarkdownClick"
      v-html="rendered"
    />
  </div>
</template>

<style scoped>
.artifact-document {
  overflow-wrap: anywhere;
}

.artifact-document--diagram {
  max-width: none;
}

.artifact-document--diagram :deep(.code-block-wrapper) {
  border: 0;
  background: transparent;
}
</style>
