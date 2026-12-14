import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { closeDb, getDb } from '../../../src/db/database.js'
import { getAgentMemory } from '../../../src/core/memory/agent-memory.js'
import { recordMemoryRevision } from '../../../src/core/memory/memory-revisions.js'
import { ensureMemoryFolderPath } from '../../../src/core/memory/memory-folder-directories.js'
import { expandMemoryFolderScope, type MemoryFolderRef } from '../../../src/core/memory/memory-folder-scope.js'
import { setEmbeddingService } from '../../../src/core/memory/embedding.js'
import { getActivePermanentMemoryTableName } from '../../../src/core/memory/memory-index-manifest.js'
import { getRAGStore } from '../../../src/core/memory/rag.js'
import { createProject } from '../../../src/core/projects/project-store.js'
import { makeMemoryFolderTool, makeMemoryListTool, makeMemoryMoveTool } from '../../../src/core/tools/builtin/memory-organize-tools.js'

vi.mock('../../../src/core/memory/memory-folder-watcher.js', () => ({ watchMemoryFolder: vi.fn(), stopWatchingMemoryFolder: vi.fn() }))

let directory: string
let memoryRoot: string

function addFile(folderPath: string, fileName: string, ref: string): string {
    const folder = ensureMemoryFolderPath(getDb(), folderPath)
    const hash = createHash('sha256').update(fileName).digest('hex')
    writeFileSync(join(folder.directory_path, fileName), fileName)
    getDb().prepare(`INSERT INTO memory_file_index(document_id, document_ref, category_id, file_name, content_hash, chunk_count, created_at)
        VALUES (?, ?, ?, ?, ?, 1, ?)`).run(ref, ref, folder.id, fileName, hash, Date.now())
    recordMemoryRevision({ documentId: ref, documentRef: ref, folderId: folder.id, fileName, content: fileName })
    return folder.id
}
const folderId = (folderPath: string) => getDb().prepare('SELECT id FROM memory_folders WHERE directory_path = ?').pluck().get(join(memoryRoot, ...folderPath.split('/'))) as string | undefined
const allMemory = () => expandMemoryFolderScope([{ id: 'uncategorized', name: 'Uncategorized', folderPath: '' }])

beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'cynosure-memory-organize-'))
    process.env.CYNOSURE_DATA_DIR = directory
    memoryRoot = join(directory, 'data', 'memories')
    getDb()
    for (const folderPath of ['User', 'Projects', 'Areas']) ensureMemoryFolderPath(getDb(), folderPath)
    vi.spyOn(getRAGStore(), 'updateSourceFile').mockResolvedValue(undefined as never)
    vi.spyOn(getRAGStore(), 'updateFolderId').mockResolvedValue(undefined as never)
})
afterEach(() => {
    vi.restoreAllMocks()
    closeDb()
    delete process.env.CYNOSURE_DATA_DIR
    rmSync(directory, { recursive: true, force: true })
})

describe('memory_list', () => {
    test('shows paths with descriptions, and the files of one folder with their subfolders', async () => {
        addFile('Areas/Health', 'Sleep.md', 'sleep#aaaaaa')
        addFile('Areas/Health/Training', 'Running.md', 'running#bbbbbb')
        getDb().prepare("UPDATE memory_folders SET description = 'Body and mind' WHERE id = ?").run(folderId('Areas/Health'))
        const tool = makeMemoryListTool({ assignedFolders: allMemory() })

        const tree = (await tool.execute({})).output
        expect(tree).toContain('Areas/Health (1 file): Body and mind')
        expect(tree).toContain('Areas/Health/Training (1 file)')
        const files = (await tool.execute({ folder: 'Areas/Health' })).output
        expect(files).toContain('- Sleep.md [fileRef=sleep#aaaaaa]')
        expect(files).toContain('- Running.md [fileRef=running#bbbbbb]')
    })
})

describe('memory_move', () => {
    test('moves and renames a file into a new folder and keeps its identity', async () => {
        addFile('Areas', 'Acme notes.md', 'acme#aaaaaa')
        const result = await makeMemoryMoveTool({ assignedFolders: allMemory() })
            .execute({ fileRef: 'acme#aaaaaa', folder: 'Projects/Acme', title: 'Architecture' })

        expect(result.structuredContent).toEqual({ status: 'moved', fileRef: 'acme#aaaaaa', from: 'Areas/Acme notes.md', to: 'Projects/Acme/Architecture.md' })
        expect(existsSync(join(memoryRoot, 'Areas', 'Acme notes.md'))).toBe(false)
        expect(readFileSync(join(memoryRoot, 'Projects', 'Acme', 'Architecture.md'), 'utf8')).toBe('Acme notes.md')
        expect(getAgentMemory().getDocumentReference(folderId('Projects/Acme')!, 'Architecture.md')).toMatchObject({ documentId: 'acme#aaaaaa', revisionNumber: 1 })
        expect(getDb().prepare("SELECT category_id, file_name, status FROM memory_documents WHERE document_id = 'acme#aaaaaa'").get())
            .toEqual({ category_id: folderId('Projects/Acme'), file_name: 'Architecture.md', status: 'active' })
    })

    test('takes the search index along without embedding again', async () => {
        vi.restoreAllMocks()
        const source = addFile('Areas', 'Old.md', 'old#aaaaaa')
        const rag = getRAGStore()
        const table = getActivePermanentMemoryTableName()
        const { fingerprint } = setEmbeddingService({ baseUrl: 'http://127.0.0.1:1/v1', model: 'test', dimensions: 2 }, false).profile
        await rag.initialize(join(directory, 'vectors'))
        try {
            const chunk = { text: 'x', searchText: 'x', vector: [1, 0], source: 'permanent', chunkIndex: 0, createdAt: 1, embeddingProfileFingerprint: fingerprint }
            await rag.addDocuments(table, [
                { ...chunk, id: 'moved', sourceFile: 'Old.md', folderId: source },
                { ...chunk, id: 'other', sourceFile: 'Other.md', folderId: source },
            ], 2)
            await makeMemoryMoveTool({ assignedFolders: allMemory() }).execute({ fileRef: 'old#aaaaaa', folder: 'User', title: 'New' })

            const rows = await rag.listDocuments(table)
            expect(rows.find(row => row.id === 'moved')).toMatchObject({ folderId: folderId('User'), sourceFile: 'New.md' })
            expect(rows.find(row => row.id === 'other')).toMatchObject({ folderId: source, sourceFile: 'Other.md' })
        } finally {
            await rag.close()
        }
    })

    test('never replaces another file and stays inside the selected folders', async () => {
        addFile('Areas', 'Notes.md', 'one#aaaaaa')
        addFile('Projects', 'Notes.md', 'two#bbbbbb')
        const taken = await makeMemoryMoveTool({ assignedFolders: allMemory() }).execute({ fileRef: 'one#aaaaaa', folder: 'Projects' })
        expect(taken).toMatchObject({ success: false, output: expect.stringContaining('already exists') })

        const onlyAreas: MemoryFolderRef[] = [{ id: folderId('Areas')!, name: 'Areas', folderPath: 'Areas' }]
        const outside = await makeMemoryMoveTool({ assignedFolders: onlyAreas }).execute({ fileRef: 'one#aaaaaa', folder: 'User' })
        expect(outside).toMatchObject({ success: false, output: expect.stringContaining('outside') })
        expect((await makeMemoryMoveTool({ assignedFolders: allMemory() }).execute({ fileRef: 'one#aaaaaa', title: '../escape' })).success).toBe(false)
        expect(readFileSync(join(memoryRoot, 'Areas', 'Notes.md'), 'utf8')).toBe('Notes.md')
        expect(readFileSync(join(memoryRoot, 'Projects', 'Notes.md'), 'utf8')).toBe('Notes.md')
    })
})

describe('memory_folder', () => {
    test('creates described folders, and moves one with its contents in the same run', async () => {
        const scope = allMemory()
        const tool = makeMemoryFolderTool({ assignedFolders: scope })
        expect((await tool.execute({ action: 'create', folder: 'Areas/Sport' })).success).toBe(false)
        expect((await tool.execute({ action: 'create', folder: 'Areas/Sport', description: 'Training and events' })).success).toBe(true)
        const id = addFile('Areas/Sport/Running', 'Plan.md', 'plan#aaaaaa')

        const moved = await tool.execute({ action: 'update', folder: 'Areas/Sport', newPath: 'Areas/Health/Sport' })
        expect(moved.structuredContent).toEqual({ status: 'updated', folder: 'Areas/Health/Sport', previousFolder: 'Areas/Sport' })
        expect(folderId('Areas/Health/Sport/Running')).toBe(id)
        expect(folderId('Areas/Health')).toBeDefined()
        expect(existsSync(join(memoryRoot, 'Areas', 'Health', 'Sport', 'Running', 'Plan.md'))).toBe(true)
        expect(scope.some(folder => folder.folderPath === 'Areas/Health/Sport')).toBe(true)
        expect((await tool.execute({ action: 'update', folder: 'Areas/Health/Sport', newPath: 'Areas/Health/Sport/Old' })).success).toBe(false)
    })

    test('protects the layout, project folders and anything that is not empty', async () => {
        const project = createProject({ name: 'Acme' })
        addFile('Areas/Home', 'Plants.md', 'plants#aaaaaa')
        ensureMemoryFolderPath(getDb(), 'Areas/Empty')
        const tool = makeMemoryFolderTool({ assignedFolders: allMemory() })
        const output = async (params: object) => {
            const result = await tool.execute(params)
            expect(result.success).toBe(false)
            return result.output
        }

        expect(await output({ action: 'update', folder: 'Areas', newPath: 'Life' })).toContain('standard layout')
        expect(await output({ action: 'delete', folder: 'Projects/Acme' })).toContain('project "Acme"')
        expect(await output({ action: 'delete', folder: 'Areas/Home' })).toContain('not empty')
        expect(await output({ action: 'create', folder: '../outside', description: 'x' })).toContain('cannot contain')
        expect(folderId('Projects/Acme')).toBe(project.memoryFolderId)

        expect((await tool.execute({ action: 'delete', folder: 'Areas/Empty' })).success).toBe(true)
        expect(existsSync(join(memoryRoot, 'Areas', 'Empty'))).toBe(false)
        expect(folderId('Areas/Empty')).toBeUndefined()
    })

    test('does not open a folder the user keeps out of the run', async () => {
        const secret = ensureMemoryFolderPath(getDb(), 'Areas/Secret')
        getDb().prepare('UPDATE memory_folders SET auto_memory_excluded = 1 WHERE id = ?').run(secret.id)
        const scope = allMemory()
        const tool = makeMemoryFolderTool({ assignedFolders: scope })

        expect((await tool.execute({ action: 'create', folder: 'Areas/Secret', description: 'mine' })).success).toBe(false)
        expect((await tool.execute({ action: 'update', folder: 'Areas/Secret', description: 'mine' })).success).toBe(false)
        expect(scope.some(folder => folder.id === secret.id)).toBe(false)
    })
})
