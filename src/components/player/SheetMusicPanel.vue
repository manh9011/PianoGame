<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlayerStore } from '../../stores/playerStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useToastStore } from '../../stores/toastStore'
import { getTempoPointAtMicroseconds, microsecondsPerQuarterToBpm } from '../../modules/midi/midiTempo'
import { normalizeWheelDeltaY } from '../../modules/render/pianoRollLayout'
import { base64ToBuffer, loadSongCompressedMusicXmlData, loadSongMidiData, loadSongMusicXmlData } from '../../modules/library/songLibrary'
import { deleteSheetMusicCacheEntry, generateSheetMusic } from '../../modules/sheet/sheetMusicClient'
import type { AutoPedalMode } from '../../modules/game/autoPedal'
import { decompressMxlBase64 } from '../../modules/musicxml/musicXmlLyrics'
import { applyMusicXmlExportMetadata } from '../../modules/musicxml/musicXmlExportMetadata'
import { applyPedalOverrideToMusicXml, dedupeMusicXmlMetronomeDirections, filterMusicXmlByIncludedTracks } from '../../modules/musicxml/musicXmlSheetTransforms'
import { isEffectiveFingerHintMode, rewriteMusicXmlWithNoteLabels } from '../../modules/sheet/sheetNoteLabels'
import { stripIllegalXmlChars } from '../../modules/sheet/xmlSanitize'
import { loadVerovio } from '../../modules/sheet/verovioLoader'
import {
  SheetTimemapCursor,
  buildSheetTimeAligner,
  extractVerovioMidiOnsets,
  groupOnsetFrames,
  normalizeVerovioTimemap,
  stripRepeatSuffix,
} from '../../modules/sheet/sheetPlaybackIndex'
import type { SheetOnsetFrame, SheetTimeAligner } from '../../modules/sheet/sheetPlaybackIndex'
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
const toast = useToastStore()
const panelRef = ref<HTMLElement | null>(null)
const viewportRef = ref<HTMLElement | null>(null)
const stageRef = ref<HTMLElement | null>(null)
const headerSvgRef = ref<SVGSVGElement | null>(null)
const measureHighlightRef = ref<HTMLElement | null>(null)
const contextMenuRef = ref<HTMLElement | null>(null)
const contextMenu = ref<{ x: number; y: number } | null>(null)
let currentCacheKey = ''
const svgMarkup = ref('')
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

type StaffSymbol = { id: string; x: number; width: number; scale: number; y: number; left: number }
type IndexedNote = { element: Element; left: number; right: number; measure: Element | null }
type IndexedMeasure = { left: number; width: number }
const staffLines = ref<number[]>([])
const headerSymbols = ref<Array<{ id: string; transform: string }>>([])
const headerWidth = ref(0)
const firstHeaderEnd = ref(0)
let symbolColumns: StaffSymbol[][][] = []
let headerFromX = Infinity
let headerUntilX = -Infinity
let lastHeaderLineEnd = -1
let viewportClientWidth = 0
let viewportMaxScroll = 0
let currentScrollLeft = 0
let lastAppliedScrollLeft = Number.NaN

function indexStaffHeaders() {
  const svg = scoreSvgElement
  if (!svg) return
  const origin = svg.getBoundingClientRect()
  if (!origin.width || !origin.height) return
  const scale = sheetScale.value
  const first = svg.querySelector('.measure')
  const lines = Array.from(first?.querySelectorAll('.staff > path') ?? [])
  staffLines.value = lines.map(line => (line.getBoundingClientRect().top - origin.top) / scale)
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
      const x = ((rect.width ? rect.left : staff.getBoundingClientRect().left) - origin.left) / scale
      if (measure === first && !symbol.closest('.layer') && rect.width) {
        firstHeaderEnd.value = Math.max(firstHeaderEnd.value, (rect.right - origin.left) / scale)
      }
      const changes = rows[row] ??= []
      if (name === 'clef' && changes.length) {
        const last = document.getElementById(changes[changes.length - 1].id)
        const glyph = symbol.querySelector('use')?.href.baseVal
        if (glyph && glyph === last?.querySelector('use')?.href.baseVal) continue
      }
      changes.push({ id: symbol.id, x, width: rect.width / scale, scale: matrix.a / scale, y: (matrix.f - origin.top) / scale, left: (rect.left - matrix.e) / scale })
    }
    return rows
  })
  // Shift measure 1's tempo mark right of firstHeaderEnd so its quarter-note glyph is not clipped by clipPath
  if (first && firstHeaderEnd.value > 0) {
    for (const tempoEl of first.querySelectorAll<SVGGElement>('.tempo')) {
      tempoEl.removeAttribute('transform')
      const rect = tempoEl.getBoundingClientRect()
      const ctm = tempoEl.getScreenCTM()
      if (!rect.width || !ctm || !ctm.a) continue
      const tempoLeft = (rect.left - origin.left) / scale
      if (tempoLeft < firstHeaderEnd.value + 6) {
        const deltaCss = (firstHeaderEnd.value + 8) - tempoLeft
        const dxSvg = Math.ceil((deltaCss * scale) / ctm.a)
        tempoEl.setAttribute('transform', `translate(${dxSvg}, 0)`)
      }
    }
  }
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
let loadedArtifact: SheetMusicArtifact | null = null
let requestToken = 0
let hasEmittedReadyForLoad = false
let animationFrame = 0
let activeNoteElements = new Map<string, Element>()
let noteIndexMap = new Map<string, IndexedNote>()
let measureBoundsMap = new WeakMap<Element, IndexedMeasure>()
let timemapCursor: SheetTimemapCursor | null = null
let verovioOnsetFrames: SheetOnsetFrame[] = []
let timeAligner: SheetTimeAligner | null = null
let elementTimeCache = new Map<string, number>()
let lastQueriedMs = Number.NaN
let currentMeasureElement: Element | null = null
let scoreSvgElement: SVGSVGElement | null = null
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
  for (const element of activeNoteElements.values()) {
    element.classList.remove('sheet-playing-note')
  }
  activeNoteElements.clear()
}

function syncHighlightedNotes(nextNotes: Map<string, Element>) {
  for (const [id, element] of activeNoteElements) {
    if (!nextNotes.has(id)) element.classList.remove('sheet-playing-note')
  }
  for (const [id, element] of nextNotes) {
    if (!activeNoteElements.has(id)) element.classList.add('sheet-playing-note')
  }
  activeNoteElements = nextNotes
}

function findMeasureElement(element: Element) {
  let node: Element | null = element
  while (node && node !== scoreSvgElement) {
    if (node.classList?.contains('measure')) return node
    node = node.parentElement
  }
  return null
}

function indexScoreGeometry() {
  const svg = scoreSvgElement
  const stage = stageRef.value
  noteIndexMap.clear()
  measureBoundsMap = new WeakMap()
  if (!svg || !stage) return
  const stageRect = stage.getBoundingClientRect()
  const scale = sheetScale.value
  if (!scale) return

  for (const measure of svg.querySelectorAll('.measure')) {
    const rect = measure.getBoundingClientRect()
    measureBoundsMap.set(measure, {
      left: (rect.left - stageRect.left) / scale,
      width: rect.width / scale,
    })
  }
  for (const note of svg.querySelectorAll('.note[id]')) {
    const rect = note.getBoundingClientRect()
    noteIndexMap.set(note.id, {
      element: note,
      left: (rect.left - stageRect.left) / scale,
      right: (rect.right - stageRect.left) / scale,
      measure: findMeasureElement(note),
    })
  }
}

function resolveIndexedNote(baseId: string): IndexedNote | null {
  const cached = noteIndexMap.get(baseId)
  if (cached) return cached
  const element = document.getElementById(baseId)
  const stage = stageRef.value
  if (!element || !stage) return null
  const stageRect = stage.getBoundingClientRect()
  const rect = element.getBoundingClientRect()
  const scale = sheetScale.value || 1
  const indexed: IndexedNote = {
    element,
    left: (rect.left - stageRect.left) / scale,
    right: (rect.right - stageRect.left) / scale,
    measure: findMeasureElement(element),
  }
  noteIndexMap.set(baseId, indexed)
  return indexed
}

function updateMeasureHighlight(measureElement: Element) {
  const highlight = measureHighlightRef.value
  if (!highlight || !scoreSvgElement || measureElement === currentMeasureElement) return

  currentMeasureElement = measureElement
  let bounds = measureBoundsMap.get(measureElement)
  if (!bounds && stageRef.value) {
    const stageRect = stageRef.value.getBoundingClientRect()
    const rect = measureElement.getBoundingClientRect()
    const scale = sheetScale.value || 1
    bounds = {
      left: (rect.left - stageRect.left) / scale,
      width: rect.width / scale,
    }
    measureBoundsMap.set(measureElement, bounds)
  }
  if (!bounds) return
  highlight.style.transform = `translateX(${bounds.left}px)`
  highlight.style.top = '0px'
  highlight.style.width = `${bounds.width}px`
  highlight.style.height = '100%'
  highlight.style.opacity = '1'
}

function resetFollowState() {
  currentPlayheadX = 0
  lastAnchorOnsetMs = -Infinity
  lastQueriedMs = Number.NaN
  currentMeasureElement = null
  timemapCursor?.reset()
  clearHighlights()
  if (measureHighlightRef.value) measureHighlightRef.value.style.opacity = '0'
}

function hideMeasureHighlight() {
  currentMeasureElement = null
  if (measureHighlightRef.value) measureHighlightRef.value.style.opacity = '0'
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
  if (!toolkit || !stageRef.value || !scoreSvgElement || !scoreContentWidth.value) return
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
  const timedElements: Array<{ indexed: IndexedNote; onset: number }> = []
  const nextActiveElements = new Map<string, Element>()

  if (timemapCursor) {
    const { changed, active } = timemapCursor.advanceTo(sheetMs, onsetToleranceMs)
    if (!changed && !soughtBackward) return
    if (active.size === 0) {
      clearHighlights()
      hideMeasureHighlight()
      if (currentPlayheadX === 0 && currentUs > 0) {
        currentPlayheadX = proportionalPlayheadX(currentUs)
      }
      return
    }
    for (const item of active.values()) {
      const indexed = resolveIndexedNote(item.baseId)
      if (!indexed) continue
      timedElements.push({ indexed, onset: item.onset })
      nextActiveElements.set(item.baseId, indexed.element)
    }
  } else {
    const currentElements = toolkit.getElementsAtTime(sheetMs)
    if (!currentElements || currentElements.page === 0 || !currentElements.notes?.length) {
      clearHighlights()
      hideMeasureHighlight()
      if (currentPlayheadX === 0 && currentUs > 0) {
        currentPlayheadX = proportionalPlayheadX(currentUs)
      }
      return
    }
    for (const id of currentElements.notes) {
      const baseId = stripRepeatSuffix(id)
      const indexed = resolveIndexedNote(baseId)
      if (!indexed) continue
      const onset = getCachedElementTime(id, baseId)
      if (!Number.isFinite(onset) || onset < 0 || onset > sheetMs + onsetToleranceMs) continue
      timedElements.push({ indexed, onset })
      nextActiveElements.set(baseId, indexed.element)
    }
  }

  syncHighlightedNotes(nextActiveElements)

  if (!timedElements.length) {
    hideMeasureHighlight()
    if (currentPlayheadX === 0 && currentUs > 0) {
      currentPlayheadX = proportionalPlayheadX(currentUs)
    }
    return
  }

  let latestOnset = -Infinity
  for (const item of timedElements) {
    if (item.onset > latestOnset) latestOnset = item.onset
  }

  let left = Infinity
  let right = -Infinity
  let anchorMeasure: Element | null = null
  for (const item of timedElements) {
    if (item.onset >= 0 && Math.abs(item.onset - latestOnset) <= onsetToleranceMs) {
      if (item.indexed.left < left) left = item.indexed.left
      if (item.indexed.right > right) right = item.indexed.right
      if (!anchorMeasure) anchorMeasure = item.indexed.measure
    }
  }
  if (!Number.isFinite(left) || !Number.isFinite(right)) return

  const candidateX = (left + right) / 2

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

  if (anchorMeasure) updateMeasureHighlight(anchorMeasure)
}

function startPanelResize(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || resizePointerId !== null || loading.value || hasError.value || scoreContentHeight.value <= 0) return
  resizePointerId = event.pointerId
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
  viewportMaxScroll = Math.max(0, viewport.scrollWidth - viewport.clientWidth)
  currentScrollLeft = viewport.scrollLeft
  lastAppliedScrollLeft = viewport.scrollLeft
  updateStaffLines(currentScrollLeft, true)
}

function measureScore() {
  if (!scoreSvgElement || scoreContentWidth.value) return
  const rect = scoreSvgElement.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  scoreContentWidth.value = rect.width / sheetScale.value
  scoreContentHeight.value = rect.height / sheetScale.value
  indexScoreGeometry()
  indexStaffHeaders()
  syncViewportMetrics()
}

function updateSheetFollow(force = false, allowDuringDrag = false) {
  if (sheetDragActive.value && !allowDuringDrag) return
  const viewport = viewportRef.value
  if (!viewport || !scoreSvgElement) return

  updateStaffHeader(currentPlayheadX)
  const targetScrollLeft = sheetScrollTarget(currentPlayheadX)
  if (!force && Math.abs(targetScrollLeft - currentScrollLeft) < 0.25) return
  const nextScrollLeft = (force || Math.abs(targetScrollLeft - currentScrollLeft) < 3)
    ? targetScrollLeft
    : currentScrollLeft + (targetScrollLeft - currentScrollLeft) * 0.18
  currentScrollLeft = nextScrollLeft
  if (force || Number.isNaN(lastAppliedScrollLeft) || Math.abs(nextScrollLeft - lastAppliedScrollLeft) >= 0.25) {
    viewport.scrollLeft = nextScrollLeft
    lastAppliedScrollLeft = nextScrollLeft
  }
  updateStaffLines(nextScrollLeft, force)
}

function updateStaffLines(scrollLeft: number, force = false) {
  const start = settings.sheetMusicCentered ? (viewportClientWidth / 2 - scrollLeft) / sheetScale.value + firstHeaderEnd.value : 0
  const nextLineEnd = Math.max(headerWidth.value, start)
  if (headerSvgRef.value && (force || Math.abs(nextLineEnd - lastHeaderLineEnd) >= 0.5)) {
    lastHeaderLineEnd = nextLineEnd
    headerSvgRef.value.setAttribute('width', String(nextLineEnd))
  }
}

function sheetScrollTarget(x: number) {
  // The half-viewport spacers cancel the center anchor in score coordinates.
  const scale = sheetScale.value
  const offset = settings.sheetMusicCentered ? 0 : Math.max(headerWidth.value * scale + 12, viewportClientWidth * 0.35) + (firstHeaderEnd.value - headerWidth.value) * scale
  return Math.max(0, Math.min(viewportMaxScroll, x * scale - offset))
}

function previewSheetFollowAt(timeUs: number, durationUs: number) {
  const viewport = viewportRef.value
  if (!viewport || !scoreSvgElement || durationUs <= 0) return

  const progressX = Math.max(0, Math.min(1, timeUs / durationUs)) * scoreContentWidth.value
  updateStaffHeader(progressX)
  const target = sheetScrollTarget(progressX)
  currentScrollLeft = target
  lastAppliedScrollLeft = target
  viewport.scrollLeft = target
  updateStaffLines(target)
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

async function applySvgRender(token: number) {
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
    measureScore()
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

async function renderArtifact(nextArtifact: SheetMusicArtifact, token: number) {
  loadedArtifact = nextArtifact
  status.value = { stage: 'rendering', message: 'sheetMusic.progress.renderingVerovio', code: 'renderingVerovio' }
  const verovio = await loadVerovio()
  if (token !== requestToken) return

  scoreSvgElement = null
  noteIndexMap.clear()
  measureBoundsMap = new WeakMap()
  timemapCursor = null
  verovioOnsetFrames = []
  timeAligner = null
  elementTimeCache.clear()
  symbolColumns = []
  headerSymbols.value = []
  headerWidth.value = 0
  firstHeaderEnd.value = 0
  scoreContentWidth.value = 0
  scoreContentHeight.value = 0
  staffLines.value = []
  lastHeaderLineEnd = -1
  currentScrollLeft = 0
  lastAppliedScrollLeft = Number.NaN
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
        sessionNotes: player.session?.notes,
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
    const rawTimemap = toolkit.renderToTimemap?.({ includeMeasures: false, includeRests: false })
    const normalized = normalizeVerovioTimemap(rawTimemap)
    timemapCursor = normalized.length > 0 ? new SheetTimemapCursor(normalized) : null
  } catch {
    timemapCursor = null
  }
  svgMarkup.value = toolkit.renderToSVG(1, {})
  status.value = { stage: 'ready', message: 'sheetMusic.progress.ready', code: 'ready' }

  await applySvgRender(token)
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
  previewZoom.value = null
  errorCode.value = null
  errorValues.value = {}
  errorFallback.value = ''
  svgMarkup.value = ''
  scoreSvgElement = null
  noteIndexMap.clear()
  measureBoundsMap = new WeakMap()
  timemapCursor = null
  verovioOnsetFrames = []
  timeAligner = null
  elementTimeCache.clear()
  symbolColumns = []
  headerSymbols.value = []
  headerWidth.value = 0
  firstHeaderEnd.value = 0
  scoreContentWidth.value = 0
  scoreContentHeight.value = 0
  staffLines.value = []
  lastHeaderLineEnd = -1
  currentScrollLeft = 0
  lastAppliedScrollLeft = Number.NaN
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
    const cacheKey = `${song.playbackHash ?? song.hash}:sheet-v32:tracks=${sheetTrackSignature.value || 'none'}:pedal=${pedalMode}:ps=${pedalSig}`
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

watch([sheetScale, () => settings.sheetMusicCentered, () => props.expanded, scoreContentWidth, headerWidth], () => {
  syncViewportMetrics()
  updateSheetFollow(true)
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
    if (!scoreContentWidth.value) measureScore()
    syncViewportMetrics()
    updateSheetFollow(true)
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
      <div v-else class="sheet-stage" dir="ltr" :style="{
        width: scoreContentWidth ? `${scoreContentWidth * sheetScale}px` : undefined,
        height: scoreContentHeight ? `${scoreContentHeight * sheetScale}px` : undefined,
        clipPath: `inset(0 0 0 ${firstHeaderEnd * sheetScale}px)`,
        marginLeft: settings.sheetMusicCentered ? '0' : `${(headerWidth - firstHeaderEnd) * sheetScale}px`,
      }">
        <div
          ref="stageRef"
          class="sheet-score"
          :class="{ 'with-note-labels': settings.showSheetMusicNoteLabels }"
          :style="{ transform: `scale(${sheetScale})` }"
        >
          <div v-html="svgMarkup" />
          <div ref="measureHighlightRef" class="measure-highlight" aria-hidden="true" />
        </div>
      </div>
    </div>
    <div v-if="headerWidth" class="sheet-header-clip">
      <div class="sheet-header" dir="ltr" :style="{ width: `${headerWidth * sheetScale}px` }">
        <div class="sheet-header-content" :style="{
          width: `${headerWidth}px`, height: `${scoreContentHeight}px`,
          transform: `translateY(${scoreTop}px) scale(${sheetScale})`,
        }">
          <span :style="{ top: Math.max(0, (staffLines[0] ?? 0) - 36) + 'px' }">{{ t('play.bpmLabel', { value: bpm }) }}</span>
          <svg ref="headerSvgRef" height="100%" aria-hidden="true">
            <line v-for="y in staffLines" :key="y" x1="0" x2="100%" :y1="y" :y2="y" stroke="currentColor" stroke-width="0.65" />
            <use v-for="symbol in headerSymbols" :key="symbol.id" :href="'#' + symbol.id" :transform="symbol.transform" />
          </svg>
        </div>
      </div>
    </div>
    <div
      v-if="!props.expanded && !loading && !errorMessage && scoreContentHeight > 0"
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
          :disabled="loading || hasError || !svgMarkup"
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
  background: rgba(15, 23, 42, 0.88);
  color: #f8fafc;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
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
  contain: layout style paint;
}

.sheet-header-clip {
  position: absolute;
  z-index: 11;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  contain: layout style paint;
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
  overflow: hidden;
}

.sheet-score {
  position: relative;
  width: max-content;
  transform-origin: top left;
}

.sheet-header-content {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: top left;
}

.sheet-stage :deep(svg) {
  position: relative;
  z-index: 10;
  display: block;
  max-width: none;
  height: auto;
}

.sheet-score.with-note-labels :deep(.fing text) {
  font-style: normal;
  font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
  font-weight: 600;
  fill: #1e293b;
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
  background: rgba(56, 189, 248, 0.18);
}

.sheet-ctx-item.active {
  background: rgba(56, 189, 248, 0.24);
  color: var(--color-text-primary, #f8fafc);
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
  color: #38bdf8;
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
