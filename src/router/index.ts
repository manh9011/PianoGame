import { createRouter, createWebHashHistory } from 'vue-router'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('../views/HomeView.vue') },
    { path: '/library', name: 'library', component: () => import('../views/LibraryView.vue') },
    { path: '/books', name: 'books', component: () => import('../views/BooksView.vue') },
    { path: '/books/:bookId/:lessonId?', name: 'book-reader', component: () => import('../views/BookReaderView.vue') },
    { path: '/mode-select/:hash?', name: 'mode-select', component: () => import('../views/ModeSelectView.vue') },
    { path: '/track-settings/:hash?', name: 'track-settings', component: () => import('../views/TrackSettingsView.vue') },
    { path: '/play/:hash/:modeId', name: 'play', component: () => import('../views/PlayView.vue') },
    { path: '/record/:hash', name: 'record', component: () => import('../views/RecordView.vue') },
    { path: '/free-play', name: 'free-play', component: () => import('../views/FreePlayView.vue') },
    { path: '/transcription', name: 'transcription', component: () => import('../views/TranscriptionView.vue') },
    { path: '/chord-visualizer', name: 'chord-visualizer', component: () => import('../views/ChordVisualizerView.vue') },
    { path: '/score-library', name: 'score-library', component: () => import('../views/ScoreLibraryView.vue') },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('../views/SettingView.vue'),
      redirect: '/settings/music-devices',
      children: [
        { path: 'music-devices', name: 'settings-music-devices', component: () => import('../views/settings/SettingsMusicDevicesView.vue') },
        { path: 'soundfont', name: 'settings-soundfont', redirect: { name: 'settings-music-devices', query: { device: '__builtin_synth__' } } },
        { path: 'songs', name: 'settings-songs', component: () => import('../views/settings/SettingsSongsView.vue') },
        { path: 'user-profiles', name: 'settings-user-profiles', component: () => import('../views/settings/SettingsUserProfilesView.vue') },
        { path: 'gameplay', name: 'settings-gameplay', component: () => import('../views/settings/SettingsGameplayView.vue') },
        { path: 'shortcuts', name: 'settings-shortcuts', component: () => import('../views/settings/SettingsShortcutsView.vue') },
        { path: 'color-theme', name: 'settings-color-theme', component: () => import('../views/settings/SettingsColorThemeView.vue') },
        { path: 'advanced', name: 'settings-advanced', component: () => import('../views/settings/SettingsAdvancedView.vue') },
      ],
    },
  ],
})

router.beforeResolve((to, from) => {
  const enteredFromScoreLibrary = from.name === 'score-library' && to.name === 'mode-select'
  const continuingScoreLibraryFlow = from.meta.fromScoreLibrary === true
    && to.params.hash === from.params.hash
    && ['mode-select', 'track-settings', 'play'].includes(String(to.name))
  if (enteredFromScoreLibrary || continuingScoreLibraryFlow) to.meta.fromScoreLibrary = true
})

router.onError((error, to) => {
  const isChunkError =
    error.message.includes('Failed to fetch dynamically imported module') ||
    error.message.includes('Importing a module script failed') ||
    error.message.includes('dynamically imported module')

  if (isChunkError) {
    const targetPath = to?.fullPath || window.location.href
    const lastReloadTarget = sessionStorage.getItem('chunk_reload_target')

    // Nếu đã thử reload cho trang này mà vẫn lỗi -> Ngắt lặp, về trang chủ
    if (lastReloadTarget === targetPath) {
      sessionStorage.removeItem('chunk_reload_target')
      window.location.href = '/'
      return
    }

    // Đánh dấu và tiến hành reload lần đầu tiên
    sessionStorage.setItem('chunk_reload_target', targetPath)
    window.location.reload()
  }
})

router.afterEach(() => {
  sessionStorage.removeItem('chunk_reload_target')
})

export default router


