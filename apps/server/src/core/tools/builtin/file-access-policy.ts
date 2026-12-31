import { whileWaitingForUser } from '../../agent/work-timeout.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import { getDb } from '../../../db/database.js'
import { getEventBus } from '../../telemetry/event-bus.js'
import { getProjectForConversation } from '../../projects/project-store.js'
import { getConversationMediaDir } from '../../media/media-files.js'
import { ensureScratchpad, getScratchpadDir, getSessionContentDir } from '../conversation-folders.js'
import { isPrivateDataPath, PRIVATE_DATA_REASON, privateDataPaths } from '../private-data.js'
import type { ShellPathScope } from './shell-read-paths.js'

const SETTINGS_KEY = 'fileAccessAllowedDirectories'

function isWithin(parent: string, child: string): boolean {
    const relative = path.relative(parent, child)
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

export function listFileAccessRoots(): string[] {
    const row = getDb().prepare('SELECT value_json FROM settings WHERE key = ?').get(SETTINGS_KEY) as { value_json: string } | undefined
    if (!row) return []
    try {
        const parsed: unknown = JSON.parse(row.value_json)
        return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : []
    } catch {
        return []
    }
}

const fileAccessScope = new AsyncLocalStorage<{ conversationId: string }>()

/** Run file-access checks on behalf of a conversation so its project directory is allowed. */
export function runInFileAccessScope<T>(conversationId: string | undefined, fn: () => T): T {
    return conversationId ? fileAccessScope.run({ conversationId }, fn) : fn()
}

/** The conversation a file tool is running for, if any. */
export function getFileAccessConversationId(): string | undefined {
    return fileAccessScope.getStore()?.conversationId
}

/** Folders granted only to the conversation in scope: its project directory, if it has one, and its scratchpad. */
export function listScopedFileAccessRoots(conversationId = fileAccessScope.getStore()?.conversationId): string[] {
    if (!conversationId) return []
    let rootPath: string | undefined
    try { rootPath = getProjectForConversation(conversationId)?.rootPath } catch { /* no database */ }
    return [...(rootPath ? [rootPath] : []), getScratchpadDir(conversationId)]
}

/** Where relative paths and shell commands start: the project directory, or the scratchpad without one. */
export function getWorkingDirectory(conversationId = fileAccessScope.getStore()?.conversationId): string {
    return listScopedFileAccessRoots(conversationId)[0] ?? process.cwd()
}

/** Saved folders plus folders granted to the conversation in scope. */
export function listEffectiveFileAccessRoots(): string[] {
    const roots = listFileAccessRoots()
    return [...roots, ...listScopedFileAccessRoots().filter((root) => !roots.includes(root))]
}

/** What a shell command of the conversation in scope may read without asking. `cwd` is the one the call names. */
export function getShellPathScope(cwd?: string): ShellPathScope {
    const conversationId = getFileAccessConversationId()
    const start = getWorkingDirectory(conversationId)
    return {
        cwd: path.resolve(start, cwd ?? '.'),
        // Saved outputs and downloads belong to the conversation, and the model gets their paths.
        roots: [...listEffectiveFileAccessRoots(), ...(conversationId ? [getSessionContentDir(conversationId), getConversationMediaDir(conversationId)] : [start])],
        privatePaths: privateDataPaths(),
    }
}

function saveRoots(roots: string[]): void {
    getDb().prepare('INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)').run(SETTINGS_KEY, JSON.stringify(roots))
}

export async function addFileAccessRoot(input: string): Promise<string[]> {
    if (!input?.trim() || !path.isAbsolute(input)) throw new Error('Enter an absolute folder path.')
    const canonical = await fs.realpath(input.trim())
    if (!(await fs.stat(canonical)).isDirectory()) throw new Error('The path must be a directory.')
    const roots = listFileAccessRoots()
    if (!roots.includes(canonical)) roots.push(canonical)
    saveRoots(roots)
    return roots
}

export function removeFileAccessRoot(input: string): string[] {
    const roots = listFileAccessRoots()
    const next = roots.filter(root => root !== input)
    if (next.length === roots.length) throw new Error('Folder is not in the allowlist.')
    saveRoots(next)
    return next
}

export class FileAccessDeniedError extends Error {
    constructor(public readonly requestedPath: string, public readonly suggestedFolder: string) {
        super(`Access denied. Path is outside allowed directories: ${requestedPath}`)
    }
}

async function isWithinReal(root: string, resolved: string): Promise<boolean> {
    return isWithin(await fs.realpath(root).catch(() => root), resolved)
}

/** The real path of a file a tool names, with links resolved. Throws when it is outside the allowed folders. */
export async function resolveFileAccessPath(input: string): Promise<string> {
    if (!input?.trim()) throw new Error('Path is required.')
    const conversationId = getFileAccessConversationId()
    const absolute = path.resolve(getWorkingDirectory(conversationId), input)
    if (conversationId && isWithin(getScratchpadDir(conversationId), absolute)) ensureScratchpad(conversationId)
    let resolved = absolute
    try {
        resolved = await fs.realpath(absolute)
    } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code !== 'ENOENT') throw error
        const missing: string[] = []
        let cursor = absolute
        while (true) {
            try {
                resolved = path.join(await fs.realpath(cursor), ...missing.reverse())
                break
            } catch (parentError) {
                if (typeof parentError === 'object' && parentError !== null && 'code' in parentError && parentError.code !== 'ENOENT') throw parentError
                if ((await fs.lstat(cursor).catch(() => null))?.isSymbolicLink()) {
                    throw new Error(`Cannot access a broken symbolic link: ${cursor}`)
                }
                const parent = path.dirname(cursor)
                if (parent === cursor) throw new Error(`No existing parent directory found for path: ${input}`)
                missing.push(path.basename(cursor))
                cursor = parent
            }
        }
    }
    if (isPrivateDataPath(resolved)) throw new Error(`Access denied: ${input}. ${PRIVATE_DATA_REASON}.`)
    // The model gets the paths of its saved tool outputs, so opening one needs no folder permission.
    const savedOutputs = conversationId ? [getSessionContentDir(conversationId)] : []
    for (const root of [...listEffectiveFileAccessRoots(), ...savedOutputs]) {
        if (await isWithinReal(root, resolved)) return resolved
    }
    const stats = await fs.stat(resolved).catch(() => null)
    let folder = stats?.isDirectory() ? resolved : path.dirname(resolved)
    while (!(await fs.stat(folder).catch(() => null))?.isDirectory()) {
        const parent = path.dirname(folder)
        if (parent === folder) break
        folder = parent
    }
    throw new FileAccessDeniedError(input, folder)
}

export async function requestFileAccess(input: {
    path: string
    folder: string
    toolName: string
    conversationId: string
    signal?: AbortSignal
    toolArguments?: Record<string, unknown>
}): Promise<boolean> {
    const taskId = randomUUID()
    const eventBus = getEventBus()
    const approved = await whileWaitingForUser(new Promise<boolean>((resolve, reject) => {
        if (input.signal?.aborted) {
            reject(new Error('File access request was cancelled.'))
            return
        }
        const onAbort = () => {
            eventBus.emit('hitl:cancel-request', { taskId, conversationId: input.conversationId })
            reject(new Error('File access request was cancelled.'))
        }
        input.signal?.addEventListener('abort', onAbort, { once: true })
        eventBus.emit('hitl:request', {
            taskId,
            conversationId: input.conversationId,
            toolCalls: [{
                id: taskId,
                type: 'function',
                function: { name: 'file_access_permission', arguments: JSON.stringify(input.toolArguments ?? { path: input.path, folder: input.folder, tool: input.toolName }) },
                fileAccess: { path: input.path, folder: input.folder, toolName: input.toolName },
            }],
            resolve: (result: { approved: boolean }) => {
                input.signal?.removeEventListener('abort', onAbort)
                resolve(result.approved)
            },
        })
    }))
    if (approved) await addFileAccessRoot(input.folder)
    return approved
}

/** Collect the paths a native file tool will access. */
export function getFileToolPaths(toolName: string, args: Record<string, unknown>): string[] {
    const paths: string[] = []
    const addPath = (value: unknown) => { if (typeof value === 'string') paths.push(value) }
    if (toolName === 'file_read') {
        addPath(args.path)
        if (Array.isArray(args.paths)) args.paths.forEach(addPath)
    } else if (toolName === 'file_move' || toolName === 'file_merge' || toolName === 'directory_merge') {
        addPath(args.source)
        addPath(args.destination)
    } else if (toolName === 'file_archive') {
        if (args.action === 'create') {
            if (Array.isArray(args.filePaths)) args.filePaths.forEach(addPath)
            addPath(args.destination)
        } else {
            addPath(args.archivePath)
            if (typeof args.destination === 'string') addPath(args.destination)
            else if (typeof args.archivePath === 'string') {
                const archive = args.archivePath
                addPath(path.join(path.dirname(archive), path.basename(archive, path.extname(archive))))
            }
        }
    } else {
        addPath(args.path)
    }
    return paths
}

/** True when the folder card will approve this specific invocation. */
export async function fileToolNeedsFolderApproval(toolName: string, args: Record<string, unknown>): Promise<boolean> {
    for (const requestedPath of getFileToolPaths(toolName, args)) {
        try { await resolveFileAccessPath(requestedPath) }
        catch (error) {
            if (error instanceof FileAccessDeniedError) return true
        }
    }
    return false
}

/** True when a file tool touches nothing but the scratchpad of the conversation in scope, with links resolved. */
export async function isScratchpadOnlyCall(toolName: string, args: Record<string, unknown>): Promise<boolean> {
    const conversationId = getFileAccessConversationId()
    const paths = getFileToolPaths(toolName, args)
    if (!conversationId || !paths.length) return false
    try {
        for (const requestedPath of paths) {
            if (!await isWithinReal(getScratchpadDir(conversationId), await resolveFileAccessPath(requestedPath))) return false
        }
        return true
    } catch {
        return false
    }
}

/** Ask for missing folder permissions before the file tool's execution timer starts. */
export async function preflightFileToolAccess(input: {
    toolName: string
    arguments: Record<string, unknown>
    conversationId: string
    signal?: AbortSignal
}): Promise<void> {
    const paths = getFileToolPaths(input.toolName, input.arguments)
    for (const requestedPath of paths) {
        input.signal?.throwIfAborted()
        const prompted = new Set<string>()
        for (;;) {
            try {
                await resolveFileAccessPath(requestedPath)
                break
            } catch (error) {
                if (!(error instanceof FileAccessDeniedError)) throw error
                if (prompted.has(error.suggestedFolder)) throw error
                prompted.add(error.suggestedFolder)
                const approved = await requestFileAccess({
                    path: error.requestedPath,
                    folder: error.suggestedFolder,
                    toolName: input.toolName,
                    conversationId: input.conversationId,
                    signal: input.signal,
                    toolArguments: input.arguments,
                })
                if (!approved) throw new Error(`Access to ${error.suggestedFolder} was denied by the user.`)
            }
        }
    }
}
