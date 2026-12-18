import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { closeDb, getDb } from '../../db/database.js'
import { materializeFileAttachments } from '../media/file-attachments.js'
import { persistUserTurn, storeInputMedia, userTurnContent } from './user-turn.js'

// A 1×1 transparent PNG.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

let directory: string
beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'cynosure-user-turn-'))
    vi.stubEnv('CYNOSURE_DATA_DIR', directory)
    getDb().prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('chat', 'Chat', 0, 0)").run()
})
afterEach(() => {
    closeDb()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
})

describe('storing inline media', () => {
    test('an image is stored as a conversation file; nothing sent stores nothing', async () => {
        const [url] = await storeInputMedia('image', [PNG], 'chat')
        expect(url).toMatch(/^\/api\/files\?path=.*\.png$/)
        expect(await storeInputMedia('image', undefined, 'chat')).toEqual([])
    })

    test('a stopped turn does not keep going with the inline data', async () => {
        const controller = new AbortController()
        controller.abort()
        await expect(storeInputMedia('image', [PNG], 'chat', controller.signal)).rejects.toThrow()
    })
})

describe('what the model sees', () => {
    test('plain text stays plain', () => {
        expect(userTurnContent({ text: 'hello', images: [], audio: [] })).toBe('hello')
    })

    test('text, then file text, then each image and clip after its attachment label', async () => {
        const [file] = await materializeFileAttachments([{ name: 'notes.txt', content: 'file body' }], 'chat')
        const [imageUrl] = await storeInputMedia('image', [PNG], 'chat')

        const parts = userTurnContent({
            text: 'look',
            files: [file],
            images: [{ dataUrl: PNG, storedUrl: imageUrl }],
            audio: [{ dataUrl: 'data:audio/ogg;base64,AA' }],
        })

        expect(parts).toEqual([
            { type: 'text', text: 'look' },
            { type: 'text', text: expect.stringMatching(/^\[Attached file: notes\.txt .*\]\nfile body$/) },
            { type: 'text', text: expect.stringMatching(/^\[Attached image: attachmentId: img-[0-9a-f]{6}\]$/) },
            { type: 'image_url', image_url: { url: PNG } },
            // Unstored audio has no handle to export, so it carries no label.
            { type: 'audio_url', audio_url: { url: 'data:audio/ogg;base64,AA' } },
        ])
    })
})

describe('saving the message', () => {
    test('persists memory choices before recording review eligibility', () => {
        const db = getDb()
        persistUserTurn(db, vi.fn(), { id: 'excluded', conversationId: 'chat', content: 'private', memoryFolderIds: [] })
        persistUserTurn(db, vi.fn(), { id: 'included', conversationId: 'chat', content: 'public', memoryFolderIds: ['uncategorized'] })
        expect(db.prepare('SELECT message_id FROM dream_message_events').all()).toEqual([{ message_id: 'included' }])
    })


    test('saves it with its files, touches the chat, and publishes it to open clients', async () => {
        const [file] = await materializeFileAttachments([{ name: 'notes.txt', content: 'file body' }], 'chat')
        const broadcast = vi.fn()

        const { id, createdAt } = persistUserTurn(getDb(), broadcast, {
            conversationId: 'chat', content: 'hello', images: ['/api/media/a.png'], files: [file], createdAt: 5, executionId: 'run',
        })

        expect(createdAt).toBe(5)
        expect(getDb().prepare('SELECT role, content FROM messages WHERE id = ?').get(id)).toEqual({ role: 'user', content: 'hello' })
        expect(getDb().prepare('SELECT name FROM message_attachments WHERE message_id = ?').all(id)).toEqual([{ name: 'notes.txt' }])
        expect(getDb().prepare("SELECT updated_at FROM conversations WHERE id = 'chat'").get()).toEqual({ updated_at: 5 })
        const published = broadcast.mock.calls.map(([, data]) => data as { executionId: string; payload: { type: string; item: { id: string; role: string } } })
        expect(published).toEqual([expect.objectContaining({
            executionId: 'run',
            payload: expect.objectContaining({ type: 'transcript-item', item: expect.objectContaining({ id, role: 'user' }) }),
        })])
    })

    test('nothing is saved or published when a write that belongs with it fails', () => {
        const broadcast = vi.fn()
        expect(() => persistUserTurn(getDb(), broadcast, {
            conversationId: 'chat', id: 'message-1', content: 'hello',
            alsoInTransaction: () => { throw new Error('queue row missing') },
        })).toThrow('queue row missing')

        expect(getDb().prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual({ n: 0 })
        expect(broadcast).not.toHaveBeenCalled()
    })
})
