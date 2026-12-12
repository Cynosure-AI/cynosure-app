import { describe, expect, test } from 'vitest'
import { planRemoteHeaders, planRemoteInputs } from './registry-remote-headers'

describe('planRemoteHeaders', () => {
  test('asks for the whole value of a plain header', () => {
    const plan = planRemoteHeaders([{ name: 'X-Api-Key', description: 'API key', isRequired: true, isSecret: true }])

    expect(plan.args).toEqual(['--header-env=X-Api-Key=MCP_HEADER_X_API_KEY'])
    expect(plan.inputs).toEqual([{ name: 'MCP_HEADER_X_API_KEY', description: 'API key', required: true, secret: true }])
    expect(plan.buildEnv({ MCP_HEADER_X_API_KEY: 'abc' })).toEqual({ MCP_HEADER_X_API_KEY: 'abc' })
  })

  test('asks only for template variables and stores the expanded header value', () => {
    const plan = planRemoteHeaders([{
      name: 'Authorization',
      description: 'GitHub personal access token',
      isRequired: true,
      isSecret: true,
      value: 'Bearer {GITHUB_PERSONAL_ACCESS_TOKEN}',
      variables: { GITHUB_PERSONAL_ACCESS_TOKEN: { description: 'PAT', isRequired: true, isSecret: true } },
    }])

    expect(plan.args).toEqual(['--header-env=Authorization=MCP_HEADER_AUTHORIZATION'])
    expect(plan.inputs).toEqual([{ name: 'GITHUB_PERSONAL_ACCESS_TOKEN', description: 'PAT', required: true, secret: true }])
    expect(plan.envHints.map(hint => hint.name)).toEqual(['MCP_HEADER_AUTHORIZATION'])
    expect(plan.buildEnv({ GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_123' })).toEqual({ MCP_HEADER_AUTHORIZATION: 'Bearer ghp_123' })
    expect(plan.buildEnv({})).toEqual({})
  })

  test('derives undeclared template variables from the value', () => {
    const plan = planRemoteHeaders([{ name: 'Authorization', isRequired: false, isSecret: true, value: 'Token {API_TOKEN}' }])

    expect(plan.inputs).toEqual([expect.objectContaining({ name: 'API_TOKEN', required: false, secret: true })])
    expect(plan.buildEnv({ API_TOKEN: 't' })).toEqual({ MCP_HEADER_AUTHORIZATION: 'Token t' })
  })
})

describe('planRemoteInputs', () => {
  test('asks for the user\'s own OAuth app when the service needs one', () => {
    const plan = planRemoteInputs({
      type: 'streamable-http', url: 'https://example.test/mcp',
      oauthApp: { setupUrl: 'https://example.test/setup', instructions: 'Create an app.', scope: 'a b' },
    })
    expect(plan.inputs.map(({ label, required, secret }) => ({ label, required, secret }))).toEqual([
      { label: 'Client ID', required: true, secret: false },
      { label: 'Client secret', required: true, secret: true },
    ])
    expect(plan.args).toEqual(['--oauth-client-id-env=MCP_OAUTH_CLIENT_ID', '--oauth-client-secret-env=MCP_OAUTH_CLIENT_SECRET', '--oauth-scope=a b'])
    expect(plan.buildEnv({ MCP_OAUTH_CLIENT_ID: ' id ', MCP_OAUTH_CLIENT_SECRET: 's' })).toEqual({ MCP_OAUTH_CLIENT_ID: 'id', MCP_OAUTH_CLIENT_SECRET: 's' })
  })

  test('changes nothing for other servers', () => {
    expect(planRemoteInputs({ type: 'streamable-http', url: 'https://example.test/mcp' })).toMatchObject({ args: [], inputs: [], envHints: [] })
  })
})
