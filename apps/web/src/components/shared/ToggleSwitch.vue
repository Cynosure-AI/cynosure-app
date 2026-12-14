<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    modelValue: boolean
    /** Track color when on. Default: 'accent' */
    color?: 'accent' | 'success' | 'warning'
    /** Toggle size. 'sm' = compact list rows, 'md' = dialogs, 'lg' = settings cards */
    size?: 'sm' | 'md' | 'lg'
    disabled?: boolean
    /** Accessible name announced by screen readers. */
    label?: string
  }>(),
  { color: 'accent', size: 'lg', disabled: false, label: 'Toggle setting' },
)

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

function toggle(): void {
  if (!props.disabled) emit('update:modelValue', !props.modelValue)
}

const onColors: Record<string, string> = {
  accent: 'bg-accent-600',
  success: 'bg-status-success-solid',
  warning: 'bg-status-warning-solid',
}

const offColors: Record<string, string> = {
  sm: 'bg-theme-700',
  md: 'bg-theme-700',
  lg: 'bg-theme-600',
}

/*
  Size presets:
  - sm:  w-9 h-5, knob w-4 h-4, travel translate-x-4 (absolute positioning)
  - md:  w-10 h-5, knob w-4 h-4, travel translate-x-5 (absolute positioning)
  - lg:  h-6 w-11, knob h-4 w-4, travel translate-x-6 (inline-flex positioning)
*/
</script>

<template>
  <!-- sm: compact for list rows -->
  <button
    v-if="size === 'sm'"
    type="button"
    role="switch"
    :aria-checked="modelValue"
    :aria-label="label"
    :class="[
      'toggle-switch relative w-9 h-5 rounded-full transition-colors shrink-0',
      modelValue ? onColors[color] : offColors[size],
      disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer',
    ]"
    :disabled="disabled"
    @click="toggle"
  >
    <span
      :class="[
        'absolute top-0.5 left-0.5 w-4 h-4 rounded-full transition-transform',
        modelValue && color === 'accent' ? 'bg-accent-on' : 'bg-white',
        modelValue ? 'translate-x-4' : 'translate-x-0',
      ]"
    />
  </button>

  <!-- md: for dialogs / forms -->
  <button
    v-else-if="size === 'md'"
    type="button"
    role="switch"
    :aria-checked="modelValue"
    :aria-label="label"
    :class="[
      'toggle-switch relative inline-flex items-center w-10 h-5 rounded-full transition-colors shrink-0',
      modelValue ? onColors[color] : offColors[size],
      disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer',
    ]"
    :disabled="disabled"
    @click="toggle"
  >
    <span
      :class="[
        'absolute left-0.5 w-4 h-4 rounded-full transition-transform',
        modelValue && color === 'accent' ? 'bg-accent-on' : 'bg-white',
        modelValue ? 'translate-x-5' : 'translate-x-0',
      ]"
    />
  </button>

  <!-- lg: settings cards (default) -->
  <button
    v-else
    type="button"
    role="switch"
    :aria-checked="modelValue"
    :aria-label="label"
    :class="[
      'toggle-switch relative inline-flex h-6 w-11 items-center rounded-full transition-colors shrink-0',
      modelValue ? onColors[color] : offColors[size],
      disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer',
    ]"
    :disabled="disabled"
    @click="toggle"
  >
    <span
      :class="[
        'inline-block h-4 w-4 rounded-full transition-transform',
        modelValue && color === 'accent' ? 'bg-accent-on' : 'bg-white',
        modelValue ? 'translate-x-6' : 'translate-x-1',
      ]"
    />
  </button>
</template>
