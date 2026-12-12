import type { ToolDefinition, ToolResult } from '../../gateway/providers/base.provider.js'
import { mediaFileUrlToDataUrl, materializeAudioFiles, materializeImageFiles } from '../../media/media-files.js'

/** Whether a tool's media is newly generated output rather than something it looked up. */
export function toolReturnsGeneratedMedia(tool: ToolDefinition): boolean {
    if (tool.execution?.readOnly === true) return false

    // Some MCP servers omit behavior annotations. Keep common inspection and
    // retrieval tools out of generated files even when they return rich
    // media, while recognizing explicit media-generation names first.
    const originalName = (tool as ToolDefinition & { originalName?: string }).originalName || tool.name
    const normalizedName = originalName.toLowerCase()
    if (/(?:generate|create|render|synthesi[sz]e|imagegen|text[_-]to[_-](?:image|speech|audio|video))/.test(normalizedName)) {
        return true
    }
    if (/(?:^|[_-])(?:view|read|inspect|open|get|fetch|download|search|list|retrieve|screenshot|capture)(?:[_-]|$)/.test(normalizedName)) {
        return false
    }
    return true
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
