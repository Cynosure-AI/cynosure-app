<script setup lang="ts">
/**
 * The standard single-line field. `class` sizes the field, everything else goes
 * to the input. `type="search"` brings the magnifier, a clear button and Escape
 * to clear; `type="password"` brings a button to show the text. For a label use
 * FormField.
 */
import { computed, ref } from 'vue'
import { Icon } from '@iconify/vue'
import IconButton from './IconButton.vue'
import { useFieldAttrs } from './formField'

defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<{
  type?: 'text' | 'search' | 'password' | 'number' | 'url' | 'email' | 'date' | 'datetime-local'
  size?: 'sm' | 'md' | 'lg'
  icon?: string
  /** For paths, keys and code. */
  mono?: boolean
  loading?: boolean
}>(), {
  type: 'text',
  size: 'md',
  icon: undefined,
})

const model = defineModel<string | number | null>()

const input = ref<HTMLInputElement | null>(null)
const revealed = ref(false)
const fieldAttrs = useFieldAttrs()
const shownIcon = computed(() => props.icon ?? (props.type === 'search' ? 'lucide:search' : undefined))
const inputType = computed(() => props.type === 'password' && revealed.value ? 'text' : props.type)
const codeLike = computed(() => props.mono || props.type === 'password' || undefined)

function focus(): void {
  input.value?.focus()
}

function clear(): void {
  model.value = ''
  focus()
}

/** The first Escape empties a search; the next one reaches the dialog or page. */
function onEscape(event: KeyboardEvent): void {
  if (props.type !== 'search' || !model.value) return
  event.preventDefault()
  event.stopPropagation()
  model.value = ''
}

defineExpose({ focus, select: () => input.value?.select(), input })
</script>

<template>
  <div
    class="field flex min-w-0 items-center"
    :class="[
      {
        sm: 'h-8 gap-1.5 px-2.5 text-xs',
        md: 'h-9 gap-2 px-3 text-sm',
        lg: 'h-11 gap-2.5 px-3.5 text-base',
      }[size],
      $attrs.class,
    ]"
    :style="($attrs.style as string)"
    @click.self="focus"
  >
    <Icon
      v-if="shownIcon"
      :icon="shownIcon"
      class="pointer-events-none shrink-0 text-ink-muted"
      :class="size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'"
    />
    <input
      ref="input"
      v-model="model"
      :autocomplete="codeLike && 'off'"
      :spellcheck="codeLike && 'false'"
      v-bind="fieldAttrs"
      :type="inputType"
      class="h-full w-full min-w-0 flex-1 bg-transparent outline-none"
      :class="{ 'font-mono': codeLike }"
      @keydown.esc="onEscape"
    >
    <Icon
      v-if="loading"
      icon="lucide:loader-circle"
      class="h-3.5 w-3.5 shrink-0 animate-spin text-ink-muted"
    />
    <slot name="suffix" />
    <IconButton
      v-if="type === 'search' && model"
      icon="lucide:x"
      label="Clear search"
      size="sm"
      class="-mr-1"
      @mousedown.prevent
      @click="clear"
    />
    <IconButton
      v-else-if="type === 'password'"
      :icon="revealed ? 'lucide:eye-off' : 'lucide:eye'"
      :label="revealed ? 'Hide' : 'Show'"
      :aria-pressed="revealed"
      size="sm"
      class="-mr-1"
      @click="revealed = !revealed"
    />
  </div>
</template>
