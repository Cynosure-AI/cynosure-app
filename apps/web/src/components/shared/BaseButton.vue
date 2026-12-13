<script setup lang="ts">
/**
 * The standard text button. One `primary` per view or dialog; `secondary` for the
 * other actions, `ghost` for cancel and quiet ones, `danger` to confirm something
 * destructive and `danger-soft` to offer it, `success` to allow what an agent asks
 * for. With `to` it renders as a link.
 * For a button that only shows an icon use IconButton.
 */
import { computed } from 'vue'
import { Icon } from '@iconify/vue'
import type { RouteLocationRaw } from 'vue-router'

const props = withDefaults(defineProps<{
  variant?: 'primary' | 'secondary' | 'ghost' | 'success' | 'danger' | 'danger-soft'
  size?: 'sm' | 'md' | 'lg'
  icon?: string
  /** Shows a spinner in place of the icon and blocks clicks. */
  loading?: boolean
  disabled?: boolean
  type?: 'button' | 'submit'
  to?: RouteLocationRaw
}>(), {
  variant: 'secondary',
  size: 'md',
  icon: undefined,
  type: 'button',
  to: undefined,
})

const shownIcon = computed(() => props.loading ? 'lucide:loader-circle' : props.icon)
</script>

<template>
  <component
    :is="to ? 'RouterLink' : 'button'"
    v-bind="to ? { to } : { type, disabled: disabled || loading }"
    :aria-busy="loading || undefined"
    class="inline-flex items-center justify-center rounded-lg text-center font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 disabled:cursor-not-allowed"
    :class="[
      {
        sm: 'min-h-8 gap-1.5 px-3 py-1 text-xs',
        md: 'min-h-9 gap-2 px-3.5 py-1.5 text-sm',
        lg: 'min-h-11 gap-2 px-4 py-2 text-sm',
      }[size],
      {
        primary: 'accent-action bg-accent-600 text-accent-on not-disabled:hover:bg-accent-500 disabled:bg-theme-700 disabled:text-ink-muted',
        secondary: 'border border-theme-700 bg-control-surface text-theme-200 not-disabled:hover:border-theme-600 not-disabled:hover:bg-theme-800 disabled:opacity-50',
        ghost: 'text-theme-300 not-disabled:hover:bg-theme-800 not-disabled:hover:text-theme-100 disabled:opacity-50',
        success: 'bg-status-success-solid text-white not-disabled:hover:brightness-110 disabled:opacity-50',
        danger: 'bg-status-danger-solid text-white not-disabled:hover:brightness-110 disabled:opacity-50',
        'danger-soft': 'text-status-danger not-disabled:hover:bg-status-danger/10 disabled:opacity-50',
      }[variant],
    ]"
  >
    <Icon
      v-if="shownIcon"
      :icon="shownIcon"
      class="shrink-0"
      :class="[size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4', { 'animate-spin': loading }]"
    />
    <slot />
  </component>
</template>
