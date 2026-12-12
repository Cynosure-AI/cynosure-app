<script setup lang="ts">
/** Explains why a curated service asks for the user's own client ID and secret. */
defineProps<{
  app: { setupUrl: string; instructions: string }
}>()
</script>

<template>
  <p class="text-xs leading-relaxed text-ink-secondary">
    {{ app.instructions }}
    <a
      :href="app.setupUrl"
      target="_blank"
      rel="noopener noreferrer"
      class="whitespace-nowrap text-accent-fg underline underline-offset-2 hover:text-accent-400"
    >Open the setup guide</a>
  </p>
</template>
