import type { ChannelConfig, ChannelProvider, ChannelStatus, ChannelType } from './base.channel.js'
import { TelegramChannel } from './telegram/telegram.channel.js'
import { DiscordChannel } from './discord/discord.channel.js'
import { SlackChannel } from './slack/slack.channel.js'
import { getDb } from '../../db/database.js'
import { persistProactiveMessage, recordChannelDeliveries } from './channel-delivery.js'
import { formatScheduledReport, scheduledReportNote, type ScheduledReport } from './scheduled-report.js'
import { CYNO_AGENT_ID, isCyno } from '../agent/execution-preset.js'

type BroadcastFn = (event: string, data: unknown) => void

/** A report waits this long for a running answer; a turn can stay open for hours on an unanswered approval. */
const REPORT_HOLD_LIMIT_MS = 10 * 60_000
const IDLE_POLL_MS = 1_000

/** Singleton channel manager — manages lifecycle of all channel providers. */
class ChannelManager {
    private providers = new Map<string, ChannelProvider>()
    private broadcast: BroadcastFn = () => { }
    /** Per-channel notification queue — serialises proactive sends to avoid rate limits. */
    private notificationQueues = new Map<string, Promise<void>>()
    /** Reports and chat notes waiting for a running turn to end. */
    private heldWork = new Set<Promise<void>>()
    /** Ends every wait, so shutdown sends what is held instead of waiting for it. */
    private stopping = false

    setBroadcast(fn: BroadcastFn): void {
        this.broadcast = fn
    }

    /** Load and start all enabled channels from the database. */
    async loadAll(): Promise<void> {
        const channels = this.listFromDb()
        for (const channel of channels) {
            if (channel.enabled) {
                await this.startChannel(channel)
            }
        }
    }

    /** Start a specific channel by its config. */
    async startChannel(channel: ChannelConfig): Promise<void> {
        // Stop existing instance if running
        await this.stopChannel(channel.id)

        const provider = this.createProvider(channel)
        if (!provider) return

        this.providers.set(channel.id, provider)
        try {
            await provider.start()
        } catch (err) {
            console.error(`[ChannelManager] Failed to start channel ${channel.name}: ${(err as Error).message}`)
        }
    }

    /** Stop a channel by ID. */
    async stopChannel(id: string): Promise<void> {
        const provider = this.providers.get(id)
        if (provider) {
            await provider.stop()
            this.providers.delete(id)
        }
    }

    /** Stop all channels. */
    async stopAll(): Promise<void> {
        // Let already-accepted proactive messages settle while their providers
        // are still connected. New sends cannot be created once cron shutdown
        // has completed.
        this.stopping = true
        try {
            await Promise.allSettled(Array.from(this.heldWork))
            await Promise.allSettled(Array.from(this.notificationQueues.values()))
            for (const [id] of this.providers) {
                await this.stopChannel(id)
            }
        } finally {
            this.stopping = false
        }
    }

    /** Get the runtime status of a channel. */
    getStatus(id: string): ChannelStatus {
        const provider = this.providers.get(id)
        if (!provider) return { connected: false }
        return provider.status()
    }

    /** Test a channel config without starting it permanently. */
    async testChannel(channel: ChannelConfig): Promise<{ success: boolean; username?: string; error?: string }> {
        const provider = this.createProvider(channel)
        if (!provider) return { success: false, error: 'Unknown channel type' }
        return provider.test()
    }

    /** Re-register platform commands on all running channels (e.g. after agent rename). */
    async refreshAllCommands(): Promise<void> {
        for (const provider of this.providers.values()) {
            provider.refreshCommands?.().catch(() => { })
        }
    }

    /**
     * Queue a proactive notification to a specific target within a channel.
     * Notifications for the same channel are serialised to avoid rate-limit issues.
     * @param channelId  The channel DB id.
     * @param target     Platform-specific target (Telegram chat ID, Discord/Slack channel ID).
     * @param text       Message text to send.
     * @returns The platform ids of the sent messages (possibly empty), or null when delivery failed.
     */
    queueNotification(channelId: string, target: string, text: string): Promise<string[] | null> {
        const provider = this.providers.get(channelId)
        if (!provider) {
            console.warn(`[ChannelManager] Cannot send notification for channel ${channelId}: channel is not running`)
            return Promise.resolve(null)
        }
        if (!provider.sendNotification) {
            console.warn(`[ChannelManager] Cannot send notification for channel ${channelId}: provider does not support notifications`)
            return Promise.resolve(null)
        }

        const prev = this.notificationQueues.get(channelId) ?? Promise.resolve()
        const next = prev
            .then(() => provider.sendNotification!(target, text))
            .catch((err) => {
                console.error(`[ChannelManager] Notification failed for channel ${channelId}: ${(err as Error).message}`)
                throw err
            })
        // Store a settled chain so one delivery failure does not poison later
        // notifications for the channel.
        this.notificationQueues.set(channelId, next.then(() => undefined, () => undefined))
        // Clean up the queue entry once the chain settles
        const settled = this.notificationQueues.get(channelId)!
        void settled.then(() => {
            if (this.notificationQueues.get(channelId) === settled) {
                this.notificationQueues.delete(channelId)
            }
        })
        return next.then((messageIds) => messageIds ?? [], () => null)
    }

    /**
     * Send a proactive message. A reply to it continues `sourceConversationId`.
     * The text also joins the user's chat while that chat is still active, so
     * an answer without a reply has context; it never starts or revives one
     * unless there is no source to continue. Returns false when the message
     * was not sent.
     */
    async deliver(channelId: string, target: string, text: string, opts: { sourceConversationId?: string } = {}): Promise<boolean> {
        const messageIds = await this.queueNotification(channelId, target, text)
        if (messageIds === null) return false
        try {
            const home = this.providers.get(channelId)?.homeConversation?.(target, !opts.sourceConversationId) ?? null
            // A notification sent from inside the thread is already part of it.
            if (home && home.conversationId !== opts.sourceConversationId) {
                const save = () => this.saveInChat(home, text)
                if (this.isBusy(channelId, target)) {
                    this.hold(async () => { if (await this.waitUntilIdle(channelId, target)) save() })
                } else {
                    save()
                }
            }
            const replyConversationId = opts.sourceConversationId ?? home?.conversationId
            if (replyConversationId) {
                recordChannelDeliveries({ channelId, target, platformMessageIds: messageIds, conversationId: replyConversationId })
            }
        } catch (err) {
            // The message reached the user; failing to record it must not report a failed delivery.
            console.warn(`[ChannelManager] Could not record delivery for channel ${channelId}: ${(err as Error).message}`)
        }
        return true
    }

    /**
     * Send a scheduled job's result. It waits for an answer in progress, so it
     * does not land between a question and its answer, and the user's active
     * chat gets a short note about it. Returns at once; failures are logged.
     */
    deliverReport(channelId: string, target: string, report: ScheduledReport): void {
        this.hold(async () => {
            await this.waitUntilIdle(channelId, target, REPORT_HOLD_LIMIT_MS)
            const messageIds = await this.queueNotification(channelId, target, formatScheduledReport(report))
            if (messageIds === null) return
            recordChannelDeliveries({ channelId, target, platformMessageIds: messageIds, conversationId: report.sourceConversationId })
            // Still busy when the wait ran out, or the user wrote during the send.
            if (!await this.waitUntilIdle(channelId, target)) return
            const home = this.providers.get(channelId)?.homeConversation?.(target, false)
            if (home && home.conversationId !== report.sourceConversationId) this.saveInChat(home, scheduledReportNote(report, home))
        })
    }

    private saveInChat(home: { conversationId: string; agentId: string }, content: string): void {
        persistProactiveMessage({
            broadcast: this.broadcast,
            conversationId: home.conversationId,
            agentId: isCyno(home.agentId) ? null : home.agentId,
            content,
        })
    }

    private isBusy(channelId: string, target: string): boolean {
        return this.providers.get(channelId)?.isBusy?.(target) ?? false
    }

    /**
     * Resolves to whether the target went idle before the limit or shutdown.
     * Messages are saved to a chat only then: one saved between a tool call and
     * its result would make the history drop that result.
     */
    private async waitUntilIdle(channelId: string, target: string, limitMs = Infinity): Promise<boolean> {
        const deadline = Date.now() + limitMs
        while (this.isBusy(channelId, target)) {
            if (this.stopping || Date.now() >= deadline) return false
            await new Promise((resolve) => setTimeout(resolve, IDLE_POLL_MS))
        }
        return true
    }

    /** Run work that may wait for a turn, in the background but awaited on shutdown. */
    private hold(work: () => Promise<void>): void {
        const held: Promise<void> = work()
            .catch((err) => console.warn(`[ChannelManager] Held delivery failed: ${(err as Error).message}`))
            .finally(() => this.heldWork.delete(held))
        this.heldWork.add(held)
    }

    // ─── DB helpers ───────────────────────────────────────────

    listFromDb(): ChannelConfig[] {
        const db = getDb()
        const rows = db.prepare('SELECT * FROM channels ORDER BY created_at DESC').all() as {
            id: string; name: string; type: string; agent_id: string; config_json: string
            enabled: number; created_at: number; updated_at: number
        }[]
        return rows.map(rowToConfig)
    }

    getFromDb(id: string): ChannelConfig | null {
        const db = getDb()
        const row = db.prepare('SELECT * FROM channels WHERE id = ?').get(id) as {
            id: string; name: string; type: string; agent_id: string; config_json: string
            enabled: number; created_at: number; updated_at: number
        } | undefined
        return row ? rowToConfig(row) : null
    }

    // ─── Private ──────────────────────────────────────────────

    private createProvider(channel: ChannelConfig): ChannelProvider | null {
        switch (channel.type) {
            case 'telegram':
                return new TelegramChannel(
                    channel.id,
                    channel.agentId || CYNO_AGENT_ID,
                    channel.config as { botToken: string; allowedAgentIds?: string[]; allowedUserIds?: Array<string | number> },
                    this.broadcast
                )
            case 'discord':
                return new DiscordChannel(
                    channel.id,
                    channel.agentId || CYNO_AGENT_ID,
                    channel.config as { botToken: string; allowedAgentIds?: string[]; allowedUserIds?: string[] },
                    this.broadcast
                )
            case 'slack':
                return new SlackChannel(
                    channel.id,
                    channel.agentId || CYNO_AGENT_ID,
                    channel.config as { botToken: string; appToken: string; allowedAgentIds?: string[] },
                    this.broadcast
                )
            default:
                console.error(`[ChannelManager] Unknown channel type: ${channel.type}`)
                return null
        }
    }
}

function rowToConfig(row: {
    id: string; name: string; type: string; agent_id: string; config_json: string
    enabled: number; created_at: number; updated_at: number
}): ChannelConfig {
    return {
        id: row.id,
        name: row.name,
        type: row.type as ChannelType,
        agentId: row.agent_id,
        config: JSON.parse(row.config_json),
        enabled: row.enabled === 1,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    }
}

// ─── Singleton ────────────────────────────────────────────

let manager: ChannelManager | null = null

export function getChannelManager(): ChannelManager {
    if (!manager) {
        manager = new ChannelManager()
    }
    return manager
}
