import { App } from '@slack/bolt'
import type { WebClient } from '@slack/web-api'
import type { ChannelProvider, ChannelStatus } from '../base.channel.js'
import { handleChannelCommand, projectSuggestions, runProjectCommand, runProjectSuggestion, type ChannelCommandStyle } from '../channel-commands.js'
import { cancelExecutionsWhere } from '../../chat/active-executions.js'
import { parseHITLActionId, resolveChannelHITL, findHomeConversation, isTargetBusy, resolveHomeConversation, sessionIdleMsFromConfig, subscribeChannelHITL, channelQuestionButtons, channelQuestionHint, channelQuestionOutcome, type ActiveChannelTurn, type ChannelHITLRequest, type ChannelQuestionButton, type BroadcastFn, type ChannelMedia, type ChannelSessionState, type ConversationSendFn } from '../channel-session.js'
import { receiveChannelMessage, type ChannelTransport } from '../channel-turn.js'
import { sendLongSlackMessage, uploadImage, extractAttachments } from './slack.api.js'

export interface SlackConfig {
    botToken: string
    appToken: string
    allowedAgentIds?: string[]
    /** Hours without a user message after which a chat starts over; 0 never. */
    sessionIdleHours?: number
}

export interface PendingHITL {
    conversationId: string
    actions?: string
    slackChannelId: string
    messageTs: string
    /** Set when the assistant asks a question instead of an approval. */
    questionButtons?: ChannelQuestionButton[]
    resolve: ChannelHITLRequest['resolve']
}

/** Slack state; targets are Slack channel ids. */
export interface SlackCtx extends ChannelSessionState<string> {
    app: App
    botToken: string
    appToken: string
    botUserId?: string
    pendingHITL: Map<string, PendingHITL>
}

const SLACK_COMMAND_STYLE: ChannelCommandStyle = {
    bold: (text) => `*${text}*`,
    switchBackHint: 'Use `!start` to switch back.',
}

export const PROJECT_SELECT_ACTION = 'project_select'

export function projectPickerBlocks(status = 'Choose a project (this changes the project for this channel):') {
    return [{
        type: 'section' as const,
        text: { type: 'plain_text' as const, text: status.slice(0, 3000) },
        accessory: {
            type: 'external_select' as const,
            action_id: PROJECT_SELECT_ACTION,
            placeholder: { type: 'plain_text' as const, text: 'Search projects' },
            min_query_length: 0,
        },
    }]
}

/** Registered on startup; Slack delivers these listeners through the existing Socket Mode connection. */
export function registerProjectListeners(ctx: SlackCtx): void {
    ctx.app.command('/project', async ({ command, ack, respond }) => {
        await ack()
        const text = runProjectCommand(ctx, command.channel_id, command.text, SLACK_COMMAND_STYLE)
        await respond({ text, response_type: 'ephemeral',
            ...(!command.text.trim() ? { blocks: projectPickerBlocks(text) } : {}) })
    })
    ctx.app.options(PROJECT_SELECT_ACTION, async ({ options, ack }) => {
        await ack({ options: projectSuggestions(options.value ?? '', 100).map(item => ({
            text: { type: 'plain_text', text: item.name.slice(0, 75) }, value: item.value,
        })) })
    })
    ctx.app.action(PROJECT_SELECT_ACTION, async ({ action, ack, body, respond }) => {
        await ack()
        if (action.type !== 'external_select' || !action.selected_option || !body.channel?.id) return
        const text = runProjectSuggestion(ctx, body.channel.id, action.selected_option.value ?? '', SLACK_COMMAND_STYLE)
        await respond({ text, blocks: [], replace_original: true })
    })
}

export async function handleCommand(
    ctx: SlackCtx,
    slackChannelId: string,
    text: string,
    client: WebClient,
    threadTs: string
): Promise<boolean> {
    return handleChannelCommand(ctx, slackChannelId, text, async (reply) => {
        await client.chat.postMessage({ channel: slackChannelId, text: reply, thread_ts: threadTs,
            ...(/^[!/]project(?:@\w+)?\s*$/i.test(text) ? { blocks: projectPickerBlocks(reply) } : {}) }).catch(() => { })
    }, SLACK_COMMAND_STYLE)
}

export interface SlackMessage {
    text?: string
    user?: string
    channel: string
    ts: string
    subtype?: string
    files?: { id: string; name?: string; mimetype?: string; url_private_download?: string; url_private?: string }[]
}

/** All bot output for a message goes into that message's thread. */
function createTransport(client: WebClient, channel: string, threadTs: string): ChannelTransport<string> {
    return {
        logTag: '[Slack]',
        messageLimit: 3000,
        reply: async (text) => {
            const res = await client.chat.postMessage({ channel, text, thread_ts: threadTs }).catch(() => null)
            return res?.ts || null
        },
        send: async (text) => {
            const res = await client.chat.postMessage({ channel, text, thread_ts: threadTs }).catch(() => null)
            return res?.ts || null
        },
        edit: async (ts, text) => { await client.chat.update({ channel, ts, text }).catch(() => { }) },
        delete: async (ts) => { await client.chat.delete({ channel, ts }).catch(() => { }) },
        sendImages: async (images) => {
            for (const { dataUrl, name } of images) {
                await uploadImage(client, channel, dataUrl, name, threadTs).catch(e =>
                    console.warn('[Slack] Failed to upload image:', (e as Error).message))
            }
        },
    }
}

export async function handleMessage(ctx: SlackCtx, msg: SlackMessage, client: WebClient): Promise<void> {
    const text = (msg.text || '').trim()
    const files = msg.files ?? []

    await receiveChannelMessage(ctx, {
        target: msg.channel,
        text,
        senderName: msg.user || 'User',
        hasMedia: files.length > 0,
        extractMedia: () => extractAttachments(ctx, files),
        handleCommand: text.startsWith('!') || text.startsWith('/')
            ? () => handleCommand(ctx, msg.channel, text, client, msg.ts)
            : undefined,
        transport: createTransport(client, msg.channel, msg.ts),
    })
}

export function subscribeToHITL(ctx: SlackCtx): () => void {
    return subscribeChannelHITL(ctx, async (request, slackChannelId, actions) => {
        const questionButtons = channelQuestionButtons(request)
        const question = questionButtons && `❓ *Question*\n\n${actions}\n\n${channelQuestionHint(questionButtons)}`
        const result = await ctx.app.client.chat.postMessage({
            channel: slackChannelId,
            text: question ?? `🔐 *Approval needed*\n\nTo continue, I need permission for:\n${actions}\n\nWork is paused until you choose.`,
            blocks: [
                {
                    type: 'section',
                    text: { type: 'mrkdwn', text: question ?? `🔐 *Approval needed*\n\nTo continue, I need permission for:\n${actions}` }
                },
                {
                    type: 'actions',
                    elements: questionButtons ? questionButtons.map(({ id, label }) => (
                        { type: 'button' as const, text: { type: 'plain_text' as const, text: label }, action_id: id })) : [
                        {
                            type: 'button',
                            text: { type: 'plain_text', text: 'Approve' },
                            style: 'primary',
                            action_id: `hitl:${request.taskId}:approve`
                        },
                        {
                            type: 'button',
                            text: { type: 'plain_text', text: 'Decline' },
                            style: 'danger',
                            action_id: `hitl:${request.taskId}:deny`
                        }
                    ]
                }
            ]
        })
        if (result.ts) {
            ctx.pendingHITL.set(request.taskId, {
                conversationId: request.conversationId,
                actions,
                slackChannelId,
                messageTs: result.ts,
                questionButtons,
                resolve: request.resolve,
            })
        }
    }, async (taskId, cancelled) => {
        const pending = ctx.pendingHITL.get(taskId)
        if (!pending) return
        ctx.pendingHITL.delete(taskId)
        await ctx.app.client.chat.update({ channel: pending.slackChannelId, ts: pending.messageTs,
            text: [pending.questionButtons ? (cancelled ? '⏹ Question closed.' : '✓ Answered in Cynosure.')
                : cancelled ? '⏹ Approval no longer needed.' : '✓ Approval answered in Cynosure.', pending.actions].filter(Boolean).join('\n\n'), blocks: [] })
    })
}

export async function handleHITLAction(ctx: SlackCtx, actionId: string, client: WebClient): Promise<void> {
    const action = parseHITLActionId(actionId)
    if (!action) return
    const pending = ctx.pendingHITL.get(action.taskId)
    if (!pending) return

    ctx.pendingHITL.delete(action.taskId)
    resolveChannelHITL(ctx.broadcast, pending, action.taskId, action.approved, 'Slack', undefined, action.option)

    const decision = pending.questionButtons ? channelQuestionOutcome(pending.questionButtons, actionId)
        : action.approved ? '✅ *Approved* — continuing…' : '❌ *Declined* — I’ll continue without these actions.'
    const statusText = [decision, pending.actions].filter(Boolean).join('\n\n')
    await client.chat.update({
        channel: pending.slackChannelId,
        ts: pending.messageTs,
        text: statusText,
        blocks: [{ type: 'section', text: { type: 'mrkdwn', text: statusText } }]
    }).catch(() => { })
}

export class SlackChannel implements ChannelProvider {
    app: App
    botToken: string
    appToken: string
    agentId: string
    channelId: string
    broadcast: BroadcastFn
    allowedAgentIds: string[]
    sessionIdleMs: number
    botUserId?: string
    readonly channelType = 'slack'
    agentOverride = new Map<string, string>()
    lastUsedAgent = new Map<string, string>()
    pendingHITL = new Map<string, PendingHITL>()
    conversationTargets = new Map<string, string>()
    targetLocks = new Map<string, Promise<void>>()
    conversationSendQueue = new Map<string, ConversationSendFn>()
    pendingAttachments = new Map<string, ChannelMedia>()
    activeTurns = new Map<string, ActiveChannelTurn>()

    private connected = false
    private errorMsg?: string
    private botUsername?: string
    private hitlUnsub?: () => void

    constructor(
        channelId: string,
        agentId: string,
        config: SlackConfig,
        broadcast: BroadcastFn
    ) {
        this.channelId = channelId
        this.agentId = agentId
        this.botToken = config.botToken
        this.appToken = config.appToken
        this.broadcast = broadcast
        this.allowedAgentIds = config.allowedAgentIds ?? []
        this.sessionIdleMs = sessionIdleMsFromConfig(config)

        this.app = new App({
            token: this.botToken,
            appToken: this.appToken,
            socketMode: true
        })
    }

    async start(): Promise<void> {
        const testResult = await this.test()
        if (!testResult.success) {
            this.connected = false
            this.errorMsg = testResult.error
            return
        }
        this.botUsername = testResult.username

        registerProjectListeners(this)

        this.app.message(async ({ message, client }) => {
            if (message.subtype) return
            const msg = message as SlackMessage
            if (!msg.user) return
            if (!msg.text?.trim() && !msg.files?.length) return

            handleMessage(this, msg, client).catch((err) => {
                console.error(`[Slack] Error handling message: ${(err as Error).message}`)
            })
        })

        this.app.action(/^hitl:.+/, async ({ action, ack, client }) => {
            await ack()
            if (action.type !== 'button') return
            const actionId = 'action_id' in action ? (action as { action_id: string }).action_id : ''
            await handleHITLAction(this, actionId, client).catch(() => { })
        })

        try {
            await this.app.start()
            this.connected = true
            this.errorMsg = undefined
            this.hitlUnsub = subscribeToHITL(this)
        } catch (err) {
            this.connected = false
            this.errorMsg = (err as Error).message
        }
    }

    async stop(): Promise<void> {
        this.connected = false
        this.hitlUnsub?.()
        this.hitlUnsub = undefined
        cancelExecutionsWhere((execution) => execution.channelId === this.channelId)
        this.conversationTargets.clear()
        this.targetLocks.clear()
        try { await this.app.stop() } catch { }
    }

    status(): ChannelStatus {
        return {
            connected: this.connected,
            error: this.errorMsg,
            username: this.botUsername
        }
    }

    async test(): Promise<{ success: boolean; username?: string; error?: string }> {
        try {
            const testApp = new App({
                token: this.botToken,
                appToken: this.appToken,
                socketMode: true
            })
            const authResult = await testApp.client.auth.test({ token: this.botToken })
            if (authResult.user_id) this.botUserId = authResult.user_id
            try { await testApp.stop() } catch { }
            return { success: true, username: (authResult.user as string) || (authResult.bot_id as string) || 'Slack Bot' }
        } catch (err) {
            return { success: false, error: (err as Error).message }
        }
    }

    async sendNotification(target: string, text: string): Promise<void> {
        if (!this.connected) return
        try {
            await sendLongSlackMessage(this.app.client, target, text)
        } catch (err) {
            console.error(`[Slack] sendNotification failed: ${(err as Error).message}`)
        }
    }

    homeConversation(target: string, create: boolean): { conversationId: string; agentId: string } | null {
        if (!target) return null
        return create ? resolveHomeConversation(this, target) : findHomeConversation(this, target)
    }

    isBusy(target: string): boolean {
        return isTargetBusy(this, target)
    }
}
