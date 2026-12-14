import type { Plugin } from 'vite'
import { DEFAULT_THEME_ID, knownThemeIds } from '../src/themes'
import { SK_THEME } from '../src/utils/storage-keys'

/** Applies the saved theme before the app loads, so the page never flashes the default one. */
export function themeBootScript(): string {
  const themes = Object.fromEntries(knownThemeIds().map(([id, theme]) => [id, [theme.id, theme.scheme]]))
  return `(function () {
  var themes = ${JSON.stringify(themes)}
  var stored = null
  try { stored = localStorage.getItem(${JSON.stringify(SK_THEME)}) } catch (_) { /* Storage is blocked; use the default. */ }
  var theme = Object.prototype.hasOwnProperty.call(themes, stored) ? themes[stored] : themes[${JSON.stringify(DEFAULT_THEME_ID)}]
  document.documentElement.dataset.theme = theme[0]
  document.documentElement.dataset.scheme = theme[1]
})()`
}

export function themeBoot(): Plugin {
  return {
    name: 'cynosure:theme-boot',
    transformIndexHtml: () => [{ tag: 'script', children: themeBootScript(), injectTo: 'head' }],
  }
}
