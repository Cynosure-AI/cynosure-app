import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { getIcons } from '@iconify/utils'
import type { IconifyJSON } from '@iconify/vue'
import type { Plugin } from 'vite'

/** Icon sets installed as `@iconify-json/<prefix>`. */
const ICON_NAME = /\b(lucide|mdi|simple-icons):([a-z0-9]+(?:-[a-z0-9]+)*)/g
const MODULE_ID = 'virtual:bundled-icons'
const RESOLVED_ID = `\0${MODULE_ID}`
const SOURCE_DIR = resolve(import.meta.dirname, '../src')

const require = createRequire(import.meta.url)

function isAppSource(file: string): boolean {
  return /\.(vue|ts)$/.test(file) && !file.endsWith('.test.ts')
}

function iconNames(source: string): string[] {
  return [...source.matchAll(ICON_NAME)].map(match => match[0])
}

/** Every icon named in the app's source, grouped into one small collection per set. */
export function bundleIcons(): { names: Set<string>; collections: IconifyJSON[]; missing: string[] } {
  const names = new Set<string>()
  for (const file of readdirSync(SOURCE_DIR, { recursive: true, encoding: 'utf8' })) {
    if (isAppSource(file)) iconNames(readFileSync(resolve(SOURCE_DIR, file), 'utf8')).forEach(name => names.add(name))
  }

  const bySet = new Map<string, string[]>()
  for (const name of [...names].sort()) {
    const [prefix, icon] = name.split(':') as [string, string]
    bySet.set(prefix, [...(bySet.get(prefix) ?? []), icon])
  }

  const collections: IconifyJSON[] = []
  const missing: string[] = []
  for (const [prefix, icons] of bySet) {
    const set = JSON.parse(readFileSync(require.resolve(`@iconify-json/${prefix}/icons.json`), 'utf8')) as IconifyJSON
    const subset = getIcons(set, icons, true)
    if (!subset) {
      missing.push(...icons.map(icon => `${prefix}:${icon}`))
      continue
    }
    missing.push(...(subset.not_found ?? []).map(icon => `${prefix}:${icon}`))
    delete subset.not_found
    collections.push(subset)
  }
  return { names, collections, missing }
}

/**
 * Serves the used icons as `virtual:bundled-icons`. Without it, Iconify downloads
 * every icon from its public API and the app has no icons offline.
 */
export function bundledIcons(): Plugin {
  let bundled = new Set<string>()
  let isBuild = false
  return {
    name: 'cynosure:bundled-icons',
    configResolved(config) {
      isBuild = config.command === 'build'
    },
    resolveId: id => id === MODULE_ID ? RESOLVED_ID : undefined,
    load(id) {
      if (id !== RESOLVED_ID) return
      const { names, collections, missing } = bundleIcons()
      if (missing.length) {
        const message = `Unknown icons: ${missing.join(', ')}`
        if (isBuild) this.error(message)
        this.warn(message)
      }
      bundled = names
      return `export default ${JSON.stringify(collections)}`
    },
    async handleHotUpdate({ file, read, server }) {
      if (!file.startsWith(SOURCE_DIR) || !isAppSource(file)) return
      if (iconNames(await read()).every(name => bundled.has(name))) return
      const module = server.moduleGraph.getModuleById(RESOLVED_ID)
      if (!module) return
      server.moduleGraph.invalidateModule(module)
      server.ws.send({ type: 'full-reload' })
      return []
    },
  }
}
