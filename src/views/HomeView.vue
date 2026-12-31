<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/appStore'
import { useLibraryStore } from '../stores/libraryStore'
import { useProfileStore } from '../stores/profileStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useThemeStore } from '../stores/themeStore'
import { listInputs, listOutputs, requestMidiAccess } from '../modules/midi/webMidi'
import LanguageDropup from '../components/home/LanguageDropup.vue'
import ProfileManager from '../components/home/ProfileManager.vue'
import BaseButton from '../components/ui/BaseButton.vue'
import AboutDialog from '../components/home/AboutDialog.vue'
import { formatRelativeTime } from '../i18n/formatters'
import { isTauri } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { isElectron, openExternalUrl } from '../modules/desktopBridge'
import { name as appName, version as appVersion, copyright as appCopyright } from '../../package.json'

const VPIANO_3D_URL = 'https://vpiano-3d.manh9011.io.vn'
const CHORD_VISUALIZER_URL = 'https://chordvisualizer.vercel.app/'
const router = useRouter()
const { t } = useI18n()
const app = useAppStore()
const library = useLibraryStore()
const profile = useProfileStore()
const settings = useSettingsStore()
const themeStore = useThemeStore()

const openMenu = ref<'tools' | 'theme' | 'profile' | null>(null)
const toolsMenu = ref<HTMLElement | null>(null)
const themeMenu = ref<HTMLElement | null>(null)
const profileMenu = ref<HTMLElement | null>(null)
const showProfileManager = computed(() => openMenu.value === 'profile')
const showAboutDialog = ref(false)
const midiInputNames = ref<Record<string, string>>({})
const midiOutputNames = ref<Record<string, string>>({})

function closeOnOutsideClick(event: MouseEvent) {
  const target = event.target
  if (
    !(target instanceof Node) ||
    (!toolsMenu.value?.contains(target) &&
      !themeMenu.value?.contains(target) &&
      !profileMenu.value?.contains(target))
  ) {
    openMenu.value = null
  }
}

function closeOnEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !openMenu.value) return
  const menu = openMenu.value
  openMenu.value = null
  const anchor = menu === 'tools' ? toolsMenu : menu === 'theme' ? themeMenu : profileMenu
  anchor.value?.querySelector('button')?.focus()
}

function selectTheme(themeId: string) {
  themeStore.selectGlobalTheme(themeId)
  openMenu.value = null
}

let toolsMediaQuery: MediaQueryList | null = null

function handleToolsMediaChange(event: MediaQueryListEvent) {
  if (!event.matches && openMenu.value === 'tools') {
    openMenu.value = null
  }
}

async function openExternalLink(url: string) {
  openMenu.value = null
  if (isTauri()) {
    await openUrl(url)
  } else if (isElectron()) {
    openExternalUrl(url)
  } else {
    window.open(url, '_blank', 'noopener,noreferrer')
  }
}

onMounted(async () => {
  document.addEventListener('click', closeOnOutsideClick)
  document.addEventListener('keydown', closeOnEscape)
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    toolsMediaQuery = window.matchMedia('(max-width: 1320px)')
    toolsMediaQuery.addEventListener('change', handleToolsMediaChange)
  }
  if (!settings.enabledMidiInputIds.length && !settings.enabledMidiOutputIds.length) return
  const access = await requestMidiAccess()
  if (!access) return
  midiInputNames.value = Object.fromEntries(listInputs(access).map(d => [d.id, d.name]))
  midiOutputNames.value = Object.fromEntries(listOutputs(access).map(d => [d.id, d.name]))
})

onBeforeUnmount(() => {
  document.removeEventListener('click', closeOnOutsideClick)
  document.removeEventListener('keydown', closeOnEscape)
  toolsMediaQuery?.removeEventListener('change', handleToolsMediaChange)
  toolsMediaQuery = null
})

const activeInputSummary = computed(() => {
  const parts: string[] = []
  if (settings.virtualPianoInput.enabled) parts.push(t('settings.virtualPiano'))
  if (settings.microphoneInput.enabled) parts.push(t('settings.microphoneInput'))
  for (const id of settings.enabledMidiInputIds) {
    parts.push(midiInputNames.value[id] || id)
  }
  return parts.length ? parts.join(', ') : t('common.noMidiInput')
})

const activeOutputSummary = computed(() => {
  const parts: string[] = []
  if (settings.builtInSynthOutput.enabled) parts.push(t('common.builtInSynthesizer'))
  for (const id of settings.enabledMidiOutputIds) {
    parts.push(midiOutputNames.value[id] || id)
  }
  return parts.length ? parts.join(', ') : t('settings.deviceOff')
})

const recentSongs = computed(() =>
  profile.activeProfile.recentSongIds
    .map(id => library.songs.find(s => s.id === id))
    .filter(Boolean)
    .slice(0, 5)
)

function formatTimeAgo(timestamp: number): string {
  return timestamp ? formatRelativeTime(timestamp, settings.locale) : t('common.never')
}

function playSong(songId: string) {
  const song = library.songs.find(s => s.id === songId)
  const hash = song?.playbackHash ?? song?.hash
  if (!hash) return
  router.push(`/mode-select/${hash}`)
}

function toggleProfileManager() {
  openMenu.value = openMenu.value === 'profile' ? null : 'profile'
}

</script>

<template>
  <div class="home-container">
    <header class="home-header">
      <div class="header-left">
        <span class="app-icon" aria-hidden="true">🎹</span>
        <h1 class="app-name">{{ appName }}</h1>
        <span class="header-divider" aria-hidden="true" />
        <nav class="primary-nav">
          <BaseButton variant="text" class="nav-link" @click="router.push('/score-library')">
            <i class="fa-solid fa-layer-group" aria-hidden="true" />
            <span>{{ t('home.scoreLibrary') }}</span>
          </BaseButton>
          <BaseButton variant="text" class="nav-link" @click="router.push('/books')">
            <i class="fa-solid fa-book-open" aria-hidden="true" />
            <span>{{ t('home.books') }}</span>
          </BaseButton>
          <BaseButton variant="text" class="nav-link tool-inline-link" @click="router.push('/transcription')">
            <i class="fa-solid fa-wave-square" aria-hidden="true" />
            <span>{{ t('home.transcription') }}</span>
          </BaseButton>
          <BaseButton
            variant="text"
            class="nav-link tool-inline-link"
            :title="`${t('home.chordVisualizer')} — chordvisualizer.vercel.app`"
            @click="openExternalLink(CHORD_VISUALIZER_URL)"
          >
            <i class="fa-solid fa-music" aria-hidden="true" />
            <span>{{ t('home.chordVisualizer') }}</span>
            <i class="fa-solid fa-arrow-up-right-from-square external-indicator" aria-hidden="true" />
          </BaseButton>
          <BaseButton
            variant="text"
            class="nav-link tool-inline-link"
            title="vPiano 3D — vpiano-3d.manh9011.io.vn"
            @click="openExternalLink(VPIANO_3D_URL)"
          >
            <i class="fa-solid fa-cube" aria-hidden="true" />
            <span>vPiano 3D</span>
            <i class="fa-solid fa-arrow-up-right-from-square external-indicator" aria-hidden="true" />
          </BaseButton>
          <div ref="toolsMenu" class="menu-anchor tools-anchor">
            <BaseButton variant="text" class="nav-link tools-trigger" :class="{ 'is-open': openMenu === 'tools' }" :aria-expanded="openMenu === 'tools'" @click="openMenu = openMenu === 'tools' ? null : 'tools'">
              <i class="fa-solid fa-wrench" aria-hidden="true" />
              <span>{{ t('home.tools') }}</span>
              <i class="fa-solid fa-chevron-down menu-chevron" aria-hidden="true" />
            </BaseButton>
            <div v-if="openMenu === 'tools'" class="tools-dropdown">
              <button class="tool-link" type="button" @click="router.push('/transcription'); openMenu = null">
                <i class="fa-solid fa-wave-square tool-icon" aria-hidden="true" />
                <span>{{ t('home.transcription') }}</span>
              </button>
              <button
                class="tool-link"
                type="button"
                :title="`${t('home.chordVisualizer')} — chordvisualizer.vercel.app`"
                @click="openExternalLink(CHORD_VISUALIZER_URL)"
              >
                <i class="fa-solid fa-music tool-icon" aria-hidden="true" />
                <span>{{ t('home.chordVisualizer') }}</span>
                <i class="fa-solid fa-arrow-up-right-from-square external-indicator tool-external-indicator" aria-hidden="true" />
              </button>
              <button class="tool-link" type="button" title="vPiano 3D — vpiano-3d.manh9011.io.vn" @click="openExternalLink(VPIANO_3D_URL)">
                <i class="fa-solid fa-cube tool-icon" aria-hidden="true" />
                <span>vPiano 3D</span>
                <i class="fa-solid fa-arrow-up-right-from-square external-indicator tool-external-indicator" aria-hidden="true" />
              </button>
            </div>
          </div>
        </nav>
      </div>
      <div class="header-right">
        <div ref="themeMenu" class="menu-anchor theme-anchor">
          <BaseButton
            variant="text"
            class="header-action"
            :class="{ 'is-open': openMenu === 'theme' }"
            :aria-label="t('settings.colorTheme')"
            :title="`${t('settings.colorTheme')}: ${themeStore.globalTheme.name}`"
            :aria-expanded="openMenu === 'theme'"
            @click="openMenu = openMenu === 'theme' ? null : 'theme'"
          >
            <i class="fa-solid fa-palette" aria-hidden="true" />
            <span class="header-action-label">{{ t('settings.colorTheme') }}</span>
            <i class="fa-solid fa-chevron-down menu-chevron theme-chevron" aria-hidden="true" />
          </BaseButton>
          <div v-if="openMenu === 'theme'" class="theme-dropdown" role="menu">
            <button
              v-for="item in themeStore.allThemes"
              :key="item.id"
              class="tool-link theme-option"
              :class="{ 'is-selected': themeStore.globalTheme.id === item.id }"
              type="button"
              role="menuitemradio"
              :aria-checked="themeStore.globalTheme.id === item.id"
              @click="selectTheme(item.id)"
            >
              <span class="theme-swatch-dot" :style="{ background: item.previewAccent }" aria-hidden="true" />
              <span class="theme-option-name">{{ item.name }}</span>
              <i v-if="themeStore.globalTheme.id === item.id" class="fa-solid fa-check theme-option-check" aria-hidden="true" />
            </button>
            <div class="theme-dropdown-divider" aria-hidden="true" />
            <button class="tool-link" type="button" role="menuitem" @click="router.push('/settings/color-theme'); openMenu = null">
              <i class="fa-solid fa-sliders tool-icon" aria-hidden="true" />
              <span>{{ t('themeStudio.studioTitle') }}</span>
            </button>
          </div>
        </div>
        <BaseButton variant="text" class="header-action" :aria-label="t('common.settings')" :title="t('common.settings')" @click="router.push('/settings')">
          <i class="fa-solid fa-gear" aria-hidden="true" />
          <span class="header-action-label">{{ t('common.settings') }}</span>
        </BaseButton>
        <BaseButton v-if="app.isTauriApp" variant="text" class="header-icon" :aria-label="t('home.exit')" :title="t('home.exit')" @click="app.exitApp">
          <i class="fa-solid fa-power-off" aria-hidden="true" />
        </BaseButton>
        <span class="header-divider profile-divider" aria-hidden="true" />
        <div ref="profileMenu" class="menu-anchor profile-anchor">
          <BaseButton variant="text" class="username-button" :aria-label="t('home.profileMenu')" :aria-expanded="showProfileManager" @click="toggleProfileManager">
            <span class="profile-avatar">
              <i class="fa-solid fa-user" aria-hidden="true" />
            </span>
            <span class="profile-name">{{ profile.activeProfile.name }}</span>
            <i class="fa-solid fa-chevron-down menu-chevron" aria-hidden="true" />
          </BaseButton>
          <div v-if="showProfileManager" class="profile-dropdown" @click.stop>
            <ProfileManager />
          </div>
        </div>
      </div>
      <AboutDialog :show="showAboutDialog" @close="showAboutDialog = false" />
    </header>
    <main class="home-main">
      <section class="hero-banner" :aria-label="t('home.playSong')">
        <div class="hero-content">
          <h2 class="hero-title">{{ t('home.playSong') }}</h2>
          <div class="hero-actions">
            <BaseButton variant="primary" class="hero-button hero-primary" @click="router.push('/library')">
              <i class="fa-solid fa-play" aria-hidden="true" />
              {{ t('scoreLibrary.tabLibrary') }}
            </BaseButton>
            <BaseButton variant="secondary" class="hero-button hero-secondary" @click="router.push('/free-play')">
              <i class="fa-solid fa-keyboard" aria-hidden="true" />
              {{ t('home.freePlay') }}
            </BaseButton>
          </div>
        </div>
      </section>
      <section class="recent-section" aria-labelledby="recent-heading">
        <h2 id="recent-heading" class="panel-title">{{ t('home.recentlyPlayed') }}</h2>
        <div class="recent-panel">
          <div v-if="recentSongs.length" class="recent-list">
            <button v-for="song in recentSongs" :key="song!.id" class="recent-item" @click="playSong(song!.id)">
              <span class="song-leading" aria-hidden="true">
                <i class="fa-solid fa-music" />
              </span>
              <span class="song-name">{{ song!.title }}</span>
              <span class="recent-right">
                <span class="song-time">{{ formatTimeAgo(song!.lastPlayed) }}</span>
                <i class="fa-solid fa-play recent-play" aria-hidden="true" />
              </span>
            </button>
          </div>
          <div v-else class="empty-state">
            <span class="empty-icon" aria-hidden="true">
              <i class="fa-solid fa-music" />
            </span>
            <p class="empty-message">{{ t('home.noRecentSongs') }}</p>
          </div>
        </div>
      </section>
    </main>
    <footer class="home-footer">
      <div class="footer-language">
        <LanguageDropup />
      </div>
      <div class="footer-devices">
        <div class="footer-info" :title="activeInputSummary">
          <i class="fa-solid fa-arrow-right-to-bracket" aria-hidden="true" />
          <span>{{ t('common.input') }}: {{ activeInputSummary }}</span>
        </div>
        <div class="footer-info" :title="activeOutputSummary">
          <i class="fa-solid fa-volume-high" aria-hidden="true" />
          <span>{{ t('common.output') }}: {{ activeOutputSummary }}</span>
        </div>
      </div>
      <div class="footer-right">
        <span class="version">{{ appVersion }}</span>
        <button
          type="button"
          class="copyright copyright-link"
          :title="t('home.about')"
          :aria-label="`${appCopyright} — ${t('home.about')}`"
          @click="showAboutDialog = true"
        >
          <i class="fa-solid fa-circle-info copyright-icon" aria-hidden="true" />
          <span class="copyright-text">{{ appCopyright }}</span>
        </button>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.home-container {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100vh;
    height: var(--app-viewport-height,100dvh);
    overflow: hidden;
    background: var(--color-bg-page,#15181d);
    color: var(--color-text-primary);
  }
  .home-header {
    position: relative;
    z-index: 5;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: .45rem 1rem;
    flex-shrink: 0;
    padding: .55rem clamp(1rem,2.4vw,2.25rem);
    border-bottom: 1px solid var(--color-border-subtle);
    background: var(--color-bg-page,#15181d);
  }
  .header-left,.header-right,.primary-nav {
    display: flex;
    align-items: center;
  }
  .header-left {
    min-width: 0;
    gap: clamp(.55rem,1.6vw,1.4rem);
  }
  .header-right {
    gap: .25rem;
  }
  .app-icon {
    font-size: 1.65rem;
    line-height: 1;
  }
  .app-name {
    margin: 0;
    font-size: 1.28rem;
    font-weight: 650;
    letter-spacing: -.035em;
  }
  .header-divider {
    align-self: stretch;
    width: 1px;
    min-height: 1.65rem;
    margin-block: auto;
    background: var(--color-border-strong);
  }
  .primary-nav {
    gap: .3rem;
  }
  :deep(.nav-link),:deep(.header-action),:deep(.header-icon),:deep(.username-button) {
    min-height: 2.5rem;
    padding-inline: .7rem;
    color: var(--color-text-secondary);
    font-size: .88rem;
  }
  :deep(.nav-link),:deep(.header-action) {
    gap: .45rem;
    white-space: nowrap;
  }
  .tools-anchor {
    display: none;
  }
  .external-indicator {
    font-size: .62rem;
    opacity: .65;
  }
  .tool-external-indicator {
    margin-inline-start: auto;
  }
  :deep(.nav-link>.fa-solid),:deep(.nav-link>.fa-regular),:deep(.header-action>.fa-solid),:deep(.header-action>.fa-regular) {
    font-size: .95rem;
  }
  :deep(.nav-link:hover),:deep(.header-action:hover),:deep(.header-icon:hover),:deep(.username-button:hover),:deep(.nav-link.is-open),:deep(.header-action.is-open) {
    background: var(--color-bg-subtle);
    color: var(--color-text-primary);
  }
  :deep(.header-icon) {
    min-width: 2.5rem;
    padding-inline: .5rem;
    font-size: 1rem;
  }
  .menu-anchor {
    position: relative;
  }
  .tools-dropdown,.theme-dropdown,.profile-dropdown {
    position: absolute;
    top: calc(100% + .5rem);
    z-index: 20;
    border: 1px solid var(--color-border-default);
    border-radius: .65rem;
    background: var(--color-bg-elevated-2);
    box-shadow: var(--shadow-lg);
  }
  .tools-dropdown {
    inset-inline-start: 0;
    width: max-content;
    min-width: 14rem;
    max-width: calc(100vw - 2rem);
    padding: .35rem;
  }
  .theme-dropdown {
    inset-inline-end: 0;
    width: max-content;
    min-width: 14.5rem;
    max-width: calc(100vw - 2rem);
    max-height: min(24rem, 65vh);
    overflow-y: auto;
    padding: .35rem;
  }
  .theme-option.is-selected {
    background: var(--color-bg-subtle);
    font-weight: 600;
  }
  .theme-swatch-dot {
    width: .72rem;
    height: .72rem;
    flex: 0 0 auto;
    border-radius: 50%;
    border: 1px solid var(--color-border-strong);
  }
  .theme-option-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .theme-option-check {
    color: var(--color-accent-green);
    font-size: .78rem;
  }
  .theme-dropdown-divider {
    height: 1px;
    margin: .3rem .35rem;
    background: var(--color-border-subtle);
  }
  .tool-link {
    display: flex;
    width: 100%;
    align-items: center;
    gap: .7rem;
    padding: .68rem .72rem;
    border: 0;
    border-radius: .42rem;
    background: transparent;
    color: var(--color-text-primary);
    font: inherit;
    font-size: .86rem;
    text-align: start;
    cursor: pointer;
  }
  .tool-link:hover,.tool-link:focus-visible {
    background: var(--color-bg-subtle);
  }
  .tool-icon {
    width: 1.15rem;
    color: var(--color-accent-green,#4ade80);
    text-align: center;
  }
  .menu-chevron {
    font-size: .62rem;
    opacity: .7;
  }
  .profile-divider {
    margin-inline: .28rem .48rem;
  }
  :deep(.username-button) {
    max-width: min(16rem,26vw);
    gap: .55rem;
    padding-inline: .55rem .7rem;
    color: var(--color-text-primary);
  }
  .profile-avatar {
    display: grid;
    width: 1.9rem;
    height: 1.9rem;
    flex: 0 0 auto;
    place-items: center;
    border: 1px solid var(--color-border-default);
    border-radius: 50%;
    background: var(--color-bg-subtle);
    font-size: .78rem;
  }
  .profile-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .profile-dropdown {
    inset-inline-end: 0;
    width: min(24rem,calc(100vw - 2rem));
    padding: .85rem;
  }
  .profile-dropdown :deep(.panel) {
    margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    box-shadow: none;
  }
  .profile-dropdown :deep(h2) {
    margin: 0 0 .75rem;
    font-size: 1rem;
  }
  .home-main {
    display: flex;
    min-height: 0;
    flex: 1;
    flex-direction: column;
    gap: clamp(1rem,3vh,1.6rem);
    overflow-x: hidden;
    overflow-y: auto;
    padding: clamp(.9rem,2.3vw,1.7rem) clamp(1rem,2.4vw,2.25rem) .65rem;
  }
  .hero-banner {
    position: relative;
    display: flex;
    min-height: clamp(9.5rem,26vh,14.5rem);
    flex: 0 0 auto;
    align-items: center;
    overflow: hidden;
    border: 1px solid var(--color-border-default);
    border-radius: .8rem;
    background-color: #0a0a0c;
    background-image: linear-gradient(90deg,#09090b 0%,rgba(9,9,11,.97) 24%,rgba(9,9,11,.7) 46%,rgba(9,9,11,.1) 100%),url('/themes/home-piano.jpg');
    background-position: center,center 57%;
    background-size: cover;
    background-repeat: no-repeat;
    background-clip: padding-box;
  }
  .hero-content {
    position: relative;
    z-index: 1;
    padding: 1.3rem clamp(1.25rem,3vw,3rem);
  }
  .hero-title {
    max-width: 20ch;
    margin: 0 0 1rem;
    color: #f5f8f7;
    font-size: clamp(1.75rem,3.2vw,2.8rem);
    font-weight: 720;
    letter-spacing: -.045em;
    line-height: 1.12;
  }
  .hero-actions {
    display: flex;
    flex-wrap: wrap;
    gap: .62rem;
  }
  :deep(.hero-button) {
    min-height: 2.75rem;
    padding: .72rem 1.1rem;
    border-radius: .55rem;
    font-size: .92rem;
    font-weight: 620;
  }
  :deep(.hero-primary) {
    border: 1px solid transparent;
    background: var(--color-hero-primary-bg, var(--color-btn-primary-bg));
    color: var(--color-hero-primary-text, var(--color-btn-primary-text));
  }
  :deep(.hero-primary:hover:not(:disabled)) {
    background: var(--color-hero-primary-hover, var(--color-btn-primary-hover));
    color: var(--color-hero-primary-text, var(--color-btn-primary-text));
  }
  :deep(.hero-secondary) {
    border: 1px solid rgba(255,255,255,.45);
    background: rgba(12,12,14,.72);
    color: #f4f8f6;
  }
  :deep(.hero-secondary:hover:not(:disabled)) {
    background: rgba(42,42,46,.9);
    color: #fff;
  }
  .recent-section {
    display: flex;
    min-height: 0;
    flex: 1 0 auto;
    flex-direction: column;
    gap: .68rem;
  }
  .panel-title {
    margin: 0;
    font-size: 1.16rem;
    font-weight: 630;
    letter-spacing: -.018em;
  }
  .recent-panel {
    overflow: hidden;
    border: 1px solid var(--color-border-subtle);
    border-radius: .65rem;
  }
  .recent-list {
    display: flex;
    flex-direction: column;
  }
  .recent-item {
    display: flex;
    min-width: 0;
    width: 100%;
    min-height: 3.15rem;
    align-items: center;
    gap: .78rem;
    padding: .48rem .8rem;
    border: 0;
    border-bottom: 1px solid var(--color-border-subtle);
    background: transparent;
    color: var(--color-text-primary);
    cursor: pointer;
    font: inherit;
    text-align: start;
    transition: background 140ms ease;
  }
  .recent-item:last-child {
    border-bottom: 0;
  }
  .recent-item:hover,.recent-item:focus-visible {
    background: var(--color-bg-subtle);
  }
  .song-leading {
    display: grid;
    width: 2rem;
    height: 2rem;
    flex: 0 0 auto;
    place-items: center;
    border: 1px solid color-mix(in srgb, var(--color-accent-green) 24%, transparent);
    border-radius: .45rem;
    background: color-mix(in srgb, var(--color-accent-green) 11%, transparent);
    color: var(--color-accent-green);
    font-size: .78rem;
  }
  .song-name {
    min-width: 0;
    flex: 1;
    overflow: hidden;
    font-size: .9rem;
    font-weight: 480;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .recent-right {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    gap: clamp(.6rem,2vw,1.4rem);
  }
  .song-time {
    color: var(--color-text-secondary);
    font-size: .8rem;
  }
  .recent-play {
    width: 1rem;
    color: var(--color-text-secondary);
    font-size: .74rem;
    text-align: center;
  }
  .empty-state {
    display: flex;
    min-height: clamp(8rem,17vh,12rem);
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: .6rem;
    padding: 1.25rem;
  }
  .empty-icon {
    display: grid;
    width: 2.55rem;
    height: 2.55rem;
    place-items: center;
    border: 1px solid var(--color-border-subtle);
    border-radius: 50%;
    color: var(--color-text-secondary);
    font-size: .95rem;
  }
  .empty-message {
    margin: 0;
    color: var(--color-text-secondary);
    font-size: .88rem;
    text-align: center;
  }
  .home-footer {
    display: grid;
    flex: 0 0 auto;
    grid-template-columns: minmax(0,1fr) minmax(0,2fr) minmax(0,1fr);
    align-items: center;
    gap: .65rem 1rem;
    min-height: 3.5rem;
    padding: .5rem clamp(1rem,2.4vw,2.25rem);
    border-top: 1px solid var(--color-border-subtle);
    background: var(--color-bg-tertiary);
    color: var(--color-text-secondary);
    font-size: .74rem;
  }
  .footer-language {
    justify-self: start;
  }
  .footer-devices {
    display: flex;
    min-width: 0;
    align-items: center;
    justify-content: center;
    gap: clamp(.65rem,2vw,1.45rem);
  }
  .footer-info {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: .4rem;
  }
  .footer-info>i {
    flex: 0 0 auto;
    color: var(--color-accent-green,#4ade80);
    font-size: .72rem;
  }
  .footer-info>span {
    display: block;
    max-width: min(25vw,18rem);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .footer-right {
    display: flex;
    min-width: 0;
    align-items: flex-end;
    justify-content: center;
    flex-direction: column;
    gap: .12rem;
    text-align: end;
  }
  .version {
    color: var(--color-text-primary);
    font-weight: 550;
  }
  .copyright {
    overflow: hidden;
    max-width: 100%;
    font-size: .68rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .copyright-link {
    display: inline-flex;
    align-items: center;
    gap: .3rem;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: .68rem;
    cursor: pointer;
    text-decoration: none;
  }
  .copyright-link:hover,.copyright-link:focus-visible {
    color: var(--color-text-primary);
    text-decoration: underline;
  }
  .copyright-icon {
    font-size: .68rem;
    opacity: .78;
    flex: 0 0 auto;
  }
  .copyright-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  :deep(.language-dropup) {
    z-index: 30;
  }
  :deep(.language-trigger) {
    border: 0;
    background: transparent;
  }
  :deep(.language-trigger:hover) {
    background: var(--color-bg-subtle);
  }
  :root[data-theme='light'] .hero-banner {
    background-image: linear-gradient(90deg,rgba(9,9,11,.97) 0%,rgba(9,9,11,.93) 30%,rgba(9,9,11,.62) 55%,rgba(9,9,11,.08) 100%),url('/themes/home-piano.jpg');
  }
  :root[dir='rtl'] .hero-banner {
    background-image: linear-gradient(270deg,#09090b 0%,rgba(9,9,11,.97) 24%,rgba(9,9,11,.7) 46%,rgba(9,9,11,.1) 100%),url('/themes/home-piano.jpg');
  }
  :root[dir='rtl'][data-theme='light'] .hero-banner {
    background-image: linear-gradient(270deg,rgba(9,9,11,.97) 0%,rgba(9,9,11,.93) 30%,rgba(9,9,11,.62) 55%,rgba(9,9,11,.08) 100%),url('/themes/home-piano.jpg');
  }
@media (max-width: 1320px) {
  :deep(.tool-inline-link) {
    display: none;
  }
  .tools-anchor {
    display: block;
  }
}
@media (max-width: 960px) {
  .header-action-label,.theme-chevron {
    display: none;
  }
  :deep(.header-action) {
    min-width: 2.5rem;
    padding-inline: .5rem;
    font-size: 1rem;
  }
}
@media (max-width: 760px) {
  .home-header { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: .25rem .5rem; padding: .5rem .75rem; }
  .header-left { display: contents; }
  .header-left > .header-divider { display: none; }
  .header-right { grid-column: 3; grid-row: 1; justify-self: end; margin: 0; }
  .primary-nav { position: relative; grid-column: 1 / -1; grid-row: 2; justify-content: space-between; flex-wrap: wrap; }
  .tools-anchor { position: static; }
  .tools-dropdown { inset-inline-start: auto; inset-inline-end: 0; }
  .profile-dropdown { max-height: 65vh; overflow: auto; }
  :deep(.username-button) {
    max-width: min(10.5rem,36vw);
  }
  .home-main {
    gap: 1rem;
    padding-top: .85rem;
  }
  .hero-banner {
    min-height: 9.3rem;
    background-position: center,64% 55%;
  }
  .hero-content {
    padding: 1.05rem 1rem;
  }
  .hero-title {
    max-width: 14ch;
    margin-bottom: .8rem;
    font-size: clamp(1.6rem,6.5vw,2rem);
  }
  :deep(.hero-button) {
    min-height: 2.55rem;
    padding-inline: .8rem;
    font-size: .84rem;
  }
  .footer-devices {
    grid-column: 1 / -1;
    grid-row: 2;
    flex-direction: column;
    align-items: flex-start;
    gap: .2rem;
  }
  .home-footer {
    grid-template-columns: minmax(0,1fr) auto;
    gap: .45rem;
    padding-inline: .65rem;
    font-size: .68rem;
  }
  .copyright {
    max-width: 7rem;
  }
  .footer-info>span {
    max-width: 100%;
  }
}
@media(max-width:420px) {
  .app-name {
    font-size: 1.08rem;
  }
  .app-icon {
    font-size: 1.4rem;
  }
  .header-divider {
    min-height: 1.35rem;
  }
  :deep(.nav-link) {
    min-height: 2.2rem;
    padding-inline: .42rem;
    font-size: .76rem;
  }
  :deep(.header-action),:deep(.header-icon) {
    min-width: 2.15rem;
    min-height: 2.2rem;
    padding-inline: .38rem;
    font-size: .88rem;
  }
  :deep(.username-button) {
    gap: .35rem;
    max-width: 8.2rem;
    padding-inline: .32rem;
    font-size: .76rem;
  }
  .profile-avatar {
    width: 1.65rem;
    height: 1.65rem;
  }
  .home-main {
    padding-inline: .7rem;
  }
}
@media(max-height:600px) {
  .home-container {
    overflow-y: auto;
  }
  .home-main {
    flex: 1 0 auto;
    overflow: auto;
  }
  .hero-banner {
    min-height: 8.8rem;
  }
  .empty-state {
    min-height: 6rem;
  }
}
@media(prefers-reduced-motion:reduce) {
  .recent-item {
    transition: none;
  }
}
</style>
