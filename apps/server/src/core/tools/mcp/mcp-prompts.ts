import type { Client, ContentBlock, Prompt } from '@modelcontextprotocol/client'

const REQUEST_TIMEOUT_MS = 60 * 1000

export async function listPrompts(client: Client): Promise<Prompt[]> {
    if (!client.getServerCapabilities()?.prompts) return []
    return (await client.listPrompts(undefined, { timeout: REQUEST_TIMEOUT_MS })).prompts
}

function blockText(block: ContentBlock): string {
    switch (block.type) {
        case 'text': return block.text
        case 'resource': return 'text' in block.resource ? block.resource.text : `[${block.resource.uri}]`
        case 'resource_link': return `[${block.title || block.name}](${block.uri})`
        default: return `[${block.type}]`
    }
}

/** A server prompt as text for the composer. Only multi-message prompts name who says what. */
export async function renderPrompt(client: Client, name: string, args: Record<string, string>): Promise<string> {
    const { messages } = await client.getPrompt({ name, arguments: args }, { timeout: REQUEST_TIMEOUT_MS })
    const mixed = messages.some(message => message.role !== 'user')
    return messages
        .map(({ role, content }) => `${mixed ? `${role === 'user' ? 'User' : 'Assistant'}: ` : ''}${blockText(content)}`)
        .join('\n\n')
        .trim()
}
