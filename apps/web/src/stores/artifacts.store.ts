import { defineStore, acceptHMRUpdate } from 'pinia'
import { ref } from 'vue'
import { useEventListener, useLocalStorage } from '@vueuse/core'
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
  /** Source edited by hand and not saved yet, per version. Kept here so it survives closing the panel or opening another artifact. */
  const drafts = ref<Record<string, string>>({})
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

  function draft(id: string, version: number): string | undefined {
    return drafts.value[versionKey(id, version)]
  }

  /** Keep edited source; null, or the saved source again, drops the draft. */
  function setDraft(id: string, version: number, content: string | null): void {
    const key = versionKey(id, version)
    if (content !== null && content !== versions.value[key]?.content) drafts.value[key] = content
    else delete drafts.value[key]
  }

  /** Versions of an artifact with unsaved edits, newest first. */
  function draftVersions(id: string): number[] {
    return (details.value[id]?.versions ?? []).map((entry) => entry.version)
      .filter((version) => draft(id, version) !== undefined).reverse()
  }

  /** Save the edits made to a version as a new version, which becomes the latest. */
  async function saveDraft(id: string, version: number): Promise<void> {
    const content = draft(id, version)
    if (content === undefined) return
    const { artifactId, type, content: savedContent, ...info } = await api.artifacts.addVersion(id, content)
    versions.value = { ...versions.value, [versionKey(id, info.version)]: { artifactId, type, content: savedContent, ...info } }
    const detail = details.value[id]
    if (detail) {
      details.value = { ...details.value, [id]: {
        ...detail, title: info.title, currentVersion: info.version, updatedAt: info.createdAt, versions: [...detail.versions, info],
      } }
    }
    setDraft(id, version, null)
    revision.value++
  }

  useEventListener(window, 'beforeunload', (event) => {
    if (!Object.keys(drafts.value).length) return
    event.preventDefault()
    event.returnValue = ''
  })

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
    for (const version of draftVersions(id)) setDraft(id, version, null)
    const { [id]: _removed, ...rest } = details.value
    void _removed
    details.value = rest
    revision.value++
  }

  return {
    openId, openVersion, tab, panelWidth, details, revision,
    loadDetail, loadVersion, cachedVersion, draft, setDraft, draftVersions, saveDraft, open, close, noteToolResult, rename, setHasSavedData, remove,
  }
})

if (import.meta.hot) import.meta.hot.accept(acceptHMRUpdate(useArtifactsStore, import.meta.hot))
