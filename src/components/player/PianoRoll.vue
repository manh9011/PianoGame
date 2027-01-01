<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlayerStore } from '../../stores/playerStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useThemeStore } from '../../stores/themeStore'
import {
  canDirectEditFingerNotes,
  DEFAULT_TAP_MAX_DISTANCE_PX,
  DEFAULT_TOUCH_TAP_MAX_DISTANCE_PX,
  drawFingerBadgeOnRoll,
  findNoteAtPoint,
  findNotesInTimeXMarquee,
  getRollAnnotationBottom,
  getRollNoteLabelFontSize,
  isTapGesture,
  layoutNotes,
  normalizeSelectionRect,
  normalizeWheelDeltaY,
  resolveFingerBadgeIsSquare,
} from '../../modules/render/pianoRollLayout'
import type { LaidOutNote } from '../../modules/render/pianoRollLayout'
import { createPianoKeys, WHITE_KEY_COUNT } from '../../modules/render/pianoGeometry'
import { getKeyboardViewport } from '../../modules/render/keyboardRange'
import { drawStableFallingNoteSprite, paintFallingNoteDirect } from '../../modules/render/fallingNoteSprites'
import { computeUncroppedFallingNoteRect, shouldUseWebGLNoteStyle } from '../../modules/render/notefall/noteLookProfiles'
import { getSharedWebGLNoteRenderer, type WebGLNoteInstance } from '../../modules/render/webglNoteRenderer'
import { getCachedThemeImage, unsubscribeThemeImage } from '../../modules/theme/themeImageCache'
import { applyNoteLabelEffect, fingerBadgeColor, formatKeySignature, getNoteLabel, isBlackNote, notePitchClass } from '../../modules/render/pianoLabels'
import { CUSTOM_NOTE_ROLE_COLORS, FLAT_GRAY, getBackgroundTrackIds, MISSED_NOTE_COLOR, sortNotesByRenderLayer, TRACK_INVISIBLE_COLOR, type NoteCustomRole, type TrackRole } from '../../modules/game/trackProperties'
import { HAND_COLORS, HAND_HIT_COLORS } from '../../modules/game/handAssignment'
import { drawRollHitLine, ROLL_HIT_LINE_HEIGHT as HIT_LINE_HEIGHT } from '../../modules/render/hitLineRenderer'
import { drawImpactParticlesStatelessWithSprites } from '../../modules/render/impactParticlesRenderer'
import { AmbientParticlesRenderer } from '../../modules/render/ambientParticlesRenderer'
import { addActivePlaybackCounter, addPlaybackCounter, beginRenderFrame, endRenderFrame, measurePlaybackSpan, setPlaybackGauge, type PlaybackProfilerContext } from '../../modules/perf/playbackProfiler'
import type { SessionBookmark, SessionNote, UserBookmark } from '../../modules/game/playSession'
import type { MidiBookmarkSource } from '../../modules/midi/midiTypes'

const props = defineProps<{
  bookmarkMode?: boolean
  benchmarkMode?: boolean
  loopSetupActive?: boolean
  fingerMode?: boolean
  forceShowFingerHints?: boolean
  transparentBackground?: boolean
  customHandEdit?: {
    trackId: number
    activeTool: NoteCustomRole | 'reset'
    overrides: Record<string, NoteCustomRole>
  } | null
}>()

const emit = defineEmits<{
  selectFingerNote: [note: SessionNote, anchor: { x: number; y: number; width: number; height: number }]
  hoverFingerNote: [note: SessionNote | null]
  applyCustomHandNote: [noteId: string, role: NoteCustomRole | 'reset']
  applyCustomHandBatch: [noteIds: string[], role: NoteCustomRole | 'reset']
}>()

const USER_BOOKMARK_COLOR = '#FFBB32'
const BOOKMARK_GAP_WIDTH = 24
const PIANO_ROLL_BACKGROUND = '#303030'

const player = usePlayerStore()
const settings = useSettingsStore()
const themeStore = useThemeStore()
const ambientRenderer = new AmbientParticlesRenderer()
let activeNoteOverlayKey = ''
function onNoteOverlayReady() {
  // Next RAF frame automatically picks up the decoded HTMLImageElement
}
const { t } = useI18n()
const canvasRef = ref<HTMLCanvasElement | null>(null)
let resizeObserver: ResizeObserver | null = null
let rafId: number | null = null
let logicalWidth = 0
let logicalHeight = 0
let pixelRatio = 1
let diagnosticLogged = false
// Removed CanvasSpriteCache to avoid Safari max canvas context limit crash
let fpsFrames = 0
let fpsLastSampleMs = performance.now()
let lastFps = 0

// Touch & mouse tap/drag state
let touchStartX = 0
let touchStartY = 0
let touchStartUs = 0
let touchStartMs = 0
let touchMoved = false
let isTouchDragging = false
let lastTouchInteractionMs = -Infinity
let mouseDownX = 0
let mouseDownY = 0
let mouseDownMs = 0
let mouseDragged = false
let mouseButton = 0
let isMouseSeeking = false
let customCtrlHeld = false
let customCursorPos: { x: number; y: number } | null = null
let hoveredCustomNoteId: string | null = null
let hoveredFingerNoteId: string | null = null
let pendingMouseFingerHit: ReturnType<typeof findFingerNoteAtClientPoint> = null
let pendingTouchFingerHit: ReturnType<typeof findFingerNoteAtClientPoint> = null
interface CustomMarqueeState {
  startX: number
  startY: number
  currentX: number
  currentY: number
  startUs: number
  currentUs: number
  dragged: boolean
  role: NoteCustomRole | 'reset'
}
let customMarquee: CustomMarqueeState | null = null
let customMarqueeSelectedIds = new Set<string>()
const SCROLL_SENSITIVITY = 2.5 // microseconds per pixel
const pianoKeys = createPianoKeys()
// Loop edge dragging state
const LOOP_EDGE_HIT_ZONE = 12
type LoopDragEdge = 'start' | 'end' | null
let draggingLoopEdge: LoopDragEdge = null

const BOOKMARK_LABEL_MIN_GAP = 18
let lastFrameMs = performance.now()
let lastSessionRef: typeof player.session | null = null
let lastCurrentUs = Number.NEGATIVE_INFINITY
const verticalGridLines = [
  { x: 0, octave: true },
  ...pianoKeys
    .filter(key => !key.black && (notePitchClass(key.noteId) === 0 || notePitchClass(key.noteId) === 5))
    .map(key => ({ x: key.x, octave: notePitchClass(key.noteId) === 0 })),
].filter((line, index, lines) => line.x >= 0 && line.x <= WHITE_KEY_COUNT && lines.findIndex(item => item.x === line.x) === index)

const trackRenderMeta = new Map<number, { mode: string; color: string; hitColor: string; role?: TrackRole }>()

function syncTrackRenderMeta(session: NonNullable<typeof player.session>) {
  trackRenderMeta.clear()
  for (const track of session.tracks) {
    trackRenderMeta.set(track.trackId, {
      mode: track.mode,
      color: track.color,
      hitColor: track.hitColor,
      role: track.role,
    })
  }
}

function isCustomHandActive() {
  return Boolean(props.customHandEdit && !props.fingerMode && !props.bookmarkMode)
}

function customRoleColor(role: NoteCustomRole | 'reset'): string {
  if (role === 'left') return CUSTOM_NOTE_ROLE_COLORS.left
  if (role === 'right') return CUSTOM_NOTE_ROLE_COLORS.right
  if (role === 'background') return CUSTOM_NOTE_ROLE_COLORS.background
  return '#f59e0b'
}

function resolveEffectiveCustomRole(note: SessionNote): NoteCustomRole {
  const edit = props.customHandEdit
  const override = edit?.overrides[note.id]
  if (override === 'left' || override === 'right' || override === 'background') return override
  if (note.hand === 'left' || note.hand === 'right') return note.hand
  if (note.defaultHand === 'left' || note.defaultHand === 'right') return note.defaultHand
  return note.noteId < 60 ? 'left' : 'right'
}

function color(note: SessionNote) {
  const edit = props.customHandEdit
  if (edit && note.trackId === edit.trackId) {
    return CUSTOM_NOTE_ROLE_COLORS[resolveEffectiveCustomRole(note)]
  }
  const track = trackRenderMeta.get(note.trackId)
  if (!track) return FLAT_GRAY
  if (note.state === 'missed') return MISSED_NOTE_COLOR
  if (track.role === 'custom') {
    if (note.hand === 'unknown') {
      return note.state === 'hit' ? '#ffffff' : CUSTOM_NOTE_ROLE_COLORS.background
    }
    let targetTrack: { color: string; hitColor: string } | undefined
    for (const meta of trackRenderMeta.values()) {
      if (meta.role === note.hand) {
        targetTrack = meta
        break
      }
    }
    if (note.state === 'hit') return targetTrack?.hitColor || HAND_HIT_COLORS[note.hand]
    return targetTrack?.color || CUSTOM_NOTE_ROLE_COLORS[note.hand]
  }
  if (note.hand === 'left' || note.hand === 'right') {
    const oppositeRole =
      (track.role === 'left' && note.hand === 'right')
      || (track.role === 'right' && note.hand === 'left')
    if (oppositeRole) {
      let targetTrack: { color: string; hitColor: string } | undefined
      for (const meta of trackRenderMeta.values()) {
        if (meta.role === note.hand) {
          targetTrack = meta
          break
        }
      }
      if (note.state === 'hit') return targetTrack?.hitColor || HAND_HIT_COLORS[note.hand]
      return targetTrack?.color || HAND_COLORS[note.hand]
    }
  }
  if (note.state === 'hit') return track.hitColor || HAND_HIT_COLORS[note.hand]
  return track.color || HAND_COLORS[note.hand]
}
function visible(note: SessionNote) {
  const track = trackRenderMeta.get(note.trackId)
  return track?.color !== TRACK_INVISIBLE_COLOR && track?.mode !== 'playedButHidden'
}
function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + w - radius, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius)
  ctx.lineTo(x + w, y + h - radius)
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h)
  ctx.lineTo(x + radius, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius)
  ctx.lineTo(x, y + radius)
  ctx.quadraticCurveTo(x, y, x + radius, y)
  ctx.closePath()
}
function resizeCanvas() {
  const canvas = canvasRef.value
  if (!canvas) return false
  const rect = canvas.getBoundingClientRect()
  const nextPixelRatio = window.devicePixelRatio || 1
  const parent = canvas.parentElement
  const cssWidth = rect.width || parent?.clientWidth || canvas.clientWidth
  const cssHeight = rect.height || parent?.clientHeight || canvas.clientHeight
  if (!cssWidth || !cssHeight) return false
  const nextWidth = Math.max(1, Math.round(cssWidth * nextPixelRatio))
  const nextHeight = Math.max(1, Math.round(cssHeight * nextPixelRatio))
  logicalWidth = cssWidth
  logicalHeight = cssHeight
  pixelRatio = nextPixelRatio
  if (canvas.width !== nextWidth) canvas.width = nextWidth
  if (canvas.height !== nextHeight) canvas.height = nextHeight
  return true
}
function handleResize() {
  resizeCanvas()
}
function syncEffectSession(session: NonNullable<typeof player.session>) {
  if (session !== lastSessionRef) {
    lastSessionRef = session
  }
  lastCurrentUs = session.currentUs
}
function withAlpha(input: string, alpha: number) {
  const clamped = Math.max(0, Math.min(1, alpha))
  if (/^#[\da-f]{6}$/i.test(input)) {
    const value = Number.parseInt(input.slice(1), 16)
    const red = (value >> 16) & 255
    const green = (value >> 8) & 255
    const blue = value & 255
    return `rgba(${red},${green},${blue},${clamped})`
  }
  if (/^#[\da-f]{3}$/i.test(input)) {
    const red = Number.parseInt(input[1] + input[1], 16)
    const green = Number.parseInt(input[2] + input[2], 16)
    const blue = Number.parseInt(input[3] + input[3], 16)
    return `rgba(${red},${green},${blue},${clamped})`
  }
  return input
}
function parseHexColor(input: string) {
  if (/^#[\da-f]{6}$/i.test(input)) {
    const value = Number.parseInt(input.slice(1), 16)
    return { red: (value >> 16) & 255, green: (value >> 8) & 255, blue: value & 255 }
  }
  if (/^#[\da-f]{3}$/i.test(input)) {
    return {
      red: Number.parseInt(input[1] + input[1], 16),
      green: Number.parseInt(input[2] + input[2], 16),
      blue: Number.parseInt(input[3] + input[3], 16),
    }
  }
  return { red: 0, green: 0, blue: 0 }
}
function labelColors(background: string) {
  const { red, green, blue } = parseHexColor(background)
  const luminance = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255
  return luminance > 0.48
    ? { fill: '#111827', stroke: 'rgba(255,255,255,0.78)' }
    : { fill: '#ffffff', stroke: 'rgba(0,0,0,0.72)' }
}
function drawHitLine(ctx: CanvasRenderingContext2D, isStopped: boolean) {
  const stage = themeStore.effectiveTheme.stage
  drawRollHitLine(ctx, logicalWidth, logicalHeight, isStopped, {
    active: stage.hitLineActiveColor,
    stopped: stage.hitLineStoppedColor,
  })
}
function bookmarkVisible(source: MidiBookmarkSource | 'user') {
  if (source === 'user') return settings.showMyBookmarks
  if (source === 'metadata') return settings.showMetadataBookmarks
  if (source === 'keySignature') return settings.showKeySignatureBookmarks
  return settings.showMidiMarkers
}
function visibleBookmarks(session: NonNullable<typeof player.session>) {
  let scanned = 0
  const result = session.bookmarks.filter(bookmark => {
    scanned += 1
    return bookmarkVisible(bookmark.source)
  })
  addActivePlaybackCounter('render', 'bookmarksScanned', scanned)
  return result
}
function sessionWindowUs(session: NonNullable<typeof player.session>) {
  return (3.25 / (session.zoomPercent / 100)) * 1_000_000
}
function currentKeySignature(session: NonNullable<typeof player.session>) {
  let current = null
  let scanned = 0
  for (const signature of session.keySignatures) {
    scanned += 1
    if (signature.timeUs > session.currentUs) break
    current = signature
  }
  addActivePlaybackCounter('render', 'keySignatureScanned', scanned)
  return current
}

function currentKeyLabel(session: NonNullable<typeof player.session>) {
  if (!settings.showKeySignatureBookmarks) return ''
  const signature = currentKeySignature(session)
  return formatKeySignature(signature?.key, signature?.scale, t, signature?.label)
}

function currentKeySignatureAccidentals(session: NonNullable<typeof player.session>) {
  return currentKeySignature(session)?.accidentals ?? 0
}
function drawBookmarks(ctx: CanvasRenderingContext2D, session: NonNullable<typeof player.session>) {
  const windowUs = sessionWindowUs(session)
  let lastLabelY = Number.NEGATIVE_INFINITY
  let visibleCount = 0
  for (const bookmark of visibleBookmarks(session)) {
    if (bookmark.timeUs < session.currentUs || bookmark.timeUs > session.currentUs + windowUs) continue
    visibleCount += 1
    const y = logicalHeight - ((bookmark.timeUs - session.currentUs) / windowUs) * logicalHeight
    drawBookmarkTick(ctx, bookmark, y)
    if (y > 12 && y < logicalHeight - 10 && Math.abs(y - lastLabelY) >= BOOKMARK_LABEL_MIN_GAP) {
      drawBookmarkLabel(ctx, bookmark, y)
      lastLabelY = y
    }
  }
  addActivePlaybackCounter('render', 'bookmarksVisible', visibleCount)
}
function drawBookmarkTick(ctx: CanvasRenderingContext2D, bookmark: SessionBookmark, y: number) {
  ctx.save()
  ctx.strokeStyle = bookmark.color
  ctx.lineWidth = 4
  ctx.shadowColor = withAlpha(bookmark.color, 0.72)
  ctx.shadowBlur = 7
  ctx.beginPath()
  ctx.moveTo(0, y)
  ctx.lineTo(20, y)
  ctx.stroke()

  ctx.fillStyle = bookmark.color
  roundedRect(ctx, 0, y - 4, 18, 8, 2)
  ctx.fill()
  ctx.restore()
}
function drawBookmarkLabel(ctx: CanvasRenderingContext2D, bookmark: SessionBookmark, y: number) {
  let labelText = bookmark.label
  if (bookmark.source === 'keySignature') {
    labelText = formatKeySignature(undefined, undefined, t, bookmark.label)
  }
  const text = labelText.length > 18 ? `${labelText.slice(0, 17)}…` : labelText
  ctx.save()
  ctx.font = '700 18px sans-serif'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  const stage = themeStore.effectiveTheme.stage
  ctx.lineWidth = 4
  ctx.lineJoin = 'round'
  ctx.miterLimit = 2
  ctx.strokeStyle = stage.noteLabelStroke || 'rgba(0,0,0,0.72)'
  ctx.fillStyle = stage.noteLabelColor || 'rgba(205,208,214,0.92)'
  ctx.strokeText(text, 8, y + 6)
  ctx.fillText(text, 8, y + 6)
  ctx.restore()
}
function drawUserBookmarks(ctx: CanvasRenderingContext2D, session: NonNullable<typeof player.session>) {
  if (!settings.showMyBookmarks) return
  const windowUs = sessionWindowUs(session)
  let lastLabelY = Number.NEGATIVE_INFINITY
  let scanned = 0
  let visibleCount = 0
  for (const bookmark of session.userBookmarks) {
    scanned += 1
    if (bookmark.timeUs < session.currentUs || bookmark.timeUs > session.currentUs + windowUs) continue
    visibleCount += 1
    const y = logicalHeight - ((bookmark.timeUs - session.currentUs) / windowUs) * logicalHeight
    drawUserBookmarkTick(ctx, bookmark, y)
    if (y > 12 && y < logicalHeight - 10 && Math.abs(y - lastLabelY) >= BOOKMARK_LABEL_MIN_GAP) {
      drawUserBookmarkLabel(ctx, bookmark, y)
      lastLabelY = y
    }
  }
  addActivePlaybackCounter('render', 'userBookmarksScanned', scanned)
  addActivePlaybackCounter('render', 'userBookmarksVisible', visibleCount)
}
function drawUserBookmarkTick(ctx: CanvasRenderingContext2D, bookmark: UserBookmark, y: number) {
  ctx.save()
  // Draw horizontal line across entire width
  ctx.strokeStyle = withAlpha(USER_BOOKMARK_COLOR, 0.5)
  ctx.lineWidth = 4
  ctx.beginPath()
  ctx.moveTo(BOOKMARK_GAP_WIDTH, y)
  ctx.lineTo(logicalWidth, y)
  ctx.stroke()

  // Draw left tick with glow
  ctx.strokeStyle = USER_BOOKMARK_COLOR
  ctx.shadowColor = withAlpha(USER_BOOKMARK_COLOR, 0.72)
  ctx.shadowBlur = 7
  ctx.beginPath()
  ctx.moveTo(0, y)
  ctx.lineTo(BOOKMARK_GAP_WIDTH, y)
  ctx.stroke()

  ctx.fillStyle = USER_BOOKMARK_COLOR
  roundedRect(ctx, 0, y - 4, BOOKMARK_GAP_WIDTH - 4, 8, 2)
  ctx.fill()
  ctx.restore()
}
function drawUserBookmarkLabel(ctx: CanvasRenderingContext2D, bookmark: UserBookmark, y: number) {
  const text = bookmark.label.length > 18 ? `${bookmark.label.slice(0, 17)}…` : bookmark.label
  ctx.save()
  ctx.font = '700 16px sans-serif'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.lineWidth = 4
  ctx.lineJoin = 'round'
  ctx.miterLimit = 2
  ctx.strokeStyle = 'rgba(0,0,0,0.72)'
  ctx.fillStyle = USER_BOOKMARK_COLOR
  ctx.strokeText(text, BOOKMARK_GAP_WIDTH + 4, y + 4)
  ctx.fillText(text, BOOKMARK_GAP_WIDTH + 4, y + 4)
  ctx.restore()
}
function drawBookmarkGap(ctx: CanvasRenderingContext2D) {
  ctx.save()
  const gradient = ctx.createLinearGradient(0, 0, BOOKMARK_GAP_WIDTH, 0)
  gradient.addColorStop(0, 'rgba(255, 187, 50, 0.12)')
  gradient.addColorStop(0.7, 'rgba(255, 187, 50, 0.06)')
  gradient.addColorStop(1, 'rgba(255, 187, 50, 0)')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, BOOKMARK_GAP_WIDTH, logicalHeight - HIT_LINE_HEIGHT)

  ctx.strokeStyle = 'rgba(255, 187, 50, 0.25)'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(BOOKMARK_GAP_WIDTH, 0)
  ctx.lineTo(BOOKMARK_GAP_WIDTH, logicalHeight - HIT_LINE_HEIGHT)
  ctx.stroke()

  ctx.fillStyle = 'rgba(255, 187, 50, 0.5)'
  ctx.font = '600 10px sans-serif'
  ctx.textAlign = 'center'
  ctx.save()
  ctx.translate(BOOKMARK_GAP_WIDTH / 2, logicalHeight / 2)
  ctx.rotate(-Math.PI / 2)
  ctx.fillText('+ BOOKMARK', 0, 0)
  ctx.restore()
  ctx.restore()
}
function drawCurrentKey(ctx: CanvasRenderingContext2D, session: NonNullable<typeof player.session>) {
  const label = currentKeyLabel(session)
  if (!label) return
  const text = label
  const x = 8
  const y = logicalHeight - HIT_LINE_HEIGHT - 30

  const stage = themeStore.effectiveTheme.stage
  ctx.save()
  ctx.font = '700 22px sans-serif'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.lineWidth = 4
  ctx.lineJoin = 'round'
  ctx.miterLimit = 2
  ctx.strokeStyle = stage.noteLabelStroke || 'rgba(0,0,0,0.72)'
  ctx.fillStyle = stage.noteLabelColor || 'rgba(205,208,214,0.92)'
  ctx.strokeText(text, x, y)
  ctx.fillText(text, x, y)
  ctx.restore()
}
function sessionKeyboardViewport(session: NonNullable<typeof player.session>) {
  return getKeyboardViewport(session.keyboardRange, settings.zoomKeyboardToRange)
}

function drawGrid(ctx: CanvasRenderingContext2D, session: NonNullable<typeof player.session>) {
  const stage = themeStore.effectiveTheme.stage
  const vp = sessionKeyboardViewport(session)
  for (const line of verticalGridLines) {
    const x = (line.x - vp.startWhiteX) * logicalWidth / vp.whiteKeyCount
    if (x < -1 || x > logicalWidth + 1) continue
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, logicalHeight)
    ctx.strokeStyle = line.octave ? (stage.gridOctaveColor || 'rgba(255,255,255,0.34)') : (stage.gridNoteColor || 'rgba(255,255,255,0.18)')
    ctx.lineWidth = line.octave ? 1.4 : 1
    ctx.stroke()
  }

  const windowUs = sessionWindowUs(session)
  let scanned = 0
  let visibleCount = 0
  for (let index = 0; index < session.measureGridUs.length; index += 1) {
    scanned += 1
    const us = session.measureGridUs[index]
    if (us < session.currentUs || us > session.currentUs + windowUs) continue
    visibleCount += 1
    const y = logicalHeight - ((us - session.currentUs) / windowUs) * logicalHeight
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.lineTo(logicalWidth, y)
    ctx.strokeStyle = stage.gridMeasureColor || 'rgba(255,255,255,0.28)'
    ctx.lineWidth = 1
    ctx.stroke()

    if (y > 14) {
      ctx.save()
      ctx.font = '600 11px sans-serif'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'alphabetic'
      ctx.lineWidth = 3
      ctx.lineJoin = 'round'
      ctx.miterLimit = 2
      ctx.strokeStyle = stage.noteLabelStroke || 'rgba(0,0,0,0.62)'
      ctx.fillStyle = stage.noteLabelColor || 'rgba(255,255,255,0.82)'
      ctx.strokeText(String(index + 1), 4, y - 4)
      ctx.fillText(String(index + 1), 4, y - 4)
      ctx.restore()
    }
  }
  addActivePlaybackCounter('render', 'measureLinesScanned', scanned)
  addActivePlaybackCounter('render', 'measureLinesVisible', visibleCount)
}
function drawLoopRegion(ctx: CanvasRenderingContext2D, session: NonNullable<typeof player.session>) {
  const loopState = session.loopState
  if (!player.loopRegionConfigured) return

  const windowUs = sessionWindowUs(session)
  const viewStartUs = session.currentUs
  const viewEndUs = session.currentUs + windowUs

  if (loopState.endUs < viewStartUs || loopState.startUs > viewEndUs) return

  const loopStartY = logicalHeight - ((loopState.startUs - session.currentUs) / windowUs) * logicalHeight
  const loopEndY = logicalHeight - ((loopState.endUs - session.currentUs) / windowUs) * logicalHeight

  const accent = themeStore.effectiveTheme.previewAccent || '#fbbf24'
  ctx.save()
  ctx.fillStyle = withAlpha(accent, 0.09)
  const topY = Math.max(0, Math.min(loopStartY, loopEndY))
  const bottomY = Math.min(logicalHeight, Math.max(loopStartY, loopEndY))
  ctx.fillRect(0, topY, logicalWidth, bottomY - topY)

  ctx.strokeStyle = accent
  ctx.lineWidth = 2
  ctx.setLineDash([8, 4])

  if (loopState.endUs >= viewStartUs && loopState.endUs <= viewEndUs) {
    ctx.beginPath()
    ctx.moveTo(0, loopEndY)
    ctx.lineTo(logicalWidth, loopEndY)
    ctx.stroke()
  }

  if (loopState.startUs >= viewStartUs && loopState.startUs <= viewEndUs) {
    ctx.beginPath()
    ctx.moveTo(0, loopStartY)
    ctx.lineTo(logicalWidth, loopStartY)
    ctx.stroke()
  }

  ctx.setLineDash([])
  ctx.restore()
}

function resolveNoteOverlayImage() {
  const noteTheme = themeStore.effectiveTheme.notes
  const overlaySrc = noteTheme?.overlayImage
  if (overlaySrc && overlaySrc.kind !== 'none' && overlaySrc.opacity > 0) {
    const resolved = getCachedThemeImage(overlaySrc, onNoteOverlayReady)
    if (activeNoteOverlayKey && activeNoteOverlayKey !== resolved.key) {
      unsubscribeThemeImage(activeNoteOverlayKey, onNoteOverlayReady)
    }
    activeNoteOverlayKey = resolved.key
    return { img: resolved.img, key: resolved.img ? resolved.key : '' }
  }
  if (activeNoteOverlayKey) {
    unsubscribeThemeImage(activeNoteOverlayKey, onNoteOverlayReady)
    activeNoteOverlayKey = ''
  }
  return { img: null as HTMLImageElement | null, key: '' }
}

function drawNoteBody(
  ctx: CanvasRenderingContext2D,
  note: LaidOutNote<SessionNote>,
  x: number,
  y: number,
  w: number,
  h: number,
  fillColor: string,
  overlay: { img: HTMLImageElement | null; key: string },
) {
  const effectiveTheme = themeStore.effectiveTheme
  const spriteOptions = {
    color: fillColor,
    blackKey: isBlackNote(note.noteId),
    scale: pixelRatio,
    theme: effectiveTheme.notes,
    glowColor: effectiveTheme.stage.noteGlowColor,
    overlayImage: overlay.img,
    overlayImageKey: overlay.key,
  }
  drawStableFallingNoteSprite(ctx, spriteOptions, note.id, x, y, w, h, () => paintFallingNoteDirect(ctx, spriteOptions, x, y, w, h))
}

function drawNote(ctx: CanvasRenderingContext2D, note: LaidOutNote<SessionNote>, overlay: { img: HTMLImageElement | null; key: string }) {
  const x = note.x
  const y = note.y - note.height
  const w = Math.max(1, Math.round(note.width))
  const h = Math.max(1, Math.round(note.height))
  const fillColor = color(note)

  drawNoteBody(ctx, note, x, y, w, h, fillColor, overlay)
}

function drawFingerBadge(ctx: CanvasRenderingContext2D, note: LaidOutNote<SessionNote>, bottom: number, fingerOverride?: number, ghost = false) {
  const finger = fingerOverride ?? note.finger
  if (!finger) return
  drawFingerBadgeOnRoll(ctx, {
    x: note.x,
    width: note.width,
    bottom,
    finger,
    isSquare: ghost ? false : resolveFingerBadgeIsSquare(settings.fingerBadgeShape, note.fingerSource),
    colored: settings.showColoredFingerHints,
    sizeOffset: settings.fingerBadgeSize,
    offsetY: settings.fingerBadgeOffsetY,
    ghost,
  })
}

function drawNoteLabel(ctx: CanvasRenderingContext2D, note: LaidOutNote<SessionNote>, text: string, y: number, fontSize: number) {
  const stage = themeStore.effectiveTheme.stage
  ctx.save()
  ctx.font = `600 ${fontSize}px ${stage.noteLabelFontFamily || 'sans-serif'}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'bottom'
  ctx.lineJoin = 'round'
  ctx.miterLimit = 2
  ctx.lineWidth = 3
  ctx.strokeStyle = stage.noteLabelStroke || 'rgba(0,0,0,0.82)'
  ctx.fillStyle = stage.noteLabelColor || '#ffffff'
  applyNoteLabelEffect(ctx, stage)
  const x = note.x + note.width / 2
  ctx.strokeText(text, x, y)
  ctx.fillText(text, x, y)
  ctx.restore()
}

function publishSpriteCacheStats(profile: PlaybackProfilerContext | null) {
  void profile
}

function draw(frameProfile: PlaybackProfilerContext | null, dtMs = 16.6) {
  const stage = themeStore.effectiveTheme.stage
  const canvas = canvasRef.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) {
    if (!diagnosticLogged) {
      diagnosticLogged = true
      console.warn('[PG-DIAG][roll] draw skipped', { hasCanvas: !!canvas, hasCtx: !!ctx, logicalWidth, logicalHeight, dpr: window.devicePixelRatio, canvasWidth: canvas?.width, canvasHeight: canvas?.height })
    }
    return
  }
  if ((!logicalWidth || !logicalHeight) && !resizeCanvas()) {
    if (!diagnosticLogged) {
      diagnosticLogged = true
      console.warn('[PG-DIAG][roll] zero size', { logicalWidth, logicalHeight, dpr: window.devicePixelRatio })
    }
    return
  }
  if (!diagnosticLogged) {
    diagnosticLogged = true
    console.log('[PG-DIAG][roll] drawing OK', { logicalWidth, logicalHeight, canvasWidth: canvas.width, canvasHeight: canvas.height, pixelRatio, dpr: window.devicePixelRatio, hasSession: !!player.session, notesCount: player.session?.notes.length })
  }
  measurePlaybackSpan(frameProfile, 'frame.clearBackground', () => {
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
    ctx.clearRect(0, 0, logicalWidth, logicalHeight)
    if (!props.transparentBackground) {
      ctx.fillStyle = stage.rollBackground.includes('gradient') ? PIANO_ROLL_BACKGROUND : (stage.rollBackground || PIANO_ROLL_BACKGROUND)
      ctx.fillRect(0, 0, logicalWidth, logicalHeight)
    }
  })

  ambientRenderer.stepAndDraw(ctx, stage.ambientParticles, logicalWidth, logicalHeight, dtMs, settings.advancedReduceAnimations)

  const session = player.session
  if (!session) {
    lastSessionRef = null
    lastCurrentUs = Number.NEGATIVE_INFINITY
    measurePlaybackSpan(frameProfile, 'frame.drawHitLine', () => drawHitLine(ctx, true))
    publishSpriteCacheStats(frameProfile)
    return
  }

  measurePlaybackSpan(frameProfile, 'frame.syncEffectSession', () => syncEffectSession(session))
  measurePlaybackSpan(frameProfile, 'frame.syncTrackRenderMeta', () => syncTrackRenderMeta(session))
  if (props.bookmarkMode) measurePlaybackSpan(frameProfile, 'frame.drawBookmarkGap', () => drawBookmarkGap(ctx))
  if (settings.showGrid) measurePlaybackSpan(frameProfile, 'frame.drawGrid', () => drawGrid(ctx, session))
  if (props.customHandEdit) {
    const vp = sessionKeyboardViewport(session)
    const c4Key = pianoKeys.find(key => key.noteId === 60)
    if (c4Key) {
      const c4X = ((c4Key.x - vp.startWhiteX) / vp.whiteKeyCount) * logicalWidth
      if (c4X >= 0 && c4X <= logicalWidth) {
        ctx.save()
        ctx.fillStyle = 'rgba(114, 159, 207, 0.05)'
        ctx.fillRect(0, 0, c4X, logicalHeight)
        ctx.fillStyle = 'rgba(78, 154, 6, 0.04)'
        ctx.fillRect(c4X, 0, logicalWidth - c4X, logicalHeight)
        ctx.setLineDash([5, 4])
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)'
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.moveTo(c4X, 0)
        ctx.lineTo(c4X, logicalHeight)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.fillStyle = 'rgba(251, 191, 36, 0.92)'
        ctx.font = 'bold 11px sans-serif'
        ctx.fillText('C4', c4X + 4, 16)
        ctx.restore()
      }
    }
  }
  measurePlaybackSpan(frameProfile, 'frame.drawLoopRegion', () => drawLoopRegion(ctx, session))
  measurePlaybackSpan(frameProfile, 'frame.drawBookmarks', () => drawBookmarks(ctx, session))
  measurePlaybackSpan(frameProfile, 'frame.drawUserBookmarks', () => drawUserBookmarks(ctx, session))
  measurePlaybackSpan(frameProfile, 'frame.drawCurrentKey', () => drawCurrentKey(ctx, session))

  const notes = measurePlaybackSpan(frameProfile, 'frame.layoutNotes', () => layoutNotes(session.notes, session.currentUs, 3.25 / (session.zoomPercent / 100), logicalWidth, logicalHeight, sessionKeyboardViewport(session)))
  setPlaybackGauge(frameProfile, 'laidOutNotes', notes.length)

  let visibleNotes: LaidOutNote<SessionNote>[] = []
  const forceFingerHints = Boolean(props.fingerMode || props.forceShowFingerHints)
  const showNotes = settings.showFallingNotes || forceFingerHints
  if (showNotes) {
    measurePlaybackSpan(frameProfile, 'frame.drawNotes', () => {
      const unorderedVisible: LaidOutNote<SessionNote>[] = []
      for (const note of notes) {
        if (!visible(note)) continue
        unorderedVisible.push(note)
      }
      visibleNotes = sortNotesByRenderLayer(unorderedVisible, trackRenderMeta)
      const overlay = resolveNoteOverlayImage()
      const webgl = !props.customHandEdit && shouldUseWebGLNoteStyle(themeStore.effectiveTheme.notes?.style)
        ? getSharedWebGLNoteRenderer()
        : null
      let renderedWithWebGL = false
      if (webgl && visibleNotes.length > 0) {
        const windowUs = sessionWindowUs(session)
        const vp = sessionKeyboardViewport(session)
        const unitPx = logicalWidth / vp.whiteKeyCount
        const scrollPx = (session.currentUs / windowUs) * logicalHeight
        const instances: WebGLNoteInstance[] = new Array(visibleNotes.length)
        for (let i = 0; i < visibleNotes.length; i += 1) {
          const note = visibleNotes[i]
          const rect = computeUncroppedFallingNoteRect(note.start, note.end, session.currentUs, windowUs, logicalHeight, 8)
          instances[i] = {
            id: note.id,
            x: note.x,
            rawTopY: rect.topY,
            width: Math.max(1, note.width),
            rawHeight: rect.height,
            color: color(note),
            blackKey: isBlackNote(note.noteId),
          }
        }
        renderedWithWebGL = webgl.renderNotesToContext(ctx, {
          logicalWidth,
          logicalHeight,
          pixelRatio,
          unitPx,
          scrollPx,
          clipMinYCss: 0,
          clipMaxYCss: logicalHeight,
          notes: instances,
          theme: themeStore.effectiveTheme.notes,
          glowColor: stage.noteGlowColor,
          overlayImage: overlay.img,
          overlayImageKey: overlay.key,
          reduceAnimations: settings.advancedReduceAnimations,
        })
      }
      if (!renderedWithWebGL) {
        const edit = props.customHandEdit
        const marqueeColor = customMarquee ? customRoleColor(customMarquee.role) : (edit ? customRoleColor(edit.activeTool) : '#fbbf24')
        for (const note of visibleNotes) {
          const isTarget = !edit || note.trackId === edit.trackId
          if (edit && !isTarget) {
            ctx.save()
            ctx.globalAlpha = 0.24
            drawNote(ctx, note, overlay)
            ctx.restore()
            continue
          }
          drawNote(ctx, note, overlay)
          if (edit) {
            const x = note.x
            const y = note.y - note.height
            const w = Math.max(1, Math.round(note.width))
            const h = Math.max(1, Math.round(note.height))
            const isModified = note.id in edit.overrides
            const isMarqueeSel = Boolean(customMarquee?.dragged && customMarqueeSelectedIds.has(note.id))
            const isHovered = hoveredCustomNoteId === note.id
            if (isMarqueeSel) {
              ctx.save()
              ctx.fillStyle = `${marqueeColor}44`
              roundedRect(ctx, x, y, w, h, 4)
              ctx.fill()
              ctx.strokeStyle = isHovered ? '#ffffff' : marqueeColor
              ctx.lineWidth = 2
              roundedRect(ctx, x, y, w, h, 4)
              ctx.stroke()
              ctx.restore()
            } else if (isHovered) {
              ctx.save()
              ctx.strokeStyle = '#ffffff'
              ctx.lineWidth = 2
              roundedRect(ctx, x, y, w, h, 4)
              ctx.stroke()
              ctx.restore()
            } else if (isModified) {
              ctx.save()
              ctx.strokeStyle = 'rgba(255,255,255,0.7)'
              ctx.lineWidth = 1.25
              roundedRect(ctx, x, y, w, h, 4)
              ctx.stroke()
              ctx.restore()
            }
            if (isModified && w >= 10 && h >= 12) {
              ctx.save()
              ctx.fillStyle = '#ffffff'
              ctx.beginPath()
              ctx.arc(x + w - 4.5, y + 5, 2, 0, Math.PI * 2)
              ctx.fill()
              ctx.restore()
            }
          }
        }
      }
      if (props.fingerMode && hoveredFingerNoteId) {
        const hoveredNote = visibleNotes.find(n => n.id === hoveredFingerNoteId)
        if (hoveredNote) {
          const x = hoveredNote.x
          const y = hoveredNote.y - hoveredNote.height
          const w = Math.max(1, Math.round(hoveredNote.width))
          const h = Math.max(1, Math.round(hoveredNote.height))
          ctx.save()
          ctx.strokeStyle = '#ffffff'
          ctx.lineWidth = 2
          roundedRect(ctx, x, y, w, h, 4)
          ctx.stroke()
          ctx.restore()
        }
      }
    })
  }

  setPlaybackGauge(frameProfile, 'visibleNotes', visibleNotes.length)
  setPlaybackGauge(frameProfile, 'hiddenNotes', Math.max(0, notes.length - visibleNotes.length))
  const isStopped = session.paused || session.finished
  if (props.customHandEdit) {
    const rollH = Math.max(1, logicalHeight - HIT_LINE_HEIGHT)
    const windowUs = sessionWindowUs(session)
    if (customMarquee?.dragged) {
      const mColor = customRoleColor(customMarquee.role)
      const sy1 = Math.max(0, Math.min(rollH, logicalHeight - ((customMarquee.startUs - session.currentUs) / windowUs) * logicalHeight))
      const sy2 = Math.max(0, Math.min(rollH, logicalHeight - ((customMarquee.currentUs - session.currentUs) / windowUs) * logicalHeight))
      const selRect = normalizeSelectionRect(customMarquee.startX, sy1, customMarquee.currentX, sy2)
      const rectW = Math.max(1, selRect.right - selRect.left)
      const rectH = Math.max(1, selRect.bottom - selRect.top)
      ctx.save()
      ctx.beginPath()
      ctx.rect(0, 0, logicalWidth, rollH)
      ctx.clip()
      ctx.fillStyle = `${mColor}2b`
      ctx.fillRect(selRect.left, selRect.top, rectW, rectH)
      ctx.strokeStyle = mColor
      ctx.lineWidth = 1.5
      ctx.setLineDash([6, 4])
      ctx.strokeRect(selRect.left + 0.5, selRect.top + 0.5, Math.max(0, rectW - 1), Math.max(0, rectH - 1))
      ctx.setLineDash([])
      if (customMarqueeSelectedIds.size > 0) {
        const label = `${customMarqueeSelectedIds.size}`
        ctx.font = 'bold 11px sans-serif'
        const textW = ctx.measureText(label).width
        const badgeW = Math.max(20, Math.ceil(textW + 10))
        const badgeH = 18
        const badgeX = Math.max(4, Math.min(logicalWidth - badgeW - 4, selRect.right - badgeW))
        const badgeY = Math.max(4, Math.min(rollH - badgeH - 4, selRect.bottom + 4))
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)'
        ctx.strokeStyle = mColor
        ctx.lineWidth = 1
        roundedRect(ctx, badgeX, badgeY, badgeW, badgeH, 4)
        ctx.fill()
        ctx.stroke()
        ctx.fillStyle = '#ffffff'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(label, badgeX + badgeW / 2, badgeY + badgeH / 2 + 0.5)
        ctx.textAlign = 'left'
        ctx.textBaseline = 'alphabetic'
      }
      ctx.restore()
    } else if (customCtrlHeld && customCursorPos && customCursorPos.y <= rollH) {
      const mColor = customRoleColor(props.customHandEdit.activeTool)
      ctx.save()
      ctx.strokeStyle = mColor
      ctx.fillStyle = `${mColor}26`
      ctx.lineWidth = 1.5
      ctx.setLineDash([3, 2])
      ctx.fillRect(customCursorPos.x - 7, customCursorPos.y - 7, 14, 14)
      ctx.strokeRect(customCursorPos.x - 7, customCursorPos.y - 7, 14, 14)
      ctx.setLineDash([])
      ctx.restore()
    }
  }
  measurePlaybackSpan(frameProfile, 'frame.drawHitLine', () => drawHitLine(ctx, isStopped))
  if (showNotes) {
    measurePlaybackSpan(frameProfile, 'frame.drawParticles', () => {
      drawImpactParticlesStatelessWithSprites(ctx, visibleNotes.map(note => ({
        id: `${note.trackId}:${note.noteId}:${note.start}:${note.end}`,
        noteId: note.noteId,
        trackId: note.trackId,
        x: note.x,
        width: note.width,
        start: note.start,
        end: note.end,
      })), session.currentUs, logicalHeight, 0, settings.advancedReduceAnimations, stage.impactColors)
    })
    if (settings.showNoteLabels || settings.showFingerHints || forceFingerHints) {
      let labelsDrawn = 0
      measurePlaybackSpan(frameProfile, 'frame.drawLabels', () => {
        const keyAccidentals = currentKeySignatureAccidentals(session)
        const fontSize = getRollNoteLabelFontSize(settings.noteLabelSize)
        const fingerLabels = settings.noteLabelMode === 'finger-hint'
        const backgroundTrackIds = getBackgroundTrackIds(session.tracks)
        for (const note of visibleNotes) {
          const bottom = getRollAnnotationBottom(note.y, logicalHeight)
          const text = settings.showNoteLabels && !fingerLabels ? getNoteLabel(settings.noteLabelMode, note.noteId, keyAccidentals, undefined, undefined, settings.customNoteNames) : null
          if (text) {
            labelsDrawn += 1
            drawNoteLabel(ctx, note, text, bottom, fontSize)
          }
          const fingerVisible = forceFingerHints || (settings.visibleFingers.includes(note.finger ?? 0) && (fingerLabels ? settings.showNoteLabels : settings.showFingerHints))
          if (!backgroundTrackIds.has(note.trackId) && note.finger && fingerVisible) {
            if (fingerLabels) labelsDrawn += 1
            drawFingerBadge(ctx, note, text ? bottom - fontSize - 4 : bottom)
          } else if (!backgroundTrackIds.has(note.trackId) && !note.finger) {
            const ghost = player.pendingFingeringSuggestions[note.id]
            if (ghost && (forceFingerHints || (settings.visibleFingers.includes(ghost.finger) && (fingerLabels ? settings.showNoteLabels : settings.showFingerHints)))) {
              if (fingerLabels) labelsDrawn += 1
              drawFingerBadge(ctx, note, text ? bottom - fontSize - 4 : bottom, ghost.finger, true)
            }
          }
        }
      })
      setPlaybackGauge(frameProfile, 'labelsDrawn', labelsDrawn)
    }
  }
  publishSpriteCacheStats(frameProfile)
}

function drawFrame() {
  const now = performance.now()
  const rawDt = now - lastFrameMs
  if (settings.advancedReduceAnimations && rawDt < 33.0) {
    rafId = requestAnimationFrame(drawFrame)
    return
  }
  lastFrameMs = now
  fpsFrames += 1
  const elapsedMs = now - fpsLastSampleMs
  const session = player.session
  const progressRatio = session?.loopState.durationUs ? session.currentUs / session.loopState.durationUs : 0
  const frameProfile = beginRenderFrame({ currentUs: session?.currentUs ?? 0, progressRatio, notesTotal: session?.notes.length ?? 0, rafDeltaMs: rawDt })
  try {
    if (elapsedMs >= 500) {
      lastFps = fpsFrames * 1000 / elapsedMs
      fpsFrames = 0
      fpsLastSampleMs = now
    }
    setPlaybackGauge(frameProfile, 'fps', lastFps)
    addPlaybackCounter(frameProfile, rawDt > 16.7 ? 'slowFrames16' : 'framesWithin16', 1)
    if (rawDt > 33.3) addPlaybackCounter(frameProfile, 'slowFrames33')
    if (rawDt > 50) addPlaybackCounter(frameProfile, 'slowFrames50')
    draw(frameProfile, rawDt)
  } catch (error) {
    console.error('[PianoRoll] render frame failed:', error)
  } finally {
    endRenderFrame(frameProfile)
  }
  rafId = requestAnimationFrame(drawFrame)
}

function canDirectEditFinger() {
  const session = player.session
  if (!session) return false
  return canDirectEditFingerNotes({
    mode: session.mode,
    bookmarkMode: Boolean(props.bookmarkMode),
    customHandActive: isCustomHandActive(),
    showFallingNotes: settings.showFallingNotes,
    directFingerEdit: settings.directFingerEdit,
  })
}

function canClickNotesForFingerEdit() {
  return Boolean(props.fingerMode || canDirectEditFinger())
}

function visibleLaidOutNotes(session: NonNullable<typeof player.session>) {
  syncTrackRenderMeta(session)
  const laidOutVisible = layoutNotes(
    session.notes,
    session.currentUs,
    3.25 / (session.zoomPercent / 100),
    logicalWidth,
    logicalHeight,
    sessionKeyboardViewport(session),
  ).filter(note => visible(note))
  return sortNotesByRenderLayer(laidOutVisible, trackRenderMeta)
}

function findFingerNoteAtClientPoint(clientX: number, clientY: number) {
  const canvas = canvasRef.value
  const session = player.session
  if (!canvas || !session) return null
  const rect = canvas.getBoundingClientRect()
  const x = clientX - rect.left
  const y = clientY - rect.top
  const backgroundTrackIds = getBackgroundTrackIds(session.tracks)
  const note = findNoteAtPoint(visibleLaidOutNotes(session).filter(n => !backgroundTrackIds.has(n.trackId)), x, y)
  if (!note) return null
  const top = note.y - note.height
  return {
    note,
    anchor: {
      x: rect.left + note.x,
      y: rect.top + top,
      width: note.width,
      height: note.height,
    },
  }
}

function trySelectFingerNoteAtClientPoint(
  clientX: number,
  clientY: number,
  fallbackHit: ReturnType<typeof findFingerNoteAtClientPoint> = null,
) {
  if (!canClickNotesForFingerEdit()) return false
  const hit = findFingerNoteAtClientPoint(clientX, clientY) ?? fallbackHit
  if (!hit) return false
  emit('selectFingerNote', hit.note, hit.anchor)
  return true
}

function handleTouchStart(event: TouchEvent) {
  if (!player.session) return
  if (event.touches.length !== 1) {
    pendingTouchFingerHit = null
    return
  }

  const touch = event.touches[0]
  lastTouchInteractionMs = performance.now()
  touchStartX = touch.clientX
  touchStartY = touch.clientY
  touchStartUs = player.session.currentUs
  touchStartMs = lastTouchInteractionMs
  touchMoved = false
  isTouchDragging = false
  pendingTouchFingerHit = canClickNotesForFingerEdit()
    ? findFingerNoteAtClientPoint(touch.clientX, touch.clientY)
    : null
}

function handleTouchMove(event: TouchEvent) {
  if (!player.session) return
  if (event.touches.length !== 1) {
    if (isTouchDragging) player.unblockPlaybackOutput()
    isTouchDragging = false
    touchMoved = true
    pendingTouchFingerHit = null
    return
  }

  const touch = event.touches[0]
  if (!touchMoved && !isTapGesture(touchStartX, touchStartY, touch.clientX, touch.clientY, 0, DEFAULT_TOUCH_TAP_MAX_DISTANCE_PX)) {
    touchMoved = true
    pendingTouchFingerHit = null
    if (player.canSeek) {
      isTouchDragging = true
      player.blockPlaybackOutput()
    }
  }

  if (!isTouchDragging || !player.canSeek) return

  event.preventDefault()

  const deltaY = touch.clientY - touchStartY

  // Kéo lên (deltaY < 0) -> tua thuận (tăng currentUs)
  // Kéo xuống (deltaY > 0) -> tua ngược (giảm currentUs)
  const windowUs = sessionWindowUs(player.session)
  const usPerPixel = windowUs / logicalHeight * SCROLL_SENSITIVITY
  const deltaUs = deltaY * usPerPixel

  const targetUs = touchStartUs + deltaUs
  player.seekToUs(targetUs)
}

function handleTouchEnd(event: TouchEvent) {
  const wasDragging = isTouchDragging
  const capturedHit = pendingTouchFingerHit
  pendingTouchFingerHit = null
  if (isTouchDragging) player.unblockPlaybackOutput()
  isTouchDragging = false
  lastTouchInteractionMs = performance.now()

  if (!wasDragging && !touchMoved && event.changedTouches.length === 1) {
    const touch = event.changedTouches[0]
    if (
      isTapGesture(touchStartX, touchStartY, touch.clientX, touch.clientY, lastTouchInteractionMs - touchStartMs, DEFAULT_TOUCH_TAP_MAX_DISTANCE_PX)
      && trySelectFingerNoteAtClientPoint(touch.clientX, touch.clientY, capturedHit)
    ) {
      if (event.cancelable) event.preventDefault()
    }
  }
}

function getCanvasCoordinates(event: MouseEvent) {
  const canvas = canvasRef.value
  if (!canvas) return null
  const rect = canvas.getBoundingClientRect()
  return {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top
  }
}

function yToTimeUs(y: number, session: NonNullable<typeof player.session>) {
  const windowUs = sessionWindowUs(session)
  return session.currentUs + (1 - y / logicalHeight) * windowUs
}

function getHoveredLoopEdge(y: number, session: NonNullable<typeof player.session>): LoopDragEdge {
  const loopState = session.loopState
  if (!props.loopSetupActive || !player.loopRegionConfigured) return null

  const windowUs = sessionWindowUs(session)
  const loopStartY = logicalHeight - ((loopState.startUs - session.currentUs) / windowUs) * logicalHeight
  const loopEndY = logicalHeight - ((loopState.endUs - session.currentUs) / windowUs) * logicalHeight

  if (Math.abs(y - loopStartY) <= LOOP_EDGE_HIT_ZONE) return 'start'
  if (Math.abs(y - loopEndY) <= LOOP_EDGE_HIT_ZONE) return 'end'
  return null
}

function getMarqueeSelectedIds(m: CustomMarqueeState): string[] {
  const session = player.session
  const edit = props.customHandEdit
  if (!session || !edit || !logicalWidth || !logicalHeight) return []
  const targetNotes = session.notes.filter(note => note.trackId === edit.trackId)
  const selected = findNotesInTimeXMarquee(targetNotes, {
    minX: m.startX,
    maxX: m.currentX,
    minUs: m.startUs,
    maxUs: m.currentUs,
    viewportWidth: logicalWidth,
    viewportHeight: logicalHeight,
    windowUs: sessionWindowUs(session),
    viewport: sessionKeyboardViewport(session),
  })
  return selected.map(note => note.id)
}

function refreshCustomMarqueeSelection() {
  if (!customMarquee || !customMarquee.dragged) {
    customMarqueeSelectedIds.clear()
    return
  }
  customMarqueeSelectedIds = new Set(getMarqueeSelectedIds(customMarquee))
}

function cancelCustomMarquee(keepCtrl = false) {
  customMarquee = null
  customMarqueeSelectedIds.clear()
  window.removeEventListener('mousemove', handleMouseMove)
  window.removeEventListener('mouseup', handleMouseUp)
  customCtrlHeld = keepCtrl
}

function findCustomHandNoteAtPoint(x: number, y: number): SessionNote | null {
  const session = player.session
  const edit = props.customHandEdit
  if (!session || !edit) return null
  const targetNotes = visibleLaidOutNotes(session).filter(note => note.trackId === edit.trackId)
  return findNoteAtPoint(targetNotes, x, y)
}

function handleCanvasMouseMove(event: MouseEvent) {
  const canvas = canvasRef.value
  const session = player.session
  if (!canvas || !session) return

  const coords = getCanvasCoordinates(event)
  if (!coords) return

  customCursorPos = coords
  customCtrlHeld = event.ctrlKey || event.metaKey || Boolean(customMarquee)
  if (isCustomHandActive()) {
    const hovered = findCustomHandNoteAtPoint(coords.x, coords.y)
    hoveredCustomNoteId = hovered?.id ?? null
  } else {
    hoveredCustomNoteId = null
  }

  if (props.fingerMode) {
    const hit = findFingerNoteAtClientPoint(event.clientX, event.clientY)
    const nextId = hit?.note.id ?? null
    if (nextId !== hoveredFingerNoteId) {
      hoveredFingerNoteId = nextId
      emit('hoverFingerNote', hit?.note ?? null)
    }
  } else if (hoveredFingerNoteId !== null) {
    hoveredFingerNoteId = null
    emit('hoverFingerNote', null)
  }

  const edge = getHoveredLoopEdge(coords.y, session)
  if (edge) {
    canvas.style.cursor = 'ns-resize'
  } else if (isCustomHandActive() && (customCtrlHeld || Boolean(customMarquee))) {
    canvas.style.cursor = 'crosshair'
  } else if (isCustomHandActive() && hoveredCustomNoteId) {
    canvas.style.cursor = 'pointer'
  } else if (props.fingerMode || (canDirectEditFinger() && Boolean(findFingerNoteAtClientPoint(event.clientX, event.clientY)))) {
    canvas.style.cursor = 'pointer'
  } else if (player.canSeek) {
    canvas.style.cursor = isMouseSeeking || isTouchDragging ? 'grabbing' : 'grab'
  } else {
    canvas.style.cursor = 'default'
  }
}

function handleCanvasMouseLeave() {
  hoveredCustomNoteId = null
  if (hoveredFingerNoteId !== null) {
    hoveredFingerNoteId = null
    emit('hoverFingerNote', null)
  }
  if (!customMarquee) {
    customCursorPos = null
    customCtrlHeld = false
  }
}

function handleCustomHandKeyEvent(event: KeyboardEvent) {
  if (event.type === 'keydown' && event.key === 'Escape' && customMarquee) {
    event.preventDefault()
    event.stopPropagation()
    cancelCustomMarquee(event.ctrlKey || event.metaKey)
    return
  }
  customCtrlHeld = event.ctrlKey || event.metaKey || Boolean(customMarquee)
}

function handleContextMenu(event: MouseEvent) {
  if (isCustomHandActive()) {
    event.preventDefault()
  }
}

function handleLoopEdgeDrag(event: MouseEvent) {
  if (!draggingLoopEdge || !player.session) return

  const coords = getCanvasCoordinates(event)
  if (!coords) return

  const timeUs = yToTimeUs(coords.y, player.session)
  const snapped = player.snapToMeasure(timeUs)
  const loop = player.session.loopState

  if (draggingLoopEdge === 'start') {
    if (snapped < loop.endUs && snapped >= 0) {
      player.setLoopRegion(snapped, loop.endUs)
    }
  } else {
    const durationUs = loop.durationUs
    if (snapped > loop.startUs && snapped <= durationUs) {
      player.setLoopRegion(loop.startUs, snapped)
    }
  }
}

function handleLoopEdgeDragEnd() {
  if (draggingLoopEdge) player.unblockPlaybackOutput()
  draggingLoopEdge = null
  window.removeEventListener('mousemove', handleLoopEdgeDrag)
  window.removeEventListener('mouseup', handleLoopEdgeDragEnd)
}

function handleWheel(event: WheelEvent) {
  if (event.ctrlKey) return
  const session = player.session
  if (!session || !player.canSeek) return

  const normalizedDeltaY = normalizeWheelDeltaY(event.deltaY, event.deltaMode, logicalHeight)
  if (!normalizedDeltaY) return

  event.preventDefault()

  const windowUs = sessionWindowUs(session)
  const scrollUs = (-normalizedDeltaY / 100) * (windowUs * 0.1)

  player.seekToUs(session.currentUs + scrollUs)
  if (customMarquee) {
    customMarquee.currentUs = yToTimeUs(customMarquee.currentY, session)
    if (customMarquee.dragged) refreshCustomMarqueeSelection()
  }
}

function handleBookmarkGapClick(event: MouseEvent) {
  if (!props.bookmarkMode) return false

  const session = player.session
  if (!session) return false

  const coords = getCanvasCoordinates(event)
  if (!coords) return false

  if (coords.x > BOOKMARK_GAP_WIDTH) return false

  const timeUs = yToTimeUs(coords.y, session)
  if (timeUs < 0) return false

  player.addUserBookmark(timeUs)
  return true
}

function handleMouseDown(event: MouseEvent) {
  const isRightButton = event.button === 2
  if (event.button !== 0 && !(isRightButton && isCustomHandActive())) return
  if (performance.now() - lastTouchInteractionMs < 400) return

  if (!isRightButton && handleBookmarkGapClick(event)) {
    event.preventDefault()
    return
  }

  const session = player.session
  if (!session) return

  const coords = getCanvasCoordinates(event)
  if (!coords) return

  if (!isRightButton) {
    const edge = getHoveredLoopEdge(coords.y, session)
    if (edge) {
      draggingLoopEdge = edge
      player.blockPlaybackOutput()
      window.addEventListener('mousemove', handleLoopEdgeDrag)
      window.addEventListener('mouseup', handleLoopEdgeDragEnd)
      return
    }
  }

  if (isCustomHandActive() && props.customHandEdit && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    const rollH = Math.max(1, logicalHeight - HIT_LINE_HEIGHT)
    const cx = Math.max(0, Math.min(logicalWidth, coords.x))
    const cy = Math.max(0, Math.min(rollH, coords.y))
    const startUs = yToTimeUs(cy, session)
    customMarquee = {
      startX: cx,
      startY: cy,
      currentX: cx,
      currentY: cy,
      startUs,
      currentUs: startUs,
      dragged: false,
      role: isRightButton ? 'right' : props.customHandEdit.activeTool,
    }
    customMarqueeSelectedIds.clear()
    customCtrlHeld = true
    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
    return
  }

  if (isRightButton && isCustomHandActive()) {
    event.preventDefault()
  }

  if (!player.canSeek && !canClickNotesForFingerEdit() && !isCustomHandActive()) return

  mouseButton = event.button
  mouseDownX = event.clientX
  mouseDownY = event.clientY
  mouseDownMs = performance.now()
  mouseDragged = false
  isMouseSeeking = false
  pendingMouseFingerHit = !isRightButton && !isCustomHandActive() && canClickNotesForFingerEdit()
    ? findFingerNoteAtClientPoint(event.clientX, event.clientY)
    : null
  touchStartY = event.clientY
  touchStartUs = session.currentUs

  window.addEventListener('mousemove', handleMouseMove)
  window.addEventListener('mouseup', handleMouseUp)
}

function handleMouseMove(event: MouseEvent) {
  const session = player.session
  if (!session) return

  if (customMarquee) {
    event.preventDefault()
    const coords = getCanvasCoordinates(event)
    if (!coords) return
    const rollH = Math.max(1, logicalHeight - HIT_LINE_HEIGHT)
    const cx = Math.max(0, Math.min(logicalWidth, coords.x))
    const cy = Math.max(0, Math.min(rollH, coords.y))
    customMarquee.currentX = cx
    customMarquee.currentY = cy
    customMarquee.currentUs = yToTimeUs(cy, session)
    customCursorPos = { x: cx, y: cy }
    if (!customMarquee.dragged && Math.hypot(cx - customMarquee.startX, cy - customMarquee.startY) > 4) {
      customMarquee.dragged = true
    }
    refreshCustomMarqueeSelection()
    return
  }

  if (mouseButton === 2) {
    if (!mouseDragged && !isTapGesture(mouseDownX, mouseDownY, event.clientX, event.clientY, 0, DEFAULT_TAP_MAX_DISTANCE_PX)) {
      mouseDragged = true
    }
    return
  }

  if (!mouseDragged && !isTapGesture(mouseDownX, mouseDownY, event.clientX, event.clientY, 0, DEFAULT_TAP_MAX_DISTANCE_PX)) {
    mouseDragged = true
    pendingMouseFingerHit = null
    if (player.canSeek) {
      isMouseSeeking = true
      player.blockPlaybackOutput()
    }
  }

  if (!isMouseSeeking || !player.canSeek) return

  event.preventDefault()

  const deltaY = event.clientY - touchStartY

  const windowUs = sessionWindowUs(session)
  const usPerPixel = windowUs / logicalHeight * SCROLL_SENSITIVITY
  const deltaUs = deltaY * usPerPixel

  const targetUs = touchStartUs + deltaUs
  player.seekToUs(targetUs)
}

function handleMouseUp(event: MouseEvent) {
  const activeMarquee = customMarquee
  const wasSeeking = isMouseSeeking
  const button = mouseButton
  const capturedHit = pendingMouseFingerHit
  pendingMouseFingerHit = null
  customMarquee = null
  customMarqueeSelectedIds.clear()
  if (isMouseSeeking) player.unblockPlaybackOutput()
  isMouseSeeking = false
  mouseButton = 0
  customCtrlHeld = event.ctrlKey || event.metaKey
  window.removeEventListener('mousemove', handleMouseMove)
  window.removeEventListener('mouseup', handleMouseUp)

  if (activeMarquee) {
    if (activeMarquee.dragged) {
      const ids = getMarqueeSelectedIds(activeMarquee)
      if (ids.length) emit('applyCustomHandBatch', ids, activeMarquee.role)
    } else {
      const note = findCustomHandNoteAtPoint(activeMarquee.startX, activeMarquee.startY)
      if (note) emit('applyCustomHandNote', note.id, activeMarquee.role)
    }
    return
  }

  if (!wasSeeking && !mouseDragged && isTapGesture(mouseDownX, mouseDownY, event.clientX, event.clientY, performance.now() - mouseDownMs, DEFAULT_TAP_MAX_DISTANCE_PX)) {
    if (isCustomHandActive() && props.customHandEdit) {
      const coords = getCanvasCoordinates(event)
      if (coords) {
        const note = findCustomHandNoteAtPoint(coords.x, coords.y)
        if (note) {
          emit('applyCustomHandNote', note.id, button === 2 ? 'right' : props.customHandEdit.activeTool)
        }
      }
      return
    }
    if (button === 0) {
      trySelectFingerNoteAtClientPoint(event.clientX, event.clientY, capturedHit)
    }
  }
}

onMounted(() => {
  resizeCanvas()
  const canvas = canvasRef.value
  if (canvas) {
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(handleResize)
      resizeObserver.observe(canvas)
    } else {
      window.addEventListener('resize', handleResize)
    }

    canvas.addEventListener('touchstart', handleTouchStart, { passive: true })
    canvas.addEventListener('touchmove', handleTouchMove, { passive: false })
    canvas.addEventListener('touchend', handleTouchEnd)
    canvas.addEventListener('touchcancel', handleTouchEnd)
    canvas.addEventListener('mousedown', handleMouseDown)
    canvas.addEventListener('mousemove', handleCanvasMouseMove)
    canvas.addEventListener('mouseleave', handleCanvasMouseLeave)
    canvas.addEventListener('contextmenu', handleContextMenu)
    canvas.addEventListener('wheel', handleWheel, { passive: false })
  }
  window.addEventListener('keydown', handleCustomHandKeyEvent, true)
  window.addEventListener('keyup', handleCustomHandKeyEvent)
  rafId = requestAnimationFrame(drawFrame)
})

onBeforeUnmount(() => {
  if (activeNoteOverlayKey) {
    unsubscribeThemeImage(activeNoteOverlayKey, onNoteOverlayReady)
    activeNoteOverlayKey = ''
  }
  customMarquee = null
  customMarqueeSelectedIds.clear()
  pendingMouseFingerHit = null
  pendingTouchFingerHit = null
  if (isTouchDragging || isMouseSeeking || draggingLoopEdge) player.unblockPlaybackOutput(true)
  if (rafId !== null) cancelAnimationFrame(rafId)
  resizeObserver?.disconnect()
  window.removeEventListener('resize', handleResize)
  window.removeEventListener('keydown', handleCustomHandKeyEvent, true)
  window.removeEventListener('keyup', handleCustomHandKeyEvent)

  const canvas = canvasRef.value
  if (canvas) {
    canvas.removeEventListener('touchstart', handleTouchStart)
    canvas.removeEventListener('touchmove', handleTouchMove)
    canvas.removeEventListener('touchend', handleTouchEnd)
    canvas.removeEventListener('touchcancel', handleTouchEnd)
    canvas.removeEventListener('mousedown', handleMouseDown)
    canvas.removeEventListener('mousemove', handleCanvasMouseMove)
    canvas.removeEventListener('mouseleave', handleCanvasMouseLeave)
    canvas.removeEventListener('contextmenu', handleContextMenu)
    canvas.removeEventListener('wheel', handleWheel)
  }
  window.removeEventListener('mousemove', handleMouseMove)
  window.removeEventListener('mouseup', handleMouseUp)
  window.removeEventListener('mousemove', handleLoopEdgeDrag)
  window.removeEventListener('mouseup', handleLoopEdgeDragEnd)
})
</script>

<template>
  <canvas ref="canvasRef" class="roll" :class="{ 'roll--seekable': player.canSeek, 'roll--transparent': props.transparentBackground }"></canvas>
</template>

<style scoped>
.roll { position: relative; z-index: 1; width: 100%; height: 100%; display: block; background: var(--color-bg-page, #303030); touch-action: none; }
.roll--transparent { background: transparent; }
.roll--seekable { cursor: grab; }
.roll--seekable:active { cursor: grabbing; }
</style>
