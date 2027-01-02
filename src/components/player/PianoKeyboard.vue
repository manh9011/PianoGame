<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { usePlayerStore } from '../../stores/playerStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useThemeStore } from '../../stores/themeStore'
import { useFreePlayStore, getFreePlayTrackLoopDurationUs } from '../../stores/freePlayStore'
import { drawPatternOverlay } from '../../modules/render/surfacePatterns'
import { getCachedThemeImage, unsubscribeThemeImage } from '../../modules/theme/themeImageCache'
import { DEFAULT_DARK_STAGE_STYLE } from '../../modules/theme/themeTypes'
import { DEFAULT_DARK_THEME_ID } from '../../modules/theme/builtinThemes'
import { createPianoKeys, type PianoKey } from '../../modules/render/pianoGeometry'
import { getKeyboardLabel, getNoteLabel, getVirtualPianoNoteIdFromKey } from '../../modules/render/pianoLabels'
import { scaleVelocity } from '../../modules/settings/musicDevices'
import { drawReachedNoteLabel, notesStartingBetween } from '../../modules/render/pianoRollLayout'
import { collectChordAtStart } from '../../modules/game/hitDetection'
import { HAND_COLORS } from '../../modules/game/handAssignment'
import { CUSTOM_NOTE_ROLE_COLORS, getNoteRenderLayerPriority, isTrackExcludedFromFingering, isTrackVisible, pickHighestPriorityCandidate, TRACK_INVISIBLE_COLOR } from '../../modules/game/trackProperties'
import { getKeyboardRange, getKeyboardViewport, isNoteInRange, type KeyboardRange } from '../../modules/render/keyboardRange'
import { drawKeyboardHitLine, keyboardWhiteKeyTopOffset } from '../../modules/render/hitLineRenderer'
import {
  computeKeyTintAlpha,
  drawBlackKeyTint,
  drawKeyIndicatorBadge,
  drawWaitKeyIndicator,
  drawWhiteKeyTint,
} from '../../modules/render/keyIndicatorRenderer'
import { computeUpcomingKeyPreviews, type UpcomingKeyPreviewItem } from '../../modules/render/upcomingKeyPreview'
import { createSpriteCanvas } from '../../modules/render/canvasSpriteCache'
import type { Hand, SessionNote } from '../../modules/game/playSession'

const props = defineProps<{
  transparentBackground?: boolean
  previewActiveFromTimeline?: boolean
  surfaceOpacity?: number
}>()

const keys = createPianoKeys()
const keyByNoteId = new Map(keys.map(k => [k.noteId, k]))
const whiteKeys = keys.filter(k => !k.black)
const blackKeys = keys.filter(k => k.black)
const player = usePlayerStore()
const settings = useSettingsStore()
const themeStore = useThemeStore()
const freePlay = useFreePlayStore()
const kbTheme = computed(() => themeStore.effectiveTheme.keyboard)
const translucentSurface = computed(() => (props.surfaceOpacity ?? 1) < 1)
const keyboardHitLineColor = computed(() => {
  const theme = themeStore.effectiveTheme
  if (theme.id === DEFAULT_DARK_THEME_ID && theme.stage.hitLineActiveColor === DEFAULT_DARK_STAGE_STYLE.hitLineActiveColor) {
    return '#e01b24'
  }
  return theme.stage.hitLineActiveColor || '#e01b24'
})
let activeKbOverlayKey = ''
function onKbOverlayReady() {
  invalidateKeyboardBaseLayer()
  requestDraw()
}
function getKbOverlayImage(): { img: HTMLImageElement | null; key: string } {
  const src = kbTheme.value.overlayImage
  if (src && src.kind !== 'none' && src.opacity > 0) {
    const resolved = getCachedThemeImage(src, onKbOverlayReady)
    if (activeKbOverlayKey && activeKbOverlayKey !== resolved.key) {
      unsubscribeThemeImage(activeKbOverlayKey, onKbOverlayReady)
    }
    activeKbOverlayKey = resolved.key
    return { img: resolved.img, key: resolved.img ? resolved.key : '' }
  }
  if (activeKbOverlayKey) {
    unsubscribeThemeImage(activeKbOverlayKey, onKbOverlayReady)
    activeKbOverlayKey = ''
  }
  return { img: null, key: '' }
}
watch(kbTheme, () => {
  invalidateKeyboardBaseLayer()
  requestDraw()
}, { deep: true })
watch(keyboardHitLineColor, () => {
  invalidateKeyboardBaseLayer()
  requestDraw()
})
const canvasRef = ref<HTMLCanvasElement | null>(null)
const pointerNotes = new Map<number, number>()
const pressedComputerKeys = new Set<string>()
const REPRESS_RELEASE_MS = 85
const REPRESS_FLASH_MS = 130
const pressFlashStartedAt = new Map<number, number>()
const renderedPressCounts = new Map<number, number>()
const renderedActiveNotes = new Map<number, boolean>()
let pressFlashSession: object | null = null

type NotesByPitchCache = { notes: SessionNote[]; fingeringVersion: number; byPitch: Map<number, SessionNote[]> }
const notesByPitchCache = new WeakMap<object, NotesByPitchCache>()

let resizeObserver: ResizeObserver | null = null
let rafId: number | null = null
let dirty = true
let animatingPressFlash = false
let lastFrameMs = 0
let logicalWidth = 0
let logicalHeight = 0
let pixelRatio = 1
let keyboardBaseCanvas: HTMLCanvasElement | null = null
let keyboardBaseKey = ''
let keyboardBlackLayerCanvas: HTMLCanvasElement | null = null
let keyboardBlackLayerKey = ''
let diagnosticLogged = false

const blackKeyRaisedImage = new Image()
blackKeyRaisedImage.onload = () => {
  invalidateKeyboardBaseLayer()
  requestDraw()
}
blackKeyRaisedImage.src = `${import.meta.env.BASE_URL}keys/black-key-raised.png`

const blackKeyPressedImage = new Image()
blackKeyPressedImage.onload = () => {
  invalidateKeyboardBaseLayer()
  requestDraw()
}
blackKeyPressedImage.src = `${import.meta.env.BASE_URL}keys/black-key-pressed.png`

const keyboardRange = computed<KeyboardRange>(() => {
  const session = player.session
  return session?.keyboardRange ?? getKeyboardRange(settings.keyboardRangeMode, session?.notes ?? [], settings.customKeyboardRange)
})

const keyboardViewport = computed(() => getKeyboardViewport(keyboardRange.value, settings.zoomKeyboardToRange))

const visibleWhiteKeys = computed(() => {
  const vp = keyboardViewport.value
  return whiteKeys.filter(key => key.noteId >= vp.lowNote && key.noteId <= vp.highNote)
})

const visibleBlackKeys = computed(() => {
  const vp = keyboardViewport.value
  return blackKeys.filter(key => key.noteId >= vp.lowNote && key.noteId <= vp.highNote)
})

function isKeyDisabled(noteId: number): boolean {
  return !isNoteInRange(noteId, keyboardRange.value)
}

interface KeyRect { key: PianoKey; x: number; y: number; width: number; height: number }

function blackKeyHeight() {
  const canvas = canvasRef.value
  const source = canvas?.parentElement ?? canvas
  const value = source ? parseFloat(getComputedStyle(source).getPropertyValue('--black-key-height')) : Number.NaN
  return Number.isFinite(value) && value > 0 ? value : logicalHeight * (95 / 150)
}

function keyRect(key: PianoKey): KeyRect {
  const vp = keyboardViewport.value
  const unitWidth = logicalWidth / vp.whiteKeyCount
  return {
    key,
    x: (key.x - vp.startWhiteX) * unitWidth,
    y: key.black ? 2 : 0,
    width: key.width * unitWidth,
    height: key.black ? blackKeyHeight() : logicalHeight,
  }
}

function trackForId(trackId: number | undefined) {
  const session = player.session
  return session?.tracks.find(track => track.trackId === trackId) ?? null
}

function isVisibleTrackId(trackId: number | undefined) {
  return isTrackVisible(trackForId(trackId))
}

function visibleAutoTrackId(session: NonNullable<typeof player.session>, noteId: number) {
  if (!session.autoActiveNotes.has(noteId)) return undefined
  const trackId = session.autoActiveNoteTrackIds.get(noteId)
  return trackId !== undefined && isVisibleTrackId(trackId) ? trackId : undefined
}

function visibleInputTrackId(session: NonNullable<typeof player.session>, noteId: number) {
  if (!session.activeNotes.has(noteId)) return undefined
  const trackId = session.activeNoteTrackIds.get(noteId)
  return isVisibleTrackId(trackId) ? trackId : undefined
}

let cachedFreePlayFrameTime = -1
const cachedFreePlayNotes = new Map<number, SessionNote[]>()
let cachedTimelineSession: object | null = null
let cachedTimelineKey = ''
const cachedTimelineNotes = new Map<number, SessionNote[]>()

function shouldPreviewTimelineNotes(session: NonNullable<typeof player.session>) {
  if (props.previewActiveFromTimeline) return true
  return Boolean(session.paused && !session.finished && !session.melodyWaitNoteId && session.currentUs >= 0 && session.notes.length > 0)
}

function ensureTimelineNotesMap(session: NonNullable<typeof player.session>) {
  if (!shouldPreviewTimelineNotes(session)) {
    if (cachedTimelineKey !== '' || cachedTimelineSession !== null) {
      cachedTimelineSession = null
      cachedTimelineKey = ''
      cachedTimelineNotes.clear()
    }
    return cachedTimelineNotes
  }

  const trackKey = session.tracks.map(t => `${t.trackId}:${t.mode}:${t.color}:${t.role ?? ''}`).join(',')
  const key = `${session.notes.length}:${Math.round(session.currentUs)}:${trackKey}`
  if (cachedTimelineSession === session && key === cachedTimelineKey) return cachedTimelineNotes

  cachedTimelineSession = session
  cachedTimelineKey = key
  cachedTimelineNotes.clear()
  const nowUs = session.currentUs
  for (const note of session.notes) {
    if (note.start > nowUs || note.end <= nowUs) continue
    if (!isVisibleTrackId(note.trackId)) continue
    let list = cachedTimelineNotes.get(note.noteId)
    if (!list) {
      list = []
      cachedTimelineNotes.set(note.noteId, list)
    }
    list.push(note)
  }
  return cachedTimelineNotes
}

function prepareFreePlayNotes(nowMs: number) {
  if (player.session?.mode !== 'listen') return
  if (nowMs === cachedFreePlayFrameTime) return
  cachedFreePlayFrameTime = nowMs
  cachedFreePlayNotes.clear()
  
  const nowUs = freePlay.status === 'recording' && freePlay.recordStartMs
    ? Math.max(0, Math.round((performance.now() - freePlay.recordStartMs) * 1000))
    : (freePlay.viewUs ?? freePlay.recordingDurationUs)
    
  for (const track of freePlay.tracks) {
    if (!track.notes.length || track.color === TRACK_INVISIBLE_COLOR) continue
    const loopDurationUs = getFreePlayTrackLoopDurationUs(track, freePlay.bpm, freePlay.timeSignature)
    if (loopDurationUs <= 0) continue
    const localUs = track.loop ? nowUs % loopDurationUs : nowUs
    if (!track.loop && nowUs > loopDurationUs) continue
    
    for (const note of track.notes) {
      if (note.startUs > localUs || note.endUs <= localUs) continue
      const list = cachedFreePlayNotes.get(note.noteId) ?? []
      if (!list.length) cachedFreePlayNotes.set(note.noteId, list)
      list.push({ trackId: track.id, hand: 'unknown', color: track.color } as unknown as SessionNote)
    }
  }
}

function freePlayTimelineNotesAt(noteId: number): SessionNote[] {
  return cachedFreePlayNotes.get(noteId) ?? []
}

function visibleTimelineNotesAt(noteId: number) {
  const session = player.session
  if (!session) return []
  const timelineList = ensureTimelineNotesMap(session).get(noteId)
  const freePlayList = session.mode === 'listen' ? freePlayTimelineNotesAt(noteId) : undefined
  if (!timelineList?.length) return freePlayList ?? []
  if (!freePlayList?.length) return timelineList
  return [...timelineList, ...freePlayList]
}

function timelineNoteFor(noteId: number) {
  const candidates = visibleTimelineNotesAt(noteId)
  if (!candidates.length) return null
  let best = candidates[0]
  let bestPriority = getNoteRenderLayerPriority(trackForId(best.trackId), best.hand)
  for (let i = 1; i < candidates.length; i += 1) {
    const candidate = candidates[i]
    const priority = getNoteRenderLayerPriority(trackForId(candidate.trackId), candidate.hand)
    if (priority > bestPriority) {
      bestPriority = priority
      best = candidate
    }
  }
  return best
}

function active(noteId: number) {
  const session = player.session
  return Boolean(
    (session?.activeNotes.has(noteId) && isVisibleTrackId(session.activeNoteTrackIds.get(noteId))) ||
    (session && visibleAutoTrackId(session, noteId) !== undefined) ||
    visibleTimelineNotesAt(noteId).length
  )
}

function notePressCount(noteId: number) {
  const session = player.session
  if (!session) return 0
  const inputPressCount = isVisibleTrackId(session.activeNoteTrackIds.get(noteId))
    ? session.activeNotePressCounts.get(noteId) ?? 0
    : 0
  const autoPressCount = visibleAutoTrackId(session, noteId) !== undefined
    ? session.autoActiveNotePressCounts.get(noteId) ?? 0
    : 0
  return inputPressCount + autoPressCount + visibleTimelineNotesAt(noteId).length
}

function updatePressFlashes(nowMs: number) {
  prepareFreePlayNotes(nowMs)
  
  const session = player.session
  if (pressFlashSession !== session) {
    pressFlashSession = session
    pressFlashStartedAt.clear()
    renderedPressCounts.clear()
    renderedActiveNotes.clear()
  }
  if (!session) return
  if (settings.advancedReduceAnimations) {
    pressFlashStartedAt.clear()
    return
  }

  for (const key of keys) {
    const noteId = key.noteId
    const isActive = active(noteId)
    const count = notePressCount(noteId)
    if (renderedPressCounts.get(noteId) !== count) {
      const wasActive = renderedActiveNotes.get(noteId) ?? false
      renderedPressCounts.set(noteId, count)
      if (count > 0 && isActive) {
        pressFlashStartedAt.set(noteId, wasActive ? nowMs : nowMs - REPRESS_RELEASE_MS)
      }
    }

    const startedAt = pressFlashStartedAt.get(noteId)
    if (!isActive || (startedAt !== undefined && nowMs - startedAt >= REPRESS_RELEASE_MS + REPRESS_FLASH_MS)) {
      pressFlashStartedAt.delete(noteId)
    }
    renderedActiveNotes.set(noteId, isActive)
  }
}

function forcingRelease(noteId: number, nowMs: number) {
  const startedAt = pressFlashStartedAt.get(noteId)
  return startedAt !== undefined && nowMs - startedAt < REPRESS_RELEASE_MS
}

function pressFlashStrength(noteId: number, nowMs: number) {
  const startedAt = pressFlashStartedAt.get(noteId)
  if (startedAt === undefined) return 0
  const elapsedAfterRelease = nowMs - startedAt - REPRESS_RELEASE_MS
  if (elapsedAfterRelease < 0) return 0
  return Math.max(0, 1 - elapsedAfterRelease / REPRESS_FLASH_MS)
}

function resolveActiveKeySource(session: NonNullable<typeof player.session>, noteId: number) {
  const candidates: Array<{ trackId: number; hand: Hand; color?: string }> = []
  const inputTrackId = visibleInputTrackId(session, noteId)
  if (inputTrackId !== undefined) {
    candidates.push({
      trackId: inputTrackId,
      hand: session.activeNoteHands.get(noteId) ?? 'unknown',
    })
  }
  const autoTrackId = visibleAutoTrackId(session, noteId)
  if (autoTrackId !== undefined) {
    candidates.push({
      trackId: autoTrackId,
      hand: session.autoActiveNoteHands.get(noteId) ?? 'unknown',
    })
  }
  const timelineNote = timelineNoteFor(noteId) as { trackId: number; hand: Hand; color?: string } | null
  if (timelineNote) {
    candidates.push({
      trackId: timelineNote.trackId,
      hand: timelineNote.hand,
      color: timelineNote.color,
    })
  }
  return pickHighestPriorityCandidate(candidates, candidate =>
    getNoteRenderLayerPriority(trackForId(candidate.trackId), candidate.hand),
  )
}

function activeColor(noteId: number) {
  const session = player.session
  if (!session) return HAND_COLORS.unknown
  const winner = resolveActiveKeySource(session, noteId)
  if (winner?.color && winner.color !== TRACK_INVISIBLE_COLOR) return winner.color
  const track = trackForId(winner?.trackId)
  if (track?.role === 'custom') {
    if (winner?.hand === 'left' || winner?.hand === 'right') {
      const matchingTrack = session.tracks.find(item => item.role === winner.hand && isTrackVisible(item))
      return matchingTrack?.color || CUSTOM_NOTE_ROLE_COLORS[winner.hand]
    }
    return CUSTOM_NOTE_ROLE_COLORS.background
  }
  if (track && isTrackVisible(track)) return track.color
  return HAND_COLORS[winner?.hand ?? 'unknown']
}

function notesByPitch() {
  const session = player.session
  if (!session) return null
  const cached = notesByPitchCache.get(session)
  if (cached?.notes === session.notes && cached.fingeringVersion === session.fingeringVersion) return cached.byPitch

  const byPitch = new Map<number, SessionNote[]>()
  for (const note of session.notes) {
    if (!note.finger || isTrackExcludedFromFingering(trackForId(note.trackId))) continue
    const list = byPitch.get(note.noteId) ?? []
    list.push(note)
    byPitch.set(note.noteId, list)
  }
  notesByPitchCache.set(session, { notes: session.notes, fingeringVersion: session.fingeringVersion, byPitch })
  return byPitch
}

function activeFingerLabel(noteId: number) {
  const session = player.session
  if (!session || !active(noteId)) return null
  const playableNoteId = noteId - session.octaveShift * 12
  const byPitch = notesByPitch()
  const candidates = playableNoteId === noteId
    ? byPitch?.get(noteId) ?? []
    : [...(byPitch?.get(noteId) ?? []), ...(byPitch?.get(playableNoteId) ?? [])]
  const winner = resolveActiveKeySource(session, noteId)
  const activeTrackId = winner?.trackId
  const activeHand = winner?.hand
  let best: { finger: number; score: number } | null = null

  for (const note of candidates) {
    if (!note.finger || !isVisibleTrackId(note.trackId)) continue
    const overlapsCurrentTime = note.start <= session.currentUs && note.end >= session.currentUs
    const distance = overlapsCurrentTime
      ? 0
      : Math.min(Math.abs(note.start - session.currentUs), Math.abs(note.end - session.currentUs))
    const trackPenalty = activeTrackId !== undefined && note.trackId !== activeTrackId ? 10_000_000 : 0
    const handPenalty = activeHand && note.hand !== activeHand ? 5_000_000 : 0
    const score = distance + trackPenalty + handPenalty
    if (!best || score < best.score) best = { finger: note.finger, score }
  }

  return best && settings.visibleFingers.includes(best.finger) ? String(best.finger) : null
}

function keyboardLabel(noteId: number) {
  if (settings.keyLabelMode === 'finger-hint') return activeFingerLabel(noteId)
  return getKeyboardLabel(settings.keyLabelMode, noteId, currentKeySignatureAccidentals(), settings.customNoteNames)
}

const labelStartUs = ref(-Infinity)
watch(() => player.session?.notes, () => {
  labelStartUs.value = player.session?.currentUs ?? -Infinity
})

const reachedLabels = computed(() => {
  const labels = new Map<number, { text: string; color: string }>()
  const session = player.session
  if (!session?.notes.length || !settings.showFallingNotes || !settings.showNoteLabels || session.finished) return labels
  const windowUs = 3_250_000 / (session.zoomPercent / 100)
  const fromUs = Math.max(labelStartUs.value, session.currentUs - windowUs * 0.1)
  const recent = notesStartingBetween(session.notes, fromUs, session.currentUs)
  if (!recent.length) return labels
  const accidentals = currentKeySignatureAccidentals()
  const labelPriorities = new Map<number, number>()
  for (const note of recent) {
    if (note.start >= session.currentUs) continue
    const track = trackForId(note.trackId)
    if (track?.mode === 'playedButHidden' || track?.color === TRACK_INVISIBLE_COLOR) continue
    const label = getNoteLabel(settings.noteLabelMode, note.noteId, accidentals, isTrackExcludedFromFingering(track) ? undefined : note.finger, settings.visibleFingers, settings.customNoteNames)
    if (!label) continue
    const priority = getNoteRenderLayerPriority(track, note.hand)
    const prevPriority = labelPriorities.get(note.noteId) ?? -1
    if (priority >= prevPriority) {
      labelPriorities.set(note.noteId, priority)
      labels.set(note.noteId, { text: label, color: track?.color ?? HAND_COLORS.unknown })
    }
  }
  return labels
})

function currentKeySignatureAccidentals() {
  const session = player.session
  if (!session) return 0
  let current = 0
  for (const signature of session.keySignatures) {
    if (signature.timeUs > session.currentUs) break
    current = signature.accidentals
  }
  return current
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
  const sizeChanged = logicalWidth !== cssWidth || logicalHeight !== cssHeight || pixelRatio !== nextPixelRatio
  logicalWidth = cssWidth
  logicalHeight = cssHeight
  pixelRatio = nextPixelRatio
  if (canvas.width !== nextWidth) canvas.width = nextWidth
  if (canvas.height !== nextHeight) canvas.height = nextHeight
  if (sizeChanged) {
    invalidateKeyboardBaseLayer()
    requestDraw()
  }
  return true
}

function handleResize() {
  resizeCanvas()
  requestDraw()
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

function drawWhiteKey(
  ctx: CanvasRenderingContext2D,
  rect: KeyRect,
  isActive = active(rect.key.noteId),
  isDisabled = isKeyDisabled(rect.key.noteId),
  pressFlash = 0,
  skipLabel = false,
) {
  const { key, x, y, width, height } = rect
  const kb = kbTheme.value
  const drawX = x + 0.25
  const drawY = y - keyboardWhiteKeyTopOffset()
  const drawWidth = Math.max(0, width - 0.5)
  const drawHeight = height - 0.5 - drawY
  const drawActive = isActive && !isDisabled
  const fill = ctx.createLinearGradient(drawX, drawY, drawX + drawWidth, drawY)
  if (drawActive) {
    const color = activeColor(key.noteId)
    fill.addColorStop(0, color)
    fill.addColorStop(1, color)
  } else if (isDisabled) {
    const baseHex = typeof kb.whiteKeyBottomColor === 'string' && /^#[\da-f]{3,6}$/i.test(kb.whiteKeyBottomColor.trim())
      ? kb.whiteKeyBottomColor.trim()
      : ''
    if (baseHex && themeStore.effectiveTheme.id !== DEFAULT_DARK_THEME_ID) {
      fill.addColorStop(0, shadeColor(baseHex, -56))
      fill.addColorStop(0.08, shadeColor(baseHex, -48))
      fill.addColorStop(0.88, shadeColor(baseHex, -52))
      fill.addColorStop(1, shadeColor(baseHex, -60))
    } else {
      fill.addColorStop(0, '#42433f')
      fill.addColorStop(0.08, '#555650')
      fill.addColorStop(0.88, '#4b4c47')
      fill.addColorStop(1, '#343530')
    }
  } else {
    fill.addColorStop(0, kb.whiteKeyBottomColor || '#e3e4df')
    fill.addColorStop(0.08, kb.whiteKeyTopColor || '#f7f7f3')
    fill.addColorStop(0.88, kb.whiteKeyTopColor || '#f1f1ed')
    fill.addColorStop(1, kb.whiteKeyBottomColor || '#d7d8d2')
  }

  roundedRect(ctx, drawX, drawY, drawWidth, drawHeight, 4)
  ctx.save()
  if (drawActive && kb.activeKeyGlow) {
    ctx.shadowColor = activeColor(key.noteId)
    ctx.shadowBlur = 10
  }
  ctx.fillStyle = fill
  ctx.fill()
  ctx.restore()
  ctx.lineWidth = 1
  ctx.strokeStyle = isDisabled ? '#111111' : (kb.whiteKeyBorderColor || '#000000')
  ctx.stroke()

  if (drawActive) {
    const glow = ctx.createLinearGradient(drawX, drawY, drawX, drawY + drawHeight)
    glow.addColorStop(0, 'rgba(255,255,255,0.28)')
    glow.addColorStop(0.4, 'rgba(255,255,255,0.06)')
    glow.addColorStop(1, 'rgba(0,0,0,0.18)')
    roundedRect(ctx, drawX + 1, drawY + 1, Math.max(0, drawWidth - 2), drawHeight - 2, 3)
    ctx.fillStyle = glow
    ctx.fill()

    if (pressFlash > 0) {
      const flash = ctx.createLinearGradient(drawX, drawY, drawX, drawY + drawHeight)
      flash.addColorStop(0, `rgba(255,255,255,${0.52 * pressFlash})`)
      flash.addColorStop(0.45, `rgba(255,255,255,${0.22 * pressFlash})`)
      flash.addColorStop(1, `rgba(255,255,255,${0.02 * pressFlash})`)
      roundedRect(ctx, drawX + 1, drawY + 1, Math.max(0, drawWidth - 2), drawHeight - 2, 3)
      ctx.fillStyle = flash
      ctx.fill()
    }
  } else if (isDisabled) {
    const shade = ctx.createLinearGradient(drawX, drawY, drawX, drawY + drawHeight)
    shade.addColorStop(0, 'rgba(0,0,0,0.22)')
    shade.addColorStop(0.55, 'rgba(0,0,0,0.1)')
    shade.addColorStop(1, 'rgba(0,0,0,0.28)')
    roundedRect(ctx, drawX + 1, drawY + 1, Math.max(0, drawWidth - 2), drawHeight - 2, 3)
    ctx.fillStyle = shade
    ctx.fill()
  }

  if (!translucentSurface.value && !skipLabel && settings.showKeyLabels && (settings.keyLabelMode !== 'finger-hint' || drawActive)) drawWhiteLabel(ctx, rect, drawActive)
}

function drawWhiteLabel(ctx: CanvasRenderingContext2D, rect: KeyRect, isActive = active(rect.key.noteId)) {
  const { key, x, width, height } = rect
  const label = keyboardLabel(key.noteId)
  if (!label) return

  const baseFontSize = 16
  const fontSize = Math.max(8, baseFontSize + settings.keyLabelSize * 2)
  ctx.save()
  ctx.font = `700 ${fontSize}px sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const labelY = height * (isActive ? 0.93 : 0.9)
  const strokeStyle = isActive ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.92)'
  const fillStyle = isActive ? 'rgba(0,0,0,0.92)' : (kbTheme.value.whiteLabelColor || 'rgba(0,0,0,0.9)')
  drawTextSprite(ctx, {
    text: label,
    maxWidth: Math.max(1, width - 2),
    font: `700 ${fontSize}px sans-serif`,
    lineWidth: 3,
    strokeStyle,
    fillStyle,
    x: x + width / 2,
    y: labelY,
    baseline: 'middle',
  })
  ctx.restore()
}

function drawBlackKey(ctx: CanvasRenderingContext2D, rect: KeyRect, isDown = active(rect.key.noteId), isDisabled = isKeyDisabled(rect.key.noteId), pressFlash = 0) {
  const { key, x, y, width, height } = rect
  const drawDown = isDown && !isDisabled
  const accent = activeColor(key.noteId)

  // =========================
  // 1) SLOT NGOÀI
  // =========================
  const slotX = Math.round(x) + 0.5
  const slotY = Math.round(y) + 0.5
  const slotW = Math.max(10, Math.round(width) - 1)
  const slotH = Math.max(24, Math.round(height) - 1)

  ctx.save()

  // Always fill the slot background to erase any unpressed key image or shadow from cached base layers
  pathRoundedRect(ctx, slotX, slotY, slotW, slotH, 3)
  ctx.fillStyle = '#000000'
  ctx.fill()

  // =========================
  // 2) BODY PHÍM
  // =========================
  const gapX = Math.max(2, Math.round(slotW * 0.09))
  const gapBottom = Math.max(2, Math.round(slotH * 0.025))

  const pressOffset = drawDown ? 1.3 : 0

  const bx = slotX + gapX - 0.5
  const by = slotY + pressOffset
  const bw = slotW - gapX * 2 + 1
  const bh = slotH - pressOffset - gapBottom + 2

  // Shadow ngoài thân phím (consistent blur to prevent groove jitter)
  ctx.shadowColor = drawDown ? 'rgba(0,0,0,0.2)' : isDisabled ? 'rgba(0,0,0,0.2)' : 'rgba(0,0,0,0.35)'
  ctx.shadowBlur = 2
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = drawDown ? 1 : isDisabled ? 0.5 : 1.5

  const kb = kbTheme.value
  const img = drawDown ? blackKeyPressedImage : blackKeyRaisedImage
  const drewPngSprite = !kb.useCustomBlackKeyColors && Boolean(img && img.complete && img.naturalWidth > 0)
  if (drewPngSprite) {
    ctx.drawImage(img, bx, by, bw, bh)
  } else {
    const topCol = kb.useCustomBlackKeyColors ? (kb.blackKeyTopColor || '#303030') : '#303030'
    const botCol = kb.useCustomBlackKeyColors ? (kb.blackKeyBottomColor || '#050505') : '#000000'
    const body = ctx.createLinearGradient(bx, by, bx + bw, by + bh)
    if (drawDown) {
      body.addColorStop(0, mixColors(topCol, accent, 0.74))
      body.addColorStop(0.55, mixColors(shadeColor(botCol, 12), accent, 0.62))
      body.addColorStop(1, mixColors(botCol, accent, 0.44))
    } else {
      body.addColorStop(0, topCol)
      body.addColorStop(0.52, shadeColor(botCol, 12))
      body.addColorStop(1, botCol)
    }
    pathBlackKeyLip(ctx, bx, by, bw, bh)
    ctx.fillStyle = body
    ctx.fill()
    if (drawDown) {
      const sheen = ctx.createLinearGradient(bx, by, bx, by + bh)
      sheen.addColorStop(0, 'rgba(255,255,255,0.22)')
      sheen.addColorStop(0.45, 'rgba(255,255,255,0.03)')
      sheen.addColorStop(1, 'rgba(0,0,0,0.24)')
      ctx.fillStyle = sheen
      ctx.fill()
      ctx.strokeStyle = 'rgba(255,255,255,0.28)'
      ctx.lineWidth = 0.75
      ctx.stroke()
    } else if (kb.useCustomBlackKeyColors) {
      ctx.strokeStyle = 'rgba(255,255,255,0.22)'
      ctx.lineWidth = 1
      ctx.stroke()
    }
  }

  ctx.shadowColor = 'transparent'
  ctx.shadowBlur = 0
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = 0

  if (drawDown && drewPngSprite) {
    ctx.globalCompositeOperation = 'multiply'
    ctx.fillStyle = accent
    ctx.beginPath()
    pathRoundedRect(ctx, bx, by, bw, bh, 3)
    ctx.clip()
    ctx.fill()
    ctx.globalCompositeOperation = 'source-over'
  } else if (isDisabled) {
    // Optional: make it darker if disabled
    ctx.fillStyle = 'rgba(0,0,0,0.5)'
    ctx.beginPath()
    pathRoundedRect(ctx, bx, by, bw, bh, 3)
    ctx.clip()
    ctx.fill()
  }

  if (drawDown && pressFlash > 0) {
    ctx.beginPath()
    pathRoundedRect(ctx, bx + 1, by + 1, Math.max(0, bw - 2), Math.max(0, bh - 2), 3)
    const flash = ctx.createLinearGradient(bx, by, bx, by + bh)
    flash.addColorStop(0, `rgba(255,255,255,${0.48 * pressFlash})`)
    flash.addColorStop(0.42, `rgba(255,255,255,${0.18 * pressFlash})`)
    flash.addColorStop(1, `rgba(255,255,255,${0.03 * pressFlash})`)
    ctx.fillStyle = flash
    ctx.fill()
  }

  if (!translucentSurface.value && settings.showKeyLabels && (settings.keyLabelMode !== 'finger-hint' || drawDown)) drawBlackLabel(ctx, rect, drawDown)

  ctx.restore()
}

function drawBlackLabel(ctx: CanvasRenderingContext2D, rect: KeyRect, isActive = active(rect.key.noteId)) {
  const { key, x, width, height } = rect
  const label = keyboardLabel(key.noteId)
  if (!label) return

  const baseFontSize = 9
  const fontSize = Math.max(6, baseFontSize + settings.keyLabelSize)
  ctx.save()
  ctx.font = `700 ${fontSize}px sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const labelY = height * (isActive ? 0.83 : 0.8)
  const strokeStyle = isActive ? 'rgba(0,0,0,0.45)' : 'rgba(0,0,0,0.75)'
  const fillStyle = isActive ? 'rgba(255,255,255,0.92)' : (kbTheme.value.blackLabelColor || 'rgba(245,245,245,0.9)')
  drawTextSprite(ctx, {
    text: label,
    maxWidth: Math.max(1, width - 2),
    font: `700 ${fontSize}px sans-serif`,
    lineWidth: 2.5,
    strokeStyle,
    fillStyle,
    x: x + width / 2,
    y: labelY,
    baseline: 'middle',
  })
  ctx.restore()
}

function pathRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rr = Math.max(0, Math.min(r, Math.min(w, h) / 2))
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.lineTo(x + w - rr, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr)
  ctx.lineTo(x + w, y + h - rr)
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h)
  ctx.lineTo(x + rr, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr)
  ctx.lineTo(x, y + rr)
  ctx.quadraticCurveTo(x, y, x + rr, y)
  ctx.closePath()
}

function pathBlackKeyLip(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const inset = Math.max(2, w * 0.14)
  const sideCurve = Math.min(4.5, h * 0.6)

  ctx.beginPath()

  // đáy trái
  ctx.moveTo(x + 1, y + h)

  // cạnh trái đi lên
  ctx.lineTo(x + 1, y + sideCurve + 1)

  // cong vát vào
  ctx.quadraticCurveTo(x + 1, y + 1, x + inset, y + 1)

  // ngang trên
  ctx.lineTo(x + w - inset, y + 1)

  // cong vát vào bên phải
  ctx.quadraticCurveTo(x + w - 1, y + 1, x + w - 1, y + sideCurve + 1)

  // cạnh phải đi xuống
  ctx.lineTo(x + w - 1, y + h)

  ctx.closePath()
}

function parseCssColorRgb(input: string): { r: number; g: number; b: number } | null {
  const s = input.trim()
  if (/^#[\da-f]{3}$/i.test(s)) {
    return {
      r: parseInt(s[1] + s[1], 16),
      g: parseInt(s[2] + s[2], 16),
      b: parseInt(s[3] + s[3], 16),
    }
  }
  if (/^#[\da-f]{6}$/i.test(s)) {
    return {
      r: parseInt(s.slice(1, 3), 16),
      g: parseInt(s.slice(3, 5), 16),
      b: parseInt(s.slice(5, 7), 16),
    }
  }
  const m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i)
  if (m) {
    return {
      r: Math.max(0, Math.min(255, Math.round(Number(m[1])))),
      g: Math.max(0, Math.min(255, Math.round(Number(m[2])))),
      b: Math.max(0, Math.min(255, Math.round(Number(m[3])))),
    }
  }
  return null
}

function mixColors(colorA: string, colorB: string, weightB: number): string {
  const a = parseCssColorRgb(colorA) ?? { r: 24, g: 24, b: 24 }
  const b = parseCssColorRgb(colorB) ?? { r: 138, g: 226, b: 52 }
  const w = Math.max(0, Math.min(1, weightB))
  const r = Math.round(a.r * (1 - w) + b.r * w)
  const g = Math.round(a.g * (1 - w) + b.g * w)
  const bl = Math.round(a.b * (1 - w) + b.b * w)
  return `#${((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1)}`
}

function shadeColor(hex: string, percent: number) {
  let h = hex.replace('#', '')
  if (h.length === 3) h = h.split('').map(c => c + c).join('')

  const num = parseInt(h, 16)
  const amt = Math.round(2.55 * percent)

  const r = Math.max(0, Math.min(255, (num >> 16) + amt))
  const g = Math.max(0, Math.min(255, ((num >> 8) & 0xff) + amt))
  const b = Math.max(0, Math.min(255, (num & 0xff) + amt))

  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`
}

type TextSpriteOptions = {
  text: string
  font: string
  lineWidth: number
  strokeStyle: string
  fillStyle: string
  x: number
  y: number
  baseline: CanvasTextBaseline
  maxWidth?: number
}

function drawTextSprite(ctx: CanvasRenderingContext2D, options: TextSpriteOptions) {
  ctx.save()
  ctx.font = options.font
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  ctx.miterLimit = 2
  ctx.lineWidth = options.lineWidth
  ctx.strokeStyle = options.strokeStyle
  ctx.fillStyle = options.fillStyle
  const y = options.baseline === 'alphabetic' ? options.y : options.y
  ctx.strokeText(options.text, options.x, y, options.maxWidth)
  ctx.fillText(options.text, options.x, y, options.maxWidth)
  ctx.restore()
}

function drawBlackKeyLayer(ctx: CanvasRenderingContext2D) {
  for (const k of visibleBlackKeys.value) {
    const { x, y, width, height } = keyRect(k)
    const slotX = Math.round(x) + 0.5
    const slotY = Math.round(y) + 0.5
    const slotW = Math.max(10, Math.round(width) - 1)
    const slotH = Math.max(24, Math.round(height) - 1)

    pathRoundedRect(ctx, slotX, slotY, slotW, slotH, 3)
    ctx.fillStyle = '#000'
    ctx.fill()
  }

  drawHitLine(ctx)
  for (const key of visibleBlackKeys.value) drawBlackKey(ctx, keyRect(key), false, isKeyDisabled(key.noteId))
}

function getKeyboardBaseCacheKey() {
  const range = keyboardRange.value
  const vp = keyboardViewport.value
  const kb = kbTheme.value
  const ov = getKbOverlayImage()
  return [
    Math.round(logicalWidth),
    Math.round(logicalHeight),
    Math.round(blackKeyHeight()),
    `${range.lowNote}-${range.highNote}`,
    `${vp.startWhiteX}:${vp.whiteKeyCount}`,
    settings.zoomKeyboardToRange,
    props.transparentBackground ? 'transparent' : 'opaque',
    settings.showKeyLabels,
    settings.keyLabelMode === 'finger-hint' ? 'finger-hint-base' : settings.keyLabelMode,
    settings.customNoteNamesEnabled,
    settings.customNoteNamesText,
    settings.keyLabelSize,
    currentKeySignatureAccidentals(),
    kb.whiteKeyTopColor,
    kb.whiteKeyBottomColor,
    kb.whiteKeyBorderColor,
    kb.useCustomBlackKeyColors
      ? `${kb.blackKeyTopColor}|${kb.blackKeyBottomColor}`
      : `png:${blackKeyRaisedImage.complete && blackKeyRaisedImage.naturalWidth > 0 ? 1 : 0}`,
    kb.whiteLabelColor,
    kb.blackLabelColor,
    translucentSurface.value,
    kb.pattern,
    kb.patternOpacity,
    kb.patternColor,
    ov.key,
    kb.overlayImage.opacity,
    keyboardHitLineColor.value,
  ].join(':')
}

function invalidateKeyboardBaseLayer() {
  keyboardBaseCanvas = null
  keyboardBaseKey = ''
  keyboardBlackLayerCanvas = null
  keyboardBlackLayerKey = ''
}

function buildKeyboardBaseLayer(cacheKey: string) {
  const canvas = createSpriteCanvas(logicalWidth, logicalHeight)
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const kb = kbTheme.value
  const ov = getKbOverlayImage()
  const hasWhiteSurfaceOverlay =
    (kb.pattern !== 'none' && kb.patternOpacity > 0) ||
    Boolean(ov.img && kb.overlayImage.opacity > 0)

  if (!props.transparentBackground) {
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, logicalWidth, logicalHeight)
  }
  for (const key of visibleWhiteKeys.value) {
    drawWhiteKey(ctx, keyRect(key), false, isKeyDisabled(key.noteId), 0, hasWhiteSurfaceOverlay)
  }

  if (hasWhiteSurfaceOverlay) {
    const enabledRects = visibleWhiteKeys.value
      .filter(k => !isKeyDisabled(k.noteId))
      .map(k => keyRect(k))
    if (enabledRects.length) {
      ctx.save()
      ctx.beginPath()
      const topOffset = keyboardWhiteKeyTopOffset()
      for (const r of enabledRects) {
        const dy = r.y - topOffset
        ctx.rect(r.x + 0.25, dy, Math.max(0, r.width - 0.5), Math.max(0, r.height - 0.5 - dy))
      }
      ctx.clip()
      if (kb.pattern !== 'none' && kb.patternOpacity > 0) {
        drawPatternOverlay(ctx, kb.pattern, kb.patternColor || '#64748b', kb.patternOpacity, 0, 0, logicalWidth, logicalHeight)
      }
      if (ov.img && kb.overlayImage.opacity > 0) {
        const ir = ov.img.naturalWidth / Math.max(1, ov.img.naturalHeight)
        const br = logicalWidth / Math.max(1, logicalHeight)
        let dw = logicalWidth
        let dh = logicalHeight
        let dx = 0
        let dy = 0
        if (ir > br) {
          dw = logicalHeight * ir
          dx = (logicalWidth - dw) / 2
        } else {
          dh = logicalWidth / ir
          dy = (logicalHeight - dh) / 2
        }
        ctx.globalAlpha = Math.max(0, Math.min(1, kb.overlayImage.opacity))
        ctx.drawImage(ov.img, dx, dy, dw, dh)
        ctx.globalAlpha = 1
      }
      ctx.restore()

      // Re-stroke key dividers and redraw labels cleanly above overlay
      ctx.save()
      ctx.lineWidth = 1
      ctx.strokeStyle = kb.whiteKeyBorderColor || '#000000'
      for (const r of enabledRects) {
        const dy = r.y - topOffset
        roundedRect(ctx, r.x + 0.25, dy, Math.max(0, r.width - 0.5), Math.max(0, r.height - 0.5 - dy), 4)
        ctx.stroke()
      }
      ctx.restore()
    }
    if (!translucentSurface.value && settings.showKeyLabels && settings.keyLabelMode !== 'finger-hint') {
      for (const key of visibleWhiteKeys.value) {
        drawWhiteLabel(ctx, keyRect(key), false)
      }
    }
  }

  drawBlackKeyLayer(ctx)
  keyboardBaseCanvas = canvas
  keyboardBaseKey = cacheKey
  return canvas
}

function ensureKeyboardBaseLayer() {
  const cacheKey = getKeyboardBaseCacheKey()
  if (keyboardBaseCanvas && keyboardBaseKey === cacheKey) return keyboardBaseCanvas
  return buildKeyboardBaseLayer(cacheKey)
}

function ensureKeyboardBlackLayer() {
  const cacheKey = getKeyboardBaseCacheKey()
  if (keyboardBlackLayerCanvas && keyboardBlackLayerKey === cacheKey) return keyboardBlackLayerCanvas
  const canvas = createSpriteCanvas(logicalWidth, logicalHeight)
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.clearRect(0, 0, logicalWidth, logicalHeight)
  drawBlackKeyLayer(ctx)
  keyboardBlackLayerCanvas = canvas
  keyboardBlackLayerKey = cacheKey
  return canvas
}
function drawHitLine(ctx: CanvasRenderingContext2D) {
  drawKeyboardHitLine(ctx, logicalWidth, keyboardHitLineColor.value)
}

function drawMelodyWaitHighlight(ctx: CanvasRenderingContext2D, key: PianoKey, note: SessionNote) {
  const rect = keyRect(key)
  const color = trackForId(note.trackId)?.color ?? HAND_COLORS[note.hand]
  drawWaitKeyIndicator(ctx, {
    rect,
    color,
    sizeOffset: settings.keyIndicatorSize,
    blackKeyYOffset: settings.blackKeyIndicatorY,
    whiteKeyYOffset: settings.whiteKeyIndicatorY,
  })
}

function currentUpcomingPreviews(waitingNoteIds?: Set<number>): UpcomingKeyPreviewItem[] {
  const session = player.session
  if (!session || !settings.keyOpacityPreviewEnabled || !settings.showFallingNotes || session.finished) return []
  const exclude = new Set<number>(reachedLabels.value.keys())
  if (waitingNoteIds) {
    for (const noteId of waitingNoteIds) exclude.add(noteId)
  }
  for (const noteId of session.activeNotes) {
    if (isVisibleTrackId(session.activeNoteTrackIds.get(noteId))) exclude.add(noteId)
  }
  for (const noteId of session.autoActiveNotes) {
    if (visibleAutoTrackId(session, noteId) !== undefined) exclude.add(noteId)
  }
  for (const noteId of ensureTimelineNotesMap(session).keys()) {
    exclude.add(noteId)
  }

  const windowUs = 3_250_000 / (session.zoomPercent / 100)
  return computeUpcomingKeyPreviews({
    notes: session.notes,
    tracks: session.tracks,
    handSelection: session.handSelection,
    mode: session.mode,
    currentUs: session.currentUs,
    windowUs,
    tempoMap: session.tempoMap,
    keyboardRange: keyboardRange.value,
    previewMode: settings.keyOpacityPreviewMode,
    opacityLevel: settings.keyOpacityPreviewLevel,
    excludeNoteIds: exclude,
  })
}

function previewIndicatorLabel(item: UpcomingKeyPreviewItem, accidentals: number): string | null {
  if (settings.keyLabelMode === 'finger-hint') {
    return item.finger && settings.visibleFingers.includes(item.finger) ? String(item.finger) : null
  }
  if (settings.showKeyLabels) {
    return getKeyboardLabel(settings.keyLabelMode, item.noteId, accidentals, settings.customNoteNames)
  }
  if (settings.showNoteLabels) {
    return getNoteLabel(settings.noteLabelMode, item.noteId, accidentals, item.finger, settings.visibleFingers, settings.customNoteNames)
  }
  return null
}

interface TintedKeyEntry {
  key: PianoKey
  color: string
  alpha: number
}

interface WaitingKeyEntry {
  key: PianoKey
  note: SessionNote
  color: string
}

function collectFrameKeyOverlays(): {
  waitingNotes: Map<number, WaitingKeyEntry>
  upcomingItems: UpcomingKeyPreviewItem[]
  tintedWhiteKeys: TintedKeyEntry[]
  tintedBlackKeys: TintedKeyEntry[]
} {
  const waitingNotes = new Map<number, WaitingKeyEntry>()
  const session = player.session
  if (!session) {
    return { waitingNotes, upcomingItems: [], tintedWhiteKeys: [], tintedBlackKeys: [] }
  }

  if (session.melodyWaitNoteId) {
    const chord = collectChordAtStart(session.notes, session.tracks, session.handSelection, session.currentUs, session)
    for (const note of chord) {
      if (!isVisibleTrackId(note.trackId) || waitingNotes.has(note.noteId) || isKeyDisabled(note.noteId) || (settings.waitModeRolledChords && session.melodyWaitLatchedNoteIds.has(note.id))) continue
      const key = keyByNoteId.get(note.noteId)
      if (!key) continue
      const color = trackForId(note.trackId)?.color ?? HAND_COLORS[note.hand]
      waitingNotes.set(note.noteId, { key, note, color })
    }
  }

  const upcomingItems = (settings.showKeyBadgeLabels || settings.showKeyTintLabels)
    ? currentUpcomingPreviews(new Set(waitingNotes.keys()))
    : []

  const tintedWhiteKeys: TintedKeyEntry[] = []
  const tintedBlackKeys: TintedKeyEntry[] = []

  if (settings.showKeyTintLabels) {
    const vp = keyboardViewport.value
    const tintByNoteId = new Map<number, TintedKeyEntry>()
    const inViewport = (noteId: number) => noteId >= vp.lowNote && noteId <= vp.highNote

    for (const item of upcomingItems) {
      if (!inViewport(item.noteId) || isKeyDisabled(item.noteId) || active(item.noteId)) continue
      const key = keyByNoteId.get(item.noteId)
      if (!key) continue
      tintByNoteId.set(item.noteId, {
        key,
        color: item.color,
        alpha: computeKeyTintAlpha(item.alpha, key.black, 'preview'),
      })
    }

    const baseTintRatio = settings.keyOpacityPreviewLevel / 100
    if (session.mode !== 'noteMemory') {
      for (const [noteId, label] of reachedLabels.value) {
        if (!inViewport(noteId) || waitingNotes.has(noteId) || isKeyDisabled(noteId) || active(noteId)) continue
        const key = keyByNoteId.get(noteId)
        if (!key) continue
        tintByNoteId.set(noteId, {
          key,
          color: label.color,
          alpha: computeKeyTintAlpha(baseTintRatio, key.black, 'wait'),
        })
      }
    }

    for (const [noteId, entry] of waitingNotes) {
      if (!inViewport(noteId) || isKeyDisabled(noteId) || active(noteId)) continue
      tintByNoteId.set(noteId, {
        key: entry.key,
        color: entry.color,
        alpha: computeKeyTintAlpha(baseTintRatio, entry.key.black, 'wait'),
      })
    }

    for (const entry of tintByNoteId.values()) {
      if (entry.alpha <= 0) continue
      if (entry.key.black) tintedBlackKeys.push(entry)
      else tintedWhiteKeys.push(entry)
    }
  }

  return { waitingNotes, upcomingItems, tintedWhiteKeys, tintedBlackKeys }
}

function drawNoteOverlays(
  ctx: CanvasRenderingContext2D,
  waitingNotes: Map<number, WaitingKeyEntry>,
  upcomingItems: UpcomingKeyPreviewItem[],
) {
  const session = player.session
  if (!session) return
  const showWaitDot = settings.showKeyBadgeLabels || !settings.showKeyTintLabels
  if (showWaitDot) {
    for (const entry of waitingNotes.values()) {
      drawMelodyWaitHighlight(ctx, entry.key, entry.note)
    }
  }
  if (!settings.showKeyBadgeLabels) return

  if (upcomingItems.length) {
    const accidentals = currentKeySignatureAccidentals()
    // Draw lower-opacity / later steps first so immediate notes stay visually dominant
    for (let index = upcomingItems.length - 1; index >= 0; index -= 1) {
      const item = upcomingItems[index]
      if (isKeyDisabled(item.noteId) || active(item.noteId)) continue
      const key = keyByNoteId.get(item.noteId)
      if (!key) continue
      const label = previewIndicatorLabel(item, accidentals)
      drawKeyIndicatorBadge(ctx, {
        rect: keyRect(key),
        variant: 'preview',
        color: item.color,
        label,
        showLabel: Boolean(label),
        labelSizeOffset: settings.noteLabelSize,
        outlineThickness: settings.keyIndicatorOutlineThickness,
        shape: settings.keyIndicatorShape,
        sizeOffset: settings.keyIndicatorSize,
        blackKeyYOffset: settings.blackKeyIndicatorY,
        whiteKeyYOffset: settings.whiteKeyIndicatorY,
        alpha: item.alpha,
      })
    }
  }
  for (const [noteId, label] of reachedLabels.value) {
    if (isKeyDisabled(noteId) || waitingNotes.has(noteId)) continue
    const key = keyByNoteId.get(noteId)
    if (key) {
      drawReachedNoteLabel(ctx, keyRect(key), label.text, settings.noteLabelSize, label.color, {
        outlineThickness: settings.keyIndicatorOutlineThickness,
        shape: settings.keyIndicatorShape,
        sizeOffset: settings.keyIndicatorSize,
        blackKeyYOffset: settings.blackKeyIndicatorY,
        whiteKeyYOffset: settings.whiteKeyIndicatorY,
      })
    }
  }
}

function draw() {
  const canvas = canvasRef.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) {
    if (!diagnosticLogged) {
      diagnosticLogged = true
      console.warn('[PG-DIAG][keyboard] draw skipped', { hasCanvas: !!canvas, hasCtx: !!ctx, logicalWidth, logicalHeight, dpr: window.devicePixelRatio, canvasWidth: canvas?.width, canvasHeight: canvas?.height })
    }
    return
  }
  if ((!logicalWidth || !logicalHeight) && !resizeCanvas()) {
    if (!diagnosticLogged) {
      diagnosticLogged = true
      console.warn('[PG-DIAG][keyboard] zero size', { logicalWidth, logicalHeight, dpr: window.devicePixelRatio })
    }
    dirty = true
    requestDraw()
    return
  }
  if (!diagnosticLogged) {
    diagnosticLogged = true
    console.log('[PG-DIAG][keyboard] drawing OK', { logicalWidth, logicalHeight, canvasWidth: canvas.width, canvasHeight: canvas.height, pixelRatio, dpr: window.devicePixelRatio })
  }
  const nowMs = performance.now()
  updatePressFlashes(nowMs)
  animatingPressFlash = false

  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
  ctx.clearRect(0, 0, logicalWidth, logicalHeight)
  const baseLayer = ensureKeyboardBaseLayer()
  if (baseLayer) {
    ctx.drawImage(baseLayer, 0, 0, logicalWidth, logicalHeight)
  }

  const { waitingNotes, upcomingItems, tintedWhiteKeys, tintedBlackKeys } = collectFrameKeyOverlays()

  for (const entry of tintedWhiteKeys) {
    const rect = keyRect(entry.key)
    drawWhiteKeyTint(ctx, rect, entry.color, entry.alpha)
    if (!translucentSurface.value && settings.showKeyLabels && settings.keyLabelMode !== 'finger-hint') {
      drawWhiteLabel(ctx, rect, false)
    }
  }

  const activeWhiteKeys = visibleWhiteKeys.value.filter(key => !isKeyDisabled(key.noteId) && active(key.noteId))
  for (const key of activeWhiteKeys) {
    const release = forcingRelease(key.noteId, nowMs)
    const flash = release ? 0 : pressFlashStrength(key.noteId, nowMs)
    if (release || flash > 0) animatingPressFlash = true
    drawWhiteKey(ctx, keyRect(key), !release, false, flash)
  }

  if (activeWhiteKeys.length > 0 || tintedWhiteKeys.length > 0) {
    // Phím trắng active/tinted vẽ đè lên cache, phủ lại lớp phím đen + hit line ở trên.
    const blackLayer = ensureKeyboardBlackLayer()
    if (blackLayer) ctx.drawImage(blackLayer, 0, 0, logicalWidth, logicalHeight)
  }

  for (const entry of tintedBlackKeys) {
    const rect = keyRect(entry.key)
    drawBlackKeyTint(ctx, rect, entry.color, entry.alpha)
    if (!translucentSurface.value && settings.showKeyLabels && settings.keyLabelMode !== 'finger-hint') {
      drawBlackLabel(ctx, rect, false)
    }
  }

  for (const key of visibleBlackKeys.value) {
    if (!isKeyDisabled(key.noteId) && active(key.noteId)) {
      const release = forcingRelease(key.noteId, nowMs)
      const flash = release ? 0 : pressFlashStrength(key.noteId, nowMs)
      if (release || flash > 0) animatingPressFlash = true
      drawBlackKey(ctx, keyRect(key), !release, false, flash)
    }
  }

  if (translucentSurface.value) {
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalCompositeOperation = 'destination-in'
    ctx.globalAlpha = props.surfaceOpacity ?? 1
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.restore()
    if (settings.showKeyLabels) {
      for (const key of visibleWhiteKeys.value) {
        const down = !isKeyDisabled(key.noteId) && active(key.noteId) && !forcingRelease(key.noteId, nowMs)
        if (settings.keyLabelMode !== 'finger-hint' || down) drawWhiteLabel(ctx, keyRect(key), down)
      }
      for (const key of visibleBlackKeys.value) {
        const down = !isKeyDisabled(key.noteId) && active(key.noteId) && !forcingRelease(key.noteId, nowMs)
        if (settings.keyLabelMode !== 'finger-hint' || down) drawBlackLabel(ctx, keyRect(key), down)
      }
    }
  }

  drawNoteOverlays(ctx, waitingNotes, upcomingItems)
}

function requestDraw() {
  dirty = true
  if (rafId !== null) return
  rafId = requestAnimationFrame(drawFrame)
}

function drawFrame() {
  rafId = null
  if (!dirty) return
  
  const now = performance.now()
  if (settings.advancedReduceAnimations && now - lastFrameMs < 33.0) {
    requestDraw()
    return
  }
  lastFrameMs = now

  dirty = false
  draw()
  if (animatingPressFlash) requestDraw()
}

function keyboardVisualKey() {
  const session = player.session
  if (!session) return ''
  
  const freePlayKey = session.mode === 'listen' 
    ? Math.round(freePlay.viewUs ?? freePlay.recordingDurationUs)
    : ''

  const upcomingKey = settings.keyOpacityPreviewEnabled && settings.showFallingNotes && !session.finished
    ? currentUpcomingPreviews().map(item => `${item.noteId}:${Math.round(item.alpha * 25)}`).join(';')
    : ''

  return [
    session.keyboardVisualVersion,
    session.tracks.map(t => `${t.trackId}:${t.mode}:${t.color}`).join(','),
    session.paused ? 1 : 0,
    session.melodyWaitNoteId,
    settings.waitModeRolledChords ? session.melodyWaitLatchedNoteIds.size : 0,
    [...reachedLabels.value].map(([id, label]) => `${id}:${label.text}:${label.color}`).join(';'),
    upcomingKey,
    shouldPreviewTimelineNotes(session) ? Math.round(session.currentUs) : '',
    freePlayKey,
    settings.keyLabelMode === 'finger-hint' ? session.fingeringVersion : 0,
    settings.keyLabelMode === 'finger-hint' ? settings.visibleFingers.join(',') : '',
    settings.customNoteNames?.join(','),
    session.keyboardRange ? `${session.keyboardRange.lowNote}:${session.keyboardRange.highNote}` : '',
  ].join('|')
}

watch(keyboardVisualKey, requestDraw)
watch(() => {
  const range = keyboardRange.value
  return `${range.lowNote}:${range.highNote}`
}, () => {
  requestDraw()
})
watch(() => [
  settings.showKeyLabels,
  settings.keyLabelMode,
  settings.customNoteNames?.join(','),
  settings.keyLabelSize,
  settings.noteLabelSize,
  settings.keyIndicatorOutlineThickness,
  settings.keyIndicatorShape,
  settings.keyIndicatorSize,
  settings.blackKeyIndicatorY,
  settings.whiteKeyIndicatorY,
  settings.keyOpacityPreviewEnabled,
  settings.keyOpacityPreviewMode,
  settings.keyOpacityPreviewLevel,
  settings.showKeyBadgeLabels,
  settings.showKeyTintLabels,
  settings.showFallingNotes,
  settings.keyboardRangeMode,
  settings.customKeyboardRange ? `${settings.customKeyboardRange.lowNote}:${settings.customKeyboardRange.highNote}` : '',
  settings.zoomKeyboardToRange,
  props.transparentBackground,
  props.previewActiveFromTimeline,
  props.surfaceOpacity,
], () => {
  requestDraw()
})

function pointFromEvent(event: PointerEvent) {
  const canvas = canvasRef.value
  if (!canvas) return null
  const rect = canvas.getBoundingClientRect()
  const x = event.clientX - rect.left
  const y = event.clientY - rect.top
  return { x, y, inside: x >= 0 && x <= rect.width && y >= 0 && y <= rect.height }
}

function hitTest(event: PointerEvent) {
  const point = pointFromEvent(event)
  if (!point || !point.inside) return null
  for (const key of visibleBlackKeys.value) {
    const rect = keyRect(key)
    if (point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height) {
      return isKeyDisabled(key.noteId) ? null : key.noteId
    }
  }
  for (const key of visibleWhiteKeys.value) {
    const rect = keyRect(key)
    if (point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height) {
      return isKeyDisabled(key.noteId) ? null : key.noteId
    }
  }
  return null
}

function releaseNote(noteId: number, source: 'pointer' | 'computer' = 'pointer') {
  player.noteInput(noteId, false, { source })
  player.session?.activeNotes.delete(noteId)
  player.session?.activeNoteHands.delete(noteId)
}

function releasePointer(pointerId: number) {
  const noteId = pointerNotes.get(pointerId)
  if (noteId === undefined) return
  releaseNote(noteId)
  pointerNotes.delete(pointerId)
}

function releaseAllPointers() {
  for (const pointerId of [...pointerNotes.keys()]) releasePointer(pointerId)
}

function releaseComputerKey(key: string) {
  if (!pressedComputerKeys.has(key)) return
  const noteId = getVirtualPianoNoteIdFromKey(key)
  pressedComputerKeys.delete(key)
  if (noteId !== null) releaseNote(noteId, 'computer')
}

function releaseAllComputerKeys() {
  for (const key of [...pressedComputerKeys]) releaseComputerKey(key)
}

function releaseAllInput() {
  releaseAllPointers()
  releaseAllComputerKeys()
}

function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return false
  const tagName = target.tagName.toLowerCase()
  if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') return true
  const editable = target.closest('[contenteditable]')
  return editable !== null && editable.getAttribute('contenteditable') !== 'false'
}

function virtualPianoEnabled() {
  return settings.virtualPianoInput.enabled
}

function normalizeComputerKey(key: string) {
  return key.toLowerCase()
}

function onComputerKeyDown(event: KeyboardEvent) {
  if (!virtualPianoEnabled() || isTypingTarget(event.target) || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return
  const key = normalizeComputerKey(event.key)
  const noteId = getVirtualPianoNoteIdFromKey(key)
  if (noteId === null || pressedComputerKeys.has(key)) return
  const range = settings.virtualPianoInput.noteRange
  if (range && (noteId < range.lowNote || noteId > range.highNote)) return
  const velocity = scaleVelocity(80, settings.virtualPianoInput.volumeScale)
  if (velocity <= 0) return
  event.preventDefault()
  pressedComputerKeys.add(key)
  player.noteInput(noteId, true, { velocity, source: 'computer' })
}

function onComputerKeyUp(event: KeyboardEvent) {
  const key = normalizeComputerKey(event.key)
  if (!pressedComputerKeys.has(key)) return
  event.preventDefault()
  releaseComputerKey(key)
}

function onPointerDown(event: PointerEvent) {
  event.preventDefault()
  const canvas = canvasRef.value
  const noteId = hitTest(event)
  if (!canvas || noteId === null) return
  canvas.setPointerCapture(event.pointerId)
  player.noteInput(noteId, true, { source: 'pointer' })
  pointerNotes.set(event.pointerId, noteId)
}

function onPointerMove(event: PointerEvent) {
  if (!pointerNotes.has(event.pointerId)) return
  event.preventDefault()
  const nextNoteId = hitTest(event)
  const currentNoteId = pointerNotes.get(event.pointerId)
  if (currentNoteId === undefined || nextNoteId === currentNoteId) return
  releaseNote(currentNoteId)
  if (nextNoteId === null) {
    pointerNotes.delete(event.pointerId)
    return
  }
  player.noteInput(nextNoteId, true, { source: 'pointer' })
  pointerNotes.set(event.pointerId, nextNoteId)
}

function onPointerUp(event: PointerEvent) {
  event.preventDefault()
  releasePointer(event.pointerId)
  const canvas = canvasRef.value
  if (canvas?.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
}

function onLostPointerCapture(event: PointerEvent) {
  releasePointer(event.pointerId)
}

function onVisibilityChange() {
  if (document.visibilityState === 'hidden') releaseAllInput()
}

onMounted(() => {
  resizeCanvas()
  if (canvasRef.value) {
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(handleResize)
      resizeObserver.observe(canvasRef.value)
    } else {
      window.addEventListener('resize', handleResize)
    }
  }
  window.addEventListener('blur', releaseAllInput)
  window.addEventListener('keydown', onComputerKeyDown)
  window.addEventListener('keyup', onComputerKeyUp)
  document.addEventListener('visibilitychange', onVisibilityChange)
  requestDraw()
})

onBeforeUnmount(() => {
  releaseAllInput()
  if (activeKbOverlayKey) {
    unsubscribeThemeImage(activeKbOverlayKey, onKbOverlayReady)
    activeKbOverlayKey = ''
  }
  window.removeEventListener('blur', releaseAllInput)
  window.removeEventListener('keydown', onComputerKeyDown)
  window.removeEventListener('keyup', onComputerKeyUp)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('resize', handleResize)
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
})
</script>

<template>
  <div class="keyboard" :class="{ 'keyboard--transparent': props.transparentBackground }" @mouseleave="releaseAllPointers">
    <canvas
      ref="canvasRef"
      class="keyboard-canvas"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @lostpointercapture="onLostPointerCapture"
    ></canvas>
  </div>
</template>

<style scoped>
.keyboard { position: relative; height: var(--keyboard-height, 150px); user-select: none; touch-action: none; background: var(--color-bg-page, #000000); }
.keyboard--transparent { background: transparent; }
.keyboard-canvas { display: block; width: 100%; height: 100%; touch-action: none; }
</style>
