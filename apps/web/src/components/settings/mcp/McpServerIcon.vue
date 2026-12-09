<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import type { McpServerInfo } from '../../../api/types'
import { STATUS_DOT_CLASS, serverStatus } from './mcp-server-display'

/** A server's icon with its status dot; falls back to a plug when the icon is missing or broken. */
const props = withDefaults(defineProps<{
  server: McpServerInfo
  size?: 'md' | 'lg'
  /** Show the status dot. */
  status?: boolean
}>(), { size: 'md', status: true })

const broken = ref(false)
watch(() => props.server.icon_url, () => { broken.value = false })

const status = computed(() => serverStatus(props.server))
const box = computed(() => props.size === 'lg' ? 'h-14 w-14 rounded-2xl' : 'h-11 w-11 rounded-xl')
</script>

<template>
  <span class="relative inline-flex shrink-0">
    <span
      class="flex items-center justify-center overflow-hidden border border-theme-700/60 bg-theme-900"
      :class="[box, !server.enabled && 'opacity-50 grayscale']"
    >
      <img
        v-if="server.icon_url && !broken"
        :src="server.icon_url"
        alt=""
        class="h-full w-full object-cover"
        @error="broken = true"
      >
      <Icon
        v-else
        icon="lucide:plug"
        :class="size === 'lg' ? 'h-6 w-6' : 'h-5 w-5'"
        class="text-ink-secondary"
      />
    </span>
    <span
      v-if="status"
      class="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-theme-950"
      :class="STATUS_DOT_CLASS[status.tone]"
      :title="status.label"
    />
  </span>
</template>
