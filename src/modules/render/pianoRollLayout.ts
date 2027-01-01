import type { FingerBadgeShape } from '../../types/settings'
import type { TranslatedNote } from '../midi/midiTypes'
import { addActivePlaybackCounter, isPlaybackProfilerEnabled, setActivePlaybackGauge } from '../perf/playbackProfiler'
import { createPianoKeys, WHITE_KEY_COUNT } from './pianoGeometry'
import type { KeyboardViewport } from './keyboardRange'
import { ROLL_HIT_LINE_HEIGHT, type Canvas2DContext } from './hitLineRenderer'
import {
  drawKeyIndicatorBadge,
  type KeyIndicatorDrawOptions,
} from './keyIndicatorRenderer'
import { fingerBadgeColor } from './pianoLabels'

const keyByNoteId = new Map(createPianoKeys().map(key => [key.noteId, key]))
const columnGeometryCache = new Map<string, { x: number; width: number }>()
let cachedViewportWidth = 0

export type LaidOutNote<T extends TranslatedNote = TranslatedNote> = T & { x: number; y: number; width: number; height: number }

export const DEFAULT_TAP_MAX_DISTANCE_PX = 6
export const DEFAULT_TOUCH_TAP_MAX_DISTANCE_PX = 8
export const DEFAULT_TAP_MAX_DURATION_MS = 500

export function isTapGesture(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  durationMs = 0,
  maxDistancePx = DEFAULT_TAP_MAX_DISTANCE_PX,
  maxDurationMs = DEFAULT_TAP_MAX_DURATION_MS,
): boolean {
  if (durationMs < 0 || durationMs > maxDurationMs) return false
  return Math.hypot(endX - startX, endY - startY) <= maxDistancePx
}

export interface DirectFingerEditState {
  mode: string
  bookmarkMode: boolean
  customHandActive: boolean
  showFallingNotes: boolean
  directFingerEdit: boolean
}

export function canDirectEditFingerNotes(state: DirectFingerEditState): boolean {
  if (state.mode === 'performance' || state.bookmarkMode || state.customHandActive) return false
  return Boolean(state.showFallingNotes && state.directFingerEdit)
}

export function findNoteAtPoint<T extends { x: number; y: number; width: number; height: number }>(
  notes: T[],
  x: number,
  y: number,
): T | null {
  for (let index = notes.length - 1; index >= 0; index -= 1) {
    const note = notes[index]
    const top = note.y - note.height
    if (x >= note.x && x <= note.x + note.width && y >= top && y <= note.y) {
      return note
    }
  }
  return null
}

export interface SelectionRect {
  left: number
  top: number
  right: number
  bottom: number
}

export function normalizeSelectionRect(x1: number, y1: number, x2: number, y2: number): SelectionRect {
  return {
    left: Math.min(x1, x2),
    top: Math.min(y1, y2),
    right: Math.max(x1, x2),
    bottom: Math.max(y1, y2),
  }
}

export function rectIntersectsNoteBox(
  rect: SelectionRect,
  note: Pick<LaidOutNote, 'x' | 'y' | 'width' | 'height'>,
): boolean {
  const noteTop = note.y - note.height
  return note.x + note.width >= rect.left
    && note.x <= rect.right
    && note.y >= rect.top
    && noteTop <= rect.bottom
}

export interface TimeXMarqueeParams {
  minX: number
  maxX: number
  minUs: number
  maxUs: number
  viewportWidth: number
  viewportHeight: number
  windowUs: number
  viewport?: KeyboardViewport
}

export function findNotesInTimeXMarquee<T extends Pick<TranslatedNote, 'noteId' | 'start' | 'end'>>(
  notes: readonly T[],
  params: TimeXMarqueeParams,
): T[] {
  const minX = Math.min(params.minX, params.maxX)
  const maxX = Math.max(params.minX, params.maxX)
  const minUs = Math.min(params.minUs, params.maxUs)
  const maxUs = Math.max(params.minUs, params.maxUs)
  const minVisualDurationUs = (8 / Math.max(1, params.viewportHeight)) * Math.max(1, params.windowUs)
  const selected: T[] = []
  for (const note of notes) {
    if (!isNoteInViewport(note.noteId, params.viewport)) continue
    if (Math.max(note.end, note.start + minVisualDurationUs) < minUs || note.start > maxUs) continue
    const col = getNoteColumnGeometry(note.noteId, params.viewportWidth, params.viewport)
    if (col.x + col.width >= minX && col.x <= maxX) {
      selected.push(note)
    }
  }
  return selected
}

export function normalizeWheelDeltaY(deltaY: number, deltaMode: number, pageHeight = 600): number {
  if (deltaMode === 1) return deltaY * 33
  if (deltaMode === 2) return deltaY * (pageHeight || 600)
  return deltaY
}

export function getRollAnnotationBottom(noteY: number, viewportHeight: number) {
  return Math.min(noteY, viewportHeight - ROLL_HIT_LINE_HEIGHT) - 4
}

export function getRollNoteLabelFontSize(sizeOffset: number) {
  return Math.max(6, 16 + sizeOffset * 2)
}

export function resolveFingerBadgeIsSquare(
  shape: FingerBadgeShape | undefined,
  fingerSource?: 'manual' | 'auto',
): boolean {
  if (shape === 'square') return true
  if (shape === 'circle') return false
  return fingerSource === 'manual'
}

export function clampFingerBadgeSizeOffset(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0
  return Math.max(-6, Math.min(12, Math.round(value)))
}

export function clampFingerBadgeOffsetY(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0
  return Math.max(-30, Math.min(30, Math.round(value)))
}

export interface FingerBadgeGeometry {
  cx: number
  cy: number
  radius: number
  size: number
  fontSize: number
}

export function computeFingerBadgeGeometry(
  noteX: number,
  noteWidth: number,
  baseBottom: number,
  sizeOffset = 0,
  offsetY = 0,
): FingerBadgeGeometry {
  const baseRadius = Math.max(9, Math.min(15, noteWidth * 0.32))
  const radius = Math.max(5, Math.min(28, baseRadius + clampFingerBadgeSizeOffset(sizeOffset)))
  const cx = noteX + noteWidth / 2
  const cy = baseBottom - radius - clampFingerBadgeOffsetY(offsetY)
  return {
    cx,
    cy,
    radius,
    size: radius * 2,
    fontSize: Math.max(7, Math.round(radius * 1.2)),
  }
}

function traceRoundedSquare(ctx: Canvas2DContext, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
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

export interface DrawFingerBadgeOptions {
  x: number
  width: number
  bottom: number
  finger: number
  isSquare: boolean
  colored: boolean
  sizeOffset?: number
  offsetY?: number
  ghost?: boolean
}

export function drawFingerBadgeOnRoll(ctx: Canvas2DContext, options: DrawFingerBadgeOptions): FingerBadgeGeometry {
  const geom = computeFingerBadgeGeometry(
    options.x,
    options.width,
    options.bottom,
    options.sizeOffset,
    options.offsetY,
  )
  ctx.save()
  if (options.ghost) {
    ctx.globalAlpha = 0.72
  }
  ctx.fillStyle = fingerBadgeColor(options.finger, options.colored)
  ctx.strokeStyle = options.ghost ? 'rgba(251, 191, 36, 0.95)' : 'rgba(0,0,0,0.75)'
  ctx.lineWidth = options.ghost ? 2 : 2
  if (options.ghost && typeof ctx.setLineDash === 'function') {
    ctx.setLineDash([3, 2])
  }
  ctx.beginPath()
  if (options.isSquare) {
    traceRoundedSquare(ctx, geom.cx - geom.radius, geom.cy - geom.radius, geom.size, geom.size, 3)
  } else {
    ctx.arc(geom.cx, geom.cy, geom.radius, 0, Math.PI * 2)
  }
  ctx.fill()
  ctx.stroke()
  if (options.ghost && typeof ctx.setLineDash === 'function') {
    ctx.setLineDash([])
  }
  ctx.fillStyle = '#111827'
  ctx.font = `800 ${geom.fontSize}px sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(String(options.finger), geom.cx, geom.cy + 0.5)
  ctx.restore()
  return geom
}

export type ReachedNoteLabelOptions = Pick<
  KeyIndicatorDrawOptions,
  'outlineThickness' | 'shape' | 'sizeOffset' | 'blackKeyYOffset' | 'whiteKeyYOffset'
>

export function drawReachedNoteLabel(
  ctx: Canvas2DContext,
  rect: { x: number; y?: number; width: number; height: number; key: { black: boolean } },
  text: string,
  noteLabelSize: number,
  color: string,
  options?: ReachedNoteLabelOptions,
) {
  drawKeyIndicatorBadge(ctx, {
    rect,
    variant: 'reached',
    color,
    label: text,
    showLabel: true,
    labelSizeOffset: noteLabelSize,
    outlineThickness: options?.outlineThickness,
    shape: options?.shape,
    sizeOffset: options?.sizeOffset,
    blackKeyYOffset: options?.blackKeyYOffset,
    whiteKeyYOffset: options?.whiteKeyYOffset,
  })
}

interface NotesLayoutCache {
  maxDurationUs: number
  sortedByStart: boolean
  notesByEnd: TranslatedNote[]
}

const notesLayoutCache = new WeakMap<TranslatedNote[], NotesLayoutCache>()

function getNotesLayoutCache(notes: TranslatedNote[]): NotesLayoutCache {
  const cached = notesLayoutCache.get(notes)
  if (cached) return cached

  let maxDurationUs = 0
  let sortedByStart = true
  for (let index = 0; index < notes.length; index += 1) {
    const note = notes[index]
    maxDurationUs = Math.max(maxDurationUs, note.end - note.start)
    if (index > 0 && note.start < notes[index - 1].start) sortedByStart = false
  }

  const next = {
    maxDurationUs,
    sortedByStart,
    notesByEnd: [...notes].sort((a, b) => a.end - b.end),
  }
  notesLayoutCache.set(notes, next)
  return next
}

function lowerBoundStart<T extends TranslatedNote>(notes: T[], startUs: number) {
  let lo = 0
  let hi = notes.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (notes[mid].start < startUs) lo = mid + 1
    else hi = mid
  }
  return lo
}

function upperBoundStart<T extends TranslatedNote>(notes: T[], startUs: number) {
  let lo = 0
  let hi = notes.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (notes[mid].start <= startUs) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function notesStartingBetween<T extends TranslatedNote>(notes: T[], fromUs: number, toUs: number) {
  if (!getNotesLayoutCache(notes).sortedByStart) {
    return notes.filter(note => note.start >= fromUs && note.start <= toUs)
  }
  return notes.slice(lowerBoundStart(notes, fromUs), upperBoundStart(notes, toUs))
}

function lowerBoundEnd<T extends TranslatedNote>(notes: T[], endUs: number) {
  let lo = 0
  let hi = notes.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (notes[mid].end < endUs) lo = mid + 1
    else hi = mid
  }
  return lo
}

function layoutNote<T extends TranslatedNote>(note: T, currentUs: number, windowUs: number, viewportWidth: number, viewportHeight: number, viewport?: KeyboardViewport): LaidOutNote<T> {
  const column = getNoteColumnGeometry(note.noteId, viewportWidth, viewport)
  const visibleStartUs = Math.max(note.start, currentUs)
  const visibleEndUs = Math.min(note.end, currentUs + windowUs)
  const y = viewportHeight - ((visibleStartUs - currentUs) / windowUs) * viewportHeight
  const visibleHeight = ((visibleEndUs - visibleStartUs) / windowUs) * viewportHeight
  return {
    ...note,
    x: column.x,
    width: column.width,
    y,
    height: Math.max(8, visibleHeight),
  }
}

function getNoteColumnGeometry(noteId: number, viewportWidth: number, viewport?: KeyboardViewport) {
  const roundedViewportWidth = Math.round(viewportWidth)
  if (roundedViewportWidth !== cachedViewportWidth) {
    columnGeometryCache.clear()
    cachedViewportWidth = roundedViewportWidth
  }

  const startWhiteX = viewport?.startWhiteX ?? 0
  const whiteKeyCount = viewport?.whiteKeyCount ?? WHITE_KEY_COUNT
  const cacheKey = `${roundedViewportWidth}:${startWhiteX}:${whiteKeyCount}:${noteId}`
  const cached = columnGeometryCache.get(cacheKey)
  if (cached) return cached

  const unitWidth = viewportWidth / whiteKeyCount
  const fallbackWidth = unitWidth * 0.8
  const key = keyByNoteId.get(noteId)
  const inset = key ? Math.min(unitWidth * key.width * 0.08, 2) : 0
  const geometry = {
    x: key ? (key.x - startWhiteX) * unitWidth + inset : ((noteId - 21) / 87) * viewportWidth,
    width: Math.max(4, key ? key.width * unitWidth - inset * 2 : fallbackWidth),
  }
  columnGeometryCache.set(cacheKey, geometry)
  return geometry
}

function isNoteInViewport(noteId: number, viewport?: KeyboardViewport): boolean {
  if (!viewport) return true
  return noteId >= viewport.lowNote && noteId <= viewport.highNote
}

export function layoutNotes<T extends TranslatedNote>(notes: T[], currentUs: number, showDuration: number, viewportWidth: number, viewportHeight: number, viewport?: KeyboardViewport): LaidOutNote<T>[] {
  const windowUs = showDuration * 1_000_000
  const viewEndUs = currentUs + windowUs
  const cache = getNotesLayoutCache(notes)
  const profileEnabled = isPlaybackProfilerEnabled()
  let consideredCount = 0
  let startCandidateCount = 0
  let endCandidateCount = 0
  let fromIndex = 0
  let usedEndIndex = 0

  if (!cache.sortedByStart) {
    const result = notes
      .filter(n => {
        consideredCount += 1
        return n.end >= currentUs && n.start <= viewEndUs && isNoteInViewport(n.noteId, viewport)
      })
      .map(n => layoutNote(n, currentUs, windowUs, viewportWidth, viewportHeight, viewport))
    if (profileEnabled) {
      addActivePlaybackCounter('render', 'layoutCandidates', consideredCount)
      setActivePlaybackGauge('render', 'layoutSortedByStart', 0)
      setActivePlaybackGauge('render', 'layoutOutputCount', result.length)
      setActivePlaybackGauge('render', 'layoutWindowUs', windowUs)
      setActivePlaybackGauge('render', 'layoutMaxDurationUs', cache.maxDurationUs)
    }
    return result
  }

  const result: LaidOutNote<T>[] = []
  const useEndIndex = cache.maxDurationUs > windowUs * 2
  if (useEndIndex) {
    usedEndIndex = 1
    const notesByEnd = cache.notesByEnd as T[]
    const fromEndIndex = lowerBoundEnd(notesByEnd, currentUs)
    fromIndex = fromEndIndex
    endCandidateCount = notesByEnd.length - fromEndIndex
    startCandidateCount = upperBoundStart(notes, viewEndUs)

    if (endCandidateCount <= startCandidateCount) {
      for (let index = fromEndIndex; index < notesByEnd.length; index += 1) {
        const note = notesByEnd[index]
        consideredCount += 1
        if (note.start <= viewEndUs && isNoteInViewport(note.noteId, viewport)) result.push(layoutNote(note, currentUs, windowUs, viewportWidth, viewportHeight, viewport))
      }
    } else {
      for (let index = 0; index < startCandidateCount; index += 1) {
        const note = notes[index]
        consideredCount += 1
        if (note.end >= currentUs && isNoteInViewport(note.noteId, viewport)) result.push(layoutNote(note, currentUs, windowUs, viewportWidth, viewportHeight, viewport))
      }
    }
    if (profileEnabled) {
      addActivePlaybackCounter('render', 'layoutCandidates', consideredCount)
      setActivePlaybackGauge('render', 'layoutSortedByStart', 1)
      setActivePlaybackGauge('render', 'layoutUsedEndIndex', usedEndIndex)
      setActivePlaybackGauge('render', 'layoutFromIndex', fromIndex)
      setActivePlaybackGauge('render', 'layoutStartCandidateCount', startCandidateCount)
      setActivePlaybackGauge('render', 'layoutEndCandidateCount', endCandidateCount)
      setActivePlaybackGauge('render', 'layoutOutputCount', result.length)
      setActivePlaybackGauge('render', 'layoutWindowUs', windowUs)
      setActivePlaybackGauge('render', 'layoutMaxDurationUs', cache.maxDurationUs)
    }
    return result
  }

  fromIndex = lowerBoundStart(notes, currentUs - cache.maxDurationUs)
  for (let index = fromIndex; index < notes.length; index += 1) {
    const note = notes[index]
    if (note.start > viewEndUs) break
    consideredCount += 1
    if (note.end >= currentUs && isNoteInViewport(note.noteId, viewport)) result.push(layoutNote(note, currentUs, windowUs, viewportWidth, viewportHeight, viewport))
  }
  if (profileEnabled) {
    addActivePlaybackCounter('render', 'layoutCandidates', consideredCount)
    setActivePlaybackGauge('render', 'layoutSortedByStart', 1)
    setActivePlaybackGauge('render', 'layoutUsedEndIndex', usedEndIndex)
    setActivePlaybackGauge('render', 'layoutFromIndex', fromIndex)
    setActivePlaybackGauge('render', 'layoutOutputCount', result.length)
    setActivePlaybackGauge('render', 'layoutWindowUs', windowUs)
    setActivePlaybackGauge('render', 'layoutMaxDurationUs', cache.maxDurationUs)
  }
  return result
}
