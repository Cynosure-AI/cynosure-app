/**
 * Every theme the app offers, in picker order. The preferences store, the boot
 * script, the theme picker, branding and settings search all read this list, so
 * code never needs to compare theme names. See THEMING.md for adding a theme.
 *
 * Keep this file free of imports: vite.config.ts loads it to build the boot script.
 */
interface ThemeDefinition {
  /** Stored preference, `data-theme` value and palette file name. */
  id: string
  label: string
  icon: string
  /** Whether surfaces are dark; drives `dark:` utilities, provider logos and artifact pages. */
  scheme: 'light' | 'dark'
  logo: 'red' | 'blue' | 'yellow' | 'green'
  /** Keeps the water field faintly visible behind every page, not only on a fresh chat. */
  ambientWater?: boolean
  /** Extra words that find the theme in settings search, besides its label. */
  searchTerms: string[]
  /** Earlier ids that saved preferences may still hold. */
  formerIds?: string[]
}

export const THEMES = [
  { id: 'crimson', label: 'Crimson', icon: 'lucide:flame', scheme: 'dark', logo: 'red', searchTerms: ['red'] },
  { id: 'dark', label: 'Midnight', icon: 'lucide:moon', scheme: 'dark', logo: 'blue', searchTerms: ['dark', 'blue'] },
  { id: 'light', label: 'Light', icon: 'lucide:sun', scheme: 'light', logo: 'blue', searchTerms: ['blue', 'white'] },
  { id: 'blackwall', label: 'Blackwall', icon: 'lucide:scan-eye', scheme: 'dark', logo: 'red', ambientWater: true, searchTerms: ['hud', 'scanlines', 'red'], formerIds: ['virtualboy'] },
  { id: 'netrunner', label: 'Netrunner', icon: 'lucide:cpu', scheme: 'dark', logo: 'yellow', ambientWater: true, searchTerms: ['cyberpunk', 'yellow', 'cyan'], formerIds: ['cyberpunk'] },
  { id: 'emerald', label: 'Emerald', icon: 'lucide:sparkles', scheme: 'dark', logo: 'green', searchTerms: ['green', 'gold'] },
  { id: 'industrial', label: 'Industrial', icon: 'lucide:factory', scheme: 'dark', logo: 'yellow', searchTerms: ['amber', 'orange'] },
  { id: 'monochrome', label: 'Monochrome', icon: 'lucide:contrast', scheme: 'dark', logo: 'red', searchTerms: ['black and white', 'gray'] },
] as const satisfies readonly ThemeDefinition[]

export type ThemeId = (typeof THEMES)[number]['id']
export type Theme = ThemeDefinition & { id: ThemeId }

export const DEFAULT_THEME_ID: ThemeId = 'crimson'

const themesById = new Map<string, Theme>()
for (const theme of THEMES as readonly Theme[]) {
  for (const id of [theme.id, ...(theme.formerIds ?? [])]) themesById.set(id, theme)
}

/** The theme for a stored id, following renames and falling back to the default. */
export function resolveTheme(id: string | null | undefined): Theme {
  return themesById.get(id ?? '') ?? themesById.get(DEFAULT_THEME_ID)!
}

/** Every id a saved preference may hold, mapped to its current theme. */
export function knownThemeIds(): [string, Theme][] {
  return [...themesById]
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme.id
  document.documentElement.dataset.scheme = theme.scheme
}
