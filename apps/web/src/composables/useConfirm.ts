/**
 * Asks before something is deleted, lost or hard to undo. ConfirmDialog in
 * App.vue shows the question, so callers only await the answer.
 */
import { shallowRef } from 'vue'

export interface ConfirmOptions {
  /** The question, with the name of the thing: `Delete “Morning summary”?` */
  title: string
  /** What happens, and what is kept. */
  message: string
  /** A quieter second paragraph. */
  detail?: string
  /** The verb from the title, not "OK". */
  confirmLabel: string
  cancelLabel?: string
  /** `danger` when something is lost, `warning` when it is only risky. */
  tone?: 'danger' | 'warning' | 'default'
  icon?: string
  /** Runs while the dialog stays open. If it fails, the dialog shows why and can be tried again. */
  action?: () => unknown
}

export interface ConfirmRequest extends ConfirmOptions {
  answer: (confirmed: boolean) => void
}

/** The question on screen, for ConfirmDialog. */
export const confirmRequest = shallowRef<ConfirmRequest | null>(null)

/** Resolves to true once confirmed, after `action` has succeeded. A new question cancels an open one. */
export function askConfirm(options: ConfirmOptions): Promise<boolean> {
  dismissConfirm()
  return new Promise((resolve) => {
    const request: ConfirmRequest = {
      ...options,
      answer: (confirmed) => {
        if (confirmRequest.value === request) confirmRequest.value = null
        resolve(confirmed)
      },
    }
    confirmRequest.value = request
  })
}

/** Cancels an open question, for example because its page is gone. */
export function dismissConfirm(): void {
  confirmRequest.value?.answer(false)
}

/** The one question for leaving a form with unsaved changes. */
export function askDiscard(message: string): Promise<boolean> {
  return askConfirm({
    title: 'Discard unsaved changes?',
    message,
    confirmLabel: 'Discard changes',
    cancelLabel: 'Keep editing',
    tone: 'danger',
    icon: 'lucide:triangle-alert',
  })
}

/** Before several tools that may change data stop asking for approval. */
export function askRiskyTools(tools: { annotations?: { destructiveHint?: boolean } }[]): Promise<boolean> {
  const destructive = tools.filter(tool => tool.annotations?.destructiveHint === true).length
  return askConfirm({
    title: `Allow ${tools.length} tool${tools.length === 1 ? '' : 's'} without asking?`,
    message: `${tools.length === 1 ? 'It' : 'They'} may change or delete data, and will run without your approval from now on.`,
    detail: destructive ? `${destructive} ${destructive === 1 ? 'is' : 'are'} marked as destructive.` : undefined,
    confirmLabel: 'Allow',
    tone: 'warning',
  })
}

/** Before resetting settings that include instructions written for one chat, which cannot be brought back. */
export function askResetInstructions(settings: string[]): Promise<boolean> {
  const others = settings.length > 1
  return askConfirm({
    title: others ? 'Reset all settings of this chat?' : 'Reset the instructions for this chat?',
    message: 'The instructions you wrote for this chat are replaced by the default ones.',
    detail: others ? `Goes back to the defaults: ${settings.join(', ')}` : undefined,
    confirmLabel: 'Reset',
    tone: 'danger',
    icon: 'lucide:rotate-ccw',
  })
}
