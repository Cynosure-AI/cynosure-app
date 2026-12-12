import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { McpOAuthProvider, type McpOAuthProviderOptions } from './oauth-provider.js'

let directory: string
const url = 'https://example.test/mcp'
beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'cynosure-oauth-'))
    vi.stubEnv('CYNOSURE_DATA_DIR', directory)
})
afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
})
const redirectUrl = 'http://127.0.0.1:3099/api/mcp/oauth/callback'
function provider(options: Partial<McpOAuthProviderOptions> = {}) {
    return new McpOAuthProvider(url, { redirectUrl, legacyRedirectUrl: `${redirectUrl}/server`, onRedirect: vi.fn(), ...options })
}
test('uses public client registration and validates a unique state per attempt', () => {
    expect(provider().validateState('')).toBe(false)
    const first = provider()
    const second = provider()
    expect(first.clientMetadata.token_endpoint_auth_method).toBe('none')
    const replaced = first.state()
    expect(first.validateState(first.state())).toBe(true)
    expect(first.validateState(replaced)).toBe(false)
    expect(first.validateState(second.state())).toBe(false)
    expect(first.validateState()).toBe(false)
    expect(first.validateState('wrong')).toBe(false)
    expect(first.validateState('é'.repeat(64))).toBe(false)
})
test('restores tokens and PKCE verifier for reconnects and stores secrets privately', () => {
    const first = provider()
    const tokens = { access_token: 'access', token_type: 'Bearer', refresh_token: 'refresh' }
    first.saveTokens(tokens)
    first.saveCodeVerifier('pkce-verifier')
    const restored = provider()
    expect(restored.tokens()).toMatchObject(tokens)
    expect(restored.codeVerifier()).toBe('pkce-verifier')
    const hash = createHash('md5').update(url).digest('hex')
    expect(statSync(join(directory, 'data', 'mcp-oauth', hash, 'tokens.json')).mode & 0o777).toBe(0o600)
    restored.invalidateCredentials('all')
    expect(provider().tokens()).toBeUndefined()
})
test('keeps the old callback address for clients that registered only that one', async () => {
    provider().saveClientInformation({ client_id: 'old', redirect_uris: [`${redirectUrl}/server`] } as never)
    const restored = provider()
    expect(restored.redirectUrl).toBe(`${redirectUrl}/server`)
    expect(await restored.clientInformation({ issuer: 'https://auth.example.test' })).toMatchObject({ client_id: 'old' })
    restored.invalidateCredentials('client')
    expect(restored.redirectUrl).toBe(redirectUrl)
})
test('drops tokens issued to another client when the user switches to their own app', () => {
    const tokens = { access_token: 'access', token_type: 'Bearer' }
    provider().saveTokens(tokens)
    const own = provider({ client: { clientId: 'mine' } })
    expect(own.tokens()).toBeUndefined()
    own.saveTokens(tokens)
    expect(provider({ client: { clientId: 'mine' } }).tokens()).toMatchObject(tokens)
    expect(provider().tokens()).toBeUndefined()
})
test('asks Google for lasting access', () => {
    const onRedirect = vi.fn()
    provider({ onRedirect }).redirectToAuthorization(new URL('https://accounts.google.com/o/oauth2/v2/auth?scope=a'))
    const opened = new URL(onRedirect.mock.calls[0][0] as string)
    expect(Object.fromEntries(opened.searchParams)).toEqual({ scope: 'a', access_type: 'offline', prompt: 'consent' })
})
