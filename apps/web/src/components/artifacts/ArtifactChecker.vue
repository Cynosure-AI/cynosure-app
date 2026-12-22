<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import type { ArtifactCheckError, ArtifactCheckRequest } from '@shared/types'
import { api } from '../../api/client'
import ArtifactCheck from './ArtifactCheck.vue'

/**
 * Runs new artifact versions out of sight when the server asks, so the model
 * learns about errors in the same turn. Mounted once, in App.vue.
 */
const checks = ref<ArtifactCheckRequest[]>([])

function finish(checkId: string, errors: ArtifactCheckError[] | null): void {
  checks.value = checks.value.filter((check) => check.checkId !== checkId)
  // Without a report the server stops waiting by itself.
  void api.artifacts.reportCheck(checkId, errors).catch(() => undefined)
}

onBeforeUnmount(api.artifacts.onCheckRequest((request) => { checks.value.push(request) }))
</script>

<template>
  <!-- `inert` keeps a page that focuses a field from taking the focus from the composer. -->
  <div
    v-if="checks.length"
    class="artifact-checker"
    aria-hidden="true"
    inert
  >
    <ArtifactCheck
      v-for="check in checks"
      :key="check.checkId"
      :check="check"
      @done="finish(check.checkId, $event)"
    />
  </div>
</template>

<style scoped>
/* Inside the viewport: browsers pause animation frames and size observers of frames outside it. */
.artifact-checker {
  position: fixed;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
}
</style>
