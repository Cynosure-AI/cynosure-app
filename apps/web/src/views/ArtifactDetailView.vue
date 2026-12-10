<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import { useRoute, useRouter } from 'vue-router'
import { useArtifactsStore } from '../stores/artifacts.store'
import ArtifactViewer from '../components/artifacts/ArtifactViewer.vue'

/** One artifact, full page, opened from the gallery. */
const route = useRoute()
const router = useRouter()
const store = useArtifactsStore()

const artifactId = computed(() => String(route.params.id))
const version = ref<number | null>(null)
watch(artifactId, () => { version.value = null })

const conversationId = computed(() => store.details[artifactId.value]?.conversationId ?? null)
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <nav class="page-header flex items-center gap-2 border-b border-theme-800/60 bg-theme-950/95 px-3 py-2 text-sm backdrop-blur-sm">
      <button
        type="button"
        class="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-ink-muted hover:bg-theme-800 hover:text-theme-100"
        @click="router.push({ name: 'artifacts' })"
      >
        <Icon
          icon="lucide:arrow-left"
          class="h-4 w-4"
        />
        Artifacts
      </button>
      <RouterLink
        v-if="conversationId"
        :to="{ name: 'conversation', params: { conversationId } }"
        class="ml-auto inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-ink-muted hover:bg-theme-800 hover:text-theme-100"
      >
        <Icon
          icon="lucide:message-circle"
          class="h-4 w-4"
        />
        Open chat
      </RouterLink>
    </nav>
    <ArtifactViewer
      v-model:version="version"
      :artifact-id="artifactId"
      class="min-h-0 flex-1"
    />
  </div>
</template>
