/**
 * The memory folders as a tree of rows: order, collapsed branches, search and
 * guide lines. Search lists every match flat, so rows should show their path then.
 */
import { computed, ref, toValue, type MaybeRefOrGetter } from 'vue'
import type { MemoryFolder } from '../api/types'

export interface MemoryTreeGuide {
  /** The level of the row itself; levels before it only pass a line through. */
  branch: boolean
  /** More rows follow on this level. */
  continues: boolean
}

export function memoryFolderPathParts(folder: MemoryFolder): string[] {
  return folder.isUncategorized ? [] : folder.folderPath.split('/').filter(Boolean)
}

function ancestorPaths(folder: MemoryFolder): string[] {
  const parts = memoryFolderPathParts(folder)
  return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join('/'))
}

function comparePaths(a: MemoryFolder, b: MemoryFolder): number {
  if (a.isUncategorized !== b.isUncategorized) return a.isUncategorized ? -1 : 1
  const left = memoryFolderPathParts(a)
  const right = memoryFolderPathParts(b)
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const order = left[i].localeCompare(right[i])
    if (order) return order
  }
  return left.length - right.length
}

export function useMemoryFolderTree(folders: MaybeRefOrGetter<MemoryFolder[]>, search: MaybeRefOrGetter<string>) {
  const collapsed = ref<Set<string>>(new Set())
  const query = computed(() => toValue(search).toLowerCase().trim())
  const sortedFolders = computed(() => [...toValue(folders)].sort(comparePaths))

  /** Folders with subfolders. Parents that are not in the list have no row to expand, so they are left out. */
  const parentPaths = computed(() => {
    const listed = new Set(toValue(folders).map((folder) => folder.folderPath))
    return new Set(toValue(folders).flatMap(ancestorPaths).filter((path) => listed.has(path)))
  })

  /** Levels above the topmost folder, when the list starts inside a subfolder. */
  const baseDepth = computed(() => {
    const depths = toValue(folders).map((folder) => memoryFolderPathParts(folder).length)
    return depths.length ? Math.min(...depths) : 0
  })

  const visibleFolders = computed(() => {
    if (query.value) {
      return sortedFolders.value.filter((folder) => {
        const text = folder.isUncategorized
          ? `all memory root ${folder.name}`
          : `${folder.name} ${folder.description} ${folder.folderPath}`
        return text.toLowerCase().includes(query.value)
      })
    }
    return sortedFolders.value.filter((folder) => !ancestorPaths(folder).some((path) => collapsed.value.has(path)))
  })

  /** Track the final visible child at each level, including implicit parent paths. */
  const treeGuides = computed(() => {
    const lastChild = new Map<string, string>()
    for (const folder of visibleFolders.value) {
      const parts = memoryFolderPathParts(folder)
      for (let level = 0; level < parts.length; level++) {
        lastChild.set(parts.slice(0, level).join('/'), parts.slice(0, level + 1).join('/'))
      }
    }
    return new Map(visibleFolders.value.map((folder): [string, MemoryTreeGuide[]] => {
      const parts = memoryFolderPathParts(folder)
      return [folder.id, parts.map((_, level) => ({
        branch: level === parts.length - 1,
        continues: lastChild.get(parts.slice(0, level).join('/')) !== parts.slice(0, level + 1).join('/'),
      })).slice(baseDepth.value)]
    }))
  })

  /** Guide lines for a row; none while searching. */
  function guidesFor(folder: MemoryFolder): MemoryTreeGuide[] {
    return query.value ? [] : treeGuides.value.get(folder.id) ?? []
  }

  function hasChildren(folder: MemoryFolder): boolean {
    return !folder.isUncategorized && parentPaths.value.has(folder.folderPath)
  }

  function toggleCollapsed(folder: MemoryFolder): void {
    const next = new Set(collapsed.value)
    if (!next.delete(folder.folderPath)) next.add(folder.folderPath)
    collapsed.value = next
  }

  /** Collapse every branch except those leading to the given folders. */
  function collapseExcept(ids: Iterable<string>): void {
    const wanted = new Set(ids)
    const keepOpen = new Set(toValue(folders).filter((folder) => wanted.has(folder.id)).flatMap(ancestorPaths))
    collapsed.value = new Set([...parentPaths.value].filter((path) => !keepOpen.has(path)))
  }

  /** Open a folder and everything above it. */
  function reveal(folder: MemoryFolder): void {
    const open = new Set([...ancestorPaths(folder), folder.folderPath])
    collapsed.value = new Set([...collapsed.value].filter((path) => !open.has(path)))
  }

  return { query, collapsed, visibleFolders, guidesFor, hasChildren, toggleCollapsed, collapseExcept, reveal }
}
