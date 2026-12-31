import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeDb, getDb } from '../../db/database.js'
import { HITLGate } from '../agent/hitl-gate.js'
import { getEventBus } from '../telemetry/event-bus.js'
import { addFileAccessRoot } from './builtin/file-access-policy.js'
import { makeFileTools } from './builtin/file-tools.js'
import { makeShellTool } from './builtin/shell-tool.js'

let home: string
let data: string
let previous: string | undefined

beforeEach(async () => {
    closeDb()
    previous = process.env.CYNOSURE_DATA_DIR
    home = realpathSync(mkdtempSync(join(tmpdir(), 'cynosure-private-')))
    process.env.CYNOSURE_DATA_DIR = join(home, 'cynosure')
    data = join(home, 'cynosure/data')
    mkdirSync(join(data, 'mcp-oauth/server'), { recursive: true })
    writeFileSync(join(data, 'mcp-oauth/server/tokens.json'), 'needle-token')
    writeFileSync(join(home, 'note.txt'), 'needle-note')
    symlinkSync(join(data, 'mcp-oauth'), join(home, 'link'))
    // The user allowed the whole home folder, with the data folder in it.
    await addFileAccessRoot(home)
})
afterEach(() => {
    closeDb()
    if (previous === undefined) delete process.env.CYNOSURE_DATA_DIR
    else process.env.CYNOSURE_DATA_DIR = previous
    rmSync(home, { recursive: true, force: true })
})

const run = (name: string, args: Record<string, unknown>) => makeFileTools().find((tool) => tool.name === name)!.execute(args)
const attempt = (name: string, args: Record<string, unknown>) => run(name, args).then((result) => result, (error: Error) => ({ success: false, output: error.message }))

describe('Cynosure\'s own keys', () => {
    it('cannot be opened by file tools, also through a link', async () => {
        for (const path of [join(data, 'sqlite/cynosure.db'), join(data, 'mcp-oauth/server/tokens.json'), join(home, 'link/server/tokens.json')]) {
            const result = await attempt('file_read', { path })
            expect(result.success).toBe(false)
            expect(JSON.stringify(result)).toContain('API keys and sign-ins')
        }
        expect((await run('file_read', { path: join(home, 'note.txt') })).success).toBe(true)
    })

    it('are left out of searches and archives of a folder above', async () => {
        const found = await run('file_grep', { path: home, pattern: 'needle' })
        expect(found.output).toContain('needle-note')
        expect(found.output).not.toContain('needle-token')

        const folder = join(home, 'cynosure')
        writeFileSync(join(folder, 'other.txt'), 'x')
        const zip = join(home, 'out.zip')
        expect((await run('file_archive', { action: 'create', filePaths: [folder], destination: zip })).success).toBe(true)
        const names = new AdmZip(zip).getEntries().map((entry) => entry.entryName)
        expect(names).toContain('cynosure/other.txt')
        expect(names.filter((name) => /sqlite|mcp-oauth/.test(name))).toEqual([])
    })

    it('do not move along with a folder', async () => {
        for (const [name, args] of [['file_move', { source: join(home, 'cynosure'), destination: join(home, 'moved') }], ['file_delete', { path: data, recursive: true }]] as const) {
            const result = await attempt(name, args)
            expect(result.success).toBe(false)
        }
        expect(statSync(join(data, 'mcp-oauth/server/tokens.json')).isFile()).toBe(true)
    })

    it('are refused by the shell even when the command was approved', async () => {
        const result = await makeShellTool({ projectDir: home }).execute({ command: `cat ${join(data, 'mcp-oauth/server/tokens.json')}`, explanation: 'Print it' })
        expect(result.success).toBe(false)
        expect(result.output).toContain('Blocked')
        expect(result.output).not.toContain('needle-token')
    })

    it.skipIf(process.platform === 'win32')('are closed to other users of the computer', () => {
        mkdirSync(join(data, 'sqlite'), { recursive: true, mode: 0o755 })
        getDb()
        expect(statSync(join(data, 'sqlite')).mode & 0o077).toBe(0)
    })
})

describe('approval of shell reads', () => {
    const tool = { ...makeShellTool(), namespaceId: 'builtin:shell', originalName: 'shell_execute' }
    const request = async (command: string, mode: string) => {
        const now = Date.now()
        getDb().prepare('INSERT OR REPLACE INTO conversations (id, title, permission_mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run('chat', 'c', mode, now, now)
        getDb().prepare("DELETE FROM settings WHERE key = 'fileAccessAllowedDirectories'").run()
        const asked: string[][] = []
        const stop = getEventBus().on('hitl:request', (event) => {
            const { toolCalls, resolve } = event as { toolCalls: Array<{ shell: { reasons: string[] } }>; resolve: (result: { approved: boolean }) => void }
            asked.push(toolCalls[0].shell.reasons)
            resolve({ approved: true })
        })
        try {
            const call = { id: 'x', type: 'function' as const, function: { name: 'shell_execute', arguments: JSON.stringify({ command, explanation: 'x' }) } }
            return { result: await new HITLGate().requestApproval('task', [call], undefined, 'chat', [tool]), asked }
        } finally { stop() }
    }

    it('asks in Ask mode, refuses in Read Only, and leaves reads in the scratchpad alone', async () => {
        const command = `cat ${join(home, 'note.txt')}`
        expect((await request(command, 'ask')).asked).toEqual([[`it reads \`${join(home, 'note.txt')}\`, outside the folders of this chat`]])
        const readOnly = await request(command, 'read-only')
        expect(readOnly.asked).toEqual([])
        expect(readOnly.result).toMatchObject({ approved: false, reason: expect.stringContaining('outside the folders of this chat') })
        expect(await request('ls -la && cat notes.txt', 'read-only')).toEqual({ result: { approved: true }, asked: [] })
    })
})
