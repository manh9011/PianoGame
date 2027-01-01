<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlayerStore } from '../../stores/playerStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useThemeStore } from '../../stores/themeStore'
import { useToastStore } from '../../stores/toastStore'
import { resolveSheetColors } from '../../modules/theme/themeEngine'
import { getTempoPointAtMicroseconds, microsecondsPerQuarterToBpm } from '../../modules/midi/midiTempo'
import { normalizeWheelDeltaY } from '../../modules/render/pianoRollLayout'
import { base64ToBuffer, loadSongCompressedMusicXmlData, loadSongMidiData, loadSongMusicXmlData } from '../../modules/library/songLibrary'
import { deleteSheetMusicCacheEntry, generateSheetMusic } from '../../modules/sheet/sheetMusicClient'
import type { AutoPedalMode } from '../../modules/game/autoPedal'
import { getBackgroundTrackIds } from '../../modules/game/trackProperties'
import { decompressMxlBase64 } from '../../modules/musicxml/musicXmlLyrics'
import { applyMusicXmlExportMetadata } from '../../modules/musicxml/musicXmlExportMetadata'
import { applyPedalOverrideToMusicXml, dedupeMusicXmlMetronomeDirections, filterMusicXmlByIncludedTracks } from '../../modules/musicxml/musicXmlSheetTransforms'
import { isEffectiveFingerHintMode, rewriteMusicXmlWithNoteLabels } from '../../modules/sheet/sheetNoteLabels'
import { stripIllegalXmlChars } from '../../modules/sheet/xmlSanitize'
import { loadVerovio } from '../../modules/sheet/verovioLoader'
import {
  SheetTimemapCursor,
  buildSheetTimeAligner,
  extractRepeatJumps,
  extractVerovioMidiOnsets,
  findUpcomingRepeatJump,
  groupOnsetFrames,
  normalizeVerovioTimemap,
  resolveSheetPlayheadStep,
  stripRepeatSuffix,
} from '../../modules/sheet/sheetPlaybackIndex'
import type { SheetOnsetFrame, SheetRepeatJump, SheetTimeAligner, TimedSheetNoteSample } from '../../modules/sheet/sheetPlaybackIndex'
import { getSheetTrackIds, getSheetTrackSelectionKey } from '../../modules/game/trackProperties'
import {
  REPEAT_PREVIEW_GAP_CSS,
  SheetCanvasRenderer,
  computeScrollBounds,
  computeScrollTarget,
  parseVerovioSvg,
} from '../../modules/sheet/sheetSvgCanvasRenderer'
import { SheetMusicError, toSheetMusicError } from '../../modules/sheet/sheetTypes'
import type { SheetErrorCode, SheetGenerationProgress, SheetMessageValues, SheetMusicArtifact } from '../../modules/sheet/sheetTypes'

const props = defineProps<{
  expanded?: boolean
  hideExpand?: boolean
}>()

const emit = defineEmits<{
  ready: [songHash: string]
}>()

const { t } = useI18n()
const player = usePlayerStore()
const settings = useSettingsStore()
const themeStore = useThemeStore()
const toast = useToastStore()
const resolvedSheetTheme = computed(() => resolveSheetColors(themeStore.effectiveTheme.sheet))
const panelRef = ref<HTMLElement | null>(null)
const viewportRef = ref<HTMLElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const contextMenuRef = ref<HTMLElement | null>(null)
const contextMenu = ref<{ x: number; y: number } | null>(null)
let currentCacheKey = ''
const hasRenderedScore = ref(false)
const status = ref<SheetGenerationProgress>({ stage: 'idle', message: 'sheetMusic.progress.preparing', code: 'preparing' })
const errorCode = ref<SheetErrorCode | null>(null)
const errorValues = ref<SheetMessageValues>({})
const errorFallback = ref('')
const scoreContentWidth = ref(0)
const scoreContentHeight = ref(0)
const sheetViewportHeight = ref(0)
const previewZoom = ref<number | null>(null)
const sheetZoom = computed(() => previewZoom.value ?? settings.sheetMusicZoomPercent)
const sheetScale = computed(() => sheetZoom.value / 100)
const panelHeight = computed(() => Math.max(128, Math.ceil(scoreContentHeight.value * sheetScale.value + 4)))
const scoreTop = computed(() => props.expanded ? Math.max(0, (sheetViewportHeight.value - scoreContentHeight.value * sheetScale.value) / 2) : 0)
const viewportHeight = ref(window.innerHeight)
const maxPanelHeight = computed(() => Math.max(128, Math.floor(viewportHeight.value * 0.56)))
const displayedPanelHeight = computed(() => Math.min(maxPanelHeight.value, Math.max(128, panelHeight.value)))
let resizePointerId: number | null = null
const panelResizing = ref(false)
let resizePointerStartY = 0
let resizeStartHeight = 128
function setResizePreview(targetHeight: number) {
  if (scoreContentHeight.value <= 0) return
  const height = Math.min(maxPanelHeight.value, Math.max(128, targetHeight))
  const zoom = Math.min(220, Math.max(70, Math.round(((height - 4) / scoreContentHeight.value) * 100)))
  previewZoom.value = zoom
}
const resizeMove = (event: PointerEvent) => {
  if (event.pointerId !== resizePointerId) return
  setResizePreview(resizeStartHeight + event.clientY - resizePointerStartY)
}
const resizeEnd = (event: PointerEvent) => {
  if (event.pointerId !== resizePointerId) return
  resizePointerId = null
  panelResizing.value = false
  const zoom = previewZoom.value
  previewZoom.value = null
  if (zoom !== null && zoom !== settings.sheetMusicZoomPercent) settings.setSheetMusicZoomPercent(zoom)
}
const hasError = computed(() => !!errorCode.value || !!errorFallback.value)
const loading = computed(() => !hasError.value && status.value.stage !== 'ready')
const includedSheetTrackIds = computed(() => getSheetTrackIds(player.session?.tracks ?? []))
const sheetTrackSignature = computed(() => getSheetTrackSelectionKey(player.session?.tracks ?? []))
const statusMessage = computed(() => status.value.code ? t(`sheetMusic.progress.${status.value.code}`, status.value.values ?? {}) : status.value.message)
const errorMessage = computed(() => errorCode.value ? t(`sheetMusic.errors.${errorCode.value}`, errorValues.value) : errorFallback.value)
const SHEET_DRAG_SEEK_SENSITIVITY = 2.5
const sheetDragActive = ref(false)
const bpm = computed(() => {
  const session = player.session
  if (!session) return 0
  const tempo = getTempoPointAtMicroseconds(Math.max(0, session.currentUs), session.tempoMap)
  return Math.round(microsecondsPerQuarterToBpm(tempo.microsecondsPerQuarter) * session.speed / 100)
})

let toolkit: Awaited<ReturnType<typeof loadVerovio>>['toolkit']['prototype'] | null = null
let loadedArtifact: SheetMusicArtifact | null = null
let canvasRenderer: SheetCanvasRenderer | null = null
let requestToken = 0
let hasEmittedReadyForLoad = false
let animationFrame = 0
let activeNoteIds = new Set<string>()
let timemapCursor: SheetTimemapCursor | null = null
let measureIndexById = new Map<string, number>()
let verovioOnsetFrames: SheetOnsetFrame[] = []
let timeAligner: SheetTimeAligner | null = null
let elementTimeCache = new Map<string, number>()
let lastQueriedMs = Number.NaN
let currentMeasureIndex: number | null = null
let currentPlayheadX = 0
let lastAnchorOnsetMs = -Infinity
let lastPlaybackUs = 0
let currentScrollX = 0
let repeatJumps: SheetRepeatJump[] = []
let activeRepeatJump: SheetRepeatJump | null = null
let viewportClientWidth = 0
let viewportClientHeight = 0
let canvasDirty = true
let lastDrawnKey = ''
let lastBpmValue = -1
let lastBpmLabel = ''
let zoomRasterTimer = 0
let allowZoomRasters = true
let resizeObserver: ResizeObserver | null = null
let sheetDragPointerId: number | null = null
let sheetDragStartClientX = 0
let sheetDragStartUs = 0
const sheetTouchPoints = new Map<number, { x: number; y: number }>()
let pinchStartDistance = 0
let pinchStartZoom = 100

function markCanvasDirty() {
  canvasDirty = true
}

watch(resolvedSheetTheme, () => {
  markCanvasDirty()
})

function disposeCanvasRenderer() {
  if (canvasRenderer) {
    canvasRenderer.destroy()
    canvasRenderer = null
  }
  if (zoomRasterTimer) {
    window.clearTimeout(zoomRasterTimer)
    zoomRasterTimer = 0
  }
}

function clearHighlights() {
  if (activeNoteIds.size > 0) {
    activeNoteIds.clear()
    markCanvasDirty()
  }
}

function syncHighlightedNotes(nextIds: Set<string>) {
  if (nextIds.size === activeNoteIds.size) {
    let same = true
    for (const id of nextIds) {
      if (!activeNoteIds.has(id)) {
        same = false
        break
      }
    }
    if (same) return
  }
  activeNoteIds = nextIds
  markCanvasDirty()
}

function updateMeasureHighlight(measureIndex: number) {
  if (measureIndex === currentMeasureIndex) return
  currentMeasureIndex = measureIndex
  markCanvasDirty()
}

function resetFollowState() {
  currentPlayheadX = 0
  lastAnchorOnsetMs = -Infinity
  lastQueriedMs = Number.NaN
  currentMeasureIndex = null
  activeRepeatJump = findUpcomingRepeatJump(repeatJumps, 0)
  timemapCursor?.reset()
  clearHighlights()
  markCanvasDirty()
}

function hideMeasureHighlight() {
  if (currentMeasureIndex !== null) {
    currentMeasureIndex = null
    markCanvasDirty()
  }
}

function proportionalPlayheadX(timeUs: number) {
  const durationUs = player.clock?.seekableDurationUs ?? player.session?.loopState.durationUs ?? 0
  if (durationUs <= 0 || scoreContentWidth.value <= 0 || timeUs <= 0) return 0
  return Math.max(0, Math.min(1, timeUs / durationUs)) * scoreContentWidth.value
}

function getCachedElementTime(id: string, baseId: string): number {
  const cached = elementTimeCache.get(id)
  if (cached !== undefined) return cached
  let onset = -1
  if (toolkit) {
    try {
      onset = Number(toolkit.getTimeForElement(id))
      if (onset < 0) onset = Number(toolkit.getTimeForElement(baseId))
    } catch {
      onset = -1
    }
  }
  elementTimeCache.set(id, onset)
  return onset
}

function rebuildTimeAligner() {
  const session = player.session
  if (!session || !verovioOnsetFrames.length) {
    timeAligner = null
    return
  }
  const includedIds = new Set(includedSheetTrackIds.value)
  const filterByTrack = includedIds.size > 0
  const sessionNotes = []
  for (const note of session.notes) {
    if (note.channel === 9) continue
    if (filterByTrack && !includedIds.has(note.trackId)) continue
    sessionNotes.push({ startMs: note.start / 1000, pitch: note.noteId })
  }
  const sessionFrames = groupOnsetFrames(sessionNotes)
  timeAligner = buildSheetTimeAligner(sessionFrames, verovioOnsetFrames)
}

function updatePlaybackWindow() {
  if (!toolkit || !canvasRenderer || !scoreContentWidth.value) return
  const currentUs = player.session?.currentUs ?? Number.NEGATIVE_INFINITY

  if (!Number.isFinite(currentUs) || currentUs < 0) {
    if (lastPlaybackUs !== currentUs) {
      lastPlaybackUs = currentUs
      resetFollowState()
    }
    return
  }

  const soughtBackward = currentUs < lastPlaybackUs - 50_000
  if (soughtBackward) resetFollowState()
  lastPlaybackUs = currentUs

  const currentMs = Math.round(currentUs / 1000)
  if (!soughtBackward && currentMs === lastQueriedMs) return
  lastQueriedMs = currentMs

  const sheetMs = timeAligner ? Math.round(timeAligner.toSheetMs(currentMs)) : currentMs
  const onsetToleranceMs = 3
  const prevJump = activeRepeatJump
  const nextJump = findUpcomingRepeatJump(repeatJumps, sheetMs, onsetToleranceMs)
  const parsedNotes = canvasRenderer.score.notes
  const timedNotes: TimedSheetNoteSample[] = []
  const nextActiveIds = new Set<string>()

  if (timemapCursor) {
    const { changed, active, measureId } = timemapCursor.advanceTo(sheetMs, onsetToleranceMs)
    if (activeRepeatJump !== nextJump) {
      activeRepeatJump = nextJump
      markCanvasDirty()
    }
    if (!changed && !soughtBackward) return
    if (active.size === 0) {
      clearHighlights()
      if (measureId !== null) {
        const mIdx = measureIndexById.get(measureId)
        if (mIdx !== undefined) {
          updateMeasureHighlight(mIdx)
          const m = canvasRenderer.score.measures[mIdx]
          if (m && currentPlayheadX < m.leftCss) {
            currentPlayheadX = m.leftCss + Math.min(m.widthCss * 0.25, 24)
            markCanvasDirty()
          }
        }
      } else if (currentPlayheadX === 0 && currentUs > 0) {
        currentPlayheadX = proportionalPlayheadX(currentUs)
        markCanvasDirty()
      }
      return
    }
    for (const item of active.values()) {
      const note = parsedNotes.get(item.baseId)
      if (!note) continue
      timedNotes.push({
        left: note.leftCss,
        right: note.rightCss,
        measureIndex: note.measureIndex,
        onset: item.onset,
        isRepeatInstance: item.id !== item.baseId,
      })
      nextActiveIds.add(item.baseId)
    }
  } else {
    if (activeRepeatJump !== nextJump) {
      activeRepeatJump = nextJump
      markCanvasDirty()
    }
    const currentElements = toolkit.getElementsAtTime(sheetMs)
    if (!currentElements || currentElements.page === 0 || !currentElements.notes?.length) {
      clearHighlights()
      if (currentPlayheadX === 0 && currentUs > 0) {
        currentPlayheadX = proportionalPlayheadX(currentUs)
        markCanvasDirty()
      }
      return
    }
    for (const id of currentElements.notes) {
      const baseId = stripRepeatSuffix(id)
      const note = parsedNotes.get(baseId)
      if (!note) continue
      const onset = getCachedElementTime(id, baseId)
      if (!Number.isFinite(onset) || onset < 0 || onset > sheetMs + onsetToleranceMs) continue
      timedNotes.push({
        left: note.leftCss,
        right: note.rightCss,
        measureIndex: note.measureIndex,
        onset,
        isRepeatInstance: id !== baseId,
      })
      nextActiveIds.add(baseId)
    }
  }

  syncHighlightedNotes(nextActiveIds)

  if (!timedNotes.length) {
    if (currentPlayheadX === 0 && currentUs > 0) {
      currentPlayheadX = proportionalPlayheadX(currentUs)
      markCanvasDirty()
    }
    return
  }

  const step = resolveSheetPlayheadStep({
    timedNotes,
    currentPlayheadX,
    lastAnchorOnsetMs,
    currentMeasureIndex,
    onsetToleranceMs,
    scoreHasRepeats: timemapCursor ? timemapCursor.hasRepeats : true,
  })
  currentPlayheadX = step.playheadX
  lastAnchorOnsetMs = step.lastAnchorOnsetMs
  if (step.measureIndex !== null) updateMeasureHighlight(step.measureIndex)
  if (step.jumpedBackward) {
    if (prevJump && Math.abs(step.playheadX - prevJump.loopStartCss) < 400) {
      const scale = sheetScale.value
      const seamGapPx = REPEAT_PREVIEW_GAP_CSS * scale
      const handedOffScrollX = currentScrollX - (prevJump.loopEndCss - prevJump.loopStartCss) * scale - seamGapPx
      currentScrollX = clampScrollX(handedOffScrollX)
      markCanvasDirty()
    } else {
      updateSheetFollow(true)
    }
  }
}

function startPanelResize(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || resizePointerId !== null || loading.value || hasError.value || scoreContentHeight.value <= 0) return
  resizePointerId = event.pointerId
  panelResizing.value = true
  resizePointerStartY = event.clientY
  resizeStartHeight = displayedPanelHeight.value
  previewZoom.value = settings.sheetMusicZoomPercent
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function resetPanelSize() {
  previewZoom.value = null
  settings.setSheetMusicZoomPercent(100)
}

function adjustPanelHeight(delta: number) {
  if (loading.value || hasError.value || scoreContentHeight.value <= 0) return
  setResizePreview(displayedPanelHeight.value + delta)
  const zoom = previewZoom.value
  previewZoom.value = null
  if (zoom !== null && zoom !== settings.sheetMusicZoomPercent) settings.setSheetMusicZoomPercent(zoom)
}

function updateViewportHeight() {
  viewportHeight.value = window.innerHeight
}

function syncViewportMetrics() {
  const viewport = viewportRef.value
  if (!viewport) return
  viewportClientWidth = viewport.clientWidth
  viewportClientHeight = viewport.clientHeight
  sheetViewportHeight.value = viewportClientHeight
  markCanvasDirty()
}

function clampScrollX(rawX: number): number {
  const renderer = canvasRenderer
  if (!renderer || viewportClientWidth <= 0) return rawX
  const header = renderer.getHeaderState(currentPlayheadX)
  const { minScrollX, maxScrollX } = computeScrollBounds({
    viewportWidth: viewportClientWidth,
    scoreWidthCss: renderer.score.widthCss,
    firstHeaderEndCss: renderer.score.firstHeaderEndCss,
    headerWidthCss: header.headerWidthCss,
    scale: sheetScale.value,
    centered: settings.sheetMusicCentered,
  })
  return Math.max(minScrollX, Math.min(maxScrollX, rawX))
}

function sheetScrollTarget(x: number): number {
  const renderer = canvasRenderer
  if (!renderer || viewportClientWidth <= 0) return 0
  const header = renderer.getHeaderState(x)
  return computeScrollTarget({
    playheadCssX: x,
    viewportWidth: viewportClientWidth,
    scoreWidthCss: renderer.score.widthCss,
    firstHeaderEndCss: renderer.score.firstHeaderEndCss,
    headerWidthCss: header.headerWidthCss,
    scale: sheetScale.value,
    centered: settings.sheetMusicCentered,
  })
}

function updateSheetFollow(force = false, allowDuringDrag = false) {
  if (sheetDragActive.value && !allowDuringDrag) return
  if (!canvasRenderer || viewportClientWidth <= 0) return

  const targetScrollX = sheetScrollTarget(currentPlayheadX)
  if (!force && Math.abs(targetScrollX - currentScrollX) < 0.25) return
  const nextScrollX = (force || Math.abs(targetScrollX - currentScrollX) < 3)
    ? targetScrollX
    : currentScrollX + (targetScrollX - currentScrollX) * 0.18
  if (force || Math.abs(nextScrollX - currentScrollX) >= 0.25) {
    currentScrollX = nextScrollX
    markCanvasDirty()
  }
}

function previewSheetFollowAt(timeUs: number, durationUs: number) {
  if (!canvasRenderer || durationUs <= 0) return
  const progressX = Math.max(0, Math.min(1, timeUs / durationUs)) * scoreContentWidth.value
  currentPlayheadX = progressX
  currentScrollX = clampScrollX(sheetScrollTarget(progressX))
  markCanvasDirty()
}

function drawCanvasIfNeeded() {
  const renderer = canvasRenderer
  const canvas = canvasRef.value
  const viewport = viewportRef.value
  if (!renderer || !canvas || !viewport) return
  let w = viewportClientWidth
  let h = viewportClientHeight
  if (w <= 0 || h <= 0) {
    w = viewport.clientWidth
    h = viewport.clientHeight
    if (w <= 0 || h <= 0) return
    viewportClientWidth = w
    viewportClientHeight = h
  }

  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const scale = sheetScale.value
  const curBpm = bpm.value
  if (curBpm !== lastBpmValue) {
    lastBpmValue = curBpm
    lastBpmLabel = t('play.bpmLabel', { value: curBpm })
  }
  const bpmLabel = lastBpmLabel
  const targetPxW = Math.max(1, Math.round(w * dpr))
  const targetPxH = Math.max(1, Math.round(h * dpr))
  if (canvas.width !== targetPxW || canvas.height !== targetPxH) {
    canvas.width = targetPxW
    canvas.height = targetPxH
    canvasDirty = true
  }

  const repeatKey = activeRepeatJump ? `${activeRepeatJump.triggerMs}:${activeRepeatJump.loopEndCss}` : 'none'
  const key = `${w}x${h}@${dpr.toFixed(2)}:${scale.toFixed(3)}:${currentScrollX.toFixed(2)}:${scoreTop.value.toFixed(1)}:${currentMeasureIndex ?? -1}:${bpmLabel}:${activeNoteIds.size}:${repeatKey}:${resolvedSheetTheme.value.inkColor}:${resolvedSheetTheme.value.activeNoteColor}:${resolvedSheetTheme.value.measureHighlightColor}`
  if (!canvasDirty && key === lastDrawnKey) return

  const ctx = canvas.getContext('2d')
  if (!ctx) return
  canvasDirty = false
  lastDrawnKey = key

  const repeatPreview = activeRepeatJump
    ? { loopEndCss: activeRepeatJump.loopEndCss, loopStartCss: activeRepeatJump.loopStartCss }
    : null

  renderer.drawFrame(ctx, {
    viewportW: w,
    viewportH: h,
    dpr,
    scale,
    scrollX: currentScrollX,
    scoreTopPx: scoreTop.value,
    playheadCssX: currentPlayheadX,
    activeNoteIds,
    highlightMeasureIndex: currentMeasureIndex,
    bpmLabel,
    allowNewRasters: allowZoomRasters,
    theme: resolvedSheetTheme.value,
    repeatPreview,
  })
}

function closeContextMenu() {
  contextMenu.value = null
}

function openContextMenu(event: MouseEvent) {
  const menuW = 264
  const menuH = 278
  const pad = 8
  const x = Math.max(pad, Math.min(event.clientX, window.innerWidth - menuW - pad))
  const y = Math.max(pad, Math.min(event.clientY, window.innerHeight - menuH - pad))
  contextMenu.value = { x, y }
  void nextTick(() => {
    const el = contextMenuRef.value
    if (!el || !contextMenu.value) return
    const rect = el.getBoundingClientRect()
    const clampedX = Math.max(pad, Math.min(contextMenu.value.x, window.innerWidth - rect.width - pad))
    const clampedY = Math.max(pad, Math.min(contextMenu.value.y, window.innerHeight - rect.height - pad))
    if (clampedX !== contextMenu.value.x || clampedY !== contextMenu.value.y) {
      contextMenu.value = { x: clampedX, y: clampedY }
    }
  })
}

function handleGlobalPointerDown(event: PointerEvent) {
  if (!contextMenu.value) return
  if (contextMenuRef.value && contextMenuRef.value.contains(event.target as Node)) return
  closeContextMenu()
}

function handleGlobalKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape' && contextMenu.value) {
    closeContextMenu()
  }
}

async function handleClearCacheAndRerender() {
  closeContextMenu()
  if (currentCacheKey) {
    deleteSheetMusicCacheEntry(currentCacheKey)
  }
  await loadSheet({ forceRegenerate: true })
  if (!hasError.value) {
    toast.showSuccess(t('sheetMusic.contextMenu.cacheClearedToast'))
  }
}

async function handleDownloadMusicXml() {
  closeContextMenu()
  const song = player.song
  const artifact = loadedArtifact
  if (!song || !artifact) return

  try {
    let rawXml = artifact.musicXml
    if (!rawXml && artifact.compressedMusicXmlData) {
      rawXml = (await decompressMxlBase64(artifact.compressedMusicXmlData)) ?? ''
    }
    if (!rawXml) {
      toast.showError(t('library.musicXmlDownloadFailed', { message: t('sheetMusic.errors.missingMidiData') }))
      return
    }
    const title = song.title || t('library.downloadFallbackName')
    const baseName = title.replace(/[\\/:*?"<>|]/g, '_').trim() || 'sheet'
    const exportXml = applyMusicXmlExportMetadata(stripIllegalXmlChars(rawXml), title)
    const url = URL.createObjectURL(new Blob([exportXml], { type: 'application/vnd.recordare.musicxml+xml' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${baseName}.musicxml`
    link.click()
    URL.revokeObjectURL(url)
    toast.showSuccess(t('library.musicXmlDownloadSuccess'))
  } catch (error) {
    const sheetError = toSheetMusicError(error)
    const message = sheetError.code ? t(`sheetMusic.errors.${sheetError.code}`, sheetError.values) : sheetError.message
    toast.showError(t('library.musicXmlDownloadFailed', { message }))
  }
}

async function handleApplyAutoPedal(mode: AutoPedalMode) {
  closeContextMenu()
  if (!player.session) return

  if (mode === 'left-pinky') {
    const hasLeftPinky = player.session.notes.some(note => note.hand === 'left' && note.finger === 5 && note.channel !== 9)
    if (!hasLeftPinky) {
      toast.showLoading(t('sheetMusic.contextMenu.pedalAutoFingeringLoading'))
      await player.autoAssignFingers()
      if (player.fingeringError) {
        toast.showError(t('fingerDialog.autoAssignError', { message: player.fingeringError }))
        return
      }
    }
  }

  const result = player.applyTemporaryPedal(mode)
  if (!result.applied) {
    if (result.reason === 'no-left-pinky') {
      toast.showError(t('sheetMusic.contextMenu.pedalNoLeftPinky'))
    } else if (result.reason === 'no-notes') {
      toast.showError(t('sheetMusic.contextMenu.pedalNoNotes'))
    }
    return
  }

  if (mode === 'original') {
    toast.showSuccess(t('sheetMusic.contextMenu.pedalRestored'))
  } else {
    toast.showSuccess(t('sheetMusic.contextMenu.pedalApplied', { count: result.pressCount }))
  }
}

function handleSheetWheel(event: WheelEvent) {
  closeContextMenu()
  if (event.ctrlKey) {
    event.preventDefault()
    event.stopPropagation()
    if (!event.deltaY) return
    const delta = event.deltaY < 0 ? 10 : -10
    settings.setSheetMusicZoomPercent(settings.sheetMusicZoomPercent + delta)
    return
  }
  const session = player.session
  if (!session || !player.canSeek) return

  const useHorizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY)
  const rawDelta = useHorizontal ? event.deltaX : event.deltaY
  const pageHeight = panelRef.value?.clientHeight || panelHeight.value
  const normalizedDelta = normalizeWheelDeltaY(rawDelta, event.deltaMode, pageHeight)
  if (!normalizedDelta) return

  event.preventDefault()
  const windowUs = (3.25 / (session.zoomPercent / 100)) * 1_000_000
  const direction = useHorizontal ? 1 : -1
  const scrollUs = direction * (normalizedDelta / 100) * (windowUs * 0.1)
  const durationUs = player.clock?.seekableDurationUs ?? session.loopState.durationUs ?? 0
  const targetUs = Math.max(-3_000_000, Math.min(durationUs, session.currentUs + scrollUs))
  player.seekToUs(targetUs)
  updatePlaybackWindow()
  updateSheetFollow(true)
}

function toggleExpand() {
  if (props.expanded) {
    settings.patchSettings({ sheetMusicOnly: false, showFallingNotes: true })
  } else {
    settings.setSheetMusicOnly(true)
  }
}

function seekSheetFromDrag(clientX: number) {
  const session = player.session
  const durationUs = player.clock?.seekableDurationUs ?? session?.loopState.durationUs ?? 0
  const viewport = viewportRef.value
  if (!session || !player.canSeek || durationUs <= 0 || !viewport) return

  const deltaX = clientX - sheetDragStartClientX
  const usableWidth = Math.max(viewport.clientWidth, scoreContentWidth.value * sheetScale.value)
  const usPerPixel = durationUs / usableWidth * SHEET_DRAG_SEEK_SENSITIVITY
  const targetUs = Math.max(0, Math.min(durationUs, sheetDragStartUs - deltaX * usPerPixel))
  player.seekToUs(targetUs)
  previewSheetFollowAt(targetUs, durationUs)
}

function handleSheetPointerDown(event: PointerEvent) {
  if (event.pointerType === 'touch') {
    sheetTouchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY })
    event.stopPropagation()
    if (sheetTouchPoints.size === 2) {
      if (sheetDragActive.value) {
        sheetDragActive.value = false
        sheetDragPointerId = null
        player.unblockPlaybackOutput()
      }
      const [first, second] = [...sheetTouchPoints.values()]
      pinchStartDistance = Math.hypot(second.x - first.x, second.y - first.y)
      pinchStartZoom = settings.sheetMusicZoomPercent
      return
    }
    if (sheetTouchPoints.size > 2) return
  }
  if (!player.canSeek || !player.session) return
  if (event.button !== 0 && event.pointerType === 'mouse') return
  sheetDragActive.value = true
  player.blockPlaybackOutput()
  sheetDragPointerId = event.pointerId
  sheetDragStartClientX = event.clientX
  sheetDragStartUs = player.session.currentUs
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function handleSheetPointerMove(event: PointerEvent) {
  if (sheetTouchPoints.has(event.pointerId)) {
    event.stopPropagation()
    sheetTouchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (sheetTouchPoints.size >= 2) {
      if (pinchStartDistance > 0) {
        const [first, second] = [...sheetTouchPoints.values()]
        const distance = Math.hypot(second.x - first.x, second.y - first.y)
        const steps = Math.round((distance / pinchStartDistance - 1) / 0.12)
        settings.setSheetMusicZoomPercent(pinchStartZoom + steps * 10)
      }
      return
    }
  }
  if (!sheetDragActive.value || sheetDragPointerId !== event.pointerId) return
  event.preventDefault()
  seekSheetFromDrag(event.clientX)
}

function endSheetDrag(event?: PointerEvent) {
  const isTrackedTouch = !!event && sheetTouchPoints.has(event.pointerId)
  if (isTrackedTouch && event) {
    sheetTouchPoints.delete(event.pointerId)
    event.stopPropagation()
    if (sheetTouchPoints.size < 2) pinchStartDistance = 0
  }
  if (!sheetDragActive.value || (event && sheetDragPointerId !== event.pointerId)) return
  const viewport = viewportRef.value
  if (event && viewport?.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId)
  sheetDragActive.value = false
  sheetDragPointerId = null
  player.unblockPlaybackOutput()
  updatePlaybackWindow()
  updateSheetFollow(true, true)
}

function playbackLoop() {
  updatePlaybackWindow()
  updateSheetFollow()
  drawCanvasIfNeeded()
  animationFrame = requestAnimationFrame(playbackLoop)
}

function startPlaybackLoop() {
  if (!animationFrame) animationFrame = requestAnimationFrame(playbackLoop)
}

function stopPlaybackLoop() {
  if (animationFrame) cancelAnimationFrame(animationFrame)
  animationFrame = 0
}

function verovioOptions() {
  const showLabels = settings.showSheetMusicNoteLabels
  const isFingerMode = showLabels && isEffectiveFingerHintMode(settings.sheetMusicNoteLabelMode, settings.noteLabelMode)
  return {
    pageHeight: 800,
    pageWidth: 60000,
    scale: 45,
    breaks: 'none',
    header: 'none',
    footer: 'none',
    adjustPageHeight: true,
    pageMarginTop: showLabels ? 30 : 20,
    pageMarginBottom: showLabels ? 20 : 10,
    pageMarginLeft: 100,
    pageMarginRight: 100,
    ...(showLabels ? {
      fingeringScale: isFingerMode ? 0.75 : 0.72,
      spacingLinear: isFingerMode ? 0.28 : 0.34,
      spacingStaff: 14,
    } : {}),
  }
}

async function applyCanvasRender(svgText: string, token: number) {
  const showLabels = settings.showSheetMusicNoteLabels
  const parsed = parseVerovioSvg(svgText, { withNoteLabels: showLabels })
  if (!parsed) throw new SheetMusicError('sheetMusic.errors.generationFailed', 'generationFailed')
  if (token !== requestToken) return

  disposeCanvasRenderer()
  canvasRenderer = new SheetCanvasRenderer(parsed, () => {
    if (token !== requestToken) return
    markCanvasDirty()
  })
  repeatJumps = timemapCursor
    ? extractRepeatJumps(timemapCursor.entries, parsed.notes, parsed.measures, parsed.firstHeaderEndCss)
    : []
  measureIndexById = new Map()
  for (const m of parsed.measures) {
    if (m.id) measureIndexById.set(m.id, m.index)
  }
  activeRepeatJump = findUpcomingRepeatJump(repeatJumps, 0)
  scoreContentWidth.value = parsed.widthCss
  scoreContentHeight.value = parsed.heightCss
  hasRenderedScore.value = true

  await nextTick()
  if (token !== requestToken) return
  syncViewportMetrics()
  resetFollowState()
  updatePlaybackWindow()
  if (currentPlayheadX === 0 && (player.session?.currentUs ?? 0) > 0) {
    currentPlayheadX = proportionalPlayheadX(player.session?.currentUs ?? 0)
  }
  updateSheetFollow(true)
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  canvasRenderer.prewarmTiles([0, 1, 2], sheetScale.value, dpr)
  markCanvasDirty()
  drawCanvasIfNeeded()
  if (!hasEmittedReadyForLoad) {
    hasEmittedReadyForLoad = true
    emit('ready', player.song?.playbackHash ?? player.song?.hash ?? '')
  }
}

async function renderArtifact(nextArtifact: SheetMusicArtifact, token: number) {
  loadedArtifact = nextArtifact
  status.value = { stage: 'rendering', message: 'sheetMusic.progress.renderingVerovio', code: 'renderingVerovio' }
  const verovio = await loadVerovio()
  if (token !== requestToken) return

  disposeCanvasRenderer()
  hasRenderedScore.value = false
  timemapCursor = null
  measureIndexById.clear()
  repeatJumps = []
  activeRepeatJump = null
  verovioOnsetFrames = []
  timeAligner = null
  elementTimeCache.clear()
  scoreContentWidth.value = 0
  scoreContentHeight.value = 0
  currentScrollX = 0
  lastDrawnKey = ''
  resetFollowState()

  toolkit = new verovio.toolkit()
  toolkit.setOptions(verovioOptions())
  if (settings.showSheetMusicNoteLabels) {
    let xml = nextArtifact.musicXml
    if (!xml && nextArtifact.compressedMusicXmlData) {
      xml = (await decompressMxlBase64(nextArtifact.compressedMusicXmlData)) ?? ''
      if (token !== requestToken) return
      if (xml) nextArtifact.musicXml = xml
    }
    if (xml) {
      const cleanXml = dedupeMusicXmlMetronomeDirections(stripIllegalXmlChars(xml))
      nextArtifact.musicXml = cleanXml
      const labeledXml = rewriteMusicXmlWithNoteLabels(cleanXml, settings.sheetMusicNoteLabelMode, {
        noteLabelMode: settings.noteLabelMode,
        customNamesEnabled: settings.customNoteNamesEnabled,
        customNamesText: settings.customNoteNamesText,
        sessionNotes: player.session
          ? (() => {
              const bgIds = getBackgroundTrackIds(player.session.tracks)
              return player.session.notes.filter(note => !bgIds.has(note.trackId))
            })()
          : undefined,
      })
      toolkit.loadData(labeledXml)
    } else if (nextArtifact.compressedMusicXmlData) {
      toolkit.loadZipDataBase64(nextArtifact.compressedMusicXmlData)
    }
  } else if (nextArtifact.compressedMusicXmlData) {
    const decompressed = await decompressMxlBase64(nextArtifact.compressedMusicXmlData)
    if (token !== requestToken) return
    if (decompressed) {
      const cleanXml = dedupeMusicXmlMetronomeDirections(stripIllegalXmlChars(decompressed))
      nextArtifact.musicXml = cleanXml
      toolkit.loadData(cleanXml)
    } else {
      toolkit.loadZipDataBase64(nextArtifact.compressedMusicXmlData)
    }
  } else {
    const cleanXml = dedupeMusicXmlMetronomeDirections(stripIllegalXmlChars(nextArtifact.musicXml))
    nextArtifact.musicXml = cleanXml
    toolkit.loadData(cleanXml)
  }
  const renderedMidi = toolkit.renderToMIDI()
  verovioOnsetFrames = extractVerovioMidiOnsets(renderedMidi)
  rebuildTimeAligner()
  try {
    const rawTimemap = toolkit.renderToTimemap?.({ includeMeasures: true, includeRests: false })
    const normalized = normalizeVerovioTimemap(rawTimemap)
    timemapCursor = normalized.length > 0 ? new SheetTimemapCursor(normalized) : null
  } catch {
    timemapCursor = null
  }
  const svgText = toolkit.renderToSVG(1, {})
  status.value = { stage: 'ready', message: 'sheetMusic.progress.ready', code: 'ready' }

  await applyCanvasRender(svgText, token)
}

function hashPedalOverride(events: ReadonlyArray<{ timeUs: number; value: number }> | null): string {
  if (!events?.length) return '0'
  let hash = 0x811c9dc5
  for (const ev of events) {
    const tMs = Math.round(ev.timeUs / 1000)
    const state = ev.value > 0 ? 1 : 0
    const token = `${tMs}:${state};`
    for (let i = 0; i < token.length; i += 1) {
      hash ^= token.charCodeAt(i)
      hash = Math.imul(hash, 0x01000193)
    }
  }
  return (hash >>> 0).toString(16)
}

async function loadSheet(options: { forceRegenerate?: boolean } = {}) {
  const song = player.song
  if (!song) return
  const token = ++requestToken
  hasEmittedReadyForLoad = false
  resizePointerId = null
  panelResizing.value = false
  previewZoom.value = null
  errorCode.value = null
  errorValues.value = {}
  errorFallback.value = ''
  hasRenderedScore.value = false
  disposeCanvasRenderer()
  timemapCursor = null
  measureIndexById.clear()
  repeatJumps = []
  activeRepeatJump = null
  verovioOnsetFrames = []
  timeAligner = null
  elementTimeCache.clear()
  scoreContentWidth.value = 0
  scoreContentHeight.value = 0
  currentScrollX = 0
  lastDrawnKey = ''
  toolkit = null
  loadedArtifact = null
  resetFollowState()
  status.value = { stage: 'building-model', message: 'sheetMusic.progress.loadingMidiData', code: 'loadingMidiData' }

  try {
    if (song.hasMusicXmlSource) {
      status.value = { stage: 'building-model', message: 'sheetMusic.progress.loadingMusicXmlData', code: 'loadingMusicXmlData' }
      const musicXml = song.musicXmlData ?? await loadSongMusicXmlData(song.id)
      const compressedMusicXmlData = musicXml ? undefined : song.compressedMusicXmlData ?? await loadSongCompressedMusicXmlData(song.id)
      if (musicXml || compressedMusicXmlData) {
        const noteCountsByTrack = new Map<number, number>()
        for (const note of player.session?.notes ?? []) {
          noteCountsByTrack.set(note.trackId, (noteCountsByTrack.get(note.trackId) ?? 0) + 1)
        }
        const allTracks = (player.session?.tracks ?? []).map(tr => ({
          trackId: tr.trackId,
          noteCount: noteCountsByTrack.get(tr.trackId) ?? 0,
        }))
        const includedTrackIds = includedSheetTrackIds.value
        const pedalMode = player.temporaryPedalMode
        const needsTrackFilter = allTracks.length > 0 && includedTrackIds.length < allTracks.length
        const needsPedalOverride = pedalMode !== 'original'
        const pedalOverride = !needsPedalOverride
          ? null
          : (player.session?.controlChanges ?? [])
              .filter(cc => cc.controllerNumber === 64)
              .map(cc => ({ timeUs: cc.timeUs, value: cc.value }))
        const pedalSig = needsPedalOverride ? hashPedalOverride(pedalOverride) : 'orig'
        currentCacheKey = `${song.id}:sheet-source:musicxml:${song.notationHash ?? 'unknown'}:tracks=${sheetTrackSignature.value || 'none'}:pedal=${pedalMode}:ps=${pedalSig}`
        if (needsTrackFilter || needsPedalOverride) {
          let xml = musicXml ?? (compressedMusicXmlData ? await decompressMxlBase64(compressedMusicXmlData) : null)
          if (token !== requestToken) return
          if (xml) {
            xml = stripIllegalXmlChars(xml)
            if (needsTrackFilter) {
              xml = filterMusicXmlByIncludedTracks(xml, allTracks, includedTrackIds)
            }
            if (needsPedalOverride && pedalOverride) {
              const firstTempo = player.session?.tempoMap?.[0]
              const fallbackBpm = firstTempo ? microsecondsPerQuarterToBpm(firstTempo.microsecondsPerQuarter) : 120
              xml = applyPedalOverrideToMusicXml(xml, pedalOverride, fallbackBpm)
            }
            await renderArtifact({
              cacheKey: currentCacheKey,
              musicXml: xml,
              compressedMusicXmlData: undefined,
              warnings: [],
              stats: { staffCount: 0, voiceCount: 0, noteCount: song.noteCount },
            }, token)
            return
          }
        }
        await renderArtifact({
          cacheKey: currentCacheKey,
          musicXml: musicXml ?? '',
          compressedMusicXmlData,
          warnings: [],
          stats: { staffCount: 0, voiceCount: 0, noteCount: song.noteCount },
        }, token)
        return
      }
    }

    const data = song.data ?? song.midiData ?? await loadSongMidiData(song.id)
    if (!data) throw new SheetMusicError('sheetMusic.errors.missingMidiData', 'missingMidiData')
    const includedTrackIds = includedSheetTrackIds.value
    const pedalMode = player.temporaryPedalMode
    const pedalOverride = pedalMode === 'original'
      ? null
      : (player.session?.controlChanges ?? [])
          .filter(cc => cc.controllerNumber === 64)
          .map(cc => ({ timeUs: cc.timeUs, value: cc.value }))
    const pedalSig = pedalMode === 'original' ? 'orig' : hashPedalOverride(pedalOverride)
    const cacheKey = `${song.playbackHash ?? song.hash}:sheet-v36:tracks=${sheetTrackSignature.value || 'none'}:pedal=${pedalMode}:ps=${pedalSig}`
    currentCacheKey = cacheKey
    const generated = await generateSheetMusic(cacheKey, base64ToBuffer(data), progress => {
      if (token === requestToken) status.value = progress
    }, { includedTrackIds, pedalOverride, forceRegenerate: options.forceRegenerate })
    if (token !== requestToken) return
    await renderArtifact(generated, token)
  } catch (error) {
    if (token !== requestToken) return
    const sheetError = toSheetMusicError(error)
    errorCode.value = sheetError.code
    errorValues.value = sheetError.values
    errorFallback.value = sheetError.message
    status.value = { stage: 'error', message: sheetError.message }
  }
}

watch(() => [player.song?.playbackHash ?? player.song?.hash, player.song?.notationHash, sheetTrackSignature.value, player.temporaryPedalVersion], () => {
  void loadSheet()
}, { immediate: true })

watch([sheetScale, () => settings.sheetMusicCentered, () => props.expanded, scoreContentWidth], () => {
  if (previewZoom.value !== null) {
    allowZoomRasters = false
    if (zoomRasterTimer) window.clearTimeout(zoomRasterTimer)
    zoomRasterTimer = window.setTimeout(() => {
      allowZoomRasters = true
      markCanvasDirty()
    }, 80)
  } else {
    allowZoomRasters = true
    if (zoomRasterTimer) {
      window.clearTimeout(zoomRasterTimer)
      zoomRasterTimer = 0
    }
  }
  syncViewportMetrics()
  updateSheetFollow(true)
  markCanvasDirty()
}, { flush: 'post' })

watch(
  () => [
    settings.showSheetMusicNoteLabels,
    settings.sheetMusicNoteLabelMode,
    settings.noteLabelMode,
    settings.customNoteNamesEnabled,
    settings.customNoteNamesText,
  ],
  () => {
    if (!loadedArtifact || loading.value || hasError.value) return
    void renderArtifact(loadedArtifact, ++requestToken)
  },
)

watch(
  () => player.session?.notes,
  () => {
    if (!verovioOnsetFrames.length) return
    rebuildTimeAligner()
    resetFollowState()
    updatePlaybackWindow()
    updateSheetFollow(true)
  },
)

watch(
  () => player.session?.fingeringVersion,
  () => {
    if (!loadedArtifact || loading.value || hasError.value) return
    if (!settings.showSheetMusicNoteLabels || !isEffectiveFingerHintMode(settings.sheetMusicNoteLabelMode, settings.noteLabelMode)) return
    void renderArtifact(loadedArtifact, ++requestToken)
  },
)

onMounted(() => {
  window.addEventListener('resize', updateViewportHeight)
  window.addEventListener('pointerdown', handleGlobalPointerDown, true)
  window.addEventListener('keydown', handleGlobalKeyDown)
  window.addEventListener('blur', closeContextMenu)
  if (!viewportRef.value) return
  resizeObserver = new ResizeObserver(([entry]) => {
    sheetViewportHeight.value = entry.contentRect.height
    syncViewportMetrics()
    updateSheetFollow(true)
    drawCanvasIfNeeded()
  })
  resizeObserver.observe(viewportRef.value)
})

startPlaybackLoop()

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateViewportHeight)
  window.removeEventListener('pointerdown', handleGlobalPointerDown, true)
  window.removeEventListener('keydown', handleGlobalKeyDown)
  window.removeEventListener('blur', closeContextMenu)
  closeContextMenu()
  requestToken++
  resizePointerId = null
  panelResizing.value = false
  stopPlaybackLoop()
  endSheetDrag()
  resizeObserver?.disconnect()
  clearHighlights()
  disposeCanvasRenderer()
})
</script>

<template>
  <section
    ref="panelRef"
    class="sheet-panel"
    :class="{ expanded: props.expanded }"
    :style="{ height: props.expanded ? undefined : `${displayedPanelHeight}px`, '--sheet-paper': resolvedSheetTheme.backgroundColor, '--sheet-paper-opacity': resolvedSheetTheme.backgroundOpacity }"
    :aria-label="t('sheetMusic.aria')"
  >
    <div v-if="!loading && !errorMessage" class="sheet-controls" @pointerdown.stop>
      <button
        type="button"
        class="sheet-ctrl-btn"
        :title="t('sheetMusic.zoomOut')"
        :aria-label="t('sheetMusic.zoomOut')"
        :disabled="settings.sheetMusicZoomPercent <= 70"
        @click="settings.setSheetMusicZoomPercent(settings.sheetMusicZoomPercent - 10)"
      >
        <i class="fa-solid fa-magnifying-glass-minus" aria-hidden="true" />
      </button>
      <button type="button" class="sheet-zoom-value" :title="t('sheetMusic.resetZoom')" :aria-label="t('sheetMusic.resetZoom')" @click="resetPanelSize">{{ sheetZoom }}%</button>
      <button
        type="button"
        class="sheet-ctrl-btn"
        :title="t('sheetMusic.zoomIn')"
        :aria-label="t('sheetMusic.zoomIn')"
        :disabled="settings.sheetMusicZoomPercent >= 220"
        @click="settings.setSheetMusicZoomPercent(settings.sheetMusicZoomPercent + 10)"
      >
        <i class="fa-solid fa-magnifying-glass-plus" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="sheet-ctrl-btn"
        v-if="!props.hideExpand"
        :class="{ active: props.expanded }"
        :title="props.expanded ? t('sheetMusic.collapse') : t('sheetMusic.expand')"
        :aria-label="props.expanded ? t('sheetMusic.collapse') : t('sheetMusic.expand')"
        @click="toggleExpand"
      >
        <i :class="props.expanded ? 'fa-solid fa-compress' : 'fa-solid fa-expand'" aria-hidden="true" />
      </button>
    </div>
    <div
      ref="viewportRef"
      class="sheet-viewport"
      :class="{ dragging: sheetDragActive }"
      @touchstart.stop
      @touchmove.stop
      @touchend.stop
      @touchcancel.stop
      @pointerdown="handleSheetPointerDown"
      @pointermove="handleSheetPointerMove"
      @pointerup="endSheetDrag"
      @pointercancel="endSheetDrag"
      @lostpointercapture="endSheetDrag"
      @wheel="handleSheetWheel"
      @contextmenu.prevent="openContextMenu"
    >
      <div v-if="loading" class="sheet-message">
        <span class="spinner" />
        <span>{{ statusMessage }}</span>
      </div>
      <div v-else-if="errorMessage" class="sheet-message error">
        <span>{{ t('sheetMusic.errorDisplay', { message: errorMessage }) }}</span>
        <button type="button" @click="() => loadSheet()">{{ t('sheetMusic.retry') }}</button>
      </div>
      <canvas v-show="!loading && !errorMessage" ref="canvasRef" class="sheet-canvas" />
    </div>
    <div
      v-if="!props.expanded && !loading && !errorMessage && scoreContentHeight > 0"
      class="sheet-resize-handle"
      :class="{ resizing: panelResizing }"
      role="separator"
      aria-orientation="horizontal"
      tabindex="0"
      :aria-valuemin="128"
      :aria-valuemax="maxPanelHeight"
      :aria-valuenow="displayedPanelHeight"
      :title="t('settings.shortcutActions.adjustSheetMusicSize')"
      :aria-label="t('settings.shortcutActions.adjustSheetMusicSize')"
      @pointerdown.stop="startPanelResize"
      @pointermove.stop="resizeMove"
      @pointerup.stop="resizeEnd"
      @pointercancel.stop="resizeEnd"
      @lostpointercapture.stop="resizeEnd"
      @dblclick.stop="resetPanelSize"
      @keydown.up.stop.prevent="adjustPanelHeight(-10)"
      @keydown.down.stop.prevent="adjustPanelHeight(10)"
      @keydown.home.stop.prevent="adjustPanelHeight(128 - displayedPanelHeight)"
      @keydown.end.stop.prevent="adjustPanelHeight(maxPanelHeight - displayedPanelHeight)"
      @keydown.enter.stop.prevent="resetPanelSize"
    />
    <Teleport to="body">
      <div
        v-if="contextMenu"
        ref="contextMenuRef"
        class="sheet-context-menu"
        role="menu"
        :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
        @contextmenu.prevent
      >
        <button type="button" class="sheet-ctx-item" role="menuitem" @click="handleClearCacheAndRerender">
          <i class="fa-solid fa-rotate-right sheet-ctx-icon" aria-hidden="true" />
          <span>{{ t('sheetMusic.contextMenu.clearCacheRerender') }}</span>
        </button>
        <button
          type="button"
          class="sheet-ctx-item"
          :disabled="loading || hasError || !hasRenderedScore"
          role="menuitem"
          @click="handleDownloadMusicXml"
        >
          <i class="fa-solid fa-download sheet-ctx-icon" aria-hidden="true" />
          <span>{{ t('sheetMusic.contextMenu.downloadMusicXml') }}</span>
        </button>
        <div class="sheet-ctx-divider" />
        <div class="sheet-ctx-header">{{ t('sheetMusic.contextMenu.autoPedalSection') }}</div>
        <button
          type="button"
          class="sheet-ctx-item"
          :class="{ active: player.temporaryPedalMode === 'measure' }"
          role="menuitemradio"
          :aria-checked="player.temporaryPedalMode === 'measure'"
          @click="handleApplyAutoPedal('measure')"
        >
          <i class="fa-solid fa-table-columns sheet-ctx-icon" aria-hidden="true" />
          <span class="sheet-ctx-label">{{ t('sheetMusic.contextMenu.pedalMeasure') }}</span>
          <i v-if="player.temporaryPedalMode === 'measure'" class="fa-solid fa-check sheet-ctx-check" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="sheet-ctx-item"
          :class="{ active: player.temporaryPedalMode === 'left-pinky' }"
          role="menuitemradio"
          :aria-checked="player.temporaryPedalMode === 'left-pinky'"
          @click="handleApplyAutoPedal('left-pinky')"
        >
          <i class="fa-solid fa-hand sheet-ctx-icon" aria-hidden="true" />
          <span class="sheet-ctx-label">{{ t('sheetMusic.contextMenu.pedalLeftPinky') }}</span>
          <i v-if="player.temporaryPedalMode === 'left-pinky'" class="fa-solid fa-check sheet-ctx-check" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="sheet-ctx-item"
          :class="{ active: player.temporaryPedalMode === 'smart-harmony' }"
          role="menuitemradio"
          :aria-checked="player.temporaryPedalMode === 'smart-harmony'"
          @click="handleApplyAutoPedal('smart-harmony')"
        >
          <i class="fa-solid fa-wand-magic-sparkles sheet-ctx-icon" aria-hidden="true" />
          <span class="sheet-ctx-label">{{ t('sheetMusic.contextMenu.pedalSmart') }}</span>
          <i v-if="player.temporaryPedalMode === 'smart-harmony'" class="fa-solid fa-check sheet-ctx-check" aria-hidden="true" />
        </button>
        <div class="sheet-ctx-divider" />
        <button
          type="button"
          class="sheet-ctx-item"
          :disabled="player.temporaryPedalMode === 'original'"
          role="menuitem"
          @click="handleApplyAutoPedal('original')"
        >
          <i class="fa-solid fa-clock-rotate-left sheet-ctx-icon" aria-hidden="true" />
          <span>{{ t('sheetMusic.contextMenu.pedalOriginal') }}</span>
        </button>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.sheet-panel {
  position: relative;
  z-index: 6;
  min-width: 0;
  min-height: 128px;
  max-height: 56dvh;
  background: transparent;
  border-bottom: 1px solid var(--color-border-default);
  box-shadow: var(--shadow-sm);
  overflow: visible;
}

.sheet-panel::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  background: var(--sheet-paper);
  opacity: var(--sheet-paper-opacity, 1);
}

.sheet-resize-handle {
  position: absolute;
  z-index: 12;
  bottom: 0;
  left: 0;
  right: 0;
  display: grid;
  width: 100%;
  height: 22px;
  place-items: center;
  transform: translateY(50%);
  cursor: ns-resize;
  touch-action: none;
  user-select: none;
  transition: opacity 160ms ease;
}

.sheet-resize-handle::before,
.sheet-resize-handle::after {
  grid-area: 1 / 1;
  content: '';
}

.sheet-resize-handle::before {
  box-sizing: border-box;
  width: 48px;
  height: 12px;
  border: 1px solid #94a3b8;
  border-radius: 999px;
  background: linear-gradient(180deg, #ffffff, #e2e8f0);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.25);
  transition:
    width 260ms cubic-bezier(0.22, 1, 0.36, 1),
    height 180ms ease,
    border-radius 220ms ease,
    background-color 160ms ease,
    border-color 160ms ease,
    box-shadow 180ms ease;
}

.sheet-resize-handle::after {
  width: 24px;
  height: 3px;
  border-radius: 999px;
  background: #64748b;
  transition:
    width 240ms cubic-bezier(0.22, 1, 0.36, 1),
    background-color 160ms ease,
    box-shadow 180ms ease;
}

.sheet-resize-handle:hover::before,
.sheet-resize-handle:active::before,
.sheet-resize-handle:focus-visible::before,
.sheet-resize-handle.resizing::before {
  width: 100%;
  border-radius: 0;
  border-color: var(--color-accent-blue);
  border-left-color: transparent;
  border-right-color: transparent;
  background: color-mix(in srgb, var(--color-bg-elevated) 84%, var(--color-accent-blue) 16%);
  box-shadow: 0 3px 10px rgba(0, 0, 0, 0.32), 0 0 0 1px color-mix(in srgb, var(--color-accent-blue) 28%, transparent);
}

.sheet-resize-handle:hover::after,
.sheet-resize-handle:active::after,
.sheet-resize-handle:focus-visible::after,
.sheet-resize-handle.resizing::after {
  width: 56px;
  background: var(--color-accent-blue);
  box-shadow: 0 0 8px color-mix(in srgb, var(--color-accent-blue) 55%, transparent);
}

.sheet-resize-handle:focus-visible {
  outline: none;
}

.sheet-resize-handle:focus-visible::before {
  outline: 2px solid var(--color-accent-blue);
  outline-offset: 2px;
}

@media (pointer: coarse), (hover: none) {
  .sheet-resize-handle {
    left: 50%;
    right: auto;
    width: 104px;
    height: 48px;
    transform: translate(-50%, 50%);
    opacity: 1;
  }

  .sheet-resize-handle::before {
    width: 88px;
    height: 26px;
    border-radius: 999px;
  }

  .sheet-resize-handle:active::before,
  .sheet-resize-handle.resizing::before {
    width: 96px;
    border-radius: 999px;
    border-left-color: var(--color-accent-blue);
    border-right-color: var(--color-accent-blue);
  }

  .sheet-resize-handle::after {
    width: 44px;
    height: 5px;
  }
}

@media (hover: hover) and (pointer: fine) {
  .sheet-resize-handle {
    left: 0;
    right: 0;
    width: 100%;
    height: 22px;
    transform: translateY(50%);
    opacity: 0.6;
  }

  .sheet-resize-handle::before {
    width: 48px;
    height: 12px;
    transition:
      width var(--sheet-handle-morph-duration, 0.9s) cubic-bezier(0.25, 0.8, 0.25, 1),
      height 380ms ease,
      border-radius var(--sheet-handle-morph-duration, 0.9s) ease,
      background-color 200ms ease,
      border-color 200ms ease,
      box-shadow 260ms ease;
  }

  .sheet-resize-handle::after {
    width: 24px;
    height: 3px;
  }

  .sheet-resize-handle:hover,
  .sheet-resize-handle:active,
  .sheet-resize-handle:focus-visible,
  .sheet-resize-handle.resizing {
    opacity: 1;
  }

  .sheet-resize-handle:hover::before,
  .sheet-resize-handle:active::before,
  .sheet-resize-handle:focus-visible::before,
  .sheet-resize-handle.resizing::before {
    width: 100%;
    height: 12px;
    border-radius: 0;
    border-color: #334155;
    border-left-color: #334155;
    border-right-color: #334155;
    background: linear-gradient(180deg, #ffffff, #e2e8f0);
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.6);
  }

  .sheet-resize-handle:hover::after,
  .sheet-resize-handle:active::after,
  .sheet-resize-handle:focus-visible::after,
  .sheet-resize-handle.resizing::after {
    width: 72px;
    height: 3px;
    background: #475569;
    box-shadow: none;
  }
}

.sheet-panel.expanded {
  height: 100%;
  max-height: none;
  border-bottom: none;
  box-shadow: none;
}

.sheet-controls {
  position: absolute;
  top: 6px;
  right: 8px;
  z-index: 20;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 4px;
  border-radius: 6px;
  background: var(--color-bg-tooltip);
  color: var(--color-text-primary);
  border: 1px solid var(--color-border-default);
  box-shadow: var(--shadow-md);
}

.sheet-ctrl-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font-size: 11px;
  cursor: pointer;
}

.sheet-ctrl-btn:hover:not(:disabled) {
  background: var(--color-row-hover);
}

.sheet-ctrl-btn.active {
  background: color-mix(in srgb, var(--color-accent-blue) 26%, transparent);
  color: var(--color-accent-amber);
}

.sheet-ctrl-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.sheet-zoom-value {
  min-width: 36px;
  text-align: center;
  font: 600 11px/1 system-ui, sans-serif;
  user-select: none;
  padding: 0;
  border: 0;
  color: inherit;
  background: transparent;
  cursor: pointer;
}

.sheet-zoom-value:hover {
  text-decoration: underline;
}

@media (pointer: coarse) {
  .sheet-ctrl-btn {
    width: 44px;
    height: 44px;
    font-size: 14px;
  }

  .sheet-controls {
    gap: 4px;
  }

  .sheet-zoom-value {
    min-width: 44px;
    min-height: 44px;
  }
}

.sheet-panel.expanded .sheet-controls {
  top: auto;
  bottom: 8px;
  right: 8px;
}

.sheet-viewport {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  direction: ltr;
  cursor: grab;
  touch-action: none;
  contain: layout style paint;
}

.sheet-viewport.dragging {
  cursor: grabbing;
}

.sheet-canvas {
  display: block;
  width: 100%;
  height: 100%;
}

.sheet-message {
  width: 100%;
  height: 100%;
  min-height: 128px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: #334155;
  font-size: 13px;
  font-weight: 600;
}

.sheet-message.error {
  color: #991b1b;
}

.sheet-message button {
  border: 1px solid rgba(153, 27, 27, 0.25);
  border-radius: 6px;
  background: #fff;
  color: #991b1b;
  padding: 6px 10px;
  font-weight: 700;
  cursor: pointer;
}

.spinner {
  width: 18px;
  height: 18px;
  border: 3px solid color-mix(in srgb, var(--color-accent-blue) 20%, transparent);
  border-top-color: var(--color-accent-blue);
  border-radius: 999px;
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.sheet-context-menu {
  position: fixed;
  z-index: 2500;
  min-width: 248px;
  max-width: 320px;
  padding: 6px;
  border-radius: 10px;
  background: var(--color-bg-elevated-2, #1f2937);
  border: 1px solid var(--color-border-default, rgba(255, 255, 255, 0.14));
  box-shadow: var(--shadow-lg, 0 12px 32px rgba(0, 0, 0, 0.45));
  color: var(--color-text-primary, #f8fafc);
  font-size: 13px;
  user-select: none;
}

.sheet-ctx-header {
  padding: 5px 10px 4px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: var(--color-text-secondary, #94a3b8);
}

.sheet-ctx-divider {
  height: 1px;
  margin: 5px 4px;
  background: var(--color-border-subtle, rgba(255, 255, 255, 0.1));
}

.sheet-ctx-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-primary, #f8fafc);
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}

.sheet-ctx-item:hover:not(:disabled) {
  background: color-mix(in srgb, var(--color-accent-blue) 18%, transparent);
}

.sheet-ctx-item.active {
  background: color-mix(in srgb, var(--color-accent-blue) 26%, transparent);
  color: var(--color-text-primary);
}

.sheet-ctx-item:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.sheet-ctx-icon {
  width: 15px;
  text-align: center;
  flex-shrink: 0;
  color: var(--color-text-secondary, #94a3b8);
}

.sheet-ctx-item.active .sheet-ctx-icon,
.sheet-ctx-check {
  color: var(--color-accent-blue);
}

.sheet-ctx-label {
  flex: 1 1 auto;
  min-width: 0;
}

.sheet-ctx-check {
  margin-left: auto;
  flex-shrink: 0;
  font-size: 12px;
}
</style>
