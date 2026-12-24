import { marked } from 'marked'
import { markedHighlight } from 'marked-highlight'
import hljs from 'highlight.js/lib/core'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import python from 'highlight.js/lib/languages/python'
import bash from 'highlight.js/lib/languages/bash'
import json from 'highlight.js/lib/languages/json'
import xml from 'highlight.js/lib/languages/xml'
import css from 'highlight.js/lib/languages/css'
import sql from 'highlight.js/lib/languages/sql'
import yaml from 'highlight.js/lib/languages/yaml'
import markdown from 'highlight.js/lib/languages/markdown'
import go from 'highlight.js/lib/languages/go'
import rust from 'highlight.js/lib/languages/rust'
import java from 'highlight.js/lib/languages/java'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import php from 'highlight.js/lib/languages/php'
import ruby from 'highlight.js/lib/languages/ruby'
import plaintext from 'highlight.js/lib/languages/plaintext'
import DOMPurify from 'dompurify'

hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('js', javascript)
hljs.registerLanguage('typescript', typescript)
hljs.registerLanguage('ts', typescript)
hljs.registerLanguage('python', python)
hljs.registerLanguage('py', python)
hljs.registerLanguage('bash', bash)
hljs.registerLanguage('sh', bash)
hljs.registerLanguage('shell', bash)
hljs.registerLanguage('json', json)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('html', xml)
hljs.registerLanguage('css', css)
hljs.registerLanguage('sql', sql)
hljs.registerLanguage('yaml', yaml)
hljs.registerLanguage('yml', yaml)
hljs.registerLanguage('markdown', markdown)
hljs.registerLanguage('md', markdown)
hljs.registerLanguage('go', go)
hljs.registerLanguage('rust', rust)
hljs.registerLanguage('java', java)
hljs.registerLanguage('cpp', cpp)
hljs.registerLanguage('c', cpp)
hljs.registerLanguage('csharp', csharp)
hljs.registerLanguage('cs', csharp)
hljs.registerLanguage('php', php)
hljs.registerLanguage('ruby', ruby)
hljs.registerLanguage('rb', ruby)
hljs.registerLanguage('plaintext', plaintext)
hljs.registerLanguage('text', plaintext)

marked.use(
    markedHighlight({
        emptyLangClass: 'hljs',
        langPrefix: 'hljs language-',
        highlight(code: string, lang: string) {
            let clean = code
                .replace(/<span\s+class="hljs-[^"]*">/g, '')
                .replace(/<\/span>/g, '')
            if (!/^(html|xml|svg|xhtml|htm)$/i.test(lang || '')) {
                clean = clean
                    .replace(/&amp;/g, '&')
                    .replace(/&lt;/g, '<')
                    .replace(/&gt;/g, '>')
                    .replace(/&quot;/g, '"')
                    .replace(/&apos;/g, "'")
                    .replace(/&nbsp;/g, ' ')
            }
            clean = clean
                .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(parseInt(n, 10)))
                .replace(/&#x([a-fA-F0-9]+);/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
            if (lang && hljs.getLanguage(lang)) {
                return hljs.highlight(clean, { language: lang }).value
            }
            return hljs.highlightAuto(clean).value
        }
    })
)

/** Source as highlighted HTML, escaped, with its characters unchanged; for text that must line up with the original. */
export function highlightSource(code: string, language: string): string {
    return hljs.highlight(code, { language: hljs.getLanguage(language) ? language : 'plaintext' }).value
}

const mermaidToggleBtn = `<button class="mermaid-toggle-btn" title="Show code"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg></button>`

marked.use({
    renderer: {
        link({ href, text }: { href: string; text: string }) {
            const safeHref = (href || '').replace(/["<>]/g, '')
            return `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${text}</a>`
        },
        code({ text, lang, escaped }: { text: string; lang?: string; escaped?: boolean }) {
            const langLabel = (lang || '').split(/\s/)[0].replace(/[<>&"']/g, '')
            const codeContent = escaped ? text : text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            const langClass = langLabel ? `hljs language-${langLabel}` : 'hljs'
            const copyBtn = `<button class="code-copy-btn" title="Copy code"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg></button>`
            if (langLabel.toLowerCase() === 'mermaid') {
                // Rendered into a diagram after mount (see utils/mermaid.ts); the code stays as fallback.
                const actions = `<div class="code-header-actions">${mermaidToggleBtn}${copyBtn}</div>`
                const header = `<div class="code-header"><span>${langLabel}</span>${actions}</div>`
                return `<div class="code-block-wrapper mermaid-block">${header}<div class="mermaid-diagram"></div><pre><code class="${langClass}">${codeContent}</code></pre></div>`
            }
            const headerHtml = `<div class="code-header"><span>${langLabel}</span>${copyBtn}</div>`
            return `<div class="code-block-wrapper">${headerHtml}<pre><code class="${langClass}">${codeContent}</code></pre></div>`
        }
    }
})

marked.setOptions({ breaks: true })

/** Rewrite local filesystem paths in rendered media/link attributes to use the file-serving API. */
function rewriteLocalFilePaths(html: string): string {
    return html
      .replace(
        /(<img\s[^>]*\bsrc=["'])((?:file:\/\/)?\/[^"']+)(["'])/gi,
        (_match, before, src, after) => {
            const cleanPath = decodeUrlPath(src.replace(/^file:\/\//, ''))
            if (cleanPath.startsWith('/api/') || cleanPath.startsWith('/ws')) return _match
            return `${before}/api/files?path=${encodeURIComponent(cleanPath)}${after}`
        }
      )
      .replace(
        /(<a\s[^>]*\bhref=["'])((?:file:\/\/)?\/[^"']+\.(?:pdf|docx?|odt|rtf|txt|md))(["'])/gi,
        (_match, before, href, after) => {
            const cleanPath = decodeUrlPath(href.replace(/^file:\/\//, ''))
            if (cleanPath.startsWith('/api/') || cleanPath.startsWith('/ws')) return _match
            return `${before}/api/files?path=${encodeURIComponent(cleanPath)}${after}`
        }
      )
}

function decodeUrlPath(path: string): string {
    try {
        return decodeURIComponent(path)
    } catch {
        return path
    }
}

export function renderMarkdown(text: string): string {
    try {
        const html = marked.parse(text) as string
        // Assistant and tool output is untrusted. Marked intentionally preserves raw
        // HTML, so rendering its output directly would allow event handlers and unsafe
        // URL schemes to execute in the application origin.
        const sanitized = DOMPurify.sanitize(rewriteLocalFilePaths(html), {
            USE_PROFILES: { html: true, svg: true },
            ADD_ATTR: ['target'],
            FORBID_TAGS: ['form', 'input', 'textarea', 'select', 'option', 'style'],
            FORBID_ATTR: ['style'],
        })
        return hardenSanitizedHtml(sanitized)
    } catch {
        // The fallback is also rendered with v-html, so it must be escaped.
        return text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;')
    }
}

/**
 * Keep output inert even in runtimes where DOMPurify cannot enable its full
 * DOM feature set (for example, lightweight webviews and test DOMs).
 */
function hardenSanitizedHtml(html: string): string {
    const template = document.createElement('template')
    template.innerHTML = html
    template.content.querySelectorAll('script, form, input, textarea, select, option, style, iframe, object, embed')
        .forEach((element) => element.remove())

    for (const element of template.content.querySelectorAll('*')) {
        for (const attribute of Array.from(element.attributes)) {
            const name = attribute.name.toLowerCase()
            if (name.startsWith('on') || name === 'style' || name === 'srcdoc') {
                element.removeAttribute(attribute.name)
                continue
            }
            if (name === 'href' || name === 'src' || name === 'xlink:href') {
                const normalized = attribute.value.replace(/[\u0000-\u0020]+/g, '').toLowerCase()
                if (/^(?:javascript|vbscript|data:text\/html):/.test(normalized)) {
                    element.removeAttribute(attribute.name)
                }
            }
        }
    }

    return template.innerHTML
}

export function handleMarkdownClick(e: MouseEvent): void {
    const toggle = (e.target as HTMLElement).closest('.mermaid-toggle-btn') as HTMLElement | null
    const mermaidBlock = toggle?.closest('.mermaid-block') as HTMLElement | null
    if (toggle && mermaidBlock) {
        const showCode = mermaidBlock.dataset.view !== 'code'
        mermaidBlock.dataset.view = showCode ? 'code' : 'diagram'
        toggle.title = showCode ? 'Show diagram' : 'Show code'
        return
    }
    const btn = (e.target as HTMLElement).closest('.code-copy-btn') as HTMLElement | null
    if (!btn) return
    const wrapper = btn.closest('.code-block-wrapper')
    const code = wrapper?.querySelector('code')
    if (!code) return
    navigator.clipboard.writeText(code.textContent || '')
    btn.classList.add('copied')
    btn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
    setTimeout(() => {
        btn.classList.remove('copied')
        btn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>'
    }, 1500)
}
