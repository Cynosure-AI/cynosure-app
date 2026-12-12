import type { Client } from '@modelcontextprotocol/client'
import type { ToolDefinition, ToolResult } from '../../gateway/providers/base.provider.js'
import { describeMcpConnectionError } from './connection-error.js'
import { normalizeMcpToolResult } from './mcp-result.js'

const REQUEST_TIMEOUT_MS = 60 * 1000

async function attempt(run: () => Promise<ToolResult>): Promise<ToolResult> {
    try {
        return await run()
    } catch (err) {
        return { success: false, output: '', error: describeMcpConnectionError(err) }
    }
}

const READ_ONLY = {
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    execution: { readOnly: true },
    timeout: REQUEST_TIMEOUT_MS + 5000,
}

async function listCatalogue(client: Client, options: { signal?: AbortSignal; timeout: number }) {
    const [{ resources }, { resourceTemplates }] = await Promise.all([
        client.listResources(undefined, options),
        // Optional even for servers with resources.
        client.listResourceTemplates(undefined, options).catch(() => ({ resourceTemplates: [] })),
    ])
    return { resources, resourceTemplates }
}

/** Read-only tools giving the model access to a server's resources; none when it offers no resources. */
export async function buildResourceTools(client: Client, serverName: string): Promise<ToolDefinition[]> {
    if (!client.getServerCapabilities()?.resources) return []
    const catalogue = await listCatalogue(client, { timeout: REQUEST_TIMEOUT_MS })
    if (!catalogue.resources.length && !catalogue.resourceTemplates.length) return []

    return [{
        ...READ_ONLY,
        name: 'list_resources',
        title: 'List resources',
        description: `List the resources (files, records, documents) ${serverName} offers, with the URIs to read them.`,
        parameters: { type: 'object', properties: {} },
        execute: (_params, signal) => attempt(async () => {
            const { resources, resourceTemplates } = await listCatalogue(client, { signal, timeout: REQUEST_TIMEOUT_MS })
            const describe = (uri: string, item: { name: string; title?: string; description?: string; mimeType?: string }) =>
                `- ${uri}: ${[item.title || item.name, item.description, item.mimeType && `(${item.mimeType})`].filter(Boolean).join(' ')}`
            const sections = [
                resources.length && `Resources:\n${resources.map(item => describe(item.uri, item)).join('\n')}`,
                resourceTemplates.length && `URI templates (fill in the {placeholders}):\n${resourceTemplates.map(item => describe(item.uriTemplate, item)).join('\n')}`,
            ].filter(Boolean)
            return { success: true, output: sections.join('\n\n') || 'No resources are available.' }
        }),
    }, {
        ...READ_ONLY,
        name: 'read_resource',
        title: 'Read resource',
        description: `Read one of ${serverName}'s resources by its URI, as listed by list_resources.`,
        parameters: {
            type: 'object',
            properties: { uri: { type: 'string', description: 'Resource URI' } },
            required: ['uri'],
        },
        execute: (params, signal) => attempt(async () => {
            const { contents } = await client.readResource({ uri: (params as { uri: string }).uri }, { signal, timeout: REQUEST_TIMEOUT_MS })
            const normalized = normalizeMcpToolResult({ content: contents.map(resource => ({ type: 'resource', resource })) })
            return {
                success: true,
                output: normalized.output,
                images: normalized.imageDataUrls,
                imageDataUrls: normalized.imageDataUrls,
                audioDataUrls: normalized.audioDataUrls,
            }
        }),
    }]
}
