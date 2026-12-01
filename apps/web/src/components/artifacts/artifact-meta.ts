import type { ArtifactToolResultRef, ArtifactType } from '@shared/types'

export const ARTIFACT_TYPE_META: Record<ArtifactType, { label: string; icon: string; codeLanguage: string }> = {
  react: { label: 'App', icon: 'lucide:app-window', codeLanguage: 'javascript' },
  html: { label: 'Page', icon: 'lucide:panels-top-left', codeLanguage: 'html' },
  svg: { label: 'Graphic', icon: 'lucide:shapes', codeLanguage: 'xml' },
  mermaid: { label: 'Diagram', icon: 'lucide:workflow', codeLanguage: 'text' },
  markdown: { label: 'Document', icon: 'lucide:file-text', codeLanguage: 'markdown' },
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
