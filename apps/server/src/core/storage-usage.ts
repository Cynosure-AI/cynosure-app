import { lstat, readdir } from 'fs/promises'
import { join } from 'path'
import type { StorageCategoryId, StorageUsage } from '@shared/types'
import { getDb } from '../db/database.js'
import { getAppDataDir } from './data-dir.js'
import { LEGACY_MEDIA_DIR_NAME, MEDIA_DIR_NAME } from './media/media-root.js'

/** Top-level entries of the data folder. Anything not listed counts as "other". */
const CATEGORY_BY_ENTRY: Record<string, StorageCategoryId> = {
    [MEDIA_DIR_NAME]: 'media',
    [LEGACY_MEDIA_DIR_NAME]: 'media',
    sqlite: 'chats',
    'session-content': 'chats',
    scratchpad: 'chats',
    lancedb: 'embeddings',
    memories: 'memories',
}

/** Smaller entries are not worth naming in "other". */
const NAMED_ENTRY_MIN_BYTES = 1024 * 1024

/**
 * Estimate what the data folder holds from file sizes alone; no file is opened.
 * Artifacts live in the database, so their content is moved from "chats" to
 * "media", where people look for it.
 */
export async function getStorageUsage(): Promise<StorageUsage> {
    const root = getAppDataDir()
    const bytes: Record<StorageCategoryId, number> = { media: 0, chats: 0, embeddings: 0, memories: 0, other: 0 }
    const others: { name: string; bytes: number }[] = []

    for (const name of await readdir(root)) {
        const size = await sizeOf(join(root, name))
        const category = Object.hasOwn(CATEGORY_BY_ENTRY, name) ? CATEGORY_BY_ENTRY[name] : 'other'
        bytes[category] += size
        if (category === 'other' && size >= NAMED_ENTRY_MIN_BYTES) others.push({ name, bytes: size })
    }

    const artifacts = Math.min(artifactBytes(), bytes.chats)
    bytes.media += artifacts
    bytes.chats -= artifacts

    return {
        totalBytes: Object.values(bytes).reduce((total, size) => total + size, 0),
        categories: (Object.keys(bytes) as StorageCategoryId[]).map((id) => ({ id, bytes: bytes[id] })),
        otherEntries: others.sort((a, b) => b.bytes - a.bytes).map((entry) => entry.name),
    }
}

/** octet_length() reads the stored size without loading the content. */
function artifactBytes(): number {
    const row = getDb().prepare(`SELECT
        (SELECT TOTAL(octet_length(content)) FROM artifact_versions)
        + (SELECT TOTAL(octet_length(key) + octet_length(value)) FROM artifact_data) AS bytes`).get() as { bytes: number }
    return row.bytes
}

/**
 * Folders are walked one after another, so a large data folder does not fill the
 * queue that other file access waits in. Links are not followed, and files that
 * disappear meanwhile count as empty.
 */
async function sizeOf(path: string): Promise<number> {
    const stats = await lstat(path).catch(() => null)
    if (!stats) return 0
    if (!stats.isDirectory()) return stats.size

    const entries = await readdir(path, { withFileTypes: true }).catch(() => [])
    const fileSizes = await Promise.all(entries
        .filter((entry) => !entry.isDirectory())
        .map((entry) => lstat(join(path, entry.name)).then((file) => file.size, () => 0)))
    let total = fileSizes.reduce((sum, size) => sum + size, 0)
    for (const entry of entries) {
        if (entry.isDirectory()) total += await sizeOf(join(path, entry.name))
    }
    return total
}
