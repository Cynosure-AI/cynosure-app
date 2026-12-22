import { ref } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { SK_SIDEBAR_COLLAPSED } from '@/utils/storage-keys'

// ── App Sidebar (main navigation) ──────────────────────────────────────────────

const sidebarOpen = ref(false)
const sidebarCollapsed = useLocalStorage(SK_SIDEBAR_COLLAPSED, false)

/** The collapsed rail and the settings navigation need the fixed sidebar; phones have a drawer instead. */
export const SIDEBAR_FIXED_QUERY = '(min-width: 768px)'

/** Where Settings puts its navigation: the sidebar shows it in place of its own while Settings is open. */
export const SETTINGS_NAVIGATION_ID = 'settings-navigation'

export function useSidebar() {
    function toggle() {
        sidebarOpen.value = !sidebarOpen.value
    }
    function close() {
        sidebarOpen.value = false
    }
    function toggleCollapse() {
        sidebarCollapsed.value = !sidebarCollapsed.value
    }
    return { sidebarOpen, sidebarCollapsed, toggle, close, toggleCollapse }
}
