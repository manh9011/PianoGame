<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useConfirmDialog } from '../composables/useConfirmDialog'
import { usePlayerStore } from '../stores/playerStore'
import { useLibraryStore } from '../stores/libraryStore'
import { useProfileStore } from '../stores/profileStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useThemeStore } from '../stores/themeStore'
import { useToastStore } from '../stores/toastStore'
import { useBookStore } from '../stores/bookStore'
import { bindMultipleInputs, requestMidiAccess } from '../modules/midi/webMidi'
import { bindMicrophoneInput } from '../modules/audio/micMidiInput'
import { MICROPHONE_DEVICE_ID, scaleVelocity } from '../modules/settings/musicDevices'
import { formatMidiPianoShortcutLabel, createMidiPianoGestureTracker } from '../modules/midi/midiPianoShortcuts'
import { isShortcutsPaused } from '../composables/useShortcuts'
import { isPlayableNote } from '../modules/game/hitDetection'
import { getBackgroundTrackIds, type NoteCustomRole } from '../modules/game/trackProperties'
import { splitHandsByC4, splitHandsSmart } from '../modules/game/customHandSplit'
import { getKeyboardRange, getKeyboardViewport } from '../modules/render/keyboardRange'
import { WHITE_KEY_COUNT } from '../modules/render/pianoGeometry'
import { isOverDockTarget, type RectLike } from '../modules/render/floatingControllerPosition'
import type { HandSelection, PlayMode, SessionNote } from '../modules/game/playSession'
import PlayTopBar from '../components/player/PlayTopBar.vue'
import CustomHandEditorBar from '../components/player/CustomHandEditorBar.vue'
import FloatingPlaybackController from '../components/player/FloatingPlaybackController.vue'
import TrackProgressBar from '../components/player/TrackProgressBar.vue'
import SheetMusicPanel from '../components/player/SheetMusicPanel.vue'
import PianoRoll from '../components/player/PianoRoll.vue'
import PlayStageBackground from '../components/player/PlayStageBackground.vue'
import ThemeStudioPanel from '../components/theme/ThemeStudioPanel.vue'
import PedalIndicator from '../components/player/PedalIndicator.vue'
import PianoKeyboard from '../components/player/PianoKeyboard.vue'
import ScorePanel from '../components/player/ScorePanel.vue'
import PerformanceOverlay from '../components/player/PerformanceOverlay.vue'
import GameplayFeedbackOverlay, { type GameplayFeedbackNotice } from '../components/player/GameplayFeedbackOverlay.vue'
import SongTitleIntroOverlay from '../components/player/SongTitleIntroOverlay.vue'
import HelpOverlay from '../components/player/HelpOverlay.vue'
import MetronomeDialog from '../components/player/dialogs/MetronomeDialog.vue'
import KeyboardRangeDialog from '../components/player/dialogs/KeyboardRangeDialog.vue'
import LabelsDialog from '../components/player/dialogs/LabelsDialog.vue'
import BookmarksDialog from '../components/player/dialogs/BookmarksDialog.vue'
import LoopPerformanceOverlay from '../components/player/LoopPerformanceOverlay.vue'
import KaraokeSubtitle from '../components/player/KaraokeSubtitle.vue'
import SettingsDialog from '../components/player/dialogs/SettingsDialog.vue'
import SheetMusicDialog from '../components/player/dialogs/SheetMusicDialog.vue'
import SoundFontDialog from '../components/player/dialogs/SoundFontDialog.vue'
import TrackConfigDialog from '../components/player/dialogs/TrackConfigDialog.vue'
import FingerDialog from '../components/player/dialogs/FingerDialog.vue'
import FingerPickerDialog from '../components/player/dialogs/FingerPickerDialog.vue'
import Hand3dDialog from '../components/player/dialogs/Hand3dDialog.vue'

const Hand3dOverlay = defineAsyncComponent(() => import('../components/player/Hand3dOverlay.vue'))
import { freezePlaybackProfiler, resumePlaybackProfiler, setPlaybackProfilerMode, type PlaybackProfilerSnapshot } from '../modules/perf/playbackProfiler'
import type { HandSizePreset } from '../modules/fingering/fingeringTypes'
import {
  buildFingeringBackupFileName,
  checkBackupSongMatch,
  createFingeringBackup,
  FingeringBackupError,
  matchBackupAssignmentsToNotes,
  parseFingeringBackup,
  serializeFingeringBackup,
} from '../modules/fingering/fingeringBackup'

import { useShortcuts } from '../composables/useShortcuts'

const WHITE_KEY_ASPECT_RATIO = 150 / 23.5  // 6.383
const BLACK_KEY_HEIGHT_RATIO = 95 / 150    // 0.633

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const player = usePlayerStore()
const library = useLibraryStore()
const profiles = useProfileStore()
const settings = useSettingsStore()
const themeStore = useThemeStore()
const toast = useToastStore()
const bookStore = useBookStore()
const { confirm } = useConfirmDialog()
let saved = false
let unbindMidi: (() => void) | undefined
let unbindMic: (() => void) | undefined
let disposed = false

const playLayoutRef = ref<HTMLElement>()
const keyboardShellRef = ref<HTMLElement | null>(null)
const topBarRef = ref<InstanceType<typeof PlayTopBar> | null>(null)
const floatingControllerRef = ref<InstanceType<typeof FloatingPlaybackController> | null>(null)
const floatingDragActive = ref(false)
const floatingDockHover = ref(false)
const externalFloatingDragPoint = ref<{ x: number; y: number } | null>(null)
const keyboardHeight = ref(150)
const blackKeyHeight = ref(95)

const showMetronomeDialog = ref(false)
const showTrackConfigDialog = ref(false)
const showKeyboardRangeDialog = ref(false)
const showLabelsDialog = ref(false)
const showBookmarksDialog = ref(false)
const showLoopControl = ref(false)
const showFingerDialog = ref(false)
const showSettingsDialog = ref(false)
const showSheetMusicDialog = ref(false)
const showSoundFontDialog = ref(false)
const showHand3dDialog = ref(false)
const showThemeDrawer = ref(false)
const themeDrawerDimmed = ref(false)
const customHandTrackId = ref<number | null>(null)
const customHandTool = ref<NoteCustomRole | 'reset'>('left')
const customHandDraft = ref<Record<string, NoteCustomRole>>({})
const customHandAutoSplitting = ref(false)
const customHandDirty = ref(false)
const customHandReturnToTrackSettings = ref(false)

const customHandTrackNotes = computed(() => {
  if (customHandTrackId.value === null || !player.session) return []
  return player.session.notes.filter(note => note.trackId === customHandTrackId.value)
})

const customHandCounts = computed(() => {
  let left = 0
  let right = 0
  let background = 0
  for (const note of customHandTrackNotes.value) {
    const override = customHandDraft.value[note.id]
    const role = override === 'left' || override === 'right' || override === 'background'
      ? override
      : (note.defaultHand === 'left' || note.defaultHand === 'right' ? note.defaultHand : (note.noteId < 60 ? 'left' : 'right'))
    if (role === 'left') left += 1
    else if (role === 'right') right += 1
    else background += 1
  }
  return { left, right, background }
})

const customHandEditConfig = computed(() => {
  if (customHandTrackId.value === null) return null
  return {
    trackId: customHandTrackId.value,
    activeTool: customHandTool.value,
    overrides: customHandDraft.value,
  }
})

function enterCustomHandEdit(trackId: number, returnToTrackSettings = false) {
  const session = player.session
  if (!session) return
  const track = session.tracks.find(item => item.trackId === trackId)
  if (!track) return
  closeAllDialogs()
  if (player.playbackRunning) player.stopPlayback()
  const draft: Record<string, NoteCustomRole> = {}
  if (track.customNoteHands) {
    for (const [noteId, role] of Object.entries(track.customNoteHands)) {
      if (role === 'left' || role === 'right' || role === 'background') draft[noteId] = role
    }
  } else if (track.role === 'left' || track.role === 'right') {
    for (const note of session.notes) {
      if (note.trackId === trackId) draft[note.id] = track.role
    }
  }
  customHandTrackId.value = trackId
  customHandTool.value = 'left'
  customHandDraft.value = draft
  customHandDirty.value = false
  customHandReturnToTrackSettings.value = returnToTrackSettings
  player.previewTrackCustomHands(trackId, draft)
  if (session.currentUs < 0) {
    const trackNotes = session.notes.filter(note => note.trackId === trackId)
    if (trackNotes.length) {
      player.seekToUs(Math.max(0, Math.min(...trackNotes.map(note => note.start))))
    }
  }
}

function applyCustomHandNote(noteId: string, role: NoteCustomRole | 'reset') {
  if (customHandTrackId.value === null) return
  const next = { ...customHandDraft.value }
  if (role === 'reset') {
    if (!(noteId in next)) return
    delete next[noteId]
  } else {
    if (next[noteId] === role) return
    next[noteId] = role
  }
  customHandDraft.value = next
  customHandDirty.value = true
  player.previewTrackCustomHands(customHandTrackId.value, next)
}

function applyCustomHandBatch(noteIds: string[], role: NoteCustomRole | 'reset') {
  if (customHandTrackId.value === null || !noteIds.length) return
  let changed = false
  const next = { ...customHandDraft.value }
  for (const noteId of noteIds) {
    if (role === 'reset') {
      if (noteId in next) {
        delete next[noteId]
        changed = true
      }
    } else if (next[noteId] !== role) {
      next[noteId] = role
      changed = true
    }
  }
  if (!changed) return
  customHandDraft.value = next
  customHandDirty.value = true
  player.previewTrackCustomHands(customHandTrackId.value, next)
}

async function runCustomHandAutoSplit(kind: 'c4' | 'smart') {
  const trackId = customHandTrackId.value
  const notes = customHandTrackNotes.value
  if (trackId === null || !notes.length) return
  customHandAutoSplitting.value = true
  try {
    await nextTick()
    const input = notes.map(n => ({
      id: n.id,
      noteId: n.noteId,
      start: n.start,
      end: n.end,
      velocity: n.velocity,
    }))
    const controlChanges = player.session?.controlChanges ?? []
    const options = { handSize: fingerHandSize.value }
    const result = kind === 'c4'
      ? splitHandsByC4(input, controlChanges, options)
      : splitHandsSmart(input, controlChanges, options)
    customHandDraft.value = { ...result.assignments }
    customHandDirty.value = true
    player.previewTrackCustomHands(trackId, customHandDraft.value)
  } finally {
    customHandAutoSplitting.value = false
  }
}

function resetCustomHandDraft() {
  if (customHandTrackId.value === null) return
  customHandDraft.value = {}
  customHandDirty.value = true
  player.previewTrackCustomHands(customHandTrackId.value, {})
}

function saveCustomHandEdit() {
  const trackId = customHandTrackId.value
  if (trackId === null) return
  player.setTrackCustomHands(trackId, { ...customHandDraft.value })
  const returnBack = customHandReturnToTrackSettings.value
  customHandTrackId.value = null
  customHandDraft.value = {}
  customHandDirty.value = false
  customHandReturnToTrackSettings.value = false
  if (returnBack) {
    const hash = player.song?.playbackHash ?? player.song?.hash
    router.push(hash ? `/track-settings/${hash}` : '/library')
  }
}

function cancelCustomHandEdit() {
  const trackId = customHandTrackId.value
  if (trackId !== null) {
    player.restoreTrackCustomHandsPreview(trackId)
  }
  const returnBack = customHandReturnToTrackSettings.value
  customHandTrackId.value = null
  customHandDraft.value = {}
  customHandDirty.value = false
  customHandReturnToTrackSettings.value = false
  if (returnBack) {
    const hash = player.song?.playbackHash ?? player.song?.hash
    router.push(hash ? `/track-settings/${hash}` : '/library')
  }
}
const showFingerPicker = ref(false)
const selectedFingerNote = ref<SessionNote | null>(null)
const hoveredFingerNote = ref<SessionNote | null>(null)
const isFingerHintEditingActive = computed(() => showFingerPicker.value || showFingerDialog.value)
const fingerPickerStyle = ref({ top: '0px', left: '0px' })
const fingerPickerArrowStyle = ref({ left: '50%' })
const fingerHandSize = ref<HandSizePreset>('M')
const showHelpOverlay = ref(false)
const showPerformanceDetail = ref(false)
const frozenPerformanceSnapshot = ref<PlaybackProfilerSnapshot | null>(null)
const isFullscreen = ref(false)
const fullscreenAvailable = ref(!(navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches))
const wasPlayingBeforeDialog = ref(false)
const sheetReady = ref(!settings.showSheetMusic)
const shouldStartAfterSheetReady = ref(false)
const wasPlayingBeforeSheetLoad = ref(false)
const songTitleIntroStarted = ref(false)
const shortcutNotice = ref<GameplayFeedbackNotice | null>(null)
let shortcutNoticeSeq = 0

function triggerOctaveShiftShortcut(delta: number) {
  settings.setOctaveShift(settings.octaveShift + delta)
  const current = settings.octaveShift
  const formatted = current > 0 ? `+${current}` : `${current}`
  shortcutNoticeSeq += 1
  shortcutNotice.value = {
    sequence: shortcutNoticeSeq,
    title: t('settings.inputOctaveShift'),
    detail: formatted,
    tone: current === 0 ? 'neutral' : 'shifted',
  }
}
const pendingSuggestionCount = computed(() => Object.keys(player.pendingFingeringSuggestions).length)
const selectedSuggestedFinger = computed(() => {
  const id = selectedFingerNote.value?.id
  return id ? (player.pendingFingeringSuggestions[id]?.finger ?? null) : null
})
const hasAnyAssignedFinger = computed(() => {
  const session = player.session
  void session?.fingeringVersion
  if (!session) return false
  const backgroundTrackIds = getBackgroundTrackIds(session.tracks)
  return session.notes.some(note => !backgroundTrackIds.has(note.trackId) && note.finger && (note.hand === 'left' || note.hand === 'right'))
})
const leadInUs = computed(() => (player.session?.leadInDuration ?? settings.leadInDuration) * 1_000_000)
if (window.location.search.includes('perf=1') || window.location.hash.includes('perf=1')) {
  settings.patchSettings({ advancedEnableDebugOverlay: true })
}

const hasBlockingOverlay = computed(() =>
  showMetronomeDialog.value ||
  showTrackConfigDialog.value ||
  showKeyboardRangeDialog.value ||
  showLabelsDialog.value ||
  showBookmarksDialog.value ||
  showLoopControl.value ||
  showFingerDialog.value ||
  showFingerPicker.value ||
  showSettingsDialog.value ||
  showSheetMusicDialog.value ||
  showHelpOverlay.value ||
  showPerformanceDetail.value
)
const isSheetOnly = computed(() => settings.showSheetMusic && (settings.sheetMusicOnly || !settings.showFallingNotes))
const effectiveSheetOnly = computed(() => isSheetOnly.value && !showFingerDialog.value)
const showSheetPanel = computed(() => settings.showSheetMusic && !showFingerDialog.value)
const showKeyboard = computed(() => !(effectiveSheetOnly.value && settings.hideKeyboardInSheetOnly))
const showHand3dOverlay = computed(() => settings.show3dHands && showKeyboard.value)
const baseHandApronHeight = computed(() => Math.round(Math.min(156, Math.max(88, keyboardHeight.value * 0.74))))
const handApronHeight = computed(() =>
  showHand3dOverlay.value ? Math.round(baseHandApronHeight.value * (settings.hand3dApronScale / 100)) : 0,
)
const showHandApron = computed(() => showHand3dOverlay.value && handApronHeight.value > 0)
const showFloatingController = computed(() => settings.floatingPlaybackController && !showHelpOverlay.value)
const playbackBlocked = computed(() => (settings.showSheetMusic && !sheetReady.value) || player.interactionLocked)
const performanceMode = computed(() => settings.advancedEnableDebugOverlay)
const showPerformanceOverlay = computed(() => performanceMode.value)
const showPerformanceDetails = computed(() => performanceMode.value)

// Popover positions
const metronomePopupStyle = ref({ top: '0px', left: '0px' })
const metronomeArrowStyle = ref<{ top: string; left?: string; right?: string }>({ top: '0px', right: '-7px' })
const metronomeArrowPlacement = ref<'left' | 'right'>('right')

const trackConfigPopupStyle = ref({ top: '0px', left: '0px' })
const trackConfigArrowStyle = ref<{ top: string; left?: string; right?: string }>({ top: '0px', right: '-7px' })
const trackConfigArrowPlacement = ref<'left' | 'right'>('right')

const keyboardRangePopupStyle = ref({ top: '0px', left: '0px' })
const keyboardRangeArrowStyle = ref<{ top: string; left?: string; right?: string }>({ top: '0px', right: '-7px' })
const keyboardRangeArrowPlacement = ref<'left' | 'right'>('right')

const labelsPopupStyle = ref({ top: '0px', left: '0px' })
const labelsArrowStyle = ref<{ top: string; left?: string; right?: string }>({ top: '0px', right: '-7px' })
const labelsArrowPlacement = ref<'left' | 'right'>('right')

const settingsPopupStyle = ref({ top: '0px', left: '0px' })
const settingsArrowStyle = ref<{ top: string; left?: string; right?: string }>({ top: '0px', right: '-7px' })
const settingsArrowPlacement = ref<'left' | 'right'>('right')

const sheetMusicPopupStyle = ref({ top: '0px', left: '0px' })
const sheetMusicArrowStyle = ref<{ top: string; left?: string; right?: string }>({ top: '0px', right: '-7px' })
const sheetMusicArrowPlacement = ref<'left' | 'right'>('right')

const soundFontPopupStyle = ref({ top: '0px', left: '0px' })
const soundFontArrowStyle = ref<{ top: string; left?: string; right?: string }>({ top: '0px', right: '-7px' })
const soundFontArrowPlacement = ref<'left' | 'right'>('right')

const hand3dPopupStyle = ref({ top: '0px', left: '0px' })
const hand3dArrowStyle = ref<{ top: string; left?: string; right?: string }>({ top: '0px', right: '-7px' })
const hand3dArrowPlacement = ref<'left' | 'right'>('right')

function calculatePopupPosition(element: HTMLElement, popupWidth: number, popupHeight: number) {
  const rect = element.getBoundingClientRect()
  const margin = 10
  const gap = 8

  let left = rect.left - popupWidth - gap
  let top = rect.top
  let arrowOnRight = true

  if (left < margin) {
    left = rect.right + gap
    arrowOnRight = false
  }

  if (left + popupWidth > window.innerWidth - margin) {
    left = window.innerWidth - popupWidth - margin
  }

  if (top < margin) {
    top = margin
  }

  if (top + popupHeight > window.innerHeight - margin) {
    top = Math.max(margin, window.innerHeight - popupHeight - margin)
  }

  const arrowTop = Math.max(12, Math.min(popupHeight - 24, rect.top + rect.height / 2 - top - 7))

  return {
    popupStyle: { top: `${top}px`, left: `${left}px` },
    arrowStyle: arrowOnRight ? { top: `${arrowTop}px`, right: '-7px' } : { top: `${arrowTop}px`, left: '-7px' },
    arrowPlacement: arrowOnRight ? 'right' as const : 'left' as const
  }
}

let initialPinchDistance = 0
let initialPinchZoom = 0

function handleTouchStart(e: TouchEvent) {
  if (e.touches.length === 2) {
    const t1 = e.touches[0]
    const t2 = e.touches[1]
    initialPinchDistance = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY)
    initialPinchZoom = effectiveSheetOnly.value ? settings.sheetMusicZoomPercent : settings.zoomPercent
  }
}

function handleTouchMove(e: TouchEvent) {
  if (e.touches.length === 2) {
    if (e.cancelable) e.preventDefault()
    if (!initialPinchDistance) return
    const t1 = e.touches[0]
    const t2 = e.touches[1]
    const currentDistance = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY)
    const scale = currentDistance / initialPinchDistance
    if (effectiveSheetOnly.value) {
      const nextSheetZoom = Math.max(70, Math.min(220, initialPinchZoom * scale))
      settings.setSheetMusicZoomPercent(nextSheetZoom)
    } else {
      const newPercent = Math.max(50, Math.min(200, initialPinchZoom * scale))
      settings.setZoomPercent(newPercent)
    }
  }
}

function handleTouchEnd(e: TouchEvent) {
  if (e.touches.length < 2) {
    initialPinchDistance = 0
  }
}

function handleWheel(e: WheelEvent) {
  if (e.ctrlKey) {
    e.preventDefault()
    const currentZoom = settings.zoomPercent
    const scaleDelta = e.deltaY * -0.2
    let newPercent = currentZoom + scaleDelta
    newPercent = Math.max(50, Math.min(200, newPercent))
    settings.setZoomPercent(newPercent)
  }
}

function updateKeyboardHeight() {
  if (!playLayoutRef.value) return
  const containerWidth = keyboardShellRef.value?.clientWidth || playLayoutRef.value.clientWidth || playLayoutRef.value.offsetWidth
  if (containerWidth === 0) return // DOM chưa render xong
  const range = player.session?.keyboardRange ?? getKeyboardRange(settings.keyboardRangeMode, player.session?.notes ?? [], settings.customKeyboardRange)
  const visibleWhiteCount = getKeyboardViewport(range, settings.zoomKeyboardToRange).whiteKeyCount || WHITE_KEY_COUNT
  const whiteKeyWidth = containerWidth / visibleWhiteCount
  const maxKeyboardHeight = Math.max(150, Math.min(240, window.innerHeight * 0.28))
  keyboardHeight.value = Math.min(maxKeyboardHeight, whiteKeyWidth * WHITE_KEY_ASPECT_RATIO)
  blackKeyHeight.value = keyboardHeight.value * BLACK_KEY_HEIGHT_RATIO
}

let resizeObserver: ResizeObserver | null = null

function evaluateDockHover(clientX: number, clientY: number, rect: RectLike | null): boolean {
  const dockRect = topBarRef.value?.getDockRect() ?? null
  return isOverDockTarget(clientX, clientY, rect, dockRect)
}

function handleFloatingDragStart() {
  floatingDragActive.value = true
  floatingDockHover.value = false
}

function handleFloatingDragMove(payload: { clientX: number; clientY: number; rect: RectLike }) {
  floatingDockHover.value = evaluateDockHover(payload.clientX, payload.clientY, payload.rect)
}

function handleFloatingDragEnd(payload: { clientX: number; clientY: number; rect: RectLike; cancelled: boolean }) {
  const shouldDock = !payload.cancelled && (floatingDockHover.value || evaluateDockHover(payload.clientX, payload.clientY, payload.rect))
  if (shouldDock) {
    settings.setFloatingPlaybackController(false)
  }
  floatingDragActive.value = false
  floatingDockHover.value = false
}

function handleTopBarUndockStart(payload: { clientX: number; clientY: number }) {
  floatingDragActive.value = true
  externalFloatingDragPoint.value = { x: payload.clientX, y: payload.clientY }
  settings.setFloatingPlaybackController(true)
  nextTick(() => {
    floatingDockHover.value = evaluateDockHover(payload.clientX, payload.clientY, floatingControllerRef.value?.getFloatingRect() ?? null)
  })
}

function handleTopBarUndockMove(payload: { clientX: number; clientY: number }) {
  externalFloatingDragPoint.value = { x: payload.clientX, y: payload.clientY }
  nextTick(() => {
    floatingDockHover.value = evaluateDockHover(payload.clientX, payload.clientY, floatingControllerRef.value?.getFloatingRect() ?? null)
  })
}

function handleTopBarUndockEnd(payload: { clientX: number; clientY: number; cancelled: boolean }) {
  const rect = floatingControllerRef.value?.getFloatingRect() ?? null
  const shouldRedock = !payload.cancelled && (floatingDockHover.value || evaluateDockHover(payload.clientX, payload.clientY, rect))
  if (shouldRedock) {
    settings.setFloatingPlaybackController(false)
  } else {
    floatingControllerRef.value?.commitCurrentPosition()
  }
  externalFloatingDragPoint.value = null
  floatingDragActive.value = false
  floatingDockHover.value = false
}

function handleTopBarUndockClick() {
  settings.setFloatingPlaybackController(true)
}

function closeAllDialogs() {
  showMetronomeDialog.value = false
  showTrackConfigDialog.value = false
  showKeyboardRangeDialog.value = false
  showLabelsDialog.value = false
  showBookmarksDialog.value = false
  showLoopControl.value = false
  showFingerDialog.value = false
  showFingerPicker.value = false
  selectedFingerNote.value = null
  hoveredFingerNote.value = null
  showSettingsDialog.value = false
  showSheetMusicDialog.value = false
  showSoundFontDialog.value = false
  showHand3dDialog.value = false
}

function openMetronome(event?: MouseEvent) {
  if (showMetronomeDialog.value) {
    showMetronomeDialog.value = false
    return
  }
  closeAllDialogs()
  if (event) {
    const element = event.currentTarget as HTMLElement
    const { popupStyle, arrowStyle, arrowPlacement } = calculatePopupPosition(element, 320, 300)
    metronomePopupStyle.value = popupStyle
    metronomeArrowStyle.value = arrowStyle
    metronomeArrowPlacement.value = arrowPlacement
  }
  showMetronomeDialog.value = true
}

function openTrackConfig(event?: MouseEvent) {
  if (showTrackConfigDialog.value) {
    showTrackConfigDialog.value = false
    return
  }
  closeAllDialogs()
  if (event) {
    const element = event.currentTarget as HTMLElement
    const { popupStyle, arrowStyle, arrowPlacement } = calculatePopupPosition(element, 420, 480)
    trackConfigPopupStyle.value = popupStyle
    trackConfigArrowStyle.value = arrowStyle
    trackConfigArrowPlacement.value = arrowPlacement
  }
  showTrackConfigDialog.value = true
}

function openKeyboardRange(event?: MouseEvent) {
  if (showKeyboardRangeDialog.value) {
    showKeyboardRangeDialog.value = false
    return
  }
  closeAllDialogs()
  if (event) {
    const element = event.currentTarget as HTMLElement
    const { popupStyle, arrowStyle, arrowPlacement } = calculatePopupPosition(element, 360, 540)
    keyboardRangePopupStyle.value = popupStyle
    keyboardRangeArrowStyle.value = arrowStyle
    keyboardRangeArrowPlacement.value = arrowPlacement
  }
  showKeyboardRangeDialog.value = true
}

function openLabels(event?: MouseEvent) {
  if (showLabelsDialog.value) {
    showLabelsDialog.value = false
    return
  }
  closeAllDialogs()
  if (event) {
    const element = event.currentTarget as HTMLElement
    const { popupStyle, arrowStyle, arrowPlacement } = calculatePopupPosition(element, 430, 580)
    labelsPopupStyle.value = popupStyle
    labelsArrowStyle.value = arrowStyle
    labelsArrowPlacement.value = arrowPlacement
  }
  showLabelsDialog.value = true
}

function openBookmarks() {
  if (showBookmarksDialog.value) {
    showBookmarksDialog.value = false
    return
  }
  closeAllDialogs()
  showBookmarksDialog.value = true
}

function openLoop() {
  if (showLoopControl.value) {
    showLoopControl.value = false
    return
  }
  closeAllDialogs()
  player.ensureLoopRegion()
  showLoopControl.value = true
}

function openFinger() {
  if (showFingerDialog.value) {
    showFingerDialog.value = false
    showFingerPicker.value = false
    selectedFingerNote.value = null
    hoveredFingerNote.value = null
    return
  }
  closeAllDialogs()
  showFingerDialog.value = true
}

function openFingerForNote(note: SessionNote, anchor: { x: number; y: number; width: number; height: number }) {
  selectedFingerNote.value = note
  showFingerPicker.value = true
  const dialogWidth = 256
  const dialogHeight = 104
  const margin = 10
  const gap = 10
  const anchorCenterX = anchor.x + anchor.width / 2
  let left = anchorCenterX - dialogWidth / 2
  let top = anchor.y + anchor.height + gap
  if (left < margin) left = margin
  if (left + dialogWidth > window.innerWidth - margin) left = window.innerWidth - margin - dialogWidth
  if (top + dialogHeight > window.innerHeight - margin) top = Math.max(margin, anchor.y - dialogHeight - gap)
  const arrowLeft = Math.max(14, Math.min(dialogWidth - 14, anchorCenterX - left))
  fingerPickerStyle.value = { top: `${top}px`, left: `${left}px` }
  fingerPickerArrowStyle.value = { left: `${arrowLeft - 7}px` }
}

function closeFingerPicker() {
  showFingerPicker.value = false
  if (!showFingerDialog.value) {
    selectedFingerNote.value = null
  }
}

function changeSelectedNoteHand(hand: 'left' | 'right') {
  if (!selectedFingerNote.value) return
  player.setNoteHand(selectedFingerNote.value.id, hand)
  const updated = player.session?.notes.find(n => n.id === selectedFingerNote.value?.id)
  selectedFingerNote.value = updated ? { ...updated } : { ...selectedFingerNote.value, hand, handOverride: true }
}

function ensureFingerHintsVisible() {
  if (!settings.showFingerHints && !(settings.showNoteLabels && settings.noteLabelMode === 'finger-hint')) {
    settings.setShowFingerHints(true)
  }
}

function assignSelectedFinger(hand: 'left' | 'right', finger: number) {
  if (!selectedFingerNote.value) return
  ensureFingerHintsVisible()
  player.setNoteFinger(selectedFingerNote.value.id, finger, hand)
  const updated = player.session?.notes.find(n => n.id === selectedFingerNote.value?.id)
  selectedFingerNote.value = updated ? { ...updated } : { ...selectedFingerNote.value, hand, finger, fingerSource: 'manual' }
}

function getActiveFingerShortcutNote(): SessionNote | null {
  if (showFingerPicker.value && selectedFingerNote.value) {
    return player.session?.notes.find(n => n.id === selectedFingerNote.value?.id) ?? selectedFingerNote.value
  }
  if (showFingerDialog.value) {
    const candidate = hoveredFingerNote.value ?? selectedFingerNote.value
    if (!candidate) return null
    return player.session?.notes.find(n => n.id === candidate.id) ?? candidate
  }
  return null
}

function toggleFingerFromShortcut(hand: 'left' | 'right', finger: number) {
  const target = getActiveFingerShortcutNote()
  if (!target) return
  if (target.finger === finger && target.hand === hand) {
    player.setNoteFinger(target.id, null)
    if (selectedFingerNote.value?.id === target.id) {
      selectedFingerNote.value = { ...target, finger: null, fingerSource: undefined }
    }
  } else {
    ensureFingerHintsVisible()
    player.setNoteFinger(target.id, finger, hand)
    if (selectedFingerNote.value?.id === target.id) {
      const updated = player.session?.notes.find(n => n.id === target.id)
      selectedFingerNote.value = updated ? { ...updated } : { ...target, hand, finger, fingerSource: 'manual' }
    }
  }
  if (showFingerPicker.value) {
    closeFingerPicker()
  }
}

function removeFingerFromShortcut() {
  const target = getActiveFingerShortcutNote()
  if (!target) return
  player.setNoteFinger(target.id, null)
  if (selectedFingerNote.value?.id === target.id) {
    selectedFingerNote.value = { ...target, finger: null, fingerSource: undefined }
  }
  if (showFingerPicker.value) {
    closeFingerPicker()
  }
}

async function suggestFingersPreview() {
  toast.showLoading(t('fingerDialog.autoAssignLoading'))
  try {
    const count = await player.suggestFingers(fingerHandSize.value, settings.fingeringOverflowVoiceMode)
    if (player.fingeringError) {
      toast.showError(t('fingerDialog.autoAssignError', { message: player.fingeringError }))
      return
    }
    if (!count) {
      toast.showSuccess(t('fingerDialog.suggestEmpty'))
      return
    }
    toast.showSuccess(t('fingerDialog.suggestPreviewCount', { count }))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    toast.showError(t('fingerDialog.autoAssignError', { message }))
  }
}

function acceptSuggestedFingers() {
  const count = player.acceptSuggestedFingers()
  if (count > 0) {
    toast.showSuccess(t('fingerDialog.autoAssignSuccess'))
  }
}

function dismissSuggestedFingers() {
  player.dismissSuggestedFingers()
}

function clearSelectedFinger() {
  if (!selectedFingerNote.value) return
  player.setNoteFinger(selectedFingerNote.value.id, null)
  selectedFingerNote.value = { ...selectedFingerNote.value, finger: null, fingerSource: undefined }
}

async function autoAssignFingers() {
  toast.showLoading(t('fingerDialog.autoAssignLoading'))
  try {
    await player.autoAssignFingers(fingerHandSize.value, settings.fingeringOverflowVoiceMode)
    if (player.fingeringError) {
      toast.showError(t('fingerDialog.autoAssignError', { message: player.fingeringError }))
      return
    }
    toast.showSuccess(t('fingerDialog.autoAssignSuccess'))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    toast.showError(t('fingerDialog.autoAssignError', { message }))
  }
}

async function clearAllFingers() {
  if (settings.advancedConfirmBeforeDestructiveAction) {
    const confirmed = await confirm({
      message: t('fingerDialog.clearAllConfirm'),
      confirmLabel: t('common.clear'),
      cancelLabel: t('common.cancel'),
      tone: 'danger',
    })
    if (!confirmed) return
  }
  player.clearAllFingers()
  if (selectedFingerNote.value) {
    selectedFingerNote.value = { ...selectedFingerNote.value, finger: null, fingerSource: undefined, fingerCost: undefined }
  }
  toast.showSuccess(t('fingerDialog.clearAllSuccess'))
}

function exportFingers() {
  const session = player.session
  const song = player.song
  if (!session || !song) return
  const backgroundTrackIds = getBackgroundTrackIds(session.tracks)
  const backup = createFingeringBackup(song, session.notes.filter(note => !backgroundTrackIds.has(note.trackId)), fingerHandSize.value)
  if (!backup.assignments.length) {
    toast.showError(t('fingerDialog.exportEmpty'))
    return
  }
  const content = serializeFingeringBackup(backup)
  const blob = new Blob([content], { type: 'application/json' })
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  link.href = url
  link.download = buildFingeringBackupFileName(song.title)
  link.click()
  URL.revokeObjectURL(url)
  toast.showSuccess(t('fingerDialog.exportSuccess', { count: backup.assignments.length }))
}

async function importFingersFile(file: File) {
  const session = player.session
  const song = player.song
  if (!session || !song) return
  try {
    const rawText = await file.text()
    const backup = parseFingeringBackup(rawText)
    const matchKind = checkBackupSongMatch(backup, song)
    if (matchKind === 'mismatch') {
      const confirmed = await confirm({
        message: t('fingerDialog.importMismatchConfirm', { songTitle: backup.songTitle }),
        confirmLabel: t('common.continue'),
        cancelLabel: t('common.cancel'),
      })
      if (!confirmed) return
    }

    const result = matchBackupAssignmentsToNotes(backup, session.notes)
    if (!result.matched.length) {
      toast.showError(t('fingerDialog.importNoMatch'))
      return
    }

    const nextHandSize = backup.handSize ?? fingerHandSize.value
    if (backup.handSize) fingerHandSize.value = backup.handSize
    player.applyImportedFingering(result.matched, nextHandSize)
    if (selectedFingerNote.value) {
      const updated = player.session?.notes.find(n => n.id === selectedFingerNote.value?.id) ?? null
      selectedFingerNote.value = updated
    }
    toast.showSuccess(t('fingerDialog.importSuccess', { matched: result.matched.length, total: backup.assignments.length }))
  } catch (error) {
    if (error instanceof FingeringBackupError && error.code === 'EMPTY_ASSIGNMENTS') {
      toast.showError(t('fingerDialog.exportEmpty'))
      return
    }
    toast.showError(t('fingerDialog.importInvalidFile'))
  }
}

function openSettings(event?: MouseEvent) {
  if (showSettingsDialog.value) {
    showSettingsDialog.value = false
    return
  }
  closeAllDialogs()
  if (event) {
    const element = event.currentTarget as HTMLElement
    const { popupStyle, arrowStyle, arrowPlacement } = calculatePopupPosition(element, 280, 300)
    settingsPopupStyle.value = popupStyle
    settingsArrowStyle.value = arrowStyle
    settingsArrowPlacement.value = arrowPlacement
  }
  showSettingsDialog.value = true
}

function openSheetMusic(event?: MouseEvent) {
  if (showSheetMusicDialog.value) {
    showSheetMusicDialog.value = false
    return
  }
  closeAllDialogs()
  if (event) {
    const element = event.currentTarget as HTMLElement
    const { popupStyle, arrowStyle, arrowPlacement } = calculatePopupPosition(element, 320, 420)
    sheetMusicPopupStyle.value = popupStyle
    sheetMusicArrowStyle.value = arrowStyle
    sheetMusicArrowPlacement.value = arrowPlacement
  }
  showSheetMusicDialog.value = true
}

function openSoundFont(event?: MouseEvent) {
  if (showSoundFontDialog.value) {
    showSoundFontDialog.value = false
    return
  }
  closeAllDialogs()
  if (event) {
    const element = event.currentTarget as HTMLElement
    const { popupStyle, arrowStyle, arrowPlacement } = calculatePopupPosition(element, 360, 580)
    soundFontPopupStyle.value = popupStyle
    soundFontArrowStyle.value = arrowStyle
    soundFontArrowPlacement.value = arrowPlacement
  }
  showSoundFontDialog.value = true
}

function openHand3d(event?: MouseEvent) {
  if (showHand3dDialog.value) {
    showHand3dDialog.value = false
    return
  }
  closeAllDialogs()
  if (event) {
    const element = event.currentTarget as HTMLElement
    const { popupStyle, arrowStyle, arrowPlacement } = calculatePopupPosition(element, 340, 580)
    hand3dPopupStyle.value = popupStyle
    hand3dArrowStyle.value = arrowStyle
    hand3dArrowPlacement.value = arrowPlacement
  }
  showHand3dDialog.value = true
}

function toggleBenchmark() {
  settings.patchSettings({ advancedEnableDebugOverlay: !settings.advancedEnableDebugOverlay })
}

function togglePerformanceAutoPlay() {
  player.setPerformanceAutoPlay(!player.performanceAutoPlay)
}

function stopPlayback() {
  player.stopPlayback()
}

function openPerformanceDetail() {
  frozenPerformanceSnapshot.value = freezePlaybackProfiler()
  showPerformanceDetail.value = true
}

function closePerformanceDetail() {
  showPerformanceDetail.value = false
  frozenPerformanceSnapshot.value = null
  resumePlaybackProfiler()
}

function toggleHelpOverlay() {
  showHelpOverlay.value = !showHelpOverlay.value
}

function toggleFullscreen() {
  if (!fullscreenAvailable.value) return
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(err => {
      console.error(`Lỗi khi bật fullscreen: ${err.message}`)
    })
  } else {
    document.exitFullscreen()
  }
}

function isBrowserFullscreen() {
  return Math.abs(window.innerWidth - screen.width) <= 1 && Math.abs(window.innerHeight - screen.height) <= 1
}

function updateFullscreenState() {
  isFullscreen.value = !!document.fullscreenElement || isBrowserFullscreen()
}

function startWhenSheetIsReady() {
  if (settings.showSheetMusic && !sheetReady.value) {
    shouldStartAfterSheetReady.value = true
    return
  }
  shouldStartAfterSheetReady.value = false
  songTitleIntroStarted.value = true
  player.start()
}

function handleSheetReady(renderedHash?: string) {
  const expectedHash = String(route.params.hash ?? '')
  if (renderedHash && expectedHash && renderedHash !== expectedHash) return
  sheetReady.value = true
  if (shouldStartAfterSheetReady.value) {
    shouldStartAfterSheetReady.value = false
    if (hasBlockingOverlay.value) {
      wasPlayingBeforeDialog.value = true
      return
    }
    songTitleIntroStarted.value = true
    player.start()
  }
}

const midiShortcutControls = useShortcuts({
  // Play Controls
  showGameHelp: toggleHelpOverlay,
  pauseResume: () => {
    if (playbackBlocked.value) return
    if (player.playbackRunning) player.stopPlayback()
    else player.start()
  },
  toggleBookmarkEditingMode: openBookmarks,
  toggleLoopEditingMode: openLoop,
  toggleFingerHintEditingMode: openFinger,
  shiftInputOctaveUp: () => triggerOctaveShiftShortcut(1),
  shiftInputOctaveDown: () => triggerOctaveShiftShortcut(-1),
  toggleSheetMusic: () => settings.patchSettings({ showSheetMusic: !settings.showSheetMusic }),
  adjustSheetMusicSize: () => {
    const steps = [100, 130, 160, 200]
    const current = settings.sheetMusicZoomPercent
    const next = steps.find(step => step > current + 5) ?? steps[0]
    settings.setSheetMusicZoomPercent(next)
  },
  toggleFallingNotes: () => settings.patchSettings({ showFallingNotes: !settings.showFallingNotes }),
  
  // Song Navigation
  speedUp: () => {
    if (!player.session?.modeConfig.speedChangeAllowed) return
    const newSpeed = Math.min(400, (player.session?.speed ?? 100) + 10)
    player.setSpeed(newSpeed)
  },
  speedDown: () => {
    if (!player.session?.modeConfig.speedChangeAllowed) return
    const newSpeed = Math.max(10, (player.session?.speed ?? 100) - 10)
    player.setSpeed(newSpeed)
  },
  speedUpSmallStep: () => {
    if (!player.session?.modeConfig.speedChangeAllowed) return
    const newSpeed = Math.min(400, (player.session?.speed ?? 100) + 1)
    player.setSpeed(newSpeed)
  },
  speedDownSmallStep: () => {
    if (!player.session?.modeConfig.speedChangeAllowed) return
    const newSpeed = Math.max(10, (player.session?.speed ?? 100) - 1)
    player.setSpeed(newSpeed)
  },
  stepBackward: () => {
    if (!playbackBlocked.value && player.canSeek && player.session) {
      player.seekToUs(player.session.currentUs - 2_000_000)
    }
  },
  stepForward: () => {
    if (!playbackBlocked.value && player.canSeek && player.session) {
      player.seekToUs(player.session.currentUs + 2_000_000)
    }
  },
  stretchFallingNoteDisplay: () => {
    const newPercent = Math.min(200, settings.zoomPercent + 10)
    settings.setZoomPercent(newPercent)
  },
  compressFallingNoteDisplay: () => {
    const newPercent = Math.max(50, settings.zoomPercent - 10)
    settings.setZoomPercent(newPercent)
  },

  // Bookmarks
  previousBookmark: () => {
    if (!playbackBlocked.value && player.canSeek) player.seekToPreviousBookmark()
  },
  nextBookmark: () => {
    if (!playbackBlocked.value && player.canSeek) player.seekToNextBookmark()
  },
  toggleBookmarkCurrentPosition: () => {
    if (player.session && player.canSeek) {
      const pos = player.session.currentUs
      // Toggle bookmark logic
      const existing = player.session.userBookmarks?.find(b => Math.abs(b.timeUs - pos) < 10000)
      if (existing) player.removeUserBookmark(existing.id)
      else player.addUserBookmark(pos, `Bookmark ${player.session.userBookmarks?.length ? player.session.userBookmarks.length + 1 : 1}`)
    }
  },

  // Loops
  toggleLoop: () => {
    if (player.loopRegionConfigured) player.clearLoopRegion()
    else player.ensureLoopRegion()
  },

  // Finger Hints
  toggleLeftFinger1: () => toggleFingerFromShortcut('left', 1),
  toggleLeftFinger2: () => toggleFingerFromShortcut('left', 2),
  toggleLeftFinger3: () => toggleFingerFromShortcut('left', 3),
  toggleLeftFinger4: () => toggleFingerFromShortcut('left', 4),
  toggleLeftFinger5: () => toggleFingerFromShortcut('left', 5),
  toggleRightFinger1: () => toggleFingerFromShortcut('right', 1),
  toggleRightFinger2: () => toggleFingerFromShortcut('right', 2),
  toggleRightFinger3: () => toggleFingerFromShortcut('right', 3),
  toggleRightFinger4: () => toggleFingerFromShortcut('right', 4),
  toggleRightFinger5: () => toggleFingerFromShortcut('right', 5),
  removeFingerHint: () => removeFingerFromShortcut(),

  // Bookmark Jumps
  ...Object.fromEntries(
    Array.from({ length: 9 }, (_, i) => [
      `jumpToBookmark${i + 1}`,
      () => {
        if (!playbackBlocked.value && player.canSeek && player.session?.userBookmarks?.[i]) {
          player.seekToUs(player.session.userBookmarks[i].timeUs)
        }
      }
    ])
  ),
  jumpToBeginningSong: () => {
    if (!playbackBlocked.value && player.canSeek) {
      player.seekToUs(-leadInUs.value)
    }
  }
}, true, {
  categoryPriority: () => (isFingerHintEditingActive.value ? ['fingerHints'] : []),
  isCategoryActive: (category) => category !== 'fingerHints' || isFingerHintEditingActive.value,
})

const shortcutBindings = computed(() => {
  const session = player.session
  if (!session || session.mode === 'performance') return []
  return midiShortcutControls.midiBindings.value
})
const playableMidiPitches = computed(() => {
  const session = player.session
  const bindings = shortcutBindings.value
  if (!session || session.mode === 'listen' || !bindings.length) return new Set<number>()
  const pitches = new Set<number>()
  for (const item of session.notes) if (isPlayableNote(item, session.tracks, session.handSelection, session)) pitches.add(item.noteId + session.octaveShift * 12)
  return pitches
})
const conflictLabels = computed(() => [...new Set(shortcutBindings.value.filter(binding => binding.shortcut.chord.some(note => playableMidiPitches.value.has(note))).map(binding => formatMidiPianoShortcutLabel(binding.shortcut.chord)).filter((name): name is string => Boolean(name)))])
const activeShortcutBindings = computed(() => shortcutBindings.value.filter(binding => !binding.shortcut.chord.some(note => playableMidiPitches.value.has(note))))
const reservedMidiPitches = computed(() => new Set(activeShortcutBindings.value.flatMap(binding => binding.shortcut.chord)))
const gestureTracker = computed(() => createMidiPianoGestureTracker(activeShortcutBindings.value))
let warnedConflict = false
watch(conflictLabels, labels => {
  if (!settings.midiPianoConflictNoticeEnabled || !labels.length || warnedConflict) return
  warnedConflict = true
  toast.showInfo(t('settings.midiPiano.conflict', { notes: labels.join(', ') }), true, 3000)
}, { immediate: true })
watch([playbackBlocked, hasBlockingOverlay], ([blocked, overlay]) => { if (blocked || overlay) gestureTracker.value.reset() })

onMounted(async () => {
  const hash = route.params.hash as string
  const modeId = route.params.modeId as string

  if (!hash || !modeId) {
    router.replace('/library')
    return
  }

  const isBookFlow = route.query.from === 'book'
  const song = isBookFlow
    ? (bookStore.activePlayContext?.expectedHash === hash ? bookStore.activePlayContext.song : undefined)
    : library.songByHash(hash)
  if (!song) {
    console.warn('Không tìm thấy bài hát với hash:', hash)
    router.replace(isBookFlow ? '/books' : '/library')
    return
  }

  let mode: PlayMode
  let handSelection: HandSelection

  if (modeId === 'listen') {
    mode = 'listen'
    handSelection = 'both'
  } else {
    const parts = modeId.split('-')
    if (parts.length !== 2) {
      console.warn('Invalid modeId format:', modeId)
      router.replace('/library')
      return
    }
    mode = parts[0] as PlayMode
    handSelection = parts[1] as HandSelection
  }

  if (!player.song || (player.song.playbackHash ?? player.song.hash) !== hash || player.loadedProfileId !== profiles.activeProfile.id) {
    sheetReady.value = !settings.showSheetMusic
    await player.loadSong(song, settings.defaultSpeed, settings.leadInDuration, settings.zoomPercent, settings.octaveShift)
    if (isBookFlow && player.session) {
      bookStore.applyActiveLessonConfig(player.session)
      player.refreshKeyboardRange()
    }
    songTitleIntroStarted.value = false
  }

  if (!player.session || !player.session.setupComplete ||
      player.session.mode !== mode || player.session.handSelection !== handSelection) {
    await player.prepareAudio(settings.midiOutputId)
    player.autoPlayer.clearAllHardwareKeyLights()
    player.configureSession({ mode, handSelection, speed: settings.defaultSpeed })
    if (isBookFlow && player.session) {
      bookStore.applyActiveLessonConfig(player.session)
      player.refreshKeyboardRange()
    }
    songTitleIntroStarted.value = false
  }
  if (!isBookFlow) {
    profiles.saveModeSelection(song.id, mode, handSelection)
  }

  const rawCustomTrack = route.query.customHandTrack
  const customTrackParam = typeof rawCustomTrack === 'string' && rawCustomTrack.trim() !== ''
    ? Number(rawCustomTrack)
    : Number.NaN
  const shouldEnterCustomHand = Number.isInteger(customTrackParam)
    && Boolean(player.session?.tracks.some(track => track.trackId === customTrackParam))

  if (shouldEnterCustomHand) {
    enterCustomHandEdit(customTrackParam, route.query.returnTo === 'track-settings')
  } else {
    startWhenSheetIsReady()
  }
  const enabledInputIds = settings.enabledMidiInputIds
  const midiAccess = enabledInputIds.length ? await requestMidiAccess() : null
  if (disposed) return
  const suppressedHeldPitches = new Set<number>()
  const handleExternalNote = (
    note: number,
    velocity: number,
    on: boolean,
    deviceId: string,
    deviceName: string,
    source: 'midi' | 'microphone',
  ) => {
    if (source === 'midi' && player.autoPlayer.consumeExternalOutputEcho(note, velocity, on, deviceName)) return
    const inputCfg = source === 'microphone' ? settings.microphoneInput : settings.musicInputDevices[deviceId]
    if (on && inputCfg?.noteRange && (note < inputCfg.noteRange.lowNote || note > inputCfg.noteRange.highNote)) return
    const scaledVelocity = on ? scaleVelocity(velocity, inputCfg?.volumeScale ?? 100) : 0
    if (on && scaledVelocity <= 0) return
    const reserved = source === 'midi' && reservedMidiPitches.value.has(note)
    if (reserved && on) suppressedHeldPitches.add(note)
    if (source === 'midi') {
      if (activeShortcutBindings.value.length && (isShortcutsPaused.value || playbackBlocked.value || hasBlockingOverlay.value || midiShortcutControls.isFocusInInput(document.activeElement))) gestureTracker.value.reset()
      else if (activeShortcutBindings.value.length) {
        const fired = on ? gestureTracker.value.noteOn(note, performance.now()) : gestureTracker.value.noteOff(note, performance.now())
        for (const token of fired) midiShortcutControls.triggerAction(token)
      }
      if (suppressedHeldPitches.has(note)) {
        if (!on) suppressedHeldPitches.delete(note)
        return
      }
    }
    if (player.performanceAutoPlay) return
    player.noteInput(note, on, {
      velocity: scaledVelocity,
      source,
      inputDeviceId: deviceId,
      inputDeviceName: deviceName,
    })
  }
  unbindMidi = bindMultipleInputs(
    midiAccess,
    enabledInputIds,
    (note, velocity, on, deviceId, deviceName) => handleExternalNote(note, velocity, on, deviceId, deviceName, 'midi'),
    (controller, value) => {
      if (!settings.advancedMidiPedal) return
      if (controller === 64) player.setPedal('sustain', value >= 64, 'midi_keyboard')
      else if (controller === 66) player.setPedal('sostenuto', value >= 64, 'midi_keyboard')
      else if (controller === 67) player.setPedal('soft', value >= 64, 'midi_keyboard')
    },
    () => gestureTracker.value.reset()
  )
  if (settings.microphoneInput.enabled) {
    const micHandle = await bindMicrophoneInput({
      audioDeviceId: settings.microphoneInput.audioDeviceId,
      sensitivity: settings.microphoneInput.sensitivity,
      a4TuningCents: settings.microphoneInput.a4TuningCents,
      noteRange: settings.microphoneInput.noteRange,
      onNote: (note, velocity, on) =>
        handleExternalNote(note, velocity, on, MICROPHONE_DEVICE_ID, t('settings.microphoneInput'), 'microphone'),
    })
    if (disposed) {
      micHandle.stop()
    } else if (micHandle.error) {
      toast.showError(t(`settings.${micHandle.error}`))
    } else {
      unbindMic = micHandle.stop
    }
  }

  document.addEventListener('fullscreenchange', updateFullscreenState)
  window.addEventListener('resize', updateFullscreenState)
  updateFullscreenState()

  await nextTick()
  updateKeyboardHeight()
  if (playLayoutRef.value) {
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(updateKeyboardHeight)
      resizeObserver.observe(playLayoutRef.value)
    } else {
      window.addEventListener('resize', updateKeyboardHeight)
    }
  }
})

onBeforeUnmount(() => {
  disposed = true
  unbindMidi?.()
  unbindMic?.()
  themeStore.setActiveSongId(null)
  themeStore.setDraftOverride(null)
  player.clock?.stop()
  player.playbackRunning = false
  if (player.session) {
    player.session.paused = true
    player.session.setupComplete = false
  }
  player.autoPlayer.restoreLocalControl()
  player.autoPlayer.allNotesOff(player.session)
  player.inputSynth.allNotesOff()
  document.removeEventListener('fullscreenchange', updateFullscreenState)
  window.removeEventListener('resize', updateFullscreenState)
  window.removeEventListener('resize', updateKeyboardHeight)
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
})

watch(() => player.song?.id, songId => {
  themeStore.setActiveSongId(songId ?? null)
}, { immediate: true })

watch(() => settings.keyboardRangeMode, () => {
  player.refreshKeyboardRange()
  updateKeyboardHeight()
})

watch(() => [settings.zoomKeyboardToRange, settings.customKeyboardRange, player.session?.keyboardRange], () => {
  updateKeyboardHeight()
})

watch(() => settings.zoomPercent, zoomPercent => {
  if (player.session) player.session.zoomPercent = zoomPercent
})

watch(() => settings.octaveShift, octaveShift => {
  player.setOctaveShift(octaveShift)
})

watch(() => settings.waitModeRolledChords, enabled => {
  player.syncWaitModeRolledChords(enabled)
})

watch(() => settings.showSheetMusic, show => {
  if (show) {
    sheetReady.value = false
    wasPlayingBeforeSheetLoad.value = !!player.clock?.state.running
    if (wasPlayingBeforeSheetLoad.value) {
      player.clock?.pause()
      if (player.session) player.session.paused = true
      player.autoPlayer.restoreLocalControl()
  player.autoPlayer.allNotesOff(player.session)
    }
    shouldStartAfterSheetReady.value = wasPlayingBeforeSheetLoad.value
    return
  }

  sheetReady.value = true
  shouldStartAfterSheetReady.value = false
  wasPlayingBeforeSheetLoad.value = false
})

watch(isSheetOnly, () => {
  if (!settings.showSheetMusic) return
  sheetReady.value = false
  const wasRunning = !!player.clock?.state.running
  if (wasRunning) {
    player.clock?.pause()
    if (player.session) player.session.paused = true
    player.autoPlayer.restoreLocalControl()
  player.autoPlayer.allNotesOff(player.session)
  }
  shouldStartAfterSheetReady.value = wasRunning || shouldStartAfterSheetReady.value
})

watch(showPerformanceOverlay, enabled => {
  setPlaybackProfilerMode({ summaryEnabled: enabled, detailEnabled: showPerformanceDetails.value })
}, { immediate: true })

watch(showPerformanceDetails, detailed => {
  setPlaybackProfilerMode({ summaryEnabled: showPerformanceOverlay.value, detailEnabled: detailed })
}, { immediate: true })

watch(showHelpOverlay, open => {
  if (!open) return
  floatingDragActive.value = false
  floatingDockHover.value = false
  externalFloatingDragPoint.value = null
})

watch(hasBlockingOverlay, open => {
  const session = player.session
  if (!session?.setupComplete || session.finished || player.stats) {
    wasPlayingBeforeDialog.value = false
    return
  }

  if (open) {
    wasPlayingBeforeDialog.value = !!player.clock?.state.running || shouldStartAfterSheetReady.value
    player.setInteractionLocked(true)
    return
  }

  player.setInteractionLocked(false)
  if (wasPlayingBeforeDialog.value && !player.clock?.state.running) {
    startWhenSheetIsReady()
  }
  wasPlayingBeforeDialog.value = false
})

watch(() => player.stats, stats => {
  if (!stats || !player.song || saved) return
  saved = true
  const song = player.song
  const hash = song.playbackHash ?? song.hash
  if (route.query.from === 'book' && bookStore.activePlayContext?.expectedHash === hash) {
    const returnPath = bookStore.recordCompletedPlayStats(stats) ?? '/books'
    bookStore.clearPlayContext()
    setTimeout(() => {
      router.push(returnPath)
    }, 250)
    return
  }
  profiles.recordScores(song.id, player.completedStatsBatch.length ? player.completedStatsBatch : [stats])
  if (stats.mode !== 'listen') library.updateAfterPlay(song.id, stats.score)

  setTimeout(() => {
    router.push(`/mode-select/${song.playbackHash ?? song.hash}`)
  }, 250)
})
</script>

<template>
  <main
    v-if="player.session && player.song"
    ref="playLayoutRef"
    class="play-layout"
    :class="{ 'with-sheet': showSheetPanel && !effectiveSheetOnly, 'with-custom-hand-bar': customHandTrackId !== null, 'sheet-only': effectiveSheetOnly, 'no-keyboard': !showKeyboard, 'with-hand-apron': showHandApron }"
    :style="{ '--keyboard-height': `${keyboardHeight}px`, '--black-key-height': `${blackKeyHeight}px`, '--hand-apron-height': `${handApronHeight}px` }"
  >
    <PlayStageBackground class="play-wallpaper" :wallpaper="themeStore.effectiveTheme.wallpaper" :roll-background="themeStore.effectiveTheme.stage.rollBackground" :reduce-motion="settings.advancedReduceAnimations" />
    <PlayTopBar
      ref="topBarRef"
      :is-fullscreen="isFullscreen"
      :fullscreen-available="fullscreenAvailable"
      :hide-center-controls="showFloatingController"
      :floating-drag-active="floatingDragActive"
      :floating-dock-hover="floatingDockHover"
      :bookmarks-dialog-open="showBookmarksDialog"
      :loop-dialog-open="showLoopControl"
      :finger-dialog-open="showFingerDialog"
      :hand3d-dialog-open="showHand3dDialog"
      :sheet-music-dialog-open="showSheetMusicDialog"
      :sound-font-dialog-open="showSoundFontDialog"
      :theme-drawer-open="showThemeDrawer"
      :help-overlay-open="showHelpOverlay"
      :benchmark-mode="performanceMode"
      :performance-auto-play="player.performanceAutoPlay"
      :playback-blocked="playbackBlocked"
      :custom-back="customHandTrackId !== null"
      @back="cancelCustomHandEdit"
      @open-metronome="openMetronome"
      @open-track-config="openTrackConfig"
      @open-keyboard-range="openKeyboardRange"
      @open-finger="openFinger"
      @open-hand3d="openHand3d"
      @open-labels="openLabels"
      @open-bookmarks="openBookmarks"
      @open-loop="openLoop"
      @open-settings="openSettings"
      @open-sheet-music="openSheetMusic"
      @open-sound-font="openSoundFont"
      @open-theme="showThemeDrawer = !showThemeDrawer"
      @toggle-benchmark="toggleBenchmark"
      @toggle-performance-auto-play="togglePerformanceAutoPlay"
      @toggle-help="toggleHelpOverlay"
      @stop-playback="stopPlayback"
      @toggle-fullscreen="toggleFullscreen"
      @undock-start="handleTopBarUndockStart"
      @undock-move="handleTopBarUndockMove"
      @undock-end="handleTopBarUndockEnd"
      @undock-click="handleTopBarUndockClick"
    />
    <TrackProgressBar :loop-setup-active="showLoopControl" :finger-mode-active="showFingerDialog" />
    <CustomHandEditorBar
      v-if="customHandTrackId !== null"
      :track-id="customHandTrackId"
      :active-tool="customHandTool"
      :counts="customHandCounts"
      :auto-splitting="customHandAutoSplitting"
      :dirty="customHandDirty"
      @select-tool="customHandTool = $event"
      @auto-split="runCustomHandAutoSplit"
      @reset-all="resetCustomHandDraft"
      @cancel="cancelCustomHandEdit"
      @apply="saveCustomHandEdit"
    />
    <SheetMusicPanel v-if="settings.showSheetMusic && !isSheetOnly" v-show="!showFingerDialog" @ready="handleSheetReady" />
    <section class="play-stage" @wheel="handleWheel" @touchstart="handleTouchStart" @touchmove="handleTouchMove" @touchend="handleTouchEnd" @touchcancel="handleTouchEnd">
      <SheetMusicPanel v-if="isSheetOnly" v-show="!showFingerDialog" :expanded="true" @ready="handleSheetReady" />
      <section v-if="!effectiveSheetOnly" class="kbd-area">
        <PianoRoll
          :bookmark-mode="showBookmarksDialog"
          :benchmark-mode="performanceMode"
          :loop-setup-active="showLoopControl"
          :finger-mode="showFingerDialog"
          :force-show-finger-hints="showFingerPicker"
          :custom-hand-edit="customHandEditConfig"
          :transparent-background="true"
          @select-finger-note="openFingerForNote"
          @hover-finger-note="hoveredFingerNote = $event"
          @apply-custom-hand-note="applyCustomHandNote"
          @apply-custom-hand-batch="applyCustomHandBatch"
        />
        <PedalIndicator />
        <KaraokeSubtitle v-if="settings.showKaraokeSub && player.karaokeLines.length" />
      </section>
      <KaraokeSubtitle v-if="effectiveSheetOnly && settings.showKaraokeSub && player.karaokeLines.length" />
      <SongTitleIntroOverlay
        :title="player.song?.title ?? ''"
        :current-us="player.session?.currentUs ?? -leadInUs"
        :lead-in-us="leadInUs"
        :started="songTitleIntroStarted"
        :manually-stopped="player.playbackManuallyStopped"
      />
      <PerformanceOverlay
        v-if="showPerformanceOverlay && !showPerformanceDetail"
        variant="mini"
        @open-detail="openPerformanceDetail"
      />
      <ScorePanel />
      <LoopPerformanceOverlay />
      <GameplayFeedbackOverlay :notice="shortcutNotice" />
    </section>
    <section v-if="showKeyboard" ref="keyboardShellRef" class="keyboard-shell">
      <PianoKeyboard :transparent-background="themeStore.effectiveTheme.keyboard.opacity < 1" :surface-opacity="themeStore.effectiveTheme.keyboard.opacity" />
    </section>
    <div v-if="showHandApron" class="hand-apron" :class="{ 'reduce-motion': settings.advancedReduceAnimations }" aria-hidden="true">
      <div v-if="handApronHeight >= 48" class="hand-apron-brand" :class="{ compact: handApronHeight < 72 }">
        <span class="hand-apron-brand-title">Piano Game × vPiano 3D</span>
        <span class="hand-apron-brand-divider" />
        <span class="hand-apron-brand-author">by manh9011</span>
      </div>
    </div>
    <Hand3dOverlay
      v-if="showHand3dOverlay"
      :keyboard-height="keyboardHeight"
      :apron-height="handApronHeight"
      :keyboard-el="keyboardShellRef"
      :finger-dialog-open="showFingerDialog"
    />
    <div class="finger-control-layer">
      <FingerDialog
        :show="showFingerDialog"
        :hand-size="fingerHandSize"
        :overflow-voice-mode="settings.fingeringOverflowVoiceMode"
        :has-any-finger="hasAnyAssignedFinger"
        :pending-suggestion-count="pendingSuggestionCount"
        @select-hand-size="fingerHandSize = $event"
        @select-overflow-voice-mode="settings.setFingeringOverflowVoiceMode($event)"
        @clear-all-fingers="clearAllFingers"
        @auto-assign="autoAssignFingers"
        @suggest-fingers="suggestFingersPreview"
        @accept-suggestions="acceptSuggestedFingers"
        @dismiss-suggestions="dismissSuggestedFingers"
        @export-fingers="exportFingers"
        @import-fingers-file="importFingersFile"
      />
    </div>
    <FingerPickerDialog
      :show="showFingerPicker"
      :selected-note="selectedFingerNote"
      :suggested-finger="selectedSuggestedFinger"
      :popup-style="fingerPickerStyle"
      :arrow-style="fingerPickerArrowStyle"
      @assign-finger="assignSelectedFinger"
      @change-hand="changeSelectedNoteHand"
      @clear-finger="clearSelectedFinger"
      @close="closeFingerPicker"
    />
    <HelpOverlay :show="showHelpOverlay" />
    <FloatingPlaybackController
      v-if="showFloatingController"
      ref="floatingControllerRef"
      :playback-blocked="playbackBlocked"
      :dock-hover="floatingDockHover"
      :external-drag-point="externalFloatingDragPoint"
      @drag-start="handleFloatingDragStart"
      @drag-move="handleFloatingDragMove"
      @drag-end="handleFloatingDragEnd"
    />
    <PerformanceOverlay
      v-if="showPerformanceDetail && frozenPerformanceSnapshot"
      variant="detail"
      :snapshot-override="frozenPerformanceSnapshot"
      @close-detail="closePerformanceDetail"
    />

    <!-- Dialogs -->
    <SettingsDialog
      :show="showSettingsDialog"
      :popup-style="settingsPopupStyle"
      :arrow-style="settingsArrowStyle"
      :arrow-placement="settingsArrowPlacement"
      @close="showSettingsDialog = false"
    />
    <SheetMusicDialog
      :show="showSheetMusicDialog"
      :popup-style="sheetMusicPopupStyle"
      :arrow-style="sheetMusicArrowStyle"
      :arrow-placement="sheetMusicArrowPlacement"
      @close="showSheetMusicDialog = false"
    />
    <SoundFontDialog
      :show="showSoundFontDialog"
      :popup-style="soundFontPopupStyle"
      :arrow-style="soundFontArrowStyle"
      :arrow-placement="soundFontArrowPlacement"
      @close="showSoundFontDialog = false"
    />
    <Hand3dDialog
      :show="showHand3dDialog"
      :popup-style="hand3dPopupStyle"
      :arrow-style="hand3dArrowStyle"
      :arrow-placement="hand3dArrowPlacement"
      @close="showHand3dDialog = false"
    />
    <MetronomeDialog
      :show="showMetronomeDialog"
      :popup-style="metronomePopupStyle"
      :arrow-style="metronomeArrowStyle"
      :arrow-placement="metronomeArrowPlacement"
      @close="showMetronomeDialog = false"
    />
    <TrackConfigDialog
      :show="showTrackConfigDialog"
      :allow-custom-hand-edit="player.session?.mode !== 'performance'"
      :popup-style="trackConfigPopupStyle"
      :arrow-style="trackConfigArrowStyle"
      :arrow-placement="trackConfigArrowPlacement"
      @edit-custom-hands="id => { showTrackConfigDialog = false; enterCustomHandEdit(id, false) }"
      @close="showTrackConfigDialog = false"
    />
    <KeyboardRangeDialog
      :show="showKeyboardRangeDialog"
      :popup-style="keyboardRangePopupStyle"
      :arrow-style="keyboardRangeArrowStyle"
      :arrow-placement="keyboardRangeArrowPlacement"
      @close="showKeyboardRangeDialog = false"
    />
    <LabelsDialog
      :show="showLabelsDialog"
      :popup-style="labelsPopupStyle"
      :arrow-style="labelsArrowStyle"
      :arrow-placement="labelsArrowPlacement"
      @close="showLabelsDialog = false"
    />
    <BookmarksDialog
      :show="showBookmarksDialog"
    />
    <aside
      v-if="showThemeDrawer"
      class="theme-live-drawer"
      :class="{ dimmed: themeDrawerDimmed }"
      role="dialog"
      :aria-label="t('themeStudio.studioTitle')"
    >
      <div class="theme-live-drawer-header">
        <div class="theme-live-drawer-title">
          <i class="fas fa-palette" />
          <span>{{ t('themeStudio.studioTitle') }}</span>
        </div>
        <div class="theme-live-drawer-actions">
          <button
            type="button"
            class="theme-drawer-icon-btn"
            :class="{ active: themeDrawerDimmed }"
            :title="t('themeStudio.peekButton')"
            :aria-label="t('themeStudio.peekButton')"
            @click="themeDrawerDimmed = !themeDrawerDimmed"
          >
            <i :class="themeDrawerDimmed ? 'fas fa-eye' : 'fas fa-eye-slash'" />
          </button>
          <button
            type="button"
            class="theme-drawer-icon-btn"
            :title="t('common.close')"
            :aria-label="t('common.close')"
            @click="showThemeDrawer = false; themeDrawerDimmed = false"
          >
            <i class="fas fa-times" />
          </button>
        </div>
      </div>
      <div class="theme-live-drawer-body">
        <ThemeStudioPanel :song-id="player.song?.id ?? null" :compact="true" />
      </div>
    </aside>
  </main>
</template>

<style scoped>
.play-layout {
  position: relative;
  height: var(--app-viewport-height, 100dvh);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto auto minmax(0, 1fr) var(--keyboard-height);
  background: var(--color-bg-tertiary);
  isolation: isolate;
  overflow: hidden;
}

.play-layout.with-sheet {
  grid-template-rows: auto auto auto minmax(0, 1fr) var(--keyboard-height);
}

.play-layout.with-custom-hand-bar {
  grid-template-rows: auto auto auto minmax(0, 1fr) var(--keyboard-height);
}

.play-layout.with-sheet.with-custom-hand-bar {
  grid-template-rows: auto auto auto auto minmax(0, 1fr) var(--keyboard-height);
}

.play-layout.with-hand-apron {
  grid-template-rows: auto auto minmax(0, 1fr) var(--keyboard-height) var(--hand-apron-height);
}

.play-layout.with-custom-hand-bar.with-hand-apron {
  grid-template-rows: auto auto auto minmax(0, 1fr) var(--keyboard-height) var(--hand-apron-height);
}

.play-layout.with-sheet.with-hand-apron {
  grid-template-rows: auto auto auto minmax(0, 1fr) var(--keyboard-height) var(--hand-apron-height);
}

.play-layout.with-sheet.with-custom-hand-bar.with-hand-apron {
  grid-template-rows: auto auto auto auto minmax(0, 1fr) var(--keyboard-height) var(--hand-apron-height);
}

.play-layout.sheet-only {
  grid-template-rows: auto auto minmax(0, 1fr) var(--keyboard-height);
}

.play-layout.sheet-only.with-custom-hand-bar {
  grid-template-rows: auto auto auto minmax(0, 1fr) var(--keyboard-height);
}

.play-layout.sheet-only.with-hand-apron {
  grid-template-rows: auto auto minmax(0, 1fr) var(--keyboard-height) var(--hand-apron-height);
}

.play-layout.sheet-only.with-custom-hand-bar.with-hand-apron {
  grid-template-rows: auto auto auto minmax(0, 1fr) var(--keyboard-height) var(--hand-apron-height);
}

.play-layout.sheet-only.no-keyboard {
  grid-template-rows: auto auto minmax(0, 1fr);
}

.play-layout.sheet-only.with-custom-hand-bar.no-keyboard {
  grid-template-rows: auto auto auto minmax(0, 1fr);
}

.play-layout.sheet-only :deep(.score-live) {
  background: var(--color-bg-tooltip);
  color: var(--color-text-primary);
  border: 1px solid var(--color-border-default);
  border-radius: 8px;
  backdrop-filter: blur(4px);
}

.play-layout.sheet-only :deep(.score-live .muted) {
  color: var(--color-text-secondary);
}

.play-layout.sheet-only :deep(.loop-performance-overlay) {
  background: var(--color-bg-tooltip);
  color: var(--color-text-primary);
  border: 1px solid var(--color-border-default);
  border-radius: 8px;
  padding: 6px 10px;
  backdrop-filter: blur(4px);
}

.play-layout > .play-wallpaper {
  position: absolute;
  inset: 0;
  z-index: -1;
}

.play-layout .play-stage {
  position: relative;
  z-index: 1;
  background: transparent;
  display: grid;
  grid-template-columns: 1fr;
  overflow: hidden;
}

.kbd-area {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.keyboard-shell {
  position: relative;
  height: var(--keyboard-height);
  min-height: 0;
}

.hand-apron {
  position: relative;
  height: var(--hand-apron-height);
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(180deg, var(--color-bg-tertiary) 0%, var(--color-bg-page) 100%);
  border-top: 1px solid var(--color-border-subtle);
  box-shadow: inset 0 6px 14px rgba(0, 0, 0, 0.45);
  overflow: hidden;
  user-select: none;
  pointer-events: none;
}

.hand-apron-brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  text-align: center;
  padding: 0 20px;
}

.hand-apron-brand-title,
.hand-apron-brand-author {
  font-family: Georgia, 'Times New Roman', serif;
  line-height: 1.18;
  color: transparent;
  -webkit-text-fill-color: transparent;
  -webkit-background-clip: text;
  background-clip: text;
  background-size: 260% 100%;
  background-position: 100% 50%;
  animation: hand-apron-mirror-sheen 5.2s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}

.hand-apron-brand-title {
  font-size: clamp(20px, 2.25vw, 31px);
  font-weight: 700;
  letter-spacing: 0.14em;
  background-image: linear-gradient(
    112deg,
    #b79558 0%,
    #dfc082 26%,
    #f6e5b8 40%,
    #ffffff 49%,
    #fff7dc 53%,
    #d6b26f 64%,
    #9f7d43 100%
  );
  filter: drop-shadow(0 1px 4px rgba(0, 0, 0, 0.78)) drop-shadow(0 0 10px rgba(246, 224, 168, 0.18));
}

.hand-apron-brand-divider {
  width: clamp(92px, 11vw, 156px);
  height: 1px;
  background: linear-gradient(
    90deg,
    transparent 0%,
    rgba(232, 204, 144, 0.45) 25%,
    rgba(255, 248, 224, 0.92) 50%,
    rgba(232, 204, 144, 0.45) 75%,
    transparent 100%
  );
  background-size: 220% 100%;
  background-position: 100% 50%;
  animation: hand-apron-mirror-sheen 5.2s cubic-bezier(0.4, 0, 0.2, 1) infinite;
  opacity: 0.78;
}

.hand-apron-brand-author {
  font-size: clamp(13px, 1.3vw, 17px);
  font-style: italic;
  font-weight: 500;
  letter-spacing: 0.18em;
  background-image: linear-gradient(
    112deg,
    #9c804d 0%,
    #ccb077 28%,
    #efe0b5 42%,
    #ffffff 50%,
    #f7e8be 55%,
    #be9e62 68%,
    #8c7040 100%
  );
  filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.78));
  animation-delay: 0.14s;
}

@keyframes hand-apron-mirror-sheen {
  0%, 16% {
    background-position: 105% 50%;
  }
  44% {
    background-position: -15% 50%;
  }
  100% {
    background-position: -15% 50%;
  }
}

.hand-apron-brand.compact {
  gap: 2px;
}

.hand-apron-brand.compact .hand-apron-brand-title {
  font-size: clamp(14px, 1.5vw, 18px);
  letter-spacing: 0.1em;
}

.hand-apron-brand.compact .hand-apron-brand-author {
  font-size: clamp(10px, 0.95vw, 12px);
}

.hand-apron-brand.compact .hand-apron-brand-divider {
  width: clamp(64px, 8vw, 110px);
}

.hand-apron.reduce-motion .hand-apron-brand-title,
.hand-apron.reduce-motion .hand-apron-brand-divider,
.hand-apron.reduce-motion .hand-apron-brand-author {
  animation: none;
  background-position: 50% 50%;
}

@media (prefers-reduced-motion: reduce) {
  .hand-apron-brand-title,
  .hand-apron-brand-divider,
  .hand-apron-brand-author {
    animation: none;
    background-position: 50% 50%;
  }
}

.finger-control-layer {
  position: absolute;
  z-index: 30;
  top: calc(100% - var(--keyboard-height) - var(--hand-apron-height, 0px) + 8px);
  left: 50%;
  transform: translateX(-50%);
  width: fit-content;
  max-width: calc(100% - 24px);
  pointer-events: none;
}

.play-layout.no-keyboard .finger-control-layer {
  top: auto;
  bottom: 16px;
}

.finger-control-layer :deep(.finger-dialog) {
  pointer-events: auto;
}

.theme-live-drawer {
  position: absolute;
  top: 56px;
  right: 10px;
  bottom: 10px;
  z-index: 45;
  width: min(410px, calc(100vw - 20px));
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  border: 1px solid var(--color-border-strong);
  background: var(--color-bg-elevated);
  color: var(--color-text-primary);
  backdrop-filter: blur(16px);
  box-shadow: var(--shadow-xl);
  overflow: hidden;
  transition: opacity 0.18s ease;
}

.theme-live-drawer.dimmed {
  opacity: 0.24;
}

.theme-live-drawer.dimmed:hover {
  opacity: 0.94;
}

.theme-live-drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--color-border-default);
  background: var(--color-bg-secondary);
}

.theme-live-drawer-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 0.92rem;
  font-weight: 700;
  color: var(--color-text-primary);
}

.theme-live-drawer-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.theme-drawer-icon-btn {
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--color-border-default);
  border-radius: 6px;
  background: var(--color-bg-card);
  color: var(--color-text-primary);
  cursor: pointer;
}

.theme-drawer-icon-btn:hover {
  background: var(--color-bg-card-hover);
  border-color: var(--color-border-strong);
}

.theme-drawer-icon-btn.active {
  background: var(--color-accent-blue);
  border-color: var(--color-accent-blue);
  color: var(--color-accent-blue-text, #ffffff);
}

.theme-live-drawer-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 10px;
}

@media (max-width: 900px) {
  .play-stage {
    grid-template-columns: 1fr;
  }
}
</style>
