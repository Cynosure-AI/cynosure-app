import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync } from 'fs'
import { isAbsolute, join, relative, resolve } from 'path'
import { getAppDataDir } from '../data-dir.js'

/**
 * Generated media, uploaded attachments and project task files live under
 * `<data>/media`. Builds before 1.0.2 called this folder `artifacts`; that name
 * now belongs to the Artifacts feature (interactive pages), which keeps its
 * content in the database and has no folder of its own.
 */
export const MEDIA_DIR_NAME = 'media'
export const LEGACY_MEDIA_DIR_NAME = 'artifacts'

/** Top-level children of the media folder. A legacy path is mapped only when it names one of them. */
const MEDIA_SUBDIRS = ['conversations', 'attachment-assets', 'projects'] as const

export function getMediaRoot(): string {
    return join(getAppDataDir(), MEDIA_DIR_NAME)
}

export function getLegacyMediaRoot(): string {
    return join(getAppDataDir(), LEGACY_MEDIA_DIR_NAME)
}

export interface LegacyMediaDirResult {
    moved: boolean
    /** Entries left in the legacy folder because the media folder already had them. */
    conflicts: string[]
}

/**
 * Move `<data>/artifacts` to `<data>/media`. Safe to run on every start: it does
 * nothing once the legacy folder is gone. When both exist (for example after a
 * partial move), each entry missing from the media folder is moved over and
 * entries present in both are kept where they are and reported.
 */
export function migrateLegacyMediaDir(
    legacyRoot = getLegacyMediaRoot(),
    mediaRoot = getMediaRoot(),
): LegacyMediaDirResult {
    if (!existsSync(legacyRoot)) return { moved: false, conflicts: [] }
    if (!existsSync(mediaRoot)) {
        renameSync(legacyRoot, mediaRoot)
        return { moved: true, conflicts: [] }
    }
    const conflicts: string[] = []
    mergeInto(legacyRoot, mediaRoot, conflicts)
    removeIfEmpty(legacyRoot)
    return { moved: true, conflicts }
}

function mergeInto(source: string, target: string, conflicts: string[]): void {
    for (const entry of readdirSync(source, { withFileTypes: true })) {
        const from = join(source, entry.name)
        const to = join(target, entry.name)
        if (!existsSync(to)) {
            renameSync(from, to)
        } else if (entry.isDirectory()) {
            mergeInto(from, to, conflicts)
            removeIfEmpty(from)
        } else {
            conflicts.push(from)
        }
    }
}

function removeIfEmpty(dir: string): void {
    try {
        if (readdirSync(dir).length === 0) rmdirSync(dir)
    } catch {
        // Leave the folder; a later start retries.
    }
}

/**
 * Map a path written under the legacy `artifacts` folder to the media folder.
 * Old chat text, backups from older builds and data folders that moved still
 * hold such paths. Returns null when the path is not a legacy media path.
 */
export function mapLegacyMediaPath(filePath: string, mediaRoot = getMediaRoot()): string | null {
    const normalized = filePath.replace(/\\/g, '/')
    const pattern = new RegExp(`/${LEGACY_MEDIA_DIR_NAME}/((?:${MEDIA_SUBDIRS.join('|')})/.+)$`)
    const match = normalized.match(pattern)
    if (!match) return null
    const tail = match[1].split('/')
    if (tail.some((part) => part === '..' || part === '.' || part === '')) return null
    const mapped = join(mediaRoot, ...tail)
    const inside = relative(mediaRoot, mapped)
    if (!inside || inside.startsWith('..') || isAbsolute(inside)) return null
    return mapped
}

/**
 * The path itself when it exists. Otherwise a legacy `artifacts` path is tried
 * under the media folder, and a media path under the legacy folder (for when
 * the folder move at startup could not complete).
 */
export function resolveMediaPath(filePath: string): string {
    if (existsSync(filePath)) return filePath
    const mapped = mapLegacyMediaPath(filePath)
    if (mapped && existsSync(mapped)) return mapped
    if (isInsideDirectory(filePath, getMediaRoot())) {
        const legacy = join(getLegacyMediaRoot(), relative(getMediaRoot(), filePath))
        if (existsSync(legacy)) return legacy
    }
    return filePath
}

/** True when filePath is dir itself or lies inside it. */
export function isInsideDirectory(filePath: string, dir: string): boolean {
    const inside = relative(resolve(dir), resolve(filePath))
    return inside === '' || (!inside.startsWith('..') && !isAbsolute(inside))
}

/** Ensure a media sub-folder exists and return it. */
export function ensureMediaDir(...parts: string[]): string {
    const dir = join(getMediaRoot(), ...parts)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    return dir
}
