<script setup lang="ts">
import { Icon } from '@iconify/vue'
import ArtifactThumbnail from '../artifacts/ArtifactThumbnail.vue'
import DocumentTypeArt from '../shared/DocumentTypeArt.vue'
import type { LibraryCard } from './library-items'

/** The picture of a Library card; the title beside it names what it shows. */
defineProps<{ card: LibraryCard }>()
</script>

<template>
  <ArtifactThumbnail
    v-if="card.artifact"
    :artifact-id="card.artifact.id"
    :version="card.artifact.version"
    :type="card.artifact.type"
  />
  <img
    v-else-if="card.media?.kind === 'image'"
    :src="card.media.href"
    alt=""
    loading="lazy"
    class="h-full w-full object-cover"
  >
  <video
    v-else-if="card.media?.kind === 'video'"
    :src="card.media.href"
    muted
    playsinline
    preload="metadata"
    tabindex="-1"
    aria-hidden="true"
    class="h-full w-full object-cover"
  />
  <DocumentTypeArt
    v-else-if="card.media?.kind === 'file'"
    :ext="card.media.ext"
    :href="card.media.href"
    aria-hidden="true"
  />
  <div
    v-else
    class="flex h-full w-full items-center justify-center text-ink-muted"
  >
    <Icon
      :icon="card.icon"
      class="h-9 w-9"
    />
  </div>
</template>
