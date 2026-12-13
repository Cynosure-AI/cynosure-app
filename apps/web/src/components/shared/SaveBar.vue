<script setup lang="ts">
/**
 * The one way to save an editor. Put it last in the scrolling content: it
 * appears once something changed and floats at the bottom. Simple settings do
 * not need it, they save on every change. Ctrl/Cmd+S saves too.
 */
import { onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { Icon } from '@iconify/vue'
import BaseButton from './BaseButton.vue'
import IconButton from './IconButton.vue'
import { askDiscard } from '../../composables/useConfirm'

const props = withDefaults(defineProps<{
  dirty: boolean
  saving?: boolean
  /** Why the last save failed. */
  error?: string
  /** What is missing before it can be saved. */
  problem?: string
  saveLabel?: string
  /** A strip at the bottom of a panel instead of floating above the page. */
  docked?: boolean
}>(), { error: '', problem: '', saveLabel: 'Save' })

const emit = defineEmits<{ save: []; discard: []; dismissError: [] }>()

const justSaved = ref(false)
const bar = useTemplateRef('bar')
let savedTimer: ReturnType<typeof setTimeout> | undefined

watch(() => props.saving, (saving, before) => {
  clearTimeout(savedTimer)
  justSaved.value = Boolean(before) && !saving && !props.error && !props.dirty
  if (justSaved.value) savedTimer = setTimeout(() => { justSaved.value = false }, 2000)
}, { flush: 'post' })
watch(() => props.dirty, (dirty) => { if (dirty) justSaved.value = false })

function save(): void {
  if (props.dirty && !props.saving && !props.problem) emit('save')
}

async function discard(): Promise<void> {
  if (await askDiscard('The form goes back to what was last saved.')) emit('discard')
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key.toLowerCase() !== 's' || (!event.ctrlKey && !event.metaKey) || event.altKey || event.shiftKey) return
  // Not while a dialog covers the form. The form may be in a dialog itself, as in Settings.
  if (!props.dirty || [...document.querySelectorAll('[aria-modal="true"]')].some(dialog => !dialog.contains(bar.value))) return
  event.preventDefault()
  save()
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  clearTimeout(savedTimer)
})
</script>

<template>
  <div
    v-if="dirty || saving || error || justSaved"
    ref="bar"
    :class="docked ? 'shrink-0 border-t border-theme-800 bg-theme-900' : 'pointer-events-none sticky bottom-4 z-floating mt-6 flex justify-center'"
  >
    <div
      role="group"
      aria-label="Unsaved changes"
      class="pointer-events-auto flex max-w-full flex-wrap items-center gap-x-4 gap-y-2 py-2 pl-4 pr-2"
      :class="docked ? 'w-full' : 'rounded-xl border border-theme-700 bg-theme-900 shadow-xl shadow-black/25 max-sm:w-full'"
    >
      <p
        v-if="error"
        role="alert"
        class="mr-auto min-w-0 max-w-xl text-sm text-status-danger wrap-anywhere"
      >
        {{ error }}
      </p>
      <p
        v-else
        role="status"
        class="mr-auto inline-flex min-h-8 items-center gap-1.5 text-sm"
        :class="justSaved ? 'text-status-success' : problem && !saving ? 'text-status-warning' : 'text-theme-200'"
      >
        <Icon
          v-if="justSaved"
          icon="lucide:circle-check"
          class="h-4 w-4"
        />
        {{ justSaved ? 'Saved' : saving ? 'Saving…' : problem || 'Unsaved changes' }}
      </p>
      <div
        v-if="dirty || saving"
        class="ml-auto flex items-center gap-2"
      >
        <BaseButton
          variant="ghost"
          size="sm"
          :disabled="saving"
          @click="discard"
        >
          Discard
        </BaseButton>
        <BaseButton
          variant="primary"
          size="sm"
          :loading="saving"
          :disabled="saving || Boolean(problem)"
          data-testid="save"
          @click="save"
        >
          {{ saveLabel }}
        </BaseButton>
      </div>
      <IconButton
        v-else-if="error"
        icon="lucide:x"
        label="Dismiss"
        @click="emit('dismissError')"
      />
    </div>
  </div>
</template>
