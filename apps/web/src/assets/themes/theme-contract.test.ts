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

  test.each(THEMES)('$id keeps readable palette tokens and scoped decorative overrides', ({ id: theme, scheme }) => {
    const css = readFileSync(resolve(process.cwd(), 'src/assets/themes', `${theme}.css`), 'utf8')
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = [...withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    const scope = `[data-theme="${theme}"]`
    const paletteSelector = theme === 'crimson'
      ? `:is(${scope}, :root:not([data-theme]))`
      : scope
    expect(rules[0]?.[1]?.trim()).toBe(paletteSelector)
    expect(rules.filter(rule => rule[1]?.trim() === paletteSelector)).toHaveLength(1)

    // Themes may decorate structural surfaces without overriding utility colors.
    const decorativeProperties = new Set(['box-shadow', 'border-color', 'backdrop-filter'])
    for (const rule of rules.slice(1)) {
      expect(rule[1]?.trim().startsWith(`${scope} `)).toBe(true)
      for (const declaration of rule[2]!.split(';').filter(value => value.trim())) {
        expect(decorativeProperties.has(declaration.split(':')[0]!.trim())).toBe(true)
      }
    }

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
