<script setup lang="ts">
import { ref } from 'vue'
import { Icon } from '@iconify/vue'
import Menu from './Menu.vue'

defineOptions({ inheritAttrs: false })

const emit = defineEmits<{ primary: [] }>()
const root = ref<HTMLElement | null>(null)
const open = ref(false)

withDefaults(defineProps<{
  disabled?: boolean
  primaryDisabled?: boolean
  title?: string
  primaryLabel: string
  menuLabel: string
  placement?: 'above' | 'below'
}>(), {
  disabled: false,
  primaryDisabled: false,
  title: undefined,
  placement: 'below',
})
</script>

<template>
  <div
    ref="root"
    v-bind="$attrs"
    class="relative inline-flex shrink-0"
  >
    <button
      type="button"
      :disabled="disabled || primaryDisabled"
      class="inline-flex items-center gap-1.5 rounded-l-lg accent-action bg-accent-600 px-2.5 py-1 text-accent-on transition-colors hover:bg-accent-500 disabled:cursor-not-allowed disabled:bg-theme-700 disabled:text-ink-muted focus:z-10 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-300"
      :title="title"
      :aria-label="primaryLabel"
      @click="open = false; emit('primary')"
    >
      <slot />
    </button>
    <button
      type="button"
      :disabled="disabled"
      class="inline-flex w-7 items-center justify-center rounded-r-lg border-l border-white/20 accent-action bg-accent-600 text-accent-on transition-colors hover:bg-accent-500 disabled:cursor-not-allowed disabled:border-theme-600 disabled:bg-theme-700 disabled:text-ink-muted focus:z-10 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-300"
      title="More options"
      :aria-label="menuLabel"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click="open = !open"
    >
      <Icon
        icon="lucide:chevron-down"
        class="h-3.5 w-3.5"
      />
    </button>
  </div>

  <Menu
    :open="open"
    :anchor="root"
    :label="menuLabel"
    :placement="placement"
    align="end"
    class="min-w-48 max-w-72"
    @close="open = false"
  >
    <slot name="menu" />
  </Menu>
</template>
