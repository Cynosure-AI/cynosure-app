<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, useId } from 'vue'
import type { UserQuestion } from '@shared/types'
import BaseButton from '../shared/BaseButton.vue'
import IconButton from '../shared/IconButton.vue'
import TabBar from '../shared/TabBar.vue'
import TextField from '../shared/TextField.vue'

/** Questions the assistant asks before or during its work: suggested answers, and always
 * room for another one. Several questions are shown one at a time, with a tab for each. */
const props = defineProps<{ questions: UserQuestion[] }>()
const emit = defineEmits<{
  /** The chosen and typed answers of each question, in order. */
  answer: [answers: string[][]]
  skip: []
}>()

/** Long enough to see the choice, and for a double click not to reach the next question. */
const ADVANCE_DELAY_MS = 250

const id = useId()
const drafts = reactive(props.questions.map(() => ({ chosen: [] as string[], own: '' })))
const answers = computed(() => drafts.map(({ chosen, own }) => own.trim() ? [...chosen, own.trim()] : [...chosen]))
const answered = computed(() => answers.value.some(items => items.length))

const current = ref(0)
const item = computed(() => props.questions[current.value])
const isLast = computed(() => current.value === props.questions.length - 1)
const panel = ref<HTMLElement | null>(null)
const tabs = computed(() => props.questions.map(({ header }, index) => ({
  value: String(index),
  label: header?.trim().slice(0, 24) || `Question ${index + 1}`,
  icon: answers.value[index].length ? 'lucide:check' : undefined,
})))

function choose(index: number, label: string): void {
  const draft = drafts[index]
  if (props.questions[index].multiSelect) {
    draft.chosen = draft.chosen.includes(label) ? draft.chosen.filter(item => item !== label) : [...draft.chosen, label]
    return
  }
  draft.chosen = [label]
  draft.own = ''
  // The arrow keys choose every option they pass, so they do not mean a decision.
  if (!arrowKey.value) advanceSoon()
}

/** A typed answer to a single-choice question replaces the chosen one. */
function typeOwn(index: number, text: string): void {
  drafts[index].own = text
  if (text.trim() && !props.questions[index].multiSelect) drafts[index].chosen = []
}

const arrowKey = ref(false)
let advanceTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(advanceTimer))

/** Move on after a choice, unless the user has gone elsewhere by then. The last question waits for Send. */
function advanceSoon(): void {
  const from = current.value
  clearTimeout(advanceTimer)
  advanceTimer = setTimeout(() => {
    if (current.value === from && !isLast.value) void next()
  }, ADVANCE_DELAY_MS)
}

async function next(): Promise<void> {
  current.value++
  await nextTick()
  panel.value?.focus({ preventScroll: true })
}

/** Go to the next question, or send the answers after the last one. */
function submit(): void {
  if (isLast.value) {
    if (answered.value) emit('answer', answers.value)
    return
  }
  void next()
}
</script>

<template>
  <form
    class="user-questions"
    @submit.prevent="submit"
  >
    <div
      v-if="questions.length > 1"
      class="flex items-center gap-1 border-b border-theme-700/50 px-2"
    >
      <IconButton
        icon="lucide:chevron-left"
        label="Previous question"
        :disabled="current === 0"
        @click="current--"
      />
      <TabBar
        class="min-w-0 flex-1 border-b-0"
        :tabs="tabs"
        :model-value="String(current)"
        @update:model-value="value => current = Number(value)"
      />
      <IconButton
        icon="lucide:chevron-right"
        label="Next question"
        :disabled="isLast"
        @click="current++"
      />
    </div>

    <div
      ref="panel"
      :key="current"
      class="px-4 py-3 outline-none"
      :role="questions.length > 1 ? 'tabpanel' : undefined"
      :aria-label="questions.length > 1 ? tabs[current].label : undefined"
      tabindex="-1"
      @keydown="arrowKey = $event.key.startsWith('Arrow')"
      @pointerdown="arrowKey = false"
    >
      <fieldset class="min-w-0">
        <legend class="mb-2 whitespace-pre-wrap break-words text-sm font-medium text-theme-100">
          {{ item.question }}
          <span
            v-if="item.multiSelect"
            class="font-normal text-ink-muted"
          >(several possible)</span>
        </legend>
        <div class="space-y-1.5">
          <label
            v-for="(option, optionIndex) in item.options"
            :key="optionIndex"
            class="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-accent-500"
            :class="drafts[current].chosen.includes(option.label)
              ? 'border-accent-500 bg-accent-500/10'
              : 'border-theme-700 hover:border-theme-500'"
          >
            <input
              :type="item.multiSelect ? 'checkbox' : 'radio'"
              :class="item.multiSelect ? 'mt-0.5' : 'mt-1'"
              :name="`${id}-${current}`"
              :checked="drafts[current].chosen.includes(option.label)"
              @change="choose(current, option.label)"
            >
            <span class="min-w-0 break-words">
              <span class="block text-sm text-theme-100">{{ option.label }}</span>
              <span
                v-if="option.description"
                class="mt-0.5 block text-xs leading-relaxed text-ink-muted"
              >{{ option.description }}</span>
            </span>
          </label>
          <TextField
            :model-value="drafts[current].own"
            :placeholder="item.options?.length ? 'Something else…' : 'Your answer'"
            :aria-label="`${item.options?.length ? 'Another answer' : 'Answer'} to: ${item.question}`"
            @update:model-value="value => typeOwn(current, String(value ?? ''))"
          />
        </div>
      </fieldset>
    </div>

    <div class="flex items-center justify-end gap-2 border-t border-theme-700/50 bg-theme-800/80 px-4 py-2.5">
      <BaseButton
        size="sm"
        title="Let the assistant decide"
        @click="emit('skip')"
      >
        {{ questions.length > 1 ? 'Skip all' : 'Skip' }}
      </BaseButton>
      <BaseButton
        type="submit"
        :variant="isLast ? 'success' : 'primary'"
        size="sm"
        :disabled="isLast && !answered"
      >
        {{ isLast ? 'Send answer' : 'Next' }}
      </BaseButton>
    </div>
  </form>
</template>
