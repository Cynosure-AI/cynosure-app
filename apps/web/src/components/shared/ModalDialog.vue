<script setup lang="ts">
import { ref, useId } from 'vue'
import { Icon } from '@iconify/vue'
import { useDialog } from '../../composables/useDialog'

const props = defineProps<{
  /** Controls visibility */
  show: boolean
  /** Title shown in header */
  title: string
  /** Hide the visual header while retaining the title as the dialog's accessible name. */
  hideHeader?: boolean
  /** Iconify icon name for the header badge */
  icon?: string
  /** Color theme for the icon badge: 'accent' | 'danger' | 'warning' */
  iconColor?: 'accent' | 'danger' | 'warning'
  /** Max width class (default: 'max-w-md') */
  maxWidth?: string
  /** Max height class for the dialog panel (default: 'max-h-[90vh]') */
  maxHeight?: string
  /** Allow content to overflow the panel (useful for nested dropdowns) */
  overflowVisible?: boolean
  /** Allow body slot to overflow instead of clipping with vertical scrolling */
  bodyOverflowVisible?: boolean
  /** Clip body overflow so a nested component can own scrolling */
  bodyOverflowHidden?: boolean
}>()

const emit = defineEmits<{
  close: []
}>()

const panelRef = ref<HTMLElement | null>(null)
const titleId = `dialog-title-${useId()}`

function close(): void {
  emit('close')
}

const { layerStyle } = useDialog({ open: () => props.show, panel: panelRef, onEscape: close })
</script>

<template>
  <Teleport to="body">
    <div
      v-if="show"
      class="fixed inset-0 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      :style="layerStyle"
      @click.self="close"
    >
      <div
        ref="panelRef"
        v-bind="$attrs"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="hideHeader ? undefined : titleId"
        :aria-label="hideHeader ? title : undefined"
        tabindex="-1"
        class="bg-theme-900 border border-theme-800 rounded-2xl shadow-2xl w-full flex flex-col"
        :class="[
          maxWidth || 'max-w-md',
          maxHeight || 'max-h-[90vh]',
          overflowVisible ? 'overflow-visible' : 'overflow-hidden'
        ]"
      >
        <div
          class="p-6 flex flex-col min-h-0 flex-1"
        >
          <!-- Header -->
          <div
            v-if="!hideHeader"
            class="flex items-center gap-3 mb-4 shrink-0"
          >
            <slot name="icon">
              <div
                v-if="icon"
                class="p-2 rounded-lg"
                :class="{
                  'bg-accent-500/20 text-accent-fg': iconColor === 'accent' || !iconColor,
                  'bg-status-danger/20 text-status-danger': iconColor === 'danger',
                  'bg-status-warning/20 text-status-warning': iconColor === 'warning',
                }"
              >
                <Icon
                  :icon="icon"
                  class="w-6 h-6"
                />
              </div>
            </slot>
            <h3
              :id="titleId"
              class="min-w-0 flex-1 text-lg font-semibold text-theme-100 wrap-anywhere"
            >
              {{ title }}
            </h3>
            <slot name="header-actions" />
          </div>

          <!-- Body slot -->
          <div
            class="min-h-0 flex-1"
            :class="bodyOverflowHidden ? 'overflow-hidden' : bodyOverflowVisible ? 'overflow-visible' : 'overflow-y-auto'"
          >
            <slot />
          </div>

          <!-- Actions slot -->
          <div
            v-if="$slots.actions"
            class="flex flex-col gap-3 mt-6 shrink-0"
          >
            <slot name="actions" />
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
