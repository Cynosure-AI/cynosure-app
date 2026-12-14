<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { StorageCategoryId, StorageUsage } from '@shared/types'
import { api } from '../../api/client'
import { formatBytes } from '../../utils/format-bytes'

const CATEGORY_META: Record<StorageCategoryId, { label: string; description: string; color: string }> = {
  media: { label: 'Uploads, media & artifacts', description: 'Attached files, generated images, video and audio, and artifacts', color: 'bg-hue-blue' },
  chats: { label: 'Chats & app data', description: 'Chat history, tool results, agents, settings and usage', color: 'bg-hue-orange' },
  embeddings: { label: 'Embedding database', description: 'Search index of your memories; can be rebuilt', color: 'bg-hue-teal' },
  memories: { label: 'Memories', description: 'Memory files, including deleted ones in the trash', color: 'bg-hue-pink' },
  other: { label: 'Other', description: 'Previews, logs and sign-in data', color: 'bg-hue-gray' },
}

const usage = ref<StorageUsage | null>(null)
const failed = ref(false)

const rows = computed(() => {
  const current = usage.value
  if (!current) return []
  return current.categories.map(({ id, bytes }) => {
    const meta = CATEGORY_META[id]
    const named = id === 'other' ? current.otherEntries.slice(0, 4).join(', ') : ''
    return {
      id,
      bytes,
      ...meta,
      description: named ? `Mostly ${named}` : meta.description,
      size: formatBytes(bytes),
      share: shareLabel(bytes, current.totalBytes),
    }
  })
})

const barLabel = computed(() =>
  `Storage used: ${rows.value.map((row) => `${row.label} ${row.size}, ${row.share}`).join('; ')}`
)

function shareLabel(bytes: number, total: number): string {
  if (!bytes || !total) return '0%'
  const percent = bytes / total * 100
  return percent < 1 ? '<1%' : `${Math.round(percent)}%`
}

onMounted(async () => {
  try {
    usage.value = await api.backup.getStorageUsage()
  } catch {
    failed.value = true
  }
})
</script>

<template>
  <p
    v-if="failed"
    class="text-xs text-ink-muted"
  >
    The storage used could not be measured.
  </p>
  <p
    v-else-if="!usage"
    class="text-xs text-ink-muted"
  >
    Measuring…
  </p>
  <div
    v-else
    class="space-y-4"
  >
    <p class="text-2xl font-semibold text-theme-100">
      {{ formatBytes(usage.totalBytes) }}
    </p>

    <div
      role="img"
      :aria-label="barLabel"
      class="flex h-2 gap-0.5 overflow-hidden rounded-full"
    >
      <div
        v-for="row in rows.filter((item) => item.bytes > 0)"
        :key="row.id"
        data-testid="storage-segment"
        class="min-w-0.5 basis-0"
        :class="row.color"
        :style="{ flexGrow: row.bytes }"
        :title="`${row.label}: ${row.size} (${row.share})`"
      />
    </div>

    <ul class="space-y-2.5">
      <li
        v-for="row in rows"
        :key="row.id"
        class="flex items-start gap-3"
      >
        <span
          class="mt-1 h-2.5 w-2.5 shrink-0 rounded-sm"
          :class="row.color"
          aria-hidden="true"
        />
        <div class="min-w-0 flex-1">
          <div class="text-sm text-theme-200">
            {{ row.label }}
          </div>
          <p class="text-xs text-ink-muted break-words">
            {{ row.description }}
          </p>
        </div>
        <span class="shrink-0 text-sm tabular-nums text-theme-200">{{ row.size }}</span>
        <span class="w-10 shrink-0 text-right text-sm tabular-nums text-ink-muted">{{ row.share }}</span>
      </li>
    </ul>
  </div>
</template>
