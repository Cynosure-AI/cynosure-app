import { onBeforeUnmount, onMounted } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, type RouteLocationNormalized } from 'vue-router'
import { askDiscard } from './useConfirm'

/**
 * Keeps a form's unsaved changes from getting lost: asks before another page
 * opens or the window closes, and waits for a save that is still running.
 * Show `SaveBar` in the form itself.
 */
export function useUnsavedChanges(options: {
  dirty: () => boolean
  saving: () => boolean
  /** What would be lost: "This agent has changes that have not been saved." */
  message: string
  /** Resets the form once the user chose to lose the changes. */
  discard?: () => void
  /** Whether the form stays open when only the address changes. By default when only the query does. */
  staysOpen?: (to: RouteLocationNormalized, from: RouteLocationNormalized) => boolean
}) {
  const staysOpen = options.staysOpen ?? ((to, from) => to.path === from.path)

  /** Whether the form may be closed. */
  async function confirmLeave(): Promise<boolean> {
    if (options.saving()) return false
    if (!options.dirty()) return true
    if (!await askDiscard(options.message) || options.saving()) return false
    options.discard?.()
    return true
  }

  onBeforeRouteLeave(() => confirmLeave())
  onBeforeRouteUpdate((to, from) => staysOpen(to, from) || confirmLeave())

  function onBeforeUnload(event: BeforeUnloadEvent): void {
    if (!options.dirty() && !options.saving()) return
    event.preventDefault()
    event.returnValue = ''
  }
  onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
  onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload))

  return { confirmLeave }
}
