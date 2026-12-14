<script setup lang="ts">
import PageHeader from '../components/shared/PageHeader.vue'
import UsageMetrics from '../components/shared/UsageMetrics.vue'
</script>

<template>
  <div class="h-full overflow-y-auto">
    <PageHeader
      title="Usage"
      description="Model, tool, and agent usage metrics"
    />

    <div class="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <UsageMetrics />
    </div>
  </div>
</template>
