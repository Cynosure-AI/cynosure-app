import { nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useChatStore } from '../stores/chat.store'

/**
 * Open an empty chat with the selected agent and put the cursor in the composer.
 * Started from a project chat on screen, it stays in that project.
 */
export function useNewChat() {
  const chatStore = useChatStore()
  const route = useRoute()
  const router = useRouter()

  async function openNewChat(): Promise<void> {
    const chatOnScreen = route.name === 'triggers-chat' || route.name === 'conversation'
    await chatStore.startNewChat({ projectId: chatOnScreen ? chatStore.activeProjectId : null })
    await router.push({ name: 'triggers-chat' })
    // On touch screens focusing would open the keyboard over the page.
    if (!window.matchMedia('(hover: hover)').matches) return
    await nextTick()
    document.querySelector<HTMLTextAreaElement>('.chat-input-bar textarea')?.focus()
  }

  return { openNewChat }
}
