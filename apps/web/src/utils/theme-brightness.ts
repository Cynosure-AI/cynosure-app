/**
 * Whether the active theme has a dark surface. Themes are CSS variables, so
 * this resolves the surface color instead of relying on the theme's name.
 */
export function isDarkTheme(): boolean {
  if (typeof document === 'undefined' || !document.body) return true
  const probe = document.createElement('span')
  probe.style.display = 'none'
  probe.style.color = 'var(--color-theme-900)'
  document.body.appendChild(probe)
  const color = getComputedStyle(probe).color
  probe.remove()
  const [r, g, b] = (color.match(/\d+(\.\d+)?/g) ?? []).map(Number)
  if (r === undefined || g === undefined || b === undefined) return true
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5
}
