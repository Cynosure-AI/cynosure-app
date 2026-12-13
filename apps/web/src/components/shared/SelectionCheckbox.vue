<script setup lang="ts">
/** The checkbox of a row or card. `toggle` says whether Shift was held, for a range. */
defineProps<{
  checked: boolean
  indeterminate?: boolean
  /** What screen readers announce, such as "Select Daily check". */
  label: string
}>()

defineEmits<{ toggle: [range: boolean] }>()
</script>

<template>
  <!-- The padding makes the target 24px without moving its neighbours. -->
  <label
    class="-m-1 inline-flex shrink-0 cursor-pointer p-1"
    @click.stop
    @dblclick.stop
    @mousedown.shift.prevent
  >
    <input
      type="checkbox"
      class="h-4 w-4 cursor-pointer rounded accent-accent-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
      :checked="checked"
      :indeterminate="indeterminate"
      :aria-label="label"
      @click.stop="$emit('toggle', $event.shiftKey)"
    >
  </label>
</template>
