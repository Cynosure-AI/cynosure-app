<script setup lang="ts">
/** Shows the login instead of the app, so that nothing loads or stays on screen without it. */
import { ref } from 'vue'
import App from './App.vue'
import LoginScreen from './components/status/LoginScreen.vue'
import { api } from './api/client'
import { loginRequired } from './api/http'

const checked = ref(false)

api.login.status(AbortSignal.timeout(5000))
  .then((status) => { loginRequired.value = !status.signedIn })
  // Without an answer the app shows that it is still connecting.
  .catch(() => {})
  .finally(() => { checked.value = true })
</script>

<template>
  <LoginScreen v-if="loginRequired" />
  <App v-else-if="checked" />
</template>
