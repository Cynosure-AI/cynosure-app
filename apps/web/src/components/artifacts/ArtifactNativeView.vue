<script setup lang="ts">
/* eslint-disable vue/no-v-html -- renderMarkdown sanitizes untrusted content before rendering. */
import { computed, ref } from 'vue'
import type { ArtifactType } from '@shared/types'
import { handleMarkdownClick, renderMarkdown } from '../../utils/markdown'
import { useMermaidDiagrams } from '../../composables/useMermaidDiagrams'
import { codeFence } from './artifact-meta'

/** Markdown and Mermaid artifacts, rendered with the app's own sanitized renderer. */
const props = defineProps<{
  type: Extract<ArtifactType, 'markdown' | 'mermaid'>
  content: string
}>()

const rootRef = ref<HTMLElement | null>(null)
const rendered = computed(() => renderMarkdown(props.type === 'mermaid' ? codeFence(props.content, 'mermaid') : props.content))
useMermaidDiagrams(rootRef, () => rendered.value)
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
