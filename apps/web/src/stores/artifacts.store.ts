import { defineStore, acceptHMRUpdate } from 'pinia'
import { ref } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { api } from '../api/client'
import type { ArtifactDetail, ArtifactToolResultRef, ArtifactVersionContent } from '@shared/types'
import { SK_ARTIFACT_PANEL_WIDTH } from '@/utils/storage-keys'

export type ArtifactTab = 'preview' | 'code'

/** The artifact shown in the panel beside the chat, and cached artifact data. */
export const useArtifactsStore = defineStore('artifacts', () => {
  /** Open artifact and version; null when the panel is closed. */
  const openId = ref<string | null>(null)
  const openVersion = ref<number | null>(null)
  const tab = ref<ArtifactTab>('preview')
  const panelWidth = useLocalStorage(SK_ARTIFACT_PANEL_WIDTH, 640)
  const details = ref<Record<string, ArtifactDetail>>({})
  const versions = ref<Record<string, ArtifactVersionContent>>({})
  /** Bumped when artifacts change, so lists reload. */
  const revision = ref(0)

  const versionKey = (id: string, version: number) => `${id}@${version}`

  async function loadDetail(id: string, force = false): Promise<ArtifactDetail> {
    if (!force && details.value[id]) return details.value[id]
    const detail = await api.artifacts.get(id)
    details.value = { ...details.value, [id]: detail }
    return detail
  }

  async function loadVersion(id: string, version: number): Promise<ArtifactVersionContent> {
    const key = versionKey(id, version)
    // Versions never change once saved.
    if (versions.value[key]) return versions.value[key]
    const content = await api.artifacts.getVersion(id, version)
    versions.value = { ...versions.value, [key]: content }
    return content
  }

  function cachedVersion(id: string, version: number): ArtifactVersionContent | undefined {
    return versions.value[versionKey(id, version)]
  }

  /** Open an artifact; without a version, its latest. */
  function open(id: string, version?: number): void {
    openId.value = id
    openVersion.value = version ?? null
    tab.value = 'preview'
  }

  function close(): void {
    openId.value = null
    openVersion.value = null
  }

  /**
   * A tool just created or changed an artifact. Refresh what is cached and,
   * when the change happened live in the visible chat, show it.
   */
  function noteToolResult(ref: ArtifactToolResultRef, show: boolean): void {
    revision.value++
    void loadDetail(ref.id, true).catch(() => undefined)
    if (show) open(ref.id, ref.version)
    else if (openId.value === ref.id && openVersion.value !== null && openVersion.value < ref.version) openVersion.value = ref.version
  }

  async function rename(id: string, title: string): Promise<void> {
    const summary = await api.artifacts.rename(id, title)
    if (details.value[id]) details.value = { ...details.value, [id]: { ...details.value[id], ...summary } }
    revision.value++
  }

  function setHasSavedData(id: string, hasSavedData: boolean): void {
    const detail = details.value[id]
    if (detail && detail.hasSavedData !== hasSavedData) details.value = { ...details.value, [id]: { ...detail, hasSavedData } }
  }

  async function remove(id: string): Promise<void> {
    await api.artifacts.remove(id)
    if (openId.value === id) close()
    const { [id]: _removed, ...rest } = details.value
    void _removed
    details.value = rest
    revision.value++
  }

  return {
    openId, openVersion, tab, panelWidth, details, revision,
    loadDetail, loadVersion, cachedVersion, open, close, noteToolResult, rename, setHasSavedData, remove,
  }
})

if (import.meta.hot) import.meta.hot.accept(acceptHMRUpdate(useArtifactsStore, import.meta.hot))
