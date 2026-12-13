<script setup lang="ts">
/** Picks how often a scheduled job runs. Used to create and to edit a job. */
import { computed } from 'vue'
import { Icon } from '@iconify/vue'
import SelectField from '../shared/SelectField.vue'
import TextField from '../shared/TextField.vue'
import type { SelectOption } from '../shared/select'
import {
  buildCronExpr,
  cronToHuman,
  FREQUENCY_OPTIONS,
  HOUR_OPTIONS,
  INTERVAL_MINUTES,
  MINUTE_OPTIONS,
  WEEKDAYS,
  type CronFrequency,
  type CronParts,
} from '../../utils/cron-helpers'

defineProps<{ disabled?: boolean }>()

const schedule = defineModel<CronParts>({ required: true })

const frequencies = FREQUENCY_OPTIONS.map(({ value, label, icon }) => ({ value, label, iconName: icon }))
const weekdays = WEEKDAYS.map((label, value) => ({ value, label }))
const expression = computed(() => buildCronExpr(schedule.value))

/** A job made by an agent can use a value the list does not offer, such as minute 7. */
function numbers(values: number[], current: number, format: (value: number) => string = String): SelectOption<number>[] {
  return [...new Set([...values, current])]
    .sort((a, b) => a - b)
    .map(value => ({ value, label: format(value) }))
}

const twoDigits = (value: number): string => String(value).padStart(2, '0')
const intervals = computed(() => numbers(INTERVAL_MINUTES, schedule.value.everyMinutes))
const hours = computed(() => numbers(HOUR_OPTIONS, schedule.value.atHour, twoDigits))
const minutes = computed(() => numbers(MINUTE_OPTIONS, schedule.value.atMinute, twoDigits))
const monthDays = computed(() => numbers(Array.from({ length: 28 }, (_, i) => i + 1), schedule.value.monthDay))

function update(changes: Partial<CronParts>): void {
  schedule.value = { ...schedule.value, ...changes }
}

function setFrequency(frequency: CronFrequency): void {
  // Custom starts from the schedule that was set so far instead of an empty field.
  update(frequency === 'custom' ? { frequency, customExpr: expression.value } : { frequency })
}
</script>

<template>
  <div class="space-y-3">
    <div class="flex flex-wrap items-center gap-2 text-sm text-ink-secondary">
      <SelectField
        :model-value="schedule.frequency"
        :options="frequencies"
        :disabled="disabled"
        aria-label="Frequency"
        class="w-full sm:w-44"
        @update:model-value="setFrequency"
      />

      <template v-if="schedule.frequency === 'minutes'">
        <span>every</span>
        <SelectField
          :model-value="schedule.everyMinutes"
          :options="intervals"
          :disabled="disabled"
          aria-label="Minutes between runs"
          class="w-20"
          @update:model-value="update({ everyMinutes: $event })"
        />
        <span>minutes</span>
      </template>

      <template v-else-if="schedule.frequency === 'hourly'">
        <span>at minute</span>
        <SelectField
          :model-value="schedule.atMinute"
          :options="minutes"
          :disabled="disabled"
          aria-label="Minute"
          class="w-20"
          @update:model-value="update({ atMinute: $event })"
        />
      </template>

      <TextField
        v-else-if="schedule.frequency === 'custom'"
        :model-value="schedule.customExpr"
        :disabled="disabled"
        mono
        placeholder="*/30 * * * *"
        aria-label="Cron expression"
        class="flex-1 basis-48"
        @update:model-value="update({ customExpr: String($event ?? '') })"
      />

      <template v-else>
        <template v-if="schedule.frequency === 'weekly'">
          <span>on</span>
          <SelectField
            :model-value="schedule.weekday"
            :options="weekdays"
            :disabled="disabled"
            aria-label="Weekday"
            class="w-36"
            @update:model-value="update({ weekday: $event })"
          />
        </template>
        <template v-else-if="schedule.frequency === 'monthly'">
          <span>on day</span>
          <SelectField
            :model-value="schedule.monthDay"
            :options="monthDays"
            :disabled="disabled"
            aria-label="Day of the month"
            class="w-20"
            @update:model-value="update({ monthDay: $event })"
          />
        </template>
        <span>at</span>
        <div class="flex items-center gap-1">
          <SelectField
            :model-value="schedule.atHour"
            :options="hours"
            :disabled="disabled"
            aria-label="Hour"
            class="w-20"
            @update:model-value="update({ atHour: $event })"
          />
          <span>:</span>
          <SelectField
            :model-value="schedule.atMinute"
            :options="minutes"
            :disabled="disabled"
            aria-label="Minute"
            class="w-20"
            @update:model-value="update({ atMinute: $event })"
          />
        </div>
      </template>
    </div>

    <p
      v-if="schedule.frequency === 'custom'"
      class="text-xs text-ink-muted"
    >
      Standard cron: minute hour day-of-month month day-of-week
    </p>

    <div class="flex items-center gap-2 rounded-lg border border-theme-800 bg-theme-950/40 px-3 py-2">
      <Icon
        icon="lucide:calendar-clock"
        class="h-3.5 w-3.5 shrink-0 text-status-info"
      />
      <span class="text-xs text-theme-300">{{ cronToHuman(schedule) }}</span>
      <code
        v-if="schedule.frequency !== 'custom'"
        class="ml-auto font-mono text-[11px] text-ink-faint"
      >{{ expression }}</code>
    </div>
  </div>
</template>
