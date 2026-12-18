import { readonly, ref } from 'vue'
import type { LoginStatus } from '@shared/types'
import { api } from '../api/client'

const status = ref<LoginStatus | null>(null)

/** Whether Cynosure asks for a password, shared by the parts of the Remote Access page. */
export function useLoginStatus() {
  return {
    status: readonly(status),
    async refresh(): Promise<void> { status.value = await api.login.status() },
    async setPassword(password: string | null, currentPassword?: string): Promise<void> {
      status.value = await api.login.setPassword(password, currentPassword)
    },
  }
}
