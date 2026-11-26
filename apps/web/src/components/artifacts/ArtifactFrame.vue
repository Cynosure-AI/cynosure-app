<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api } from '../../api/client'
import { usePreferencesStore } from '../../stores/preferences.store'
import { isDarkTheme } from '../../utils/theme-brightness'

/**
 * Shows an artifact page in a sandboxed frame. The frame never gets
 * allow-same-origin, so model-written code runs at an opaque origin and cannot
 * reach the app, its storage, the Electron bridge or the API with our origin.
 */
const props = defineProps<{
  artifactId: string
  version: number
  /** Changing it reloads the page. */
  reloadKey?: number
}>()

const emit = defineEmits<{
  error: [message: string, detail: string]
  ready: []
}>()

const SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads'

const prefs = usePreferencesStore()
const frameRef = ref<HTMLIFrameElement | null>(null)
const theme = ref<'light' | 'dark'>('dark')
const loading = ref(true)

function readTheme(): void {
  theme.value = isDarkTheme() ? 'dark' : 'light'
}

const src = computed(() => api.artifacts.renderUrl(props.artifactId, props.version, theme.value))

watch(() => prefs.theme, () => requestAnimationFrame(readTheme))
watch([src, () => props.reloadKey], () => { loading.value = true })

interface FrameMessage { source: 'cynosure-artifact'; type: string; message?: unknown; detail?: unknown }

function isFrameMessage(data: unknown): data is FrameMessage {
  return Boolean(data && typeof data === 'object' && (data as { source?: unknown }).source === 'cynosure-artifact')
}

function onMessage(event: MessageEvent): void {
  // Only our own frame may report; any other window is ignored.
  if (!frameRef.value || event.source !== frameRef.value.contentWindow || !isFrameMessage(event.data)) return
  const { type, message, detail } = event.data
  if (type === 'ready') {
    loading.value = false
    emit('ready')
  } else if (type === 'error' || type === 'console-error') {
    // Logged errors carry their stack in the text; show its first line and keep the rest as detail.
    const text = String(message ?? 'Unknown error')
    const [first, ...rest] = text.split('\n')
    const extra = String(detail ?? '') || rest.join('\n')
    emit('error', first.slice(0, 2000), extra.slice(0, 4000))
  }
}

onMounted(() => {
  readTheme()
  window.addEventListener('message', onMessage)
})
onBeforeUnmount(() => window.removeEventListener('message', onMessage))

defineExpose({ isFrameMessage })
</script>

<template>
  <div class="relative h-full w-full bg-white dark:bg-theme-950">
    <iframe
      :key="`${src}#${reloadKey ?? 0}`"
      ref="frameRef"
      :src="src"
      :sandbox="SANDBOX"
      referrerpolicy="no-referrer"
      allow="clipboard-write; fullscreen"
      title="Artifact preview"
      class="h-full w-full border-0"
      :class="theme === 'dark' ? 'bg-theme-950' : 'bg-white'"
      @load="loading = false"
    />
    <div
      v-if="loading"
      class="pointer-events-none absolute inset-x-0 top-0 h-0.5 overflow-hidden"
      aria-hidden="true"
    >
      <div class="artifact-frame-progress h-full w-1/3 bg-accent-500" />
    </div>
  </div>
</template>

<style scoped>
.artifact-frame-progress {
  animation: artifact-frame-progress 1.1s ease-in-out infinite;
}

@keyframes artifact-frame-progress {
  from { transform: translateX(-100%); }
  to { transform: translateX(300%); }
}

@media (prefers-reduced-motion: reduce) {
  .artifact-frame-progress { animation: none; }
}
</style>
