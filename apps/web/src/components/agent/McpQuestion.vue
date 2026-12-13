<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Icon } from '@iconify/vue'
import type { McpElicitation } from '@shared/types'
import { elicitationAnswer, elicitationFields, type ElicitationContent, type ElicitationField, type ElicitationValue } from '../../utils/elicitation-form'
import BaseButton from '../shared/BaseButton.vue'
import FormField from '../shared/FormField.vue'
import SelectField from '../shared/SelectField.vue'
import TextField from '../shared/TextField.vue'

/** A question an MCP server asks while one of its tools runs: a short form, or a page to visit first. */
const props = defineProps<{ elicitation: McpElicitation }>()
const emit = defineEmits<{
  answer: [content?: ElicitationContent]
  decline: []
}>()

const fields = computed(() => elicitationFields(props.elicitation.schema))
const values = reactive<Record<string, ElicitationValue>>(
  Object.fromEntries(fields.value.map(field => [field.name, field.initial])),
)
const result = computed(() => elicitationAnswer(fields.value, values))
/** Problems are only shown once the user tried to send. */
const attempted = ref(false)
const opened = ref(false)
const host = computed(() => props.elicitation.url && URL.canParse(props.elicitation.url) ? new URL(props.elicitation.url).host : '')

/** An optional question can be left open again after choosing something. */
function choiceOptions(field: ElicitationField) {
  return field.required ? field.options : [{ value: '', label: 'No answer' }, ...field.options]
}

function send(): void {
  if (props.elicitation.mode === 'url') {
    if (opened.value) emit('answer')
    return
  }
  attempted.value = true
  if (!Object.keys(result.value.problems).length) emit('answer', result.value.content)
}

function toggleChoice(name: string, option: string): void {
  const selected = values[name] as string[]
  values[name] = selected.includes(option) ? selected.filter(item => item !== option) : [...selected, option]
}

/** These sit in a FormField, which shows the description and the problem itself. */
function isSingleField(field: { kind: string }): boolean {
  return field.kind !== 'boolean' && field.kind !== 'choices'
}
</script>

<template>
  <form
    class="mcp-question"
    novalidate
    @submit.prevent="send"
  >
    <div class="space-y-3 px-4 py-3">
      <p class="whitespace-pre-wrap break-words text-sm text-theme-100">
        {{ elicitation.message }}
      </p>

      <div
        v-if="elicitation.mode === 'url'"
        class="space-y-2"
      >
        <p class="break-all rounded-lg border border-theme-700 bg-theme-950/50 p-2.5 font-mono text-xs text-theme-300">
          {{ elicitation.url }}
        </p>
        <a
          :href="elicitation.url"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex items-center gap-1.5 rounded-lg border border-theme-600 px-3 py-1.5 text-xs font-semibold text-theme-200 hover:bg-theme-700"
          @click="opened = true"
        >
          <Icon
            icon="lucide:external-link"
            class="h-3.5 w-3.5"
          />Open {{ host }}
        </a>
        <p class="text-xs text-ink-muted">
          Finish there, then continue here. Only open the page if you recognise the address.
        </p>
      </div>

      <div
        v-for="field in fields"
        v-else
        :key="field.name"
      >
        <label
          v-if="field.kind === 'boolean'"
          class="flex items-center gap-2 text-sm text-theme-200"
        >
          <input
            v-model="values[field.name]"
            :name="field.name"
            type="checkbox"
            class="h-4 w-4 accent-accent-500"
          >{{ field.label }}
        </label>
        <fieldset v-else-if="field.kind === 'choices'">
          <legend class="mb-1 text-xs font-medium text-ink-secondary">
            {{ field.label }}<span
              v-if="field.required"
              class="text-status-danger"
            > *</span>
          </legend>
          <label
            v-for="option in field.options"
            :key="option.value"
            class="flex items-center gap-2 py-0.5 text-sm text-theme-200"
          >
            <input
              type="checkbox"
              :name="field.name"
              :checked="(values[field.name] as string[]).includes(option.value)"
              class="h-4 w-4 accent-accent-500"
              @change="toggleChoice(field.name, option.value)"
            >{{ option.label }}
          </label>
        </fieldset>
        <FormField
          v-else
          :label="field.label"
          :required="field.required"
          :hint="field.description"
          :error="attempted ? result.problems[field.name] : undefined"
        >
          <SelectField
            v-if="field.kind === 'choice'"
            v-model="(values[field.name] as string)"
            :options="choiceOptions(field)"
            placeholder="Choose…"
          />
          <TextField
            v-else
            v-model="(values[field.name] as string)"
            :name="field.name"
            :type="field.inputType"
            :step="field.kind === 'number' ? (field.integer ? 1 : 'any') : undefined"
          />
        </FormField>
        <p
          v-if="field.description && !isSingleField(field)"
          class="mt-1 text-xs text-ink-muted"
        >
          {{ field.description }}
        </p>
        <p
          v-if="attempted && result.problems[field.name] && !isSingleField(field)"
          class="mt-1 text-xs text-status-danger"
          role="alert"
        >
          {{ result.problems[field.name] }}
        </p>
      </div>

      <p
        v-if="elicitation.mode === 'form'"
        class="text-xs text-ink-muted"
      >
        Your answer goes to {{ elicitation.serverName }}. Don't enter passwords or API keys here.
      </p>
    </div>

    <div class="flex items-center justify-end gap-2 border-t border-theme-700/50 bg-theme-800/80 px-4 py-2.5">
      <BaseButton
        size="sm"
        @click="emit('decline')"
      >
        Decline
      </BaseButton>
      <button
        type="submit"
        class="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
        :disabled="elicitation.mode === 'url' && !opened"
      >
        {{ elicitation.mode === 'url' ? 'Continue' : 'Send answer' }}
      </button>
    </div>
  </form>
</template>
