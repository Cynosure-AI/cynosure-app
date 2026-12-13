<script setup lang="ts">
import SelectField from "./SelectField.vue";
import {
  PROMPT_SMART_TAGS,
  formatPromptSmartTag,
} from "../../utils/prompt-smart-tags";

const emit = defineEmits<{
  insert: [value: string];
}>();

const options = PROMPT_SMART_TAGS.map((tag) => ({
  value: tag.name,
  label: tag.label,
  tag: formatPromptSmartTag(tag.name),
  tooltip: tag.description,
}));

function insertTag(name: string): void {
  emit("insert", formatPromptSmartTag(name));
}
</script>

<template>
  <SelectField
    model-value=""
    :options="options"
    placeholder="Insert smart tag"
    placeholder-icon="lucide:braces"
    aria-label="Insert smart tag"
    panel-class="w-96 max-w-[calc(100vw-1rem)]"
    align="end"
    size="sm"
    filterable
    class="w-44 shrink-0"
    @update:model-value="insertTag"
  />
</template>
