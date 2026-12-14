import type { ArtifactType, LibraryEntry, LibraryKind, MediaItem } from '@shared/types'
import type { ConversationUpload } from '../../api/types'
import { ARTIFACT_TYPE_META } from '../artifacts/artifact-meta'
import { formatBytes } from '../../utils/format-bytes'
import { documentTypeStyle } from '../../utils/document-types'
import { formatRelativeTime } from '../../utils/project-format'

export interface LibrarySection {
  /** The URL part after /library; empty for the first tab. */
  id: '' | 'artifacts' | 'images' | 'videos' | 'audio' | 'files' | 'uploads'
  /** What the server is asked for; uploads have their own list. */
  kind: LibraryKind | null
  label: string
  icon: string
  description: string
  empty: string
}

export const LIBRARY_SECTIONS: LibrarySection[] = [
  { id: '', kind: 'all', label: 'All', icon: 'lucide:shapes', description: 'Everything made in your chats.', empty: 'Artifacts, images, videos, audio and documents made in your chats appear here.' },
  { id: 'artifacts', kind: 'artifact', label: 'Artifacts', icon: 'lucide:app-window', description: 'Apps, pages, diagrams and documents built in your chats.', empty: 'Pick a type above, or ask for something like “build a unit converter” in any chat.' },
  { id: 'images', kind: 'image', label: 'Images', icon: 'lucide:image', description: 'Images generated in your chats.', empty: 'Images generated in your chats appear here.' },
  { id: 'videos', kind: 'video', label: 'Videos', icon: 'lucide:film', description: 'Videos generated in your chats.', empty: 'Videos generated in your chats appear here.' },
  { id: 'audio', kind: 'audio', label: 'Audio', icon: 'lucide:audio-lines', description: 'Audio generated in your chats.', empty: 'Audio generated in your chats appears here.' },
  { id: 'files', kind: 'file', label: 'Files', icon: 'lucide:file-text', description: 'PDFs, spreadsheets and other files made in your chats.', empty: 'PDFs, spreadsheets and other files made in your chats appear here.' },
  { id: 'uploads', kind: null, label: 'Uploads', icon: 'lucide:paperclip', description: 'Documents you attached to your chats.', empty: 'Documents attached to chat messages appear here and can be reused.' },
]

/** One card of the Library, whatever it was made from. */
export interface LibraryCard {
  key: string
  title: string
  /** Short facts under the title. */
  meta: string
  icon: string
  /** Hue of an artifact's type. */
  color?: string
  updatedAt: number
  conversationId: string | null
  conversationTitle: string | null
  artifact?: { id: string; version: number; type: ArtifactType }
  media?: MediaItem
  agentName?: string | null
  status?: ConversationUpload['status']
  error?: string
}

const MEDIA_LABEL: Record<MediaItem['kind'], string> = { image: 'Image', video: 'Video', audio: 'Audio', file: 'File' }
const MEDIA_ICON: Record<MediaItem['kind'], string> = { image: 'lucide:image', video: 'lucide:film', audio: 'lucide:audio-lines', file: 'lucide:file-text' }

/** Stored media is named after its time and a random id, which tells nobody what it shows. */
function isGeneratedName(label: string): boolean {
  return /^\d{13}-/.test(label) || /^Generated (?:image|video|audio)\b/.test(label)
}

function joinMeta(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' · ')
}

export function cardFromEntry(entry: LibraryEntry): LibraryCard {
  const { conversationId, conversationTitle, updatedAt } = entry
  if (entry.source === 'artifact') {
    const { id, title, type, currentVersion } = entry.artifact
    const meta = ARTIFACT_TYPE_META[type]
    return {
      key: `artifact:${id}`,
      title,
      meta: joinMeta(meta.label, formatRelativeTime(updatedAt), currentVersion > 1 && `v${currentVersion}`),
      icon: meta.icon,
      color: meta.color,
      updatedAt,
      conversationId,
      conversationTitle,
      artifact: { id, version: currentVersion, type },
    }
  }
  const { media, agentName } = entry
  const kind = media.kind === 'file' ? media.ext.toUpperCase() || MEDIA_LABEL.file : MEDIA_LABEL[media.kind]
  return {
    key: `media:${entry.id}`,
    title: isGeneratedName(media.label) ? conversationTitle || kind : media.label,
    meta: joinMeta(kind, formatRelativeTime(updatedAt), agentName),
    icon: media.kind === 'file' ? documentTypeStyle(media.ext).icon : MEDIA_ICON[media.kind],
    updatedAt,
    conversationId,
    conversationTitle,
    media,
    agentName,
  }
}

export function cardFromUpload(upload: ConversationUpload): LibraryCard {
  return {
    key: `upload:${upload.id}`,
    title: upload.name,
    meta: joinMeta(upload.ext.toUpperCase(), formatRelativeTime(upload.createdAt), formatBytes(upload.sizeBytes)),
    icon: documentTypeStyle(upload.ext).icon,
    updatedAt: upload.createdAt,
    conversationId: upload.conversationId,
    conversationTitle: upload.conversationTitle,
    media: { href: upload.href, label: upload.name, kind: 'file', ext: upload.ext },
    agentName: upload.agentName,
    status: upload.status,
    error: upload.error,
  }
}
