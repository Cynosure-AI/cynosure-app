import { computed, ref, type Ref, type WritableComputedRef } from 'vue'
import { selectionAfterClick } from '../utils/selection'

/**
 * Selecting several items of a list, with Shift-click for a range. `order` gives
 * the ids that can be selected, as they are shown. Pass `model` when the selection
 * is kept somewhere else.
 *
 * Use it with SelectionCheckbox on the rows and SelectionBar for the actions.
 * `visibleIds` leaves out selected items a filter hides, so an action never
 * touches something the user cannot see.
 */
export function useSelection(
  order: () => readonly string[],
  model: Ref<string[]> | WritableComputedRef<string[]> = ref<string[]>([]),
) {
  /** Where a Shift-click range starts: the last item clicked without Shift. */
  let anchor: string | null = null

  const selected = computed(() => new Set(model.value))
  const visibleIds = computed(() => order().filter(id => selected.value.has(id)))
  const allSelected = computed(() => visibleIds.value.length > 0 && visibleIds.value.length === order().length)
  const someSelected = computed(() => visibleIds.value.length > 0 && !allSelected.value)

  function toggle(id: string, range = false): void {
    const ids = order()
    if (!ids.includes(id)) return
    // An empty selection has no start, whoever emptied it.
    const start = range && model.value.length ? anchor : null
    model.value = selectionAfterClick(model.value, ids, id, start)
    if (start === null || !ids.includes(start)) anchor = id
  }

  function selectAll(): void {
    model.value = [...new Set([...model.value, ...order()])]
  }

  function toggleAll(): void {
    if (!allSelected.value) return selectAll()
    const shown = new Set(order())
    model.value = model.value.filter(id => !shown.has(id))
  }

  function remove(id: string): void {
    model.value = model.value.filter(item => item !== id)
  }

  function clear(): void {
    model.value = []
  }

  return {
    selectedIds: model, visibleIds, allSelected, someSelected,
    isSelected: (id: string) => selected.value.has(id),
    toggle, selectAll, toggleAll, remove, clear,
  }
}
