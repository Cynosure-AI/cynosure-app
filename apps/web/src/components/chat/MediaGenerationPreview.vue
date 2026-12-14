<script setup lang="ts">
/** Holds the place of images or a video the model is still making, in their shape. */
import { computed, onBeforeUnmount, ref } from 'vue'
import { Icon } from '@iconify/vue'
import type { PendingMedia } from '@shared/types'
import DevelopingField from '../shared/DevelopingField.vue'
import { formatDuration } from '../../utils/format-duration'

const props = defineProps<{
  media: PendingMedia
  startedAt?: number
}>()

const count = computed(() => Math.max(1, props.media.count ?? 1))
const label = computed(() => count.value > 1 ? `Generating ${count.value} images` : `Generating ${props.media.kind}`)

const ratio = computed(() => {
  const [width, height] = (props.media.aspectRatio ?? '').split(':').map(Number)
  if (width && height && width > 0 && height > 0) return width / height
  return props.media.kind === 'video' ? 16 / 9 : 4 / 3
})
// A single one is as large as the finished image, but keeps its shape when it would be too tall.
const size = computed(() => count.value > 1 ? undefined : { width: `min(36rem, ${(70 * ratio.value).toFixed(2)}vh)` })

const now = ref(Date.now())
const timer = setInterval(() => { now.value = Date.now() }, 1000)
onBeforeUnmount(() => clearInterval(timer))
</script>

<template>
  <div
    class="relative max-w-full"
    :class="{ 'grid w-3xl grid-cols-2 gap-2 md:grid-cols-3': count > 1 }"
    :style="size"
    data-testid="media-generation-preview"
  >
    <div
      v-for="tile in count"
      :key="tile"
      class="overflow-hidden rounded-lg border border-theme-600 bg-theme-950"
      :style="{ aspectRatio: ratio }"
    >
      <DevelopingField />
    </div>
    <div class="absolute bottom-2 left-2 flex items-center gap-2 rounded-md border border-theme-700 bg-theme-950/85 px-2.5 py-1.5 text-xs text-ink-secondary backdrop-blur-sm">
      <Icon
        :icon="media.kind === 'video' ? 'lucide:video' : 'lucide:image'"
        class="h-3.5 w-3.5 shrink-0 text-accent-fg"
      />
      <span
        role="status"
        class="text-shimmer"
      >{{ label }}</span>
      <span
        v-if="startedAt !== undefined"
        class="tabular-nums text-ink-faint"
      >{{ formatDuration(now - startedAt) }}</span>
    </div>
  </div>
</template>
