<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useArtifactsStore } from '../../stores/artifacts.store'
import ArtifactViewer from './ArtifactViewer.vue'

/** The open artifact beside the chat. Resizable on wide screens, full screen on narrow ones. */
const emit = defineEmits<{ fix: [text: string] }>()

const MIN_WIDTH = 360
const MIN_CHAT_WIDTH = 360

const store = useArtifactsStore()
const panelRef = ref<HTMLElement | null>(null)
const dragging = ref(false)

const version = computed({
  get: () => store.openVersion,
  set: (value: number | null) => { store.openVersion = value },
})

function maxWidth(): number {
  const container = panelRef.value?.parentElement?.clientWidth ?? window.innerWidth
  return Math.max(MIN_WIDTH, container - MIN_CHAT_WIDTH)
}

function clampWidth(width: number): number {
  return Math.round(Math.min(Math.max(width, MIN_WIDTH), maxWidth()))
}

const width = computed(() => `${clampWidth(store.panelWidth)}px`)

let startX = 0
let startWidth = 0

function onPointerMove(event: PointerEvent): void {
  store.panelWidth = clampWidth(startWidth + (startX - event.clientX))
}

function stopDrag(): void {
  dragging.value = false
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', stopDrag)
}

function startDrag(event: PointerEvent): void {
  event.preventDefault()
  startX = event.clientX
  startWidth = clampWidth(store.panelWidth)
  dragging.value = true
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', stopDrag)
}

function onHandleKey(event: KeyboardEvent): void {
  const step = event.shiftKey ? 80 : 24
  if (event.key === 'ArrowLeft') store.panelWidth = clampWidth(clampWidth(store.panelWidth) + step)
  else if (event.key === 'ArrowRight') store.panelWidth = clampWidth(clampWidth(store.panelWidth) - step)
  else return
  event.preventDefault()
}

onBeforeUnmount(stopDrag)
</script>

<template>
  <aside
    v-if="store.openId"
    ref="panelRef"
    class="artifact-panel fixed inset-0 z-40 flex min-h-0 bg-theme-900 md:relative md:inset-auto md:z-auto md:shrink-0 md:border-l md:border-theme-700/60"
    :style="{ '--artifact-panel-width': width }"
  >
    <div
      class="absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize md:block"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize artifact panel"
      :aria-valuenow="clampWidth(store.panelWidth)"
      tabindex="0"
      @pointerdown="startDrag"
      @keydown="onHandleKey"
    >
      <div
        class="mx-auto h-full w-0.5 transition-colors"
        :class="dragging ? 'bg-accent-500' : 'bg-transparent hover:bg-accent-500/60'"
      />
    </div>
    <!-- While dragging, the frame would swallow pointer events. -->
    <div
      v-if="dragging"
      class="fixed inset-0 z-50 cursor-col-resize"
    />
    <ArtifactViewer
      v-model:version="version"
      :artifact-id="store.openId"
      can-fix
      closable
      class="min-w-0 flex-1"
      @close="store.close()"
      @fix="emit('fix', $event)"
    />
  </aside>
</template>

<style scoped>
@media (min-width: 768px) {
  .artifact-panel {
    width: var(--artifact-panel-width);
  }
}
</style>
