/**
 * The user's side of a turn, shared by the chat route, messaging channels and
 * scheduled runs: store inline media, build what the model sees, and save the
 * message.
 */
import type Database from 'better-sqlite3'
import { nanoid } from 'nanoid'
import type { ContentPart } from '../gateway/providers/base.provider.js'
import { mediaAttachmentLabel } from '../media/attachment-export.js'
import { persistMessageFileAttachments } from '../media/attachment-store.js'
import type { FileAttachment } from '../media/file-attachments.js'
import { materializeAudioFiles, materializeImageFiles, toFileUrl } from '../media/media-files.js'
import { formatFileAttachmentForModel } from '../tools/session-content.js'
import { messageContentJson, messageToTranscriptItem, publishChatEvent } from './transcript.js'

type BroadcastFn = (event: string, data: unknown) => void

/**
 * Store images or audio sent inline as conversation media files, returning
 * their file URLs. If storing fails the data URLs are kept, so the message
 * still shows them.
 */
export async function storeInputMedia(
  kind: 'image' | 'audio',
  dataUrls: string[] | undefined,
  conversationId: string,
  signal?: AbortSignal,
): Promise<string[]> {
  if (!dataUrls?.length) return []
  try {
    const files = kind === 'image'
      ? await materializeImageFiles(dataUrls, conversationId)
      : await materializeAudioFiles(dataUrls, conversationId)
    signal?.throwIfAborted()
    return files.map((file) => file.url)
  } catch (err) {
    if (signal?.aborted) throw err
    console.warn(`[chat] Failed to store input ${kind}, keeping the inline data:`, err)
    return dataUrls
  }
}

export interface UserTurnContentInput {
  text: string
  /** Inline data URLs sent to the model, each with the stored URL that names it as an attachment. */
  images?: { dataUrl: string; storedUrl?: string }[]
  audio?: { dataUrl: string; storedUrl?: string }[]
  files?: FileAttachment[]
  /** How much of an attached file's text goes inline. */
  inlineTextLimit?: number
}

/**
 * The user's message as the model sees it: the text, the attached files'
 * text, then each image and audio clip with the label that lets tools
 * export it. Plain text when nothing is attached.
 */
export function userTurnContent(input: UserTurnContentInput): string | ContentPart[] {
  const { text, images = [], audio = [], files = [] } = input
  if (!images.length && !audio.length && !files.length) return text
  const parts: ContentPart[] = [{ type: 'text', text }]
  for (const file of files) {
    const fileText = formatFileAttachmentForModel(file, input.inlineTextLimit ?? Number.POSITIVE_INFINITY)
    if (fileText !== null) parts.push({ type: 'text', text: fileText })
  }
  for (const image of images) {
    const label = image.storedUrl && mediaAttachmentLabel('image', image.storedUrl)
    if (label) parts.push({ type: 'text', text: label })
    parts.push({ type: 'image_url', image_url: { url: image.dataUrl } })
  }
  for (const clip of audio) {
    const label = clip.storedUrl && mediaAttachmentLabel('audio', clip.storedUrl)
    if (label) parts.push({ type: 'text', text: label })
    parts.push({ type: 'audio_url', audio_url: { url: clip.dataUrl } })
  }
  return parts
}

export interface UserTurnInput {
  conversationId: string
  /** A client-provided ID keeps retries and edits stable; one is generated otherwise. */
  id?: string
  content: string
  /** Stored image and audio URLs. */
  images?: string[]
  audio?: string[]
  files?: FileAttachment[]
  createdAt?: number
  /** The execution the message starts, when known. */
  executionId?: string
  /** Save the selection before the Dream event trigger runs, even if planning later fails. */
  memoryFolderIds?: string[]
  /** More writes that must commit together with the message. */
  alsoInTransaction?: (messageId: string) => void
}

/** Save the user's message and publish it, so every open client shows it. */
export function persistUserTurn(db: Database.Database, broadcast: BroadcastFn, input: UserTurnInput): { id: string; createdAt: number } {
  const id = input.id ?? nanoid()
  const createdAt = input.createdAt ?? Date.now()
  const { conversationId, content, files = [] } = input
  const images = input.images?.length ? input.images : undefined
  const audio = input.audio?.length ? input.audio : undefined
  db.transaction(() => {
    if (input.memoryFolderIds !== undefined) {
      db.prepare(`UPDATE conversations SET execution_config_json = json_set(
        CASE WHEN json_valid(execution_config_json) THEN execution_config_json ELSE '{}' END,
        '$.memoryFolderIds', json(?)) WHERE id = ?`).run(JSON.stringify(input.memoryFolderIds), conversationId)
    }
    db.prepare('INSERT INTO messages (id, conversation_id, role, content, content_blocks_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, conversationId, 'user', content, messageContentJson({ id, content, imageDataUrls: images, audioDataUrls: audio }), createdAt)
    if (files.length) persistMessageFileAttachments(db, id, conversationId, files, createdAt)
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(createdAt, conversationId)
    input.alsoInTransaction?.(id)
  })()
  publishChatEvent(broadcast, { conversationId, executionId: input.executionId ?? 'external', payload: {
    type: 'transcript-item', item: messageToTranscriptItem({
      id, role: 'user', content, imageDataUrls: images, audioDataUrls: audio,
      fileAttachments: files.length
        ? files.map((file) => ({ id: file.id, name: file.name, href: toFileUrl(file.originalPath, file.name) }))
        : undefined,
      createdAt,
    }, input.executionId),
  } })
  return { id, createdAt }
}
