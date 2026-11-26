<script setup lang="ts">
import { computed, ref } from 'vue'
import { Icon } from '@iconify/vue'
import type { ActivityMediaItem } from '../../api/types'
import { mediaKindForExtension, documentTypeStyle } from '../../utils/document-types'
import LibraryPreviewModal from '../shared/LibraryPreviewModal.vue'
import { fileLinkKey, fileLinks, type FileLink } from '../../utils/file-links'

const props = defineProps<{
  text?: string
  links?: FileLink[]
  excludeHrefs?: string[]
  compact?: boolean
  limit?: number
}>()

const links = computed(() => {
  const excluded = new Set((props.excludeHrefs || []).map(fileLinkKey))
  const candidates = props.links || fileLinks(props.text || '')
  if (!excluded.size) return candidates
  return candidates.filter((link) => !excluded.has(fileLinkKey(link.href)))
})

const visibleLinks = computed(() => props.limit === undefined ? links.value : links.value.slice(0, props.limit))

const previewItem = ref<ActivityMediaItem | null>(null)

function handleClick(event: MouseEvent, link: FileLink): void {
  if (props.compact) event.stopPropagation()
  // Modified clicks keep the browser's open-in-new-tab behavior.
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  previewItem.value = { href: link.href, label: link.label, ext: link.ext, kind: mediaKindForExtension(link.ext) }
}
</script>

<template>
  <div
    v-if="links.length"
    class="flex flex-wrap gap-2"
    :class="compact ? '' : 'mt-2'"
  >
    <a
      v-for="link in visibleLinks"
      :key="link.href"
      :href="link.href"
      target="_blank"
      rel="noopener noreferrer"
      class="inline-flex max-w-full items-center gap-1.5 rounded-md border border-theme-600/50 bg-theme-900/70 text-theme-300 transition-colors hover:border-accent-500/50 hover:text-accent-fg"
      :class="compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-1 text-[11px]'"
      @click="handleClick($event, link)"
    >
      <Icon
        :icon="documentTypeStyle(link.ext).icon"
        class="h-3.5 w-3.5 shrink-0"
        :class="documentTypeStyle(link.ext).text"
      />
      <span class="truncate">{{ link.label }}</span>
      <span class="shrink-0 rounded bg-theme-700 px-1 py-0.5 text-[9px] text-ink-secondary">{{ link.ext }}</span>
    </a>
    <span
      v-if="limit !== undefined && links.length > limit"
      class="self-center text-[10px] text-ink-muted"
    >+{{ links.length - limit }}</span>
  </div>
  <LibraryPreviewModal
    :item="previewItem"
    @close="previewItem = null"
  />
</template>
