import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { buildMemoryFilingPrompt, topmostMemoryFolders } from './memory-filing.js'
import { STANDARD_MEMORY_FOLDERS } from './memory-folder-directories.js'

const folder = (folderPath: string, description?: string) => ({
    id: folderPath || 'root', name: folderPath.split('/').at(-1) || 'Uncategorized', folderPath, ...(description ? { description } : {}),
})

describe('memory filing prompt', () => {
    let dataDir: string
    beforeEach(() => {
        dataDir = mkdtempSync(join(tmpdir(), 'cynosure-memory-filing-'))
        process.env.CYNOSURE_DATA_DIR = dataDir
    })
    afterEach(() => {
        delete process.env.CYNOSURE_DATA_DIR
        rmSync(dataDir, { recursive: true, force: true })
    })

    test('teaches the standard layout and shows the current tree with paths', () => {
        const prompt = buildMemoryFilingPrompt({ folders: [folder(''), folder('Hobbies/Cooking'), folder('Hobbies', 'Free\n time')], userName: 'Andi' })

        for (const standard of STANDARD_MEMORY_FOLDERS) expect(prompt).toContain(`- ${standard.path}/: ${standard.description}.`)
        expect(prompt).toContain('Who the user is belongs in User/')
        expect(prompt).toContain('with the name Andi')
        expect(prompt).toContain('- Hobbies: Free time\n- Hobbies/Cooking')
    })

    test('keeps a run with selected folders inside them', () => {
        const prompt = buildMemoryFilingPrompt({ folders: [folder('Projects/Acme')], userName: 'Andi' })

        expect(prompt).toContain('only file into the memory folders selected for you')
        expect(prompt).toContain('- Projects/Acme')
        expect(prompt).not.toContain('User/')
        expect(prompt).not.toContain('Topics/')
    })

    test('repeats the description of a standard folder only where the layout is not shown', () => {
        const areas = STANDARD_MEMORY_FOLDERS.find(item => item.path === 'Areas')!
        const listed = [folder('Areas', areas.description)]
        expect(buildMemoryFilingPrompt({ folders: [folder(''), ...listed] }).split(areas.description)).toHaveLength(2)
        expect(buildMemoryFilingPrompt({ folders: listed })).toContain(`- Areas: ${areas.description}`)
    })

    test('uses an older People/<name> folder until a User folder exists', () => {
        const root = join(dataDir, 'data', 'memories')
        mkdirSync(join(root, 'People', 'Andi'), { recursive: true })
        expect(buildMemoryFilingPrompt({ folders: [folder('')], userName: 'Andi' })).toContain('Who the user is belongs in People/Andi/')
        mkdirSync(join(root, 'User'))
        expect(buildMemoryFilingPrompt({ folders: [folder('')], userName: 'Andi' })).toContain('Who the user is belongs in User/')
    })

    test('drops the deepest folders when the tree is large', () => {
        const folders = [folder('Projects'), ...Array.from({ length: 80 }, (_, index) => folder(`Projects/P${index}`))]
        const prompt = buildMemoryFilingPrompt({ folders })
        expect(prompt).toContain('- Projects\n- …and 80 more; memory_list shows them.')
    })

    test('finds the topmost folders of a scope', () => {
        expect(topmostMemoryFolders([folder(''), folder('Projects/Acme'), folder('Projects'), folder('Projects Old')]).map(item => item.folderPath))
            .toEqual(['', 'Projects', 'Projects Old'])
    })
})
