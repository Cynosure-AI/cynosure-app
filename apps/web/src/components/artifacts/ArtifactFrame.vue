<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { api } from '../../api/client'
import { useArtifactsStore } from '../../stores/artifacts.store'
import { usePreferencesStore } from '../../stores/preferences.store'
import { flushArtifactData, hasPendingArtifactData, saveArtifactData } from './artifact-data'
import { ARTIFACT_SANDBOX, readFrameMessage } from './frame-messages'

/** Shows an artifact page in a sandboxed frame and saves what it writes to localStorage. */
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

const store = useArtifactsStore()
const prefs = usePreferencesStore()
const frameRef = ref<HTMLIFrameElement | null>(null)
const loading = ref(true)

const wanted = computed(() => {
  const src = api.artifacts.renderUrl(props.artifactId, props.version, prefs.activeTheme.scheme)
  return { artifactId: props.artifactId, src, key: `${src}#${props.reloadKey ?? 0}` }
})
/** The page in the frame. It carries its artifact's id, because it can still write while the next one is prepared. */
const shown = shallowRef<{ artifactId: string; src: string; key: string } | null>(null)

watch(wanted, async (next) => {
  loading.value = true
  // The page starts with the saved data, so what is still being saved comes first.
  if (hasPendingArtifactData(next.artifactId)) await flushArtifactData(next.artifactId)
  if (wanted.value === next) shown.value = next
}, { immediate: true })

function onMessage(event: MessageEvent): void {
  const message = readFrameMessage(event, frameRef.value)
  if (message?.type === 'ready') {
    loading.value = false
    emit('ready')
  } else if (message?.type === 'error') {
    emit('error', message.message, message.detail)
  } else if (message?.type === 'storage' && shown.value) {
    saveArtifactData(shown.value.artifactId, message.changes)
    store.setHasSavedData(shown.value.artifactId, true)
  }
}

onMounted(() => window.addEventListener('message', onMessage))
onBeforeUnmount(() => window.removeEventListener('message', onMessage))
</script>

<template>
  <div class="relative h-full w-full bg-white dark:bg-theme-950">
    <iframe
      v-if="shown"
      :key="shown.key"
      ref="frameRef"
      :src="shown.src"
      :sandbox="ARTIFACT_SANDBOX"
      referrerpolicy="no-referrer"
      allow="clipboard-write; fullscreen"
      title="Artifact preview"
      class="h-full w-full border-0 bg-white dark:bg-theme-950"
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
