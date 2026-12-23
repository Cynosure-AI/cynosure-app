<script setup lang="ts">
import { computed, reactive, useId } from 'vue'
import type { UserQuestion } from '@shared/types'
import BaseButton from '../shared/BaseButton.vue'
import TextField from '../shared/TextField.vue'

/** Questions the assistant asks before or during its work: suggested answers, and always room for another one. */
const props = defineProps<{ questions: UserQuestion[] }>()
const emit = defineEmits<{
  /** The chosen and typed answers of each question, in order. */
  answer: [answers: string[][]]
  skip: []
}>()

const id = useId()
const drafts = reactive(props.questions.map(() => ({ chosen: [] as string[], own: '' })))
const answers = computed(() => drafts.map(({ chosen, own }) => own.trim() ? [...chosen, own.trim()] : [...chosen]))
const answered = computed(() => answers.value.some(items => items.length))

function choose(index: number, label: string): void {
  const draft = drafts[index]
  if (props.questions[index].multiSelect) {
    draft.chosen = draft.chosen.includes(label) ? draft.chosen.filter(item => item !== label) : [...draft.chosen, label]
    return
  }
  draft.chosen = [label]
  draft.own = ''
}

/** A typed answer to a single-choice question replaces the chosen one. */
function typeOwn(index: number, text: string): void {
  drafts[index].own = text
  if (text.trim() && !props.questions[index].multiSelect) drafts[index].chosen = []
}

function send(): void {
  if (answered.value) emit('answer', answers.value)
}
</script>

<template>
  <form
    class="user-questions"
    @submit.prevent="send"
  >
    <div class="space-y-5 px-4 py-3">
      <fieldset
        v-for="(item, index) in questions"
        :key="index"
        class="min-w-0"
      >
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
            :class="drafts[index].chosen.includes(option.label)
              ? 'border-accent-500 bg-accent-500/10'
              : 'border-theme-700 hover:border-theme-500'"
          >
            <input
              :type="item.multiSelect ? 'checkbox' : 'radio'"
              class="mt-0.5"
              :name="`${id}-${index}`"
              :checked="drafts[index].chosen.includes(option.label)"
              @change="choose(index, option.label)"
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
            :model-value="drafts[index].own"
            :placeholder="item.options?.length ? 'Something else…' : 'Your answer'"
            :aria-label="`${item.options?.length ? 'Another answer' : 'Answer'} to: ${item.question}`"
            @update:model-value="value => typeOwn(index, String(value ?? ''))"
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
        Skip
      </BaseButton>
      <BaseButton
        type="submit"
        variant="success"
        size="sm"
        :disabled="!answered"
      >
        Send answer
      </BaseButton>
    </div>
  </form>
</template>
