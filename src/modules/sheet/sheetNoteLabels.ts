import type { SheetMusicNoteLabelMode } from '../../types/settings'

export type SpelledAccidental = '' | 's' | 'f' | 'ss' | 'ff' | 'n'

export interface ExtractedSheetNote {
  id: string
  staffIndex: number
  staffCount: number
  chordId: string | null
  x: number
  yTop: number
  yBottom: number
  staffTop: number
  staffBottom: number
  pname: string
  oct: number
  accid: string | null
  accidGes: string | null
  midiPitch?: number
  isTieContinuation: boolean
}

export interface SheetNoteLabelItem {
  key: string
  noteIds: string[]
  text: string
  x: number
  y: number
  staffIndex: number
  placement: 'above' | 'below'
}

export interface SheetNoteLabelsLayout {
  labels: SheetNoteLabelItem[]
  padTop: number
  padBottom: number
}

export interface FormatSheetNoteLabelOptions {
  customNamesText?: string
  customNamesEnabled?: boolean
}

const DIATONIC_INDEX: Record<string, number> = {
  c: 0,
  d: 1,
  e: 2,
  f: 3,
  g: 4,
  a: 5,
  b: 6,
}

const NATURAL_SEMITONES = [0, 2, 4, 5, 7, 9, 11] as const
const ENGLISH_DIATONIC = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const
const SOLFEGE_DIATONIC = ['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Si'] as const
const SCALE_NUMBER_DIATONIC = ['1', '2', '3', '4', '5', '6', '7'] as const

const ACCIDENTAL_SYMBOL: Record<SpelledAccidental, string> = {
  '': '',
  n: '',
  s: '♯',
  f: '♭',
  ss: '𝄪',
  ff: '𝄫',
}

const ACCIDENTAL_SEMITONE_OFFSET: Record<SpelledAccidental, number> = {
  '': 0,
  n: 0,
  s: 1,
  f: -1,
  ss: 2,
  ff: -2,
}

const CHORD_X_TOLERANCE = 4
const STACK_LINE_HEIGHT = 12
const MAX_CHORD_STACK = 3
const STAGGER_STEP = 11
const TOP_MARGIN = 12
const MAX_LABEL_PAD = 48

function normalizeAccidentalCode(raw?: string | null): SpelledAccidental | null {
  if (!raw) return null
  const value = raw.trim().toLowerCase()
  switch (value) {
    case 's':
    case 'sharp':
    case 'ns':
      return 's'
    case 'f':
    case 'flat':
    case 'nf':
      return 'f'
    case 'n':
    case 'natural':
      return ''
    case 'ss':
    case 'x':
    case 'double-sharp':
    case 'doublesharp':
      return 'ss'
    case 'ff':
    case 'double-flat':
    case 'doubleflat':
      return 'ff'
    default:
      return null
  }
}

function naturalMidiPitch(pname?: string, oct?: number): number | null {
  if (!pname || !Number.isFinite(oct)) return null
  const index = DIATONIC_INDEX[pname.trim().toLowerCase()]
  if (index === undefined) return null
  return (Math.round(oct!) + 1) * 12 + NATURAL_SEMITONES[index]
}

export function resolveSpelledAccidental(
  accid?: string | null,
  accidGes?: string | null,
  pname?: string,
  oct?: number,
  midiPitch?: number,
): SpelledAccidental {
  const explicit = normalizeAccidentalCode(accid)
  if (explicit !== null) return explicit

  const gestural = normalizeAccidentalCode(accidGes)
  if (gestural !== null) return gestural

  if (Number.isFinite(midiPitch)) {
    const natural = naturalMidiPitch(pname, oct)
    if (natural !== null) {
      const diff = Math.round(midiPitch!) - natural
      if (diff === -2) return 'ff'
      if (diff === -1) return 'f'
      if (diff === 0) return ''
      if (diff === 1) return 's'
      if (diff === 2) return 'ss'
    }
  }

  return ''
}

function parseCustomTokens(input?: string): string[] | null {
  if (!input) return null
  const tokens = input.split(',').map(token => token.trim())
  if ((tokens.length !== 7 && tokens.length !== 12) || tokens.some(token => !token)) return null
  return tokens
}

function noteMidiValue(note: Pick<ExtractedSheetNote, 'pname' | 'oct' | 'accid' | 'accidGes' | 'midiPitch'>): number {
  if (Number.isFinite(note.midiPitch)) return Math.round(note.midiPitch!)
  const natural = naturalMidiPitch(note.pname, note.oct)
  if (natural === null) return 0
  const accidental = resolveSpelledAccidental(note.accid, note.accidGes, note.pname, note.oct, note.midiPitch)
  return natural + ACCIDENTAL_SEMITONE_OFFSET[accidental]
}

export function formatSheetNoteLabel(
  note: Pick<ExtractedSheetNote, 'pname' | 'oct' | 'accid' | 'accidGes' | 'midiPitch'>,
  mode: SheetMusicNoteLabelMode,
  options: FormatSheetNoteLabelOptions = {},
): string {
  const diatonic = DIATONIC_INDEX[note.pname.trim().toLowerCase()]
  if (diatonic === undefined) return ''

  const accidental = resolveSpelledAccidental(note.accid, note.accidGes, note.pname, note.oct, note.midiPitch)
  const symbol = ACCIDENTAL_SYMBOL[accidental]

  if (mode === 'auto' && options.customNamesEnabled) {
    const customTokens = parseCustomTokens(options.customNamesText)
    if (customTokens?.length === 7) return `${customTokens[diatonic]}${symbol}`
    if (customTokens?.length === 12) {
      const pitchClass = ((noteMidiValue(note) % 12) + 12) % 12
      return customTokens[pitchClass]
    }
  }

  if (mode === 'solfege') return `${SOLFEGE_DIATONIC[diatonic]}${symbol}`
  if (mode === 'scale-number') return `${SCALE_NUMBER_DIATONIC[diatonic]}${symbol}`
  return `${ENGLISH_DIATONIC[diatonic]}${symbol}`
}

function estimateLabelWidth(text: string): number {
  let width = 4
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code >= 0x1100 && code <= 0x11ff) width += 10.5
    else if (code >= 0x2e80 && code <= 0xd7af) width += 10.5
    else if (code >= 0xac00 && code <= 0xd7a3) width += 10.5
    else if (char === '♭' || char === '♯' || char === '𝄫' || char === '𝄪') width += 6.5
    else width += 6.8
  }
  return Math.max(14, width)
}

interface NoteGroup {
  staffIndex: number
  chordId: string | null
  xSum: number
  notes: ExtractedSheetNote[]
}

export function layoutSheetNoteLabels(
  notes: ExtractedSheetNote[],
  mode: SheetMusicNoteLabelMode,
  scoreContentHeight: number,
  options: FormatSheetNoteLabelOptions = {},
): SheetNoteLabelsLayout {
  if (!notes.length || scoreContentHeight <= 0) {
    return { labels: [], padTop: 0, padBottom: 0 }
  }

  const byStaff = new Map<number, ExtractedSheetNote[]>()
  for (const note of notes) {
    if (note.isTieContinuation) continue
    if (!Number.isFinite(note.x) || !Number.isFinite(note.yTop) || !Number.isFinite(note.yBottom)) continue
    if (DIATONIC_INDEX[note.pname.trim().toLowerCase()] === undefined) continue
    const list = byStaff.get(note.staffIndex)
    if (list) list.push(note)
    else byStaff.set(note.staffIndex, [note])
  }

  const rawLabels: SheetNoteLabelItem[] = []

  for (const [staffIndex, staffNotes] of byStaff.entries()) {
    const placement: 'above' | 'below' = staffIndex === 0 ? 'above' : 'below'
    const sorted = [...staffNotes].sort((a, b) => a.x - b.x)
    const groups: NoteGroup[] = []

    for (const note of sorted) {
      let target: NoteGroup | undefined
      if (note.chordId) {
        target = groups.find(group => group.chordId === note.chordId)
      }
      if (!target) {
        const last = groups[groups.length - 1]
        if (last && !note.chordId && !last.chordId && Math.abs(note.x - last.xSum / last.notes.length) <= CHORD_X_TOLERANCE) {
          target = last
        } else if (last && Math.abs(note.x - last.xSum / last.notes.length) <= CHORD_X_TOLERANCE) {
          target = last
        }
      }
      if (target) {
        target.notes.push(note)
        target.xSum += note.x
      } else {
        groups.push({ staffIndex, chordId: note.chordId, xSum: note.x, notes: [note] })
      }
    }

    const rowRightEdge: [number, number] = [-Infinity, -Infinity]
    let lastSingleRow = 0

    for (const group of groups) {
      const centerX = group.xSum / group.notes.length
      const ordered = [...group.notes].sort((a, b) => {
        const pitchA = noteMidiValue(a)
        const pitchB = noteMidiValue(b)
        return placement === 'above' ? pitchB - pitchA : pitchA - pitchB
      })

      const deduped: Array<{ text: string; noteIds: string[] }> = []
      const seen = new Map<string, { text: string; noteIds: string[] }>()
      for (const note of ordered) {
        const text = formatSheetNoteLabel(note, mode, options)
        if (!text) continue
        const existing = seen.get(text)
        if (existing) {
          existing.noteIds.push(note.id)
        } else {
          const entry = { text, noteIds: [note.id] }
          seen.set(text, entry)
          deduped.push(entry)
        }
      }
      if (!deduped.length) continue

      const stacked = deduped.slice(0, MAX_CHORD_STACK)
      const staffTop = Math.min(...group.notes.map(note => note.staffTop))
      const staffBottom = Math.max(...group.notes.map(note => note.staffBottom))
      const minNoteTop = Math.min(...group.notes.map(note => note.yTop))
      const maxNoteBottom = Math.max(...group.notes.map(note => note.yBottom))

      let baseY = placement === 'above'
        ? Math.min(staffTop, minNoteTop) - 8
        : Math.max(staffBottom, maxNoteBottom) + 14

      if (stacked.length === 1) {
        const halfWidth = estimateLabelWidth(stacked[0].text) / 2
        const leftEdge = centerX - halfWidth
        const rightEdge = centerX + halfWidth
        const collidesRow0 = leftEdge < rowRightEdge[0]
        const collidesRow1 = leftEdge < rowRightEdge[1]
        let chosenRow = 0
        if (!collidesRow0) {
          chosenRow = 0
        } else if (!collidesRow1) {
          chosenRow = 1
        } else {
          chosenRow = lastSingleRow === 0 ? 1 : 0
        }
        lastSingleRow = chosenRow
        rowRightEdge[chosenRow] = rightEdge
        if (chosenRow === 1) {
          baseY += placement === 'above' ? -STAGGER_STEP : STAGGER_STEP
        }
        rawLabels.push({
          key: `${staffIndex}:${stacked[0].noteIds[0]}`,
          noteIds: stacked[0].noteIds,
          text: stacked[0].text,
          x: centerX,
          y: baseY,
          staffIndex,
          placement,
        })
      } else {
        let maxHalfWidth = 0
        for (const item of stacked) maxHalfWidth = Math.max(maxHalfWidth, estimateLabelWidth(item.text) / 2)
        rowRightEdge[0] = Math.max(rowRightEdge[0], centerX + maxHalfWidth)
        rowRightEdge[1] = Math.max(rowRightEdge[1], centerX + maxHalfWidth)
        lastSingleRow = 0
        stacked.forEach((item, index) => {
          const offset = placement === 'above' ? -index * STACK_LINE_HEIGHT : index * STACK_LINE_HEIGHT
          rawLabels.push({
            key: `${staffIndex}:${item.noteIds[0]}:${index}`,
            noteIds: item.noteIds,
            text: item.text,
            x: centerX,
            y: baseY + offset,
            staffIndex,
            placement,
          })
        })
      }
    }
  }

  if (!rawLabels.length) {
    return { labels: [], padTop: 0, padBottom: 0 }
  }

  const minLabelTopY = Math.min(...rawLabels.map(label => label.y - 10))
  const maxLabelBottomY = Math.max(...rawLabels.map(label => label.y + 4))
  const padTop = Math.min(MAX_LABEL_PAD, Math.max(0, Math.ceil(TOP_MARGIN - minLabelTopY)))
  const padBottom = Math.min(MAX_LABEL_PAD, Math.max(0, Math.ceil(maxLabelBottomY - scoreContentHeight)))

  return {
    labels: padTop ? rawLabels.map(label => ({ ...label, y: label.y + padTop })) : rawLabels,
    padTop,
    padBottom,
  }
}
