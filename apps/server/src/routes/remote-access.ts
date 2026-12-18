import type { FastifyInstance } from 'fastify'
import type { RemoteAccess } from '../core/remote-access.js'

export async function registerRemoteAccessRoutes(app: FastifyInstance, remoteAccess: RemoteAccess): Promise<void> {
  app.get('/', async () => remoteAccess.status())

  app.put<{ Body: { enabled?: unknown } }>('/', async (request, reply) => {
    const enabled = request.body?.enabled
    if (typeof enabled !== 'boolean') return reply.status(400).send({ error: 'enabled must be true or false' })
    return remoteAccess.setEnabled(enabled)
  })
}
