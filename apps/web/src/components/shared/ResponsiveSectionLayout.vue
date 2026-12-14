<script setup lang="ts">
import BaseButton from './BaseButton.vue'

withDefaults(defineProps<{
  detailOpen: boolean
  mobileBackLabel?: string
}>(), {
  mobileBackLabel: 'Sections',
})

const emit = defineEmits<{
  back: []
}>()
</script>

<template>
  <div class="flex h-full min-h-0 min-w-0">
    <aside
      class="h-full min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-theme-950/60 lg:w-72 lg:flex-none lg:border-r lg:border-theme-800"
      :class="detailOpen ? 'hidden lg:flex' : 'flex'"
    >
      <slot name="sidebar" />
    </aside>

    <section
      class="h-full min-h-0 min-w-0 flex-1 flex-col"
      :class="detailOpen ? 'flex' : 'hidden lg:flex'"
    >
      <div class="shrink-0 border-b border-theme-800 bg-theme-950/95 px-3 py-2 lg:hidden">
        <BaseButton
          variant="ghost"
          icon="lucide:arrow-left"
          @click="emit('back')"
        >
          {{ mobileBackLabel }}
        </BaseButton>
      </div>

      <div class="min-h-0 min-w-0 flex-1 overflow-hidden">
        <slot />
      </div>
    </section>
  </div>
</template>
