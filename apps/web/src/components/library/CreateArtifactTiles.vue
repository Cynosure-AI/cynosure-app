<script setup lang="ts">
import { ref } from 'vue'
import { Icon } from '@iconify/vue'
import type { ArtifactType, ProjectDto } from '@shared/types'
import { useProjectChat } from '../../composables/useProjectChat'
import { ARTIFACT_TYPE_META } from '../artifacts/artifact-meta'

/** Artifacts are made in chats: each tile opens one with a request for its type, ready to finish and send. */
const props = defineProps<{ project: ProjectDto | null }>()

const { startProjectChat, startDraftChat } = useProjectChat()
const startingType = ref<ArtifactType | null>(null)
const typeEntries = Object.entries(ARTIFACT_TYPE_META) as [ArtifactType, (typeof ARTIFACT_TYPE_META)[ArtifactType]][]

async function startArtifact(type: ArtifactType): Promise<void> {
  if (startingType.value) return
  startingType.value = type
  const draft = ARTIFACT_TYPE_META[type].starter
  try {
    if (props.project) await startProjectChat(props.project, { draft })
    else await startDraftChat(draft)
  } finally {
    startingType.value = null
  }
}
</script>

<template>
  <section aria-labelledby="artifact-create-heading">
    <h2
      id="artifact-create-heading"
      class="mb-2.5 text-xs font-medium text-ink-muted"
    >
      Create something new{{ project ? ` in ${project.name}` : '' }}
    </h2>
    <div class="flex gap-3 overflow-x-auto pb-1">
      <button
        v-for="[type, meta] in typeEntries"
        :key="type"
        type="button"
        class="create-tile group shrink-0 text-left focus-visible:outline-none"
        :style="{ '--type-color': meta.color }"
        :disabled="startingType !== null"
        :aria-label="`New ${meta.label.toLowerCase()}: opens a chat with a request to finish`"
        @click="startArtifact(type)"
      >
        <span class="create-tile-face relative flex h-20 w-32 items-center justify-center overflow-hidden rounded-xl transition sm:w-36">
          <Icon
            :icon="meta.icon"
            class="create-tile-watermark pointer-events-none absolute -right-3 -bottom-4 h-16 w-16"
          />
          <Icon
            :icon="startingType === type ? 'svg-spinners:ring-resize' : meta.icon"
            class="relative h-8 w-8 text-(--type-color) transition-transform group-hover:scale-110"
          />
        </span>
        <span class="mt-1.5 block text-sm font-medium text-theme-200 group-hover:text-theme-100">
          {{ meta.label }}
        </span>
      </button>
    </div>
  </section>
</template>

<style scoped>

.create-tile-face {
  background:
    radial-gradient(110% 120% at 100% 100%, color-mix(in srgb, var(--type-color) 30%, transparent), transparent 65%),
    color-mix(in srgb, var(--type-color) 16%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--type-color) 28%, transparent);
}

.create-tile:hover .create-tile-face {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--type-color) 55%, transparent);
}

.create-tile:focus-visible .create-tile-face {
  box-shadow: 0 0 0 2px var(--type-color);
}

.create-tile:disabled {
  cursor: progress;
}

.create-tile-watermark {
  color: var(--type-color);
  opacity: 0.14;
}
</style>
