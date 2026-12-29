import { describe, expect, test } from 'vitest'
import { mp4Seconds, videoMimeType } from './source-videos.js'
import { testMp4 } from './source-videos.test-helper.js'

describe('source videos', () => {
    test('recognises videos by file name', () => {
        expect(videoMimeType('WhatsApp Video 2026-12-29 at 13.48.39.mp4')).toBe('video/mp4')
        expect(videoMimeType('CLIP.MOV')).toBe('video/quicktime')
        expect(videoMimeType('notes.txt')).toBeNull()
    })

    test('reads the play length from the movie header', () => {
        expect(mp4Seconds(testMp4(32.066))).toBeCloseTo(32.066)
    })

    test('leaves the length open for damaged or other files', () => {
        expect(mp4Seconds(Buffer.from('not a video at all'))).toBeUndefined()
        expect(mp4Seconds(testMp4(5).subarray(0, 40))).toBeUndefined()
        expect(mp4Seconds(Buffer.alloc(0))).toBeUndefined()
    })
})
