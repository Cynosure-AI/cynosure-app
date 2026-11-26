import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { mapLegacyMediaPath, migrateLegacyMediaDir, resolveMediaPath } from './media-root.js'

describe('media folder', () => {
    let root: string
    let previousDataDir: string | undefined

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'cynosure-media-root-'))
        previousDataDir = process.env.CYNOSURE_DATA_DIR
        process.env.CYNOSURE_DATA_DIR = root
    })

    afterEach(() => {
        if (previousDataDir === undefined) delete process.env.CYNOSURE_DATA_DIR
        else process.env.CYNOSURE_DATA_DIR = previousDataDir
        rmSync(root, { recursive: true, force: true })
    })

    const write = (path: string, content: string) => {
        mkdirSync(join(path, '..'), { recursive: true })
        writeFileSync(path, content)
    }

    test('moves the legacy folder when no media folder exists', () => {
        const legacy = join(root, 'artifacts')
        const media = join(root, 'media')
        write(join(legacy, 'conversations', 'c1', 'images', 'a.png'), 'a')

        expect(migrateLegacyMediaDir(legacy, media)).toEqual({ moved: true, conflicts: [] })
        expect(existsSync(legacy)).toBe(false)
        expect(readFileSync(join(media, 'conversations', 'c1', 'images', 'a.png'), 'utf8')).toBe('a')
    })

    test('does nothing once the legacy folder is gone', () => {
        const media = join(root, 'media')
        write(join(media, 'attachment-assets', 'x.txt'), 'x')
        expect(migrateLegacyMediaDir(join(root, 'artifacts'), media)).toEqual({ moved: false, conflicts: [] })
        expect(readFileSync(join(media, 'attachment-assets', 'x.txt'), 'utf8')).toBe('x')
    })

    test('merges into an existing media folder and keeps conflicting entries', () => {
        const legacy = join(root, 'artifacts')
        const media = join(root, 'media')
        write(join(legacy, 'conversations', 'c1', 'images', 'old.png'), 'old')
        write(join(legacy, 'conversations', 'c1', 'images', 'both.png'), 'legacy')
        write(join(media, 'conversations', 'c1', 'images', 'both.png'), 'media')

        const result = migrateLegacyMediaDir(legacy, media)
        expect(result.moved).toBe(true)
        expect(result.conflicts).toEqual([join(legacy, 'conversations', 'c1', 'images', 'both.png')])
        expect(readFileSync(join(media, 'conversations', 'c1', 'images', 'old.png'), 'utf8')).toBe('old')
        expect(readFileSync(join(media, 'conversations', 'c1', 'images', 'both.png'), 'utf8')).toBe('media')
        expect(existsSync(join(legacy, 'conversations', 'c1', 'images', 'both.png'))).toBe(true)
    })

    test('maps legacy media paths from any data folder, and nothing else', () => {
        const media = join(root, 'media')
        expect(mapLegacyMediaPath('/home/old/.config/cynosure/data/artifacts/conversations/c1/images/a.png', media))
            .toBe(join(media, 'conversations', 'c1', 'images', 'a.png'))
        expect(mapLegacyMediaPath('C:\\Users\\me\\AppData\\Roaming\\cynosure\\data\\artifacts\\attachment-assets\\a.txt', media))
            .toBe(join(media, 'attachment-assets', 'a.txt'))
        expect(mapLegacyMediaPath('/home/me/projects/artifacts/conversations/a.png', media))
            .toBe(join(media, 'conversations', 'a.png'))
        expect(mapLegacyMediaPath('/home/me/artifacts/other/a.png', media)).toBeNull()
        expect(mapLegacyMediaPath('/data/artifacts/conversations/../../../etc/passwd', media)).toBeNull()
    })

    test('resolves old links to the media folder and media links to an unmoved legacy folder', () => {
        const dataDir = join(root, 'data')
        write(join(dataDir, 'media', 'conversations', 'c1', 'images', 'a.png'), 'a')
        write(join(dataDir, 'artifacts', 'attachment-assets', 'b.txt'), 'b')

        expect(resolveMediaPath('/elsewhere/data/artifacts/conversations/c1/images/a.png'))
            .toBe(join(dataDir, 'media', 'conversations', 'c1', 'images', 'a.png'))
        expect(resolveMediaPath(join(dataDir, 'media', 'attachment-assets', 'b.txt')))
            .toBe(join(dataDir, 'artifacts', 'attachment-assets', 'b.txt'))
        expect(resolveMediaPath('/nowhere/file.png')).toBe('/nowhere/file.png')
    })
})
