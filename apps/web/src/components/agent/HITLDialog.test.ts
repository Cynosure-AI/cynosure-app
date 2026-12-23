import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { McpElicitation, UserQuestion } from '@shared/types'
import HITLDialog from './HITLDialog.vue'
import MenuItem from '../shared/MenuItem.vue'
import { useAgentStore } from '../../stores/agent-runtime.store'
import { chooseOption, fieldByLabel } from '../../test/fields'

describe('HITLDialog', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  test('labels and styles tools by their highest annotated effect', () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    useAgentStore().handleHITLRequest({
      taskId: 'approval',
      toolCalls: [
        { name: 'inspect', arguments: '{}', annotations: { readOnlyHint: true, destructiveHint: false } },
        { name: 'update', arguments: '{}', annotations: { readOnlyHint: false, destructiveHint: false } },
        { name: 'remove', arguments: '{}', annotations: { readOnlyHint: true, destructiveHint: true } },
        { name: 'legacy', arguments: '{}' },
      ],
    })

    const wrapper = mount(HITLDialog, {
      global: {
        plugins: [pinia],
        stubs: { Icon: true },
      },
    })

    const cards = wrapper.findAll('.hitl-tool-card')
    expect(cards.map((card) => card.attributes('data-tool-effect'))).toEqual([
      'read', 'write', 'destructive', 'unknown',
    ])
    const badges = wrapper.findAll('.hitl-tool-effect')
    expect(badges.map((badge) => badge.text())).toEqual([
      'Read', 'Write', 'Destructive', 'Unclassified',
    ])
    expect(badges[0].classes()).toContain('border-status-info/30')
    expect(badges[1].classes()).toContain('border-status-warning/30')
    expect(badges[2].classes()).toContain('border-status-danger/30')
    expect(wrapper.findAll('[data-content-kind="json"]')).toHaveLength(4)
  })

  test('shows the exact folder requested by a file access prompt', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const agent = useAgentStore()
    const response = vi.spyOn(agent, 'respondHITL').mockResolvedValue()
    agent.handleHITLRequest({
      taskId: 'file-permission',
      toolCalls: [{
        name: 'file_access_permission',
        arguments: JSON.stringify({ path: '/projects/private/report.txt', content: 'draft' }),
        fileAccess: { path: '/projects/private/report.txt', folder: '/projects/private', toolName: 'file_write' },
      }],
    })
    const wrapper = mount(HITLDialog, { global: { plugins: [pinia], stubs: { Icon: true } } })
    expect(wrapper.text()).toContain('/projects/private')
    expect(wrapper.text()).toContain('Allowing adds this folder')
    expect(wrapper.text()).toContain('draft')
    await wrapper.findAll('button').find(button => button.text() === 'Allow folder and run')!.trigger('click')
    expect(response).toHaveBeenCalledWith(true, undefined, 'once')
  })

  function showQuestion(elicitation: McpElicitation) {
    const pinia = createPinia()
    setActivePinia(pinia)
    const agent = useAgentStore()
    const respond = vi.spyOn(agent, 'respondHITL').mockResolvedValue()
    agent.handleHITLRequest({ taskId: 'question', toolCalls: [{ name: 'mcp_question', arguments: '{}', elicitation }] })
    const wrapper = mount(HITLDialog, { global: { plugins: [pinia], stubs: { Icon: true } } })
    const button = (label: string) => wrapper.findAll('button').find(item => item.text() === label)!
    return { wrapper, respond, button }
  }

  test('asks a server\'s question as a form and sends typed values', async () => {
    const { wrapper, respond } = showQuestion({
      serverName: 'Calendar', message: 'Which slot?', mode: 'form',
      schema: {
        type: 'object',
        properties: {
          title: { type: 'string', title: 'Title' },
          minutes: { type: 'integer', minimum: 15 },
          room: { type: 'string', enum: ['a', 'b'], enumNames: ['Room A', 'Room B'] },
          notify: { type: 'boolean', default: true },
        },
        required: ['title', 'minutes'],
      },
    })
    expect(wrapper.text()).toContain('Calendar needs your input')
    expect(wrapper.text()).toContain('Which slot?')
    expect(wrapper.text()).not.toContain('Allow')

    await wrapper.get('form').trigger('submit')
    expect(respond).not.toHaveBeenCalled()
    expect(wrapper.findAll('[role="alert"]').map(item => item.text())).toEqual(['Required', 'Required'])

    await wrapper.get('[name="title"]').setValue(' Standup ')
    await wrapper.get('[name="minutes"]').setValue('10')
    expect(wrapper.get('[role="alert"]').text()).toBe('At least 15')
    await wrapper.get('[name="minutes"]').setValue('30')
    await chooseOption(fieldByLabel(wrapper, 'room'), 'b')
    await wrapper.get('form').trigger('submit')
    expect(respond).toHaveBeenCalledWith(true, undefined, 'once', undefined, { title: 'Standup', minutes: 30, room: 'b', notify: true })
  })

  test('only continues after the requested page was opened', async () => {
    const { wrapper, respond, button } = showQuestion({ serverName: 'Files', message: 'Connect your account', mode: 'url', url: 'https://example.test/connect' })
    expect(wrapper.get('a').attributes()).toMatchObject({ href: 'https://example.test/connect', rel: 'noopener noreferrer' })
    expect(button('Continue').attributes('disabled')).toBeDefined()
    await wrapper.get('a').trigger('click')
    await wrapper.get('form').trigger('submit')
    expect(respond).toHaveBeenCalledWith(true, undefined, 'once', undefined, undefined)
    await button('Decline').trigger('click')
    expect(respond).toHaveBeenLastCalledWith(false)
  })

  function askUser(questions: UserQuestion[]) {
    const pinia = createPinia()
    setActivePinia(pinia)
    const agent = useAgentStore()
    const respond = vi.spyOn(agent, 'respondHITL').mockResolvedValue()
    agent.handleHITLRequest({ taskId: 'ask', toolCalls: [{ name: 'ask_user', arguments: '{}', questions }] })
    const wrapper = mount(HITLDialog, { global: { plugins: [pinia], stubs: { Icon: true } } })
    const button = (label: string) => wrapper.findAll('button').find(item => item.text() === label)!
    return { wrapper, respond, button }
  }

  test('asks several questions one at a time and sends all answers', async () => {
    const { wrapper, respond, button } = askUser([
      { question: 'Which database?', header: 'Database', options: [{ label: 'Postgres', description: 'Scales well' }, { label: 'SQLite' }] },
      { question: 'Which extras?', options: [{ label: 'Tests' }, { label: 'Docs' }, { label: 'CI' }], multiSelect: true },
      { question: 'What name?', header: ' ' },
    ])
    const tabs = () => wrapper.findAll('[role="tab"]')
    const arrow = (label: string) => wrapper.get(`[aria-label="${label} question"]`)
    expect(wrapper.text()).toContain('Question for you')
    expect(wrapper.text()).toContain('Scales well')
    expect(wrapper.text()).not.toContain('Which extras?')
    expect(wrapper.text()).not.toContain('Deny')
    expect(tabs().map(tab => tab.text())).toEqual(['Database', 'Question 2', 'Question 3'])
    expect(arrow('Previous').attributes('disabled')).toBeDefined()

    const radios = wrapper.findAll('input[type="radio"]')
    await radios[0].setValue(true)
    await radios[1].setValue(true)
    expect(tabs().map(tab => tab.find('[icon="lucide:check"]').exists())).toEqual([true, false, false])
    await wrapper.get('form').trigger('submit')
    expect(respond).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Which extras?')

    const boxes = wrapper.findAll('input[type="checkbox"]')
    await boxes[0].setValue(true)
    await boxes[1].setValue(true)
    await boxes[0].setValue(false)
    await wrapper.get('[aria-label="Another answer to: Which extras?"]').setValue(' Docker ')

    await arrow('Previous').trigger('click')
    expect(wrapper.findAll<HTMLInputElement>('input[type="radio"]').map(radio => radio.element.checked)).toEqual([false, true])
    expect(button('Send answer')).toBeUndefined()
    await tabs()[2].trigger('click')
    expect(wrapper.text()).toContain('What name?')
    expect(arrow('Next').attributes('disabled')).toBeDefined()
    await button('Send answer').trigger('submit')
    expect(respond).toHaveBeenCalledWith(true, undefined, 'once', undefined, { answers: [['SQLite'], ['Docs', 'Docker'], []] })
  })

  test('moves on after a choice, but not while several can be chosen, with arrow keys, or on the last question', async () => {
    vi.useFakeTimers()
    try {
      const options = [{ label: 'A' }, { label: 'B' }]
      const { wrapper, respond } = askUser([{ question: 'One?', options }, { question: 'Two?', options, multiSelect: true }, { question: 'Three?', options }])
      const shown = () => wrapper.get('legend').text()
      const wait = () => vi.advanceTimersByTimeAsync(300)

      await wrapper.get('input[type="radio"]').trigger('keydown', { key: 'ArrowDown' })
      await wrapper.findAll('input[type="radio"]')[1].setValue(true)
      await wait()
      expect(shown()).toBe('One?')

      await wrapper.get('input[type="radio"]').trigger('pointerdown')
      await wrapper.findAll('input[type="radio"]')[0].setValue(true)
      expect(shown()).toBe('One?')
      await wait()
      expect(shown()).toContain('Two?')

      await wrapper.get('input[type="checkbox"]').setValue(true)
      await wait()
      expect(shown()).toContain('Two?')

      await wrapper.findAll('[role="tab"]')[0].trigger('click')
      await wrapper.findAll('input[type="radio"]')[1].setValue(true)
      await wrapper.findAll('[role="tab"]')[2].trigger('click')
      await wrapper.findAll('input[type="radio"]')[0].setValue(true)
      await wait()
      expect(shown()).toBe('Three?')
      expect(respond).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  test('cannot send without any answer, and shows no tabs for a single question', async () => {
    const { wrapper, respond, button } = askUser([{ question: 'What name?' }])
    expect(wrapper.find('[role="tab"]').exists()).toBe(false)
    expect(button('Send answer').attributes('disabled')).toBeDefined()
    await wrapper.get('form').trigger('submit')
    expect(respond).not.toHaveBeenCalled()
  })

  test('lets a typed answer replace the chosen option, and a chosen option the typed answer', async () => {
    const { wrapper, respond, button } = askUser([{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }])
    const [a] = wrapper.findAll<HTMLInputElement>('input[type="radio"]')
    const own = wrapper.get<HTMLInputElement>('input[type="text"]')
    await a.setValue(true)
    await own.setValue('C')
    expect(a.element.checked).toBe(false)
    await wrapper.get('form').trigger('submit')
    expect(respond).toHaveBeenLastCalledWith(true, undefined, 'once', undefined, { answers: [['C']] })
    await a.setValue(true)
    expect(own.element.value).toBe('')
    await wrapper.get('form').trigger('submit')
    expect(respond).toHaveBeenLastCalledWith(true, undefined, 'once', undefined, { answers: [['A']] })
    await button('Skip').trigger('click')
    expect(respond).toHaveBeenLastCalledWith(false)
  })

  test('shows shell commands in the regular tool approval card', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const agent = useAgentStore()
    const response = vi.spyOn(agent, 'respondHITL').mockResolvedValue()
    agent.handleHITLRequest({ taskId: 'shell-review', toolCalls: [{ name: 'shell_execute', arguments: JSON.stringify({ command: 'cat report.txt', cwd: '/projects/private' }) }] })
    const wrapper = mount(HITLDialog, { global: { plugins: [pinia], stubs: { Icon: true } } })
    expect(wrapper.text()).toContain('cat report.txt')
    expect(wrapper.text()).toContain('/projects/private')
    expect(wrapper.text()).toContain('shell_execute')
    await wrapper.findAll('button').find(button => button.text() === 'Allow')!.trigger('click')
    expect(response).toHaveBeenCalledWith(true, undefined, 'once')
  })

  test('offers Show more only when the command overflows', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    useAgentStore().handleHITLRequest({ taskId: 'shell-long', toolCalls: [{ name: 'shell_execute', arguments: JSON.stringify({ command: 'echo hi' }) }] })
    const short = mount(HITLDialog, { global: { plugins: [pinia], stubs: { Icon: true } } })
    expect(short.text()).not.toContain('Show more')
    short.unmount()

    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000)
    const long = mount(HITLDialog, { global: { plugins: [pinia], stubs: { Icon: true } } })
    await long.vm.$nextTick()
    const toggle = long.find('.clamped-toggle')
    expect(toggle.text()).toBe('Show more')
    await toggle.trigger('click')
    expect(toggle.text()).toBe('Show less')
    scrollHeight.mockRestore()
  })

  test('shows the reviewer\'s reason instead of the command rules, and the command rules without one', () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const shell = { command: 'rm -rf dist', explanation: 'Clean the build', readOnly: false, reasons: ['`rm` is not on the read-only list'] }
    useAgentStore().handleHITLRequest({
      taskId: 'reviewed',
      toolCalls: [
        { name: 'shell_execute', arguments: '{}', shell, reviewReason: 'Deletes dist, which is not in git' },
        { name: 'send_mail', arguments: '{}', reviewReason: 'Sends an email you did not ask for' },
        { name: 'shell_execute', arguments: '{}', shell },
      ],
    })
    const wrapper = mount(HITLDialog, { global: { plugins: [pinia], stubs: { Icon: true } } })
    expect(wrapper.findAll('.hitl-reasons li').map(item => item.text())).toEqual([
      'Deletes dist, which is not in git', 'Sends an email you did not ask for', '`rm` is not on the read-only list',
    ])
    expect(wrapper.find('.hitl-shell-explanation').text()).toBe('Clean the build')
  })

  test('offers session and saved approvals for shell commands', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const agent = useAgentStore()
    const response = vi.spyOn(agent, 'respondHITL').mockResolvedValue()
    agent.handleHITLRequest({ taskId: 'shell-options', toolCalls: [{ name: 'shell_execute', arguments: JSON.stringify({ command: 'echo hello' }) }] })
    const wrapper = mount(HITLDialog, { global: { plugins: [pinia], stubs: { Icon: true } } })
    await wrapper.findAll('button').find(button => button.findComponent({ name: 'Icon' }).exists())!.trigger('click')
    const choices = wrapper.findAllComponents(MenuItem)
    expect(choices.map(choice => choice.text())).toEqual(['Allow in this Session', 'Allow All (shell_execute)', 'Allow All Tools in this Session'])
    await choices[0].trigger('click')
    expect(response).toHaveBeenCalledWith(true, undefined, 'session')
  })
})
