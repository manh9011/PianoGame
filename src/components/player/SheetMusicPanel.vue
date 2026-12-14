<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlayerStore } from '../../stores/playerStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { getTempoPointAtMicroseconds, microsecondsPerQuarterToBpm } from '../../modules/midi/midiTempo'
import { base64ToBuffer, loadSongCompressedMusicXmlData, loadSongMidiData, loadSongMusicXmlData } from '../../modules/library/songLibrary'
import { generateSheetMusic } from '../../modules/sheet/sheetMusicClient'
import { loadVerovio } from '../../modules/sheet/verovioLoader'
import { getSheetTrackIds, getSheetTrackSelectionKey } from '../../modules/game/trackProperties'
import { SheetMusicError, toSheetMusicError } from '../../modules/sheet/sheetTypes'
import type { SheetErrorCode, SheetGenerationProgress, SheetMessageValues, SheetMusicArtifact } from '../../modules/sheet/sheetTypes'

const emit = defineEmits<{
  ready: []
}>()

const { t } = useI18n()
const player = usePlayerStore()
const settings = useSettingsStore()
const viewportRef = ref<HTMLElement | null>(null)
const stageRef = ref<HTMLElement | null>(null)
const measureHighlightRef = ref<HTMLElement | null>(null)
const svgMarkup = ref('')
const status = ref<SheetGenerationProgress>({ stage: 'idle', message: 'sheetMusic.progress.preparing', code: 'preparing' })
const errorCode = ref<SheetErrorCode | null>(null)
const errorValues = ref<SheetMessageValues>({})
const errorFallback = ref('')
const artifact = ref<SheetMusicArtifact | null>(null)
const panelHeight = ref(128)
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

type StaffSymbol = { id: string; x: number; width: number; scale: number; y: number; left: number }
const staffLines = ref<number[]>([])
const headerSymbols = ref<Array<{ id: string; transform: string }>>([])
const headerWidth = ref(0)
const firstHeaderEnd = ref(0)
const lineEnd = ref(0)
let symbolColumns: StaffSymbol[][][] = []
let headerFromX = Infinity
let headerUntilX = -Infinity

function indexStaffHeaders() {
  const svg = scoreSvgElement
  if (!svg) return
  const origin = svg.getBoundingClientRect()
  const first = svg.querySelector('.measure')
  const lines = Array.from(first?.querySelectorAll('.staff > path') ?? [])
  staffLines.value = lines.map(line => line.getBoundingClientRect().top - origin.top)
  firstHeaderEnd.value = 0
  headerFromX = Infinity
  symbolColumns = ['clef', 'keySig', 'meterSig'].map(name => {
    const rows: StaffSymbol[][] = []
    for (const symbol of svg.querySelectorAll<SVGGElement>(`.staff .${name}`)) {
      const staff = symbol.closest('.staff')
      const measure = staff?.closest('.measure')
      const matrix = symbol.getScreenCTM()
      if (!staff || !measure || !matrix || !symbol.id) continue
      const row = Array.from(measure.querySelectorAll('.staff')).indexOf(staff)
      const rect = symbol.getBoundingClientRect()
      const x = (rect.width ? rect.left : staff.getBoundingClientRect().left) - origin.left
      if (measure === first && !symbol.closest('.layer') && rect.width) {
        firstHeaderEnd.value = Math.max(firstHeaderEnd.value, rect.right - origin.left)
      }
      const changes = rows[row] ??= []
      if (name === 'clef' && changes.length) {
        const last = document.getElementById(changes[changes.length - 1].id)
        const glyph = symbol.querySelector('use')?.href.baseVal
        if (glyph && glyph === last?.querySelector('use')?.href.baseVal) continue
      }
      changes.push({ id: symbol.id, x, width: rect.width, scale: matrix.a, y: matrix.f - origin.top, left: rect.left - matrix.e })
    }
    return rows
  })
  updateStaffHeader(0)
}

function updateStaffHeader(x: number) {
  if (!symbolColumns.length) return
  const position = Math.max(firstHeaderEnd.value, x)
  if (position >= headerFromX && position < headerUntilX) return
  // Reuse the header between notation changes, including after a backward seek.
  headerFromX = -Infinity
  headerUntilX = Infinity
  const visible = []
  let left = 7
  for (const column of symbolColumns) {
    let width = 0
    for (const changes of column) {
      if (!changes) continue
      let index = changes.length - 1
      while (index >= 0 && changes[index].x > position) index--
      const symbol = changes[index]
      headerFromX = Math.max(headerFromX, symbol?.x ?? -Infinity)
      headerUntilX = Math.min(headerUntilX, changes[index + 1]?.x ?? Infinity)
      if (!symbol?.width) continue
      const transform = `translate(${left - symbol.left} ${symbol.y}) scale(${symbol.scale})`
      visible.push({ id: symbol.id, transform })
      width = Math.max(width, symbol.width)
    }
    if (width) left += width + 8
  }
  headerWidth.value = visible.length ? Math.max(72, Math.ceil(left)) : 0
  headerSymbols.value = visible
}

let toolkit: Awaited<ReturnType<typeof loadVerovio>>['toolkit']['prototype'] | null = null
let requestToken = 0
let animationFrame = 0
let activeNoteIds: string[] = []
let currentMeasureElement: Element | null = null
let scoreSvgElement: SVGSVGElement | null = null
let scoreContentWidth = 0
let currentPlayheadX = 0
let lastAnchorOnsetMs = -Infinity
let lastPlaybackUs = 0
let resizeObserver: ResizeObserver | null = null
let sheetDragPointerId: number | null = null
let sheetDragStartClientX = 0
let sheetDragStartUs = 0

function clearHighlights() {
  for (const id of activeNoteIds) {
    const element = document.getElementById(id)
    element?.classList.remove('sheet-playing-note')
  }
  activeNoteIds = []
}

function findMeasureElement(element: Element) {
  let node: Element | null = element
  while (node && node !== scoreSvgElement) {
    if (node.classList?.contains('measure')) return node
    node = node.parentElement
  }
  return null
}

function updateMeasureHighlight(measureElement: Element, stageRect: DOMRect) {
  const highlight = measureHighlightRef.value
  if (!highlight || !scoreSvgElement || measureElement === currentMeasureElement) return

  currentMeasureElement = measureElement
  const rect = measureElement.getBoundingClientRect()
  highlight.style.transform = `translateX(${rect.left - stageRect.left}px)`
  highlight.style.top = '0px'
  highlight.style.width = `${rect.width}px`
  highlight.style.height = `${stageRect.height}px`
  highlight.style.opacity = '1'
}

function resetFollowState() {
  currentPlayheadX = 0
  lastAnchorOnsetMs = -Infinity
  currentMeasureElement = null
  clearHighlights()
  if (measureHighlightRef.value) measureHighlightRef.value.style.opacity = '0'
}

function hideMeasureHighlight() {
  currentMeasureElement = null
  if (measureHighlightRef.value) measureHighlightRef.value.style.opacity = '0'
}

function updatePlaybackWindow() {
  if (!toolkit || !stageRef.value || !scoreSvgElement) return
  const currentUs = player.session?.currentUs ?? Number.NEGATIVE_INFINITY

  if (!Number.isFinite(currentUs) || currentUs < 0) {
    lastPlaybackUs = currentUs
    resetFollowState()
    return
  }

  if (currentUs < lastPlaybackUs - 50_000) resetFollowState()
  lastPlaybackUs = currentUs

  const currentMs = Math.round(currentUs / 1000)
  const currentElements = toolkit.getElementsAtTime(currentMs)
  clearHighlights()
  if (!currentElements || currentElements.page === 0 || !currentElements.notes?.length) {
    hideMeasureHighlight()
    return
  }

  const onsetToleranceMs = 3
  const timedElements: Array<{ id: string; element: Element; onset: number }> = []
  for (const id of currentElements.notes) {
    const baseId = id.replace(/-rend\d+$/, '')
    const element = document.getElementById(baseId)
    if (!element) continue

    let onset = -1
    try {
      onset = Number(toolkit.getTimeForElement(id))
      // Fallback to baseId if the toolkit doesn't have the expanded ID
      if (onset < 0) onset = Number(toolkit.getTimeForElement(baseId))
    } catch {
      onset = -1
    }
    
    // If we only got the first pass onset (e.g. 10000) while current is 50000, it's still <= currentMs + tol
    if (!Number.isFinite(onset) || onset < 0 || onset > currentMs + onsetToleranceMs) continue

    timedElements.push({ id, element, onset })
    element.classList.add('sheet-playing-note')
    // We add baseId so we can clear the class later
    activeNoteIds.push(baseId)
  }

  const validOnsets = timedElements.map(item => item.onset)
  if (!validOnsets.length) {
    hideMeasureHighlight()
    return
  }

  const latestOnset = Math.max(...validOnsets)

  const anchorItems = timedElements.filter(item => item.onset >= 0 && Math.abs(item.onset - latestOnset) <= onsetToleranceMs)
  if (!anchorItems.length) return

  const stageRect = stageRef.value.getBoundingClientRect()
  const noteRects = anchorItems.map(item => item.element.getBoundingClientRect())
  const left = Math.min(...noteRects.map(rect => rect.left))
  const right = Math.max(...noteRects.map(rect => rect.right))
  const candidateX = (left + right) / 2 - stageRect.left

  if (candidateX < currentPlayheadX - 50) {
    // Large jump backwards means a repeat occurred
    currentPlayheadX = candidateX
    lastAnchorOnsetMs = latestOnset
  } else if (latestOnset > lastAnchorOnsetMs + onsetToleranceMs) {
    lastAnchorOnsetMs = latestOnset
    currentPlayheadX = Math.max(currentPlayheadX, candidateX)
  } else {
    currentPlayheadX = Math.max(currentPlayheadX, candidateX)
  }

  const measureElement = findMeasureElement(anchorItems[0].element)
  if (measureElement) updateMeasureHighlight(measureElement, stageRect)
}

function updatePanelHeight() {
  const svgHeight = scoreSvgElement?.getBoundingClientRect().height ?? 0
  if (!svgHeight) return
  const maxHeight = Math.max(128, Math.floor(window.innerHeight * 0.42))
  panelHeight.value = Math.min(maxHeight, Math.max(128, Math.ceil(svgHeight + 4)))
}

function updateSheetFollow(force = false, allowDuringDrag = false) {
  if (sheetDragActive.value && !allowDuringDrag) return
  const viewport = viewportRef.value
  if (!viewport || !scoreSvgElement) return

  updateStaffHeader(currentPlayheadX)
  const targetScrollLeft = sheetScrollTarget(viewport, currentPlayheadX)
  if (force || Math.abs(targetScrollLeft - viewport.scrollLeft) < 3) viewport.scrollLeft = targetScrollLeft
  else viewport.scrollLeft += (targetScrollLeft - viewport.scrollLeft) * 0.18
  updateStaffLines(viewport)
}

function updateStaffLines(viewport: HTMLElement) {
  const start = settings.sheetMusicCentered ? viewport.clientWidth / 2 + firstHeaderEnd.value - viewport.scrollLeft : 0
  lineEnd.value = Math.max(headerWidth.value, start)
}

function sheetScrollTarget(viewport: HTMLElement, x: number) {
  // The half-viewport spacers cancel the center anchor in score coordinates.
  const offset = settings.sheetMusicCentered ? 0 : Math.max(headerWidth.value + 12, viewport.clientWidth * 0.35) + firstHeaderEnd.value - headerWidth.value
  return Math.max(0, Math.min(viewport.scrollWidth - viewport.clientWidth, x - offset))
}

function previewSheetFollowAt(timeUs: number, durationUs: number) {
  const viewport = viewportRef.value
  if (!viewport || !scoreSvgElement || durationUs <= 0) return

  const progressX = Math.max(0, Math.min(1, timeUs / durationUs)) * scoreContentWidth
  updateStaffHeader(progressX)
  viewport.scrollLeft = sheetScrollTarget(viewport, progressX)
  updateStaffLines(viewport)
}

function seekSheetFromDrag(clientX: number) {
  const session = player.session
  const durationUs = player.clock?.seekableDurationUs ?? session?.loopState.durationUs ?? 0
  const viewport = viewportRef.value
  if (!session || !player.canSeek || durationUs <= 0 || !viewport) return

  const deltaX = clientX - sheetDragStartClientX
  const usableWidth = Math.max(viewport.clientWidth, scoreContentWidth)
  const usPerPixel = durationUs / usableWidth * SHEET_DRAG_SEEK_SENSITIVITY
  const targetUs = Math.max(0, Math.min(durationUs, sheetDragStartUs - deltaX * usPerPixel))
  player.seekToUs(targetUs)
  previewSheetFollowAt(targetUs, durationUs)
}

function handleSheetPointerDown(event: PointerEvent) {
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
  if (!sheetDragActive.value || sheetDragPointerId !== event.pointerId) return
  event.preventDefault()
  seekSheetFromDrag(event.clientX)
}

function endSheetDrag(event?: PointerEvent) {
  if (!sheetDragActive.value) return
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
  animationFrame = requestAnimationFrame(playbackLoop)
}

function startPlaybackLoop() {
  if (!animationFrame) animationFrame = requestAnimationFrame(playbackLoop)
}

function stopPlaybackLoop() {
  if (animationFrame) cancelAnimationFrame(animationFrame)
  animationFrame = 0
}

async function renderArtifact(nextArtifact: SheetMusicArtifact, token: number) {
  status.value = { stage: 'rendering', message: 'sheetMusic.progress.renderingVerovio', code: 'renderingVerovio' }
  const verovio = await loadVerovio()
  if (token !== requestToken) return

  toolkit = new verovio.toolkit()
  toolkit.setOptions({
    pageHeight: 800,
    pageWidth: 60000,
    scale: 45,
    breaks: 'none',
    header: 'none',
    footer: 'none',
    adjustPageHeight: true,
    pageMarginTop: 10,
    pageMarginBottom: 10,
    pageMarginLeft: 100,
    pageMarginRight: 100,
  })
  if (nextArtifact.compressedMusicXmlData) toolkit.loadZipDataBase64(nextArtifact.compressedMusicXmlData)
  else toolkit.loadData(nextArtifact.musicXml)
  toolkit.renderToMIDI()
  svgMarkup.value = toolkit.renderToSVG(1, {})
  artifact.value = nextArtifact
  status.value = { stage: 'ready', message: 'sheetMusic.progress.ready', code: 'ready' }

  await nextTick()
  if (token !== requestToken) return
  scoreSvgElement = stageRef.value?.querySelector('svg') ?? null
  if (scoreSvgElement) {
    scoreSvgElement.style.display = 'block'
    scoreSvgElement.style.maxWidth = 'none'
    scoreSvgElement.style.height = 'auto'
  }

  requestAnimationFrame(() => {
    if (token !== requestToken) return
    scoreContentWidth = scoreSvgElement?.getBoundingClientRect().width ?? 0
    indexStaffHeaders()
    updatePanelHeight()
    resetFollowState()
    updatePlaybackWindow()
    updateSheetFollow(true)
    emit('ready')
  })
}

async function loadSheet() {
  const song = player.song
  if (!song) return
  const token = ++requestToken
  errorCode.value = null
  errorValues.value = {}
  errorFallback.value = ''
  svgMarkup.value = ''
  scoreSvgElement = null
  symbolColumns = []
  headerSymbols.value = []
  headerWidth.value = 0
  firstHeaderEnd.value = 0
  artifact.value = null
  toolkit = null
  resetFollowState()
  status.value = { stage: 'building-model', message: 'sheetMusic.progress.loadingMidiData', code: 'loadingMidiData' }

  try {
    if (song.hasMusicXmlSource) {
      status.value = { stage: 'building-model', message: 'sheetMusic.progress.loadingMusicXmlData', code: 'loadingMusicXmlData' }
      const musicXml = song.musicXmlData ?? await loadSongMusicXmlData(song.id)
      const compressedMusicXmlData = musicXml ? undefined : song.compressedMusicXmlData ?? await loadSongCompressedMusicXmlData(song.id)
      if (musicXml || compressedMusicXmlData) {
        await renderArtifact({
          cacheKey: `${song.id}:sheet-source:musicxml:${song.notationHash ?? 'unknown'}`,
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
    const cacheKey = `${song.playbackHash ?? song.hash}:sheet-v20:tracks=${sheetTrackSignature.value || 'none'}`
    const generated = await generateSheetMusic(cacheKey, base64ToBuffer(data), progress => {
      if (token === requestToken) status.value = progress
    }, { includedTrackIds })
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

watch(() => [player.song?.playbackHash ?? player.song?.hash, player.song?.notationHash, sheetTrackSignature.value], () => {
  void loadSheet()
}, { immediate: true })

watch(() => player.session?.currentUs ?? 0, (currentUs, previousUs) => {
  if (currentUs < previousUs - 50_000) resetFollowState()
})

watch(() => settings.sheetMusicCentered, () => updateSheetFollow(true), { flush: 'post' })

watch(svgMarkup, () => {
  resizeObserver?.disconnect()
  nextTick(() => {
    if (!viewportRef.value) return
    resizeObserver = new ResizeObserver(() => {
      scoreContentWidth = scoreSvgElement?.getBoundingClientRect().width ?? 0
      updatePanelHeight()
      updatePlaybackWindow()
      updateSheetFollow(true)
    })
    resizeObserver.observe(viewportRef.value)
  })
})

startPlaybackLoop()

onBeforeUnmount(() => {
  requestToken++
  stopPlaybackLoop()
  endSheetDrag()
  resizeObserver?.disconnect()
  clearHighlights()
})
</script>

<template>
  <section class="sheet-panel" :style="{ height: `${panelHeight}px` }" :aria-label="t('sheetMusic.aria')">
    <div
      ref="viewportRef"
      class="sheet-viewport"
      :class="{ dragging: sheetDragActive, centered: settings.sheetMusicCentered && !loading && !errorMessage }"
      @pointerdown="handleSheetPointerDown"
      @pointermove="handleSheetPointerMove"
      @pointerup="endSheetDrag"
      @pointercancel="endSheetDrag"
      @lostpointercapture="endSheetDrag"
    >
      <div v-if="loading" class="sheet-message">
        <span class="spinner" />
        <span>{{ statusMessage }}</span>
      </div>
      <div v-else-if="errorMessage" class="sheet-message error">
        <span>{{ t('sheetMusic.errorDisplay', { message: errorMessage }) }}</span>
        <button type="button" @click="loadSheet">{{ t('sheetMusic.retry') }}</button>
      </div>
      <div v-else ref="stageRef" class="sheet-stage" dir="ltr" :style="{
        clipPath: `inset(0 0 0 ${firstHeaderEnd}px)`,
        marginLeft: settings.sheetMusicCentered ? '0' : `${headerWidth - firstHeaderEnd}px`,
      }">
        <div v-html="svgMarkup" />
        <div ref="measureHighlightRef" class="measure-highlight" aria-hidden="true" />
      </div>
    </div>
    <div v-if="headerWidth" class="sheet-header" dir="ltr" :style="{ width: headerWidth + 'px' }">
      <span :style="{ top: Math.max(0, (staffLines[0] ?? 0) - 36) + 'px' }">{{ t('play.bpmLabel', { value: bpm }) }}</span>
      <svg :width="lineEnd" height="100%" aria-hidden="true">
        <line v-for="y in staffLines" :key="y" x1="0" x2="100%" :y1="y" :y2="y" stroke="currentColor" stroke-width="0.65" />
        <use v-for="symbol in headerSymbols" :key="symbol.id" :href="'#' + symbol.id" :transform="symbol.transform" />
      </svg>
    </div>
  </section>
</template>

<style scoped>
.sheet-panel {
  position: relative;
  z-index: 1;
  min-height: 128px;
  max-height: 42dvh;
  background: #f8fafc;
  border-bottom: 1px solid rgba(15, 23, 42, 0.28);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.3);
  overflow: hidden;
}

.sheet-viewport {
  width: 100%;
  height: 100%;
  overflow: hidden;
  direction: ltr;
  scrollbar-width: none;
  -ms-overflow-style: none;
  white-space: nowrap;
  cursor: grab;
  touch-action: none;
}

.sheet-header {
  position: absolute;
  inset: 0 auto 0 0;
  z-index: 11;
  background: #f8fafc;
  color: #111827;
  pointer-events: none;
  box-shadow: 2px 0 4px rgba(15, 23, 42, 0.12);
}

.sheet-header span {
  position: absolute;
  left: 0;
  right: 0;
  font: 600 12px/16px system-ui, sans-serif;
  text-align: center;
  white-space: nowrap;
}

.sheet-viewport.dragging {
  cursor: grabbing;
}

.sheet-viewport.centered::before,
.sheet-viewport.centered::after {
  content: '';
  display: inline-block;
  width: 50%;
}

.sheet-viewport::-webkit-scrollbar {
  display: none;
}

.sheet-stage {
  position: relative;
  display: inline-block;
  min-height: 100%;
  line-height: 0;
  vertical-align: top;
  isolation: isolate;
}

.sheet-stage :deep(svg) {
  position: relative;
  z-index: 10;
  display: block;
  max-width: none;
  height: auto;
}

.measure-highlight {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 1;
  width: 0;
  height: 0;
  opacity: 0;
  pointer-events: none;
  background: rgba(78, 183, 235, 0.22);
  border-left: 1px solid rgba(20, 139, 199, 0.25);
  border-right: 1px solid rgba(20, 139, 199, 0.2);
  will-change: transform, width, height;
}

.sheet-stage :deep(.sheet-playing-note),
.sheet-stage :deep(.sheet-playing-note *) {
  fill: #0b84d8 !important;
  stroke: #0b84d8 !important;
}

.sheet-stage :deep(.tempo),
.sheet-stage :deep(.tempo *) {
  display: none !important;
}

.sheet-message {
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
  border: 3px solid rgba(59, 130, 246, 0.18);
  border-top-color: #2563eb;
  border-radius: 999px;
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}
</style>
