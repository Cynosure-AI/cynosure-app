<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { api } from '../../api/client'
import { useLoginStatus } from '../../composables/useLoginStatus'
import BaseButton from '../shared/BaseButton.vue'
import BaseCard from '../shared/BaseCard.vue'
import FormField from '../shared/FormField.vue'
import TextField from '../shared/TextField.vue'

const MIN_LENGTH = 10

const { status, refresh, setPassword } = useLoginStatus()
const form = ref<'set' | 'remove' | null>(null)
const currentPassword = ref('')
const password = ref('')
const repeated = ref('')
const error = ref('')
const busy = ref(false)

const needsCurrent = computed(() => Boolean(status.value?.passwordSet && !status.value.desktop))
const mismatch = computed(() => repeated.value && repeated.value !== password.value ? 'The passwords are different.' : '')
const canSave = computed(() => (!needsCurrent.value || currentPassword.value)
  && (form.value === 'remove' || (password.value.length >= MIN_LENGTH && repeated.value === password.value)))

function open(next: typeof form.value): void {
  form.value = next
  currentPassword.value = password.value = repeated.value = error.value = ''
}

async function run(action: () => Promise<void>): Promise<void> {
  busy.value = true
  error.value = ''
  try {
    await action()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

const save = () => run(async () => {
  if (!canSave.value) return
  await setPassword(form.value === 'remove' ? null : password.value, needsCurrent.value ? currentPassword.value : undefined)
  open(null)
})

const signOut = () => run(async () => {
  await api.login.signOut()
  window.location.reload()
})

onMounted(() => run(refresh))
</script>

<template>
  <BaseCard class="space-y-4 p-5">
    <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h3 class="text-sm font-medium text-theme-200">
          Login password
        </h3>
        <p class="mt-0.5 text-xs text-ink-muted">
          <template v-if="status?.passwordSet">
            Every browser has to sign in, also on this computer, and stays signed in for 90 days. The desktop app does not ask.
          </template>
          <template v-else>
            Not set. Everyone who can reach Cynosure can use it.
          </template>
        </p>
      </div>
      <div
        v-if="status && !form"
        class="flex shrink-0 flex-wrap gap-2"
      >
        <template v-if="status.passwordSet">
          <BaseButton
            v-if="!status.desktop"
            :disabled="busy"
            @click="signOut"
          >
            Sign out
          </BaseButton>
          <BaseButton
            variant="danger-soft"
            @click="open('remove')"
          >
            Remove
          </BaseButton>
        </template>
        <BaseButton
          :variant="status.passwordSet ? 'secondary' : 'primary'"
          @click="open('set')"
        >
          {{ status.passwordSet ? 'Change password' : 'Set password' }}
        </BaseButton>
      </div>
    </div>

    <form
      v-if="form"
      class="space-y-4 sm:max-w-sm"
      @submit.prevent="save"
    >
      <FormField
        v-if="needsCurrent"
        label="Current password"
      >
        <TextField
          v-model="currentPassword"
          type="password"
          autocomplete="current-password"
        />
      </FormField>
      <template v-if="form === 'set'">
        <FormField
          label="New password"
          :hint="`At least ${MIN_LENGTH} characters. A few random words are easy to type on a phone.`"
        >
          <TextField
            v-model="password"
            type="password"
            autocomplete="new-password"
          />
        </FormField>
        <FormField
          label="Repeat new password"
          :error="mismatch"
        >
          <TextField
            v-model="repeated"
            type="password"
            autocomplete="new-password"
          />
        </FormField>
      </template>
      <p class="text-xs text-ink-muted">
        {{ form === 'remove'
          ? 'Everyone who can reach Cynosure can then use it without signing in.'
          : 'All other devices are signed out. Do this too if you lose one.' }}
      </p>
      <div class="flex gap-2">
        <BaseButton
          type="submit"
          :variant="form === 'remove' ? 'danger' : 'primary'"
          :loading="busy"
          :disabled="!canSave"
        >
          {{ form === 'remove' ? 'Remove password' : 'Save password' }}
        </BaseButton>
        <BaseButton
          variant="ghost"
          @click="open(null)"
        >
          Cancel
        </BaseButton>
      </div>
    </form>

    <p
      v-if="error"
      role="alert"
      class="text-sm text-status-danger"
    >
      {{ error }}
    </p>
  </BaseCard>
</template>
