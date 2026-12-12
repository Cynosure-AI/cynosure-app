import { join } from 'path'
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, rmSync, cpSync } from 'fs'
import { createHash, randomBytes, timingSafeEqual } from 'crypto'
import { getAppDataDir } from '../../data-dir.js'
import { usableClientMetadataUrl } from './client-metadata-document.js'
import type {
    OAuthClientInformationContext,
    OAuthClientMetadata,
    OAuthClientProvider,
    OAuthDiscoveryState,
    StoredOAuthClientInformation,
    StoredOAuthTokens,
} from '@modelcontextprotocol/client'

/** An OAuth app the user registered with the service themselves. */
export interface OAuthClientSettings {
    clientId?: string
    clientSecret?: string
    /** Requested instead of whatever the server advertises. */
    scope?: string
}

export interface McpOAuthProviderOptions {
    redirectUrl: string
    /** Per-server callback address used before all servers shared one. */
    legacyRedirectUrl?: string
    onRedirect: (url: string) => void
    storageKey?: string
    client?: OAuthClientSettings
}

/** Tokens remember which user-supplied client they were issued to; undefined for automatic registration. */
type TokenRecord = StoredOAuthTokens & { cynosure_client_id?: string }

function sameIssuer(a: string, b: string): boolean {
    return a.replace(/\/+$/, '') === b.replace(/\/+$/, '')
}

/**
 * File-backed OAuthClientProvider for MCP StreamableHTTP connections.
 * Persists tokens, client info, and code verifiers to disk under
 * `<appDataDir>/mcp-oauth/<md5(storageKey)>/`. The storage key defaults to the
 * server URL; McpManager passes a per-server key so two entries pointing at
 * the same URL can hold different accounts.
 */
export class McpOAuthProvider implements OAuthClientProvider {
    private storageDir: string
    private _tokens?: TokenRecord
    private _clientInfo?: StoredOAuthClientInformation
    private _codeVerifier?: string
    private _state = ''
    /** Set by `clientInformation()` when the published client ID file can be used. */
    clientMetadataUrl?: string

    /** A fresh value per authorization request; only the latest one is accepted. */
    state(): string {
        this._state = randomBytes(32).toString('hex')
        return this._state
    }

    validateState(state?: string | null): boolean {
        if (!this._state || !state || state.length !== this._state.length) return false
        const actual = Buffer.from(state)
        const expected = Buffer.from(this._state)
        return actual.length === expected.length && timingSafeEqual(actual, expected)
    }

    static storageDirFor(storageKey: string): string {
        return join(getAppDataDir(), 'mcp-oauth', createHash('md5').update(storageKey).digest('hex'))
    }

    static serverStorageKey(serverId: string, serverUrl: string): string {
        return `${serverId}|${serverUrl}`
    }

    constructor(serverUrl: string, private options: McpOAuthProviderOptions) {
        const storageKey = options.storageKey ?? serverUrl
        this.storageDir = McpOAuthProvider.storageDirFor(storageKey)
        // Tokens used to be stored per URL; carry them over so existing sign-ins survive.
        const legacyDir = McpOAuthProvider.storageDirFor(serverUrl)
        if (storageKey !== serverUrl && !existsSync(this.storageDir) && existsSync(legacyDir)) {
            try { cpSync(legacyDir, this.storageDir, { recursive: true }) } catch { /* start fresh */ }
        }
        mkdirSync(this.storageDir, { recursive: true })

        // Restore persisted state
        this._tokens = this.loadJson('tokens.json')
        this._clientInfo = this.loadJson('client-info.json')
        const cv = this.loadJson<{ verifier: string }>('code-verifier.json')
        if (cv) this._codeVerifier = cv.verifier
    }

    get redirectUrl(): string {
        const { redirectUrl, legacyRedirectUrl } = this.options
        if (this.options.client?.clientId || !legacyRedirectUrl) return redirectUrl
        // A client registered by an earlier version only allows the address it registered.
        const registered = (this._clientInfo as { redirect_uris?: unknown } | undefined)?.redirect_uris
        const isLegacyClient = Array.isArray(registered) && registered.includes(legacyRedirectUrl) && !registered.includes(redirectUrl)
        return isLegacyClient ? legacyRedirectUrl : redirectUrl
    }

    get clientMetadata(): OAuthClientMetadata {
        return {
            client_name: 'Cynosure',
            redirect_uris: [this.redirectUrl],
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
            scope: this.options.client?.scope,
        }
    }

    /** Client identity in spec order: the user's own app, the saved one, then the published ID file. */
    async clientInformation(ctx?: OAuthClientInformationContext): Promise<StoredOAuthClientInformation | undefined> {
        const { clientId, clientSecret } = this.options.client ?? {}
        if (clientId) {
            if (ctx) this.bindStaticClient(clientId, ctx.issuer)
            return { client_id: clientId, ...(clientSecret && { client_secret: clientSecret }), ...(ctx && { issuer: ctx.issuer }) }
        }

        const saved = this._clientInfo
        if (saved && (!ctx || !saved.issuer || sameIssuer(saved.issuer, ctx.issuer))) return saved
        const supportsIdFile = this.discoveryState()?.authorizationServerMetadata?.client_id_metadata_document_supported === true
        this.clientMetadataUrl = supportsIdFile ? await usableClientMetadataUrl(this.options.redirectUrl) : undefined
        return undefined
    }

    /**
     * Never send the user's client secret to a different authorization server
     * than the one it was first used with (the MCP server chooses the address).
     */
    private bindStaticClient(clientId: string, issuer: string): void {
        const bound = this.loadJson<{ client_id: string; issuer: string }>('static-client.json')
        if (bound?.client_id !== clientId) {
            this.saveJson('static-client.json', { client_id: clientId, issuer })
        } else if (!sameIssuer(bound.issuer, issuer)) {
            throw new Error(`This server now signs in through ${issuer} instead of ${bound.issuer}. `
                + 'Your client ID and secret were not sent. Re-authorize the server if you expected this change.')
        }
    }

    saveClientInformation(info: StoredOAuthClientInformation): void {
        if (this.options.client?.clientId) return
        this._clientInfo = info
        this.saveJson('client-info.json', info)
    }

    tokens(): StoredOAuthTokens | undefined {
        if (!this._tokens || this._tokens.cynosure_client_id !== this.options.client?.clientId) return undefined
        return this._tokens
    }

    saveTokens(tokens: StoredOAuthTokens): void {
        this._tokens = { ...tokens, cynosure_client_id: this.options.client?.clientId }
        this.saveJson('tokens.json', this._tokens)
    }

    redirectToAuthorization(authorizationUrl: URL): void {
        const url = new URL(authorizationUrl)
        const { scope } = this.options.client ?? {}
        if (scope) {
            // The SDK prefers the server's advertised scopes; the user's choice wins here.
            const keepsOffline = url.searchParams.get('scope')?.split(' ').includes('offline_access') && !scope.split(' ').includes('offline_access')
            url.searchParams.set('scope', keepsOffline ? `${scope} offline_access` : scope)
        }
        if (url.hostname === 'accounts.google.com') {
            // Google only issues a refresh token when asked this way.
            url.searchParams.set('access_type', 'offline')
            url.searchParams.set('prompt', 'consent')
        }
        this.options.onRedirect(url.toString())
    }

    saveCodeVerifier(codeVerifier: string): void {
        this._codeVerifier = codeVerifier
        this.saveJson('code-verifier.json', { verifier: codeVerifier })
    }

    codeVerifier(): string {
        if (!this._codeVerifier) {
            throw new Error('No code verifier saved')
        }
        return this._codeVerifier
    }

    invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
        if (scope === 'all' || scope === 'tokens') {
            this._tokens = undefined
            this.deleteFile('tokens.json')
        }
        if (scope === 'all' || scope === 'client') {
            this._clientInfo = undefined
            this.deleteFile('client-info.json')
        }
        if (scope === 'all' || scope === 'verifier') {
            this._codeVerifier = undefined
            this.deleteFile('code-verifier.json')
        }
        if (scope === 'all' || scope === 'discovery') {
            this.deleteFile('discovery-state.json')
        }
    }

    saveDiscoveryState(state: OAuthDiscoveryState): void {
        this.saveJson('discovery-state.json', state)
    }

    discoveryState(): OAuthDiscoveryState | undefined {
        return this.loadJson('discovery-state.json')
    }

    /** Wipe all persisted OAuth state (for forced re-auth). */
    clearAll(): void {
        try { rmSync(this.storageDir, { recursive: true, force: true }) } catch { /* ignore */ }
        this._tokens = undefined
        this._clientInfo = undefined
        this._codeVerifier = undefined
    }

    // ── Persistence helpers ───────────────────────────────────────────

    private loadJson<T>(filename: string): T | undefined {
        const p = join(this.storageDir, filename)
        if (!existsSync(p)) return undefined
        try { return JSON.parse(readFileSync(p, 'utf-8')) as T } catch { return undefined }
    }

    private saveJson(filename: string, data: unknown): void {
        if (!existsSync(this.storageDir)) mkdirSync(this.storageDir, { recursive: true })
        writeFileSync(join(this.storageDir, filename), JSON.stringify(data, null, 2), { mode: 0o600 })
    }

    private deleteFile(filename: string): void {
        const p = join(this.storageDir, filename)
        try { if (existsSync(p)) unlinkSync(p) } catch { /* ignore */ }
    }
}
