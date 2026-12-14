import type { FastifyInstance } from 'fastify'
import type { LibraryEntry, LibraryKind } from '@shared/types'
import { getAgent } from '../core/agents/agent-store.js'
import { isArtifactType, listArtifacts } from '../core/artifacts/artifact-store.js'
import { listGeneratedMedia } from '../core/media/generated-media.js'
import { getDb } from '../db/database.js'

const KINDS: readonly LibraryKind[] = ['all', 'artifact', 'image', 'video', 'audio', 'file']

function clampInteger(value: string | undefined, fallback: number, min: number, max: number): number {
    const parsed = Number.parseInt(value ?? '', 10)
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback
}

function listMediaEntries(kind: LibraryKind, projectId: string | undefined, search: string | undefined): LibraryEntry[] {
    const needle = search?.trim().toLowerCase()
    const seen = new Set<string>()
    const entries: LibraryEntry[] = []
    for (const source of listGeneratedMedia(getDb())) {
        if (projectId && source.projectId !== projectId) continue
        const agentName = source.agentId ? getAgent(source.agentId)?.name ?? null : null
        for (const [index, media] of source.mediaItems.entries()) {
            if (kind !== 'all' && media.kind !== kind) continue
            // A forked chat repeats the media of the chat it came from.
            if (seen.has(media.href)) continue
            seen.add(media.href)
            if (needle && ![media.label, media.ext, media.kind, source.conversationTitle, agentName]
                .some((text) => text?.toLowerCase().includes(needle))) continue
            entries.push({
                source: 'media',
                id: `${source.messageId}:${index}`,
                media,
                agentName,
                conversationId: source.conversationId,
                conversationTitle: source.conversationTitle,
                updatedAt: source.createdAt,
            })
        }
    }
    return entries
}

/** The Library page: artifacts and the files made in chats, in one list, newest first. */
export async function registerLibraryRoutes(app: FastifyInstance): Promise<void> {
    app.get<{ Querystring: { kind?: string; artifactType?: string; projectId?: string; search?: string; limit?: string; offset?: string } }>(
        '/',
        async (req): Promise<{ items: LibraryEntry[]; total: number }> => {
            const { artifactType, search } = req.query
            const kind = KINDS.find((candidate) => candidate === req.query.kind) ?? 'all'
            const projectId = req.query.projectId || undefined
            const limit = clampInteger(req.query.limit, 60, 1, 200)
            const offset = clampInteger(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER)

            const media = kind === 'artifact' ? [] : listMediaEntries(kind, projectId, search)
            // Any page of the merged list can only hold artifacts from the first offset + limit.
            const artifacts = kind === 'all' || kind === 'artifact'
                ? listArtifacts({ projectId, search, type: isArtifactType(artifactType) ? artifactType : undefined, limit: offset + limit })
                : { items: [], total: 0 }
            const entries: LibraryEntry[] = artifacts.items.map((artifact) => ({
                source: 'artifact',
                id: artifact.id,
                artifact,
                conversationId: artifact.conversationId,
                conversationTitle: artifact.conversationTitle,
                updatedAt: artifact.updatedAt,
            }))
            return {
                items: [...entries, ...media].sort((a, b) => b.updatedAt - a.updatedAt).slice(offset, offset + limit),
                total: artifacts.total + media.length,
            }
        },
    )
}
