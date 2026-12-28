import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { existsSync, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { closeDb, getDb } from '../../db/database.js'
import { HITLGate } from '../agent/hitl-gate.js'
import { setPermissionMode } from '../chat/permission-mode.js'
import type { ToolDefinition } from '../gateway/providers/base.provider.js'
import { toFileUrl } from '../media/media-files.js'
import { createProject } from '../projects/project-store.js'
import { getEventBus } from '../telemetry/event-bus.js'
import { preflightFileToolAccess, runInFileAccessScope } from './builtin/file-access-policy.js'
import { makeFileTools } from './builtin/file-tools.js'
import { makeShellTool } from './builtin/shell-tool.js'
import { buildScratchpadPrompt, deleteAllConversationFolders, deleteConversationFolders, ensureScratchpad, getScratchpadDir, getSessionContentDir } from './conversation-folders.js'
import { limitToolOutput } from './session-content.js'

let sandbox: string
let previousDataDir: string | undefined

beforeEach(async () => {
    closeDb()
    previousDataDir = process.env.CYNOSURE_DATA_DIR
    sandbox = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'cynosure-scratchpad-')))
    process.env.CYNOSURE_DATA_DIR = sandbox
    for (const id of ['c1', 'c2']) addConversation(id)
})

afterEach(async () => {
    closeDb()
    if (previousDataDir === undefined) delete process.env.CYNOSURE_DATA_DIR
    else process.env.CYNOSURE_DATA_DIR = previousDataDir
    await fs.rm(sandbox, { recursive: true, force: true })
})

function addConversation(id: string, projectId: string | null = null) {
    getDb().prepare('INSERT INTO conversations (id, title, project_id, created_at, updated_at) VALUES (?, ?, ?, 1, 1)').run(id, id, projectId)
}

const fileTools = () => makeFileTools().map((tool) => ({ ...tool, namespaceId: 'builtin:files', originalName: tool.name }))

function runFileTool(name: string, args: Record<string, unknown>, conversationId = 'c1') {
    return runInFileAccessScope(conversationId, () => fileTools().find((tool) => tool.name === name)!.execute(args))
}

/** What the user is asked for when the assistant makes this call: nothing, the tool, or a folder. Everything is declined. */
async function askedFor(name: string, args: Record<string, unknown>, options: { gate?: HITLGate; tools?: ToolDefinition[] } = {}): Promise<string> {
    const { gate = new HITLGate(), tools = fileTools() } = options
    let asked = 'nothing'
    const unsubscribe = getEventBus().on('hitl:request', (event) => {
        const request = event as { toolCalls: Array<{ function: { name: string } }>; resolve: (result: { approved: boolean }) => void }
        asked = request.toolCalls[0].function.name === 'file_access_permission' ? 'folder' : 'tool'
        request.resolve({ approved: false })
    })
    try {
        const call = { id: 'call', type: 'function' as const, function: { name, arguments: JSON.stringify(args) } }
        const result = await gate.requestApproval('task', [call], undefined, 'c1', tools)
        if (!result.approved) return asked === 'nothing' ? 'refused' : asked
        await runInFileAccessScope('c1', () => preflightFileToolAccess({ toolName: name, arguments: args, conversationId: 'c1' })).catch(() => undefined)
        return asked
    } finally {
        unsubscribe()
    }
}

describe('scratchpad approvals', () => {
    test('file tools work there without asking, also to overwrite and delete', async () => {
        const scratchpad = getScratchpadDir('c1')
        expect(await askedFor('file_write', { path: 'notes.txt', content: 'x' })).toBe('nothing')
        expect(await askedFor('file_write', { path: path.join(scratchpad, 'notes.txt'), content: 'x', overwrite: true })).toBe('nothing')
        expect(await askedFor('file_delete', { path: path.join(scratchpad, 'old'), recursive: true })).toBe('nothing')
        expect(await askedFor('attachment_export', { attachmentId: 'img-1', path: scratchpad })).toBe('nothing')
    })

    test('anything that reaches outside still asks', async () => {
        const scratchpad = ensureScratchpad('c1')
        const project = path.join(sandbox, 'repo')
        await fs.mkdir(project)
        getDb().prepare('UPDATE conversations SET project_id = ? WHERE id = ?')
            .run(createProject({ name: 'Repo', rootPath: project, createMemoryFolder: false }).id, 'c1')
        await fs.symlink(project, path.join(scratchpad, 'link'), 'junction')

        expect(await askedFor('file_write', { path: path.join(project, 'a.txt'), content: 'x' })).toBe('tool')
        expect(await askedFor('file_write', { path: path.join(scratchpad, 'link', 'a.txt'), content: 'x' })).toBe('tool')
        expect(await askedFor('file_write', { path: path.join(scratchpad, '..', '..', 'a.txt'), content: 'x' })).toBe('folder')
        expect(await askedFor('file_move', { source: path.join(project, 'a.txt'), destination: path.join(scratchpad, 'a.txt') })).toBe('tool')
        expect(await askedFor('file_write', { path: path.join(getScratchpadDir('c2'), 'a.txt'), content: 'x' })).toBe('folder')
    })

    test('shell commands follow the normal rules', async () => {
        const shell = { ...makeShellTool({ conversationId: 'c1' }), namespaceId: 'builtin:shell', originalName: 'shell_execute' }
        expect(await askedFor('shell_execute', { command: 'touch a.txt', explanation: 'Create a.txt' }, { tools: [shell] })).toBe('tool')
    })

    test('a tool set to Ask still asks, and Read Only still refuses', async () => {
        const gate = new HITLGate()
        gate.setAutoApprove('file_write', false)
        expect(await askedFor('file_write', { path: 'a.txt', content: 'x' }, { gate })).toBe('tool')
        setPermissionMode('c1', 'read-only')
        expect(await askedFor('file_delete', { path: 'a.txt' })).toBe('refused')
    })
})

describe('working in the scratchpad', () => {
    test('relative paths and shell commands start in the same folder', async () => {
        expect((await runFileTool('file_write', { path: 'note.txt', content: 'from a file tool' })).success).toBe(true)
        const shell = await makeShellTool({ conversationId: 'c1' }).execute({ command: 'cat note.txt', explanation: 'Print note.txt' })
        expect(shell.output).toContain('from a file tool')
        expect(existsSync(getScratchpadDir('c2'))).toBe(false)
    })

    test('in a project both start in the project directory', async () => {
        const dir = path.join(sandbox, 'repo')
        await fs.mkdir(dir)
        addConversation('p1', createProject({ name: 'Repo', rootPath: dir, createMemoryFolder: false }).id)
        await runFileTool('file_write', { path: 'note.txt', content: 'x' }, 'p1')
        expect(existsSync(path.join(dir, 'note.txt'))).toBe(true)
        const shell = await makeShellTool({ projectDir: dir, conversationId: 'p1' }).execute({ command: 'cat note.txt', explanation: 'Print note.txt' })
        expect(shell.success, shell.output).toBe(true)
        expect(buildScratchpadPrompt('p1', dir)).not.toContain('shell commands start there')
    })

    test('an attachment is exported into a scratchpad that did not exist yet, under its own name', async () => {
        const stored = path.join(sandbox, 'photo.jpg')
        await fs.writeFile(stored, 'jpeg-bytes')
        getDb().prepare("INSERT INTO messages (id, conversation_id, role, content, content_blocks_json, created_at) VALUES ('m1', 'c1', 'user', '', ?, 1)")
            .run(JSON.stringify([{ type: 'image', mediaId: 'x', url: toFileUrl(stored) }]))
        const result = await runFileTool('attachment_export', { attachmentId: 'photo.jpg', path: getScratchpadDir('c1') })
        expect(result.success, result.output).toBe(true)
        expect(await fs.readFile(path.join(getScratchpadDir('c1'), 'photo.jpg'), 'utf8')).toBe('jpeg-bytes')
    })

    test('a saved output comes with its path only for runs with a shell, and can be opened there', async () => {
        const output = 'line of text\n'.repeat(5000)
        const file = path.join(getSessionContentDir('c1'), 'out-1.txt')
        expect((await limitToolOutput({ conversationId: 'c1', toolName: 'list', output, showPath: true })).output).toContain(file)
        expect((await limitToolOutput({ conversationId: 'c1', toolName: 'list', output })).output).not.toContain(getSessionContentDir('c1'))
        expect(await askedFor('file_read', { path: file, limit: 1 })).toBe('nothing')
        expect((await runFileTool('file_read', { path: file, limit: 1 })).output).toContain('line of text')
        expect((await runFileTool('file_read', { path: file }, 'c2')).success).toBe(false)
    })
})

test('the folders go with their conversation, but not what they link to', async () => {
    const kept = path.join(sandbox, 'kept')
    await fs.mkdir(kept)
    await fs.writeFile(path.join(kept, 'file.txt'), 'x')
    await fs.symlink(kept, path.join(ensureScratchpad('c1'), 'link'), 'junction')
    ensureScratchpad('c2')
    await limitToolOutput({ conversationId: 'c1', toolName: 'list', output: 'line of text\n'.repeat(5000) })

    await deleteConversationFolders('c1')
    expect([getScratchpadDir('c1'), getSessionContentDir('c1'), getScratchpadDir('c2')].map((dir) => existsSync(dir))).toEqual([false, false, true])
    expect(existsSync(path.join(kept, 'file.txt'))).toBe(true)

    await deleteAllConversationFolders()
    expect(existsSync(getScratchpadDir('c2'))).toBe(false)
})
