<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import { useRoute, useRouter } from 'vue-router'
import { useArtifactsStore } from '../stores/artifacts.store'
import { useProjectsStore } from '../stores/projects.store'
import { useProjectChat } from '../composables/useProjectChat'
import { artifactEditDraft } from '../components/artifacts/artifact-meta'
import ArtifactViewer from '../components/artifacts/ArtifactViewer.vue'

/** One artifact, full page, opened from the gallery. */
const route = useRoute()
const router = useRouter()
const store = useArtifactsStore()
const projects = useProjectsStore()
const { startProjectChat, startDraftChat } = useProjectChat()

const artifactId = computed(() => String(route.params.id))
const version = ref<number | null>(null)
watch(artifactId, () => { version.value = null })

const detail = computed(() => store.details[artifactId.value] ?? null)
const conversationId = computed(() => detail.value?.conversationId ?? null)
const startingChat = ref(false)

/** Open a new chat, in the artifact's project if it has one, with a request to change the shown version. */
async function editInNewChat(): Promise<void> {
  const artifact = detail.value
  if (!artifact || startingChat.value) return
  startingChat.value = true
  const draft = artifactEditDraft(artifact, version.value)
  try {
    if (artifact.projectId) await projects.ensureLoaded().catch(() => undefined)
    const project = projects.get(artifact.projectId)
    if (project) await startProjectChat(project, { draft })
    else await startDraftChat(draft)
  } finally {
    startingChat.value = false
  }
}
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
      <button
        v-if="detail"
        type="button"
        class="ml-auto inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-ink-muted hover:bg-theme-800 hover:text-theme-100 disabled:opacity-50"
        :disabled="startingChat"
        title="Change this artifact from a new chat"
        @click="editInNewChat"
      >
        <Icon
          icon="lucide:message-circle-plus"
          class="h-4 w-4"
        />
        Edit in new chat
      </button>
      <RouterLink
        v-if="conversationId"
        :to="{ name: 'conversation', params: { conversationId } }"
        class="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-ink-muted hover:bg-theme-800 hover:text-theme-100"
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
