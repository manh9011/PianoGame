<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlayerStore } from '../../stores/playerStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { getTempoPointAtMicroseconds, microsecondsPerQuarterToBpm } from '../../modules/midi/midiTempo'
import { normalizeWheelDeltaY } from '../../modules/render/pianoRollLayout'
import { base64ToBuffer, loadSongCompressedMusicXmlData, loadSongMidiData, loadSongMusicXmlData } from '../../modules/library/songLibrary'
import { generateSheetMusic } from '../../modules/sheet/sheetMusicClient'
import { loadVerovio } from '../../modules/sheet/verovioLoader'
import { getSheetTrackIds, getSheetTrackSelectionKey } from '../../modules/game/trackProperties'
import { SheetMusicError, toSheetMusicError } from '../../modules/sheet/sheetTypes'
import type { SheetErrorCode, SheetGenerationProgress, SheetMessageValues, SheetMusicArtifact } from '../../modules/sheet/sheetTypes'

const props = defineProps<{
  expanded?: boolean
}>()

const emit = defineEmits<{
  ready: []
}>()

const { t } = useI18n()
const player = usePlayerStore()
const settings = useSettingsStore()
const panelRef = ref<HTMLElement | null>(null)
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
const manualPanelHeight = ref<number | null>(null)
const previewZoom = ref<number | null>(null)
const sheetZoom = computed(() => previewZoom.value ?? settings.sheetMusicZoomPercent)
const renderedZoom = ref(settings.sheetMusicZoomPercent)
const viewportHeight = ref(window.innerHeight)
const maxPanelHeight = computed(() => Math.max(128, Math.floor(viewportHeight.value * 0.56)))
const displayedPanelHeight = computed(() => Math.min(maxPanelHeight.value, Math.max(128, manualPanelHeight.value ?? panelHeight.value)))
let resizePointerId: number | null = null
let resizePointerStartY = 0
let resizeStartHeight = 128
let resizeStartZoom = 100
function setResizePreview(targetHeight: number) {
  const height = Math.min(maxPanelHeight.value, Math.max(128, targetHeight))
  const zoom = Math.min(220, Math.max(70, Math.round(resizeStartZoom * height / resizeStartHeight)))
  manualPanelHeight.value = zoom === Math.round(resizeStartZoom * height / resizeStartHeight)
    ? height
    : Math.min(maxPanelHeight.value, Math.max(128, Math.round(resizeStartHeight * zoom / resizeStartZoom)))
  previewZoom.value = zoom
}
const resizeMove = (event: PointerEvent) => {
  if (event.pointerId !== resizePointerId) return
  setResizePreview(resizeStartHeight + event.clientY - resizePointerStartY)
}
const resizeEnd = (event: PointerEvent) => {
  if (event.pointerId !== resizePointerId) return
  resizePointerId = null
  const zoom = previewZoom.value
  if (zoom !== null && zoom !== settings.sheetMusicZoomPercent) settings.setSheetMusicZoomPercent(zoom)
  previewZoom.value = null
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
  if (!origin.width || !origin.height) return
  const panelOrigin = (panelRef.value ?? svg).getBoundingClientRect()
  const first = svg.querySelector('.measure')
  const lines = Array.from(first?.querySelectorAll('.staff > path') ?? [])
  staffLines.value = lines.map(line => line.getBoundingClientRect().top - panelOrigin.top)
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
      changes.push({ id: symbol.id, x, width: rect.width, scale: matrix.a, y: matrix.f - panelOrigin.top, left: rect.left - matrix.e })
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
let hasEmittedReadyForLoad = false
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
const sheetTouchPoints = new Map<number, { x: number; y: number }>()
let pinchStartDistance = 0
let pinchStartZoom = 100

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

function proportionalPlayheadX(timeUs: number) {
  const durationUs = player.clock?.seekableDurationUs ?? player.session?.loopState.durationUs ?? 0
  if (durationUs <= 0 || scoreContentWidth <= 0 || timeUs <= 0) return 0
  return Math.max(0, Math.min(1, timeUs / durationUs)) * scoreContentWidth
}

function updatePlaybackWindow() {
  if (!toolkit || !stageRef.value || !scoreSvgElement) return
  const currentUs = player.session?.currentUs ?? Number.NEGATIVE_INFINITY

  if (!Number.isFinite(currentUs) || currentUs < 0) {
    lastPlaybackUs = currentUs
    resetFollowState()
    return
  }

  const soughtBackward = currentUs < lastPlaybackUs - 50_000
  if (soughtBackward) resetFollowState()
  lastPlaybackUs = currentUs

  const currentMs = Math.round(currentUs / 1000)
  const currentElements = toolkit.getElementsAtTime(currentMs)
  clearHighlights()
  if (!currentElements || currentElements.page === 0 || !currentElements.notes?.length) {
    hideMeasureHighlight()
    if (currentPlayheadX === 0 && currentUs > 0) {
      currentPlayheadX = proportionalPlayheadX(currentUs)
    }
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
    if (currentPlayheadX === 0 && currentUs > 0) {
      currentPlayheadX = proportionalPlayheadX(currentUs)
    }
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

function startPanelResize(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || resizePointerId !== null) return
  resizePointerId = event.pointerId
  resizePointerStartY = event.clientY
  resizeStartHeight = displayedPanelHeight.value
  resizeStartZoom = settings.sheetMusicZoomPercent
  previewZoom.value = resizeStartZoom
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function resetPanelSize() {
  manualPanelHeight.value = null
  previewZoom.value = null
  settings.setSheetMusicZoomPercent(100)
}

function adjustPanelHeight(delta: number) {
  resizeStartHeight = displayedPanelHeight.value
  resizeStartZoom = settings.sheetMusicZoomPercent
  setResizePreview(displayedPanelHeight.value + delta)
  const zoom = previewZoom.value
  if (zoom !== null && zoom !== settings.sheetMusicZoomPercent) settings.setSheetMusicZoomPercent(zoom)
  previewZoom.value = null
}

function updateViewportHeight() {
  viewportHeight.value = window.innerHeight
}

function updatePanelHeight() {
  if (props.expanded) return
  const svgHeight = scoreSvgElement?.getBoundingClientRect().height ?? 0
  if (!svgHeight) return
  panelHeight.value = Math.max(128, Math.ceil(svgHeight + 4))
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

function handleSheetWheel(event: WheelEvent) {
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
  const usableWidth = Math.max(viewport.clientWidth, scoreContentWidth)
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
  animationFrame = requestAnimationFrame(playbackLoop)
}

function startPlaybackLoop() {
  if (!animationFrame) animationFrame = requestAnimationFrame(playbackLoop)
}

function stopPlaybackLoop() {
  if (animationFrame) cancelAnimationFrame(animationFrame)
  animationFrame = 0
}

const verovioScale = computed(() => Math.max(25, Math.min(110, Math.round(45 * (settings.sheetMusicZoomPercent / 100)))))
let zoomRerenderTimer: ReturnType<typeof setTimeout> | null = null

function verovioOptions() {
  return {
    pageHeight: 800,
    pageWidth: 60000,
    scale: verovioScale.value,
    breaks: 'none',
    header: 'none',
    footer: 'none',
    adjustPageHeight: true,
    pageMarginTop: 10,
    pageMarginBottom: 10,
    pageMarginLeft: 100,
    pageMarginRight: 100,
  }
}

async function applySvgRender(token: number) {
  renderedZoom.value = settings.sheetMusicZoomPercent
  previewZoom.value = null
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
    if (currentPlayheadX === 0 && (player.session?.currentUs ?? 0) > 0) {
      currentPlayheadX = proportionalPlayheadX(player.session?.currentUs ?? 0)
    }
    updateSheetFollow(true)
    if (!hasEmittedReadyForLoad) {
      hasEmittedReadyForLoad = true
      emit('ready')
    }
  })
}

async function rerenderZoom() {
  const currentArtifact = artifact.value
  if (!toolkit || !currentArtifact) return
  const token = ++requestToken
  try {
    toolkit.setOptions(verovioOptions())
    if (currentArtifact.compressedMusicXmlData) toolkit.loadZipDataBase64(currentArtifact.compressedMusicXmlData)
    else toolkit.loadData(currentArtifact.musicXml)
    toolkit.renderToMIDI()
    svgMarkup.value = toolkit.renderToSVG(1, {})
    await applySvgRender(token)
  } catch (error) {
    console.warn('[SheetMusicPanel] Failed to re-render zoom:', error)
  }
}

async function renderArtifact(nextArtifact: SheetMusicArtifact, token: number) {
  status.value = { stage: 'rendering', message: 'sheetMusic.progress.renderingVerovio', code: 'renderingVerovio' }
  const verovio = await loadVerovio()
  if (token !== requestToken) return

  toolkit = new verovio.toolkit()
  toolkit.setOptions(verovioOptions())
  if (nextArtifact.compressedMusicXmlData) toolkit.loadZipDataBase64(nextArtifact.compressedMusicXmlData)
  else toolkit.loadData(nextArtifact.musicXml)
  toolkit.renderToMIDI()
  svgMarkup.value = toolkit.renderToSVG(1, {})
  artifact.value = nextArtifact
  status.value = { stage: 'ready', message: 'sheetMusic.progress.ready', code: 'ready' }

  await applySvgRender(token)
}

async function loadSheet() {
  const song = player.song
  if (!song) return
  if (zoomRerenderTimer) {
    clearTimeout(zoomRerenderTimer)
    zoomRerenderTimer = null
  }
  const token = ++requestToken
  hasEmittedReadyForLoad = false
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

watch(() => settings.sheetMusicZoomPercent, () => {
  if (previewZoom.value === null) manualPanelHeight.value = null
  if (!toolkit || !artifact.value) return
  if (zoomRerenderTimer) clearTimeout(zoomRerenderTimer)
  zoomRerenderTimer = setTimeout(() => {
    zoomRerenderTimer = null
    void rerenderZoom()
  }, 60)
}, { flush: 'sync' })

watch(() => props.expanded, () => {
  nextTick(() => {
    indexStaffHeaders()
    updatePanelHeight()
    updateSheetFollow(true)
  })
})

watch(svgMarkup, () => {
  resizeObserver?.disconnect()
  nextTick(() => {
    if (!viewportRef.value) return
    resizeObserver = new ResizeObserver(() => {
      scoreContentWidth = scoreSvgElement?.getBoundingClientRect().width ?? 0
      indexStaffHeaders()
      updatePanelHeight()
      updatePlaybackWindow()
      updateSheetFollow(true)
    })
    resizeObserver.observe(viewportRef.value)
  })
})

onMounted(() => window.addEventListener('resize', updateViewportHeight))

startPlaybackLoop()

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateViewportHeight)
  requestToken++
  resizePointerId = null
  if (zoomRerenderTimer) clearTimeout(zoomRerenderTimer)
  stopPlaybackLoop()
  endSheetDrag()
  resizeObserver?.disconnect()
  clearHighlights()
})
</script>

<template>
  <section
    ref="panelRef"
    class="sheet-panel"
    :class="{ expanded: props.expanded }"
    :style="props.expanded ? undefined : { height: `${displayedPanelHeight}px` }"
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
      :class="{ dragging: sheetDragActive, centered: settings.sheetMusicCentered && !loading && !errorMessage }"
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
        transform: manualPanelHeight !== null ? `scale(${sheetZoom / renderedZoom})` : undefined,
        transformOrigin: 'top left',
        clipPath: `inset(0 0 0 ${firstHeaderEnd}px)`,
        marginLeft: settings.sheetMusicCentered ? '0' : `${headerWidth - firstHeaderEnd}px`,
      }">
        <div v-html="svgMarkup" />
        <div ref="measureHighlightRef" class="measure-highlight" aria-hidden="true" />
      </div>
    </div>
    <div v-if="headerWidth" class="sheet-header-clip">
      <div class="sheet-header" dir="ltr" :style="{ width: headerWidth + 'px', transform: manualPanelHeight !== null ? `scale(${sheetZoom / renderedZoom})` : undefined, transformOrigin: 'top left' }">
        <span :style="{ top: Math.max(0, (staffLines[0] ?? 0) - 36) + 'px' }">{{ t('play.bpmLabel', { value: bpm }) }}</span>
        <svg :width="lineEnd" height="100%" aria-hidden="true">
          <line v-for="y in staffLines" :key="y" x1="0" x2="100%" :y1="y" :y2="y" stroke="currentColor" stroke-width="0.65" />
          <use v-for="symbol in headerSymbols" :key="symbol.id" :href="'#' + symbol.id" :transform="symbol.transform" />
        </svg>
      </div>
    </div>
    <div
      v-if="!props.expanded"
      class="sheet-resize-handle"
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
  </section>
</template>

<style scoped>
.sheet-panel {
  position: relative;
  z-index: 1;
  min-width: 0;
  min-height: 128px;
  max-height: 56dvh;
  background: #f8fafc;
  border-bottom: 1px solid rgba(15, 23, 42, 0.28);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.3);
  overflow: visible;
}

.sheet-resize-handle {
  position: absolute;
  z-index: 12;
  bottom: 0;
  left: 50%;
  display: grid;
  width: 80px;
  height: 28px;
  place-items: center;
  transform: translate(-50%, 50%);
  cursor: ns-resize;
  touch-action: none;
  user-select: none;
  transition: opacity 120ms ease;
}

.sheet-resize-handle::before,
.sheet-resize-handle::after {
  grid-area: 1 / 1;
  content: '';
}

.sheet-resize-handle::before {
  box-sizing: border-box;
  width: 64px;
  height: 16px;
  border: 1px solid #64748b;
  border-radius: 999px;
  background: #f8fafc;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.35), 0 1px 2px rgba(15, 23, 42, 0.2);
  transition: border-color 120ms ease, box-shadow 120ms ease;
}

.sheet-resize-handle::after {
  width: 32px;
  height: 4px;
  border-radius: 999px;
  background: #475569;
  transition: background-color 120ms ease;
}

.sheet-resize-handle:hover::before,
.sheet-resize-handle:active::before {
  border-color: #2563eb;
  box-shadow: 0 3px 8px rgba(15, 23, 42, 0.42), 0 0 0 1px rgba(37, 99, 235, 0.2);
}

.sheet-resize-handle:hover::after,
.sheet-resize-handle:active::after {
  background: #2563eb;
}

.sheet-resize-handle:focus-visible {
  outline: none;
}

.sheet-resize-handle:focus-visible::before {
  outline: 2px solid #2563eb;
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .sheet-resize-handle {
    opacity: 0;
  }

  .sheet-panel:hover .sheet-resize-handle,
  .sheet-resize-handle:active,
  .sheet-resize-handle:focus-visible {
    opacity: 1;
  }
}

@media (any-pointer: coarse), (hover: none) {
  .sheet-resize-handle {
    width: 104px;
    height: 48px;
    opacity: 1;
  }

  .sheet-resize-handle::before {
    width: 88px;
    height: 26px;
  }

  .sheet-resize-handle::after {
    width: 44px;
    height: 5px;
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
  background: rgba(15, 23, 42, 0.78);
  color: #f8fafc;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
  backdrop-filter: blur(4px);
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
  background: rgba(255, 255, 255, 0.16);
}

.sheet-ctrl-btn.active {
  background: rgba(56, 189, 248, 0.35);
  color: #bae6fd;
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

.sheet-panel.expanded .sheet-viewport {
  display: flex;
  align-items: center;
}

.sheet-panel.expanded .sheet-viewport.centered::before,
.sheet-panel.expanded .sheet-viewport.centered::after {
  flex: 0 0 50%;
}

.sheet-panel.expanded .sheet-stage {
  flex: 0 0 auto;
  min-height: auto;
  margin-top: auto;
  margin-bottom: auto;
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

.sheet-header-clip {
  position: absolute;
  z-index: 11;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}

.sheet-header {
  position: absolute;
  inset: 0 auto 0 0;
  background: #f8fafc;
  color: #111827;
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
  border: 3px solid rgba(59, 130, 246, 0.18);
  border-top-color: #2563eb;
  border-radius: 999px;
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}
</style>
