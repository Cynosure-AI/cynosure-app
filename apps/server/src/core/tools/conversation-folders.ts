/**
 * Folders of one conversation in the data directory, deleted together with it:
 * its scratchpad, where the assistant works on files, and its session content,
 * the tool outputs that were too large for the context.
 */
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppDataDir } from '../data-dir.js'

const SCRATCHPAD_DIR_NAME = 'scratchpad'
const SESSION_CONTENT_DIR_NAME = 'session-content'

function conversationDirName(conversationId: string): string {
    return /^[A-Za-z0-9_-]{1,100}$/.test(conversationId)
        ? conversationId
        : createHash('sha256').update(conversationId).digest('hex').slice(0, 32)
}

export function getSessionContentDir(conversationId: string): string {
    return join(getAppDataDir(), SESSION_CONTENT_DIR_NAME, conversationDirName(conversationId))
}

export function getScratchpadDir(conversationId: string): string {
    return join(getAppDataDir(), SCRATCHPAD_DIR_NAME, conversationDirName(conversationId))
}

/** Create the scratchpad if needed. Called on first use, so most chats never have the folder. */
export function ensureScratchpad(conversationId: string): string {
    const dir = getScratchpadDir(conversationId)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    return dir
}

async function removeFolder(dir: string): Promise<void> {
    try {
        await rm(dir, { recursive: true, force: true, maxRetries: 3 })
    } catch (error) {
        console.warn('[conversation-folders] Could not delete a folder:', error instanceof Error ? error.message : error)
    }
}

/** Delete the scratchpad and saved outputs of a conversation. */
export async function deleteConversationFolders(conversationId: string): Promise<void> {
    await removeFolder(getSessionContentDir(conversationId))
    await removeFolder(getScratchpadDir(conversationId))
}

/** Delete the scratchpads and saved outputs of every conversation. */
export async function deleteAllConversationFolders(): Promise<void> {
    await removeFolder(join(getAppDataDir(), SESSION_CONTENT_DIR_NAME))
    await removeFolder(join(getAppDataDir(), SCRATCHPAD_DIR_NAME))
}

/** Tools whose work needs a folder. */
const FILE_WORK_TOOLS = new Set(['shell_execute', 'file_write', 'attachment_export'])

export function usesScratchpad(toolName: string): boolean {
    return FILE_WORK_TOOLS.has(toolName)
}

/**
 * Added to the system prompt of runs that can work with files. The path stays
 * out of the tool descriptions: they lead the cached prompt, which chats share.
 */
export function buildScratchpadPrompt(conversationId: string, projectDir?: string): string {
    return [
        '## Scratchpad',
        `Your scratchpad for this conversation is ${getScratchpadDir(conversationId)}. Use it for everything that is not a result for the user: scripts, downloads, exported attachments and intermediate files. File tools work there without asking${projectDir ? '' : ', and shell commands start there unless you pass another cwd'}. Sub-agents of this conversation share it; other conversations have their own.`,
        `It is deleted with the conversation. Save finished files ${projectDir ? 'in the project directory, or where the user wants them' : 'where the user wants them, and ask if you do not know where'}, then tell the user the full path.`,
    ].join('\n')
}
