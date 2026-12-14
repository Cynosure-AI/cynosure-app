import { computed } from 'vue'
import { usePreferencesStore } from '../stores/preferences.store'

import logoRed from '../assets/img/app-logo/cynosure-logo-red.png'
import logoBlue from '../assets/img/app-logo/cynosure-logo-blue.png'
import logoYellow from '../assets/img/app-logo/cynosure-logo-yellow.png'
import logoGreen from '../assets/img/app-logo/cynosure-logo-green.png'

const logos = { red: logoRed, blue: logoBlue, yellow: logoYellow, green: logoGreen }

export function useAppBranding() {
    const prefs = usePreferencesStore()
    return { logoIconUrl: computed(() => logos[prefs.activeTheme.logo]) }
}
