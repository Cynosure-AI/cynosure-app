import type { FastifyInstance } from 'fastify'
import { getDb } from '../db/database.js'
import { ensurePricingLoaded, getModelCost, type ModelCost } from '../core/model-dev-fetcher.js'
import { getGateway } from '../core/gateway/gateway.js'
import { readCatalogEntry, writeCatalogEntry } from '../core/catalog-cache.js'
import type { ModelPricing } from '../core/gateway/providers/base.provider.js'

interface ModelUsage {
    provider: string
    model: string
    requestCount: number
    totalPromptTokens: number
    totalCompletionTokens: number
    estimatedCost: number | null
}

interface AuxiliaryModelUsage extends ModelUsage {
    kind: 'embedding' | 'reranker' | 'deep-research' | 'task-context' | 'memory-router' | 'tool-router' | 'approval-review' | 'dreaming'
}

interface ToolUsage {
    toolName: string
    callCount: number
}

interface AgentUsage {
    agentId: string
    agentName: string | null
    conversationCount: number
    messageCount: number
}

interface DailyActivity {
    date: string
    conversations: number
    messages: number
    tokens: number
    estimatedCost: number | null
}

interface MetricsSummary {
    totals: {
        conversations: number
        messages: number
        promptTokens: number
        completionTokens: number
        cacheReadTokens: number
        cacheWriteTokens: number
        totalTokens: number
        avgLatencyMs: number
        estimatedCost: number | null
        chatEstimatedCost: number | null
        memoryEstimatedCost: number | null
        autoRoutingEstimatedCost: number | null
        dreamingEstimatedCost: number | null
    }
    modelUsage: ModelUsage[]
    auxiliaryModelUsage: AuxiliaryModelUsage[]
    toolUsage: ToolUsage[]
    agentUsage: AgentUsage[]
    dailyActivity: DailyActivity[]
    originBreakdown: { origin: string; count: number }[]
}

export async function registerMetricsRoutes(app: FastifyInstance): Promise<void> {

    // GET /api/metrics — return aggregated usage metrics
    // DELETE /api/metrics — reset usage by recording a new cutoff timestamp
    app.delete('/', async () => {
        const db = getDb()
        db.prepare(`
            INSERT INTO settings (key, value_json)
            VALUES ('metrics_reset_at', ?)
            ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
        `).run(JSON.stringify(Date.now()))
        return { success: true }
    })

    app.get<{
        Querystring: { days?: string }
    }>('/', async (req) => {
        const db = getDb()
        const days = Math.min(Math.max(parseInt(req.query.days || '30', 10), 1), 365)

        // Load pricing data (cached, non-blocking on failure)
        await ensurePricingLoaded().catch(() => { /* pricing is best-effort */ })

        // Calendar-based: start of day in local timezone (not rolling 24h window)
        const now = new Date()
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
        const periodSinceMs = startOfToday - (days - 1) * 86_400_000

        // Respect the metrics reset cutoff if it is more recent than the period window
        const resetRow = db.prepare(`SELECT value_json FROM settings WHERE key = 'metrics_reset_at'`).get() as { value_json: string } | undefined
        const resetAt: number = resetRow ? JSON.parse(resetRow.value_json) : 0
        const sinceMs = Math.max(periodSinceMs, resetAt)

        // Build provider ID → { type, name } map so we can resolve UUIDs to
        // human-readable names and to the type strings expected by models.dev.
        const providerRows = db.prepare('SELECT id, type, name FROM providers').all() as {
            id: string; type: string; name: string
        }[]
        const providerInfoMap = new Map<string, { type: string; name: string }>()
        const providerTypeMap = new Map<string, string>()
        for (const row of providerRows) {
            providerInfoMap.set(row.id, { type: row.type, name: row.name })
            providerTypeMap.set(row.id, row.type)
        }

        // ── Totals ──────────────────────────────────────────────────────────

        const totals = db.prepare(`
            SELECT
                COUNT(DISTINCT conversation_id) as conversations,
                COUNT(*) as messages,
                COALESCE(SUM(prompt_tokens), 0) as prompt_tokens,
                COALESCE(SUM(completion_tokens), 0) as completion_tokens,
                COALESCE(SUM(cache_read_tokens), 0) as cache_read_tokens,
                COALESCE(SUM(cache_write_tokens), 0) as cache_write_tokens,
                COALESCE(AVG(CASE WHEN latency_ms > 0 THEN latency_ms END), 0) as avg_latency
            FROM messages
            WHERE created_at >= ?
        `).get(sinceMs) as {
            conversations: number
            messages: number
            prompt_tokens: number
            completion_tokens: number
            cache_read_tokens: number
            cache_write_tokens: number
            avg_latency: number
        }

        // ── Model usage (top models by request count) ───────────────────────

        // Fetch ALL model combinations (no LIMIT) so cost can be summed correctly.
        // The display table will be capped at 20 entries client-side/below.
        const modelUsage = db.prepare(`
            SELECT
                COALESCE(provider, 'unknown') as provider,
                COALESCE(model, 'unknown') as model,
                COUNT(*) as request_count,
                COALESCE(SUM(prompt_tokens), 0) as total_prompt_tokens,
                COALESCE(SUM(completion_tokens), 0) as total_completion_tokens
            FROM messages
            WHERE role = 'assistant' AND created_at >= ?
            GROUP BY provider, model
            ORDER BY request_count DESC
        `).all(sinceMs) as {
            provider: string
            model: string
            request_count: number
            total_prompt_tokens: number
            total_completion_tokens: number
        }[]

        // Keep per-request token counts for tier-aware cost calculation. A
        // grouped average can cross a long-context threshold incorrectly.
        // The same rows also feed the per-day model breakdown below.
        const assistantCostRows = db.prepare(`
            SELECT
                DATE(created_at / 1000, 'unixepoch') as date,
                COALESCE(provider, 'unknown') as provider,
                COALESCE(model, 'unknown') as model,
                model IS NOT NULL as has_model,
                COALESCE(prompt_tokens, 0) as prompt_tokens,
                COALESCE(completion_tokens, 0) as completion_tokens,
                COALESCE(cache_read_tokens, 0) as cache_read_tokens,
                COALESCE(cache_write_tokens, 0) as cache_write_tokens
            FROM messages
            WHERE role = 'assistant' AND created_at >= ?
            ORDER BY created_at ASC
        `).all(sinceMs) as {
            date: string
            provider: string
            model: string
            has_model: number
            prompt_tokens: number
            completion_tokens: number
            cache_read_tokens: number
            cache_write_tokens: number
        }[]
        const gatewayModels = new Map<string, { provider: string; model: string }>()
        for (const row of assistantCostRows) {
            if (!['openrouter', 'requesty'].includes(providerInfoMap.get(row.provider)?.type || '')) continue
            gatewayModels.set(`${row.provider}\u0000${row.model}`, { provider: row.provider, model: row.model })
        }
        const nativeGatewayCosts = await resolveGatewayCosts(gatewayModels)
        const modelCostTotals = new Map<string, number>()
        // Per-day model breakdown (combine providers for display) and cost
        const modelsByDate = new Map<string, { model: string; messages: number; tokens: number; estimatedCost: number | null }[]>()
        const dailyCostMap = new Map<string, number>()
        for (const row of assistantCostRows) {
            const providerType = providerTypeMap.get(row.provider) ?? row.provider
            const key = `${row.provider}\u0000${row.model}`
            const pricing = nativeGatewayCosts.has(key)
                ? nativeGatewayCosts.get(key)
                : getModelCost(providerType, row.model)
            const cost = pricing
                ? estimateTokenCost(pricing, row)
                : null

            if (cost !== null) {
                modelCostTotals.set(key, (modelCostTotals.get(key) ?? 0) + cost)
            }

            if (!row.has_model) continue
            if (cost !== null) {
                dailyCostMap.set(row.date, (dailyCostMap.get(row.date) ?? 0) + cost)
            }

            let arr = modelsByDate.get(row.date)
            if (!arr) { arr = []; modelsByDate.set(row.date, arr) }
            const totalTokens = row.prompt_tokens + row.completion_tokens
            const existing = arr.find(m => m.model === row.model)
            if (existing) {
                existing.messages += 1
                existing.tokens += totalTokens
                if (cost !== null) {
                    existing.estimatedCost = (existing.estimatedCost ?? 0) + cost
                }
            } else {
                arr.push({ model: row.model, messages: 1, tokens: totalTokens, estimatedCost: cost })
            }
        }

        const auxiliaryUsage = db.prepare(`
            SELECT
                kind,
                COALESCE(provider, 'unknown') as provider,
                COALESCE(model, 'unknown') as model,
                COALESCE(SUM(request_count), 0) as request_count,
                COALESCE(SUM(input_tokens), 0) as total_prompt_tokens,
                COALESCE(SUM(output_tokens), 0) as total_completion_tokens
            FROM auxiliary_model_usage
            WHERE created_at >= ?
            GROUP BY kind, provider, model
            ORDER BY request_count DESC
        `).all(sinceMs) as {
            kind: 'embedding' | 'reranker' | 'deep-research' | 'task-context' | 'memory-router' | 'tool-router' | 'approval-review' | 'dreaming'
            provider: string
            model: string
            request_count: number
            total_prompt_tokens: number
            total_completion_tokens: number
        }[]

        // Tool calls are counted from the canonical event log. The WHERE terms
        // must match the partial index idx_chat_events_tool_calls exactly.
        const toolEvents = db.prepare(`
            SELECT event_json FROM chat_events
            WHERE created_at >= ? AND json_extract(event_json, '$.type') = 'tool-calls'
        `).all(sinceMs) as { event_json: string }[]
        const toolCounts = new Map<string, number>()
        for (const row of toolEvents) {
            const event = JSON.parse(row.event_json) as { items?: Array<{ name: string }> }
            for (const call of event.items || []) {
                toolCounts.set(call.name, (toolCounts.get(call.name) || 0) + 1)
            }
        }

        const toolUsage = [...toolCounts.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 30)
            .map(([toolName, callCount]) => ({ toolName, callCount }))

        // ── Agent usage ─────────────────────────────────────────────────────

        const agentUsage = db.prepare(`
            SELECT
                c.agent_id,
                COUNT(DISTINCT c.id) as conversation_count,
                COUNT(m.id) as message_count
            FROM conversations c
            LEFT JOIN messages m ON m.conversation_id = c.id
            WHERE c.created_at >= ? AND c.agent_id IS NOT NULL
            GROUP BY c.agent_id
            ORDER BY conversation_count DESC
            LIMIT 20
        `).all(sinceMs) as {
            agent_id: string
            conversation_count: number
            message_count: number
        }[]

        // ── Daily activity (last N days) ────────────────────────────────────

        const dailyRows = db.prepare(`
            SELECT
                DATE(created_at / 1000, 'unixepoch') as date,
                COUNT(DISTINCT conversation_id) as conversations,
                COUNT(*) as messages,
                COALESCE(SUM(prompt_tokens), 0) + COALESCE(SUM(completion_tokens), 0) as tokens
            FROM messages
            WHERE created_at >= ?
            GROUP BY date
            ORDER BY date ASC
        `).all(sinceMs) as {
            date: string
            conversations: number
            messages: number
            tokens: number
        }[]

        const dailyAuxiliaryRows = db.prepare(`
            SELECT
                DATE(created_at / 1000, 'unixepoch') as date,
                COALESCE(provider, '') as provider,
                model,
                COALESCE(SUM(input_tokens), 0) as input_tokens,
                COALESCE(SUM(output_tokens), 0) as output_tokens
            FROM auxiliary_model_usage
            WHERE created_at >= ?
            GROUP BY date, provider, model
        `).all(sinceMs) as {
            date: string
            provider: string
            model: string
            input_tokens: number
            output_tokens: number
        }[]

        for (const row of dailyAuxiliaryRows) {
            const providerType = providerTypeMap.get(row.provider) ?? row.provider
            const pricing = getModelCost(providerType, row.model)
            const cost = pricing
                ? (row.input_tokens * pricing.input + row.output_tokens * pricing.output) / 1_000_000
                : null
            if (cost !== null) {
                dailyCostMap.set(row.date, (dailyCostMap.get(row.date) ?? 0) + cost)
            }
        }

        const dailyActivity = dailyRows.map(day => ({
            ...day,
            models: modelsByDate.get(day.date) ?? [],
            estimatedCost: dailyCostMap.get(day.date) ?? null,
        }))

        // ── Origin breakdown ────────────────────────────────────────────────

        const originBreakdown = db.prepare(`
            SELECT origin, SUM(count) AS count FROM (
                SELECT COALESCE(origin, 'chat') as origin, COUNT(*) as count
                FROM conversations
                WHERE created_at >= ?
                GROUP BY origin
                UNION ALL
                SELECT 'dreaming' as origin, COUNT(*) as count
                FROM dream_runs
                WHERE created_at >= ?
                HAVING COUNT(*) > 0
            )
            GROUP BY origin
            ORDER BY count DESC
        `).all(sinceMs, sinceMs) as { origin: string; count: number }[]

        // ── Assemble response ───────────────────────────────────────────────

        // Calculate per-model estimates using native gateway prices when
        // available and models.dev for the remaining providers.
        const modelUsageWithCost = modelUsage.map(m => {
            const providerInfo = providerInfoMap.get(m.provider)
            // Use the human-readable name for display; fall back to the type / stored value.
            const providerDisplay = providerInfo?.name ?? providerInfo?.type ?? m.provider
            const estimatedCost = modelCostTotals.get(`${m.provider}\u0000${m.model}`) ?? null
            return {
                provider: providerDisplay,
                model: m.model,
                requestCount: m.request_count,
                totalPromptTokens: m.total_prompt_tokens,
                totalCompletionTokens: m.total_completion_tokens,
                estimatedCost,
            }
        })

        const auxiliaryUsageWithCost = auxiliaryUsage.map(m => {
            const providerInfo = providerInfoMap.get(m.provider)
            const providerType = providerInfo?.type ?? m.provider
            const providerDisplay = providerInfo?.name ?? providerInfo?.type ?? m.provider
            const pricing = getModelCost(providerType, m.model)
            const estimatedCost = pricing
                ? (m.total_prompt_tokens * pricing.input + m.total_completion_tokens * pricing.output) / 1_000_000
                : null
            return {
                kind: m.kind,
                provider: providerDisplay,
                model: m.model,
                requestCount: m.request_count,
                totalPromptTokens: m.total_prompt_tokens,
                totalCompletionTokens: m.total_completion_tokens,
                estimatedCost,
            }
        })

        // Sum up all model costs that were resolvable (across ALL models, not just top 20)
        const chatEstimatedCost = modelUsageWithCost.reduce<number | null>((sum, m) => {
            if (m.estimatedCost === null) return sum
            return (sum ?? 0) + m.estimatedCost
        }, null)
        const memoryEstimatedCost = auxiliaryUsageWithCost.reduce<number | null>((sum, m) => {
            if (!['embedding', 'reranker', 'deep-research'].includes(m.kind) || m.estimatedCost === null) return sum
            return (sum ?? 0) + m.estimatedCost
        }, null)
        const autoRoutingEstimatedCost = auxiliaryUsageWithCost.reduce<number | null>((sum, m) => {
            if (!['task-context', 'memory-router', 'tool-router', 'approval-review'].includes(m.kind) || m.estimatedCost === null) return sum
            return (sum ?? 0) + m.estimatedCost
        }, null)
        const dreamingEstimatedCost = auxiliaryUsageWithCost.reduce<number | null>((sum, m) => {
            if (m.kind !== 'dreaming' || m.estimatedCost === null) return sum
            return (sum ?? 0) + m.estimatedCost
        }, null)
        const totalEstimatedCost = chatEstimatedCost !== null || memoryEstimatedCost !== null || autoRoutingEstimatedCost !== null || dreamingEstimatedCost !== null
            ? (chatEstimatedCost ?? 0) + (memoryEstimatedCost ?? 0) + (autoRoutingEstimatedCost ?? 0) + (dreamingEstimatedCost ?? 0)
            : null

        const response: MetricsSummary = {
            totals: {
                conversations: totals.conversations,
                messages: totals.messages,
                promptTokens: totals.prompt_tokens,
                completionTokens: totals.completion_tokens,
                cacheReadTokens: totals.cache_read_tokens,
                cacheWriteTokens: totals.cache_write_tokens,
                totalTokens: totals.prompt_tokens + totals.completion_tokens,
                avgLatencyMs: Math.round(totals.avg_latency),
                estimatedCost: totalEstimatedCost,
                chatEstimatedCost,
                memoryEstimatedCost,
                autoRoutingEstimatedCost,
                dreamingEstimatedCost,
            },
            modelUsage: modelUsageWithCost.slice(0, 20),
            auxiliaryModelUsage: auxiliaryUsageWithCost.slice(0, 20),
            toolUsage,
            agentUsage: agentUsage.map(a => ({
                agentId: a.agent_id,
                agentName: null, // resolved client-side from agent definitions
                conversationCount: a.conversation_count,
                messageCount: a.message_count,
            })),
            dailyActivity,
            originBreakdown,
        }

        return response
    })
}

function estimateTokenCost(pricing: ModelCost, usage: {
    prompt_tokens: number
    completion_tokens: number
    cache_read_tokens: number
    cache_write_tokens: number
}): number {
    const tier = [...(pricing.tiers ?? [])]
        .filter((candidate) => candidate.minInputTokens != null && usage.prompt_tokens >= candidate.minInputTokens)
        .sort((a, b) => (b.minInputTokens ?? 0) - (a.minInputTokens ?? 0))[0]
    const input = tier?.input ?? pricing.input
    const output = tier?.output ?? pricing.output
    // prompt_tokens includes cached tokens; bill them at cache rates when the model publishes those.
    const cacheRead = tier?.cacheRead ?? pricing.cacheRead ?? input
    const cacheWrite = tier?.cacheWrite ?? pricing.cacheWrite ?? input
    const uncachedInput = Math.max(0, usage.prompt_tokens - usage.cache_read_tokens - usage.cache_write_tokens)
    return (
        uncachedInput * input
        + usage.cache_read_tokens * cacheRead
        + usage.cache_write_tokens * cacheWrite
        + usage.completion_tokens * output
    ) / 1_000_000
}

// Gateway prices change rarely, but a cold lookup can take seconds (catalogue
// fetches). Known prices are served at once and refreshed in the background;
// failed lookups are remembered too, so they are not retried on every visit.
// Both survive restarts through the catalogue cache.
const GATEWAY_COST_TTL_MS = 6 * 60 * 60 * 1000
// How long a visit waits for prices it is the first to look up (a normal cold
// lookup takes under a second). Slower results are kept for the next load;
// until then those models fall back to models.dev.
const GATEWAY_COST_WAIT_MS = 1_500
const gatewayCostCache = new Map<string, { cost: ModelCost | null; ts: number }>()
const gatewayCostLookups = new Map<string, Promise<void>>()

function lookupGatewayCost(key: string, provider: string, model: string): Promise<void> {
    let lookup = gatewayCostLookups.get(key)
    if (!lookup) {
        lookup = getGateway().getModelInfo(model, provider)
            .then((info) => modelCostFromPricing(info.pricing), () => null)
            .then((cost) => {
                const entry = { cost, ts: Date.now() }
                gatewayCostCache.set(key, entry)
                writeCatalogEntry(`usage-cost:${key}`, cost, entry.ts)
            })
            .finally(() => gatewayCostLookups.delete(key))
        gatewayCostLookups.set(key, lookup)
    }
    return lookup
}

async function resolveGatewayCosts(models: Map<string, { provider: string; model: string }>): Promise<Map<string, ModelCost | null>> {
    const pending: Promise<void>[] = []
    for (const [key, { provider, model }] of models) {
        let cached = gatewayCostCache.get(key)
        if (!cached) {
            const persisted = readCatalogEntry<ModelCost | null>(`usage-cost:${key}`)
            if (persisted) {
                cached = { cost: persisted.value, ts: persisted.fetchedAt }
                gatewayCostCache.set(key, cached)
            }
        }
        // A lookup an earlier visit started is not waited for again; it finishes in the background.
        if (!cached && !gatewayCostLookups.has(key)) pending.push(lookupGatewayCost(key, provider, model))
        else if (!cached) continue
        else if (Date.now() - cached.ts > GATEWAY_COST_TTL_MS) void lookupGatewayCost(key, provider, model)
    }
    if (pending.length) {
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
            Promise.all(pending),
            new Promise<void>((resolve) => { timer = setTimeout(resolve, GATEWAY_COST_WAIT_MS) }),
        ])
        clearTimeout(timer)
    }
    const costs = new Map<string, ModelCost | null>()
    for (const key of models.keys()) {
        const cached = gatewayCostCache.get(key)
        if (cached) costs.set(key, cached.cost)
    }
    return costs
}

/** Refresh prices for recently used gateway models at startup, so the first usage visit is warm. */
export async function warmUsagePricing(days = 30): Promise<void> {
    const db = getDb()
    const gatewayProviders = new Set((db.prepare("SELECT id FROM providers WHERE type IN ('openrouter', 'requesty')").pluck().all()) as string[])
    const rows = db.prepare(`
        SELECT DISTINCT provider, model FROM messages
        WHERE role = 'assistant' AND provider IS NOT NULL AND model IS NOT NULL AND created_at >= ?
    `).all(Date.now() - days * 86_400_000) as Array<{ provider: string; model: string }>
    const models = new Map(rows.filter((row) => gatewayProviders.has(row.provider))
        .map((row) => [`${row.provider}\u0000${row.model}`, row]))
    await resolveGatewayCosts(models)
}

function modelCostFromPricing(pricing: ModelPricing | undefined): ModelCost | null {
    if (pricing?.prompt == null && pricing?.completion == null) return null
    // Unit-billed media models cannot be estimated from message token counts.
    if (
        (pricing.prompt ?? 0) === 0 &&
        (pricing.completion ?? 0) === 0 &&
        Object.values(pricing.skus ?? {}).some((value) => value > 0)
    ) return null
    return {
        input: (pricing.prompt ?? 0) * 1_000_000,
        output: (pricing.completion ?? 0) * 1_000_000,
        ...(pricing.inputCacheRead != null ? { cacheRead: pricing.inputCacheRead * 1_000_000 } : {}),
        ...(pricing.inputCacheWrite != null ? { cacheWrite: pricing.inputCacheWrite * 1_000_000 } : {}),
        ...(pricing.tiers?.length ? {
            tiers: pricing.tiers.flatMap((tier) =>
                tier.prompt == null && tier.completion == null
                    ? []
                    : [{
                        input: (tier.prompt ?? pricing.prompt ?? 0) * 1_000_000,
                        output: (tier.completion ?? pricing.completion ?? 0) * 1_000_000,
                        ...(tier.inputCacheRead != null ? { cacheRead: tier.inputCacheRead * 1_000_000 } : {}),
                        ...(tier.inputCacheWrite != null ? { cacheWrite: tier.inputCacheWrite * 1_000_000 } : {}),
                        ...(tier.minPromptTokens != null ? { minInputTokens: tier.minPromptTokens } : {})
                    }]
            )
        } : {})
    }
}
