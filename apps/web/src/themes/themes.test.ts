import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { DEFAULT_THEME_ID, THEMES, knownThemeIds, resolveTheme } from '.'
import { bundleIcons } from '../../vite/bundled-icons'
import { themeBootScript } from '../../vite/theme-boot'
import { SK_THEME } from '../utils/storage-keys'

const root = document.documentElement.dataset

function boot(stored: string | null): { theme?: string; scheme?: string } {
  if (stored === null) localStorage.removeItem(SK_THEME)
  else localStorage.setItem(SK_THEME, stored)
  new Function(themeBootScript())()
  return { theme: root.theme, scheme: root.scheme }
}

describe('theme registry', () => {
  test('keeps current and former ids unique', () => {
    const ids = THEMES.flatMap(theme => [theme.id, ...('formerIds' in theme ? theme.formerIds : [])])
    expect(new Set(ids).size).toBe(ids.length)
  })

  test('falls back to the default for unknown ids', () => {
    expect(resolveTheme('obsidian').id).toBe(DEFAULT_THEME_ID)
    expect(resolveTheme(null).id).toBe(DEFAULT_THEME_ID)
  })
})

describe('theme boot script', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => {
    delete root.theme
    delete root.scheme
  })

  test.each(knownThemeIds().map(([id]) => id).concat('obsidian', 'constructor'))('applies %s like the app does', (stored) => {
    const { id, scheme } = resolveTheme(stored)
    expect(boot(stored)).toEqual({ theme: id, scheme })
  })

  test('applies the default without a saved theme', () => {
    expect(boot(null).theme).toBe(DEFAULT_THEME_ID)
  })
})

describe('bundled icons', () => {
  test('every icon named in the app exists in its icon set', () => {
    const { missing, names } = bundleIcons()
    expect(missing).toEqual([])
    for (const { icon } of THEMES) expect(names.has(icon)).toBe(true)
  })
})
