import { existsSync } from 'node:fs'
import { join, sep } from 'node:path'
import type Database from 'better-sqlite3'
import { getDb } from '../../db/database.js'
import { andLanceDbFilters, lanceDbEqFilter } from './lancedb-filter.js'
import { copyFileToFolder, deleteFile } from './memory-file-manager.js'
import {
    folderPathForDirectory,
    renameMemoryFolderDirectory,
    validateRelativePath,
    type MemoryFolderDirectoryRow,
} from './memory-folder-directories.js'
import { watchMemoryFolder } from './memory-folder-watcher.js'
import { cancelMemoryIndexJobsForFile } from './memory-index-jobs.js'
import { getActivePermanentMemoryTableName } from './memory-index-manifest.js'
import { updateMemoryDocumentLocation } from './memory-revisions.js'
import { getRAGStore } from './rag.js'

type FolderLocation = Pick<MemoryFolderDirectoryRow, 'id' | 'directory_path'>

/**
 * Move or rename a memory file. Its identity, revisions and search index move
 * along, so nothing has to be embedded again. The target must be free.
 */
export async function moveMemoryDocument(input: {
    source: FolderLocation
    fileName: string
    target: FolderLocation
    targetFileName: string
}): Promise<void> {
    const { source, fileName, target, targetFileName } = input
    if (source.id === target.id && fileName === targetFileName) return
    const sourcePath = join(source.directory_path, fileName)
    if (existsSync(join(target.directory_path, targetFileName))) throw new Error('A memory file with that name already exists in the target folder.')

    cancelMemoryIndexJobsForFile(source.id, fileName)
    // A file that is only in the index still moves there; the folder watcher cleans it up.
    if (existsSync(sourcePath)) {
        copyFileToFolder(sourcePath, target.directory_path, targetFileName)
        deleteFile(source.directory_path, fileName)
    }

    const rag = getRAGStore()
    const tableName = getActivePermanentMemoryTableName()
    const vectorsNamed = (name: string) => andLanceDbFilters(lanceDbEqFilter('folderId', source.id), lanceDbEqFilter('sourceFile', name))
    if (fileName !== targetFileName) {
        const filter = vectorsNamed(fileName)
        if (filter) await rag.updateSourceFile(tableName, filter, targetFileName)
    }
    if (source.id !== target.id) {
        const filter = vectorsNamed(targetFileName)
        if (filter) await rag.updateFolderId(tableName, filter, target.id)
    }

    const db = getDb()
    const documentId = db.prepare('SELECT document_id FROM memory_file_index WHERE category_id = ? AND file_name = ?')
        .pluck().get(source.id, fileName) as string | undefined
    // The folder watcher may have moved the entry already, after seeing the new file.
    if (!documentId) return
    db.prepare('UPDATE memory_file_index SET category_id = ?, file_name = ? WHERE document_id = ?').run(target.id, targetFileName, documentId)
    updateMemoryDocumentLocation(documentId, target.id, targetFileName)
}

/** Subfolders of a folder at any depth. */
export function listDescendantFolders(db: Database.Database, row: FolderLocation): MemoryFolderDirectoryRow[] {
    const prefix = row.directory_path.endsWith(sep) ? row.directory_path : row.directory_path + sep
    return db.prepare('SELECT * FROM memory_folders WHERE id != ? AND substr(directory_path, 1, length(?)) = ?')
        .all(row.id, prefix, prefix) as MemoryFolderDirectoryRow[]
}

/** Move or rename a folder with everything in it. Folder ids, and so all links to it, stay the same. */
export function moveMemoryFolder(db: Database.Database, row: MemoryFolderDirectoryRow, nextFolderPath: string): MemoryFolderDirectoryRow {
    const currentPath = folderPathForDirectory(row.directory_path)
    const nextPath = validateRelativePath(nextFolderPath)
    if (nextPath === currentPath) return row
    if (nextPath.startsWith(`${currentPath}/`)) throw new Error('A memory folder cannot be moved into itself.')

    const descendants = listDescendantFolders(db, row)
    const moved = renameMemoryFolderDirectory(row, nextPath)
    const children = descendants.map(child => ({
        id: child.id,
        directoryPath: `${moved.directory_path}${child.directory_path.slice(row.directory_path.length)}`,
    }))
    db.transaction(() => {
        db.prepare('UPDATE memory_folders SET name = ?, directory_path = ? WHERE id = ?').run(moved.name, moved.directory_path, row.id)
        for (const child of children) db.prepare('UPDATE memory_folders SET directory_path = ? WHERE id = ?').run(child.directoryPath, child.id)
    })()
    for (const child of children) watchMemoryFolder(child.id, child.directoryPath)
    return moved
}
