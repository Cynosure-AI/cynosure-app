import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { closeDb } from '../../db/database.js'
import { getMemoryReranker } from './reranker.js'

let directory: string
beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'cynosure-reranker-'))
    vi.stubEnv('CYNOSURE_DATA_DIR', directory)
})
afterEach(() => {
    closeDb()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
})

test('reranking and the curation model are saved independently', () => {
    const reranker = getMemoryReranker()
    reranker.saveConfig({ curationProviderId: 'openai', curationModel: 'small' })
    reranker.saveConfig({ enabled: true, providerId: 'router', model: 'rerank-1' })
    expect(reranker.getConfig()).toEqual({
        enabled: true, providerId: 'router', model: 'rerank-1', curationProviderId: 'openai', curationModel: 'small',
    })
    reranker.saveConfig({ curationProviderId: '', curationModel: '' })
    expect(reranker.getConfig()).toEqual({ enabled: true, providerId: 'router', model: 'rerank-1', curationProviderId: undefined, curationModel: '' })
})
