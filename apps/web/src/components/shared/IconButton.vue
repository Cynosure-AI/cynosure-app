<script setup lang="ts">
/**
 * A button that only shows an icon. `label` is required: it is what screen
 * readers announce and what appears on hover.
 */
import { Icon } from '@iconify/vue'

withDefaults(defineProps<{
  icon: string
  label: string
  variant?: 'ghost' | 'outline' | 'danger'
  /** `xl` is the touch size, for controls that only phones show. */
  size?: 'sm' | 'md' | 'lg' | 'xl'
  /** Keeps the hover look, for an open menu or a switched-on option. */
  active?: boolean
  loading?: boolean
  disabled?: boolean
}>(), {
  variant: 'ghost',
  size: 'md',
})
</script>

<template>
  <button
    type="button"
    :aria-label="label"
    :title="label"
    :disabled="disabled || loading"
    :aria-busy="loading || undefined"
    class="inline-flex shrink-0 items-center justify-center rounded-lg transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 disabled:cursor-not-allowed disabled:opacity-40"
    :class="[
      { sm: 'h-6 w-6', md: 'h-8 w-8', lg: 'h-9 w-9', xl: 'h-11 w-11' }[size],
      {
        ghost: 'not-disabled:hover:bg-theme-800 not-disabled:hover:text-theme-100',
        outline: 'border border-theme-700 not-disabled:hover:border-theme-600 not-disabled:hover:bg-theme-800 not-disabled:hover:text-theme-100',
        danger: 'not-disabled:hover:bg-status-danger/10 not-disabled:hover:text-status-danger',
      }[variant],
      active ? 'bg-theme-800 text-theme-100' : 'text-ink-muted',
    ]"
  >
    <Icon
      :icon="loading ? 'lucide:loader-circle' : icon"
      :class="[size === 'sm' ? 'h-3.5 w-3.5' : size === 'xl' ? 'h-5 w-5' : 'h-4 w-4', { 'animate-spin': loading }]"
    />
    <slot />
  </button>
</template>
