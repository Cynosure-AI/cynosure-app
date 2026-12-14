export type DocumentPreviewShape = 'lines' | 'table' | 'slide' | 'code' | 'archive'

export interface DocumentTypeStyle {
  /** Short family name shown under the icon, e.g. "Word". */
  name: string
  icon: string
  /** Which stylized page content the card sketches. */
  shape: DocumentPreviewShape
  /** Icon and label color. */
  text: string
  /** Soft background behind the page. */
  tint: string
  /** Solid fill for the icon badge and page accents. */
  fill: string
}

// Class strings are written out in full so Tailwind's scanner picks them up.
const PDF: DocumentTypeStyle = {
  name: 'PDF',
  icon: 'mdi:file-pdf-box',
  shape: 'lines',
  text: 'text-hue-red',
  tint: 'bg-hue-red/10',
  fill: 'bg-rose-500',
}

const WORD: DocumentTypeStyle = {
  name: 'Word',
  icon: 'mdi:file-word',
  shape: 'lines',
  text: 'text-hue-blue',
  tint: 'bg-hue-blue/10',
  fill: 'bg-blue-500',
}

const SPREADSHEET: DocumentTypeStyle = {
  name: 'Spreadsheet',
  icon: 'mdi:file-excel',
  shape: 'table',
  text: 'text-hue-green',
  tint: 'bg-hue-green/10',
  fill: 'bg-emerald-500',
}

const DELIMITED: DocumentTypeStyle = {
  ...SPREADSHEET,
  name: 'Table',
  icon: 'mdi:file-delimited',
  text: 'text-hue-teal',
  tint: 'bg-hue-teal/10',
  fill: 'bg-teal-500',
}

const PRESENTATION: DocumentTypeStyle = {
  name: 'Slides',
  icon: 'mdi:file-powerpoint',
  shape: 'slide',
  text: 'text-hue-orange',
  tint: 'bg-hue-orange/10',
  fill: 'bg-orange-500',
}

const MARKDOWN: DocumentTypeStyle = {
  name: 'Markdown',
  icon: 'mdi:language-markdown',
  shape: 'lines',
  text: 'text-hue-violet',
  tint: 'bg-hue-violet/10',
  fill: 'bg-violet-500',
}

const PLAIN_TEXT: DocumentTypeStyle = {
  name: 'Text',
  icon: 'mdi:file-document-outline',
  shape: 'lines',
  text: 'text-hue-gray',
  tint: 'bg-hue-gray/10',
  fill: 'bg-slate-500',
}

const JSON_DATA: DocumentTypeStyle = {
  name: 'JSON',
  icon: 'mdi:code-json',
  shape: 'code',
  text: 'text-hue-amber',
  tint: 'bg-hue-amber/10',
  fill: 'bg-amber-500',
}

const ARCHIVE: DocumentTypeStyle = {
  name: 'Archive',
  icon: 'mdi:folder-zip',
  shape: 'archive',
  text: 'text-hue-yellow',
  tint: 'bg-hue-yellow/10',
  fill: 'bg-yellow-500',
}

const VIDEO: DocumentTypeStyle = {
  name: 'Video',
  icon: 'lucide:film',
  shape: 'lines',
  text: 'text-hue-pink',
  tint: 'bg-hue-pink/10',
  fill: 'bg-fuchsia-500',
}

const AUDIO: DocumentTypeStyle = {
  name: 'Audio',
  icon: 'lucide:audio-lines',
  shape: 'lines',
  text: 'text-hue-cyan',
  tint: 'bg-hue-cyan/10',
  fill: 'bg-cyan-500',
}

const IMAGE: DocumentTypeStyle = {
  name: 'Image',
  icon: 'lucide:image',
  shape: 'lines',
  text: 'text-hue-sky',
  tint: 'bg-hue-sky/10',
  fill: 'bg-sky-500',
}

const GENERIC: DocumentTypeStyle = {
  name: 'Document',
  icon: 'lucide:file-text',
  shape: 'lines',
  text: 'text-ink-secondary',
  tint: 'bg-theme-800/40',
  fill: 'bg-theme-500',
}

const STYLES_BY_EXTENSION: Record<string, DocumentTypeStyle> = {
  pdf: PDF,
  doc: WORD,
  docx: WORD,
  odt: WORD,
  rtf: WORD,
  xls: SPREADSHEET,
  xlsx: SPREADSHEET,
  ods: SPREADSHEET,
  csv: DELIMITED,
  tsv: DELIMITED,
  ppt: PRESENTATION,
  pptx: PRESENTATION,
  odp: PRESENTATION,
  md: MARKDOWN,
  txt: PLAIN_TEXT,
  json: JSON_DATA,
  zip: ARCHIVE,
  tar: ARCHIVE,
  gz: ARCHIVE,
  tgz: ARCHIVE,
  '7z': ARCHIVE,
  rar: ARCHIVE,
  mp4: VIDEO,
  webm: VIDEO,
  mov: VIDEO,
  mp3: AUDIO,
  wav: AUDIO,
  ogg: AUDIO,
  flac: AUDIO,
  m4a: AUDIO,
  aac: AUDIO,
  png: IMAGE,
  jpg: IMAGE,
  jpeg: IMAGE,
  gif: IMAGE,
  webp: IMAGE,
  bmp: IMAGE,
  avif: IMAGE,
}

const MEDIA_KIND_BY_STYLE = new Map<DocumentTypeStyle, 'image' | 'video' | 'audio'>([
  [IMAGE, 'image'],
  [VIDEO, 'video'],
  [AUDIO, 'audio'],
])

/** Whether a file is media the preview plays or shows, or a document. */
export function mediaKindForExtension(ext: string | null | undefined): 'file' | 'image' | 'video' | 'audio' {
  return MEDIA_KIND_BY_STYLE.get(documentTypeStyle(ext)) ?? 'file'
}

export function normalizeExtension(ext: string | null | undefined): string {
  return (ext || '').replace(/^\./, '').toLowerCase()
}

export function documentTypeStyle(ext: string | null | undefined): DocumentTypeStyle {
  return STYLES_BY_EXTENSION[normalizeExtension(ext)] ?? GENERIC
}

const THUMBNAIL_EXTENSIONS = new Set(['pdf'])

/** Server-rendered first-page thumbnail, for files served through `/api/files`. */
export function documentThumbnailHref(href: string, ext: string | null | undefined): string | null {
  if (!THUMBNAIL_EXTENSIONS.has(normalizeExtension(ext))) return null
  const [route, query] = href.split('?', 2)
  if (route !== '/api/files' || !query) return null
  const path = new URLSearchParams(query).get('path')
  return path ? `/api/files/thumbnail?path=${encodeURIComponent(path)}` : null
}
