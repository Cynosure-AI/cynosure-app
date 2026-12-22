import type { ArtifactType } from '@shared/types'
import { initSync, parse } from 'es-module-lexer'
import { transform } from 'sucrase'
import { artifactRuntimeUrl, type ArtifactRuntime } from './artifact-runtime.js'

/**
 * Turns artifact source into a complete HTML document for the sandboxed
 * preview frame and for standalone export.
 *
 * Security model: the page always runs at an opaque origin. The frame sets
 * `sandbox` without `allow-same-origin`, and the render route repeats that
 * with a CSP `sandbox` directive, so even a directly opened render URL cannot
 * reach Cynosure's API (which has no authentication). The CSP lets scripts and
 * styles load only from the CDNs below, and scripts from Cynosure's own copies
 * of the React packages; the request guard refuses scripts from any other API
 * route. Other network access is blocked.
 */

/** Hosts artifacts may load scripts, styles and modules from. */
export const ARTIFACT_CDN_ORIGINS = [
    'https://esm.sh',
    'https://cdn.jsdelivr.net',
    'https://cdnjs.cloudflare.com',
    'https://unpkg.com',
    'https://cdn.tailwindcss.com',
] as const

const FONT_STYLE_ORIGIN = 'https://fonts.googleapis.com'
const FONT_FILE_ORIGIN = 'https://fonts.gstatic.com'

export const ARTIFACT_SANDBOX_FLAGS = 'allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads'

export function artifactContentSecurityPolicy({ localRuntime = false } = {}): string {
    const cdns = ARTIFACT_CDN_ORIGINS.join(' ')
    return [
        `sandbox ${ARTIFACT_SANDBOX_FLAGS}`,
        "default-src 'none'",
        `script-src 'unsafe-inline' 'unsafe-eval' blob: ${localRuntime ? "'self' " : ''}${cdns}`,
        `style-src 'unsafe-inline' ${cdns} ${FONT_STYLE_ORIGIN}`,
        `font-src data: ${cdns} ${FONT_FILE_ORIGIN}`,
        'img-src data: blob: https:',
        'media-src data: blob:',
        // Module CDNs fetch dependency chunks; nothing else is reachable.
        `connect-src ${cdns}`,
        'worker-src blob:',
        "base-uri 'none'",
        "form-action 'none'",
    ].join('; ')
}

// ─── React ────────────────────────────────────────────────

const REACT_VERSION = '18.3.1'
const ESM = 'https://esm.sh'
const WITH_REACT = '?external=react,react-dom'

/**
 * Packages a React artifact may import, pinned so React is loaded exactly once.
 * The bundled copies use the same versions (devDependencies of the server).
 */
export const REACT_IMPORT_MAP: Record<string, string> = {
    'react': `${ESM}/react@${REACT_VERSION}`,
    'react/jsx-runtime': `${ESM}/react@${REACT_VERSION}/jsx-runtime`,
    'react-dom': `${ESM}/react-dom@${REACT_VERSION}?external=react`,
    'react-dom/client': `${ESM}/react-dom@${REACT_VERSION}/client?external=react`,
    'recharts': `${ESM}/recharts@2.12.7${WITH_REACT}`,
    'lucide-react': `${ESM}/lucide-react@0.383.0${WITH_REACT}`,
    'framer-motion': `${ESM}/framer-motion@11.2.10${WITH_REACT}`,
    'clsx': `${ESM}/clsx@2.1.1`,
    'd3': `${ESM}/d3@7.9.0`,
    'lodash': `${ESM}/lodash@4.17.21`,
    'lodash/': `${ESM}/lodash@4.17.21/`,
    'mathjs': `${ESM}/mathjs@12.4.2`,
    'papaparse': `${ESM}/papaparse@5.4.1`,
    'chart.js': `${ESM}/chart.js@4.4.3`,
    'chart.js/': `${ESM}/chart.js@4.4.3/`,
    'three': `${ESM}/three@0.165.0`,
    'three/': `${ESM}/three@0.165.0/`,
    'date-fns': `${ESM}/date-fns@3.6.0`,
}

/** Package names listed for the model; subpath entries are implied. */
export const REACT_IMPORTABLE_PACKAGES = Object.keys(REACT_IMPORT_MAP)
    .filter((key) => !key.endsWith('/') && !key.includes('/'))

export class ArtifactValidationError extends Error {}

function isAllowedSpecifier(specifier: string): boolean {
    if (REACT_IMPORT_MAP[specifier]) return true
    if (Object.keys(REACT_IMPORT_MAP).some((key) => key.endsWith('/') && specifier.startsWith(key))) return true
    if (/^https:\/\//.test(specifier)) {
        try {
            const origin = new URL(specifier).origin
            return (ARTIFACT_CDN_ORIGINS as readonly string[]).includes(origin)
        } catch {
            return false
        }
    }
    return false
}

const DEFAULT_BINDING = '__CynosureArtifactDefault'

export interface CompiledReactArtifact {
    code: string
    /** Name of the component to mount. */
    component: string
    /** Everything the module imports. */
    imports: string[]
}

/**
 * Compile a React component module (JSX, optionally TypeScript) to browser
 * ESM and find its component. Throws ArtifactValidationError with a message
 * written for the model when the source cannot run.
 */
export function compileReactArtifact(source: string): CompiledReactArtifact {
    let code: string
    let module: ReturnType<typeof parse>
    try {
        code = transform(source, {
            transforms: ['jsx', 'typescript'],
            jsxRuntime: 'automatic',
            production: true,
            filePath: 'artifact.tsx',
        }).code
        // A lexer, unlike a search, does not mistake text in strings and comments for imports and exports.
        initSync()
        module = parse(code)
    } catch (error) {
        throw new ArtifactValidationError(`The component does not compile: ${error instanceof Error ? error.message : String(error)}`)
    }

    const [importList, exportList] = module
    const imports = [...new Set(importList.flatMap(({ n }) => n ? [n] : []))]
    const disallowed = imports.filter((specifier) => !isAllowedSpecifier(specifier))
    if (disallowed.length) {
        throw new ArtifactValidationError(
            `Imports not available in artifacts: ${disallowed.join(', ')}. `
            + `Use only: ${REACT_IMPORTABLE_PACKAGES.join(', ')} (or a full https:// URL on ${ARTIFACT_CDN_ORIGINS.join(', ')}). `
            + 'Relative imports are not possible; put everything in one file.',
        )
    }

    // The mount code must reach the default export, which a module cannot
    // import from itself, so name it.
    const defaultExport = exportList.find(({ n }) => n === 'default')
    if (defaultExport) {
        const before = code.slice(0, defaultExport.ss)
        const statement = code.slice(defaultExport.ss)
        if (/^export\s*\{/.test(statement)) {
            if (defaultExport.ln) return { code, component: defaultExport.ln, imports }
            throw new ArtifactValidationError('The default export must be a component defined in the artifact itself.')
        }
        const value = code.slice(defaultExport.e)
        const named = value.match(/^\s*(?:async\s+)?(?:function\s*\*?|class)\s+(?!extends\b)([A-Za-z_$][\w$]*)/)
        if (named) return { code: before + value.trimStart(), component: named[1], imports }
        return { code: `${before}const ${DEFAULT_BINDING} =${value}`, component: DEFAULT_BINDING, imports }
    }
    const fallback = code.match(/\b(?:function|class|const|let|var)\s+(App)\b/)
    if (fallback) return { code, component: fallback[1], imports }
    throw new ArtifactValidationError('A React artifact must `export default` its component (for example `export default function App() { … }`).')
}

// ─── Validation ───────────────────────────────────────────

/** Check that source of the given type can be shown; throws ArtifactValidationError. */
export function validateArtifactContent(type: ArtifactType, content: string): void {
    if (!content.trim()) throw new ArtifactValidationError('The artifact content is empty.')
    if (type === 'react') {
        compileReactArtifact(content)
    } else if (type === 'svg') {
        const body = content.replace(/^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[^>]*>\s*)?/i, '')
        if (!/^<svg[\s>]/i.test(body) || !/<\/svg>\s*$/i.test(body)) {
            throw new ArtifactValidationError('An SVG artifact must be a single <svg>…</svg> element.')
        }
    } else if (type === 'html') {
        if (!/<[a-z!][\s\S]*>/i.test(content)) throw new ArtifactValidationError('An HTML artifact must contain HTML markup.')
    }
}

// ─── Documents ────────────────────────────────────────────

export interface RenderOptions {
    title: string
    /** Theme the viewer uses; standalone exports follow the system theme. */
    theme?: 'light' | 'dark'
    /** Cynosure's copies of the React packages; without them, and in exports, the CDN is used. */
    runtime?: ArtifactRuntime | null
    /** What the artifact saved with localStorage before. */
    savedData?: [key: string, value: string][]
}

function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
}

/** JSON for use inside a <script>. */
function inlineJson(value: unknown): string {
    return JSON.stringify(value).replace(/</g, '\\u003c')
}

/** Script text placed inside <script>: a literal </script> would end it early. */
function scriptSafe(code: string): string {
    return code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--')
}

/** Characters an artifact may keep in localStorage, below the server's limit in bytes. */
const MAX_SAVED_CHARS = 1_000_000

/**
 * Runs before any artifact code. Opaque-origin pages throw on localStorage
 * access, so in-memory stand-ins replace it. The one for localStorage starts
 * with the saved data and reports changes to the Cynosure window (the parent),
 * which saves them; the page itself cannot reach the server. Errors are
 * reported too, so Cynosure can offer a fix.
 */
function bootstrapScript({ theme, savedData = [] }: Pick<RenderOptions, 'theme' | 'savedData'>): string {
    const themeExpression = theme
        ? JSON.stringify(theme)
        : "(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')"
    return `<script>(function(){
var post=function(type,data){try{if(window.parent!==window)window.parent.postMessage(Object.assign({source:'cynosure-artifact',type:type},data||{}),'*')}catch(e){}};
var changes=new Map();
var changed=function(k,v){if(!changes.size)queueMicrotask(function(){var list=Array.from(changes);changes.clear();post('storage',{changes:list})});changes.set(k,v)};
var memory=function(entries,onChange){var m=new Map(entries),size=0;m.forEach(function(v,k){size+=k.length+v.length});
var remove=function(k){if(!m.has(k))return;size-=k.length+m.get(k).length;m.delete(k);onChange(k,null)};
return{get length(){return m.size},key:function(i){var k=Array.from(m.keys())[i];return k===undefined?null:k},getItem:function(k){k=String(k);return m.has(k)?m.get(k):null},setItem:function(k,v){k=String(k);v=String(v);var old=m.get(k);if(old===v)return;var next=size+v.length-(old===undefined?-k.length:old.length);if(next>${MAX_SAVED_CHARS})throw new DOMException('The artifact storage is full.','QuotaExceededError');size=next;m.set(k,v);onChange(k,v)},removeItem:function(k){remove(String(k))},clear:function(){Array.from(m.keys()).forEach(remove)}}};
[['localStorage',${inlineJson(savedData)},changed],['sessionStorage',[],function(){}]].forEach(function(s){var ok=false;try{ok=!!window[s[0]]}catch(e){}if(!ok){try{Object.defineProperty(window,s[0],{value:memory(s[1],s[2]),configurable:true})}catch(e){}}});
var theme=${themeExpression};
document.documentElement.setAttribute('data-theme',theme);
document.documentElement.style.colorScheme=theme;
window.cynosure={theme:theme};
var text=function(v){try{return v instanceof Error?(v.stack||v.message):typeof v==='string'?v:JSON.stringify(v)}catch(e){return String(v)}};
// Capturing, because a script that fails to load only tells its own element.
window.addEventListener('error',function(e){var t=e.target;if(t&&t!==window){if(t.tagName==='SCRIPT')post('error',{message:t.src?'Could not load '+t.src+'. Its host may not be allowed, or there is no internet connection.':'A library this artifact imports could not be loaded. Check the internet connection.'});return}
post('error',{message:String(e.message||'Script error'),detail:e.error&&e.error.stack?String(e.error.stack):(e.filename?e.filename+':'+e.lineno+':'+e.colno:'')})},true);
window.addEventListener('unhandledrejection',function(e){var r=e.reason;post('error',{message:String(r&&r.message||r),detail:r&&r.stack?String(r.stack):''})});
var original=console.error;console.error=function(){try{post('console-error',{message:Array.prototype.map.call(arguments,text).join(' ').slice(0,4000)})}catch(e){}return original.apply(console,arguments)};
window.addEventListener('load',function(){post('ready')});
})();</script>`
}

const BASE_STYLE = `<style>
:root{color-scheme:light dark;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
html,body{margin:0;min-height:100%}
</style>`

function page(options: RenderOptions, head: string, body: string): string {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
${bootstrapScript(options)}
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(options.title)}</title>
${head}
</head>
<body>
${body}
</body>
</html>`
}

/** Insert the bootstrap script as the very first thing the document runs. */
function injectIntoHtml(source: string, options: RenderOptions): string {
    // charset first: a downloaded copy has no Content-Type header to go by.
    const bootstrap = `<meta charset="utf-8">\n${bootstrapScript(options)}`
    const headOpen = source.match(/<head(?:\s[^>]*)?>/i)
    if (headOpen?.index !== undefined) {
        const at = headOpen.index + headOpen[0].length
        return `${source.slice(0, at)}\n${bootstrap}\n${source.slice(at)}`
    }
    const htmlOpen = source.match(/<html(?:\s[^>]*)?>/i)
    if (htmlOpen?.index !== undefined) {
        const at = htmlOpen.index + htmlOpen[0].length
        return `${source.slice(0, at)}\n<head>\n${bootstrap}\n</head>\n${source.slice(at)}`
    }
    // A fragment: give it a document.
    return page(options, BASE_STYLE, source)
}

/**
 * Where the page loads its packages from. It is all or nothing: packages from
 * the CDN bring the CDN's React, and two copies of React break hooks.
 */
function reactImportMap(imports: string[], runtime: ArtifactRuntime | null | undefined): Record<string, string> {
    if (!runtime || !imports.every((specifier) => Object.hasOwn(runtime.modules, specifier))) return REACT_IMPORT_MAP
    const specifiers = new Set([...Object.keys(REACT_IMPORT_MAP), ...imports])
    return Object.fromEntries([...specifiers].flatMap((specifier) =>
        Object.hasOwn(runtime.modules, specifier) ? [[specifier, artifactRuntimeUrl(runtime.modules[specifier])]] : []))
}

/** `dark:` classes follow the theme the bootstrap sets, not the operating system. */
const TAILWIND_CONFIG = `window.tailwind&&(tailwind.config={darkMode:['selector','[data-theme="dark"]']})`

function renderReact(source: string, options: RenderOptions): string {
    const { code, component, imports } = compileReactArtifact(source)
    const importMap = JSON.stringify({ imports: reactImportMap(imports, options.runtime) }, null, 2)
    const tailwind = options.runtime ? artifactRuntimeUrl(options.runtime.tailwind) : 'https://cdn.tailwindcss.com/3.4.17'
    const mount = `
import { createElement as __cyCreateElement } from 'react';
import { createRoot as __cyCreateRoot } from 'react-dom/client';
__cyCreateRoot(document.getElementById('root')).render(__cyCreateElement(${component}));`
    return page(options,
        `${BASE_STYLE}
<script src="${tailwind}"></script>
<script>${TAILWIND_CONFIG}</script>
<script type="importmap">${scriptSafe(importMap)}</script>`,
        `<div id="root"></div>
<script type="module">
${scriptSafe(code)}
${mount}
</script>`)
}

function renderSvg(source: string, options: RenderOptions): string {
    return page(options,
        `${BASE_STYLE}<style>body{display:flex;align-items:center;justify-content:center;min-height:100vh;padding:16px;box-sizing:border-box}svg{max-width:100%;height:auto}</style>`,
        source)
}

function renderMarkdown(source: string, options: RenderOptions): string {
    return page(options,
        `${BASE_STYLE}
<style>body{max-width:760px;margin:0 auto;padding:32px 20px;line-height:1.6}pre{overflow:auto;padding:12px;border-radius:6px;background:rgba(127,127,127,.12)}table{border-collapse:collapse}td,th{border:1px solid rgba(127,127,127,.35);padding:4px 8px}img{max-width:100%}</style>
<script src="https://cdn.jsdelivr.net/npm/marked@12.0.2/marked.min.js"></script>`,
        `<main id="content"></main>
<script type="text/plain" id="source">${escapeHtml(source)}</script>
<script>
var source=document.getElementById('source').textContent;
document.getElementById('content').innerHTML=window.marked?marked.parse(source):'<pre>'+source.replace(/[&<>]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;'}[c]})+'</pre>';
</script>`)
}

function renderMermaid(source: string, options: RenderOptions): string {
    return page(options,
        `${BASE_STYLE}<style>body{display:flex;justify-content:center;padding:24px}</style>`,
        `<pre class="mermaid">${escapeHtml(source)}</pre>
<script type="module">
import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.esm.min.mjs';
mermaid.initialize({ startOnLoad: true, theme: document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'default', securityLevel: 'strict' });
</script>`)
}

/** A complete HTML document that shows the artifact. */
export function renderArtifactDocument(type: ArtifactType, source: string, options: RenderOptions): string {
    switch (type) {
        case 'html': return injectIntoHtml(source, options)
        case 'react': return renderReact(source, options)
        case 'svg': return renderSvg(source, options)
        case 'markdown': return renderMarkdown(source, options)
        case 'mermaid': return renderMermaid(source, options)
    }
}

/** A page that reports why the artifact cannot be shown, styled like an error. */
export function renderArtifactError(message: string, options: RenderOptions): string {
    return page(options,
        `${BASE_STYLE}<style>body{padding:24px;font-size:14px}pre{white-space:pre-wrap;color:#b42318}</style>`,
        `<pre>${escapeHtml(message)}</pre>
<script>window.addEventListener('load',function(){try{parent.postMessage({source:'cynosure-artifact',type:'error',message:${inlineJson(message)}},'*')}catch(e){}})</script>`)
}

/** File extension and type for a standalone download. */
export function artifactExport(type: ArtifactType, format: 'page' | 'source'): { extension: string; mime: string } {
    if (format === 'source') {
        switch (type) {
            case 'html': return { extension: 'html', mime: 'text/plain; charset=utf-8' }
            case 'react': return { extension: 'jsx', mime: 'text/plain; charset=utf-8' }
            case 'svg': return { extension: 'svg', mime: 'image/svg+xml' }
            case 'markdown': return { extension: 'md', mime: 'text/markdown; charset=utf-8' }
            case 'mermaid': return { extension: 'mmd', mime: 'text/plain; charset=utf-8' }
        }
    }
    return { extension: 'html', mime: 'text/html; charset=utf-8' }
}
