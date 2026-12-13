<script setup lang="ts">
/** Shows the question from `askConfirm`. Mounted once, in App.vue. */
import { computed, nextTick, ref, watch } from 'vue'
import BaseButton from './BaseButton.vue'
import ModalDialog from './ModalDialog.vue'
import { confirmRequest } from '../../composables/useConfirm'

const LOOKS = {
  danger: { icon: 'lucide:trash-2', iconColor: 'red', button: 'danger' },
  warning: { icon: 'lucide:triangle-alert', iconColor: 'amber', button: 'primary' },
  default: { icon: 'lucide:circle-help', iconColor: 'accent', button: 'primary' },
} as const

const busy = ref(false)
const error = ref('')
const cancelButton = ref<InstanceType<typeof BaseButton> | null>(null)
const look = computed(() => LOOKS[confirmRequest.value?.tone ?? 'default'])

watch(confirmRequest, () => {
  busy.value = false
  error.value = ''
})

function cancel(): void {
  if (!busy.value) confirmRequest.value?.answer(false)
}

async function confirm(): Promise<void> {
  const request = confirmRequest.value
  if (!request || busy.value) return
  if (request.action) {
    busy.value = true
    error.value = ''
    try {
      await request.action()
    } catch (cause) {
      if (confirmRequest.value === request) {
        busy.value = false
        error.value = (cause instanceof Error && cause.message) || 'That did not work. Try again.'
        // The buttons were disabled meanwhile, which takes the focus away.
        await nextTick()
        ;(cancelButton.value?.$el as HTMLElement | undefined)?.focus()
      }
      return
    }
  }
  request.answer(true)
}
</script>

<template>
  <!-- Created when needed, so it lies above dialogs that are already open. -->
  <ModalDialog
    v-if="confirmRequest"
    show
    :title="confirmRequest.title"
    :icon="confirmRequest.icon ?? look.icon"
    :icon-color="look.iconColor"
    layer="nested"
    @close="cancel"
  >
    <p class="text-sm leading-relaxed text-theme-300">
      {{ confirmRequest.message }}
    </p>
    <p
      v-if="confirmRequest.detail"
      class="mt-3 text-xs leading-relaxed text-ink-muted"
    >
      {{ confirmRequest.detail }}
    </p>
    <p
      v-if="error"
      class="mt-3 rounded-lg border border-red-400/25 bg-red-400/10 px-3 py-2 text-xs text-status-danger"
      role="alert"
    >
      {{ error }}
    </p>
    <template #actions>
      <div class="flex flex-wrap justify-end gap-2">
        <!-- Enter must not delete anything by accident, so only a harmless question starts on the other button. -->
        <BaseButton
          ref="cancelButton"
          variant="ghost"
          :disabled="busy"
          :data-autofocus="confirmRequest.tone ? '' : undefined"
          @click="cancel"
        >
          {{ confirmRequest.cancelLabel ?? 'Cancel' }}
        </BaseButton>
        <BaseButton
          :variant="look.button"
          :loading="busy"
          :data-autofocus="confirmRequest.tone ? undefined : ''"
          @click="confirm"
        >
          {{ confirmRequest.confirmLabel }}
        </BaseButton>
      </div>
    </template>
  </ModalDialog>
</template>
