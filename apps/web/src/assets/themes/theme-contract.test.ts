import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { THEMES } from '../../themes'

function color(css: string, token: string): string {
  const matches = [...css.matchAll(new RegExp(`--${token}:\\s*(#[0-9a-f]{6})\\s*;`, 'gi'))]
  const value = matches.at(-1)?.[1]
  if (!value) throw new Error(`Missing hex color token ${token}`)
  return value
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
  const linear = channels.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722
}

function contrast(a: string, b: string): number {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (values[0]! + 0.05) / (values[1]! + 0.05)
}

/** The share of `top` painted over `bottom`, as `bg-status-danger/10` does. */
function mix(top: string, bottom: string, share: number): string {
  return '#' + [1, 3, 5].map((index) => {
    const value = parseInt(top.slice(index, index + 2), 16) * share + parseInt(bottom.slice(index, index + 2), 16) * (1 - share)
    return Math.round(value).toString(16).padStart(2, '0')
  }).join('')
}

const mainCss = readFileSync(resolve(process.cwd(), 'src/assets/main.css'), 'utf8')
const tokenNames = (pattern: RegExp): string[] => [...new Set([...mainCss.matchAll(pattern)].map(match => match[1]!))]
const SIGNAL_COLORS = tokenNames(/--(color-(?:status|hue)-[a-z]+):/g)
const SOLID_COLORS = tokenNames(/--(color-status-[a-z]+-solid):/g)

describe('theme palette contract', () => {
  test('white text is readable on the solid status fills', () => {
    expect(SOLID_COLORS).toHaveLength(3)
    for (const token of SOLID_COLORS) expect(contrast('#ffffff', color(mainCss, token)), token).toBeGreaterThanOrEqual(4.5)
  })

  test('every registered theme has one palette file that main.css loads', () => {
    const ids = THEMES.map(theme => theme.id).sort()
    const files = readdirSync(resolve(process.cwd(), 'src/assets/themes')).filter(file => file.endsWith('.css'))
    const imports = [...readFileSync(resolve(process.cwd(), 'src/assets/main.css'), 'utf8').matchAll(/@import "\.\/themes\/([\w-]+)\.css"/g)]
    expect(files.map(file => file.replace('.css', '')).sort()).toEqual(ids)
    expect(imports.map(match => match[1]).sort()).toEqual(ids)
  })

  test.each(THEMES)('$id has one rule of readable palette values', ({ id: theme, scheme }) => {
    const css = readFileSync(resolve(process.cwd(), 'src/assets/themes', `${theme}.css`), 'utf8')
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = [...withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    const scope = `[data-theme="${theme}"]`
    const paletteSelector = theme === 'crimson'
      ? `:is(${scope}, :root:not([data-theme]))`
      : scope
    // Everything else belongs in the theme's artwork file.
    expect(rules.map(rule => rule[1]!.trim())).toEqual([paletteSelector])

    const palette = rules[0]![2]!
    expect(palette.match(/color-scheme:\s*(\w+)/)?.[1]).toBe(scheme)
    const surface = color(palette, 'color-theme-800')
    for (const role of ['secondary', 'muted', 'faint']) {
      expect(contrast(color(palette, `color-ink-${role}`), surface)).toBeGreaterThanOrEqual(4.5)
    }
    // Status and kind colors are used as text, also on a light tint of themselves.
    expect(SIGNAL_COLORS).toHaveLength(17)
    for (const token of SIGNAL_COLORS) {
      const value = color(mainCss + palette, token)
      for (const background of [surface, color(palette, 'color-theme-900')]) {
        expect(contrast(value, background), token).toBeGreaterThanOrEqual(4.5)
        expect(contrast(value, mix(value, background, 0.1)), `${token} on its tint`).toBeGreaterThanOrEqual(4.5)
      }
    }
    const onAccent = color(palette, 'color-accent-on')
    for (const step of ['500', '600']) {
      expect(contrast(onAccent, color(palette, `color-accent-${step}`))).toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe('theme artwork', () => {
  const directory = resolve(process.cwd(), 'src/assets/themes/artwork')
  const files = readdirSync(directory)
  // The table in THEMING.md is the list of classes artwork may style.
  const section = readFileSync(resolve(process.cwd(), 'THEMING.md'), 'utf8').split('## Artwork')[1]!.split('\n## ')[0]!
  const hooks = section.split('\n').filter(line => line.startsWith('|'))
    .flatMap(line => [...line.split('|')[1]!.matchAll(/`\.([\w-]+)`/g)].map(match => match[1]!))

  test('main.css loads every artwork file, each for a registered theme', () => {
    const imports = [...mainCss.matchAll(/@import "\.\/themes\/artwork\/([\w-]+\.css)"/g)].map(match => match[1])
    expect(imports.sort()).toEqual([...files].sort())
    const ids: string[] = THEMES.map(theme => theme.id)
    expect(files.filter(file => !ids.includes(file.replace('.css', '')))).toEqual([])
  })

  test.each(files)('%s styles only its own theme, through documented hooks', (file) => {
    const id = file.replace('.css', '')
    const css = readFileSync(resolve(directory, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, name] of css.matchAll(/@keyframes\s+([\w-]+)/g)) expect(name!.startsWith(`${id}-`), name).toBe(true)

    const selectors = [...css.matchAll(/([^{};]+)\{/g)].map(match => match[1]!.trim())
      .filter(selector => !selector.startsWith('@') && !/^(from|to|[\d.%,\s]+)$/.test(selector))
    expect(selectors.length).toBeGreaterThan(0)
    for (const selector of selectors) {
      // Commas inside :is(…) do not start another selector.
      for (const part of selector.split(/,(?![^(]*\))/)) expect(part.trim().startsWith(`[data-theme="${id}"]`), part).toBe(true)
      for (const [, name] of selector.matchAll(/\.([a-z][\w-]*)/g)) expect(hooks, selector).toContain(name)
    }
  })

  test('every hook is still in a component', () => {
    const source = readdirSync(resolve(process.cwd(), 'src'), { recursive: true, encoding: 'utf8' })
      .filter(path => path.endsWith('.vue') || path.endsWith('formField.ts'))
      .map(path => readFileSync(resolve(process.cwd(), 'src', path), 'utf8')).join('\n')
    expect(hooks.length).toBeGreaterThan(0)
    expect(hooks.filter(hook => !new RegExp(`(?<![\\w-])${hook}(?![\\w-])`).test(source))).toEqual([])
  })
})
