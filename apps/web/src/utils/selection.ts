/**
 * The selection after a click on `id`: toggled, or with an `anchor` every item
 * between the anchor and `id` added, in the order the list shows them.
 */
export function selectionAfterClick(
  selected: readonly string[],
  order: readonly string[],
  id: string,
  anchor: string | null,
): string[] {
  const from = anchor === null ? -1 : order.indexOf(anchor)
  const to = order.indexOf(id)
  if (from !== -1 && to !== -1) {
    return [...new Set([...selected, ...order.slice(Math.min(from, to), Math.max(from, to) + 1)])]
  }
  return selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id]
}

/** Names for a confirm dialog: the first few, then how many more. */
export function nameList(names: readonly string[], shown = 4): string {
  if (names.length <= shown + 1) return names.join(', ')
  return `${names.slice(0, shown).join(', ')} and ${names.length - shown} more`
}
