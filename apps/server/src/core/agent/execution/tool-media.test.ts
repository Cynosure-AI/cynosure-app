import { describe, expect, test } from 'vitest'
import type { ToolDefinition } from '../../gateway/providers/base.provider.js'
import { isRetrievalToolName, toolReturnsGeneratedMedia } from './tool-media.js'

const tool = (name: string, readOnly?: boolean) => ({ name, ...(readOnly === undefined ? {} : { execution: { readOnly } }) }) as ToolDefinition

describe('generated media', () => {
    test('a generating tool makes media even when its server calls it read-only', () => {
        expect(toolReturnsGeneratedMedia(tool('generate_image', true))).toBe(true)
        expect(toolReturnsGeneratedMedia(tool('text_to_speech'))).toBe(true)
        expect(toolReturnsGeneratedMedia(tool('create_chart'))).toBe(true)
    })

    test('viewing and fetching tools return context', () => {
        expect(toolReturnsGeneratedMedia(tool('render_3d_model', true))).toBe(false)
        expect(toolReturnsGeneratedMedia(tool('browser_take_screenshot'))).toBe(false)
        expect(toolReturnsGeneratedMedia(tool('list_generated_images'))).toBe(false)
        expect(isRetrievalToolName('attachment_export')).toBe(true)
        expect(isRetrievalToolName('shell_execute')).toBe(false)
    })
})
