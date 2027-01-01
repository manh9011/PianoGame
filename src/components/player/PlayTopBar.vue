<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { usePlayerStore } from '../../stores/playerStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useBookStore } from '../../stores/bookStore'
import BaseButton from '../ui/BaseButton.vue'
import { getTempoPointAtMicroseconds, microsecondsPerQuarterToBpm } from '../../modules/midi/midiTempo'
import { shouldUndockFromTopBar, type RectLike } from '../../modules/render/floatingControllerPosition'
import { MAX_OCTAVE_SHIFT, MIN_OCTAVE_SHIFT } from '../../modules/game/playSession'

const DEBUG = import.meta.env.DEV
const router = useRouter()
const { t } = useI18n()
const player = usePlayerStore()
const settings = useSettingsStore()
const bookStore = useBookStore()

const props = defineProps<{
  isFullscreen: boolean
  fullscreenAvailable?: boolean
  hideCenterControls?: boolean
  floatingDragActive?: boolean
  floatingDockHover?: boolean
  bookmarksDialogOpen?: boolean
  loopDialogOpen?: boolean
  fingerDialogOpen?: boolean
  hand3dDialogOpen?: boolean
  sheetMusicDialogOpen?: boolean
  soundFontDialogOpen?: boolean
  themeDrawerOpen?: boolean
  helpOverlayOpen?: boolean
  benchmarkMode?: boolean
  performanceAutoPlay?: boolean
  playbackBlocked?: boolean
  customBack?: boolean
}>()

const emit = defineEmits<{
  back: []
  openMetronome: [event: MouseEvent]
  openTrackConfig: [event: MouseEvent]
  openKeyboardRange: [event: MouseEvent]
  openFinger: [event: MouseEvent]
  openHand3d: [event: MouseEvent]
  openLabels: [event: MouseEvent]
  openBookmarks: []
  openLoop: [event: MouseEvent]
  openSettings: [event: MouseEvent]
  openSheetMusic: [event: MouseEvent]
  openSoundFont: [event: MouseEvent]
  openTheme: []
  toggleBenchmark: []
  togglePerformanceAutoPlay: []
  toggleHelp: []
  toggleFullscreen: []
  stopPlayback: []
  undockStart: [payload: { clientX: number; clientY: number }]
  undockMove: [payload: { clientX: number; clientY: number }]
  undockEnd: [payload: { clientX: number; clientY: number; cancelled: boolean }]
  undockClick: []
}>()

const currentSpeed = computed(() => player.session?.speed ?? 100)

const baseBPM = computed(() => {
  const session = player.session
  if (!session?.tempoMap.length) return 120
  const currentUs = Math.max(0, session.currentUs)
  const tempoPoint = getTempoPointAtMicroseconds(currentUs, session.tempoMap)
  return microsecondsPerQuarterToBpm(tempoPoint.microsecondsPerQuarter)
})

const currentBPM = computed(() => Math.round(baseBPM.value * (currentSpeed.value / 100)))

const octaveShiftLabel = computed(() => (settings.octaveShift > 0 ? `+${settings.octaveShift}` : `${settings.octaveShift}`))

const loopActive = computed(() => player.loopRegionConfigured)

function back() {
  player.clock?.stop()
  player.autoPlayer.allNotesOff(player.session)
  if (props.customBack) {
    emit('back')
    return
  }
  if (bookStore.activePlayContext && bookStore.activePlayContext.song.id === player.song?.id) {
    const target = `/books/${bookStore.activePlayContext.bookId}/${bookStore.activePlayContext.lessonId}`
    bookStore.clearPlayContext()
    router.push(target)
    return
  }
  const hash = player.song?.playbackHash ?? player.song?.hash
  router.push(hash ? `/mode-select/${hash}` : '/library')
}
function seekToPreviousBookmark() { player.seekToPreviousBookmark() }
function seekToNextBookmark() { player.seekToNextBookmark() }
function togglePlayback() {
  if (props.playbackBlocked) return
  if (player.playbackRunning) player.stopPlayback()
  else player.start()
}

const playButtonTitle = computed(() => {
  if (player.interactionLocked) return t('play.playLocked')
  if (props.playbackBlocked) return t('sheetMusic.waitingReady')
  return t('play.playPause')
})

const playbackControlsDisabled = computed(() => !!props.playbackBlocked)

const speedControlsDisabled = computed(() => playbackControlsDisabled.value || !player.session?.modeConfig.speedChangeAllowed)

const seekControlsDisabled = computed(() => playbackControlsDisabled.value || !player.canSeek)

function increaseSpeed() {
  if (!player.session?.modeConfig.speedChangeAllowed) return
  const newSpeed = Math.min(400, (player.session?.speed ?? 100) + 10)
  player.setSpeed(newSpeed)
}

function decreaseSpeed() {
  if (!player.session?.modeConfig.speedChangeAllowed) return
  const newSpeed = Math.max(10, (player.session?.speed ?? 100) - 10)
  player.setSpeed(newSpeed)
}

const currentZoomPercent = computed(() => settings.zoomPercent)

function zoomOut() {
  const newPercent = Math.max(50, currentZoomPercent.value - 10)
  settings.setZoomPercent(newPercent)
}

function zoomIn() {
  const newPercent = Math.min(200, currentZoomPercent.value + 10)
  settings.setZoomPercent(newPercent)
}

function decreaseOctaveShift() {
  settings.setOctaveShift(settings.octaveShift - 1)
}

function increaseOctaveShift() {
  settings.setOctaveShift(settings.octaveShift + 1)
}

function resetOctaveShift() {
  if (settings.octaveShift !== 0) settings.setOctaveShift(0)
}

const headerRef = ref<HTMLElement | null>(null)
const centerControlsRef = ref<HTMLElement | null>(null)
const dockZoneRef = ref<HTMLElement | null>(null)

let activeUndockPointerId: number | null = null
let undockStartX = 0
let undockStartY = 0
let undockTopBarBottom = 56
let undockDetached = false

function cleanupUndockListeners() {
  window.removeEventListener('pointermove', onUndockPointerMove)
  window.removeEventListener('pointerup', onUndockPointerUp)
  window.removeEventListener('pointercancel', onUndockPointerUp)
}

function onUndockPointerDown(event: PointerEvent) {
  if (event.button !== 0 && event.pointerType === 'mouse') return
  event.preventDefault()
  cleanupUndockListeners()
  activeUndockPointerId = event.pointerId
  undockStartX = event.clientX
  undockStartY = event.clientY
  undockTopBarBottom = headerRef.value?.getBoundingClientRect().bottom ?? 56
  undockDetached = false
  window.addEventListener('pointermove', onUndockPointerMove)
  window.addEventListener('pointerup', onUndockPointerUp)
  window.addEventListener('pointercancel', onUndockPointerUp)
}

function onUndockPointerMove(event: PointerEvent) {
  if (activeUndockPointerId !== event.pointerId) return
  if (!undockDetached) {
    if (!shouldUndockFromTopBar(undockStartX, undockStartY, event.clientX, event.clientY, undockTopBarBottom)) {
      return
    }
    undockDetached = true
    emit('undockStart', { clientX: event.clientX, clientY: event.clientY })
    return
  }
  emit('undockMove', { clientX: event.clientX, clientY: event.clientY })
}

function onUndockPointerUp(event: PointerEvent) {
  if (activeUndockPointerId !== event.pointerId) return
  cleanupUndockListeners()
  activeUndockPointerId = null
  if (undockDetached) {
    emit('undockEnd', { clientX: event.clientX, clientY: event.clientY, cancelled: event.type === 'pointercancel' })
  }
  undockDetached = false
}

function getDockRect(): RectLike | null {
  const target = dockZoneRef.value ?? centerControlsRef.value
  if (!target) return null
  const rect = target.getBoundingClientRect()
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  }
}

onBeforeUnmount(() => {
  cleanupUndockListeners()
})

defineExpose({
  getDockRect,
})
</script>

<template>
  <header v-if="player.session" ref="headerRef" class="play-top-bar">
    <div class="top-main-row">
      <div class="left-controls">
        <BaseButton variant="secondary" :title="t('play.backToModes')" @click="back">{{ t('common.back') }}</BaseButton>
        <BaseButton variant="secondary" :active="helpOverlayOpen" :title="t('play.helpToggle')" @click="emit('toggleHelp')">
          {{ t('play.help') }}
        </BaseButton>
        <BaseButton
          v-if="DEBUG"
          variant="secondary"
          :active="benchmarkMode"
          :title="t('play.benchmarkToggle')"
          @click="emit('toggleBenchmark')"
        >
          {{ t('play.benchmark') }}
        </BaseButton>
        <BaseButton
          v-if="DEBUG"
          variant="secondary"
          :active="performanceAutoPlay"
          :title="t('perf.autoPlayTest')"
          @click="emit('togglePerformanceAutoPlay')"
        >
          {{ t('perf.autoPlayTest') }}
        </BaseButton>
      </div>

      <div class="center-controls">
        <div ref="centerControlsRef" class="playback-dock-group">
        <template v-if="!hideCenterControls">
        <div
          class="undock-handle"
          role="button"
          tabindex="0"
          :title="t('play.floatingControllerUndock')"
          :aria-label="t('play.floatingControllerUndock')"
          @pointerdown="onUndockPointerDown"
          @keydown.enter.prevent="emit('undockClick')"
          @keydown.space.prevent="emit('undockClick')"
        >
          <span class="undock-grip-dots" aria-hidden="true">
            <i v-for="dot in 8" :key="dot"></i>
          </span>
        </div>
        <BaseButton variant="icon" data-help-anchor="play-pause" :disabled="playbackControlsDisabled" :title="playButtonTitle" :aria-label="player.playbackRunning ? t('play.stop') : t('play.play')" @click="togglePlayback">
          <i :class="player.playbackRunning ? 'fas fa-stop' : 'fas fa-play'"></i>
        </BaseButton>
        <BaseButton variant="icon" data-help-anchor="previous-bookmark" :disabled="seekControlsDisabled" :title="t('play.previousBookmark')" :aria-label="t('play.previousBookmark')" @click="seekToPreviousBookmark">
          <i class="fas fa-step-backward"></i>
        </BaseButton>
        <BaseButton variant="icon" data-help-anchor="next-bookmark" :disabled="seekControlsDisabled" :title="t('play.nextBookmark')" :aria-label="t('play.nextBookmark')" @click="seekToNextBookmark">
          <i class="fas fa-step-forward"></i>
        </BaseButton>

        <div class="tempo-control">
          <BaseButton variant="icon" data-help-anchor="speed-down" :disabled="speedControlsDisabled" :title="t('play.speedDown')" :aria-label="t('play.speedDown')" @click="decreaseSpeed">
            <i class="fas fa-minus"></i>
          </BaseButton>
          <div class="tempo-display">
            <div class="tempo-percent">{{ currentSpeed }}%</div>
            <div class="tempo-bpm">{{ t('play.bpmLabel', { value: currentBPM }) }}</div>
          </div>
          <BaseButton variant="icon" data-help-anchor="speed-up" :disabled="speedControlsDisabled" :title="t('play.speedUp')" :aria-label="t('play.speedUp')" @click="increaseSpeed">
            <i class="fas fa-plus"></i>
          </BaseButton>
        </div>

        <div class="tempo-control">
          <BaseButton variant="icon" data-help-anchor="zoom-out" :title="t('play.zoomOut', 'Thu nhỏ')" :aria-label="t('play.zoomOut', 'Thu nhỏ')" @click="zoomOut">
            <i class="fas fa-search-minus"></i>
          </BaseButton>
          <div class="tempo-display">
            <div class="tempo-percent">{{ currentZoomPercent }}%</div>
            <div class="tempo-bpm">Zoom</div>
          </div>
          <BaseButton variant="icon" data-help-anchor="zoom-in" :title="t('play.zoomIn', 'Phóng to')" :aria-label="t('play.zoomIn', 'Phóng to')" @click="zoomIn">
            <i class="fas fa-search-plus"></i>
          </BaseButton>
        </div>
        </template>
        <div
          v-else-if="floatingDragActive"
          ref="dockZoneRef"
          class="dock-drop-zone"
          :class="{ active: floatingDockHover }"
        >
          <i class="fas fa-arrow-up"></i>
          <span>{{ t('play.floatingControllerDockHint') }}</span>
        </div>
        </div>
        <div class="tempo-control octave-control">
          <BaseButton
            variant="icon"
            :disabled="settings.octaveShift <= MIN_OCTAVE_SHIFT"
            :title="t('help.shiftInputOctaveDown')"
            :aria-label="t('help.shiftInputOctaveDown')"
            @click="decreaseOctaveShift"
          >
            <i class="fas fa-angles-left"></i>
          </BaseButton>
          <button
            type="button"
            class="tempo-display octave-display"
            :class="{ 'is-shifted': settings.octaveShift !== 0 }"
            :title="`${t('settings.inputOctaveShift')}: ${octaveShiftLabel}`"
            @click="resetOctaveShift"
          >
            <div class="tempo-percent">{{ octaveShiftLabel }}</div>
            <div class="tempo-bpm">Octave</div>
          </button>
          <BaseButton
            variant="icon"
            :disabled="settings.octaveShift >= MAX_OCTAVE_SHIFT"
            :title="t('help.shiftInputOctaveUp')"
            :aria-label="t('help.shiftInputOctaveUp')"
            @click="increaseOctaveShift"
          >
            <i class="fas fa-angles-right"></i>
          </BaseButton>
        </div>
      </div>

      <div class="right-controls">
        <BaseButton variant="icon" data-help-anchor="settings" :title="t('common.settings')" :aria-label="t('common.settings')" @click="(e) => emit('openSettings', e)"><i class="fas fa-cog"></i></BaseButton>
        <BaseButton variant="icon" data-help-anchor="sheet-music" :active="settings.showSheetMusic || sheetMusicDialogOpen" :title="t('settings.sheetMusic')" :aria-label="t('settings.sheetMusic')" @click="(e) => emit('openSheetMusic', e)"><i class="fas fa-music"></i></BaseButton>
        <BaseButton variant="icon" data-help-anchor="soundfont" :active="soundFontDialogOpen" :title="t('play.soundFont')" :aria-label="t('play.soundFont')" @click="(e) => emit('openSoundFont', e)"><i class="fas fa-wave-square"></i></BaseButton>
        <BaseButton variant="icon" data-help-anchor="metronome" :title="t('play.metronome')" :aria-label="t('play.metronome')" @click="(e) => emit('openMetronome', e)"><i class="fas fa-drum"></i></BaseButton>
        <BaseButton variant="icon" data-help-anchor="track-config" :title="t('play.trackConfig')" :aria-label="t('play.trackConfig')" @click="(e) => emit('openTrackConfig', e)"><i class="fas fa-sliders-h"></i></BaseButton>
        <BaseButton variant="icon" data-help-anchor="keyboard-range" :title="t('play.keyboardRange')" :aria-label="t('play.keyboardRange')" @click="(e) => emit('openKeyboardRange', e)"><i class="fas fa-keyboard"></i></BaseButton>
        <BaseButton variant="icon" data-help-anchor="finger-hints" :active="fingerDialogOpen" :title="t('play.fingerHints')" :aria-label="t('play.fingerHints')" @click="(e) => emit('openFinger', e)"><i class="fas fa-hand"></i></BaseButton>
        <BaseButton variant="icon" data-help-anchor="hand-3d" :active="settings.show3dHands || hand3dDialogOpen" :title="t('hand3d.title')" :aria-label="t('hand3d.title')" @click="(e) => emit('openHand3d', e)"><i class="fas fa-hands"></i></BaseButton>
        <BaseButton variant="icon" data-help-anchor="theme-studio" :active="themeDrawerOpen" :title="t('themeStudio.studioTitle')" :aria-label="t('themeStudio.studioTitle')" @click="emit('openTheme')"><i class="fas fa-palette"></i></BaseButton>
        <BaseButton variant="icon" data-help-anchor="bookmarks" :active="bookmarksDialogOpen" :title="t('play.bookmarks')" :aria-label="t('play.bookmarks')" @click="emit('openBookmarks')"><i class="fas fa-bookmark"></i></BaseButton>
        <BaseButton variant="icon" data-help-anchor="note-labels" :title="t('play.noteLabels')" :aria-label="t('play.noteLabels')" @click="(e) => emit('openLabels', e)"><i class="fas fa-tags"></i></BaseButton>
        <BaseButton variant="icon" data-help-anchor="looping" :active="loopActive || loopDialogOpen" :title="t('play.loop')" :aria-label="t('play.loop')" @click="(e) => emit('openLoop', e)"><i class="fas fa-repeat"></i></BaseButton>
        <BaseButton v-if="fullscreenAvailable !== false" variant="icon" data-help-anchor="fullscreen" :title="isFullscreen ? t('play.exitFullscreen') : t('play.fullscreen')" :aria-label="isFullscreen ? t('play.exitFullscreen') : t('play.fullscreen')" @click="emit('toggleFullscreen')">
          <i :class="isFullscreen ? 'fas fa-compress' : 'fas fa-expand'"></i>
        </BaseButton>
      </div>
    </div>
  </header>
</template>

<style scoped>
.play-top-bar {
  min-height: 48px;
  min-width: 0;
  max-width: 100%;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  background: var(--color-bg-tertiary);
  border-bottom: 1px solid var(--color-border-default);
  overflow-x: auto;
  scrollbar-width: none;
}

.play-top-bar::-webkit-scrollbar {
  display: none;
}

.top-main-row {
  display: grid;
  grid-template-columns: auto 1fr auto;
  gap: 0.75rem;
  align-items: center;
  min-width: 0;
}

.left-controls,
.center-controls,
.right-controls {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}

.center-controls {
  justify-content: center;
}

.playback-dock-group {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}

.playback-dock-group:empty {
  display: none;
}

.undock-handle {
  width: 20px;
  height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  cursor: grab;
  touch-action: none;
  transition: background-color 0.15s ease;
}

.undock-handle:hover {
  background: var(--color-bg-subtle);
}

.undock-handle:active {
  cursor: grabbing;
}

.undock-grip-dots {
  display: grid;
  grid-template-columns: repeat(2, 3px);
  grid-auto-rows: 3px;
  gap: 3px;
}

.undock-grip-dots i {
  display: block;
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--color-text-secondary);
  opacity: 0.72;
  transition: opacity 0.15s ease;
}

.undock-handle:hover .undock-grip-dots i {
  opacity: 1;
}

.dock-drop-zone {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.45rem;
  min-width: 220px;
  max-width: 440px;
  width: 100%;
  height: 36px;
  padding: 0 0.85rem;
  border-radius: 8px;
  border: 1.5px dashed var(--color-border-strong);
  background: var(--color-bg-subtle);
  color: var(--color-text-secondary);
  font-size: 0.78rem;
  font-weight: 600;
  white-space: nowrap;
  pointer-events: none;
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease,
    color 0.16s ease,
    box-shadow 0.16s ease,
    transform 0.16s ease;
}

.dock-drop-zone.active {
  border-style: solid;
  border-color: var(--color-accent-blue);
  background: color-mix(in srgb, var(--color-accent-blue) 20%, transparent);
  color: var(--color-text-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-accent-blue) 22%, transparent), inset 0 0 12px color-mix(in srgb, var(--color-accent-blue) 12%, transparent);
  transform: scale(1.02);
}

.tempo-control {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}

.left-controls .base-btn {
  height: 36px;
}

.octave-display {
  border: 1px solid transparent;
  font: inherit;
  cursor: default;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.octave-display.is-shifted {
  border-color: color-mix(in srgb, var(--color-accent-amber) 65%, transparent);
  background: color-mix(in srgb, var(--color-accent-amber) 16%, transparent);
  cursor: pointer;
}

.octave-display.is-shifted:hover {
  border-color: var(--color-accent-amber);
  background: color-mix(in srgb, var(--color-accent-amber) 24%, transparent);
}

.octave-display.is-shifted .tempo-percent {
  color: var(--color-accent-amber);
}

.tempo-display {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-width: 4.5rem;
  height: 36px;
  padding: 0 0.6rem;
  border-radius: 4px;
  background: var(--color-bg-subtle);
  line-height: 1.2;
}

.tempo-percent {
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--color-text-primary);
}

.tempo-bpm {
  font-size: 0.7rem;
  color: var(--color-text-secondary);
  margin-top: 0.05rem;
}

@media (max-width: 1680px) {
  .top-main-row {
    gap: 0.45rem;
  }

  .left-controls,
  .center-controls,
  .right-controls,
  .playback-dock-group {
    gap: 0.35rem;
  }
}

@media (max-width: 900px) {
  .top-main-row {
    grid-template-columns: 1fr;
    gap: 0.5rem;
  }

  .left-controls,
  .right-controls {
    justify-content: center;
  }

  .center-controls:empty {
    display: none;
  }
}
</style>

