<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import type { RemoteAccessStatus } from '@shared/types'
import { api } from '../../api/client'
import { askConfirm } from '../../composables/useConfirm'
import { useLoginStatus } from '../../composables/useLoginStatus'
import AdvancedSection from '../shared/AdvancedSection.vue'
import BaseButton from '../shared/BaseButton.vue'
import BaseCard from '../shared/BaseCard.vue'
import IconButton from '../shared/IconButton.vue'
import ToggleSwitch from '../shared/ToggleSwitch.vue'
import LoginPasswordSettings from './LoginPasswordSettings.vue'

withDefaults(defineProps<{ visibleSections?: string[] }>(), { visibleSections: () => [] })

/** Ways that work without support from Cynosure. Each `code` is a command or an environment variable. */
const alternatives = [
  {
    name: 'SSH tunnel',
    description: 'Private, and nothing to change in Cynosure. This computer needs an SSH server. Run this on the other computer, then open http://localhost:3099 there.',
    code: 'ssh -L 3099:127.0.0.1:3099 user@this-computer',
  },
  {
    name: 'Cloudflare Tunnel',
    description: 'Puts Cynosure on the public internet, so set a login password above first, and better also a Cloudflare Access login. Then point the tunnel to http://localhost:3099 and allow the address:',
    code: 'CYNOSURE_ALLOWED_ORIGINS=https://cynosure.example.com',
  },
  {
    name: 'Reverse proxy, such as Caddy, nginx or Traefik',
    description: 'Set a login password above. Let the proxy add HTTPS and forward WebSockets. Point it to http://127.0.0.1:3099 and allow its address:',
    code: 'CYNOSURE_ALLOWED_ORIGINS=https://cynosure.example.com',
  },
  {
    name: 'Other VPNs, such as WireGuard, ZeroTier or NetBird',
    description: 'Open http://, this computer’s VPN address and :3099. This setting also opens Cynosure to your local network, so set a login password above. Without HTTPS, attaching files, voice input and copy buttons do not work.',
    code: 'HOST=0.0.0.0',
  },
]

const status = ref<RemoteAccessStatus | null>(null)
const busy = ref(false)
const error = ref('')
const copied = ref('')

async function run(request: () => Promise<RemoteAccessStatus>): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    status.value = await request()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

const refresh = () => run(() => api.remoteAccess.get())

async function toggle(enabled: boolean): Promise<void> {
  const url = status.value?.url
  if (!enabled && url && new URL(url).host === window.location.host) {
    const confirmed = await askConfirm({
      title: 'Turn off remote access?',
      message: 'You are using it right now, so this page stops working. You can only turn it on again at the computer that runs Cynosure.',
      confirmLabel: 'Turn off',
      tone: 'warning',
    })
    if (!confirmed) return
  }
  await run(() => api.remoteAccess.setEnabled(enabled))
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = text
    setTimeout(() => { copied.value = '' }, 1500)
  } catch {
    // Clipboard access can be denied; the text stays selectable.
  }
}

const { status: login } = useLoginStatus()
const funnelCommand = computed(() => `tailscale funnel --bg ${status.value?.port ?? 3099}`)

onMounted(refresh)
// A public address is only usable with a password.
watch(() => login.value?.passwordSet, (_now, before) => { if (before !== undefined) void refresh() })
</script>

<template>
  <div class="space-y-6">
    <BaseCard class="space-y-4 p-5">
      <div class="flex items-center justify-between gap-4">
        <div>
          <h3 class="text-sm font-medium text-theme-200">
            Remote access with Tailscale
          </h3>
          <p class="mt-0.5 text-xs text-ink-muted">
            Open Cynosure on your phone or another computer through your private Tailscale network.
          </p>
        </div>
        <ToggleSwitch
          :model-value="status?.enabled ?? false"
          label="Remote access with Tailscale"
          :disabled="busy || !status || (!status.available && !status.enabled)"
          @update:model-value="toggle"
        />
      </div>

      <p
        v-if="login && !login.passwordSet"
        class="flex items-start gap-2 text-xs text-status-warning"
      >
        <Icon
          icon="lucide:triangle-alert"
          class="mt-px h-3.5 w-3.5 shrink-0"
        />
        No login password is set. Anyone your Tailscale network lets connect to this computer can read your chats and API keys and run commands as you.
      </p>

      <div
        v-if="status?.url && !status.problem"
        class="space-y-2 rounded-lg border border-theme-800 bg-theme-900/50 p-4"
      >
        <p class="text-xs text-ink-muted">
          {{ status.public ? 'This address is public: it opens in any browser, also without Tailscale.' : 'Open this address on a device that is signed in to the same Tailscale network.' }} The first visit can take a few seconds.
        </p>
        <div class="flex items-center gap-2">
          <a
            :href="status.url"
            target="_blank"
            rel="noopener noreferrer"
            class="min-w-0 break-all font-mono text-sm text-accent-fg hover:underline"
          >{{ status.url }}</a>
          <IconButton
            :icon="copied === status.url ? 'lucide:check' : 'lucide:copy'"
            :label="copied === status.url ? 'Copied' : 'Copy address'"
            @click="copy(status.url)"
          />
        </div>
      </div>

      <div
        v-if="status?.problem"
        role="alert"
        class="space-y-3 rounded-lg border border-theme-800 bg-theme-900/50 p-4"
      >
        <p class="text-sm text-theme-200">
          {{ status.problem.message }}
        </p>
        <div
          v-if="status.problem.command"
          class="flex items-center gap-2"
        >
          <code class="min-w-0 break-all font-mono text-xs text-theme-200">{{ status.problem.command }}</code>
          <IconButton
            :icon="copied === status.problem.command ? 'lucide:check' : 'lucide:copy'"
            :label="copied === status.problem.command ? 'Copied' : 'Copy command'"
            @click="copy(status.problem.command)"
          />
        </div>
        <a
          v-if="status.problem.link"
          :href="status.problem.link"
          target="_blank"
          rel="noopener noreferrer"
          class="block break-all text-sm text-accent-fg hover:underline"
        >{{ status.problem.link }}</a>
        <BaseButton
          v-if="!status.available || status.enabled"
          size="sm"
          :loading="busy"
          @click="refresh"
        >
          Check again
        </BaseButton>
      </div>

      <p
        v-if="error"
        role="alert"
        class="text-sm text-status-danger"
      >
        {{ error }}
      </p>
      <p
        v-if="busy"
        role="status"
        class="text-xs text-ink-muted"
      >
        Asking Tailscale…
      </p>
    </BaseCard>

    <LoginPasswordSettings />

    <AdvancedSection
      label="Public access, without Tailscale on the other device"
      :open="visibleSections.includes('public-access') || Boolean(status?.public)"
    >
      <BaseCard class="space-y-3 p-5">
        <p class="text-xs text-ink-muted">
          Tailscale Funnel can open the same address to the whole internet. Only do this if you need it: the password is then the only protection. Cynosure refuses public connections until all of this is done:
        </p>
        <ol class="list-decimal space-y-2 pl-5 text-sm text-theme-200">
          <li>
            Set a login password above. Make it long and use it nowhere else.
            <span
              v-if="login?.passwordSet"
              class="text-status-success"
            >Done</span>
          </li>
          <li>
            Turn on remote access above.
            <span
              v-if="status?.enabled"
              class="text-status-success"
            >Done</span>
          </li>
          <li>
            Run this on the computer with Cynosure. If Tailscale asks you to allow Funnel, follow its link.
            <span
              v-if="status?.public"
              class="text-status-success"
            >Done</span>
            <code class="mt-1 block select-all break-all font-mono text-xs text-theme-300">{{ funnelCommand }}</code>
          </li>
        </ol>
        <p class="text-xs text-ink-muted">
          To make it private again, turn remote access off and on.
        </p>
      </BaseCard>
    </AdvancedSection>

    <AdvancedSection
      label="Other ways to connect"
      :open="visibleSections.includes('remote-alternatives')"
    >
      <BaseCard class="p-5">
        <p class="text-xs text-ink-muted">
          The switch above only controls Tailscale. These work too, but you set them up yourself. Names in capitals are environment variables: set them where Cynosure starts, then restart it.
        </p>
        <ul class="mt-4 divide-y divide-theme-800">
          <li
            v-for="option in alternatives"
            :key="option.name"
            class="space-y-1 py-4 first:pt-0 last:pb-0"
          >
            <h4 class="text-sm font-medium text-theme-200">
              {{ option.name }}
            </h4>
            <p class="text-xs text-ink-muted">
              {{ option.description }}
            </p>
            <code class="block select-all break-all pt-1 font-mono text-xs text-theme-300">{{ option.code }}</code>
          </li>
        </ul>
      </BaseCard>
    </AdvancedSection>
  </div>
</template>
