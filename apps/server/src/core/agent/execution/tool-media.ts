import type { ToolDefinition, ToolResult } from '../../gateway/providers/base.provider.js'
import { mediaFileUrlToDataUrl, materializeAudioFiles, materializeImageFiles } from '../../media/media-files.js'

/** Whether a tool's media is newly generated output rather than something it looked up. */
/** Names that say the tool makes new media; they outrank a server's own read-only hint. */
const MEDIA_MAKER_NAME = /generate(?!d)|synthesi[sz]e|imagegen|text[_-]to[_-](?:image|speech|audio|video)/
const CREATOR_NAME = /create(?!d)|render(?!ed)/
const RETRIEVAL_NAME = /(?:^|[_-])(?:view|read|inspect|open|get|fetch|download|search|grep|find|list|retrieve|screenshot|capture)(?:[_-]|$)/

export function isMediaMakerName(toolName: string): boolean {
    return MEDIA_MAKER_NAME.test(toolName.toLowerCase())
}

/** Tools that hand back existing content, so nothing they name or return is new. */
export function isRetrievalToolName(toolName: string): boolean {
    const name = toolName.toLowerCase()
    // attachment_export only copies what is already attached to the chat.
    return name === 'attachment_export'
        || (RETRIEVAL_NAME.test(name) && !MEDIA_MAKER_NAME.test(name) && !CREATOR_NAME.test(name))
}

export function toolReturnsGeneratedMedia(tool: ToolDefinition): boolean {
    const name = (tool as ToolDefinition & { originalName?: string }).originalName || tool.name
    if (isMediaMakerName(name)) return true
    if (tool.execution?.readOnly === true) return false
    // Some MCP servers omit behavior annotations. Keep common inspection and
    // retrieval tools out of generated files even when they return rich media.
    return !isRetrievalToolName(name)
}

export async function materializeToolImages(res: ToolResult | undefined, conversationId: string): Promise<string[] | undefined> {
    const sources = res?.images?.length ? res.images : res?.imageDataUrls
    if (!sources?.length) return undefined

    try {
        const files = await materializeImageFiles(sources, conversationId)
        return files.map((file) => file.url)
    } catch (err) {
        console.warn('[media] Failed to materialize tool image:', err instanceof Error ? err.message : err)
        const nonInlineImages = res?.images?.filter((source) => !source.startsWith('data:'))
        return nonInlineImages?.length ? nonInlineImages : undefined
    }
}

export async function materializeToolAudio(res: ToolResult | undefined, conversationId: string): Promise<string[] | undefined> {
    if (!res?.audioDataUrls?.length) return undefined
    try {
        const files = await materializeAudioFiles(res.audioDataUrls, conversationId)
        return files.map((file) => file.url)
    } catch (err) {
        console.warn('[media] Failed to materialize tool audio:', err instanceof Error ? err.message : err)
        return undefined
    }
}

export function imageFileUrlsToDataUrls(images: string[] | undefined): string[] | undefined {
    if (!images?.length) return undefined
    const dataUrls: string[] = []
    for (const image of images) {
        const dataUrl = mediaFileUrlToDataUrl(image)
        if (dataUrl) dataUrls.push(dataUrl)
    }
    return dataUrls.length ? dataUrls : undefined
}
