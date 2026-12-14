import { useChatStore } from '../stores/chat.store'
import { nameList } from '../utils/selection'
import { useChatSelection, type SelectableChat } from './useChatSelection'
import { askConfirm } from './useConfirm'

/** Asks, then deletes the chats for good. Pinned ones are kept. Resolves to whether they are gone. */
export function useDeleteChats() {
  const chatStore = useChatStore()
  const selection = useChatSelection()

  return async (chats: readonly SelectableChat[]): Promise<boolean> => {
    // The open chat goes last: deleting it opens the next one, which must not be deleted too.
    const open = chatStore.activeConversationId
    const left = chats.filter(chat => !chat.pinned).sort((a, b) => Number(a.id === open) - Number(b.id === open))
    if (!left.length) return false
    const kept = chats.length - left.length
    const single = left.length === 1

    const deleted = await askConfirm({
      title: single ? `Delete “${left[0].title || 'New Chat'}”?` : `Delete ${left.length} chats?`,
      message: `${single ? 'The chat is permanently deleted with its' : 'The chats are permanently deleted with their'} messages and generated files. Artifacts stay in the Library.${
        kept ? ` ${kept} pinned ${kept === 1 ? 'chat is' : 'chats are'} kept.` : ''}`,
      detail: single ? undefined : nameList(chats.filter(chat => !chat.pinned).map(chat => chat.title)),
      confirmLabel: single ? 'Delete chat' : 'Delete chats',
      tone: 'danger',
      action: async () => {
        // After a failure, trying again goes on with what is left.
        while (left.length) {
          await chatStore.deleteConversation(left[0].id)
          selection.remove(left.shift()!.id)
        }
      },
    })
    // Also after a cancelled retry: some chats may already be gone.
    chatStore.conversationListRevision++
    return deleted
  }
}
