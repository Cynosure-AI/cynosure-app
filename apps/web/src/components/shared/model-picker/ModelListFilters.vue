<script setup lang="ts">
/** Below the search of the model picker: model type, free models only, and the order. */
import { computed, ref } from 'vue'
import { Icon } from '@iconify/vue'
import Menu from '../Menu.vue'
import MenuItem from '../MenuItem.vue'
import type { ModelListType } from '../../../api/types'
import type { ModelSort } from '../../../utils/model-summary'

const props = defineProps<{
  /** The types in the list. With fewer than two there is nothing to choose. */
  types: ModelListType[]
  hasFree: boolean
  /** Local servers do not report release dates. */
  hasDates: boolean
}>()

const type = defineModel<ModelListType | 'all'>('type', { required: true })
const freeOnly = defineModel<boolean>('freeOnly', { required: true })
const sort = defineModel<ModelSort>('sort', { required: true })

const TYPE_LABELS: Record<ModelListType, string> = {
  llm: 'Chat',
  image: 'Image',
  video: 'Video',
  transcription: 'Audio',
  decision: 'Decision',
  embedding: 'Embedding',
  reranker: 'Reranker',
}
const SORTS: Array<{ value: ModelSort; label: string; description: string }> = [
  { value: 'name', label: 'Name', description: 'A to Z' },
  { value: 'price', label: 'Price', description: 'Free and cheapest first' },
  { value: 'context', label: 'Context', description: 'Largest first' },
  { value: 'released', label: 'Release date', description: 'Newest first' },
]

const typeOptions = computed(() => [
  { value: 'all' as const, label: 'All' },
  ...props.types.map(value => ({ value, label: TYPE_LABELS[value] })),
])
const sortLabel = computed(() => SORTS.find(item => item.value === sort.value)?.label)

const sortButton = ref<HTMLButtonElement | null>(null)
const sortOpen = ref(false)

const CHIP = 'flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:h-9'
const CHIP_OFF = 'text-ink-secondary enabled:hover:bg-theme-800 enabled:hover:text-theme-100'
</script>

<template>
  <div class="flex items-center gap-1 border-b border-theme-800 px-2 py-1.5">
    <div
      v-if="types.length > 1"
      role="group"
      aria-label="Model type"
      class="scrollbar-none flex min-w-0 gap-0.5 overflow-x-auto"
    >
      <button
        v-for="item in typeOptions"
        :key="item.value"
        type="button"
        :aria-pressed="type === item.value"
        :class="[CHIP, type === item.value ? 'bg-theme-700 text-theme-100' : CHIP_OFF]"
        @click="type = item.value"
      >
        {{ item.label }}
      </button>
    </div>

    <button
      type="button"
      :aria-pressed="freeOnly"
      :disabled="!hasFree && !freeOnly"
      :title="hasFree || freeOnly ? 'Only show free and local models' : 'No free models in this list'"
      :class="[CHIP, freeOnly ? 'bg-hue-green/10 text-hue-green' : CHIP_OFF]"
      @click="freeOnly = !freeOnly"
    >
      <Icon
        :icon="freeOnly ? 'lucide:check' : 'lucide:tag'"
        class="h-3.5 w-3.5"
        :class="{ 'max-sm:hidden': !freeOnly }"
      />
      Free
    </button>

    <button
      ref="sortButton"
      type="button"
      aria-haspopup="menu"
      :aria-expanded="sortOpen"
      :aria-label="`Sort by ${sortLabel}`"
      :title="`Sorted by ${sortLabel?.toLowerCase()}`"
      :class="[CHIP, 'ml-auto', sort === 'name' ? CHIP_OFF : 'bg-theme-800 text-theme-100']"
      @click="sortOpen = !sortOpen"
    >
      <Icon
        icon="lucide:arrow-up-down"
        class="h-3.5 w-3.5"
      />
      <span class="whitespace-nowrap max-sm:hidden">{{ sort === 'released' ? 'Newest' : sortLabel }}</span>
    </button>
    <Menu
      :open="sortOpen"
      :anchor="sortButton"
      label="Sort models"
      align="end"
      class="w-52"
      @close="sortOpen = false"
    >
      <MenuItem
        v-for="item in SORTS"
        :key="item.value"
        radio
        :checked="sort === item.value"
        :description="item.description"
        :disabled="item.value === 'released' && !hasDates"
        @select="sort = item.value"
      >
        {{ item.label }}
      </MenuItem>
    </Menu>
  </div>
</template>
