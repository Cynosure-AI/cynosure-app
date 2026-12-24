import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ArtifactDataChange } from '@shared/types'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { reportArtifactCheck } from '../core/artifacts/artifact-check.js'
import { getArtifactRuntime } from '../core/artifacts/artifact-runtime.js'
import {
    addArtifactVersion,
    clearArtifactData,
    deleteArtifact,
    getArtifact,
    getArtifactData,
    getArtifactVersion,
    isArtifactType,
    listArtifacts,
    renameArtifact,
    saveArtifactData,
} from '../core/artifacts/artifact-store.js'
import {
    ArtifactValidationError,
    artifactContentSecurityPolicy,
    artifactExport,
    renderArtifactDocument,
    renderArtifactError,
} from '../core/artifacts/artifact-render.js'
import { checkContent } from '../core/artifacts/artifact-tools.js'

function parseVersion(value: string): number | null {
    const version = Number(value)
    return Number.isInteger(version) && version > 0 ? version : null
}

/** A filename made from the title, safe on every platform. */
export function artifactFileName(title: string, extension: string): string {
    const base = title.normalize('NFKD').replace(/[^\w\s.-]/g, '').trim().replace(/\s+/g, '-').slice(0, 80) || 'artifact'
    return `${base}.${extension}`
}

/**
 * Artifact pages run untrusted, model-written code. Every response that may
 * be shown as a page carries a CSP whose `sandbox` directive gives it an
 * opaque origin, so it can never act as Cynosure even when opened directly.
 */
function sendSandboxedHtml(reply: FastifyReply, html: string): FastifyReply {
    return reply
        .header('Content-Type', 'text/html; charset=utf-8')
        .header('Content-Security-Policy', artifactContentSecurityPolicy({ localRuntime: true }))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Referrer-Policy', 'no-referrer')
        .header('Cache-Control', 'no-store')
        .send(html)
}

function isDataChange(value: unknown): value is ArtifactDataChange {
    return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && (value[1] === null || typeof value[1] === 'string')
}

export async function registerArtifactRoutes(app: FastifyInstance): Promise<void> {
    // Loaded by sandboxed pages, so the guards let any origin in (ARTIFACT_RUNTIME_ROUTE).
    app.get<{ Params: { file: string } }>('/runtime/:file', async (req, reply) => {
        const runtime = getArtifactRuntime()
        if (!runtime?.files.has(req.params.file)) return reply.status(404).send({ error: 'File not found' })
        const code = await readFile(join(runtime.directory, req.params.file))
        return reply
            .header('Content-Type', 'text/javascript; charset=utf-8')
            .header('Access-Control-Allow-Origin', '*')
            .header('X-Content-Type-Options', 'nosniff')
            // The names change with the content.
            .header('Cache-Control', 'public, max-age=31536000, immutable')
            .send(code)
    })

    app.post<{ Params: { checkId: string }; Body: { errors?: unknown } }>('/checks/:checkId', async (req, reply) => {
        // Another window may have reported first, or the check timed out.
        reportArtifactCheck(req.params.checkId, req.body?.errors)
        return reply.status(204).send()
    })

    app.get<{ Querystring: { conversationId?: string; projectId?: string; type?: string; search?: string; limit?: string; offset?: string } }>(
        '/',
        async (req) => {
            const { conversationId, projectId, type, search, limit, offset } = req.query
            return listArtifacts({
                conversationId: conversationId || undefined,
                projectId: projectId || undefined,
                type: isArtifactType(type) ? type : undefined,
                search,
                limit: limit ? Math.min(200, Number.parseInt(limit, 10) || 60) : undefined,
                offset: offset ? Number.parseInt(offset, 10) || undefined : undefined,
            })
        },
    )

    app.get<{ Params: { id: string } }>('/:id', async (req, reply) => {
        const artifact = getArtifact(req.params.id)
        return artifact ?? reply.status(404).send({ error: 'Artifact not found' })
    })

    app.patch<{ Params: { id: string }; Body: { title?: unknown } }>('/:id', async (req, reply) => {
        if (typeof req.body?.title !== 'string' || !req.body.title.trim()) return reply.status(400).send({ error: 'title is required' })
        const renamed = renameArtifact(req.params.id, req.body.title)
        return renamed ?? reply.status(404).send({ error: 'Artifact not found' })
    })

    app.delete<{ Params: { id: string } }>('/:id', async (req, reply) => {
        if (!deleteArtifact(req.params.id)) return reply.status(404).send({ error: 'Artifact not found' })
        return reply.status(204).send()
    })

    app.patch<{ Params: { id: string }; Body: { changes?: unknown } }>('/:id/data', async (req, reply) => {
        const changes = req.body?.changes
        if (!Array.isArray(changes) || !changes.every(isDataChange)) return reply.status(400).send({ error: 'changes must be a list of [key, value] pairs' })
        const outcome = saveArtifactData(req.params.id, changes)
        if (outcome === 'missing') return reply.status(404).send({ error: 'Artifact not found' })
        if (outcome === 'too-large') return reply.status(413).send({ error: 'The artifact has no room for more saved data' })
        return reply.status(204).send()
    })

    app.delete<{ Params: { id: string } }>('/:id/data', async (req, reply) => {
        clearArtifactData(req.params.id)
        return reply.status(204).send()
    })

    // The user edited the source by hand.
    app.post<{ Params: { id: string }; Body: { content?: unknown } }>('/:id/versions', async (req, reply) => {
        const current = getArtifactVersion(req.params.id)
        if (!current) return reply.status(404).send({ error: 'Artifact not found' })
        const content = req.body?.content
        const problem = checkContent(current.type, content)
        if (problem) return reply.status(400).send({ error: problem })
        const saved = addArtifactVersion(req.params.id, { content: content as string })
        return saved ? reply.status(201).send(saved) : reply.status(404).send({ error: 'Artifact not found' })
    })

    app.get<{ Params: { id: string; version: string } }>('/:id/versions/:version', async (req, reply) => {
        const version = parseVersion(req.params.version)
        const found = version ? getArtifactVersion(req.params.id, version) : null
        return found ?? reply.status(404).send({ error: 'Artifact version not found' })
    })

    app.get<{ Params: { id: string; version: string }; Querystring: { theme?: string } }>(
        '/:id/versions/:version/render',
        async (req, reply) => {
            const theme = req.query.theme === 'dark' ? 'dark' : req.query.theme === 'light' ? 'light' : undefined
            const version = parseVersion(req.params.version)
            const found = version ? getArtifactVersion(req.params.id, version) : null
            if (!found) return sendSandboxedHtml(reply.status(404), renderArtifactError('This artifact version no longer exists.', { title: 'Not found', theme }))
            try {
                return sendSandboxedHtml(reply, renderArtifactDocument(found.type, found.content, {
                    title: found.title, theme, runtime: getArtifactRuntime(), savedData: getArtifactData(req.params.id),
                }))
            } catch (error) {
                const message = error instanceof ArtifactValidationError ? error.message : `The artifact could not be prepared: ${error instanceof Error ? error.message : String(error)}`
                return sendSandboxedHtml(reply, renderArtifactError(message, { title: found.title, theme }))
            }
        },
    )

    app.get<{ Params: { id: string; version: string }; Querystring: { format?: string } }>(
        '/:id/versions/:version/export',
        async (req, reply) => {
            const version = parseVersion(req.params.version)
            const found = version ? getArtifactVersion(req.params.id, version) : null
            if (!found) return reply.status(404).send({ error: 'Artifact version not found' })
            const format = req.query.format === 'source' ? 'source' : 'page'
            const { extension, mime } = artifactExport(found.type, format)
            let body: string
            try {
                body = format === 'source' ? found.content : renderArtifactDocument(found.type, found.content, { title: found.title })
            } catch (error) {
                return reply.status(422).send({ error: error instanceof Error ? error.message : String(error) })
            }
            const fileName = artifactFileName(found.title, extension)
            return reply
                .header('Content-Type', mime)
                .header('Content-Disposition', `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
                // A browser that ignores the download hint still gets an opaque origin.
                .header('Content-Security-Policy', artifactContentSecurityPolicy())
                .header('X-Content-Type-Options', 'nosniff')
                .header('Cache-Control', 'no-store')
                .send(body)
        },
    )
}
