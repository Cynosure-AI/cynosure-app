<script setup lang="ts">
/** Pin, rename, select and delete for a chat in any sidebar list. */
import Menu from '../shared/Menu.vue'
import MenuItem from '../shared/MenuItem.vue'
import MenuSeparator from '../shared/MenuSeparator.vue'
import type { PopoverAnchor } from '../shared/popover'

defineProps<{
  anchor: PopoverAnchor | null
  title?: string
  pinned?: boolean
}>()

const emit = defineEmits<{ close: []; pin: []; rename: []; select: []; delete: [] }>()
</script>

<template>
  <Menu
    :open="Boolean(anchor)"
    :anchor="anchor"
    :label="`${title || 'Chat'} options`"
    align="end"
    class="w-40"
    @close="emit('close')"
  >
    <MenuItem
      :icon="pinned ? 'lucide:pin-off' : 'lucide:pin'"
      @select="emit('pin')"
    >
      {{ pinned ? 'Unpin' : 'Pin' }}
    </MenuItem>
    <MenuItem
      icon="lucide:pencil"
      @select="emit('rename')"
    >
      Rename
    </MenuItem>
    <MenuItem
      icon="lucide:square-check"
      @select="emit('select')"
    >
      Select
    </MenuItem>
    <MenuSeparator />
    <MenuItem
      icon="lucide:trash-2"
      tone="danger"
      :disabled="pinned"
      :title="pinned ? 'Unpin this chat before deleting it' : undefined"
      @select="emit('delete')"
    >
      Delete
    </MenuItem>
  </Menu>
</template>
