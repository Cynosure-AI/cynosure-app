import { flushPromises, mount } from '@vue/test-utils'
import type { LoginStatus } from '@shared/types'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../../api/client'
import LoginPasswordSettings from './LoginPasswordSettings.vue'

const none: LoginStatus = { passwordSet: false, signedIn: true, desktop: false }
const set: LoginStatus = { ...none, passwordSet: true }

afterEach(() => { vi.restoreAllMocks() })

async function open(status: LoginStatus) {
  vi.spyOn(api.login, 'status').mockResolvedValue(status)
  const wrapper = mount(LoginPasswordSettings, { global: { stubs: { Icon: true } } })
  await flushPromises()
  const click = (label: string) => wrapper.findAll('button').find(button => button.text() === label)!.trigger('click')
  const submit = async () => {
    await wrapper.get('form').trigger('submit')
    await flushPromises()
  }
  return { wrapper, click, submit }
}

test('sets a password once both entries match', async () => {
  const setPassword = vi.spyOn(api.login, 'setPassword').mockResolvedValue(set)
  const { wrapper, click, submit } = await open(none)
  await click('Set password')
  const [password, repeated] = wrapper.findAll('input')
  await password.setValue('a long password')
  await repeated.setValue('a long passwor')
  await submit()
  expect(setPassword).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('The passwords are different.')
  await repeated.setValue('a long password')
  await submit()
  expect(setPassword).toHaveBeenCalledWith('a long password', undefined)
  expect(wrapper.find('form').exists()).toBe(false)
  expect(wrapper.text()).toContain('Change password')
})

test('removing needs the current password and keeps the form when it is wrong', async () => {
  const setPassword = vi.spyOn(api.login, 'setPassword').mockRejectedValue(new Error('That password is not correct.'))
  const { wrapper, click, submit } = await open(set)
  await click('Remove')
  await wrapper.get('input').setValue('wrong')
  await submit()
  expect(setPassword).toHaveBeenCalledWith(null, 'wrong')
  expect(wrapper.get('[role="alert"]').text()).toBe('That password is not correct.')
  expect(wrapper.find('form').exists()).toBe(true)
})

test('the desktop app does not ask for the current password', async () => {
  const { wrapper, click } = await open({ ...set, desktop: true })
  expect(wrapper.text()).not.toContain('Sign out')
  await click('Change password')
  expect(wrapper.findAll('input')).toHaveLength(2)
})
