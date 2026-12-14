<script setup lang="ts">
/** Points from a feature to the page that decides its model. */
defineProps<{ text: string }>()
</script>

<template>
  <p class="text-xs leading-relaxed text-ink-muted">
    {{ text }}
    <RouterLink
      :to="{ name: 'settings', query: { category: 'models' } }"
      class="text-accent-fg hover:underline"
    >
      Choose in Models
    </RouterLink>
  </p>
</template>
