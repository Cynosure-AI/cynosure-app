import type { ArtifactToolResultRef, ArtifactType, ArtifactVersionContent } from '@shared/types'
import type { ToolDefinition, ToolResult } from '../gateway/providers/base.provider.js'
import { applyFileEdits, compactDiff } from '../tools/builtin/file-text.js'
import { getProjectForConversation } from '../projects/project-store.js'
import { checkArtifact, describeArtifactCheck } from './artifact-check.js'
import {
    ARTIFACT_TYPES,
    MAX_ARTIFACT_BYTES,
    MAX_ARTIFACT_TITLE_CHARS,
    addArtifactVersion,
    createArtifact,
    getArtifactVersion,
    isArtifactType,
} from './artifact-store.js'
import { ARTIFACT_CDN_ORIGINS, ArtifactValidationError, REACT_IMPORTABLE_PACKAGES, validateArtifactContent } from './artifact-render.js'

export const ARTIFACT_TOOL_NAMES = ['artifact_create', 'artifact_update', 'artifact_rewrite', 'artifact_read'] as const

export function isArtifactToolName(name: string): boolean {
    return (ARTIFACT_TOOL_NAMES as readonly string[]).includes(name)
}

/** Added to the system prompt when the artifact tools are offered. */
export const ARTIFACTS_PROMPT = [
    'You can build artifacts: standalone pages shown in a panel beside the chat, which the user can open again, download and share. Use artifact_create for substantial, self-contained output the user will use or keep: interactive tools (calculators, converters, games, small apps), data visualizations and dashboards, diagrams, and reports or documents longer than a few paragraphs. Answer in chat instead for short answers, explanations and code the user will paste into their own project.',
    'Types: "react" (one component file, default export, Tailwind classes available; preferred for interactive tools), "html" (a complete document with inline CSS/JS), "svg", "mermaid" (diagram source) and "markdown" (reports and documents).',
    `React artifacts may import only: ${REACT_IMPORTABLE_PACKAGES.join(', ')} (subpaths such as lodash/debounce work). Scripts and styles may load only from ${ARTIFACT_CDN_ORIGINS.join(', ')}, and images from any https URL; every other request (fetch, APIs, other hosts) is blocked, so embed the data you need. The page runs in a sandbox without access to Cynosure or the user's files. localStorage is saved per artifact and shared by all its versions (up to about 1 MB), so use it to keep what the user enters, and keep reading data that earlier versions stored; sessionStorage is cleared on reload.`,
    'To change an artifact, prefer artifact_update with small exact edits; use artifact_rewrite for large changes. Each change makes a new version the user can switch between. Use artifact_read when you need the current source; the user can edit it by hand, so read it before rewriting an artifact you made earlier. After creating or changing one, say briefly what it does rather than repeating its content. If the result reports errors from opening the page, fix them before you answer.',
].join('\n')

export interface ArtifactToolContext {
    conversationId: string
    /** Asks open windows to check new versions; without it they are not checked. */
    broadcast?: (event: string, data: unknown) => void
}

function ref(version: ArtifactVersionContent): ArtifactToolResultRef {
    return { id: version.artifactId, version: version.version, title: version.title, type: version.type }
}

function failure(message: string): ToolResult {
    return { success: false, output: message, error: message }
}

function success(output: string, version: ArtifactVersionContent): ToolResult {
    return { success: true, output, structuredContent: { artifact: ref(version) } }
}

/** Why this content cannot be saved, or null when it can. */
export function checkContent(type: ArtifactType, content: unknown): string | null {
    if (typeof content !== 'string' || !content.trim()) return 'content is required.'
    if (Buffer.byteLength(content, 'utf8') > MAX_ARTIFACT_BYTES) return `content is over ${MAX_ARTIFACT_BYTES / 1024} KB; keep artifacts smaller.`
    try {
        validateArtifactContent(type, content)
    } catch (error) {
        if (error instanceof ArtifactValidationError) return error.message
        throw error
    }
    return null
}

/** Edit-conflict messages name the file tools; point the model at artifact_read instead. */
function artifactEditMessage(message: string): string {
    return message
        .replace(/ Use file_write to create a file\./, ' Use artifact_rewrite to replace everything.')
        .replace(/re-read that range with file_read offset and limit/, 'read the source with artifact_read')
        .replace(/Locate the code with file_grep or re-read the file with file_read/, 'Read the source with artifact_read')
        .replace(/without line-number prefixes/, 'exactly as it appears')
}

const idSchema = { type: 'string', description: 'Artifact id returned by artifact_create.' }

export function makeArtifactTools(ctx: ArtifactToolContext): ToolDefinition[] {
    const projectId = () => ctx.conversationId ? getProjectForConversation(ctx.conversationId)?.id ?? null : null
    /** The result for a new version, with the errors it reports when a window opens it. */
    const checked = async (output: string, version: ArtifactVersionContent, signal?: AbortSignal): Promise<ToolResult> => {
        const errors = ctx.broadcast ? await checkArtifact({
            artifactId: version.artifactId, version: version.version, type: version.type,
            conversationId: ctx.conversationId, broadcast: ctx.broadcast, signal,
        }) : null
        return success(output + describeArtifactCheck(errors), version)
    }
    const annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }

    return [
        {
            name: 'artifact_create',
            title: 'Create artifact',
            description: 'Create an artifact: an interactive page, visualization, diagram or document shown in a panel beside the chat. Returns its id for later changes.',
            timeout: 15_000,
            execution: { readOnly: false },
            annotations,
            parameters: {
                type: 'object',
                additionalProperties: false,
                required: ['title', 'type', 'content'],
                properties: {
                    title: { type: 'string', minLength: 1, maxLength: MAX_ARTIFACT_TITLE_CHARS, description: 'Short name shown to the user, e.g. "Mortgage calculator".' },
                    type: { type: 'string', enum: [...ARTIFACT_TYPES] },
                    content: { type: 'string', description: 'Complete source: a React component module, an HTML document, an <svg> element, Mermaid source or Markdown.' },
                },
            },
            execute: async (params, signal) => {
                const { title, type, content } = params as { title?: unknown; type?: unknown; content?: unknown }
                if (typeof title !== 'string' || !title.trim()) return failure('title is required.')
                if (!isArtifactType(type)) return failure(`type must be one of ${ARTIFACT_TYPES.join(', ')}.`)
                const problem = checkContent(type, content)
                if (problem) return failure(problem)
                const created = createArtifact({ title, type, content: content as string, conversationId: ctx.conversationId || null, projectId: projectId() })
                return checked(`Created artifact "${created.title}" (id ${created.artifactId}, ${type}, version 1). It is open beside the chat.`, created, signal)
            },
        },
        {
            name: 'artifact_update',
            title: 'Update artifact',
            description: 'Change an artifact with exact text replacements, saving a new version. Each oldText must match one place in the current source (use replaceAll for every match).',
            timeout: 15_000,
            execution: { readOnly: false },
            annotations,
            parameters: {
                type: 'object',
                additionalProperties: false,
                required: ['id', 'edits'],
                properties: {
                    id: idSchema,
                    edits: {
                        type: 'array',
                        minItems: 1,
                        items: {
                            type: 'object',
                            additionalProperties: false,
                            required: ['oldText', 'newText'],
                            properties: {
                                oldText: { type: 'string', minLength: 1 },
                                newText: { type: 'string' },
                                replaceAll: { type: 'boolean' },
                            },
                        },
                    },
                    title: { type: 'string', minLength: 1, maxLength: MAX_ARTIFACT_TITLE_CHARS, description: 'New title, when it should change.' },
                },
            },
            execute: async (params, signal) => {
                const { id, edits, title } = params as { id: string; edits: { oldText: string; newText: string; replaceAll?: boolean }[]; title?: string }
                const current = getArtifactVersion(id)
                if (!current) return failure(`Artifact ${id} was not found.`)
                const applied = applyFileEdits(current.content, edits)
                if (applied.status === 'conflict') return failure(`Edit ${applied.editIndex + 1}: ${artifactEditMessage(applied.message)}`)
                const problem = checkContent(current.type, applied.content)
                if (problem) return failure(`The edited artifact would not work, so nothing was saved: ${problem}`)
                const saved = addArtifactVersion(id, { content: applied.content, title })
                if (!saved) return failure(`Artifact ${id} was not found.`)
                const diff = compactDiff(`${saved.title}`, current.content, applied.content)
                return checked(`Updated artifact "${saved.title}" to version ${saved.version}.\n${diff}`, saved, signal)
            },
        },
        {
            name: 'artifact_rewrite',
            title: 'Rewrite artifact',
            description: 'Replace an artifact\'s whole source, saving a new version. Use for large changes; prefer artifact_update for small ones.',
            timeout: 15_000,
            execution: { readOnly: false },
            annotations,
            parameters: {
                type: 'object',
                additionalProperties: false,
                required: ['id', 'content'],
                properties: {
                    id: idSchema,
                    content: { type: 'string', description: 'The complete new source, same type as before.' },
                    title: { type: 'string', minLength: 1, maxLength: MAX_ARTIFACT_TITLE_CHARS, description: 'New title, when it should change.' },
                },
            },
            execute: async (params, signal) => {
                const { id, content, title } = params as { id: string; content?: unknown; title?: string }
                const current = getArtifactVersion(id)
                if (!current) return failure(`Artifact ${id} was not found.`)
                const problem = checkContent(current.type, content)
                if (problem) return failure(problem)
                const saved = addArtifactVersion(id, { content: content as string, title })
                if (!saved) return failure(`Artifact ${id} was not found.`)
                return checked(`Rewrote artifact "${saved.title}" as version ${saved.version}.`, saved, signal)
            },
        },
        {
            name: 'artifact_read',
            title: 'Read artifact',
            description: 'Read an artifact\'s source: the current version, or an earlier one.',
            timeout: 5_000,
            execution: { readOnly: true },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            parameters: {
                type: 'object',
                additionalProperties: false,
                required: ['id'],
                properties: {
                    id: idSchema,
                    version: { type: 'integer', minimum: 1 },
                },
            },
            execute: async (params) => {
                const { id, version } = params as { id: string; version?: number }
                const found = getArtifactVersion(id, version)
                if (!found) return failure(version ? `Artifact ${id} has no version ${version}.` : `Artifact ${id} was not found.`)
                return { success: true, output: `Artifact "${found.title}" (${found.type}, version ${found.version}):\n${found.content}` }
            },
        },
    ]
}
