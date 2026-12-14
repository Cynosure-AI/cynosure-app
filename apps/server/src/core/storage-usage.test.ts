import { afterEach, beforeEach, expect, test } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { closeDb, getDb } from '../db/database.js'
import { getAppDataDir } from './data-dir.js'
import { getStorageUsage } from './storage-usage.js'

let directory = ''

beforeEach(async () => {
    closeDb()
    directory = await mkdtemp(join(tmpdir(), 'cynosure-storage-'))
    process.env.CYNOSURE_DATA_DIR = directory
})

afterEach(async () => {
    closeDb()
    delete process.env.CYNOSURE_DATA_DIR
    await rm(directory, { recursive: true, force: true })
})

function write(path: string, bytes: number): void {
    const file = join(getAppDataDir(), path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, Buffer.alloc(bytes))
}

test('splits the data folder by what the files are for', async () => {
    const db = getDb()
    db.prepare("INSERT INTO artifacts (id, title, type, current_version, created_at, updated_at) VALUES ('a1', 'Page', 'html', 1, 1, 1)").run()
    db.prepare("INSERT INTO artifact_versions (artifact_id, version, title, content, created_at) VALUES ('a1', 1, 'Page', ?, 1)").run('ü'.repeat(50))
    write('media/conversations/c1/images/picture.png', 1000)
    write('artifacts/attachment-assets/old.pdf', 200)
    write('lancedb/permanent_memory.lance/data/1.lance', 3000)
    write('memories/Topics/note.md', 40)
    write('memories/.trash/old.md', 5)
    write('cache/thumbnails/1.webp', 7)
    write('voices/large.onnx', 2 * 1024 * 1024)
    // Linked folders are not part of the data folder.
    write('../outside/huge.bin', 5000)
    symlinkSync(join(directory, 'outside'), join(getAppDataDir(), 'memories', 'linked'), 'junction')

    const usage = await getStorageUsage()
    const bytes = Object.fromEntries(usage.categories.map((category) => [category.id, category.bytes]))

    expect(bytes.media).toBe(1300)
    expect(bytes.embeddings).toBe(3000)
    expect(bytes.memories).toBeGreaterThanOrEqual(45)
    expect(bytes.memories).toBeLessThan(5000)
    expect(bytes.other).toBe(2 * 1024 * 1024 + 7)
    expect(bytes.chats).toBeGreaterThan(0)
    expect(usage.otherEntries).toEqual(['voices'])
    expect(usage.totalBytes).toBe(Object.values(bytes).reduce((sum, size) => sum + size, 0))
})
