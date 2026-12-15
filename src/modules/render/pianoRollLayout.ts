import type { TranslatedNote } from '../midi/midiTypes'
import { addActivePlaybackCounter, isPlaybackProfilerEnabled, setActivePlaybackGauge } from '../perf/playbackProfiler'
import { createPianoKeys, WHITE_KEY_COUNT } from './pianoGeometry'
import type { KeyboardViewport } from './keyboardRange'
import { ROLL_HIT_LINE_HEIGHT, type Canvas2DContext } from './hitLineRenderer'

const keyByNoteId = new Map(createPianoKeys().map(key => [key.noteId, key]))
const columnGeometryCache = new Map<string, { x: number; width: number }>()
let cachedViewportWidth = 0

export type LaidOutNote<T extends TranslatedNote = TranslatedNote> = T & { x: number; y: number; width: number; height: number }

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

export function drawReachedNoteLabel(
  ctx: Canvas2DContext,
  rect: { x: number; width: number; height: number; key: { black: boolean } },
  text: string,
  noteLabelSize: number,
  color: string,
) {
  const { x, width, height, key } = rect
  const cx = x + width / 2
  const cy = height * (key.black ? 0.36 : 0.74)
  const radius = Math.max(1, Math.min(width * 0.45, height * (key.black ? 0.18 : 0.09)))
  const fontSize = Math.min(radius * 1.45, Math.max(7, key.black ? 10 + noteLabelSize : 14 + noteLabelSize * 2))
  const maxWidth = radius * 1.85
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, radius, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
  ctx.lineWidth = 1
  ctx.strokeStyle = key.black ? '#fff' : '#111'
  ctx.stroke()
  ctx.font = `700 ${fontSize}px sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  ctx.lineWidth = 2.5
  ctx.strokeStyle = '#111'
  ctx.fillStyle = '#fff'
  ctx.strokeText(text, cx, cy, maxWidth)
  ctx.fillText(text, cx, cy, maxWidth)
  ctx.restore()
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
