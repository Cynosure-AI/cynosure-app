import type { FastifyInstance } from 'fastify'
import { CYNOSURE_META_KEY, recommendedServers } from './recommended-servers.js'

type RegistryServerEntry = {
    server: Record<string, unknown>
    _meta?: Record<string, unknown>
}

export async function registerMcpRegistryRoutes(app: FastifyInstance): Promise<void> {
    // GET /api/mcp/registry — browse MCP sources (recommended, official)
    app.get<{
        Querystring: { search?: string; cursor?: string; limit?: string; registry?: string; }
    }>('/registry', async (req, reply) => {
        const { search, cursor, limit, registry: registrySource } = req.query
        const targetLimit = parseInt(limit || '20', 10)
        let currentCursor = cursor || ''
        const collectedServers: RegistryServerEntry[] = []

        try {
            if (registrySource === 'recommended') {
                const query = search?.trim().toLowerCase()
                const servers = query
                    ? recommendedServers.filter((entry) => {
                        const server = entry.server
                        return [
                            server.name,
                            server.title,
                            server.description,
                            (entry._meta?.[CYNOSURE_META_KEY] as { publisher?: string } | undefined)?.publisher,
                            ...(Array.isArray(server.packages)
                                ? server.packages.map((pkg) => (pkg as { identifier?: string }).identifier)
                                : []),
                        ].some((value) => String(value || '').toLowerCase().includes(query))
                    })
                    : recommendedServers

                return { servers, metadata: { count: servers.length } }
            }

            // ── Official MCP registry (default) ──
            while (collectedServers.length < targetLimit) {
                const params = new URLSearchParams()
                // Only request as many upstream rows as this page can still hold.
                // Advancing an opaque cursor past a larger response would otherwise
                // skip installable servers that did not fit in the current page.
                params.set('limit', String(targetLimit - collectedServers.length))
                if (search) params.set('search', search)
                if (currentCursor) params.set('cursor', currentCursor)

                const url = `https://registry.modelcontextprotocol.io/v0/servers?${params}`
                const res = await fetch(url)

                if (!res.ok) return reply.status(res.status).send({ error: `Registry returned ${res.status}` })

                const data = await res.json()
                if (!data.servers || !Array.isArray(data.servers)) break

                for (const s of data.servers) {
                    const isLatest = s._meta?.['io.modelcontextprotocol.registry/official']?.isLatest !== false
                    const hasSupportedPackage = Array.isArray(s.server?.packages) && s.server.packages.some((pkg: { registryType?: string; transport?: { type?: string } }) =>
                        pkg.transport?.type === 'stdio' && (pkg.registryType === 'npm' || pkg.registryType === 'pypi'))
                    const hasSupportedRemote = Array.isArray(s.server?.remotes) && s.server.remotes.some((remote: { type?: string; url?: string }) =>
                        (remote.type === 'streamable-http' || remote.type === 'http') && /^https?:\/\//.test(remote.url || ''))
                    if (isLatest && (hasSupportedPackage || hasSupportedRemote)) {
                        const name = s.server?.name
                        if (name && !collectedServers.find(x => x.server?.name === name)) {
                            collectedServers.push(s)
                            if (collectedServers.length >= targetLimit) break
                        }
                    }
                }

                currentCursor = data.metadata?.nextCursor || data.nextCursor || ''
                if (!currentCursor) break
            }

            return { servers: collectedServers, metadata: { nextCursor: currentCursor, count: collectedServers.length } }
        } catch (err) {
            return reply.status(502).send({ error: (err as Error).message })
        }
    })
}
