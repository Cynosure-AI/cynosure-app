/**
 * Videos the user attaches. They travel as ordinary file attachments, so they
 * are staged, queued and resent like any file; a video model gets their bytes.
 */
import { isUtf8 } from 'node:buffer'
import { readFileSync } from 'fs'
import { extname } from 'path'
import type { FileAttachment } from './file-attachments.js'

const VIDEO_TYPES: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
}

export interface SourceVideo {
    name: string
    /** A base64 data URL for an attached file, or the public link the user gave. */
    url: string
    /** Unknown for links and for containers other than MP4 and MOV. */
    seconds?: number
}

/** The MIME type of a video file name, or null for any other file. */
export function videoMimeType(name: string): string | null {
    return VIDEO_TYPES[extname(name).toLowerCase()] ?? null
}

export function readSourceVideo(file: Pick<FileAttachment, 'name' | 'originalPath'>): SourceVideo {
    const data = readFileSync(file.originalPath)
    // Older versions stored attached videos as decoded text, which destroys them.
    if (!data.length || isUtf8(data)) throw new Error(`"${file.name}" is not a readable video. Attach the original file again.`)
    return {
        name: file.name,
        url: `data:${videoMimeType(file.name) ?? 'video/mp4'};base64,${data.toString('base64')}`,
        seconds: mp4Seconds(data),
    }
}

/** Play length from an MP4 or MOV file's movie header (ISO/IEC 14496-12, `moov/mvhd`). */
export function mp4Seconds(data: Buffer): number | undefined {
    const moov = findBox(data, 'moov')
    const header = moov && findBox(moov, 'mvhd')
    if (!header?.length) return undefined
    const wide = header[0] === 1
    if (header.length < (wide ? 32 : 20)) return undefined
    const timescale = header.readUInt32BE(wide ? 20 : 12)
    const duration = wide ? Number(header.readBigUInt64BE(24)) : header.readUInt32BE(16)
    return timescale && duration ? duration / timescale : undefined
}

/** The content of the first box of a type among the boxes that `data` consists of. */
function findBox(data: Buffer, type: string): Buffer | undefined {
    for (let offset = 0; offset + 8 <= data.length;) {
        let size = data.readUInt32BE(offset)
        let headerSize = 8
        if (size === 1 && offset + 16 <= data.length) {
            size = Number(data.readBigUInt64BE(offset + 8))
            headerSize = 16
        } else if (size === 0) {
            size = data.length - offset
        }
        if (size < headerSize) return undefined
        if (data.toString('latin1', offset + 4, offset + 8) === type) return data.subarray(offset + headerSize, offset + size)
        offset += size
    }
    return undefined
}
