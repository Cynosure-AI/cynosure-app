/**
 * The parts of the data directory that hold credentials: the database with the
 * provider and MCP server keys, and the MCP sign-ins. No tool may open them, in
 * any permission mode, because what a tool reads goes to the model provider and
 * can be sent on by a prompt injection.
 */
import { chmodSync, realpathSync } from 'node:fs'
import * as path from 'node:path'
import { getAppDataDir } from '../data-dir.js'

const PRIVATE_DIR_NAMES = ['sqlite', 'mcp-oauth']

export const PRIVATE_DATA_REASON = 'Cynosure keeps its API keys and sign-ins there, so tools can never open it'

function isWithin(parent: string, child: string): boolean {
    const relative = path.relative(parent, child)
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

/** The private folders, as configured and with links resolved. */
export function privateDataPaths(): string[] {
    const configured = path.resolve(getAppDataDir())
    let real = configured
    try { real = realpathSync(configured) } catch { /* Not created yet. */ }
    return [...new Set([configured, real])].flatMap((dir) => PRIVATE_DIR_NAMES.map((name) => path.join(dir, name)))
}

/** Whether a path with its links resolved is one of the private folders or inside one. */
export function isPrivateDataPath(resolved: string): boolean {
    return privateDataPaths().some((dir) => isWithin(dir, resolved))
}

/** Whether a folder has a private folder somewhere below it, so that moving or copying it takes the keys along. */
export function containsPrivateData(resolved: string): boolean {
    return privateDataPaths().some((dir) => isWithin(resolved, dir))
}

/** Cheap check for walks through many folders: `fullPath` is reached from a resolved path without following links. */
export function isPrivateDataFolder(name: string, fullPath: string): boolean {
    return PRIVATE_DIR_NAMES.includes(name) && isPrivateDataPath(fullPath)
}

/** Keep other users of this computer out of a private folder. Windows profiles are private already. */
export function restrictToOwner(dir: string): void {
    if (process.platform === 'win32') return
    try {
        chmodSync(dir, 0o700)
    } catch (error) {
        console.warn(`[data] Could not restrict access to ${dir}:`, error instanceof Error ? error.message : error)
    }
}
