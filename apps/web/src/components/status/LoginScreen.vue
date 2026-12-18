<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api } from '../../api/client'
import { useAppBranding } from '../../composables/useAppBranding'
import BaseButton from '../shared/BaseButton.vue'
import FormField from '../shared/FormField.vue'
import TextField from '../shared/TextField.vue'

const { logoIconUrl } = useAppBranding()
const password = ref('')
const error = ref('')
const busy = ref(false)
const field = ref<InstanceType<typeof TextField> | null>(null)

async function signIn(): Promise<void> {
  if (!password.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await api.login.signIn(password.value)
    window.location.reload()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
    busy.value = false
  }
}

onMounted(() => field.value?.focus())
</script>

<template>
  <main class="flex h-screen items-center justify-center overflow-y-auto bg-theme-950 p-4 text-theme-100 antialiased">
    <form
      class="w-full max-w-sm space-y-5 rounded-2xl border border-theme-800 bg-theme-900 p-6 shadow-2xl"
      @submit.prevent="signIn"
    >
      <div class="flex items-center gap-3">
        <img
          :src="logoIconUrl"
          alt=""
          class="h-9 w-9"
        >
        <h1 class="text-lg font-semibold">
          Sign in to Cynosure
        </h1>
      </div>
      <FormField
        label="Password"
        :error="error"
      >
        <TextField
          ref="field"
          v-model="password"
          type="password"
          size="lg"
          name="password"
          autocomplete="current-password"
        />
      </FormField>
      <BaseButton
        type="submit"
        variant="primary"
        size="lg"
        class="w-full"
        :loading="busy"
        :disabled="!password"
      >
        Sign in
      </BaseButton>
      <details class="text-xs text-ink-muted">
        <summary class="hit-area cursor-pointer">
          Forgot the password?
        </summary>
        <p class="mt-2 leading-relaxed">
          Go to the computer that runs Cynosure. In the desktop app, set a new password under Settings → Remote Access. Otherwise run the server once with <code class="font-mono text-theme-300">--reset-password</code>.
        </p>
      </details>
    </form>
  </main>
</template>
