import type { VideoGenerationJob, VideoGenerationModelInfo, VideoGenerationRequest, VideoGenerationTask } from '../gateway/providers/base.provider.js'
import type { MediaGenerationSettings } from '@shared/types'
import type { getGateway } from '../gateway/gateway.js'
import type { FileAttachment } from '../media/file-attachments.js'
import { materializeMediaBuffer } from '../media/media-files.js'
import { readSourceVideo, videoMimeType, type SourceVideo } from '../media/source-videos.js'
import { imageParameters, videoParameters, type MediaParameterPlan } from './media-parameters.js'

type Gateway = ReturnType<typeof getGateway>

export interface MediaExecutionInput {
  gateway: Gateway
  conversationId: string
  model: string
  providerId: string
  prompt: string
  imageDataUrls?: string[]
  audioDataUrls?: string[]
  files?: Pick<FileAttachment, 'name' | 'originalPath'>[]
  mediaSettings?: MediaGenerationSettings
  signal: AbortSignal
}

export interface MediaExecutionResult {
  content: string
  videos?: string[]
  images?: string[]
  promptTokens?: number
  completionTokens?: number
  contextTokens?: number
}

export async function executeVideoModel(input: MediaExecutionInput): Promise<MediaExecutionResult> {
  const { gateway, providerId, model, signal } = input
  const videoModel = await gateway.listVideoModels(providerId)
    .then((models) => models.find((item) => item.id === model || item.canonical_slug === model))
    .catch(() => undefined)
  if (input.mediaSettings && input.mediaSettings.kind !== 'video') throw new Error('Image settings cannot be used with a video model')
  const plan = videoParameters(input.mediaSettings || {}, videoModel)
  const source = collectSourceVideos(input, videoModel)
  const submittedJob = await gateway.generateVideo(buildVideoGenerationRequest({
    model, prompt: source.prompt, videos: source.videos, imageDataUrls: input.imageDataUrls, videoModel, plan, signal,
  }), providerId)
  const completedJob = await pollVideoGeneration(gateway, providerId, submittedJob, signal)
  signal.throwIfAborted()
  const videoContent = await gateway.getVideoGenerationContent(completedJob.id, 0, providerId)
  signal.throwIfAborted()
  const file = materializeMediaBuffer(videoContent.data, videoContent.contentType, input.conversationId, 'video')
  const settings = [plan.duration != null ? `${plan.duration}s` : null, plan.resolution,
    plan.aspect_ratio, plan.generate_audio === false ? 'no audio' : plan.generate_audio === true ? 'with audio' : null]
    .filter(Boolean).join(', ')
  return { content: `Generated video${settings ? ` (${settings})` : ''}.`, videos: [file.url] }
}

export async function executeImageModel(input: MediaExecutionInput): Promise<MediaExecutionResult> {
  const { gateway, providerId, model, signal } = input
  const imageModel = await gateway.listImageGenerationModels(providerId)
    .then((models) => models.find((item) => item.id === model))
  if (!imageModel) throw new Error(`Image model ${model} is unavailable on the dedicated image API`)
  if (input.mediaSettings && input.mediaSettings.kind !== 'image') throw new Error('Video settings cannot be used with an image model')
  const plan = imageParameters(input.mediaSettings || {}, imageModel)
  const references = input.imageDataUrls?.filter((url) => typeof url === 'string' && url.trim())
    .map((url) => ({ type: 'image_url' as const, image_url: { url } }))
  const response = await gateway.generateImage({
    model, prompt: input.prompt, signal,
    ...(plan.resolution ? { resolution: plan.resolution } : {}),
    ...(plan.aspect_ratio ? { aspect_ratio: plan.aspect_ratio } : {}),
    ...(plan.n != null ? { n: plan.n } : {}),
    ...(references?.length ? { input_references: references } : {}),
  }, providerId)
  signal.throwIfAborted()
  if (!response.data?.length) throw new Error('Image generation returned no images')
  const images = response.data.map((item) => {
    if (!item.b64_json) throw new Error('Image generation returned an empty image')
    const file = materializeMediaBuffer(Buffer.from(item.b64_json, 'base64'),
      item.media_type || 'image/png', input.conversationId, 'image')
    return file.url
  })
  const settings = [plan.resolution, plan.aspect_ratio].filter(Boolean).join(', ')
  return { content: `Generated ${images.length} image${images.length === 1 ? '' : 's'}${settings ? ` (${settings})` : ''}.`, images,
    promptTokens: response.usage?.prompt_tokens, completionTokens: response.usage?.completion_tokens,
    contextTokens: response.usage?.total_tokens }
}

export async function executeTranscriptionModel(input: MediaExecutionInput): Promise<MediaExecutionResult> {
  if (!input.audioDataUrls?.length) throw new Error('Transcription models require an attached audio file.')
  const transcripts: string[] = []
  let promptTokens = 0
  let completionTokens = 0
  let contextTokens = 0
  for (const audioUrl of input.audioDataUrls) {
    input.signal.throwIfAborted()
    const transcription = await input.gateway.transcribeAudio({
      model: input.model, inputAudio: audioInputFromDataUrl(audioUrl), signal: input.signal,
    }, input.providerId)
    input.signal.throwIfAborted()
    if (transcription.text.trim()) transcripts.push(transcription.text.trim())
    promptTokens += transcription.usage?.input_tokens ?? 0
    completionTokens += transcription.usage?.output_tokens ?? 0
    contextTokens += transcription.usage?.total_tokens ?? 0
  }
  return { content: transcripts.length ? transcripts.join('\n\n') : '(No transcription text returned.)',
    promptTokens, completionTokens, contextTokens }
}

function audioInputFromDataUrl(dataUrl: string): { data: string; format?: string } {
  const match = /^data:audio\/([^;,]+)(?:;[^,]*)?;base64,(.+)$/i.exec(dataUrl)
  if (!match) throw new Error('Attached audio must be a base64 audio data URL')
  const aliases: Record<string, string> = {
    mpeg: 'mp3', mp4: 'm4a', 'x-m4a': 'm4a', 'x-wav': 'wav', wave: 'wav', vorbis: 'ogg',
  }
  const format = match[1].toLowerCase()
  return { format: aliases[format] || format, data: match[2] }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return }
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }, { once: true })
  })
}

/** Long edits take many minutes, and giving up loses a video that is still billed. */
const VIDEO_POLL_TIMEOUT_MS = 30 * 60 * 1000

async function pollVideoGeneration(gateway: Gateway, providerId: string, initialJob: VideoGenerationJob, signal?: AbortSignal): Promise<VideoGenerationJob> {
  let job = initialJob
  const deadline = Date.now() + VIDEO_POLL_TIMEOUT_MS
  while (!['completed', 'failed', 'cancelled', 'expired'].includes(job.status.toLowerCase()) && Date.now() < deadline) {
    await sleep(4_000, signal)
    job = await gateway.getVideoGenerationJob(job.id, providerId)
  }
  if (!['completed', 'failed', 'cancelled', 'expired'].includes(job.status.toLowerCase())) {
    throw new Error('Video generation did not finish before the polling timeout')
  }
  if (job.status.toLowerCase() !== 'completed') throw new Error(job.error || `Video generation ${job.status}`)
  return job
}

/** Public video links in a prompt. A video model cannot open them itself, so they are sent as source videos. */
const VIDEO_LINK = /https:\/\/[^\s<>"'()[\]]+\.(?:mp4|m4v|mov|webm)(?:\?[^\s<>"'()[\]]*)?/gi

/**
 * The source videos of a request: attached files, then links in the prompt.
 * Anything the model would not receive is refused here, because a job that
 * ignores an attachment still costs money and returns an unrelated video.
 */
function collectSourceVideos(input: MediaExecutionInput, videoModel?: VideoGenerationModelInfo): { prompt: string; videos: SourceVideo[] } {
  const attached = (input.files || []).filter((file) => videoMimeType(file.name))
  const unusable = (input.files || []).filter((file) => !videoMimeType(file.name)).map((file) => `"${file.name}"`)
  if (input.audioDataUrls?.length) unusable.push('the attached audio')
  if (unusable.length) throw new Error(`Video models only receive your text, images and videos. Remove ${unusable.join(', ')} and send again.`)

  const links: string[] = []
  // Models refer to their source videos by position.
  const prompt = input.prompt.replace(VIDEO_LINK, (link) => {
    if (!links.includes(link)) links.push(link)
    return `Video ${attached.length + links.indexOf(link) + 1}`
  })
  if (!attached.length && !links.length) return { prompt, videos: [] }

  if (!videoModel) throw new Error('Could not check whether this model accepts a source video. Try again in a moment.')
  const name = videoModel.name || videoModel.id
  if (!videoModel.input_modalities?.some((modality) => modality.type === 'video')) {
    throw new Error(`${name} does not accept a source video. Choose a model with video input, or remove the video.`)
  }
  if (attached.length && !videoModel.accepts_video_upload) {
    throw new Error(`${name} only takes a source video from a public https link, not as an attached file. `
      + 'Remove the file and paste a direct link to the video (ending in .mp4, .mov or .webm) into your message, or choose a Gemini Omni model.')
  }
  return { prompt, videos: [...attached.map(readSourceVideo), ...links.map((url) => ({ name: url, url }))] }
}

/** Editing keeps the source video's length, so a longer one than the model can make is refused before it costs anything. */
function assertEditableLength(video: SourceVideo, model: VideoGenerationModelInfo): void {
  const longest = Math.max(0, ...(model.supported_durations || []))
  if (video.seconds && longest && video.seconds > longest + 0.5) {
    throw new Error(`"${video.name}" is ${Math.round(video.seconds)} seconds long. ${model.name || model.id} edits videos of up to ${longest} seconds, so shorten it first.`)
  }
}

/** The duration for a model that insists on one: the source video's own length when editing. */
function requiredDuration(video: SourceVideo, task: VideoGenerationTask, model: VideoGenerationModelInfo): number {
  if (task !== 'edit' || !video.seconds) {
    throw new Error(`Choose a duration in the video settings. ${model.name || model.id} needs one to ${task} this video.`)
  }
  const seconds = Math.max(1, Math.round(video.seconds))
  return (model.supported_durations || []).reduce((best, value) =>
    Math.abs(value - seconds) < Math.abs(best - seconds) ? value : best, model.supported_durations?.[0] ?? seconds)
}

function buildVideoGenerationRequest(input: {
  model: string
  prompt: string
  videos: SourceVideo[]
  imageDataUrls?: string[]
  videoModel?: VideoGenerationModelInfo
  plan: MediaParameterPlan
  signal?: AbortSignal
}): VideoGenerationRequest {
  const request: VideoGenerationRequest = { model: input.model, prompt: input.prompt, signal: input.signal }
  if (input.plan.duration != null) request.duration = input.plan.duration
  if (input.plan.resolution) request.resolution = input.plan.resolution
  if (input.plan.aspect_ratio) request.aspect_ratio = input.plan.aspect_ratio
  if (input.plan.generate_audio != null) request.generate_audio = input.plan.generate_audio
  const images = (input.imageDataUrls || []).filter((url) => typeof url === 'string' && url.trim())
  const { videos, videoModel } = input
  const chosenTask = input.plan.video_task
  if ((chosenTask === 'edit' || chosenTask === 'extend') && videos.length !== 1) {
    throw new Error(`Attach exactly one video to ${chosenTask}`)
  }
  if (input.plan.frame_mode && !images.length) throw new Error('Attach an image for the requested video frame or reference')
  if (input.plan.frame_mode === 'first_last' && images.length < 2) {
    throw new Error('First and last frame generation requires two attached images')
  }
  if (videos.length && videoModel) {
    // Frame images would turn the request into image-to-video and drop the source video.
    if (input.plan.frame_mode && input.plan.frame_mode !== 'reference') {
      throw new Error('First and last frames cannot be combined with a source video. Set attached images to style references.')
    }
    const task = chosenTask ?? (videos.length === 1 && videoModel.supported_tasks?.includes('edit') ? 'edit' : undefined)
    if (task) request.task = task
    if (task === 'edit') assertEditableLength(videos[0], videoModel)
    if (task && task !== 'generate' && request.duration == null && videoModel.source_video_needs_duration) {
      request.duration = requiredDuration(videos[0], task, videoModel)
    }
    request.input_references = [
      ...videos.map(({ url }) => ({ type: 'video_url' as const, video_url: { url } })),
      ...images.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
    ]
    return request
  }
  if (!images.length) return request
  const frameMode = input.plan.frame_mode
  const supportedFrames = new Set(input.videoModel?.supported_frame_images ||
    (frameMode && frameMode !== 'reference' ? ['first_frame', 'last_frame'] : []))
  if (frameMode !== 'reference' && (supportedFrames.has('first_frame') || supportedFrames.has('last_frame'))) {
    const frames: NonNullable<VideoGenerationRequest['frame_images']> = []
    if (frameMode === 'last' && supportedFrames.has('last_frame')) {
      frames.push({ type: 'image_url', image_url: { url: images[0] }, frame_type: 'last_frame' })
    } else if (supportedFrames.has('first_frame')) {
      frames.push({ type: 'image_url', image_url: { url: images[0] }, frame_type: 'first_frame' })
      if (images[1] && supportedFrames.has('last_frame') && frameMode !== 'first') {
        frames.push({ type: 'image_url', image_url: { url: images[1] }, frame_type: 'last_frame' })
      }
    }
    if (frames.length) request.frame_images = frames
    else request.input_references = images.map((url) => ({ type: 'image_url', image_url: { url } }))
    return request
  }
  request.input_references = images.map((url) => ({ type: 'image_url', image_url: { url } }))
  return request
}
