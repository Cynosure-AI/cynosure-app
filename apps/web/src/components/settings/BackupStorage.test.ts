import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../../api/client'
import BackupStorage from './BackupStorage.vue'

const MB = 1024 * 1024

afterEach(() => vi.restoreAllMocks())

test('shows the total and the share of each category', async () => {
  vi.spyOn(api.backup, 'getStorageUsage').mockResolvedValue({
    totalBytes: 2048 * MB,
    categories: [
      { id: 'media', bytes: 1024 * MB },
      { id: 'chats', bytes: 1014 * MB },
      { id: 'embeddings', bytes: 0 },
      { id: 'memories', bytes: 2 * MB },
      { id: 'other', bytes: 8 * MB },
    ],
    otherEntries: ['old-voices'],
  })
  const wrapper = mount(BackupStorage)
  expect(wrapper.text()).toContain('Measuring')
  await flushPromises()

  expect(wrapper.text()).toContain('2.0 GB')
  const rows = wrapper.findAll('li').map((row) => row.text())
  expect(rows[0]).toContain('1.0 GB')
  expect(rows[0]).toContain('50%')
  expect(rows[2]).toContain('0%')
  expect(rows[3]).toContain('<1%')
  expect(rows[4]).toContain('Mostly old-voices')
  // Empty categories draw nothing in the bar.
  expect(wrapper.findAll('[data-testid="storage-segment"]')).toHaveLength(4)
})

test('says so when the size cannot be measured', async () => {
  vi.spyOn(api.backup, 'getStorageUsage').mockRejectedValue(new Error('offline'))
  const wrapper = mount(BackupStorage)
  await flushPromises()
  expect(wrapper.text()).toContain('could not be measured')
})
