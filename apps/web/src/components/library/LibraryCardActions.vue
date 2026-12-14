<script setup lang="ts">
import { Icon } from '@iconify/vue'
import IconButton from '../shared/IconButton.vue'
import type { LibraryCard } from './library-items'

defineProps<{ card: LibraryCard }>()
defineEmits<{ delete: [] }>()
</script>

<template>
  <RouterLink
    v-if="card.conversationId"
    :to="{ name: 'conversation', params: { conversationId: card.conversationId } }"
    class="flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted hover:bg-theme-800 hover:text-theme-100"
    title="Open chat"
    :aria-label="`Open the chat of ${card.title}`"
  >
    <Icon
      icon="lucide:message-circle"
      class="h-4 w-4"
    />
  </RouterLink>
  <a
    v-if="card.media"
    :href="card.media.href"
    :download="card.media.label"
    class="flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted hover:bg-theme-800 hover:text-theme-100"
    title="Download"
    :aria-label="`Download ${card.title}`"
  >
    <Icon
      icon="lucide:download"
      class="h-4 w-4"
    />
  </a>
  <IconButton
    v-if="card.artifact"
    icon="lucide:trash-2"
    :label="`Delete ${card.title}`"
    variant="danger"
    title="Delete"
    @click="$emit('delete')"
  />
</template>
