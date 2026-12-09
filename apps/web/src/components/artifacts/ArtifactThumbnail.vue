<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Icon } from '@iconify/vue'
import type { ArtifactType } from '@shared/types'
import { api } from '../../api/client'
import { isDarkTheme } from '../../utils/theme-brightness'
import { ARTIFACT_TYPE_META } from './artifact-meta'

/**
 * A small, non-interactive picture of an artifact for the gallery. The page
 * is laid out at desktop width and scaled down, and only loads once the card
 * scrolls near the viewport. Like the full view, the frame never gets
 * allow-same-origin; it also gets no popups, modals or forms.
 */
const props = defineProps<{
  artifactId: string
  version: number
  type: ArtifactType
}>()

/** Width the page is laid out at before it is scaled to the card. */
const LAYOUT_WIDTH = 1200

const root = ref<HTMLElement | null>(null)
const visible = ref(false)
const loaded = ref(false)
const scale = ref(0.25)
const frameHeight = ref(750)
const theme = ref<'light' | 'dark'>('dark')

const meta = computed(() => ARTIFACT_TYPE_META[props.type])
const src = computed(() => api.artifacts.renderUrl(props.artifactId, props.version, theme.value))

let intersection: IntersectionObserver | null = null
let resize: ResizeObserver | null = null

function measure(): void {
  const box = root.value?.getBoundingClientRect()
  if (!box?.width) return
  scale.value = box.width / LAYOUT_WIDTH
  frameHeight.value = Math.ceil(box.height / scale.value)
}

onMounted(() => {
  theme.value = isDarkTheme() ? 'dark' : 'light'
  if (!root.value) return
  if (typeof IntersectionObserver === 'undefined') {
    visible.value = true
  } else {
    intersection = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      visible.value = true
      intersection?.disconnect()
      intersection = null
    }, { rootMargin: '300px 0px' })
    intersection.observe(root.value)
  }
  if (typeof ResizeObserver !== 'undefined') {
    resize = new ResizeObserver(measure)
    resize.observe(root.value)
  }
  measure()
})

onBeforeUnmount(() => {
  intersection?.disconnect()
  resize?.disconnect()
})
</script>

<template>
  <div
    ref="root"
    class="artifact-thumb relative h-full w-full overflow-hidden"
    :style="{ '--type-color': meta.color }"
    aria-hidden="true"
  >
    <div
      class="artifact-thumb-placeholder absolute inset-0 flex items-center justify-center transition-opacity duration-300"
      :class="loaded ? 'opacity-0' : 'opacity-100'"
    >
      <Icon
        :icon="meta.icon"
        class="h-9 w-9 text-(--type-color) opacity-70"
      />
    </div>
    <iframe
      v-if="visible"
      :src="src"
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      tabindex="-1"
      title=""
      class="pointer-events-none absolute left-0 top-0 origin-top-left border-0 transition-opacity duration-300"
      :class="[loaded ? 'opacity-100' : 'opacity-0', theme === 'dark' ? 'bg-theme-950' : 'bg-white']"
      :style="{ width: `${LAYOUT_WIDTH}px`, height: `${frameHeight}px`, transform: `scale(${scale})` }"
      @load="loaded = true"
    />
  </div>
</template>

<style scoped>
.artifact-thumb-placeholder {
  background:
    radial-gradient(120% 90% at 100% 0%, color-mix(in srgb, var(--type-color) 22%, transparent), transparent 60%),
    color-mix(in srgb, var(--type-color) 7%, var(--color-theme-950, #0b0b0f));
}
</style>
