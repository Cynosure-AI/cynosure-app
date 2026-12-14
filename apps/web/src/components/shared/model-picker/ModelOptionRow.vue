<script setup lang="ts">
/**
 * A row of the model picker. With enough room the price stands next to the
 * name, so prices form a column; in a narrow list it moves to the second line
 * and leaves the first one to the name.
 */
import { computed } from 'vue'
import { Icon } from '@iconify/vue'
import { formatContextLength, modelCapabilities, type ModelRowData } from '../../../utils/model-summary'

const props = defineProps<{
  label: string
  data?: ModelRowData
}>()

const capabilities = computed(() => modelCapabilities(props.data?.model))
const context = computed(() => formatContextLength(props.data?.model?.contextLength))
const price = computed(() => props.data?.price)
</script>

<template>
  <span class="@container min-w-0 flex-1">
    <span class="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 @xs:gap-x-3">
      <span class="col-span-2 flex min-w-0 items-center gap-1.5 leading-5 @xs:col-span-1">
        <span class="min-w-0 truncate">{{ label }}</span>
        <span
          v-if="data?.badge"
          class="shrink-0 rounded-full bg-theme-700/60 px-1.5 text-[11px] leading-4 text-ink-secondary"
        >{{ data.badge }}</span>
      </span>

      <span
        v-if="data?.note || data?.released || context || capabilities.length"
        class="col-start-1 row-start-2 flex min-w-0 items-center gap-1.5 text-xs leading-4 text-ink-muted"
      >
        <span
          v-if="data?.released"
          class="shrink-0"
        >{{ data.released }}</span>
        <span
          v-if="data?.released && data.note"
          aria-hidden="true"
          class="hidden @xs:inline"
        >·</span>
        <span
          v-if="data?.note"
          class="min-w-0 truncate"
          :class="{ 'hidden @xs:inline': data.released }"
        >{{ data.note }}</span>
        <span
          v-if="context"
          class="shrink-0 tabular-nums"
          :class="{ 'hidden @xs:inline': data?.released }"
        ><span
          v-if="data?.note"
          aria-hidden="true"
          class="hidden @xs:inline"
        >· </span>{{ context }}<span class="sr-only"> context</span></span>
        <span
          v-if="capabilities.length"
          class="flex shrink-0 items-center gap-1"
        >
          <span
            v-for="capability in capabilities"
            :key="capability.label"
            :title="capability.label"
          >
            <Icon
              :icon="capability.icon"
              class="h-3.5 w-3.5"
              :class="capability.iconClass"
              aria-hidden="true"
            />
            <span class="sr-only">{{ capability.label }}</span>
          </span>
        </span>
      </span>

      <span
        v-if="price"
        class="col-start-2 row-start-2 max-w-40 justify-self-end truncate text-xs tabular-nums @xs:row-start-1 @xs:leading-5"
        :class="price.kind === 'unknown' ? 'text-ink-muted' : 'text-ink-secondary'"
        :title="price.kind === 'unknown' ? 'The provider does not list a price' : undefined"
      >
        <span
          v-if="price.kind === 'free' || price.kind === 'local'"
          class="rounded-full bg-hue-green/10 px-1.5 py-0.5 text-[11px] font-medium text-hue-green"
        >{{ price.text }}</span>
        <template v-else>{{ price.text }}</template>
      </span>
    </span>
  </span>
</template>
