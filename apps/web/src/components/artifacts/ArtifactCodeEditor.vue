<script setup lang="ts">
/* eslint-disable vue/no-v-html -- highlightSource escapes the source. */
/**
 * An artifact's source, highlighted and editable: a transparent textarea lies
 * exactly over the highlighted text. The text sizes both, and the root scrolls.
 */
import { computed } from 'vue'
import { highlightSource } from '../../utils/markdown'

const props = defineProps<{
  modelValue: string
  language: string
  readonly?: boolean
}>()

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const INDENT = '  '
/** Highlighting runs on every key press; beyond this length it would slow down typing. */
const MAX_HIGHLIGHTED_CHARS = 100_000

// A line break at the very end only takes up a line when something follows it.
const highlighted = computed(() =>
  `${highlightSource(props.modelValue, props.modelValue.length > MAX_HIGHLIGHTED_CHARS ? 'plaintext' : props.language)}\n`)

/** Tab indents the selected lines, or inserts spaces. Shift+Tab still leaves the editor. */
function indent(event: KeyboardEvent): void {
  if (props.readonly || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
  event.preventDefault()
  const area = event.target as HTMLTextAreaElement
  const { value, selectionStart, selectionEnd } = area
  const selected = value.slice(selectionStart, selectionEnd)
  if (!selected.includes('\n')) {
    insert(area, INDENT)
    return
  }
  const start = value.slice(0, selectionStart).lastIndexOf('\n') + 1
  // A selection that ends at the start of a line does not include that line.
  const end = selected.endsWith('\n') ? selectionEnd - 1 : selectionEnd
  const indented = value.slice(start, end).replace(/^(?=.)/gm, INDENT)
  area.setSelectionRange(start, end)
  insert(area, indented)
  area.setSelectionRange(start, start + indented.length)
}

/** Replace the selection as if typed, which keeps the browser's undo history. */
function insert(area: HTMLTextAreaElement, text: string): void {
  if (document.execCommand?.('insertText', false, text)) return
  area.setRangeText(text, area.selectionStart, area.selectionEnd, 'end')
  emit('update:modelValue', area.value)
}
</script>

<template>
  <div class="code-editor msg-markdown h-full overflow-auto">
    <div class="code-layers">
      <pre
        class="code-text hljs font-mono"
        aria-hidden="true"
        v-html="highlighted"
      />
      <textarea
        class="code-text code-input font-mono"
        :value="modelValue"
        :readonly="readonly"
        aria-label="Artifact source"
        wrap="off"
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
        autocorrect="off"
        @input="emit('update:modelValue', ($event.target as HTMLTextAreaElement).value)"
        @keydown.tab="indent"
      />
    </div>
  </div>
</template>

<style scoped>
.code-editor {
  background: var(--color-code-surface);
}

.code-layers {
  display: grid;
  width: max-content;
  min-width: 100%;
  min-height: 100%;
}

/* Everything that places a character must be the same in both layers. */
.code-layers .code-text {
  grid-area: 1 / 1;
  box-sizing: border-box;
  min-width: 100%;
  margin: 0;
  /* Room on the right for the caret after the longest line. */
  padding: 0.75rem 1.5rem 0.75rem 0.75rem;
  border: 0;
  border-radius: 0;
  font-size: 12px;
  font-weight: 400;
  font-style: normal;
  font-variant-ligatures: none;
  line-height: 1.6;
  letter-spacing: normal;
  tab-size: 2;
  white-space: pre;
  overflow-wrap: normal;
  overflow: hidden;
}

.code-layers .code-text :deep(*) {
  font: inherit;
}

.code-layers .code-input {
  width: 100%;
  height: 100%;
  resize: none;
  outline: none;
  background: transparent;
  color: transparent;
  caret-color: var(--color-theme-100);
}

.code-input::selection {
  background: color-mix(in srgb, var(--color-accent-500) 35%, transparent);
  color: transparent;
}
</style>
