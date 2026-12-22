import type { ArtifactDataChange } from '@shared/types'

/**
 * What pages run in; never allow-same-origin, so model-written code cannot
 * reach the app, its storage, the Electron bridge or the API with our origin.
 */
export const ARTIFACT_SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads'

/** What the bootstrap script of an artifact page reports (see artifact-render.ts on the server). */
export type ArtifactFrameMessage =
  | { type: 'ready' }
  | { type: 'error'; message: string; detail: string; logged: boolean }
  | { type: 'storage'; changes: ArtifactDataChange[] }

/** Errors often carry their stack in the text: the first line is the message, the rest detail. */
export function splitErrorText(text: string, detail = ''): { message: string; detail: string } {
  const [first, ...rest] = text.split('\n')
  return { message: first.slice(0, 2000), detail: (detail || rest.join('\n')).slice(0, 4000) }
}

function isDataChange(value: unknown): value is ArtifactDataChange {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && (value[1] === null || typeof value[1] === 'string')
}

/** A message from our own frame; anything any other window sends is ignored. */
export function readFrameMessage(event: MessageEvent, frame: HTMLIFrameElement | null): ArtifactFrameMessage | null {
  if (!frame || event.source !== frame.contentWindow) return null
  const data = event.data as { source?: unknown; type?: unknown; message?: unknown; detail?: unknown; changes?: unknown } | null
  if (!data || typeof data !== 'object' || data.source !== 'cynosure-artifact') return null
  if (data.type === 'ready') return { type: 'ready' }
  if (data.type === 'error' || data.type === 'console-error') {
    return { type: 'error', logged: data.type === 'console-error', ...splitErrorText(String(data.message ?? 'Unknown error'), String(data.detail ?? '')) }
  }
  if (data.type === 'storage' && Array.isArray(data.changes)) return { type: 'storage', changes: data.changes.filter(isDataChange) }
  return null
}
