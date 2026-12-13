export interface SelectOption<T extends string | number = string> {
  value: T
  label: string
  imgSrc?: string | null
  iconName?: string
  /** Color classes for the icon, also in the closed field. */
  iconClass?: string
  tooltip?: string
  disabled?: boolean
  /** Small badge to the right of the label. */
  tag?: string
  tagVariant?: 'default' | 'cyan' | 'green' | 'blue' | 'amber' | 'rose'
  /** Shows this icon instead of the tag text. */
  tagIconName?: string
  /** A button at the end of the row, such as a favorite star. */
  actionIconName?: string
  actionActive?: boolean
  actionLabel?: string
  /** Returned with `option-action`. */
  actionData?: unknown
}

export interface SelectOptionGroup<T extends string | number = string> {
  label?: string
  options: SelectOption<T>[]
}

/** Every word of the query has to appear, ignoring case and punctuation. */
export function matchesSearch(text: string, query: string): boolean {
  const words = (value: string): string => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const haystack = words(text)
  return words(query).split(' ').every(term => haystack.includes(term))
}
