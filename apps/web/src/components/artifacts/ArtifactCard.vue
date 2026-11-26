<script setup lang="ts">
import { computed } from 'vue'
import { Icon } from '@iconify/vue'
import type { ArtifactToolResultRef, ArtifactType } from '@shared/types'
import { useArtifactsStore } from '../../stores/artifacts.store'
import { ARTIFACT_TYPE_META } from './artifact-meta'

/** An artifact in the chat: opens it in the panel. Without `artifact`, it is still being built. */
const props = defineProps<{
  artifact?: ArtifactToolResultRef | null
  /** Title while the call is still running. */
  pendingTitle?: string | null
  pendingType?: ArtifactType | null
  action?: 'create' | 'update' | 'rewrite'
}>()

const store = useArtifactsStore()

const type = computed(() => props.artifact?.type ?? props.pendingType ?? null)
const meta = computed(() => type.value ? ARTIFACT_TYPE_META[type.value] : null)
const isOpen = computed(() => Boolean(props.artifact && store.openId === props.artifact.id
  && (store.openVersion ?? props.artifact.version) === props.artifact.version))
const subtitle = computed(() => {
  if (!props.artifact) return props.action === 'create' || !props.action ? 'Building…' : 'Updating…'
  const label = meta.value?.label ?? 'Artifact'
  return props.artifact.version > 1 ? `${label} · version ${props.artifact.version}` : label
})

function open(): void {
  if (props.artifact) store.open(props.artifact.id, props.artifact.version)
}
</script>

<template>
  <button
    type="button"
    class="group flex w-full max-w-md items-center gap-3 rounded-2xl border px-3 py-2.5 text-left shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/60"
    :class="isOpen
      ? 'border-accent-500/50 bg-accent-500/10'
      : 'border-theme-700/60 bg-theme-800/50 hover:border-theme-600 hover:bg-theme-800'"
    :disabled="!artifact"
    :aria-label="artifact ? `Open artifact ${artifact.title}` : `Building artifact ${pendingTitle || ''}`"
    @click="open"
  >
    <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-500/10 text-accent-fg">
      <Icon
        :icon="artifact ? (meta?.icon ?? 'lucide:app-window') : 'svg-spinners:ring-resize'"
        class="h-5 w-5"
      />
    </span>
    <span class="min-w-0 flex-1">
      <span class="block truncate text-sm font-medium text-theme-100">
        {{ artifact?.title || pendingTitle || 'New artifact' }}
      </span>
      <span
        class="block truncate text-xs text-ink-muted"
        :class="{ 'text-shimmer': !artifact }"
      >{{ subtitle }}</span>
    </span>
    <span
      v-if="artifact"
      class="shrink-0 text-xs font-medium text-ink-muted transition-colors group-hover:text-accent-fg"
    >
      {{ isOpen ? 'Open' : 'View' }}
    </span>
  </button>
</template>
