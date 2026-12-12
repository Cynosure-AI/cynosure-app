import type { ArtifactToolResultRef, ArtifactType } from '@shared/types'

export interface ArtifactTypeMeta {
  label: string
  /** Plural for filters and headings. */
  plural: string
  icon: string
  codeLanguage: string
  /** Hue that marks the type in the gallery; used tinted, so it reads on light and dark themes. */
  color: string
  /** Composer text that asks for a new artifact of this type; the user finishes the sentence. */
  starter: string
}

export const ARTIFACT_TYPE_META: Record<ArtifactType, ArtifactTypeMeta> = {
  markdown: { label: 'Document', plural: 'Documents', icon: 'lucide:file-text', codeLanguage: 'markdown', color: '#3b82f6', starter: 'Write a document artifact about ' },
  html: { label: 'Page', plural: 'Pages', icon: 'lucide:panels-top-left', codeLanguage: 'html', color: '#f97316', starter: 'Build a web page artifact for ' },
  react: { label: 'App', plural: 'Apps', icon: 'lucide:app-window', codeLanguage: 'javascript', color: '#8b5cf6', starter: 'Build an interactive app artifact that ' },
  mermaid: { label: 'Diagram', plural: 'Diagrams', icon: 'lucide:workflow', codeLanguage: 'text', color: '#10b981', starter: 'Draw a diagram artifact of ' },
  svg: { label: 'Graphic', plural: 'Graphics', icon: 'lucide:shapes', codeLanguage: 'xml', color: '#ec4899', starter: 'Draw an SVG graphic artifact of ' },
}

/**
 * Composer text that asks a new chat to change an existing artifact; the user
 * finishes it. `olderVersion` is set when that should start from a version
 * other than the latest, which is the one artifact_update edits.
 */
export function artifactEditDraft(artifact: { id: string; title: string }, olderVersion?: number | null): string {
  const source = olderVersion
    ? `Start from version ${olderVersion}, not the latest: read that version, then save the result with artifact_rewrite.`
    : 'Read its current source first.'
  return `Update the existing artifact "${artifact.title}" (id ${artifact.id}). ${source}\n\nChange: `
}

/** Types shown in the sandboxed frame; the rest render natively with the app's own Markdown and Mermaid. */
export function rendersInFrame(type: ArtifactType): boolean {
  return type === 'html' || type === 'react' || type === 'svg'
}

const ARTIFACT_TOOL = /(?:^|__)artifact_(create|update|rewrite|read)$/

/** The artifact tool a call or result names, allowing for namespaced tool names. */
export function artifactToolAction(name: string | undefined): 'create' | 'update' | 'rewrite' | 'read' | null {
  const match = name?.match(ARTIFACT_TOOL)
  return match ? match[1] as 'create' | 'update' | 'rewrite' | 'read' : null
}

export function artifactRefFromStructured(value: unknown): ArtifactToolResultRef | null {
  const artifact = value && typeof value === 'object' ? (value as { artifact?: unknown }).artifact : undefined
  if (!artifact || typeof artifact !== 'object') return null
  const { id, version, title, type } = artifact as Record<string, unknown>
  if (typeof id !== 'string' || typeof version !== 'number' || typeof title !== 'string' || typeof type !== 'string') return null
  if (!(type in ARTIFACT_TYPE_META)) return null
  return { id, version, title, type: type as ArtifactType }
}

/** The title in a call's arguments, also while they are still streaming in. */
export function titleFromArguments(args: string | undefined): string | null {
  if (!args) return null
  try {
    const parsed = JSON.parse(args) as { title?: unknown }
    if (typeof parsed.title === 'string' && parsed.title.trim()) return parsed.title.trim()
  } catch {
    const match = args.match(/"title"\s*:\s*"((?:[^"\\]|\\.)*)"/)
    if (match) {
      try { return (JSON.parse(`"${match[1]}"`) as string).trim() || null } catch { return null }
    }
  }
  return null
}

/** Fence for showing source as a code block; longer than any backtick run inside it. */
export function codeFence(source: string, language: string): string {
  const longest = Math.max(2, ...(source.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}${language}\n${source}\n${fence}`
}
