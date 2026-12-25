import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import './styles/base.css'
import '@fortawesome/fontawesome-free/css/all.min.css'
import { useLibraryStore } from './stores/libraryStore'
import { useSettingsStore } from './stores/settingsStore'
import { useProfileStore } from './stores/profileStore'
import { useFreePlayStore } from './stores/freePlayStore'
import { useSoundfontStore } from './stores/soundfontStore'
import { useThemeStore } from './stores/themeStore'
import { i18n } from './i18n'
import { useToastStore } from './stores/toastStore'

const t = i18n.global.t as (key: string, named?: Record<string, unknown>) => string

function syncViewportHeight() {
  const height = window.visualViewport?.height ?? window.innerHeight
  document.documentElement.style.setProperty('--app-viewport-height', `${height}px`)
}

syncViewportHeight()
window.visualViewport?.addEventListener('resize', syncViewportHeight)
window.visualViewport?.addEventListener('scroll', syncViewportHeight)
window.addEventListener('resize', syncViewportHeight)
window.addEventListener('orientationchange', syncViewportHeight)

async function initApp() {
  const app = createApp(App)
  const pinia = createPinia()
  app.use(pinia)
  app.use(i18n)

  const toastStore = useToastStore()
  const libraryStore = useLibraryStore()
  const settingsStore = useSettingsStore()
  const profileStore = useProfileStore()
  const freePlayStore = useFreePlayStore()
  const themeStore = useThemeStore()

  toastStore.showLoading(t('common.loadingData'))

  let completed = 0
  const total = 4

  await Promise.all([
    libraryStore.hydrate().then(() => {
      completed++
      toastStore.updateProgress((completed / total) * 100)
    }),
    settingsStore.hydrate().then(() => {
      completed++
      toastStore.updateProgress((completed / total) * 100)
      void useSoundfontStore().hydrate()
    }),
    profileStore.hydrate().then(() => {
      completed++
      toastStore.updateProgress((completed / total) * 100)
    }),
    freePlayStore.hydrate().then(() => {
      completed++
      toastStore.updateProgress((completed / total) * 100)
    })
  ])

  await themeStore.hydrate()

  toastStore.showSuccess(t('common.loaded'))
  app.use(router).mount('#app')

  if (settingsStore.songsRescanOnStartup && settingsStore.folders.length > 0) {
    setTimeout(() => {
      libraryStore.rescanFoldersOnStartup(settingsStore.folders).then(importedCount => {
        if (importedCount > 0) {
          toastStore.showSuccess(t('library.folderImportSuccess', { name: t('library.allFolders'), count: importedCount }))
        }
      }).catch(err => {
        console.warn('[Main] Rescan on startup failed:', err)
      })
    }, 3000)
  }
}

initApp()
