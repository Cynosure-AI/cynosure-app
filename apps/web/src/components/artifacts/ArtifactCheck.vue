<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { ArtifactCheckError, ArtifactCheckRequest } from '@shared/types'
import { api } from '../../api/client'
import { usePreferencesStore } from '../../stores/preferences.store'
import { mermaidError } from '../../utils/mermaid'
import { readFrameMessage, splitErrorText } from './frame-messages'

/** Opens one version once and reports its errors, or null when it did not finish loading. */
const props = defineProps<{ check: ArtifactCheckRequest }>()
const emit = defineEmits<{ done: [errors: ArtifactCheckError[] | null] }>()

/** Below the server's limit in artifact-check.ts. */
const LOAD_LIMIT_MS = 6000
/** Effects and first timers run after the page has loaded. */
const SETTLE_MS = 800

const inFrame = props.check.type !== 'mermaid'
const frameRef = ref<HTMLIFrameElement | null>(null)
const src = api.artifacts.renderUrl(props.check.artifactId, props.check.version, usePreferencesStore().activeTheme.scheme)
const errors: ArtifactCheckError[] = []
let loaded = false
let timer: ReturnType<typeof setTimeout> | undefined

function finish(): void {
  emit('done', loaded || errors.length ? errors : null)
}

function onMessage(event: MessageEvent): void {
  const message = readFrameMessage(event, frameRef.value)
  if (message?.type === 'ready' && !loaded) {
    loaded = true
    clearTimeout(timer)
    timer = setTimeout(finish, SETTLE_MS)
  } else if (message?.type === 'error') {
    const text = message.logged ? `console.error: ${message.message}` : message.message
    if (!errors.some((error) => error.message === text)) errors.push({ message: text, detail: message.detail })
  }
  // What the page saves is ignored: only a page the user opened changes its data.
}

async function checkDiagram(): Promise<void> {
  try {
    const { content } = await api.artifacts.getVersion(props.check.artifactId, props.check.version)
    const error = await mermaidError(content)
    emit('done', error ? [splitErrorText(error)] : [])
  } catch {
    emit('done', null)
  }
}

onMounted(() => {
  if (!inFrame) {
    void checkDiagram()
    return
  }
  window.addEventListener('message', onMessage)
  timer = setTimeout(finish, LOAD_LIMIT_MS)
})

onBeforeUnmount(() => {
  clearTimeout(timer)
  window.removeEventListener('message', onMessage)
})
</script>

<template>
  <iframe
    v-if="inFrame"
    ref="frameRef"
    :src="src"
    sandbox="allow-scripts"
    referrerpolicy="no-referrer"
    tabindex="-1"
    title=""
    class="absolute left-0 top-0 h-[768px] w-[1024px] border-0"
  />
</template>
