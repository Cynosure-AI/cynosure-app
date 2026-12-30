import { ref, computed, watch, type Ref, type ComputedRef } from 'vue'
import { useAgentStore } from '../stores/agent-runtime.store'
import { useAgentDefinitionsStore } from '../stores/agent-definitions.store'
import type { AgentDefinition } from '../api/types'
import type { Conversation, DisplayMessage } from '../stores/chat.store'
import { useCynoStore } from '../stores/cyno.store'
import type { ChatSettingKey, ConversationExecutionConfig, CynoProfile, CynoProfileView, ReasoningEffort } from '@shared/types'
import { SK_ACTIVE_AGENT } from '../utils/storage-keys'
import { syncPrefsToElectron } from '../utils/electron-prefs'
import { isAutoManagedBuiltInToolName, isBuiltInNamespaceId } from '../utils/internal-tools'

interface ChatPreset {
    tools: string[]
    subAgentIds: string[]
    memoryFolderIds: string[]
    systemPrompt: string
    thinkingEnabled: boolean
    reasoningEffort: ReasoningEffort
    autoToolRouting: boolean
    autoMemory: boolean
    modelOverride: string | null
    providerOverride: string | null
}

type PresetSettingKey = Exclude<ChatSettingKey, 'model'>

/** Where a preset holds each setting. The model is compared separately, since unset means the agent's. */
const PRESET_FIELDS = {
    allowedTools: 'tools',
    subAgents: 'subAgentIds',
    memoryFolderIds: 'memoryFolderIds',
    systemPrompt: 'systemPrompt',
    thinkingEnabled: 'thinkingEnabled',
    reasoningEffort: 'reasoningEffort',
    autoToolRouting: 'autoToolRouting',
    autoMemory: 'autoMemory',
} as const satisfies Record<PresetSettingKey, keyof ChatPreset>
const PRESET_SETTING_KEYS = Object.keys(PRESET_FIELDS) as PresetSettingKey[]

/** The names the override fields use, also shown to the user. */
const SETTING_LABELS: Record<ChatSettingKey, string> = {
    allowedTools: 'Tools',
    subAgents: 'Sub-agents',
    memoryFolderIds: 'Memory',
    systemPrompt: 'Instructions',
    // One control sets both.
    thinkingEnabled: 'Reasoning',
    reasoningEffort: 'Reasoning',
    autoToolRouting: 'Automatic tools',
    autoMemory: 'Automatic memory',
    model: 'Model / provider',
}

export interface ChatAgentConfigApi {
    activeAgentId: Ref<string | null>
    sessionModelOverride: Ref<string | null>
    sessionProviderOverride: Ref<string | null>
    sessionSystemPrompt: Ref<string>
    sessionThinkingEnabled: Ref<boolean>
    sessionReasoningEffort: Ref<ReasoningEffort>
    sessionAutoToolRouting: Ref<boolean>
    sessionAutoMemory: Ref<boolean>
    selectedToolNames: Ref<string[]>
    sessionSubAgentIds: Ref<string[]>
    sessionMemoryFolderIds: Ref<string[]>
    sessionMemorySelectionInitialized: Ref<boolean>
    /** The settings the user changed for this chat. */
    changedSettings: ComputedRef<ChatSettingKey[]>
    differsFromDefaults: ComputedRef<boolean>
    hasAgentOverrides: ComputedRef<boolean>
    agentOverrideFields: ComputedRef<string[]>
    cynoOverrideFields: ComputedRef<string[]>
    hasCynoOverrides: ComputedRef<boolean>
    defaultToolNames: ComputedRef<string[]>
    usesDefaultMemory(): boolean
    resetChangedField(field: string): void
    setSelectedToolNames(names: string[]): void
    resetToDefaults(): void
    applyOverridesToAgent(): Promise<void>
    setActiveAgent(id: string | null): Promise<void>
    setConversationAgent(id: string | null): void
    restoreConversationConfig(config: ConversationExecutionConfig): void
    setSessionModel(model: string | null, providerId?: string | null): void
    setSessionReasoningEffort(effort: ReasoningEffort | 'off'): void
    syncAgentBaseline(): void
    ensureCynoPreset(): void
}

function arraysEqual(a: string[], b: string[]): boolean {
    if (a.length !== b.length) return false
    const sorted1 = [...a].sort()
    const sorted2 = [...b].sort()
    return sorted1.every((v, i) => v === sorted2[i])
}

function sameSetting(key: PresetSettingKey, a: Partial<ChatPreset>, b: Partial<ChatPreset>): boolean {
    const field = PRESET_FIELDS[key]
    const [left, right] = [a[field], b[field]]
    return Array.isArray(left) && Array.isArray(right) ? arraysEqual(left, right) : left === right
}

function copySetting(key: PresetSettingKey, from: ChatPreset, to: Partial<ChatPreset>): void {
    const field = PRESET_FIELDS[key]
    const value = from[field]
    Object.assign(to, { [field]: Array.isArray(value) ? [...value] : value })
}

function presetsEqualWithoutProviderModel(a: ChatPreset, b: ChatPreset): boolean {
    return PRESET_SETTING_KEYS.every((key) => sameSetting(key, a, b))
}

function loadStoredValue(key: string): string | null {
    try {
        return localStorage.getItem(key) || null
    } catch {
        return null
    }
}

/** A profile's model choice as session overrides; empty means the app default. */
function profileModel(profile: CynoProfile | null): { model: string | null; providerId: string | null } {
    return { model: profile?.model || null, providerId: profile?.providerId || null }
}

function persistStoredValue(key: string, value: string | null): void {
    try {
        if (value) {
            localStorage.setItem(key, value)
        } else {
            localStorage.removeItem(key)
        }
    } catch {
        // Storage can be unavailable in hardened browser contexts.
    }
}

export function useChatAgentConfig(
    activeConversationId: Ref<string | null>,
    messages: Ref<DisplayMessage[]>,
    conversations: Ref<Conversation[]>,
    loadConversations: () => Promise<void>,
    projectFolder: () => string | null = () => null,
): ChatAgentConfigApi {
    const agentStore = useAgentStore()
    // Cyno's profile holds the defaults for chats without an agent ("Cyno chats").
    const cyno = useCynoStore()

    const activeAgentId = ref<string | null>(
        loadStoredValue(SK_ACTIVE_AGENT) || sessionStorage.getItem(SK_ACTIVE_AGENT) || null
    )
    const sessionModelOverride = ref<string | null>(activeAgentId.value ? null : profileModel(cyno.profile).model)
    const sessionProviderOverride = ref<string | null>(activeAgentId.value ? null : profileModel(cyno.profile).providerId)
    const sessionSystemPrompt = ref<string>('')
    const sessionThinkingEnabled = ref<boolean>(true)
    const sessionReasoningEffort = ref<ReasoningEffort>('medium')
    const sessionAutoToolRouting = ref<boolean>(!activeAgentId.value)
    const sessionAutoMemory = ref<boolean>(true)
    const selectedToolNames = ref<string[]>([])
    const sessionSubAgentIds = ref<string[]>([])
    const sessionMemoryFolderIds = ref<string[]>([])
    const sessionMemorySelectionInitialized = ref<boolean>(false)
    /**
     * What this chat has without the user's changes: the defaults it started
     * with, or what a reopened chat was saved with. A setting that still has this
     * value was not changed by the user, even if the agent's default has moved on.
     * Settings a reopened chat was saved with as changed are left out.
     */
    const baseline = ref<Partial<ChatPreset>>(currentPreset())
    /** The baseline's tools, including those that are unavailable right now. */
    let baselineToolNames: string[] = []

    function setBaseline(preset: Partial<ChatPreset>, toolNames: string[]): void {
        baseline.value = { ...preset }
        baselineToolNames = [...toolNames]
    }

    function filterToolsForChatContext(names: string[], _hasAgent = Boolean(activeAgentId.value)): string[] {
        return [...names]
    }

    function selectableToolKeys(): Set<string> {
        return new Set(
            agentStore.availableTools
                .filter((tool) => !(isBuiltInNamespaceId(tool.namespace.id) && isAutoManagedBuiltInToolName(tool.name)))
                .map((tool) => tool.key)
        )
    }

    /** Cyno's default tools (resolved by the server), limited to tools that are available once they are known. */
    function cynoDefaultToolKeys(profile: CynoProfileView | null = cyno.profile): string[] {
        const tools = profile?.effective.tools ?? []
        if (!agentStore.availableTools.length) return [...tools]
        const availableKeys = selectableToolKeys()
        return tools.filter((key) => availableKeys.has(key))
    }

    watch(() => agentStore.availableTools, () => {
        if (!agentStore.availableTools.length) return
        const availableKeys = selectableToolKeys()
        const usable = (names: string[]) => normalizeToolKeys(names).filter((name) => availableKeys.has(name))
        // An untouched selection gets its tools back when their server returns.
        const untouched = arraysEqual(selectedToolNames.value, baseline.value.tools ?? [])
        if (baseline.value.tools) baseline.value.tools = usable(baselineToolNames)
        const next = untouched && baseline.value.tools ? [...baseline.value.tools] : usable(selectedToolNames.value)
        if (!arraysEqual(next, selectedToolNames.value)) selectedToolNames.value = next
    }, { deep: true })

    function defaultFolders(ids: string[]): string[] {
        const folder = projectFolder()
        return folder && !ids.includes(folder) ? [...ids, folder] : [...ids]
    }

    /** Cyno's defaults, with unset tools and memory as the server resolved them. */
    function cynoDefaultPreset(profile: CynoProfileView | null = cyno.profile): ChatPreset {
        return {
            tools: cynoDefaultToolKeys(profile),
            subAgentIds: profile?.subAgents.map((assignment) => assignment.agentId) ?? [],
            memoryFolderIds: profile?.memoryFolders?.length === 0 ? [] : defaultFolders(profile?.effective.memoryFolders ?? []),
            systemPrompt: profile?.systemPrompt ?? '',
            thinkingEnabled: profile?.thinkingEnabled ?? true,
            reasoningEffort: profile?.reasoningEffort ?? 'medium',
            autoToolRouting: profile?.autoToolRouting ?? true,
            autoMemory: profile?.autoMemory ?? true,
            modelOverride: null,
            providerOverride: null,
        }
    }

    function currentPreset(): ChatPreset {
        return {
            tools: [...selectedToolNames.value],
            subAgentIds: [...sessionSubAgentIds.value],
            memoryFolderIds: [...sessionMemoryFolderIds.value],
            systemPrompt: sessionSystemPrompt.value,
            thinkingEnabled: sessionThinkingEnabled.value,
            reasoningEffort: sessionReasoningEffort.value,
            autoToolRouting: sessionAutoToolRouting.value,
            autoMemory: sessionAutoMemory.value,
            modelOverride: sessionModelOverride.value,
            providerOverride: sessionProviderOverride.value,
        }
    }

    function applyPreset(preset: ChatPreset): void {
        selectedToolNames.value = filterToolsForChatContext(preset.tools)
        sessionSubAgentIds.value = [...preset.subAgentIds]
        sessionMemoryFolderIds.value = [...preset.memoryFolderIds]
        sessionMemorySelectionInitialized.value = true
        sessionSystemPrompt.value = preset.systemPrompt
        sessionThinkingEnabled.value = preset.thinkingEnabled
        sessionReasoningEffort.value = preset.reasoningEffort
        sessionAutoToolRouting.value = preset.autoToolRouting
        sessionAutoMemory.value = preset.autoMemory
        sessionModelOverride.value = preset.modelOverride
        sessionProviderOverride.value = preset.providerOverride
    }

    function restoreCynoModelSelection(): void {
        const { model, providerId } = profileModel(cyno.profile)
        sessionModelOverride.value = model
        sessionProviderOverride.value = providerId
    }

    function agentPreset(id: string): { preset: ChatPreset; model: string | null; providerId: string | null } {
        const agentDefs = useAgentDefinitionsStore()
        const agent = agentDefs.get(id)
        return {
            preset: {
                tools: agent?.tools?.length ? comparableAgentTools(agent.tools) : [],
                subAgentIds: agent?.subAgents?.map(s => s.agentId) ?? [],
                memoryFolderIds: defaultFolders(agent?.memoryFolders ?? []),
                systemPrompt: agent?.systemPrompt || '',
                thinkingEnabled: agent?.thinkingEnabled !== false,
                reasoningEffort: agent?.reasoningEffort || 'medium',
                autoToolRouting: agent?.autoToolRouting === true,
                autoMemory: agent?.autoMemory === true,
                modelOverride: null,
                providerOverride: null,
            },
            model: agent?.model || null,
            providerId: agent?.providerId || null,
        }
    }

    function ensureCynoPreset(): void {
        if (!activeAgentId.value && !sessionMemorySelectionInitialized.value) syncAgentBaseline()
    }

    function setSelectedToolNames(names: string[]): void {
        const availableKeys = selectableToolKeys()
        const seen = new Set<string>()
        selectedToolNames.value = names.filter((name) => {
            if (!availableKeys.has(name) || seen.has(name)) return false
            seen.add(name)
            return true
        })
    }

    /** Move the settings the user has not changed to the current defaults. */
    function followDefaults(): void {
        const next = currentPreset()
        const defaults = currentDefaults()
        for (const key of PRESET_SETTING_KEYS) {
            if (sameSetting(key, next, baseline.value)) copySetting(key, defaults, next)
        }
        applyPreset(next)
        setBaseline(defaults, defaultToolKeys())
    }

    /**
     * Cyno's defaults changed (profile loaded or edited, default memory known).
     * A new chat, or one still on the old defaults, moves to the new ones.
     */
    function refreshCynoDefaults(previousDefault: ChatPreset): void {
        if (activeAgentId.value) return
        if (!activeConversationId.value || presetsEqualWithoutProviderModel(currentPreset(), previousDefault)) followDefaults()
    }

    /** Provider and model a preset runs with; unset falls back to the agent's. */
    function agentModel(preset: Partial<ChatPreset>): string {
        const { model, providerId } = agentPreset(activeAgentId.value!)
        return JSON.stringify([
            preset.providerOverride ?? providerId,
            preset.providerOverride && !preset.modelOverride ? null : preset.modelOverride ?? model,
        ])
    }

    const changedSettings = computed<ChatSettingKey[]>(() => {
        const current = currentPreset()
        const defaults = currentDefaults()
        const changed: ChatSettingKey[] = PRESET_SETTING_KEYS.filter((key) =>
            !sameSetting(key, current, defaults) && !sameSetting(key, current, baseline.value))
        // Cyno's model is saved to its profile when picked, so it is never a change of the chat.
        if (activeAgentId.value
            && agentModel(current) !== agentModel(defaults)
            && agentModel(current) !== agentModel(baseline.value)) changed.push('model')
        return changed
    })

    /** Also true for settings the user did not change, such as a default that was edited after this chat. */
    const differsFromDefaults = computed(() => {
        const defaults = currentDefaults()
        return !presetsEqualWithoutProviderModel(currentPreset(), defaults)
            || Boolean(activeAgentId.value && agentModel(currentPreset()) !== agentModel(defaults))
    })

    const changedFields = computed(() => [...new Set(changedSettings.value.map((key) => SETTING_LABELS[key]))])
    const cynoOverrideFields = computed(() => activeAgentId.value ? [] : changedFields.value)
    const agentOverrideFields = computed(() => activeAgentId.value ? changedFields.value : [])
    const hasAgentOverrides = computed(() => agentOverrideFields.value.length > 0)
    const hasCynoOverrides = computed(() => cynoOverrideFields.value.length > 0)

    /** What the current agent, or Cyno, starts a chat with. */
    function currentDefaults(): ChatPreset {
        return activeAgentId.value ? agentPreset(activeAgentId.value).preset : cynoDefaultPreset()
    }

    /** The chat's memory is exactly the default, so it can move with the chat's project. */
    function usesDefaultMemory(): boolean {
        return sameSetting('memoryFolderIds', currentPreset(), currentDefaults())
    }

    /** The default tools as saved, including those that are unavailable right now. */
    function defaultToolKeys(): string[] {
        return activeAgentId.value
            ? useAgentDefinitionsStore().get(activeAgentId.value)?.tools ?? []
            : cyno.profile?.effective.tools ?? []
    }

    const defaultToolNames = computed(() => currentDefaults().tools)

    /** Put one setting, as named in the override fields, back to the agent's default. */
    function resetChangedField(field: string): void {
        const preset = currentPreset()
        const defaults = currentDefaults()
        for (const key of PRESET_SETTING_KEYS) {
            if (SETTING_LABELS[key] !== field) continue
            copySetting(key, defaults, preset)
            copySetting(key, defaults, baseline.value)
            if (key === 'allowedTools') baselineToolNames = [...defaultToolKeys()]
        }
        applyPreset(preset)
    }

    /** Put every setting back to the agent's defaults. Cyno keeps the chat's model, which is no change. */
    function resetToDefaults(): void {
        const defaults = currentDefaults()
        applyPreset(activeAgentId.value ? defaults : {
            ...defaults,
            modelOverride: sessionModelOverride.value,
            providerOverride: sessionProviderOverride.value,
        })
        setBaseline(defaults, defaultToolKeys())
    }

    /** The project's folder belongs to the chat's project, so it is not saved to the agent. */
    function foldersToSave(ownFolders: string[]): string[] {
        const projectOnly = projectFolder()
        const folders = sessionMemoryFolderIds.value.filter((id) => id !== projectOnly || ownFolders.includes(id))
        return folders.length ? folders : [...sessionMemoryFolderIds.value]
    }

    /** Save the user's changes in this chat as the defaults of its agent, or of Cyno. */
    async function applyOverridesToAgent(): Promise<void> {
        const changed = new Set(changedSettings.value)
        if (!changed.size) return
        const agentId = activeAgentId.value
        const agentDefs = useAgentDefinitionsStore()
        const agent = agentId ? agentDefs.get(agentId) : null
        const saved = currentPreset()
        const updates: Partial<Pick<AgentDefinition, 'tools' | 'subAgents' | 'memoryFolders' | 'systemPrompt' | 'thinkingEnabled'
            | 'reasoningEffort' | 'autoToolRouting' | 'autoMemory' | 'providerId' | 'model'>> = {}
        if (changed.has('allowedTools')) updates.tools = saved.tools
        if (changed.has('subAgents')) updates.subAgents = saved.subAgentIds.map((id) => ({ agentId: id }))
        if (changed.has('memoryFolderIds')) {
            updates.memoryFolders = foldersToSave((agentId ? agent?.memoryFolders : cyno.profile?.effective.memoryFolders) ?? [])
        }
        if (changed.has('systemPrompt')) updates.systemPrompt = saved.systemPrompt
        if (changed.has('thinkingEnabled')) updates.thinkingEnabled = saved.thinkingEnabled
        if (changed.has('reasoningEffort')) updates.reasoningEffort = saved.reasoningEffort
        if (changed.has('autoToolRouting')) updates.autoToolRouting = saved.autoToolRouting
        if (changed.has('autoMemory')) updates.autoMemory = saved.autoMemory
        if (changed.has('model')) {
            const currentProviderId = agent?.providerId || null
            const nextProviderId = saved.providerOverride ?? currentProviderId
            if (nextProviderId !== currentProviderId) updates.providerId = nextProviderId ?? ''
            // A provider-only override deliberately means "use that provider's
            // default". Persist an empty model instead of pairing the new provider
            // with the agent's previous model.
            updates.model = saved.providerOverride && !saved.modelOverride ? '' : saved.modelOverride ?? agent?.model ?? ''
        }

        if (agentId) await agentDefs.update(agentId, updates)
        else await cyno.update(updates)
        // Meanwhile another chat may have been opened.
        if (activeAgentId.value !== agentId) return
        // What was saved is the default now, no longer a change of this chat.
        for (const key of changed) {
            if (key === 'model') continue
            copySetting(key, saved, baseline.value)
            if (key === 'allowedTools') baselineToolNames = [...saved.tools]
        }
        if (changed.has('model')
            && sessionModelOverride.value === saved.modelOverride
            && sessionProviderOverride.value === saved.providerOverride) {
            sessionModelOverride.value = null
            sessionProviderOverride.value = null
        }
    }

    /** Start from the defaults of the current agent, or Cyno. */
    function syncAgentBaseline(): void {
        const defaults = currentDefaults()
        applyPreset(defaults)
        if (!activeAgentId.value) restoreCynoModelSelection()
        setBaseline(defaults, defaultToolKeys())
    }

    function applyAgentSelection(id: string | null): void {
        activeAgentId.value = id
        if (id) sessionStorage.setItem(SK_ACTIVE_AGENT, id)
        else sessionStorage.removeItem(SK_ACTIVE_AGENT)
        persistStoredValue(SK_ACTIVE_AGENT, id)
        syncAgentBaseline()
        syncPrefsToElectron()
    }

    async function setActiveAgent(id: string | null) {
        applyAgentSelection(id)
        activeConversationId.value = null
        messages.value = []
        agentStore.setActiveViewConversation(null)
        await loadConversations()
    }

    function setConversationAgent(id: string | null): void {
        applyAgentSelection(id)
    }

    function normalizeToolKeys(names: string[], hasAgent = Boolean(activeAgentId.value)): string[] {
        const tools = agentStore.availableTools
        // Before the tools are known, keep the names; the watch above sorts them out.
        if (!tools.length) return [...new Set(names)]
        const byKey = new Set(tools.map((tool) => tool.key))
        const byName = new Map<string, string[]>()
        for (const tool of tools) {
            for (const name of [tool.name, tool.executionName]) {
                const keys = byName.get(name) ?? []
                keys.push(tool.key)
                byName.set(name, keys)
            }
        }

        const seen = new Set<string>()
        const normalized: string[] = []
        for (const name of names) {
            const key = byKey.has(name)
                ? name
                : ((byName.get(name)?.length === 1) ? byName.get(name)![0] : null)
            if (!key || seen.has(key)) continue
            seen.add(key)
            normalized.push(key)
        }
        return filterToolsForChatContext(normalized, hasAgent)
    }

    function comparableAgentTools(names: string[]): string[] {
        if (!agentStore.availableTools.length) return [...new Set(names)]
        const selectableKeys = new Set(
            agentStore.availableTools
                .filter((tool) => !(isBuiltInNamespaceId(tool.namespace.id) && isAutoManagedBuiltInToolName(tool.name)))
                .map((tool) => tool.key)
        )
        return normalizeToolKeys(names, true).filter((name) => selectableKeys.has(name))
    }

    function restoreConversationConfig(config: ConversationExecutionConfig): void {
        const activeAgent = activeAgentId.value ? useAgentDefinitionsStore().get(activeAgentId.value) : null
        const restoredModel = config.model || null
        const restoredProviderId = config.providerId || null
        const matchesAgentModel = Boolean(activeAgent) &&
            restoredModel === (activeAgent?.model || null) &&
            restoredProviderId === (activeAgent?.providerId || null)
        const preset: ChatPreset = {
            tools: normalizeToolKeys(config.allowedTools),
            subAgentIds: config.subAgents.map((subAgent) => subAgent.agentId),
            memoryFolderIds: [...config.memoryFolderIds],
            systemPrompt: config.systemPrompt,
            thinkingEnabled: config.thinkingEnabled,
            reasoningEffort: config.reasoningEffort || 'medium',
            autoToolRouting: config.autoToolRouting,
            autoMemory: config.autoMemory,
            modelOverride: activeAgent && matchesAgentModel ? null : restoredModel,
            providerOverride: activeAgent && matchesAgentModel ? null : restoredProviderId,
        }

        applyPreset(preset)
        const unchanged: Partial<ChatPreset> = { ...preset }
        const changed = config.changedSettings ?? unrecordedChanges(config, preset)
        for (const key of changed) {
            if (key !== 'model') {
                delete unchanged[PRESET_FIELDS[key]]
                continue
            }
            delete unchanged.modelOverride
            delete unchanged.providerOverride
        }
        setBaseline(unchanged, config.allowedTools)
    }

    /**
     * The changes in a chat saved before they were recorded: everything, except
     * what the server itself wrote there. That is tools found by automatic routing
     * and the model a run resolved to for an agent without one.
     */
    function unrecordedChanges(config: ConversationExecutionConfig, preset: ChatPreset): ChatSettingKey[] {
        const defaultTools = currentDefaults().tools
        const onlyAddedTools = config.autoToolRouting && defaultTools.every((key) => preset.tools.includes(key))
        const agentHasModel = Boolean(activeAgentId.value && useAgentDefinitionsStore().get(activeAgentId.value)?.model)
        return [
            ...PRESET_SETTING_KEYS.filter((key) => key !== 'allowedTools' || !onlyAddedTools),
            ...(agentHasModel ? ['model' as const] : []),
        ]
    }

    function setSessionModel(model: string | null, providerId?: string | null): void {
        if (activeAgentId.value) {
            const agentDefs = useAgentDefinitionsStore()
            const activeAgent = agentDefs.get(activeAgentId.value)
            if (!model && providerId) {
                // Preserve a provider-only override even when it is the same
                // provider as the agent. This is distinct from agent default.
                sessionProviderOverride.value = providerId
                sessionModelOverride.value = null
                return
            }
            const nextProviderId = providerId || activeAgent?.providerId || null
            sessionProviderOverride.value = nextProviderId !== (activeAgent?.providerId || null) ? nextProviderId : null
            sessionModelOverride.value = (model || null) !== (activeAgent?.model || null) ? (model || null) : null
            return
        }

        sessionModelOverride.value = model || null
        sessionProviderOverride.value = providerId || null
        // The model picked in a Cyno chat stays Cyno's model for later chats and channels.
        const current = profileModel(cyno.profile)
        if (current.model !== sessionModelOverride.value || current.providerId !== sessionProviderOverride.value) {
            void cyno.update({ model: sessionModelOverride.value ?? '', providerId: sessionProviderOverride.value ?? '' })
                .catch(() => { /* The chat keeps its selection; the default updates on the next successful save. */ })
        }
    }

    function setSessionReasoningEffort(effort: ReasoningEffort | 'off'): void {
        sessionThinkingEnabled.value = effort !== 'off'
        if (effort !== 'off') sessionReasoningEffort.value = effort
    }

    watch(() => cyno.profile, (next, previous) => {
        const previousModel = profileModel(previous ?? null)
        refreshCynoDefaults(cynoDefaultPreset(previous ?? null))
        // A Cyno chat still on the old default model follows the new one.
        if (!activeAgentId.value
            && sessionModelOverride.value === previousModel.model
            && sessionProviderOverride.value === previousModel.providerId) {
            restoreCynoModelSelection()
        }
    })

    // A new chat follows edits of its agent, as it does for Cyno. A saved chat keeps its settings.
    watch(() => activeAgentId.value ? useAgentDefinitionsStore().get(activeAgentId.value) : null, (next, previous) => {
        if (next && next.id === previous?.id && !activeConversationId.value) followDefaults()
    })

    return {
        activeAgentId,
        sessionModelOverride,
        sessionProviderOverride,
        sessionSystemPrompt,
        sessionThinkingEnabled,
        sessionReasoningEffort,
        sessionAutoToolRouting,
        sessionAutoMemory,
        selectedToolNames,
        sessionSubAgentIds,
        sessionMemoryFolderIds,
        sessionMemorySelectionInitialized,
        changedSettings,
        differsFromDefaults,
        hasAgentOverrides,
        agentOverrideFields,
        cynoOverrideFields,
        hasCynoOverrides,
        defaultToolNames,
        usesDefaultMemory,
        resetChangedField,
        setSelectedToolNames,
        resetToDefaults,
        applyOverridesToAgent,
        setActiveAgent,
        setConversationAgent,
        restoreConversationConfig,
        setSessionModel,
        setSessionReasoningEffort,
        syncAgentBaseline,
        ensureCynoPreset,
    }
}
