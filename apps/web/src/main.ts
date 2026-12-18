import 'highlight.js/styles/atom-one-dark.css'
import './assets/fonts.css'
import './assets/main.css'

import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { addCollection } from '@iconify/vue'
import iconCollections from 'virtual:bundled-icons'
import AppRoot from './AppRoot.vue'
import router from './router'
import { restorePrefsFromElectron } from './utils/electron-prefs'

// Reseed localStorage from Electron's reliable JSON file before Pinia stores
// initialise — this is a workaround for Chromium's LevelDB "Reuse old log"
// quirk that causes localStorage state to be lost across Electron restarts.
restorePrefsFromElectron()

iconCollections.forEach(collection => addCollection(collection))

const app = createApp(AppRoot)
app.use(createPinia())
app.use(router)
app.mount('#app')
