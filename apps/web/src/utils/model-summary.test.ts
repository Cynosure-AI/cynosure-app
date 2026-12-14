import { expect, test } from 'vitest'
import { formatContextLength, formatReleaseDate, modelPrice, modelTitle, modelVendor, runsLocally } from './model-summary'

test.each([
  [undefined, ''], [512, '512'], [8_192, '8K'], [131_072, '131K'], [999_999, '1M'], [1_048_576, '1M'], [1_500_000, '1.5M'],
])('writes a context of %s tokens as "%s"', (tokens, text) => {
  expect(formatContextLength(tokens)).toBe(text)
})

test('separates the vendor from a model id', () => {
  expect(modelVendor('z-ai/glm-5.3-flash')).toBe('z-ai')
  expect(modelVendor('~anthropic/claude-haiku-latest')).toBe('anthropic')
  expect(modelVendor('gemini-3.1-flash-lite')).toBe('')
})

test.each([
  ['z-ai/glm-5.3', 'Z.AI: GLM 5.3', 'GLM 5.3', 'Z.AI'],
  ['rekaai/reka-edge', 'Reka Edge', 'Reka Edge', 'rekaai'],
  ['gemini-3.1-flash-lite', 'Gemini 3.1 Flash-Lite', 'Gemini 3.1 Flash-Lite', ''],
  ['local-model', 'Family: Variant', 'Family: Variant', ''],
  ['gemma4:31b', 'gemma4:31b', 'gemma4:31b', ''],
  ['openai/gpt-6-luna', undefined, 'gpt-6-luna', 'openai'],
])('titles %s', (id, listed, name, vendor) => {
  expect(modelTitle(id, listed)).toEqual({ name, vendor })
})

test('writes release dates as exactly as they are known', () => {
  expect(formatReleaseDate('2026-11-18')).toBe('Nov 18, 2026')
  expect(formatReleaseDate('2026-11')).toBe('Nov 2026')
  expect(formatReleaseDate(undefined)).toBe('')
})

test('names the unit of a price unless the list already does', () => {
  const chat = { id: 'chat', pricing: { prompt: 0.0000001, completion: 0.0000005 } }
  expect(modelPrice(chat).text).toBe('$0.10 / $0.50/M')
  expect(modelPrice(chat, { sharedUnit: true }).text).toBe('$0.10 / $0.50')
  expect(modelPrice(chat, { sharedUnit: true, inputOnly: true }).text).toBe('$0.10')
  const image = { id: 'image', outputModalities: ['image'], pricing: { image: 0.04 } }
  expect(modelPrice(image, { sharedUnit: true }).text).toBe('$0.04/img')
  const perToken = { id: 'image', outputModalities: ['image'], pricing: { skus: { input_image_tokens: 0.0000003 } } }
  expect(modelPrice(perToken, { sharedUnit: true }).text).toBe('$0.30/M')
})

test('does not call an unknown or variable price free', () => {
  expect(modelPrice({ id: 'unknown' }).kind).toBe('unknown')
  expect(modelPrice({ id: 'openrouter/auto', pricing: { prompt: -1, completion: -1 } })).toEqual({ kind: 'priced', text: 'Varies' })
  expect(modelPrice({ id: 'free', pricing: { prompt: 0, completion: 0 } }).kind).toBe('free')
})

test('models that Ollama hosts do not run locally', () => {
  expect(runsLocally('ollama', 'llama:8b')).toBe(true)
  expect(runsLocally('ollama', 'gpt-oss:120b-cloud')).toBe(false)
  expect(runsLocally('openrouter', 'llama')).toBe(false)
})
