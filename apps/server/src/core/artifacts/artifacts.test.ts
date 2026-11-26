import Fastify from 'fastify'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { closeDb, getDb } from '../../db/database.js'
import { registerArtifactRoutes } from '../../routes/artifacts.js'
import { isReadOnlyModeTool, isSystemAutoApprovedTool } from '../tools/tool-policy.js'
import { BUILTIN_TOOL_NAMES, getBuiltInNamespace } from '../tools/built-in-tools.js'
import {
    ARTIFACT_SANDBOX_FLAGS,
    REACT_IMPORT_MAP,
    artifactContentSecurityPolicy,
    compileReactArtifact,
    renderArtifactDocument,
    validateArtifactContent,
} from './artifact-render.js'
import { addArtifactVersion, createArtifact, deleteArtifact, getArtifact, getArtifactVersion, listArtifacts } from './artifact-store.js'
import { ARTIFACT_TOOL_NAMES, makeArtifactTools } from './artifact-tools.js'

vi.mock('../memory/memory-folder-watcher.js', () => ({ watchMemoryFolder: vi.fn(), stopWatchingMemoryFolder: vi.fn() }))

let sandbox: string
let previousDataDir: string | undefined

beforeEach(async () => {
    closeDb()
    previousDataDir = process.env.CYNOSURE_DATA_DIR
    sandbox = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'cynosure-artifacts-')))
    process.env.CYNOSURE_DATA_DIR = sandbox
})

afterEach(async () => {
    closeDb()
    if (previousDataDir === undefined) delete process.env.CYNOSURE_DATA_DIR
    else process.env.CYNOSURE_DATA_DIR = previousDataDir
    await fs.rm(sandbox, { recursive: true, force: true })
})

function insertConversation(id: string): void {
    getDb().prepare('INSERT INTO conversations (id, title, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, 'Budget chat', 'chat', Date.now(), Date.now())
}

function tools(conversationId = 'chat') {
    const byName = Object.fromEntries(makeArtifactTools({ conversationId }).map((tool) => [tool.name, tool]))
    return (name: string, params: Record<string, unknown>) => byName[name].execute(params, new AbortController().signal)
}

const COUNTER = `import { useState } from 'react'
export default function Counter() {
  const [count, setCount] = useState(0)
  return <button onClick={() => setCount(count + 1)}>Clicked {count}</button>
}`

describe('artifact store', () => {
    test('keeps every version and lists newest first, linked to its chat', () => {
        insertConversation('chat')
        const first = createArtifact({ title: '  Unit   converter ', type: 'html', content: '<p>v1</p>', conversationId: 'chat' })
        expect(first).toMatchObject({ version: 1, title: 'Unit converter' })
        const second = addArtifactVersion(first.artifactId, { content: '<p>v2</p>', title: 'Converter' })
        expect(second).toMatchObject({ version: 2, title: 'Converter' })
        createArtifact({ title: 'Other', type: 'svg', content: '<svg></svg>' })

        expect(getArtifactVersion(first.artifactId)?.content).toBe('<p>v2</p>')
        expect(getArtifactVersion(first.artifactId, 1)?.content).toBe('<p>v1</p>')
        expect(getArtifact(first.artifactId)).toMatchObject({
            currentVersion: 2, conversationTitle: 'Budget chat',
            versions: [{ version: 1, title: 'Unit converter' }, { version: 2, title: 'Converter' }],
        })
        expect(listArtifacts({ conversationId: 'chat' }).items.map((item) => item.title)).toEqual(['Converter'])
        expect(listArtifacts({ search: 'budget' }).total).toBe(1)
        expect(listArtifacts({ type: 'svg' }).items.map((item) => item.title)).toEqual(['Other'])
    })

    test('survive the chat being deleted, and are removed with their versions', () => {
        insertConversation('chat')
        const created = createArtifact({ title: 'Chart', type: 'svg', content: '<svg></svg>', conversationId: 'chat' })
        getDb().prepare('DELETE FROM conversations WHERE id = ?').run('chat')
        expect(getArtifact(created.artifactId)?.conversationId).toBeNull()

        expect(deleteArtifact(created.artifactId)).toBe(true)
        expect(getDb().prepare('SELECT COUNT(*) AS count FROM artifact_versions').get()).toEqual({ count: 0 })
    })
})

describe('artifact tools', () => {
    test('are built-ins in their own namespace, approved without asking and allowed in Read Only chats', () => {
        for (const name of ARTIFACT_TOOL_NAMES) {
            expect(BUILTIN_TOOL_NAMES).toContain(name)
            expect(getBuiltInNamespace(name).id).toBe('builtin:artifacts')
            expect(isSystemAutoApprovedTool(name)).toBe(true)
            expect(isReadOnlyModeTool({ name })).toBe(true)
        }
    })

    test('create, update with tolerant edits, rewrite and read', async () => {
        insertConversation('chat')
        const run = tools()
        const created = await run('artifact_create', { title: 'Counter', type: 'react', content: COUNTER })
        expect(created.success).toBe(true)
        const ref = (created.structuredContent as { artifact: { id: string; version: number; type: string } }).artifact
        expect(ref).toMatchObject({ version: 1, type: 'react', title: 'Counter' })

        // Typographic quotes in oldText still match the source.
        const updated = await run('artifact_update', { id: ref.id, edits: [{ oldText: 'Clicked {count}', newText: 'Count: {count}' }] })
        expect(updated.success).toBe(true)
        expect(updated.output).toContain('version 2')
        expect(updated.output).toContain('+  return <button onClick={() => setCount(count + 1)}>Count: {count}</button>')

        const missing = await run('artifact_update', { id: ref.id, edits: [{ oldText: 'nope', newText: 'x' }] })
        expect(missing.success).toBe(false)
        expect(missing.output).toContain('artifact_read')

        const rewritten = await run('artifact_rewrite', { id: ref.id, content: 'export default () => <p>hi</p>', title: 'Hello' })
        expect(rewritten.structuredContent).toEqual({ artifact: { id: ref.id, version: 3, title: 'Hello', type: 'react' } })

        const read = await run('artifact_read', { id: ref.id, version: 2 })
        expect(read.output).toContain('Count: {count}')
        expect(getArtifact(ref.id)?.projectId).toBeNull()
    })

    test('refuse content that cannot run, so the model can fix it in the same turn', async () => {
        const run = tools('')
        const syntax = await run('artifact_create', { title: 'Broken', type: 'react', content: 'export default function App() { return <div> }' })
        expect(syntax.success).toBe(false)
        expect(syntax.output).toContain('does not compile')

        const imports = await run('artifact_create', { title: 'Imports', type: 'react', content: "import axios from 'axios'\nexport default () => <p>{String(axios)}</p>" })
        expect(imports.success).toBe(false)
        expect(imports.output).toContain('axios')

        const svg = await run('artifact_create', { title: 'Svg', type: 'svg', content: '<div>no</div>' })
        expect(svg.success).toBe(false)
        expect(getDb().prepare('SELECT COUNT(*) AS count FROM artifacts').get()).toEqual({ count: 0 })

        const created = await run('artifact_create', { title: 'Ok', type: 'react', content: COUNTER })
        const id = (created.structuredContent as { artifact: { id: string } }).artifact.id
        const breaking = await run('artifact_update', { id, edits: [{ oldText: '</button>', newText: '' }] })
        expect(breaking.success).toBe(false)
        expect(getArtifact(id)?.currentVersion).toBe(1)
    })
})

describe('artifact rendering', () => {
    test('compiles React to ESM and mounts the default export', () => {
        const { code, component } = compileReactArtifact(COUNTER)
        expect(component).toBe('Counter')
        expect(code).toContain('react/jsx-runtime')
        expect(code).not.toContain('export default')

        expect(compileReactArtifact('const App = () => null\nexport default App').component).toBe('__CynosureArtifactDefault')
        expect(compileReactArtifact('function App() { return null }').component).toBe('App')
        expect(() => compileReactArtifact('const x = 1')).toThrow('export default')
        expect(() => compileReactArtifact("import x from './local'\nexport default () => x")).toThrow('./local')
        expect(() => compileReactArtifact("import debounce from 'lodash/debounce'\nimport { motion } from 'https://esm.sh/x'\nexport default () => [debounce, motion]")).not.toThrow()
        // Imports only used as types are dropped, so they never load.
        expect(compileReactArtifact("import type { Foo } from 'not-allowed'\nexport default (p: Foo) => null").code).not.toContain('not-allowed')
    })

    test('React pages load React once through the import map', () => {
        const html = renderArtifactDocument('react', COUNTER, { title: 'Counter', theme: 'dark' })
        expect(html).toContain('<script type="importmap">')
        expect(html).toContain(REACT_IMPORT_MAP.react)
        expect(REACT_IMPORT_MAP.recharts).toContain('external=react,react-dom')
        expect(html).toContain("createRoot as __cyCreateRoot")
        expect(html).toContain('"dark"')
    })

    test('the bootstrap runs before any artifact script and a literal </script> cannot end it', () => {
        const html = renderArtifactDocument('html', '<!doctype html><html><head><script>window.x=1</script></head><body></body></html>', { title: 'x' })
        expect(html.indexOf("source:'cynosure-artifact'")).toBeLessThan(html.indexOf('window.x=1'))
        expect(html.indexOf('<meta charset="utf-8">')).toBeLessThan(html.indexOf("source:'cynosure-artifact'"))

        const fragment = renderArtifactDocument('html', '<h1>Hi</h1>', { title: 'x' })
        expect(fragment).toMatch(/^<!doctype html>/)

        const react = renderArtifactDocument('react', 'export default () => <p>{"</script><script>alert(1)</script>"}</p>', { title: 'x' })
        expect(react).not.toContain('</script><script>alert(1)')
        expect(() => validateArtifactContent('html', 'plain text')).toThrow()
    })

    test('the CSP keeps an opaque origin and allows only the CDNs', () => {
        const csp = artifactContentSecurityPolicy()
        expect(csp.startsWith(`sandbox ${ARTIFACT_SANDBOX_FLAGS};`)).toBe(true)
        expect(csp).not.toContain('allow-same-origin')
        expect(csp).toContain("default-src 'none'")
        expect(csp).toMatch(/connect-src https:\/\/esm\.sh/)
        expect(csp).not.toMatch(/connect-src[^;]*'self'/)
    })
})

describe('artifact routes', () => {
    async function app() {
        const instance = Fastify()
        await instance.register(registerArtifactRoutes, { prefix: '/api/artifacts' })
        return instance
    }

    test('render sends a sandboxed page, export a named download', async () => {
        const created = createArtifact({ title: 'Tip calculator!', type: 'html', content: '<p>Tip</p>' })
        const server = await app()
        const render = await server.inject({ method: 'GET', url: `/api/artifacts/${created.artifactId}/versions/1/render?theme=dark` })
        expect(render.statusCode).toBe(200)
        expect(render.headers['content-security-policy']).toContain('sandbox allow-scripts')
        expect(render.headers['content-security-policy']).not.toContain('allow-same-origin')
        expect(render.headers['x-content-type-options']).toBe('nosniff')
        expect(render.body).toContain('<p>Tip</p>')

        const exported = await server.inject({ method: 'GET', url: `/api/artifacts/${created.artifactId}/versions/1/export` })
        expect(exported.headers['content-disposition']).toContain('filename="Tip-calculator.html"')
        expect(exported.headers['content-security-policy']).toContain('sandbox')

        const source = await server.inject({ method: 'GET', url: `/api/artifacts/${created.artifactId}/versions/1/export?format=source` })
        expect(source.body).toBe('<p>Tip</p>')
        expect(source.headers['content-type']).toContain('text/plain')

        const missing = await server.inject({ method: 'GET', url: `/api/artifacts/${created.artifactId}/versions/9/render` })
        expect(missing.statusCode).toBe(404)
        expect(missing.headers['content-security-policy']).toContain('sandbox')
        await server.close()
    })

    test('list, rename and delete', async () => {
        const created = createArtifact({ title: 'Report', type: 'markdown', content: '# Report' })
        const server = await app()
        const list = await server.inject({ method: 'GET', url: '/api/artifacts?type=markdown' })
        expect(list.json()).toMatchObject({ total: 1, items: [{ id: created.artifactId, title: 'Report' }] })

        const renamed = await server.inject({ method: 'PATCH', url: `/api/artifacts/${created.artifactId}`, payload: { title: 'Q3 report' } })
        expect(renamed.json()).toMatchObject({ title: 'Q3 report' })
        expect((await server.inject({ method: 'PATCH', url: `/api/artifacts/${created.artifactId}`, payload: { title: ' ' } })).statusCode).toBe(400)

        expect((await server.inject({ method: 'DELETE', url: `/api/artifacts/${created.artifactId}` })).statusCode).toBe(204)
        expect((await server.inject({ method: 'GET', url: `/api/artifacts/${created.artifactId}` })).statusCode).toBe(404)
        await server.close()
    })
})
