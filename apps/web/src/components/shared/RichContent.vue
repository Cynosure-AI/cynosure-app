<script setup lang="ts">
/* eslint-disable vue/no-v-html -- renderMarkdown sanitizes untrusted content before rendering. */
import { computed, ref } from 'vue'
import { formatRichContent } from '../../utils/rich-content'
import { handleMarkdownClick, renderMarkdown } from '../../utils/markdown'
import { useMermaidDiagrams } from '../../composables/useMermaidDiagrams'

const props = defineProps<{
  content: unknown
  /** The content is known to be Markdown, so do not guess whether it is JSON or code. */
  markdown?: boolean
  tone?: 'default' | 'muted' | 'error'
}>()

const formatted = computed(() => props.markdown
  ? { kind: 'markdown' as const, markdown: String(props.content ?? '') }
  : formatRichContent(props.content))
const rendered = computed(() => renderMarkdown(formatted.value.markdown))
const rootRef = ref<HTMLElement | null>(null)
useMermaidDiagrams(rootRef, () => rendered.value)
</script>

<template>
  <div
    ref="rootRef"
    class="rich-content msg-markdown min-w-0 overflow-auto leading-relaxed"
    :class="[
      `rich-content--${formatted.kind}`,
      tone === 'error' ? 'text-status-danger' : tone === 'muted' ? 'text-ink-muted' : 'text-theme-300',
    ]"
    :data-content-kind="formatted.kind"
    @click="handleMarkdownClick"
    v-html="rendered"
  />
</template>

<style scoped>
.rich-content {
  overflow-wrap: anywhere;
}

.rich-content :deep(> :first-child) {
  margin-top: 0;
}

.rich-content :deep(> :last-child) {
  margin-bottom: 0;
}

.rich-content :deep(.code-block-wrapper) {
  margin: 0;
}

.rich-content :deep(pre) {
  max-height: inherit;
  overflow: auto;
}
</style>
