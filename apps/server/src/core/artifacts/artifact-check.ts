import type { ArtifactCheckError, ArtifactCheckRequest, ArtifactType } from '@shared/types'
import { nanoid } from 'nanoid'
import { hasConversationClient } from '../../ws.js'

/**
 * Whether an artifact works only shows when it runs, which needs a browser. So
 * an open Cynosure window that follows the chat runs each new version out of
 * sight and reports its errors, and the tool result tells the model.
 */

/** Longer than the window itself waits for a page (see ArtifactChecker.vue). */
export const ARTIFACT_CHECK_TIMEOUT_MS = 8_000
const MAX_ERRORS = 5
const MAX_MESSAGE_CHARS = 1_000
const MAX_DETAIL_LINES = 6

const waiting = new Map<string, (errors: ArtifactCheckError[] | null) => void>()

/** Markdown always renders, and an SVG cannot report anything. */
export function isCheckedArtifactType(type: ArtifactType): boolean {
    return type === 'react' || type === 'html' || type === 'mermaid'
}

interface CheckInput extends Omit<ArtifactCheckRequest, 'checkId'> {
    broadcast: (event: string, data: unknown) => void
    signal?: AbortSignal
}

/** The errors of a version, or null when no window could check it. */
export async function checkArtifact({ broadcast, signal, ...request }: CheckInput): Promise<ArtifactCheckError[] | null> {
    if (!isCheckedArtifactType(request.type) || signal?.aborted || !hasConversationClient(request.conversationId)) return null
    const checkId = nanoid()
    let timer: NodeJS.Timeout | undefined
    let stop: (() => void) | undefined
    try {
        return await new Promise((resolve) => {
            stop = () => resolve(null)
            timer = setTimeout(stop, ARTIFACT_CHECK_TIMEOUT_MS)
            signal?.addEventListener('abort', stop, { once: true })
            waiting.set(checkId, resolve)
            broadcast('artifact:check', { ...request, checkId } satisfies ArtifactCheckRequest)
        })
    } finally {
        clearTimeout(timer)
        if (stop) signal?.removeEventListener('abort', stop)
        waiting.delete(checkId)
    }
}

/** A window reports, with null when it could not check. With several windows open, the first report counts. */
export function reportArtifactCheck(checkId: string, errors: unknown): boolean {
    const resolve = waiting.get(checkId)
    if (!resolve || (errors !== null && !Array.isArray(errors))) return false
    waiting.delete(checkId)
    if (!errors) resolve(null)
    else resolve(errors.slice(0, MAX_ERRORS).map((entry: Partial<ArtifactCheckError> | null) => ({
        message: String(entry?.message ?? 'Unknown error').slice(0, MAX_MESSAGE_CHARS),
        ...(typeof entry?.detail === 'string' && entry.detail ? { detail: entry.detail.slice(0, MAX_MESSAGE_CHARS) } : {}),
    })))
    return true
}

/** What the model is told after a check. */
export function describeArtifactCheck(errors: ArtifactCheckError[] | null): string {
    if (!errors) return ''
    if (!errors.length) return '\nIt was opened once and reported no errors.'
    const lines = errors.map(({ message, detail }) => {
        const stack = detail?.split('\n').map((line) => line.trim()).filter((line) => line && !message.includes(line)).slice(0, MAX_DETAIL_LINES) ?? []
        return [`- ${message}`, ...stack.map((line) => `    ${line}`)].join('\n')
    })
    return `\nThe version is saved, but it reported errors when it was opened:\n${lines.join('\n')}\n`
        + 'Fix them with artifact_update, unless the cause is outside the artifact, such as a missing internet connection.'
}
