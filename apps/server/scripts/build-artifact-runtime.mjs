/**
 * Bundles the packages React artifacts may import into dist/artifact-runtime,
 * so artifacts load them from Cynosure instead of a CDN: faster, and offline.
 *
 * All packages are built together with code splitting, so they share one copy
 * of React. manifest.json maps import specifiers to files. Without this folder
 * the server falls back to the CDN (see artifact-runtime.ts).
 *
 * Pass --if-needed to skip the build when nothing changed since the last one.
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(serverDir, 'dist', 'artifact-runtime')
const tailwindFile = join(serverDir, '..', '..', 'vendor', 'tailwind-play', 'tailwind-3.4.17.js')
const require = createRequire(join(serverDir, 'package.json'))

const THREE_ADDONS = [
    'controls/OrbitControls.js', 'controls/PointerLockControls.js', 'environments/RoomEnvironment.js',
    'geometries/RoundedBoxGeometry.js', 'postprocessing/EffectComposer.js', 'postprocessing/OutputPass.js',
    'postprocessing/RenderPass.js', 'postprocessing/UnrealBloomPass.js', 'renderers/CSS2DRenderer.js',
    'utils/BufferGeometryUtils.js',
]

/** CommonJS packages have no static exports, so their names are listed for the browser. */
const COMMON_JS = ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', 'lodash', 'papaparse']
const ES_MODULES = [
    'recharts', 'lucide-react', 'framer-motion', 'clsx', 'd3', 'mathjs', 'chart.js', 'chart.js/auto', 'chart.js/helpers',
    'three', 'date-fns', ...THREE_ADDONS.map((file) => `three/addons/${file}`),
]
const DEFAULT_EXPORTS = new Set(['clsx', 'chart.js/auto'])

const packageVersions = JSON.parse(readFileSync(join(serverDir, 'package.json'), 'utf8')).devDependencies
const key = createHash('sha256')
    .update(readFileSync(fileURLToPath(import.meta.url)))
    .update(readFileSync(tailwindFile))
    .update(JSON.stringify(packageVersions))
    .digest('hex')

const manifestFile = join(outDir, 'manifest.json')
if (process.argv.includes('--if-needed') && existsSync(manifestFile)
    && JSON.parse(readFileSync(manifestFile, 'utf8')).key === key) process.exit(0)

const isIdentifier = (name) => /^[A-Za-z_$][\w$]*$/.test(name) && name !== 'default'

function commonJsEntry(specifier) {
    // Names that are reserved words cannot be declared, only exported under an alias.
    const names = Object.keys(require(specifier)).filter(isIdentifier)
    return [
        `import module from ${JSON.stringify(specifier)}`,
        'export default module',
        ...names.map((name, index) => `const export${index} = module[${JSON.stringify(name)}]`),
        `export { ${names.map((name, index) => `export${index} as ${name}`).join(', ')} }`,
    ].join('\n')
}

function esModuleEntry(specifier) {
    const from = JSON.stringify(specifier)
    return `export * from ${from}${DEFAULT_EXPORTS.has(specifier) ? `\nexport { default } from ${from}` : ''}`
}

const entryName = (specifier) => specifier.replace(/\.js$/, '').replace(/[^\w-]+/g, '-')
const specifiers = [...COMMON_JS, ...ES_MODULES]
const sources = new Map(specifiers.map((specifier) => [
    `entry:${specifier}`, COMMON_JS.includes(specifier) ? commonJsEntry(specifier) : esModuleEntry(specifier),
]))

// Build beside the old folder and swap at the end, so a failed build keeps the old one.
const stagingDir = `${outDir}.tmp`
rmSync(stagingDir, { recursive: true, force: true })
mkdirSync(stagingDir, { recursive: true })

const result = await build({
    entryPoints: Object.fromEntries(specifiers.map((specifier) => [entryName(specifier), `entry:${specifier}`])),
    entryNames: '[name]-[hash]',
    chunkNames: 'chunk-[hash]',
    outdir: stagingDir,
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    legalComments: 'eof',
    metafile: true,
    logLevel: 'warning',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{
        name: 'entries',
        setup(context) {
            context.onResolve({ filter: /^entry:/ }, ({ path }) => ({ path, namespace: 'entry' }))
            context.onLoad({ filter: /.*/, namespace: 'entry' }, ({ path }) => ({ contents: sources.get(path), resolveDir: serverDir }))
        },
    }],
})

const modules = {}
for (const [file, output] of Object.entries(result.metafile.outputs)) {
    const specifier = output.entryPoint?.replace(/^entry:(entry:)?/, '')
    if (specifier) modules[specifier] = basename(file)
}
for (const file of THREE_ADDONS) modules[`three/examples/jsm/${file}`] = modules[`three/addons/${file}`]

// lodash/debounce and the like: one-line modules on top of the whole package.
const lodash = require('lodash')
for (const name of Object.keys(lodash).filter((item) => isIdentifier(item) && typeof lodash[item] === 'function')) {
    const file = `lodash-${name}-${modules.lodash.replace(/^lodash-/, '')}`
    writeFileSync(join(stagingDir, file), `import _ from './${modules.lodash}'\nexport default _.${name}\n`)
    modules[`lodash/${name}`] = file
}

const missing = specifiers.filter((specifier) => !modules[specifier])
if (missing.length) throw new Error(`No bundle for ${missing.join(', ')}`)

cpSync(tailwindFile, join(stagingDir, basename(tailwindFile)))
writeFileSync(join(stagingDir, 'manifest.json'), JSON.stringify({ key, tailwind: basename(tailwindFile), modules }, null, 2))
rmSync(outDir, { recursive: true, force: true })
renameSync(stagingDir, outDir)

const bytes = Object.values(result.metafile.outputs).reduce((total, output) => total + output.bytes, 0)
console.log(`[artifact-runtime] ${specifiers.length} packages, ${(bytes / 1024 / 1024).toFixed(1)} MB`)
