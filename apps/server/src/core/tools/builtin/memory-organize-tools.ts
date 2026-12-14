import { basename, extname } from 'node:path'
import { existsSync, readdirSync, rmdirSync } from 'node:fs'
import type { ToolDefinition, ToolResult } from '../../gateway/providers/base.provider.js'
import { getDb } from '../../../db/database.js'
import { expandMemoryFolderScope, getDefaultMemoryFolder, type MemoryFolderRef } from '../../memory/memory-folder-scope.js'
import {
    directoryPathForRelative,
    ensureMemoryFolderPath,
    folderPathForDirectory,
    isStandardMemoryFolder,
    parentFolderPath,
    validateRelativePath,
    type MemoryFolderDirectoryRow,
} from '../../memory/memory-folder-directories.js'
import { stopWatchingMemoryFolder } from '../../memory/memory-folder-watcher.js'
import { fileExists, readTextFile } from '../../memory/memory-file-manager.js'
import { moveMemoryDocument, moveMemoryFolder } from '../../memory/memory-organize.js'
import {
    createKnownMemoryFoldersLoader,
    findFolder,
    formatFolders,
    pickToolString,
    resolveMemoryFileRef,
    resolveTargetFolder,
    withMemoryDocumentLock,
    type MemoryToolOptions,
} from './memory-tools.js'

/** Tools that keep the memory tree in order; reading and writing content is in memory-tools.ts. */

const MAX_LISTED_FILES = 200
const MAX_FOLDER_DESCRIPTION_CHARS = 200

function failure(output: string): ToolResult {
    return { success: false, output }
}

function success(result: Record<string, unknown>): ToolResult {
    return { success: true, output: JSON.stringify(result), structuredContent: result }
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

function loadFolder(id: string): MemoryFolderDirectoryRow | undefined {
    return getDb().prepare('SELECT * FROM memory_folders WHERE id = ?').get(id) as MemoryFolderDirectoryRow | undefined
}

/** The run's folders; an unscoped run works in everything below the memory root. */
function scopeFolders(assignedFolders: MemoryFolderRef[]): MemoryFolderRef[] {
    if (assignedFolders.length) return assignedFolders
    const root = getDefaultMemoryFolder()
    return root ? expandMemoryFolderScope([root]) : []
}

function isWithin(folderPath: string, parent: string): boolean {
    return folderPath === parent || folderPath.startsWith(`${parent}/`)
}

/** Lists folders with their descriptions and, for one folder, the files in it. */
export function makeMemoryListTool(opts: MemoryToolOptions): ToolDefinition {
    const { assignedFolders = [] } = opts
    return {
        name: 'memory_list',
        execution: { readOnly: true },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        description:
            'Show how memory is organized. Without "folder" it lists all folders with descriptions and file counts; with "folder" it lists the files in that folder and its subfolders with their fileRef. ' +
            'Use memory_search to find facts; use this to decide where something belongs or to tidy up.',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                folder: { type: 'string', description: 'Folder path (e.g. "Projects/Acme"), name, or ID whose files to list.' },
            },
        },
        timeout: 15_000,
        execute: async (params: unknown) => {
            const folders = [...scopeFolders(assignedFolders)].sort((a, b) => (a.folderPath ?? '').localeCompare(b.folderPath ?? ''))
            if (!folders.length) return failure('No memory folders are selected.')
            const label = (folder: MemoryFolderRef) => folder.folderPath || folder.name
            const wanted = pickToolString(params, ['folder'])

            if (!wanted) {
                const countFiles = getDb().prepare('SELECT COUNT(*) FROM memory_file_index WHERE category_id = ?').pluck()
                return {
                    success: true,
                    output: folders.map(folder => {
                        const count = countFiles.get(folder.id) as number
                        const description = folder.description?.replace(/\s+/g, ' ').trim()
                        return `${label(folder)} (${count} file${count === 1 ? '' : 's'})${description ? `: ${description}` : ''}`
                    }).join('\n'),
                }
            }

            const match = findFolder(folders, wanted)
            if (!match) return failure(`Memory folder "${wanted}" was not found, or several share that name. Use one of these paths:\n${formatFolders(folders)}`)
            const listed = match.folderPath ? folders.filter(folder => isWithin(folder.folderPath ?? '', match.folderPath!)) : [match]
            const listFiles = getDb().prepare('SELECT document_ref, file_name FROM memory_file_index WHERE category_id = ? ORDER BY file_name')
            let remaining = MAX_LISTED_FILES
            let hidden = 0
            const sections = listed.map(folder => {
                const files = listFiles.all(folder.id) as { document_ref: string; file_name: string }[]
                const shown = files.slice(0, remaining)
                remaining -= shown.length
                hidden += files.length - shown.length
                return [`${label(folder)}:`, ...(files.length ? shown.map(file => `- ${file.file_name} [fileRef=${file.document_ref}]`) : ['- (no files)'])].join('\n')
            })
            if (hidden) sections.push(`…and ${hidden} more files. List a subfolder to see them.`)
            return { success: true, output: sections.join('\n') }
        },
    }
}

/** Moves or renames one memory file, keeping its fileRef and history. */
export function makeMemoryMoveTool(opts: MemoryToolOptions): ToolDefinition {
    const { assignedFolders = [] } = opts
    const getKnownFolders = createKnownMemoryFoldersLoader()
    return {
        name: 'memory_move',
        execution: { readOnly: false },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        description: 'Move a memory file to another folder, rename it, or both. Content, history and fileRef stay the same. It never replaces another file: when the name is taken, merge the two with memory_patch and delete the one left over.',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                fileRef: { type: 'string', description: 'Stable file reference from memory_search or memory_list.' },
                folder: { type: 'string', description: 'Folder to move it to: path (e.g. "Areas/Health"), name, or ID. A missing path is created. Omit to keep the folder.' },
                title: { type: 'string', description: 'New file name without extension. Omit to keep the name.' },
            },
            required: ['fileRef'],
        },
        timeout: 60_000,
        execute: async (params: unknown, signal?: AbortSignal) => {
            const fileRef = pickToolString(params, ['fileRef'])
            const folder = pickToolString(params, ['folder'])
            const title = pickToolString(params, ['title'])
            if (!folder && !title) return failure('Give a "folder", a "title", or both.')
            const initial = resolveMemoryFileRef(fileRef, assignedFolders, getKnownFolders)
            if ('error' in initial) return failure(initial.error)
            return withMemoryDocumentLock(initial.documentId, signal, async () => {
                const resolved = resolveMemoryFileRef(fileRef, assignedFolders, getKnownFolders)
                if ('error' in resolved) return failure(resolved.error)

                const extension = extname(resolved.fileName)
                const targetFileName = !title ? resolved.fileName : title.toLowerCase().endsWith(extension.toLowerCase()) ? title : `${title}${extension}`
                if (basename(targetFileName) !== targetFileName || targetFileName.includes('\\') || targetFileName.startsWith('.')) {
                    return failure('The title must be a plain, visible file name without path separators.')
                }
                opts.beforeDocumentMutation?.(resolved.documentId, readTextFile(resolved.directoryPath, resolved.fileName))
                signal?.throwIfAborted()

                let target = { folderId: resolved.folderId, folderName: resolved.folderName }
                if (folder) {
                    const found = await resolveTargetFolder(assignedFolders, folder, undefined, getKnownFolders)
                    if ('error' in found) return failure(found.error)
                    target = found
                }
                const source = loadFolder(resolved.folderId)
                const destination = loadFolder(target.folderId)
                if (!source || !destination) return failure('The memory folder is unavailable.')
                const from = `${resolved.folderName}/${resolved.fileName}`
                const to = `${target.folderName}/${targetFileName}`
                if (source.id === destination.id && targetFileName === resolved.fileName) {
                    return success({ status: 'unchanged', fileRef: resolved.documentRef, from, to })
                }
                if (fileExists(destination.directory_path, targetFileName)) {
                    return failure(`"${to}" already exists. Merge the two files with memory_patch, or choose another title.`)
                }
                await moveMemoryDocument({ source, fileName: resolved.fileName, target: destination, targetFileName })
                opts.onDocumentMutated?.(resolved.documentId)
                return success({ status: 'moved', fileRef: resolved.documentRef, from, to })
            })
        },
    }
}

/** Why a folder has to stay where it is, if it does. */
function fixedFolderReason(folder: MemoryFolderDirectoryRow, folderPath: string): string | undefined {
    if (folder.is_uncategorized === 1) return 'The memory root cannot be changed.'
    if (isStandardMemoryFolder(folderPath)) return `"${folderPath}" is part of the standard layout and stays where it is.`
    const project = getDb().prepare('SELECT name FROM projects WHERE memory_folder_id = ?').pluck().get(folder.id) as string | undefined
    if (project) return `"${folderPath}" is the memory folder of the project "${project}". It follows the project.`
    return undefined
}

/** Creates, describes, moves, renames and removes folders. Only empty folders can be removed. */
export function makeMemoryFolderTool(opts: MemoryToolOptions): ToolDefinition {
    const { assignedFolders = [] } = opts

    /** Keep the run's scope in step, since every memory tool of the run shares this list. */
    const refreshScope = (): void => {
        for (let index = assignedFolders.length - 1; index >= 0; index--) {
            const row = loadFolder(assignedFolders[index].id)
            if (!row) {
                assignedFolders.splice(index, 1)
                continue
            }
            Object.assign(assignedFolders[index], {
                name: row.name,
                description: row.description || undefined,
                folderPath: row.is_uncategorized === 1 ? '' : folderPathForDirectory(row.directory_path),
            })
        }
    }

    return {
        name: 'memory_folder',
        execution: { readOnly: false },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        description:
            'Organize memory folders. "create" adds a folder with a description, "update" changes its description or moves and renames it with everything inside, "delete" removes an empty folder. ' +
            'Use memory_move for single files.',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                action: { type: 'string', enum: ['create', 'update', 'delete'] },
                folder: { type: 'string', description: 'Folder path (e.g. "Areas/Health").' },
                newPath: { type: 'string', description: 'For update: the full new path, to move or rename the folder.' },
                description: { type: 'string', description: `For create and update: one short line on what belongs in the folder (up to ${MAX_FOLDER_DESCRIPTION_CHARS} characters). Required for create.` },
            },
            required: ['action', 'folder'],
        },
        timeout: 60_000,
        execute: async (params: unknown, signal?: AbortSignal) => {
            const action = pickToolString(params, ['action'])
            const wanted = pickToolString(params, ['folder'])
            const newPath = pickToolString(params, ['newPath'])
            const description = pickToolString(params, ['description'])
            if (!wanted) return failure('"folder" is required.')
            if (description.length > MAX_FOLDER_DESCRIPTION_CHARS) return failure(`Keep the description under ${MAX_FOLDER_DESCRIPTION_CHARS} characters.`)

            const db = getDb()
            const folders = scopeFolders(assignedFolders)
            const reaches = (folderPath: string) => folders.some(folder => !folder.folderPath || isWithin(folderPath, folder.folderPath))
            const outside = (folderPath: string) => failure(`"${folderPath}" is outside the selected memory folders.`)
            signal?.throwIfAborted()

            try {
                if (action === 'create') {
                    const folderPath = validateRelativePath(wanted)
                    if (!description) return failure('Describe what belongs in the new folder.')
                    if (!folderPath || !reaches(folderPath)) return outside(wanted)
                    // Also true for folders the user keeps out of this run's scope.
                    if (existsSync(directoryPathForRelative(folderPath))) return failure(`"${folderPath}" already exists.`)
                    const created = ensureMemoryFolderPath(db, folderPath)
                    db.prepare('UPDATE memory_folders SET description = ? WHERE id = ?').run(description, created.id)
                    if (assignedFolders.length) assignedFolders.push({ id: created.id, name: created.name, description, folderPath })
                    return success({ status: 'created', folder: folderPath })
                }

                const match = findFolder(folders, wanted)
                const row = match && loadFolder(match.id)
                if (!row) return failure(`Memory folder "${wanted}" was not found in the selected folders. Use memory_list to see the paths.`)
                const folderPath = row.is_uncategorized === 1 ? '' : folderPathForDirectory(row.directory_path)

                if (action === 'update') {
                    if (!newPath && !description) return failure('Give a "newPath", a "description", or both.')
                    let current = folderPath
                    if (newPath) {
                        const nextPath = validateRelativePath(newPath)
                        const fixed = fixedFolderReason(row, folderPath)
                        if (fixed) return failure(fixed)
                        if (!nextPath || !reaches(nextPath)) return outside(newPath)
                        // Register missing parents, so the tree is complete without waiting for the next scan.
                        ensureMemoryFolderPath(db, nextPath.startsWith(`${folderPath}/`) ? '' : parentFolderPath(nextPath) ?? '')
                        moveMemoryFolder(db, row, nextPath)
                        current = nextPath
                    }
                    if (description) db.prepare('UPDATE memory_folders SET description = ? WHERE id = ?').run(description, row.id)
                    refreshScope()
                    return success({ status: 'updated', folder: current, ...(current !== folderPath ? { previousFolder: folderPath } : {}) })
                }

                if (action === 'delete') {
                    const fixed = fixedFolderReason(row, folderPath)
                    if (fixed) return failure(fixed)
                    if (db.prepare('SELECT 1 FROM agent_memory_folders WHERE category_id = ?').get(row.id)) {
                        return failure(`"${folderPath}" is selected for an agent and cannot be deleted here.`)
                    }
                    const contents = existsSync(row.directory_path) ? readdirSync(row.directory_path) : []
                    // Deleted files are kept in the folder's trash, where the user can still restore them.
                    if (contents.length) {
                        return failure(contents.every(name => name.startsWith('.'))
                            ? `"${folderPath}" still holds deleted files in its trash. The user can empty it on the Memory page.`
                            : `"${folderPath}" is not empty. Move or delete its files and subfolders first.`)
                    }
                    stopWatchingMemoryFolder(row.id)
                    // Fails if something was added meanwhile, so nothing can be lost here.
                    if (existsSync(row.directory_path)) rmdirSync(row.directory_path)
                    db.prepare('DELETE FROM memory_folders WHERE id = ?').run(row.id)
                    refreshScope()
                    return success({ status: 'deleted', folder: folderPath })
                }
                return failure('"action" must be create, update or delete.')
            } catch (error) {
                return failure(errorMessage(error))
            }
        },
    }
}
