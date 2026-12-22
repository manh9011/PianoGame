<script setup lang="ts">
import Toast from './components/Toast.vue'
import ConfirmDialog from './components/player/dialogs/ConfirmDialog.vue'
import { RouterView, useRoute } from 'vue-router'
import { Analytics } from "@vercel/analytics/vue"
import { provide } from 'vue'
import { useShortcuts } from './composables/useShortcuts'
import { isElectron } from './modules/desktopBridge'

function fullscreenAllowed() {
  return !(navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches)
}

const globalActions = {
  toggleFullScreen: () => {
    if (!fullscreenAllowed()) return
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {})
    } else {
      document.exitFullscreen().catch(() => {})
    }
  }
}
const route = useRoute()
provide('globalShortcutActions', globalActions)
useShortcuts(globalActions, () => route.name === 'play' || route.name === 'free-play')
</script>

<template>
  <Analytics v-if="!isElectron()" />
  <Toast />
  <ConfirmDialog />
  <RouterView v-slot="{ Component }">
    <KeepAlive :include="route.name === 'score-library' || route.meta.fromScoreLibrary === true ? 'ScoreLibraryView' : []">
      <component :is="Component" />
    </KeepAlive>
  </RouterView>
</template>
