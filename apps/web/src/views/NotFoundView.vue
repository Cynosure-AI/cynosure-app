<script setup lang="ts">
import BaseButton from '@/components/shared/BaseButton.vue'
import { Icon } from '@iconify/vue'
</script>

<template>
  <section class="flex h-full items-center justify-center px-6 py-12 text-center">
    <div class="max-w-md">
      <div class="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-theme-700 bg-theme-800 text-ink-secondary">
        <Icon
          icon="lucide:banana"
          class="h-7 w-7"
        />
      </div>
      <p class="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-accent-fg">
        Page not found
      </p>
      <h1 class="text-2xl font-semibold text-theme-100">
        This destination doesn’t exist
      </h1>
      <p class="mt-3 text-sm leading-6 text-ink-secondary">
        The address may be outdated or mistyped. Return to chat to continue working.
      </p>
      <BaseButton
        to="/chat"
        variant="primary"
        icon="lucide:message-square"
        class="mt-6"
      >
        Return to chat
      </BaseButton>
    </div>
  </section>
</template>
