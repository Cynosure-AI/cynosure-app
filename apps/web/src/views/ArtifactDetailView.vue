<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useArtifactsStore } from '../stores/artifacts.store'
import { useProjectsStore } from '../stores/projects.store'
import { useProjectChat } from '../composables/useProjectChat'
import { artifactEditDraft } from '../components/artifacts/artifact-meta'
import BaseButton from '../components/shared/BaseButton.vue'
import ArtifactViewer from '../components/artifacts/ArtifactViewer.vue'

/** One artifact, full page, opened from the Library. */
const route = useRoute()
const router = useRouter()
const store = useArtifactsStore()
const projects = useProjectsStore()
const { startProjectChat, startDraftChat } = useProjectChat()

/** Return to the tab and filters the artifact was opened from. */
function backToLibrary(): void {
  const previous = router.options.history.state.back
  if (typeof previous === 'string' && previous.startsWith('/library')) router.back()
  else void router.push({ name: 'library', params: { section: 'artifacts' } })
}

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
      <BaseButton
        variant="ghost"
        icon="lucide:arrow-left"
        @click="backToLibrary"
      >
        Library
      </BaseButton>
      <BaseButton
        v-if="detail"
        variant="ghost"
        icon="lucide:message-circle-plus"
        class="ml-auto"
        :disabled="startingChat"
        title="Change this artifact from a new chat"
        @click="editInNewChat"
      >
        Edit in new chat
      </BaseButton>
      <BaseButton
        v-if="conversationId"
        :to="{ name: 'conversation', params: { conversationId } }"
        variant="ghost"
        icon="lucide:message-circle"
      >
        Open chat
      </BaseButton>
    </nav>
    <ArtifactViewer
      v-model:version="version"
      :artifact-id="artifactId"
      class="min-h-0 flex-1"
    />
  </div>
</template>
