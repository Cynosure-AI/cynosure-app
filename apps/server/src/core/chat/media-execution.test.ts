import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import type { getGateway } from '../gateway/gateway.js'
import type { VideoGenerationModelInfo } from '../gateway/providers/base.provider.js'
import { testMp4 } from '../media/source-videos.test-helper.js'
import { executeImageModel, executeTranscriptionModel, executeVideoModel } from './media-execution.js'

vi.mock('../media/media-files.js', () => ({
  materializeMediaBuffer: vi.fn((_data, _type, _conversationId, kind) => ({ url: `/media/${kind}` })),
}))

describe('executeTranscriptionModel', () => {
  test('combines multiple clips and their usage', async () => {
    const transcribeAudio = vi.fn()
      .mockResolvedValueOnce({ text: ' first ', usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 } })
      .mockResolvedValueOnce({ text: 'second', usage: { input_tokens: 4, output_tokens: 6, total_tokens: 10 } })
    const gateway = { transcribeAudio } as unknown as ReturnType<typeof getGateway>
    const result = await executeTranscriptionModel({
      gateway, conversationId: 'c1', model: 'transcriber', providerId: 'p1', prompt: '',
      audioDataUrls: ['data:audio/mpeg;base64,YQ==', 'data:audio/wave;base64,Yg=='],
      signal: new AbortController().signal,
    })
    expect(result).toMatchObject({ content: 'first\n\nsecond', promptTokens: 6, completionTokens: 9, contextTokens: 15 })
    expect(transcribeAudio.mock.calls[0][0].inputAudio).toEqual({ format: 'mp3', data: 'YQ==' })
    expect(transcribeAudio.mock.calls[1][0].inputAudio).toEqual({ format: 'wav', data: 'Yg==' })
  })
})

describe('media generation requests', () => {
  const signal = new AbortController().signal

  test('passes requested video settings and first/last frames to OpenRouter', async () => {
    const generateVideo = vi.fn().mockResolvedValue({ id: 'job', status: 'completed' })
    const gateway = {
      listVideoModels: vi.fn().mockResolvedValue([{
        id: 'video-model', supported_durations: [4, 6, 8], supported_resolutions: ['720p', '1080p'],
        supported_aspect_ratios: ['16:9', '9:16'], supported_frame_images: ['first_frame', 'last_frame'],
      }]),
      generateVideo,
      getVideoGenerationContent: vi.fn().mockResolvedValue({ data: new ArrayBuffer(2), contentType: 'video/mp4' }),
    } as unknown as ReturnType<typeof getGateway>
    const result = await executeVideoModel({ gateway, conversationId: 'c1', providerId: 'p1',
      model: 'video-model', prompt: 'A dancer in motion',
      mediaSettings: { kind: 'video', duration: 8, resolution: '1080p', aspect_ratio: '9:16',
        generate_audio: false, frame_mode: 'first_last' },
      imageDataUrls: ['data:image/png;base64,YQ==', 'data:image/png;base64,Yg=='], signal })
    expect(generateVideo).toHaveBeenCalledWith(expect.objectContaining({
      duration: 8, resolution: '1080p', aspect_ratio: '9:16', generate_audio: false,
      frame_images: [
        { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' }, frame_type: 'first_frame' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,Yg==' }, frame_type: 'last_frame' },
      ],
    }), 'p1')
    expect(result.videos).toEqual(['/media/video'])
  })

  test('keeps video defaults and supports an explicit last frame', async () => {
    const generateVideo = vi.fn().mockResolvedValue({ id: 'job', status: 'completed' })
    const gateway = {
      listVideoModels: vi.fn().mockResolvedValue([{ id: 'video-model', supported_frame_images: ['first_frame', 'last_frame'] }]),
      generateVideo,
      getVideoGenerationContent: vi.fn().mockResolvedValue({ data: new ArrayBuffer(1), contentType: 'video/mp4' }),
    } as unknown as ReturnType<typeof getGateway>
    await executeVideoModel({ gateway, conversationId: 'c1', providerId: 'p1', model: 'video-model',
      prompt: 'A sunset', mediaSettings: { kind: 'video', frame_mode: 'last' },
      imageDataUrls: ['data:image/png;base64,YQ=='], signal })
    expect(generateVideo.mock.calls[0][0].frame_images).toEqual([
      { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' }, frame_type: 'last_frame' },
    ])
    expect(generateVideo.mock.calls[0][0].duration).toBeUndefined()
  })

  test('sends explicit style references as references even when frames are supported', async () => {
    const generateVideo = vi.fn().mockResolvedValue({ id: 'job', status: 'completed' })
    const gateway = {
      listVideoModels: vi.fn().mockResolvedValue([{ id: 'video-model', supported_frame_images: ['first_frame', 'last_frame'] }]),
      generateVideo,
      getVideoGenerationContent: vi.fn().mockResolvedValue({ data: new ArrayBuffer(1), contentType: 'video/mp4' }),
    } as unknown as ReturnType<typeof getGateway>
    await executeVideoModel({ gateway, conversationId: 'c1', providerId: 'p1', model: 'video-model',
      prompt: 'A city at night', mediaSettings: { kind: 'video', frame_mode: 'reference' },
      imageDataUrls: ['data:image/png;base64,YQ=='], signal })
    expect(generateVideo.mock.calls[0][0].input_references).toEqual([
      { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } },
    ])
    expect(generateVideo.mock.calls[0][0].frame_images).toBeUndefined()
  })

  test('passes supported image settings and returns every generated image', async () => {
    const generateImage = vi.fn().mockResolvedValue({
      data: [{ b64_json: 'YQ==', media_type: 'image/png' }, { b64_json: 'Yg==', media_type: 'image/png' }],
      usage: { prompt_tokens: 4, completion_tokens: 9, total_tokens: 13 },
    })
    const gateway = {
      listImageGenerationModels: vi.fn().mockResolvedValue([{ id: 'image-model', supported_parameters: {
        resolution: { type: 'enum', values: ['1K', '2K'] },
        aspect_ratio: { type: 'enum', values: ['1:1', '16:9'] },
        n: { type: 'range', min: 1, max: 4 },
      } }]),
      generateImage,
    } as unknown as ReturnType<typeof getGateway>
    const result = await executeImageModel({ gateway, conversationId: 'c1', providerId: 'p1',
      model: 'image-model', prompt: 'A mountain lake',
      mediaSettings: { kind: 'image', n: 2, resolution: '2K', aspect_ratio: '16:9' }, signal })
    expect(generateImage).toHaveBeenCalledWith(expect.objectContaining({
      n: 2, resolution: '2K', aspect_ratio: '16:9',
    }), 'p1')
    expect(result).toMatchObject({ images: ['/media/image', '/media/image'], promptTokens: 4,
      completionTokens: 9, contextTokens: 13 })
  })

  test('reports image settings rejected by model capabilities', async () => {
    const generateImage = vi.fn().mockResolvedValue({ data: [{ b64_json: 'YQ==', media_type: 'image/png' }] })
    const gateway = {
      listImageGenerationModels: vi.fn().mockResolvedValue([{ id: 'image-model', supported_parameters: {
        resolution: { type: 'enum', values: ['1K'] },
      } }]), generateImage,
    } as unknown as ReturnType<typeof getGateway>
    await expect(executeImageModel({ gateway, conversationId: 'c1', providerId: 'p1', model: 'image-model',
      prompt: 'A mountain lake', mediaSettings: { kind: 'image', n: 3, resolution: '4K', aspect_ratio: '9:16' },
      signal })).rejects.toThrow('does not support resolution 4K')
    expect(generateImage).not.toHaveBeenCalled()
  })
})

describe('source videos', () => {
  const signal = new AbortController().signal
  let directory: string
  const clip = (name: string, data: Buffer) => {
    const originalPath = join(directory, name)
    writeFileSync(originalPath, data)
    return { name, originalPath }
  }
  beforeAll(() => { directory = mkdtempSync(join(tmpdir(), 'source-videos-')) })
  afterAll(() => { rmSync(directory, { recursive: true, force: true }) })

  const video = [{ type: 'text' }, { type: 'image' }, { type: 'video' }]
  const editor: VideoGenerationModelInfo = {
    id: 'editor', name: 'Editor', input_modalities: video, supported_tasks: ['generate', 'edit', 'extend'],
    supported_durations: [3, 5, 10, 15], supported_frame_images: ['first_frame'], accepts_video_upload: true, source_video_needs_duration: true,
  }
  const linkOnly: VideoGenerationModelInfo = { id: 'link-only', name: 'Link Only', input_modalities: video, supported_tasks: null, accepts_video_upload: false }

  function run(model: VideoGenerationModelInfo, input: Partial<Parameters<typeof executeVideoModel>[0]>) {
    const generateVideo = vi.fn().mockResolvedValue({ id: 'job', status: 'completed' })
    const gateway = {
      listVideoModels: vi.fn().mockResolvedValue([model]), generateVideo,
      getVideoGenerationContent: vi.fn().mockResolvedValue({ data: new ArrayBuffer(1), contentType: 'video/mp4' }),
    } as unknown as ReturnType<typeof getGateway>
    const result = executeVideoModel({ gateway, conversationId: 'c1', providerId: 'p1', model: model.id, prompt: 'Make it modern', signal, ...input })
    return { result, generateVideo }
  }

  test('sends an attached video to be edited at its own length, with images as references', async () => {
    const data = testMp4(9.6)
    const { result, generateVideo } = run(editor, { files: [clip('old.mp4', data)], imageDataUrls: ['data:image/png;base64,YQ=='] })
    await result
    const request = generateVideo.mock.calls[0][0]
    expect(request).toMatchObject({ prompt: 'Make it modern', task: 'edit', duration: 10 })
    expect(request.frame_images).toBeUndefined()
    expect(request.input_references).toEqual([
      { type: 'video_url', video_url: { url: `data:video/mp4;base64,${data.toString('base64')}` } },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } },
    ])
  })

  test('keeps the chosen task and duration', async () => {
    const { result, generateVideo } = run(editor, {
      files: [clip('scene.mp4', testMp4(4))], mediaSettings: { kind: 'video', video_task: 'extend', duration: 5 },
    })
    await result
    expect(generateVideo.mock.calls[0][0]).toMatchObject({ task: 'extend', duration: 5 })
  })

  test('sends a public link in the prompt as the source video', async () => {
    const link = 'https://example.com/clips/old.mp4?sig=a.b'
    const { result, generateVideo } = run(linkOnly, { prompt: `Make ${link} modern` })
    await result
    const request = generateVideo.mock.calls[0][0]
    expect(request.prompt).toBe('Make Video 1 modern')
    expect(request.input_references).toEqual([{ type: 'video_url', video_url: { url: link } }])
    expect(request.task).toBeUndefined()
  })

  test.each<[string, VideoGenerationModelInfo, () => Partial<Parameters<typeof executeVideoModel>[0]>, string]>([
    ['a model without video input', { ...editor, input_modalities: [{ type: 'text' }] }, () => ({ files: [clip('a.mp4', testMp4(5))] }), 'does not accept a source video'],
    ['an upload to a model that needs a link', linkOnly, () => ({ files: [clip('b.mp4', testMp4(5))] }), 'public https link'],
    ['a video longer than the model can edit', editor, () => ({ files: [clip('c.mp4', testMp4(32))] }), '32 seconds long'],
    ['a video that was stored as text', editor, () => ({ files: [clip('d.mp4', Buffer.from(testMp4(5).toString('utf8')))] }), 'Attach the original file again'],
    ['files a video model never sees', editor, () => ({ files: [clip('notes.txt', Buffer.from('x'))] }), 'Remove "notes.txt"'],
    ['frame images next to a source video', editor, () => ({ files: [clip('e.mp4', testMp4(5))], imageDataUrls: ['data:image/png;base64,YQ=='], mediaSettings: { kind: 'video', frame_mode: 'first' } }), 'cannot be combined'],
    ['editing without a video', editor, () => ({ mediaSettings: { kind: 'video', video_task: 'edit' } }), 'exactly one video'],
  ])('refuses %s before starting a paid job', async (_case, model, input, message) => {
    const { result, generateVideo } = run(model, input())
    await expect(result).rejects.toThrow(message)
    expect(generateVideo).not.toHaveBeenCalled()
  })
})
