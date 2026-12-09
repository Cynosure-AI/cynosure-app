import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { McpServerInfo } from '../../../api/types'
import { useMcpServers } from '../../../composables/useMcpServers'
import McpInstalledTab from './McpInstalledTab.vue'

const mcp = vi.hoisted(() => ({
  listServers: vi.fn(),
  toggleServer: vi.fn(),
  reconnectServer: vi.fn(),
  reauthServer: vi.fn(),
  removeServer: vi.fn(),
}))

vi.mock('../../../api/client', () => ({ api: { mcp } }))
vi.mock('../../../stores/agent-runtime.store', () => ({
  useAgentStore: () => ({ availableTools: [], loadTools: vi.fn().mockResolvedValue(undefined) }),
}))

function server(overrides: Partial<McpServerInfo>): McpServerInfo {
  return {
    id: 'id', name: 'Server', originalName: 'server', command: 'npx', args: ['-y', 'server'], env: {},
    description: '', enabled: true, connected: true, toolCount: 3, ...overrides,
  }
}

function mountTab(filter = '') {
  return mount(McpInstalledTab, {
    props: { filter },
    global: { stubs: { Icon: true, RouterLink: RouterLinkStub } },
  })
}

describe('McpInstalledTab', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useMcpServers().actionError.value = {}
  })

  test('lists enabled servers first, each linking to its own settings page', () => {
    useMcpServers().servers.value = [
      server({ id: 'off', name: 'Alpha', enabled: false, connected: false }),
      server({ id: 'on', name: 'Zulu' }),
    ]
    const wrapper = mountTab()
    const links = wrapper.findAllComponents(RouterLinkStub)
    expect(links.map(link => link.text())).toEqual(['Zulu', 'Alpha'])
    expect(links[0].props('to')).toEqual({ name: 'settings-mcp-server', params: { id: 'on' } })
    expect(wrapper.text()).toContain('Disabled')
    wrapper.unmount()
  })

  test('filters by name and description', () => {
    useMcpServers().servers.value = [
      server({ id: 'gh', name: 'GitHub', description: 'Repos and issues' }),
      server({ id: 'fs', name: 'Files', description: 'Local disk' }),
    ]
    const wrapper = mountTab('issues')
    expect(wrapper.findAllComponents(RouterLinkStub).map(link => link.text())).toEqual(['GitHub'])
    wrapper.unmount()
  })

  test('offers sign-in for a server waiting for authorization', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    useMcpServers().servers.value = [server({ id: 'oauth', name: 'Remote', connected: false, pendingAuthUrl: 'https://auth.test' })]
    const wrapper = mountTab()
    expect(wrapper.text()).toContain('Sign-in required')
    const signIn = wrapper.findAll('button').find(button => button.text() === 'Sign in')
    await signIn!.trigger('click')
    expect(open).toHaveBeenCalledWith('https://auth.test', '_blank')
    expect(useMcpServers().authInProgress.value).toBe('oauth')
    open.mockRestore()
    useMcpServers().authInProgress.value = null
    wrapper.unmount()
  })

  test('reconnects a disconnected server from its card', async () => {
    mcp.reconnectServer.mockResolvedValue({ connected: false, error: 'Connection refused' })
    mcp.listServers.mockResolvedValue([server({ id: 'down', name: 'Down', connected: false })])
    useMcpServers().servers.value = [server({ id: 'down', name: 'Down', connected: false })]
    const wrapper = mountTab()
    await wrapper.findAll('button').find(button => button.text() === 'Reconnect')!.trigger('click')
    await flushPromises()
    expect(mcp.reconnectServer).toHaveBeenCalledWith('down')
    expect(wrapper.text()).toContain('Connection refused')
    wrapper.unmount()
  })

  test('shows the empty state with both ways to add a server', async () => {
    useMcpServers().servers.value = []
    const wrapper = mountTab()
    expect(wrapper.text()).toContain('No MCP servers yet')
    await wrapper.findAll('button').find(button => button.text() === 'Add manually')!.trigger('click')
    expect(wrapper.emitted('addServer')).toHaveLength(1)
    wrapper.unmount()
  })
})
