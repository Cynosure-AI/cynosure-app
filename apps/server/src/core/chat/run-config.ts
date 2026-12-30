import type Database from 'better-sqlite3'
import type { AgentData, SubAgentAssignment } from '../agents/agent-store.js'
import type { ToolRegistry } from '../tools/tool-registry.js'
import type { ChatRunConfig, ChatSettingKey, ConversationExecutionConfig, ReasoningEffort } from '@shared/types'
import { folderPathForDirectory } from '../memory/memory-folder-directories.js'
import { expandMemoryFolderScope, type MemoryFolderRef } from '../memory/memory-folder-scope.js'
import { defaultAutoModes } from '../agent/execution-preset.js'

export interface ToolSelectionConfig {
    selectedToolKeys: string[]
    hasExplicitToolAllowlist: boolean
}

export interface PersistedChatConfigInput {
    selectedToolKeys: string[]
    requestedSubAgents?: SubAgentAssignment[]
    requestedMemoryFolderIds?: string[]
    systemPrompt?: string
    responseModel: string
    responseProvider: string
    thinkingEnabled: boolean
    reasoningEffort?: ReasoningEffort
    autoToolRouting: boolean
    autoMemory: boolean
    autoSelectedTools?: string[]
    changedSettings?: ChatSettingKey[]
}

const CHAT_SETTING_KEYS = new Set<ChatSettingKey>([
    'allowedTools', 'subAgents', 'memoryFolderIds', 'systemPrompt', 'model',
    'thinkingEnabled', 'reasoningEffort', 'autoToolRouting', 'autoMemory',
])

/** Undefined when it was never recorded, which is not the same as nothing changed. */
export function parseChangedSettings(value: unknown): ChatSettingKey[] | undefined {
    if (!Array.isArray(value)) return undefined
    return [...new Set(value)].filter((key): key is ChatSettingKey => CHAT_SETTING_KEYS.has(key as ChatSettingKey))
}

const REASONING_EFFORTS = new Set<ReasoningEffort>([
    'minimal', 'low', 'medium', 'high', 'xhigh', 'max',
])

function parseReasoningEffort(value: unknown): ReasoningEffort {
    return typeof value === 'string' && REASONING_EFFORTS.has(value as ReasoningEffort)
        ? value as ReasoningEffort
        : 'medium'
}

export function resolveToolSelection(
    toolRegistry: ToolRegistry,
    allowedTools?: string[],
    autoToolRouting?: boolean,
): ToolSelectionConfig {
    const selectedToolKeys = Array.isArray(allowedTools)
        ? Array.from(new Set(allowedTools)).filter((name) => toolRegistry.hasKey(name))
        : []

    return {
        selectedToolKeys,
        hasExplicitToolAllowlist: Array.isArray(allowedTools) && autoToolRouting !== true,
    }
}

export function resolveMemoryFolderOverrides(
    db: Database.Database,
    requestedSpaceIds?: string[],
): MemoryFolderRef[] | undefined {
    if (!Array.isArray(requestedSpaceIds)) return undefined

    const uniqueSpaceIds = Array.from(new Set(requestedSpaceIds.map((sid) => sid.trim()).filter(Boolean)))
    const selected = uniqueSpaceIds
        .map((sid) => db.prepare('SELECT id, name, description, directory_path, is_uncategorized FROM memory_folders WHERE id = ?').get(sid) as { id: string; name: string; description: string; directory_path: string; is_uncategorized: number } | undefined)
        .filter((row): row is { id: string; name: string; description: string; directory_path: string; is_uncategorized: number } => Boolean(row))
        .map((row) => ({
            id: row.id,
            name: row.name,
            ...(row.description?.trim() ? { description: row.description.trim() } : {}),
            folderPath: row.is_uncategorized === 1 ? '' : folderPathForDirectory(row.directory_path),
        }))
    return expandMemoryFolderScope(selected, db)
}

export function buildPersistedChatConfig(input: PersistedChatConfigInput): ConversationExecutionConfig {
    return {
        allowedTools: input.selectedToolKeys,
        subAgents: input.requestedSubAgents ?? [],
        memoryFolderIds: input.requestedMemoryFolderIds ?? [],
        systemPrompt: input.systemPrompt || '',
        model: input.responseModel,
        providerId: input.responseProvider,
        thinkingEnabled: input.thinkingEnabled,
        reasoningEffort: input.reasoningEffort ?? 'medium',
        autoToolRouting: input.autoToolRouting,
        autoMemory: input.autoMemory,
        ...(input.autoSelectedTools?.length ? { autoSelectedTools: input.autoSelectedTools } : {}),
        ...(input.changedSettings ? { changedSettings: input.changedSettings } : {}),
    }
}

export function buildInitialExecutionConfig(input: {
    agent?: AgentData | null
    memoryFolderIds?: string[]
} = {}): ConversationExecutionConfig {
    const agent = input.agent ?? null
    return {
        allowedTools: agent?.tools ? [...agent.tools] : [],
        subAgents: agent?.subAgents ? [...agent.subAgents] : [],
        memoryFolderIds: input.memoryFolderIds ?? [],
        systemPrompt: agent?.systemPrompt ?? '',
        model: agent?.model ?? '',
        providerId: agent?.providerId ?? '',
        thinkingEnabled: agent?.thinkingEnabled !== false,
        reasoningEffort: agent?.reasoningEffort ?? 'medium',
        ...defaultAutoModes(agent),
        changedSettings: [],
    }
}

/** The run request that repeats a conversation's saved settings, for turns no client starts. */
export function runConfigFromExecutionConfig(config: ConversationExecutionConfig): ChatRunConfig {
    return {
        model: config.model || undefined,
        providerOverride: config.providerId || undefined,
        allowedTools: config.allowedTools,
        systemPrompt: config.systemPrompt,
        subAgents: config.subAgents,
        memoryFolderIds: config.memoryFolderIds,
        thinkingEnabled: config.thinkingEnabled,
        reasoningEffort: config.reasoningEffort,
        autoToolRouting: config.autoToolRouting,
        autoMemory: config.autoMemory,
        autoRouterProviderId: config.autoRouterProviderId,
        autoRouterModel: config.autoRouterModel,
        changedSettings: config.changedSettings,
    }
}

function parseToolKeys(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : []
}

export function parseExecutionConfig(raw: string | null | undefined): ConversationExecutionConfig {
    if (!raw) return buildInitialExecutionConfig()
    const parsed = JSON.parse(raw) as Partial<ConversationExecutionConfig>
    const autoSelectedTools = parseToolKeys(parsed.autoSelectedTools)
    const changedSettings = parseChangedSettings(parsed.changedSettings)
    return {
        allowedTools: parseToolKeys(parsed.allowedTools),
        subAgents: Array.isArray(parsed.subAgents)
            ? parsed.subAgents.filter((value): value is SubAgentAssignment => (
                Boolean(value) && typeof value === 'object' && typeof value.agentId === 'string'
            ))
            : [],
        memoryFolderIds: Array.isArray(parsed.memoryFolderIds) ? parsed.memoryFolderIds.filter((value): value is string => typeof value === 'string') : [],
        systemPrompt: typeof parsed.systemPrompt === 'string' ? parsed.systemPrompt : '',
        model: typeof parsed.model === 'string' ? parsed.model : '',
        providerId: typeof parsed.providerId === 'string' ? parsed.providerId : '',
        thinkingEnabled: parsed.thinkingEnabled !== false,
        reasoningEffort: parseReasoningEffort(parsed.reasoningEffort),
        autoToolRouting: parsed.autoToolRouting === true,
        autoMemory: parsed.autoMemory === true,
        ...(typeof parsed.autoRouterProviderId === 'string' ? { autoRouterProviderId: parsed.autoRouterProviderId } : {}),
        ...(typeof parsed.autoRouterModel === 'string' ? { autoRouterModel: parsed.autoRouterModel } : {}),
        ...(autoSelectedTools.length ? { autoSelectedTools } : {}),
        ...(changedSettings ? { changedSettings } : {}),
    }
}
