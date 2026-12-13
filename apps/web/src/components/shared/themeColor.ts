/** A theme color token as a concrete color, for drawing on a canvas. */
export function resolveThemeColor(el: HTMLElement, token: string): string {
  const previous = el.style.color
  el.style.color = `var(${token})`
  const resolved = getComputedStyle(el).color
  el.style.color = previous
  return resolved
}
