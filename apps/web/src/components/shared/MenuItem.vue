<script setup lang="ts">
/**
 * One action or choice in a Menu. `checked` turns it into a checkbox item, or a
 * radio item together with `radio`. Choosing it closes the menu unless `keepOpen`.
 */
import { computed, inject, ref } from 'vue'
import { Icon } from '@iconify/vue'
import { menuCloseKey } from './popover'

const props = withDefaults(defineProps<{
  icon?: string
  description?: string
  tone?: 'default' | 'warning' | 'danger'
  checked?: boolean
  radio?: boolean
  disabled?: boolean
  keepOpen?: boolean
}>(), {
  icon: undefined,
  description: undefined,
  tone: 'default',
  checked: undefined,
})

const emit = defineEmits<{ select: [] }>()

const close = inject(menuCloseKey, () => undefined)
const element = ref<HTMLElement | null>(null)
defineExpose({ element })

const role = computed(() => props.radio ? 'menuitemradio' : props.checked === undefined ? 'menuitem' : 'menuitemcheckbox')

function choose(): void {
  // Act first: the parent may drop the item's data as soon as the menu closes.
  emit('select')
  if (!props.keepOpen) close()
}
</script>

<template>
  <button
    ref="element"
    type="button"
    :role="role"
    :aria-checked="role === 'menuitem' ? undefined : Boolean(checked)"
    :disabled="disabled"
    tabindex="-1"
    class="flex w-full gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] leading-4 outline-none transition-colors disabled:cursor-not-allowed disabled:opacity-40"
    :class="[
      description ? 'items-start' : 'items-center',
      {
        default: 'text-theme-200 enabled:hover:bg-theme-800 focus:bg-theme-800',
        warning: 'text-status-warning enabled:hover:bg-theme-800 focus:bg-theme-800',
        danger: 'text-status-danger enabled:hover:bg-status-danger/10 focus:bg-status-danger/10',
      }[tone],
    ]"
    @click="choose"
  >
    <slot name="icon">
      <Icon
        v-if="icon"
        :icon="icon"
        class="h-4 w-4 shrink-0"
        :class="{ 'text-ink-muted': tone === 'default' }"
      />
    </slot>
    <span class="min-w-0 flex-1">
      <span class="block truncate"><slot /></span>
      <span
        v-if="description"
        class="mt-0.5 block text-xs text-ink-muted"
      >{{ description }}</span>
    </span>
    <slot name="trailing" />
    <Icon
      v-if="checked"
      icon="lucide:check"
      class="h-4 w-4 shrink-0 text-accent-fg"
    />
  </button>
</template>
