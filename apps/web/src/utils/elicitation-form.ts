/**
 * Form fields for a question an MCP server asks while a tool runs. The protocol
 * limits these schemas to a flat object of text, number, boolean and choice fields.
 */

export interface ElicitationField {
  name: string
  label: string
  description?: string
  kind: 'text' | 'number' | 'boolean' | 'choice' | 'choices'
  inputType: 'text' | 'email' | 'url' | 'date' | 'datetime-local' | 'number'
  required: boolean
  integer?: boolean
  options: { value: string; label: string }[]
  min?: number
  max?: number
  initial: ElicitationValue
}

export type ElicitationValue = string | boolean | string[]
export type ElicitationContent = Record<string, string | number | boolean | string[]>

type Schema = Record<string, unknown>

const INPUT_TYPES: Record<string, ElicitationField['inputType']> = {
  email: 'email', uri: 'url', date: 'date', 'date-time': 'datetime-local',
}

function choices(schema: Schema | undefined): ElicitationField['options'] {
  const titled = schema?.oneOf ?? schema?.anyOf
  if (Array.isArray(titled)) {
    return (titled as { const?: unknown; title?: unknown }[]).map(option => ({ value: String(option.const), label: String(option.title ?? option.const) }))
  }
  if (!Array.isArray(schema?.enum)) return []
  const names = Array.isArray(schema.enumNames) ? schema.enumNames : []
  return schema.enum.map((value, index) => ({ value: String(value), label: String(names[index] ?? value) }))
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

/** A stored date-time is UTC; the browser's field shows local time without a zone. */
function localDateTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

export function elicitationFields(schema: Schema | undefined): ElicitationField[] {
  const required = Array.isArray(schema?.required) ? schema.required : []
  return Object.entries((schema?.properties ?? {}) as Record<string, Schema>).map(([name, property]) => {
    const options = choices(property.type === 'array' ? property.items as Schema : property)
    const isNumber = property.type === 'number' || property.type === 'integer'
    const kind = property.type === 'array' ? 'choices'
      : options.length ? 'choice'
        : property.type === 'boolean' ? 'boolean'
          : isNumber ? 'number' : 'text'
    const inputType = isNumber ? 'number' : INPUT_TYPES[String(property.format)] ?? 'text'
    const fallback = property.default
    const text = fallback === undefined ? '' : String(fallback)
    return {
      name,
      label: typeof property.title === 'string' && property.title ? property.title : name,
      description: typeof property.description === 'string' ? property.description : undefined,
      kind,
      inputType,
      required: required.includes(name),
      integer: property.type === 'integer',
      options,
      min: numberOrUndefined(isNumber ? property.minimum : kind === 'choices' ? property.minItems : property.minLength),
      max: numberOrUndefined(isNumber ? property.maximum : kind === 'choices' ? property.maxItems : property.maxLength),
      initial: kind === 'boolean' ? fallback === true
        : kind === 'choices' ? (Array.isArray(fallback) ? fallback.map(String) : [])
          : inputType === 'datetime-local' ? localDateTime(text) : text,
    }
  })
}

function problemWith(field: ElicitationField, value: ElicitationValue): string | undefined {
  if (field.kind === 'boolean') return undefined
  const size = value === '' ? 0 : field.kind === 'number' ? Number(value) : (value as string | string[]).length
  const empty = value === '' || (Array.isArray(value) && !value.length)
  if (empty) return field.required ? 'Required' : undefined
  if (field.kind === 'number' && (!Number.isFinite(size) || (field.integer && !Number.isInteger(size)))) {
    return field.integer ? 'Enter a whole number' : 'Enter a number'
  }
  const unit = field.kind === 'number' ? '' : field.kind === 'choices' ? ' choices' : ' characters'
  if (field.min !== undefined && size < field.min) return `At least ${field.min}${unit}`
  if (field.max !== undefined && size > field.max) return `At most ${field.max}${unit}`
  if (field.inputType === 'email' && !/^\S+@\S+\.\S+$/.test(value as string)) return 'Enter an email address'
  if (field.inputType === 'url' && !URL.canParse(value as string)) return 'Enter a full web address'
  return undefined
}

/** The answer in the server's types, or what still needs fixing. Empty optional fields are left out. */
export function elicitationAnswer(fields: ElicitationField[], values: Record<string, ElicitationValue>): { content: ElicitationContent; problems: Record<string, string> } {
  const content: ElicitationContent = {}
  const problems: Record<string, string> = {}
  for (const field of fields) {
    const raw = values[field.name] ?? field.initial
    // Vue turns number inputs into numbers while typing.
    const value = typeof raw === 'number' ? String(raw) : typeof raw === 'string' && field.kind !== 'choice' ? raw.trim() : raw
    const problem = problemWith(field, value)
    if (problem) problems[field.name] = problem
    else if (value === '' || (Array.isArray(value) && !value.length && !field.required)) continue
    else if (field.kind === 'number') content[field.name] = Number(value)
    else if (field.inputType === 'datetime-local') content[field.name] = new Date(value as string).toISOString()
    else content[field.name] = value
  }
  return { content, problems }
}
