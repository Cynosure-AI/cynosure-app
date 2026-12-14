<script setup lang="ts">
import type { MemoryTreeGuide } from '../../composables/useMemoryFolderTree'

/** The lines that connect a folder row to its parents. Needs a flex row and spans its full height. */
defineProps<{ guides: MemoryTreeGuide[] }>()
</script>

<template>
  <span
    v-if="guides.length"
    class="relative flex shrink-0 self-stretch text-theme-500"
    aria-hidden="true"
  >
    <span
      v-for="(guide, level) in guides"
      :key="level"
      class="relative w-5 shrink-0"
      :data-tree-guide="guide.branch ? (guide.continues ? 'tee' : 'elbow') : (guide.continues ? 'continuation' : 'empty')"
    >
      <span
        v-if="guide.branch || guide.continues"
        class="absolute left-1/2 top-0 border-l border-current"
        :class="guide.continues ? 'h-full' : 'h-1/2'"
      />
      <span
        v-if="guide.branch"
        class="absolute left-1/2 right-0 top-1/2 border-t border-current"
      />
    </span>
  </span>
</template>
