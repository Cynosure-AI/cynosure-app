import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRemoteAccess, type TailscaleResult } from './remote-access.js'

const NAME = 'pc.example.ts.net'
const OURS = 'http://127.0.0.1:3099'

const common = { available: true, public: false, port: 3099, problem: null }
let passwordSet = false

const success = (value: unknown): TailscaleResult => ({ ok: true, stdout: JSON.stringify(value), stderr: '' })
const failure = (stderr: string): TailscaleResult => ({ ok: false, stdout: '', stderr })

/** A Tailscale that keeps its serve configuration like the real one. */
function fakeTailscale() {
  const state = {
    node: success({ BackendState: 'Running', Self: { DNSName: `${NAME}.` } }),
    proxy: undefined as string | undefined,
    port: 443,
    funnel: false,
    refuse: null as TailscaleResult | null,
  }
  const run = vi.fn(async (args: string[]): Promise<TailscaleResult> => {
    if (args[0] === 'status') return state.node
    if (args[1] === 'status') {
      return success(state.proxy ? {
        TCP: { [state.port]: { HTTPS: true } },
        Web: { [`${NAME}:${state.port}`]: { Handlers: { '/': { Proxy: state.proxy } } } },
        ...(state.funnel ? { AllowFunnel: { [`${NAME}:${state.port}`]: true } } : {}),
      } : {})
    }
    if (state.refuse) return state.refuse
    state.proxy = args.at(-1) === 'off' ? undefined : args.at(-1)
    return { ok: true, stdout: '', stderr: '' }
  })
  const changes = () => run.mock.calls.map(([args]) => args).filter((args) => !args.includes('status'))
  return { state, run, changes }
}

beforeEach(() => {
  vi.useFakeTimers()
  passwordSet = false
})
afterEach(() => { vi.useRealTimers() })

describe('remote access', () => {
  it('turns forwarding on and off and trusts the address only meanwhile', async () => {
    const { run, changes } = fakeTailscale()
    const access = createRemoteAccess(3099, () => passwordSet, run)
    expect(await access.status()).toEqual({ ...common, enabled: false, url: null })
    expect(await access.isRemoteHost(NAME)).toBe(false)

    expect(await access.setEnabled(true)).toEqual({ ...common, enabled: true, url: `https://${NAME}` })
    expect(await access.isRemoteHost(NAME)).toBe(true)
    expect(await access.isRemoteHost('other.example.ts.net')).toBe(false)

    expect((await access.setEnabled(false)).enabled).toBe(false)
    expect(await access.isRemoteHost(NAME)).toBe(false)
    expect(changes()).toEqual([
      ['serve', '--bg', '--https=443', OURS],
      ['serve', '--https=443', '--set-path=/', 'off'],
    ])
  })

  it('recognizes forwarding set up in a terminal, also on another port', async () => {
    const { state, run } = fakeTailscale()
    const access = createRemoteAccess(3099, () => passwordSet, run)
    expect(await access.isRemoteHost(`${NAME}:8443`)).toBe(false)
    Object.assign(state, { proxy: 'http://localhost:3099', port: 8443 })
    await vi.advanceTimersByTimeAsync(6_000)
    expect(await access.isRemoteHost(`${NAME}:8443`)).toBe(true)
    expect((await access.status()).url).toBe(`https://${NAME}:8443`)
  })

  it('trusts a public address only with a login password', async () => {
    const { state, run, changes } = fakeTailscale()
    const access = createRemoteAccess(3099, () => passwordSet, run)
    await access.setEnabled(true)
    state.funnel = true
    await vi.advanceTimersByTimeAsync(61_000)
    expect(await access.isRemoteHost(NAME)).toBe(false)
    expect((await access.status()).problem?.message).toContain('login password')

    passwordSet = true
    expect(await access.isRemoteHost(NAME)).toBe(true)
    expect(await access.status()).toEqual({ ...common, enabled: true, url: `https://${NAME}`, public: true })
    passwordSet = false
    expect(await access.isRemoteHost(NAME)).toBe(false)

    await access.setEnabled(false)
    expect(changes().at(-1)).toEqual(['funnel', '--https=443', '--set-path=/', 'off'])
  })

  it('leaves an address alone that is used for something else', async () => {
    const { state, run, changes } = fakeTailscale()
    state.proxy = 'http://127.0.0.1:8080'
    const access = createRemoteAccess(3099, () => passwordSet, run)
    const status = await access.setEnabled(true)
    expect(status.enabled).toBe(false)
    expect(status.problem?.message).toContain('something else')
    await access.setEnabled(false)
    expect(changes()).toEqual([])
  })

  it('says what Tailscale needs when it refuses', async () => {
    const { state, run } = fakeTailscale()
    const access = createRemoteAccess(3099, () => passwordSet, run)
    state.refuse = failure('Serve is not enabled on your tailnet.\nTo enable, visit:\n\n\thttps://login.tailscale.com/f/serve?node=abc\n')
    expect((await access.setEnabled(true)).problem?.link).toBe('https://login.tailscale.com/f/serve?node=abc')

    state.refuse = failure('something new went wrong')
    expect((await access.setEnabled(true)).problem?.message).toContain('something new went wrong')

    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    state.refuse = failure("Access denied: serve config denied\n\nUse 'sudo tailscale serve'.\nTo not require root, use 'sudo tailscale set --operator=$USER' once.")
    expect((await access.setEnabled(true)).problem?.command).toMatch(/^sudo tailscale set --operator=.+/)
  })

  it.each([
    ['not installed', { ...failure(''), missing: true }],
    ['not running', failure('failed to connect to local tailscaled')],
    ['not connected', success({ BackendState: 'NeedsLogin', Self: { DNSName: '' } })],
  ])('is unavailable when Tailscale is %s', async (reason, node) => {
    const { state, run, changes } = fakeTailscale()
    state.node = node
    const status = await createRemoteAccess(3099, () => passwordSet, run).setEnabled(true)
    expect(status).toMatchObject({ available: false, enabled: false })
    expect(status.problem?.message).toContain(reason)
    expect(changes()).toEqual([])
  })

  it('asks Tailscale only about its own names, and not for every request', async () => {
    const { run } = fakeTailscale()
    const access = createRemoteAccess(3099, () => passwordSet, run)
    await access.isRemoteHost('evil.example')
    expect(run).not.toHaveBeenCalled()
    await Promise.all([access.isRemoteHost('evil.example.ts.net'), access.isRemoteHost('evil.example.ts.net')])
    await access.isRemoteHost('evil.example.ts.net')
    expect(run).toHaveBeenCalledTimes(2)
  })
})
