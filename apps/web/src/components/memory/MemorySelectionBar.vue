<script setup lang="ts">
import BaseButton from "../shared/BaseButton.vue";
import SelectionBar from "../shared/SelectionBar.vue";

defineProps<{
  count: number;
  /** Folders and supported files, which is what "Select all" selects. */
  total: number;
  canMove: boolean;
  canIndex: boolean;
  /** Everything selected is already being indexed. */
  indexing: boolean;
  canForget: boolean;
  moving: boolean;
  forgetting: boolean;
  deleting: boolean;
}>();

const emit = defineEmits<{
  selectAll: [];
  clear: [];
  move: [];
  index: [];
  forget: [];
  remove: [];
}>();
</script>

<template>
  <SelectionBar
    :count="count"
    :total="total"
    @select-all="emit('selectAll')"
    @clear="emit('clear')"
  >
    <BaseButton
      v-if="canMove"
      variant="ghost"
      size="sm"
      icon="lucide:folder-input"
      :loading="moving"
      class="shrink-0"
      @click="emit('move')"
    >
      Move
    </BaseButton>
    <BaseButton
      v-if="canIndex"
      variant="ghost"
      size="sm"
      icon="lucide:search-check"
      :loading="indexing"
      class="shrink-0"
      title="Build or refresh semantic search vectors for the selected documents"
      @click="emit('index')"
    >
      Index files
    </BaseButton>
    <BaseButton
      v-if="canForget"
      variant="ghost"
      size="sm"
      icon="lucide:brain-circuit"
      :loading="forgetting"
      class="shrink-0"
      title="Remove semantic search vectors and extracted facts while keeping the source files"
      @click="emit('forget')"
    >
      Drop Index
    </BaseButton>
    <BaseButton
      variant="danger-soft"
      size="sm"
      icon="lucide:trash-2"
      :loading="deleting"
      class="shrink-0"
      title="Remove the selected source files and their indexes"
      @click="emit('remove')"
    >
      Remove
    </BaseButton>
  </SelectionBar>
</template>
