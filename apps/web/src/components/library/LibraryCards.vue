<script setup lang="ts">
import { Icon } from '@iconify/vue'
import LibraryCardActions from './LibraryCardActions.vue'
import LibraryThumbnail from './LibraryThumbnail.vue'
import SelectionCheckbox from '../shared/SelectionCheckbox.vue'
import type { LibraryCard } from './library-items'

defineProps<{ cards: LibraryCard[]; layout: 'grid' | 'list'; isSelected: (key: string) => boolean }>()
defineEmits<{ open: [card: LibraryCard]; delete: [card: LibraryCard]; toggle: [card: LibraryCard, range: boolean] }>()

function hint(card: LibraryCard): string {
  const date = new Date(card.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  return `${card.conversationTitle || 'Chat deleted'} · ${date}`
}
</script>

<template>
  <ul
    v-if="layout === 'grid'"
    class="grid grid-cols-1 gap-x-5 gap-y-7 sm:grid-cols-2 lg:grid-cols-3"
  >
    <li
      v-for="card in cards"
      :key="card.key"
      class="group relative min-w-0"
    >
      <div
        class="library-card-preview relative aspect-[16/10] overflow-hidden rounded-2xl border border-theme-800/80 bg-theme-900/50 transition group-hover:border-theme-600 group-focus-within:border-theme-600"
        :class="{ 'ring-2 ring-accent-500': isSelected(card.key) }"
      >
        <LibraryThumbnail :card="card" />
        <span
          v-if="card.status && card.status !== 'ready'"
          class="absolute bottom-2.5 left-2.5 inline-flex items-center gap-1 rounded-md border border-theme-700/70 bg-theme-950/85 px-2 py-1 text-xs font-medium"
          :class="card.status === 'failed' ? 'text-status-danger' : 'text-accent-fg'"
          :title="card.error"
        >
          <Icon
            :icon="card.status === 'failed' ? 'lucide:circle-alert' : 'lucide:loader-2'"
            class="h-3 w-3"
            :class="{ 'animate-spin': card.status === 'processing' }"
          />
          {{ card.status === 'failed' ? 'Failed' : 'Processing…' }}
        </span>
      </div>
      <div class="mt-2.5 min-w-0 px-1">
        <button
          type="button"
          class="block max-w-full truncate text-left text-sm font-medium text-theme-100 after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent-500/60"
          :title="card.title"
          @click="$emit('open', card)"
        >
          {{ card.title }}
        </button>
        <p
          class="mt-0.5 truncate text-xs text-ink-muted"
          :title="hint(card)"
        >
          {{ card.meta }}
        </p>
      </div>
      <div class="absolute left-2.5 top-2.5 z-1 flex rounded-md border border-theme-700/70 bg-theme-950/85 p-1 shadow-sm">
        <SelectionCheckbox
          :checked="isSelected(card.key)"
          :label="`Select ${card.title}`"
          @toggle="$emit('toggle', card, $event)"
        />
      </div>
      <div class="absolute right-2.5 top-2.5 z-1 flex gap-1 rounded-lg border border-theme-700/70 bg-theme-950/85 p-0.5 shadow-sm backdrop-blur transition [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100">
        <LibraryCardActions
          :card="card"
          @delete="$emit('delete', card)"
        />
      </div>
    </li>
  </ul>

  <ul
    v-else
    class="divide-y divide-theme-800/70 overflow-hidden rounded-2xl border border-theme-800/80"
  >
    <li
      v-for="card in cards"
      :key="card.key"
      class="group relative flex min-w-0 items-center gap-3 px-3 py-2.5 transition hover:bg-theme-900/60"
      :class="{ 'bg-table-selected': isSelected(card.key) }"
    >
      <SelectionCheckbox
        class="relative z-1"
        :checked="isSelected(card.key)"
        :label="`Select ${card.title}`"
        @toggle="$emit('toggle', card, $event)"
      />
      <img
        v-if="card.media?.kind === 'image'"
        :src="card.media.href"
        alt=""
        loading="lazy"
        class="h-10 w-10 shrink-0 rounded-lg object-cover"
      >
      <span
        v-else
        class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
        :class="{ 'bg-theme-800 text-ink-secondary': !card.color }"
        :style="card.color ? { backgroundColor: `color-mix(in srgb, ${card.color} 14%, transparent)`, color: card.color } : undefined"
      >
        <Icon
          :icon="card.icon"
          class="h-5 w-5"
        />
      </span>
      <div class="min-w-0 flex-1">
        <button
          type="button"
          class="block max-w-full truncate text-left text-sm font-medium text-theme-100 after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent-500/60"
          :title="card.title"
          @click="$emit('open', card)"
        >
          {{ card.title }}
        </button>
        <p class="mt-0.5 truncate text-xs text-ink-muted">
          {{ card.meta }}<template v-if="card.status && card.status !== 'ready'">
            · {{ card.status === 'failed' ? 'Failed' : 'Processing…' }}
          </template>
        </p>
      </div>
      <span class="hidden max-w-56 shrink truncate text-xs text-ink-faint md:block">
        {{ card.conversationTitle === card.title ? '' : card.conversationTitle || 'Chat deleted' }}
      </span>
      <div class="relative z-1 flex shrink-0 gap-1 transition [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100">
        <LibraryCardActions
          :card="card"
          @delete="$emit('delete', card)"
        />
      </div>
    </li>
  </ul>
</template>
