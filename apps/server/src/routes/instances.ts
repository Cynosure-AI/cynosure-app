import type { FastifyInstance } from 'fastify'
import { getAgent } from '../core/agents/agent-store.js'
import { cancelExecution, listActiveExecutions } from '../core/chat/active-executions.js'
import { getHITLGate } from '../core/agent/hitl-gate.js'
import { cynoDisplayIconUrl, getCynoProfile } from '../core/cyno/cyno-profile.js'

type InstanceType = 'chat' | 'multi-agent' | 'cron' | 'channel'

const INSTANCE_ID_PREFIXES = {
    chat: 'chat-',
    'multi-agent': 'multi-agent-',
    cron: 'cron-',
    channel: 'channel-',
} as const satisfies Record<InstanceType, string>

export interface ActiveInstance {
    id: string
    type: InstanceType
    agentId: string
    agentName: string
    agentIconUrl: string | null
    model: string | null
    conversationId: string | null
    startedAt: number
    intervalMinutes: number
    status: 'running' | 'awaiting-approval'
}

function instanceId(type: InstanceType, id: string): string {
    return `${INSTANCE_ID_PREFIXES[type]}${id}`
}

function parseInstanceId(value: string): { type: InstanceType; id: string } | undefined {
    for (const [type, prefix] of Object.entries(INSTANCE_ID_PREFIXES) as Array<[InstanceType, string]>) {
        if (value.startsWith(prefix)) {
            return { type, id: value.slice(prefix.length) }
        }
    }
    return undefined
}

export function listActiveInstances(): ActiveInstance[] {
    const pendingHITLConversations = getHITLGate().getPendingConversationIds()
    const cyno = getCynoProfile()
    return listActiveExecutions().map((execution) => {
        const agent = execution.agentId ? getAgent(execution.agentId) : null
        return {
            id: instanceId(execution.origin, execution.id),
            type: execution.origin,
            agentId: execution.agentId || '',
            // A run without an agent is Cyno's.
            agentName: execution.agentId ? (agent?.name || 'Unknown') : cyno.name,
            agentIconUrl: execution.agentId ? (agent?.iconUrl || null) : cynoDisplayIconUrl(cyno),
            model: execution.model || agent?.model || null,
            conversationId: execution.conversationId,
            startedAt: execution.startedAt,
            intervalMinutes: 0,
            status: pendingHITLConversations.has(execution.conversationId) ? 'awaiting-approval' : 'running',
        }
    })
}

export async function registerInstanceRoutes(app: FastifyInstance): Promise<void> {
    // GET /api/instances — list all actively running agent instances
    app.get('/', async () => {
        return listActiveInstances()
    })

    // POST /api/instances/:id/stop — cancel a running instance
    app.post<{ Params: { id: string } }>('/:id/stop', async (req, reply) => {
        const parsed = parseInstanceId(req.params.id)
        if (!parsed || !cancelExecution(parsed.id)) {
            return reply.status(404).send({ error: 'Instance not found or already finished' })
        }
        return { success: true }
    })
}
