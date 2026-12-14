import { computed, ref } from 'vue'
import { selectionAfterClick } from '../utils/selection'

export interface SelectableChat {
  id: string
  title: string
  pinned: boolean | number
}

// One selection for every chat list in the sidebar, so it survives switching lists.
const chats = ref<SelectableChat[]>([])
let anchor: string | null = null

/**
 * Selecting several chats in the sidebar. The rows are narrow, so their
 * checkboxes only show once something is selected: through "Select" in a chat's
 * menu, or with Ctrl, Cmd or Shift and a click.
 */
export function useChatSelection() {
  const ids = computed(() => new Set(chats.value.map(chat => chat.id)))
  const selecting = computed(() => chats.value.length > 0)

  /** `list` holds the chats around it, for a Shift-click range. */
  function toggle(chat: SelectableChat, list: readonly SelectableChat[] = [], range = false): void {
    const known = new Map([...chats.value, ...list, chat].map(item => [item.id, item]))
    const start = range && selecting.value ? anchor : null
    const order = list.map(item => item.id)
    chats.value = selectionAfterClick([...ids.value], order, chat.id, start)
      .map((id) => {
        const { title, pinned } = known.get(id)!
        return { id, title, pinned }
      })
    if (start === null || !order.includes(start)) anchor = chat.id
  }

  /** Whether the click selected the chat, instead of opening it. */
  function handleClick(event: MouseEvent | KeyboardEvent, chat: SelectableChat, list: readonly SelectableChat[]): boolean {
    if (!selecting.value && !event.ctrlKey && !event.metaKey && !event.shiftKey) return false
    toggle(chat, list, event.shiftKey)
    return true
  }

  function remove(id: string): void {
    chats.value = chats.value.filter(chat => chat.id !== id)
  }

  function clear(): void {
    chats.value = []
  }

  return { chats, selecting, isSelected: (id: string) => ids.value.has(id), toggle, handleClick, remove, clear }
}
