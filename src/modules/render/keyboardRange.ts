import type { KeyboardRange, KeyboardRangeMode } from '../../types/settings'
import type { SessionNote } from '../game/playSession'
import { createPianoKeys, WHITE_KEY_COUNT } from './pianoGeometry'

export type { KeyboardRange }

export interface KeyboardViewport {
  startWhiteX: number
  whiteKeyCount: number
  lowNote: number
  highNote: number
}

export interface CustomRangeCapabilities {
  canZoomOut: boolean
  canZoomIn: boolean
  canShiftLeft: boolean
  canShiftRight: boolean
  whiteKeyCount: number
  totalKeyCount: number
}

export const KEYBOARD_RANGE_PRESETS: Record<'18-keys' | '25-keys' | '49-keys' | '61-keys' | '88-keys', KeyboardRange> = {
  '18-keys': { lowNote: 48, highNote: 65 },   // C3 -> F4
  '25-keys': { lowNote: 48, highNote: 72 },   // C3 -> C5
  '49-keys': { lowNote: 36, highNote: 84 },   // C2 -> C6
  '61-keys': { lowNote: 36, highNote: 96 },   // C2 -> C7
  '88-keys': { lowNote: 21, highNote: 108 },  // A0 -> C8 (full piano)
}

const WHITE_KEYS = createPianoKeys().filter(key => !key.black)
const BLACK_PITCH_CLASSES = new Set([1, 3, 6, 8, 10])
const MIN_VIEWPORT_WHITE_KEYS = 7
const MAX_WHITE_INDEX = WHITE_KEYS.length - 1

function rangeToWhiteIndices(range: KeyboardRange): { lowIdx: number; highIdx: number } {
  let lowNote = Math.max(21, Math.min(108, Math.round(Math.min(range.lowNote, range.highNote))))
  let highNote = Math.max(lowNote, Math.min(108, Math.round(Math.max(range.lowNote, range.highNote))))
  if (BLACK_PITCH_CLASSES.has(lowNote % 12) && lowNote > 21) lowNote -= 1
  if (BLACK_PITCH_CLASSES.has(highNote % 12) && highNote < 108) highNote += 1

  let lowIdx = WHITE_KEYS.findIndex(key => key.noteId === lowNote)
  let highIdx = WHITE_KEYS.findIndex(key => key.noteId === highNote)
  if (lowIdx < 0) lowIdx = 0
  if (highIdx < 0) highIdx = MAX_WHITE_INDEX
  if (highIdx < lowIdx) highIdx = lowIdx

  while (highIdx - lowIdx + 1 < MIN_VIEWPORT_WHITE_KEYS && (lowIdx > 0 || highIdx < MAX_WHITE_INDEX)) {
    if (lowIdx > 0 && highIdx - lowIdx + 1 < MIN_VIEWPORT_WHITE_KEYS) lowIdx -= 1
    if (highIdx < MAX_WHITE_INDEX && highIdx - lowIdx + 1 < MIN_VIEWPORT_WHITE_KEYS) highIdx += 1
  }

  return { lowIdx, highIdx }
}

export function normalizeCustomKeyboardRange(range: KeyboardRange): KeyboardRange {
  const { lowIdx, highIdx } = rangeToWhiteIndices(range)
  return {
    lowNote: WHITE_KEYS[lowIdx].noteId,
    highNote: WHITE_KEYS[highIdx].noteId,
  }
}

export function zoomCustomKeyboardRange(range: KeyboardRange, direction: 'in' | 'out', stepWhiteKeys = 1): KeyboardRange {
  const step = Math.max(1, Math.round(stepWhiteKeys))
  let { lowIdx, highIdx } = rangeToWhiteIndices(range)

  if (direction === 'in') {
    const removable = highIdx - lowIdx + 1 - MIN_VIEWPORT_WHITE_KEYS
    if (removable <= 0) return { lowNote: WHITE_KEYS[lowIdx].noteId, highNote: WHITE_KEYS[highIdx].noteId }
    const totalShrink = Math.min(removable, step * 2)
    const leftShrink = Math.ceil(totalShrink / 2)
    const rightShrink = totalShrink - leftShrink
    lowIdx += leftShrink
    highIdx -= rightShrink
  } else {
    let remaining = step * 2
    const leftRoom = lowIdx
    const rightRoom = MAX_WHITE_INDEX - highIdx
    const leftAdd = Math.min(leftRoom, step)
    const rightAdd = Math.min(rightRoom, step)
    lowIdx -= leftAdd
    highIdx += rightAdd
    remaining -= leftAdd + rightAdd
    if (remaining > 0 && lowIdx > 0) {
      const extraLeft = Math.min(lowIdx, remaining)
      lowIdx -= extraLeft
      remaining -= extraLeft
    }
    if (remaining > 0 && highIdx < MAX_WHITE_INDEX) {
      const extraRight = Math.min(MAX_WHITE_INDEX - highIdx, remaining)
      highIdx += extraRight
    }
  }

  return {
    lowNote: WHITE_KEYS[lowIdx].noteId,
    highNote: WHITE_KEYS[highIdx].noteId,
  }
}

export function shiftCustomKeyboardRange(range: KeyboardRange, direction: 'left' | 'right', stepWhiteKeys = 1): KeyboardRange {
  const step = Math.max(1, Math.round(stepWhiteKeys))
  const { lowIdx, highIdx } = rangeToWhiteIndices(range)

  if (direction === 'left') {
    const delta = Math.min(step, lowIdx)
    return {
      lowNote: WHITE_KEYS[lowIdx - delta].noteId,
      highNote: WHITE_KEYS[highIdx - delta].noteId,
    }
  }

  const delta = Math.min(step, MAX_WHITE_INDEX - highIdx)
  return {
    lowNote: WHITE_KEYS[lowIdx + delta].noteId,
    highNote: WHITE_KEYS[highIdx + delta].noteId,
  }
}

export function getCustomRangeCapabilities(range: KeyboardRange): CustomRangeCapabilities {
  const { lowIdx, highIdx } = rangeToWhiteIndices(range)
  const lowNote = WHITE_KEYS[lowIdx].noteId
  const highNote = WHITE_KEYS[highIdx].noteId
  const whiteKeyCount = highIdx - lowIdx + 1
  return {
    canZoomOut: lowIdx > 0 || highIdx < MAX_WHITE_INDEX,
    canZoomIn: whiteKeyCount > MIN_VIEWPORT_WHITE_KEYS,
    canShiftLeft: lowIdx > 0,
    canShiftRight: highIdx < MAX_WHITE_INDEX,
    whiteKeyCount,
    totalKeyCount: highNote - lowNote + 1,
  }
}

export function computeSongRange(notes: SessionNote[]): KeyboardRange {
  if (notes.length === 0) return KEYBOARD_RANGE_PRESETS['88-keys']
  let low = 127
  let high = 0
  for (const note of notes) {
    if (note.noteId < low) low = note.noteId
    if (note.noteId > high) high = note.noteId
  }
  return { lowNote: low, highNote: high }
}

export function getKeyboardRange(mode: KeyboardRangeMode, notes: SessionNote[], customRange?: KeyboardRange | null): KeyboardRange {
  switch (mode) {
    case '18-keys':
    case '25-keys':
    case '49-keys':
    case '61-keys':
    case '88-keys':
      return KEYBOARD_RANGE_PRESETS[mode]
    case 'song-only':
      return computeSongRange(notes)
    case 'custom':
      return customRange ? normalizeCustomKeyboardRange(customRange) : KEYBOARD_RANGE_PRESETS['88-keys']
    case 'my-notes':
    case 'my-keyboard':
    default:
      return KEYBOARD_RANGE_PRESETS['88-keys']
  }
}

export function getKeyboardViewport(range: KeyboardRange | null | undefined, zoomToRange: boolean): KeyboardViewport {
  const full: KeyboardViewport = {
    startWhiteX: 0,
    whiteKeyCount: WHITE_KEY_COUNT,
    lowNote: 21,
    highNote: 108,
  }
  if (!zoomToRange || !range) return full

  const { lowIdx, highIdx } = rangeToWhiteIndices(range)

  return {
    startWhiteX: WHITE_KEYS[lowIdx].x,
    whiteKeyCount: highIdx - lowIdx + 1,
    lowNote: WHITE_KEYS[lowIdx].noteId,
    highNote: WHITE_KEYS[highIdx].noteId,
  }
}

export function isNoteInRange(noteId: number, range: KeyboardRange): boolean {
  return noteId >= range.lowNote && noteId <= range.highNote
}
