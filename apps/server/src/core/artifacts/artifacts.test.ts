import type { ArtifactCheckRequest } from '@shared/types'
import Fastify from 'fastify'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { WebSocket } from 'ws'
import { closeDb, getDb } from '../../db/database.js'
import { registerArtifactRoutes } from '../../routes/artifacts.js'
import { addClient, broadcast, removeClient, setClientConversationSubscriptions } from '../../ws.js'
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
import { reportArtifactCheck } from './artifact-check.js'
import { readArtifactRuntime, type ArtifactRuntime } from './artifact-runtime.js'
import {
    MAX_ARTIFACT_DATA_BYTES, addArtifactVersion, createArtifact, deleteArtifact, getArtifact, getArtifactData, getArtifactVersion,
    listArtifacts, saveArtifactData,
} from './artifact-store.js'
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

describe('saved data', () => {
    test('belongs to the artifact, not to a version, and goes with it', () => {
        const { artifactId } = createArtifact({ title: 'Habits', type: 'html', content: '<p>v1</p>' })
        expect(getArtifact(artifactId)?.hasSavedData).toBe(false)
        expect(saveArtifactData(artifactId, [['a', '1'], ['__proto__', 'x'], ['b', '2']])).toBe('saved')
        addArtifactVersion(artifactId, { content: '<p>v2</p>' })
        expect(saveArtifactData(artifactId, [['a', '3'], ['b', null]])).toBe('saved')
        expect(getArtifactData(artifactId)).toEqual([['a', '3'], ['__proto__', 'x']])
        expect(getArtifact(artifactId)?.hasSavedData).toBe(true)

        deleteArtifact(artifactId)
        expect(getDb().prepare('SELECT COUNT(*) AS count FROM artifact_data').get()).toEqual({ count: 0 })
        expect(saveArtifactData(artifactId, [['a', '1']])).toBe('missing')
    })

    test('keeps what was saved when a change is too large', () => {
        const { artifactId } = createArtifact({ title: 'Notes', type: 'html', content: '<p>v1</p>' })
        saveArtifactData(artifactId, [['note', 'short']])
        expect(saveArtifactData(artifactId, [['note', 'x'.repeat(MAX_ARTIFACT_DATA_BYTES)]])).toBe('too-large')
        expect(getArtifactData(artifactId)).toEqual([['note', 'short']])
    })
})

describe('artifact checks', () => {
    /** An open window that follows a chat and answers check requests. */
    function openWindow(conversationId: string, answer: (request: ArtifactCheckRequest) => void) {
        const send = vi.fn((message: string) => answer((JSON.parse(message) as { data: ArtifactCheckRequest }).data))
        const socket = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send }) as unknown as WebSocket
        addClient(socket)
        setClientConversationSubscriptions(socket, [conversationId])
        return { send, close: () => removeClient(socket) }
    }
    const create = (type: string, content: string, signal = new AbortController().signal) =>
        makeArtifactTools({ conversationId: 'chat', broadcast })[0].execute({ title: 'Page', type, content }, signal)

    test('tell the model what went wrong when the page was opened', async () => {
        insertConversation('chat')
        const page = openWindow('chat', ({ checkId }) => reportArtifactCheck(checkId, [{ message: 'x is not defined', detail: 'ReferenceError: x is not defined\n    at App (artifact:3:1)' }]))
        const result = await create('react', COUNTER)
        page.close()
        expect(result.success).toBe(true)
        expect(result.output).toContain('- x is not defined\n    ReferenceError: x is not defined\n    at App (artifact:3:1)')
        expect(result.output).toContain('artifact_update')
        const { artifact } = result.structuredContent as { artifact: { id: string } }
        expect(JSON.parse(page.send.mock.calls[0][0])).toMatchObject({ event: 'artifact:check', data: { artifactId: artifact.id, version: 1, type: 'react', conversationId: 'chat' } })
    })

    test('confirm a page without errors, and claim nothing when it could not be checked', async () => {
        insertConversation('chat')
        const working = openWindow('chat', ({ checkId }) => reportArtifactCheck(checkId, []))
        expect((await create('html', '<p>hi</p>')).output).toContain('reported no errors')
        expect((await create('markdown', '# hi')).output).not.toContain('errors')
        expect(working.send).toHaveBeenCalledOnce()
        working.close()

        const unable = openWindow('chat', ({ checkId }) => reportArtifactCheck(checkId, null))
        expect((await create('html', '<p>hi</p>')).output).not.toContain('errors')
        unable.close()

        const elsewhere = openWindow('other', () => undefined)
        expect((await create('html', '<p>hi</p>')).output).not.toContain('errors')
        expect(elsewhere.send).not.toHaveBeenCalled()
        elsewhere.close()
    })

    test('do not hold up a stopped run', async () => {
        insertConversation('chat')
        const stop = new AbortController()
        const silent = openWindow('chat', () => stop.abort())
        expect((await create('html', '<p>hi</p>', stop.signal)).success).toBe(true)
        silent.close()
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
    test('text that looks like an import or export does not count as one', () => {
        const source = [
            '// import x from "foo"',
            'const code = `import axios from "axios"\nexport default 1`',
            'function App() { return <pre>{code}</pre> }',
            'export { App as default }',
        ].join('\n')
        const { code, component, imports } = compileReactArtifact(source)
        expect(component).toBe('App')
        expect(imports).toEqual(['react/jsx-runtime'])
        expect(code).toContain('export default 1`')

        const last = compileReactArtifact('const text = `export default x`\nexport default () => <p>{text}</p>')
        expect(last.code).toContain('`export default x`')
        expect(last.code).toMatch(/const __CynosureArtifactDefault =\s*\(\) =>/)
        expect(compileReactArtifact("import { Component } from 'react'\nexport default class extends Component { render() { return null } }").component).toBe('__CynosureArtifactDefault')
        expect(() => compileReactArtifact("export default () => import('axios')")).toThrow('axios')
    })

    const runtime: ArtifactRuntime = {
        directory: '', files: new Set(), tailwind: 'tw.js',
        modules: { 'react': 'r.js', 'react/jsx-runtime': 'j.js', 'react-dom': 'd.js', 'react-dom/client': 'c.js', 'lodash/debounce': 'ld.js' },
    }

    test('packages come from Cynosure when all are bundled, otherwise all from the CDN', () => {
        const local = renderArtifactDocument('react', "import debounce from 'lodash/debounce'\nexport default () => debounce", { title: 'x', runtime })
        expect(local).toContain('"lodash/debounce": "/api/artifacts/runtime/ld.js"')
        expect(local).toContain('<script src="/api/artifacts/runtime/tw.js">')
        expect(local).not.toContain('https://')

        // A second React from the CDN would break hooks.
        for (const specifier of ['lodash/fp', 'https://esm.sh/some-hook']) {
            const mixed = renderArtifactDocument('react', `import x from '${specifier}'\nexport default () => x`, { title: 'x', runtime })
            expect(mixed).toContain(REACT_IMPORT_MAP.react)
            expect(mixed).not.toContain('r.js')
        }
    })

    test('bundled versions match the CDN versions', async () => {
        const { devDependencies } = JSON.parse(await fs.readFile(new URL('../../../package.json', import.meta.url), 'utf8')) as { devDependencies: Record<string, string> }
        for (const [specifier, url] of Object.entries(REACT_IMPORT_MAP)) {
            const [, name, version] = url.match(/^https:\/\/esm\.sh\/([^@]+)@([\d.]+)/)!
            expect(devDependencies[name], specifier).toBe(version)
        }
    })

    test('a missing bundle folder means the CDN', () => {
        expect(readArtifactRuntime(path.join(sandbox, 'none'))).toBeNull()
    })

    test('dark classes follow the theme, and saved data cannot end the script', () => {
        const html = renderArtifactDocument('react', COUNTER, { title: 'x', theme: 'dark', savedData: [['note', '</script><script>alert(1)</script>']] })
        expect(html).toContain(`darkMode:['selector','[data-theme="dark"]']`)
        expect(html).not.toContain('</script><script>alert(1)')
    })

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
        expect(csp).not.toContain("'self'")
        const local = artifactContentSecurityPolicy({ localRuntime: true })
        expect(local.match(/'self'/g)).toHaveLength(1)
        expect(local).toMatch(/script-src[^;]*'self'/)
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

    test('save data, show it to the next page and clear it', async () => {
        const { artifactId } = createArtifact({ title: 'Notes', type: 'html', content: '<p>Notes</p>' })
        const server = await app()
        const save = (id: string, changes: unknown) => server.inject({ method: 'PATCH', url: `/api/artifacts/${id}/data`, payload: { changes } })
        expect((await save(artifactId, [['note', 'milk']])).statusCode).toBe(204)
        expect((await save(artifactId, [['note', 5]])).statusCode).toBe(400)
        expect((await save('gone', [['note', 'x']])).statusCode).toBe(404)
        expect((await save(artifactId, [['note', 'x'.repeat(MAX_ARTIFACT_DATA_BYTES)]])).statusCode).toBe(413)

        const render = () => server.inject({ method: 'GET', url: `/api/artifacts/${artifactId}/versions/1/render` })
        expect((await render()).body).toContain('[["note","milk"]]')
        const exported = await server.inject({ method: 'GET', url: `/api/artifacts/${artifactId}/versions/1/export` })
        expect(exported.body).not.toContain('milk')
        expect((await server.inject({ method: 'DELETE', url: `/api/artifacts/${artifactId}/data` })).statusCode).toBe(204)
        expect((await render()).body).not.toContain('milk')
        expect((await server.inject({ method: 'GET', url: '/api/artifacts/runtime/manifest.json' })).statusCode).toBe(404)
        await server.close()
    })

    test('save source edited by hand as a new version, unless it cannot work', async () => {
        const { artifactId } = createArtifact({ title: 'Counter', type: 'react', content: COUNTER })
        const server = await app()
        const save = (id: string, content: unknown) => server.inject({ method: 'POST', url: `/api/artifacts/${id}/versions`, payload: { content } })
        const edited = COUNTER.replace('Clicked', 'Pressed')
        const saved = await save(artifactId, edited)
        expect(saved.statusCode).toBe(201)
        expect(saved.json()).toMatchObject({ artifactId, version: 2, title: 'Counter', content: edited })
        expect(getArtifactVersion(artifactId, 1)?.content).toBe(COUNTER)

        expect((await save(artifactId, 'export default function (')).statusCode).toBe(400)
        expect((await save(artifactId, "import pad from 'left-pad'\nexport default () => pad('a', 2)")).json().error).toContain('left-pad')
        expect((await save(artifactId, ' ')).statusCode).toBe(400)
        expect((await save(artifactId, 5)).statusCode).toBe(400)
        expect((await save('gone', edited)).statusCode).toBe(404)
        expect(getArtifact(artifactId)?.currentVersion).toBe(2)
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
