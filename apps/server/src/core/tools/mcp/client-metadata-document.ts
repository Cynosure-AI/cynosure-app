/**
 * OAuth Client ID Metadata Document (CIMD): a public JSON file whose URL is
 * Cynosure's client ID, so authorization servers can identify the app without
 * registering it first. The file is served from the project website.
 */
const CLIENT_METADATA_URL = process.env.CYNOSURE_OAUTH_CLIENT_METADATA_URL || 'https://cynosure-ai.github.io/oauth/client-metadata.json'
const FETCH_TIMEOUT_MS = 5000
const RETRY_AFTER_FAILURE_MS = 10 * 60 * 1000

/** Redirect addresses listed in the published file; empty when it is unusable. */
let published: { redirectUris: string[]; expiresAt: number } | undefined

async function loadRedirectUris(): Promise<string[]> {
    if (published && published.expiresAt > Date.now()) return published.redirectUris
    let redirectUris: string[] = []
    try {
        const response = await fetch(CLIENT_METADATA_URL, {
            headers: { Accept: 'application/json' },
            redirect: 'error',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        })
        const document = response.ok ? await response.json() as { client_id?: unknown; redirect_uris?: unknown } : undefined
        if (document?.client_id === CLIENT_METADATA_URL && Array.isArray(document.redirect_uris)) {
            redirectUris = document.redirect_uris.filter((uri): uri is string => typeof uri === 'string')
        }
    } catch { /* offline or not published: callers fall back to dynamic registration */ }
    published = { redirectUris, expiresAt: redirectUris.length ? Infinity : Date.now() + RETRY_AFTER_FAILURE_MS }
    return redirectUris
}

/**
 * The client ID URL, but only when the published file lists exactly this
 * redirect address. An authorization server would reject anything else (for
 * example on a non-default port) with no chance to recover.
 */
export async function usableClientMetadataUrl(redirectUrl: string): Promise<string | undefined> {
    if (!URL.canParse(CLIENT_METADATA_URL)) return undefined // Set the variable to "off" to disable.
    return (await loadRedirectUris()).includes(redirectUrl) ? CLIENT_METADATA_URL : undefined
}

/** Forget the cached file (tests). */
export function resetClientMetadataCache(): void {
    published = undefined
}
