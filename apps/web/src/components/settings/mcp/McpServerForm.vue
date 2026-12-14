<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { api } from '../../../api/client'
import { envToText, textToEnv, type McpServerFormState, type McpTransport } from './mcp-server-form'
import FormField from '../../shared/FormField.vue'
import TextAreaField from '../../shared/TextAreaField.vue'
import TextField from '../../shared/TextField.vue'

type EnvHint = { name: string; description?: string; required: boolean; sensitive?: boolean }

const form = defineModel<McpServerFormState>({ required: true })

const props = defineProps<{
  /** Known env vars for a local server (from its server.json); rendered as labelled fields. */
  envHints?: EnvHint[] | null
}>()

const transports: Array<{ value: McpTransport; label: string; description: string }> = [
  { value: 'stdio', label: 'Local command (stdio)', description: 'Runs a command on your machine' },
  { value: 'http', label: 'HTTP (remote)', description: 'Connects to a server by URL' },
  { value: 'sse', label: 'SSE (remote, legacy)', description: 'Older remote protocol; prefer HTTP' },
]

/** Address the user registers with the service for their own OAuth app. */
const redirectUrl = ref('')
onMounted(async () => {
  try { redirectUrl.value = (await api.mcp.oauthRedirectUrl()).redirectUrl } catch { /* only a hint */ }
})

const oauthOpen = ref(false)
// Opens for a server that uses these settings, and stays as the user left it while typing.
watch(() => Boolean(form.value.oauthClientId || form.value.oauthScope), (used) => {
  if (used) oauthOpen.value = true
}, { immediate: true })

function hintValue(name: string): string {
  return textToEnv(form.value.env)[name] ?? ''
}

function setHintValue(name: string, value: string): void {
  const env = textToEnv(form.value.env)
  if (value) env[name] = value
  else delete env[name]
  form.value.env = envToText(env)
}

/** Env entries not covered by a hint field, shown in the free-form textarea. */
function extraEnvText(): string {
  const hinted = new Set((props.envHints || []).map(hint => hint.name))
  return envToText(Object.fromEntries(Object.entries(textToEnv(form.value.env)).filter(([key]) => !hinted.has(key))))
}

function setExtraEnvText(text: string): void {
  const current = textToEnv(form.value.env)
  const hintedValues = Object.fromEntries((props.envHints || []).filter(hint => current[hint.name]).map(hint => [hint.name, current[hint.name]]))
  form.value.env = envToText({ ...hintedValues, ...textToEnv(text) })
}
</script>

<template>
  <div class="space-y-4">
    <div>
      <span class="block text-sm text-ink-secondary mb-1">Transport</span>
      <div
        class="grid grid-cols-1 sm:grid-cols-3 gap-2"
        role="radiogroup"
        aria-label="Transport"
      >
        <button
          v-for="option in transports"
          :key="option.value"
          type="button"
          role="radio"
          :aria-checked="form.transport === option.value"
          class="mcp-transport-option text-left rounded-lg border px-3 py-2 transition-colors"
          :class="form.transport === option.value
            ? 'border-accent-500 bg-accent-500/10'
            : 'border-theme-700 bg-theme-900 hover:border-theme-600'"
          @click="form.transport = option.value"
        >
          <span class="block text-sm font-medium text-theme-100">{{ option.label }}</span>
          <span class="block text-xs text-ink-secondary mt-0.5">{{ option.description }}</span>
        </button>
      </div>
    </div>

    <template v-if="form.transport === 'stdio'">
      <FormField label="Command">
        <TextField
          v-model="form.command"
          placeholder="npx"
        />
      </FormField>
      <FormField
        label="Arguments"
        hint="One per line"
      >
        <TextAreaField
          v-model="form.args"
          rows="3"
          placeholder="-y&#10;@modelcontextprotocol/server-filesystem&#10;/path/to/dir"
          mono
        />
      </FormField>
      <FormField
        v-for="hint in envHints ?? []"
        :key="hint.name"
        :label="hint.name"
        :required="hint.required"
        :hint="hint.description"
      >
        <TextField
          :model-value="hintValue(hint.name)"
          :type="hint.sensitive ? 'password' : 'text'"
          @update:model-value="setHintValue(hint.name, String($event ?? ''))"
        />
      </FormField>
      <FormField
        :label="envHints?.length ? 'Other environment variables' : 'Environment variables'"
        hint="KEY=value, one per line"
      >
        <TextAreaField
          v-if="envHints?.length"
          :model-value="extraEnvText()"
          mono
          rows="2"
          placeholder="EXTRA_VAR=value"
          @change="setExtraEnvText(($event.target as HTMLTextAreaElement).value)"
        />
        <TextAreaField
          v-else
          v-model="form.env"
          mono
          rows="2"
          placeholder="API_KEY=sk-…"
        />
      </FormField>
    </template>

    <template v-else>
      <FormField label="URL">
        <TextField
          v-model="form.url"
          type="url"
          :placeholder="form.transport === 'sse' ? 'https://example.com/sse' : 'https://example.com/mcp'"
        />
      </FormField>
      <FormField label="Headers">
        <template #hint>
          Header-Name: value, one per line. Leave empty for servers that use OAuth — you will be asked to authorize in the browser if needed.
          Values can reference environment variables with <span class="font-mono">${VAR}</span>.
        </template>
        <TextAreaField
          v-model="form.headers"
          rows="3"
          placeholder="Authorization: Bearer ${API_TOKEN}"
          spellcheck="false"
          mono
        />
      </FormField>
      <details
        class="rounded-lg border border-theme-700 px-3 py-2"
        :open="oauthOpen"
        @toggle="oauthOpen = ($event.target as HTMLDetailsElement).open"
      >
        <summary class="hit-area cursor-pointer text-sm text-ink-secondary">
          Use your own OAuth app
        </summary>
        <div class="mt-3 space-y-3">
          <p class="text-xs text-ink-muted">
            Only needed for services that don't let apps register themselves, such as Google, Slack, or HubSpot.
            Create an OAuth app there<template v-if="redirectUrl">
              with the redirect URL <code class="select-all break-all font-mono text-theme-300">{{ redirectUrl }}</code>
            </template>, then enter its details here.
          </p>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label="Client ID">
              <TextField
                v-model="form.oauthClientId"
                name="oauth-client-id"
                autocomplete="off"
                spellcheck="false"
              />
            </FormField>
            <FormField label="Client secret">
              <TextField
                v-model="form.oauthClientSecret"
                type="password"
                name="oauth-client-secret"
                autocomplete="off"
                placeholder="If the service gave you one"
              />
            </FormField>
          </div>
          <p
            v-if="form.oauthClientSecret.trim() && !form.oauthClientId.trim()"
            class="text-xs text-status-danger"
          >
            A client secret also needs its client ID.
          </p>
          <FormField
            label="Scopes"
            hint="Separated by spaces"
          >
            <TextField
              v-model="form.oauthScope"
              name="oauth-scope"
              autocomplete="off"
              spellcheck="false"
              placeholder="Leave empty to use what the server asks for"
            />
          </FormField>
        </div>
      </details>
    </template>
  </div>
</template>
