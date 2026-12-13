<script setup lang="ts">
/**
 * The header of every page: title and description, search and buttons in `actions`,
 * and a TabBar in `tabs`. With `backTo` it is the header of a detail page: a link
 * back and the actions come first, then the `icon` and the title. The default slot
 * is for messages and details below the title. `embedded` is for a detail that
 * opens inside something else, such as a section of Settings.
 */
import type { RouteLocationRaw } from 'vue-router'
import BaseButton from './BaseButton.vue'

defineProps<{
  title: string
  description?: string
  /** Where the back link leads, with `backLabel` naming that page. */
  backTo?: RouteLocationRaw
  backLabel?: string
  embedded?: boolean
}>()
</script>

<template>
  <header
    :class="embedded ? 'mb-6' : [
      'page-header relative z-sticky border-b border-theme-800/60 bg-page-header/95 pt-4 backdrop-blur-sm sm:sticky sm:top-0 sm:pt-5',
      { 'pb-4 sm:pb-5': !$slots.tabs },
    ]"
  >
    <div :class="{ 'mx-auto max-w-7xl px-4 sm:px-6 lg:px-8': !embedded }">
      <div
        v-if="backTo"
        class="mb-2 flex flex-wrap items-center justify-between gap-2"
      >
        <BaseButton
          :to="backTo"
          variant="ghost"
          icon="lucide:arrow-left"
          class="-ml-3.5 -mr-2"
          :aria-label="`Back to ${backLabel}`"
        >
          {{ backLabel }}
        </BaseButton>
        <div
          v-if="$slots.actions"
          class="ml-auto flex flex-wrap items-center justify-end gap-2"
        >
          <slot name="actions" />
        </div>
      </div>

      <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div class="flex min-w-0 flex-1 basis-72 items-center gap-3">
          <slot name="icon" />
          <div class="min-w-0">
            <component
              :is="embedded ? 'h2' : 'h1'"
              class="flex flex-wrap items-center gap-x-2 text-2xl font-bold leading-tight text-theme-100"
            >
              <span class="min-w-0 wrap-anywhere">{{ title }}</span>
              <slot name="badge" />
            </component>
            <slot name="description">
              <p
                v-if="description"
                class="mt-1 max-w-3xl text-sm leading-relaxed text-ink-muted"
                :class="{ 'line-clamp-2': backTo }"
              >
                {{ description }}
              </p>
            </slot>
          </div>
        </div>
        <div
          v-if="!backTo && $slots.actions"
          class="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:max-w-full sm:flex-nowrap"
        >
          <slot name="actions" />
        </div>
      </div>

      <slot />

      <!-- The header's own border is the line below the tabs. -->
      <div
        v-if="$slots.tabs"
        class="mt-4 [&>[role=tablist]]:border-b-0"
      >
        <slot name="tabs" />
      </div>
    </div>
  </header>
</template>
