/**
 * What the model picker shows about a model: who made it, what it can do, how
 * much it can read and what it costs.
 */
import type { ModelListItem, ModelListType } from '../api/types'
import { shortModelLabel } from './model-label'
import { compactPricingTag, modelPricingSummary } from './model-pricing'

export interface ModelCapability {
  icon: string
  label: string
  /** Set for what a model creates, which is what tells model types apart. */
  iconClass?: string
}

export interface ModelPrice {
  kind: 'free' | 'local' | 'priced' | 'unknown'
  text: string
}

/** Everything a picker row knows. Rows that are not a model only have a `note` or `badge`. */
export interface ModelRowData {
  id?: string
  types: ModelListType[]
  /** The type the row is stored under when it becomes a favorite. */
  modelType?: ModelListType
  model?: ModelListItem
  /** Second line: vendor, provider or an explanation. */
  note?: string
  /** Month and year, while the list is sorted by it: an order by something unseen looks random. */
  released?: string
  badge?: string
  price?: ModelPrice
}

export type ModelSort = 'name' | 'price' | 'context' | 'released'

const LOCAL_PROVIDERS = new Set(['ollama', 'lmstudio', 'unsloth'])

/** Ollama lists its hosted models next to the installed ones, as `name:cloud` or `name:size-cloud`. */
export function runsLocally(providerType: string, modelId: string): boolean {
  return LOCAL_PROVIDERS.has(providerType) && !/[:-]cloud$/.test(modelId)
}

/** `z-ai` in `z-ai/glm-5.3-flash`. */
export function modelVendor(modelId: string): string {
  // OpenRouter marks ids that follow the latest version with a ~.
  return modelId.replace(/^~/, '').split('/').filter(Boolean).slice(0, -1).join('/')
}

/** OpenRouter puts the vendor into the name: `Z.AI: GLM 5.3 Flash`. */
const VENDOR_PREFIX = /^([^:]{1,40}): (?=\S)/

/**
 * The name and vendor to show for a model. The vendor is empty for models that
 * come straight from their maker, whose ids do not name one.
 */
export function modelTitle(modelId: string, name?: string): { name: string; vendor: string } {
  const vendor = modelVendor(modelId)
  if (!name || name === modelId) return { name: shortModelLabel(modelId), vendor }
  const prefix = vendor ? VENDOR_PREFIX.exec(name) : null
  return prefix
    ? { name: name.slice(prefix[0].length), vendor: prefix[1] }
    : { name, vendor }
}

const DAY = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' })
const MONTH = new Intl.DateTimeFormat('en', { month: 'short', year: 'numeric', timeZone: 'UTC' })

/** `Nov 18, 2026`, or `Nov 2026` when the day is not known. */
export function formatReleaseDate(date: string | undefined): string {
  const time = date ? Date.parse(date) : NaN
  if (Number.isNaN(time)) return ''
  return (date!.length > 7 ? DAY : MONTH).format(time)
}

export function formatContextLength(tokens: number | undefined): string {
  if (!tokens || tokens < 1) return ''
  if (tokens < 1000) return String(tokens)
  // 1,048,576 and 999,999 are both called 1M.
  if (tokens < 999_500) return `${Math.round(tokens / 1000)}K`
  return `${Number((tokens / 1_000_000).toFixed(1))}M`
}

export function modelCapabilities(model: ModelListItem | undefined): ModelCapability[] {
  if (!model) return []
  const input = new Set(model.inputModalities?.map(item => item.toLowerCase()))
  const output = new Set(model.outputModalities?.map(item => item.toLowerCase()))
  const result: ModelCapability[] = []
  if (output.has('image')) result.push({ icon: 'lucide:image', label: 'Creates images', iconClass: 'text-hue-green' })
  if (output.has('video')) result.push({ icon: 'lucide:clapperboard', label: 'Creates videos', iconClass: 'text-hue-amber' })
  if (output.has('audio') || output.has('speech')) result.push({ icon: 'lucide:volume-2', label: 'Creates audio', iconClass: 'text-hue-blue' })
  if (output.has('transcription')) result.push({ icon: 'lucide:captions', label: 'Transcribes audio', iconClass: 'text-hue-blue' })
  if (output.has('decisions')) result.push({ icon: 'lucide:scale', label: 'Makes decisions', iconClass: 'text-hue-red' })
  if (input.has('image')) result.push({ icon: 'lucide:eye', label: 'Understands images' })
  if (input.has('audio') && !output.has('transcription')) result.push({ icon: 'lucide:mic', label: 'Understands audio' })
  if (input.has('video')) result.push({ icon: 'lucide:video', label: 'Understands video' })
  if (model.supportsToolCalls) result.push({ icon: 'lucide:wrench', label: 'Uses tools' })
  return result
}

/**
 * The price in a few characters. With `sharedUnit` the list says "per 1M
 * tokens" once, so token prices come without it; other units are always named.
 * `inputOnly` is for embedding models, which have no output to pay for.
 */
export function modelPrice(
  model: ModelListItem | undefined,
  options: { local?: boolean; sharedUnit?: boolean; inputOnly?: boolean } = {},
): ModelPrice {
  if (options.local) return { kind: 'local', text: 'Local' }
  const tag = model && compactPricingTag(model)
  if (!tag) return { kind: 'unknown', text: '—' }
  if (tag === 'Free') return { kind: 'free', text: tag }
  // OpenRouter reports -1 for routers, whose price depends on the model they pick.
  if (isVariablePrice(model)) return { kind: 'priced', text: 'Varies' }

  // "$0.30/M input image tokens": the details name what is counted.
  let text = tag.replace(' / reported input unit', '/unit').replace(/(\/M) .+$/, '$1')
  if (text.endsWith('/M') && modelPricingSummary(model).tokenRows.length) {
    if (options.inputOnly) text = text.replace(/ \/ .+(?=\/M$)/, '')
    if (options.sharedUnit) text = text.slice(0, -2)
  }
  return { kind: 'priced', text }
}

function isVariablePrice(model: ModelListItem): boolean {
  return (model.pricing?.prompt ?? 0) < 0 || (model.pricing?.completion ?? 0) < 0
}

export function isFreeToUse(price: ModelPrice | undefined): boolean {
  return price?.kind === 'free' || price?.kind === 'local'
}

/**
 * Free models first, then token prices, then prices per image, second and so
 * on, which cannot be compared with them, and unknown prices last.
 */
function priceOrder(row: ModelRowData): [number, number] {
  const { model, price } = row
  if (isFreeToUse(price)) return [0, 0]
  if (!model || price?.kind !== 'priced') return [5, 0]
  if (isVariablePrice(model)) return [4, 0]
  const { prompt = 0, completion = 0, image, skus } = model.pricing ?? {}
  if (modelPricingSummary(model).tokenRows.length) return [1, prompt + completion]
  if (image) return [3, image]
  const [key = '', value = prompt] = Object.entries(skus ?? {}).find(([, amount]) => amount > 0) ?? []
  return [price.text.endsWith('/M') ? 2 : 3, key.startsWith('cents_') ? value / 100 : value]
}

/** For `Array.sort`, which keeps the given order for equal rows. */
export function compareModels(sort: ModelSort): (a: ModelRowData, b: ModelRowData) => number {
  if (sort === 'released') return (a, b) => (b.model?.releasedAt ?? '').localeCompare(a.model?.releasedAt ?? '')
  if (sort === 'context') return (a, b) => (b.model?.contextLength ?? 0) - (a.model?.contextLength ?? 0)
  if (sort === 'price') {
    return (a, b) => {
      const [groupA, valueA] = priceOrder(a)
      const [groupB, valueB] = priceOrder(b)
      return groupA - groupB || valueA - valueB
    }
  }
  return () => 0
}
