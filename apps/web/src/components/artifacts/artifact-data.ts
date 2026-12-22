import { reactive } from 'vue'
import type { ArtifactDataChange } from '@shared/types'
import { api } from '../../api/client'

/**
 * Saves what artifacts write to localStorage. A sandboxed page cannot reach the
 * server, so its frame passes changes on here. The first change is sent at once;
 * a page that writes all the time sends at most one request per interval.
 */
const INTERVAL_MS = 250
const RETRY_MS = 3000
/** Browsers refuse larger requests that outlive their page. */
const MAX_KEEPALIVE_CHARS = 20_000

interface Saver {
  changes: Map<string, string | null>
  sending: Promise<void> | null
  timer?: ReturnType<typeof setTimeout>
}

const savers = new Map<string, Saver>()

/** Artifacts whose last change could not be saved. */
export const unsavedArtifacts = reactive(new Set<string>())

export function saveArtifactData(id: string, changes: ArtifactDataChange[]): void {
  let saver = savers.get(id)
  if (!saver) savers.set(id, saver = { changes: new Map(), sending: null })
  for (const [key, value] of changes) saver.changes.set(key, value)
  if (!saver.sending && !saver.timer) void send(id, saver)
}

function send(id: string, saver: Saver, keepalive = false): Promise<void> {
  clearTimeout(saver.timer)
  saver.timer = undefined
  const changes = [...saver.changes]
  saver.changes = new Map()
  saver.sending = (async () => {
    let wait = INTERVAL_MS
    try {
      await api.artifacts.saveData(id, changes, keepalive)
      unsavedArtifacts.delete(id)
    } catch (error) {
      const { status } = error as { status?: number }
      // 404: the artifact was deleted. 413: these changes never fit, so do not repeat them.
      if (status !== 404) unsavedArtifacts.add(id)
      if (status !== 404 && status !== 413) {
        saver.changes = new Map([...changes, ...saver.changes])
        wait = RETRY_MS
      }
    }
    saver.sending = null
    saver.timer = setTimeout(() => {
      saver.timer = undefined
      if (saver.changes.size) void send(id, saver)
      else savers.delete(id)
    }, wait)
  })()
  return saver.sending
}

export function hasPendingArtifactData(id: string): boolean {
  const saver = savers.get(id)
  return Boolean(saver && (saver.sending || saver.changes.size))
}

/** Send what is waiting, for example before the page loads again and reads it. Tries once. */
export async function flushArtifactData(id: string): Promise<void> {
  const saver = savers.get(id)
  if (!saver) return
  await saver.sending
  if (saver.changes.size) await send(id, saver)
}

/** Delete everything an artifact saved, including changes still waiting. */
export async function clearArtifactData(id: string): Promise<void> {
  const saver = savers.get(id)
  await saver?.sending
  saver?.changes.clear()
  await api.artifacts.clearData(id)
  unsavedArtifacts.delete(id)
}

window.addEventListener('pagehide', () => {
  for (const [id, saver] of savers) {
    if (!saver.changes.size) continue
    const chars = [...saver.changes].reduce((total, [key, value]) => total + key.length + (value?.length ?? 0), 0)
    void send(id, saver, chars < MAX_KEEPALIVE_CHARS)
  }
})
