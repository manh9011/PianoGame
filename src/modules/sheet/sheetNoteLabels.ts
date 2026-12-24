import type { LabelMode, SheetMusicNoteLabelMode } from '../../types/settings'
import { getNoteLabel, parseCustomNoteNames } from '../render/pianoLabels'
import { stripIllegalXmlChars } from './xmlSanitize'

export interface SheetNoteFingerInput {
  start: number
  noteId: number
  hand: 'left' | 'right' | 'unknown'
  finger?: number | null
}

export interface FormatSheetNoteLabelOptions {
  noteLabelMode?: LabelMode
  customNamesText?: string
  customNamesEnabled?: boolean
  keySignatureAccidentals?: number
  sessionNotes?: readonly SheetNoteFingerInput[]
}

export function isEffectiveFingerHintMode(mode: SheetMusicNoteLabelMode, noteLabelMode?: LabelMode): boolean {
  return mode === 'finger-hint' || (mode === 'auto' && noteLabelMode === 'finger-hint')
}

const DIATONIC_INDEX: Record<string, number> = {
  C: 0,
  D: 1,
  E: 2,
  F: 3,
  G: 4,
  A: 5,
  B: 6,
}

const NATURAL_SEMITONES = [0, 2, 4, 5, 7, 9, 11] as const
const ENGLISH_DIATONIC = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const
const SOLFEGE_DIATONIC = ['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Si'] as const
const SCALE_NUMBER_DIATONIC = ['1', '2', '3', '4', '5', '6', '7'] as const
const MAX_CHORD_LABELS = 3
const MAX_CHORD_FINGERS = 5
const FINGER_TIME_MATCH_TOLERANCE_US = 350_000

function accidentalGlyphForAlter(alter: number): string {
  const rounded = Math.round(alter)
  if (rounded === -2) return '𝄫'
  if (rounded === -1) return '♭'
  if (rounded === 1) return '♯'
  if (rounded === 2) return '𝄪'
  return ''
}

function escapeXml(text: string): string {
  return stripIllegalXmlChars(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function formatMusicXmlPitchLabel(
  step: string,
  alter: number,
  octave: number,
  mode: SheetMusicNoteLabelMode,
  options: FormatSheetNoteLabelOptions = {},
): string {
  if (isEffectiveFingerHintMode(mode, options.noteLabelMode)) return ''
  const diatonic = DIATONIC_INDEX[step.trim().toUpperCase()]
  if (diatonic === undefined) return ''

  const roundedAlter = Number.isFinite(alter) ? Math.round(alter) : 0
  const glyph = accidentalGlyphForAlter(roundedAlter)

  if (mode === 'auto') {
    const safeOctave = Number.isFinite(octave) ? Math.round(octave) : 4
    const midi = (safeOctave + 1) * 12 + NATURAL_SEMITONES[diatonic] + roundedAlter
    const customNames = options.customNamesEnabled && options.customNamesText
      ? parseCustomNoteNames(options.customNamesText)
      : null
    return getNoteLabel(
      options.noteLabelMode ?? 'simple-all',
      midi,
      options.keySignatureAccidentals ?? 0,
      undefined,
      undefined,
      customNames,
    ) ?? ''
  }

  if (mode === 'solfege') return `${SOLFEGE_DIATONIC[diatonic]}${glyph}`
  if (mode === 'scale-number') return `${SCALE_NUMBER_DIATONIC[diatonic]}${glyph}`
  return `${ENGLISH_DIATONIC[diatonic]}${glyph}`
}

interface ParsedMeasureNote {
  start: number
  end: number
  xml: string
  isPitched: boolean
  isChord: boolean
  isTieStop: boolean
  isGrace: boolean
  midi: number
  staff: number
  durationTicks: number
  startUs: number
  label: string
}

interface AssignedFingerEntry {
  start: number
  finger: number
  used: boolean
}

interface FingerLookup {
  byPitchAndHand: Map<string, AssignedFingerEntry[]>
  byPitch: Map<number, AssignedFingerEntry[]>
  count: number
}

function buildFingerLookup(options: FormatSheetNoteLabelOptions): FingerLookup {
  const byPitchAndHand = new Map<string, AssignedFingerEntry[]>()
  const byPitch = new Map<number, AssignedFingerEntry[]>()
  let count = 0

  for (const note of options.sessionNotes ?? []) {
    const finger = note.finger ? Math.round(note.finger) : 0
    if (finger < 1 || finger > 5) continue
    const entry: AssignedFingerEntry = { start: note.start, finger, used: false }
    count += 1

    const handKey = `${note.noteId}:${note.hand}`
    const handList = byPitchAndHand.get(handKey)
    if (handList) handList.push(entry)
    else byPitchAndHand.set(handKey, [entry])

    const pitchList = byPitch.get(note.noteId)
    if (pitchList) pitchList.push(entry)
    else byPitch.set(note.noteId, [entry])
  }

  for (const list of byPitchAndHand.values()) list.sort((a, b) => a.start - b.start)
  for (const list of byPitch.values()) list.sort((a, b) => a.start - b.start)

  return { byPitchAndHand, byPitch, count }
}

function consumeMatchingFinger(lookup: FingerLookup, midi: number, hand: 'left' | 'right', startUs: number): number | null {
  const pickFrom = (list: AssignedFingerEntry[] | undefined): AssignedFingerEntry | null => {
    if (!list?.length) return null
    let best: AssignedFingerEntry | null = null
    let bestDiff = Infinity
    let firstUnused: AssignedFingerEntry | null = null
    for (const entry of list) {
      if (entry.used) continue
      if (!firstUnused) firstUnused = entry
      const diff = Math.abs(entry.start - startUs)
      if (diff <= FINGER_TIME_MATCH_TOLERANCE_US && diff < bestDiff) {
        best = entry
        bestDiff = diff
      }
    }
    return best ?? firstUnused
  }

  const chosen = pickFrom(lookup.byPitchAndHand.get(`${midi}:${hand}`))
    ?? pickFrom(lookup.byPitchAndHand.get(`${midi}:unknown`))
    ?? pickFrom(lookup.byPitch.get(midi))
  if (!chosen) return null
  chosen.used = true
  return chosen.finger
}

function stripExistingFingerings(noteXml: string): string {
  return noteXml
    .replace(/<fingering\b[^>]*>[\s\S]*?<\/fingering>/gi, '')
    .replace(/<fingering\b[^>]*\/>/gi, '')
    .replace(/<technical\b[^>]*>\s*<\/technical>/gi, '')
}

function injectFingering(noteXml: string, label: string, placement: 'above' | 'below'): string {
  const fingeringTag = `<fingering placement="${placement}">${escapeXml(label)}</fingering>`

  if (/<\/technical>/i.test(noteXml)) {
    return noteXml.replace(/<\/technical>/i, `${fingeringTag}</technical>`)
  }
  if (/<\/notations>/i.test(noteXml)) {
    const technicalBlock = `<technical>${fingeringTag}</technical>`
    if (/<(articulations|dynamics|fermata|arpeggiate)\b/i.test(noteXml)) {
      return noteXml.replace(/<notations\b([^>]*)>([\s\S]*?)<\/notations>/i, (_full, attrs: string, body: string) => {
        const updatedBody = body.replace(/<(articulations|dynamics|fermata|arpeggiate)\b/i, `${technicalBlock}<$1`)
        return `<notations${attrs}>${updatedBody}</notations>`
      })
    }
    return noteXml.replace(/<\/notations>/i, `${technicalBlock}</notations>`)
  }

  const notationsBlock = `<notations><technical>${fingeringTag}</technical></notations>`
  if (/<lyric\b/i.test(noteXml)) {
    return noteXml.replace(/<lyric\b/i, `${notationsBlock}<lyric`)
  }
  return noteXml.replace(/<\/note>\s*$/i, `${notationsBlock}</note>`)
}

function parseNote(
  rawNoteXml: string,
  start: number,
  end: number,
  mode: SheetMusicNoteLabelMode,
  options: FormatSheetNoteLabelOptions,
): ParsedMeasureNote {
  const cleanedXml = stripExistingFingerings(rawNoteXml)
  const durationRaw = cleanedXml.match(/<duration>\s*([+-]?\d+(?:\.\d+)?)\s*<\/duration>/i)?.[1]
  const durationTicks = durationRaw !== undefined && Number.isFinite(Number(durationRaw)) ? Math.max(0, Number(durationRaw)) : 0
  const isGrace = /<grace\b/i.test(cleanedXml)
  const isNonPitched = /<rest\b/i.test(cleanedXml) || /<unpitched\b/i.test(cleanedXml)
  const pitchMatch = cleanedXml.match(/<pitch\b[^>]*>([\s\S]*?)<\/pitch>/i)

  if (isNonPitched || !pitchMatch) {
    return {
      start,
      end,
      xml: cleanedXml,
      isPitched: false,
      isChord: false,
      isTieStop: false,
      isGrace,
      midi: 0,
      staff: 1,
      durationTicks,
      startUs: 0,
      label: '',
    }
  }

  const pitchBody = pitchMatch[1]
  const step = pitchBody.match(/<step>\s*([A-Ga-g])\s*<\/step>/i)?.[1]?.toUpperCase() ?? ''
  const alterRaw = pitchBody.match(/<alter>\s*([+-]?\d+(?:\.\d+)?)\s*<\/alter>/i)?.[1]
  const alter = alterRaw !== undefined ? Number(alterRaw) : 0
  const octaveRaw = pitchBody.match(/<octave>\s*(-?\d+)\s*<\/octave>/i)?.[1]
  const octave = octaveRaw !== undefined ? Number(octaveRaw) : 4
  const staffRaw = cleanedXml.match(/<staff>\s*(\d+)\s*<\/staff>/i)?.[1]
  const staff = staffRaw !== undefined ? Number(staffRaw) : 1
  const diatonic = DIATONIC_INDEX[step]
  const midi = diatonic !== undefined ? (octave + 1) * 12 + NATURAL_SEMITONES[diatonic] + Math.round(alter) : 0

  return {
    start,
    end,
    xml: cleanedXml,
    isPitched: diatonic !== undefined,
    isChord: /<chord\b/i.test(cleanedXml),
    isTieStop: /<tie\b[^>]*\btype\s*=\s*['"]stop['"]/i.test(cleanedXml),
    isGrace,
    midi,
    staff: Number.isFinite(staff) && staff > 0 ? staff : 1,
    durationTicks,
    startUs: 0,
    label: diatonic !== undefined ? formatMusicXmlPitchLabel(step, alter, octave, mode, options) : '',
  }
}

interface MeasureTimingState {
  divisions: number
  bpm: number
  measureStartUs: number
  keySignatureAccidentals: number
}

function rewriteMeasure(
  measureXml: string,
  partIndex: number,
  partHasMultipleStaves: boolean,
  mode: SheetMusicNoteLabelMode,
  options: FormatSheetNoteLabelOptions,
  timing: MeasureTimingState,
  useFingerHints: boolean,
  fingerLookup: FingerLookup | null,
): string {
  const tokenPattern = /<note\b[^>]*>[\s\S]*?<\/note>|<backup\b[^>]*>[\s\S]*?<\/backup>|<forward\b[^>]*>[\s\S]*?<\/forward>|<attributes\b[^>]*>[\s\S]*?<\/attributes>|<direction\b[^>]*>[\s\S]*?<\/direction>|<sound\b[^>]*\/>/gi
  const notes: ParsedMeasureNote[] = []
  let measureCursorTicks = 0
  let maxMeasureTicks = 0
  let lastNonChordStartUs = timing.measureStartUs
  let match: RegExpExecArray | null

  while ((match = tokenPattern.exec(measureXml)) !== null) {
    const token = match[0]
    if (/^<attributes\b/i.test(token)) {
      const divRaw = token.match(/<divisions>\s*(\d+(?:\.\d+)?)\s*<\/divisions>/i)?.[1]
      const div = divRaw !== undefined ? Number(divRaw) : Number.NaN
      if (Number.isFinite(div) && div > 0) timing.divisions = div
      const fifthsRaw = token.match(/<key\b[^>]*>[\s\S]*?<fifths>\s*([+-]?\d+)\s*<\/fifths>[\s\S]*?<\/key>/i)?.[1]
      if (fifthsRaw !== undefined) {
        const fifths = Number(fifthsRaw)
        if (Number.isFinite(fifths)) {
          timing.keySignatureAccidentals = Math.max(-7, Math.min(7, Math.round(fifths)))
        }
      }
      continue
    }
    if (/^<(direction|sound)\b/i.test(token)) {
      const tempoAttr = token.match(/<sound\b[^>]*\btempo\s*=\s*['"](\d+(?:\.\d+)?)['"]/i)?.[1]
      const perMinute = token.match(/<per-minute>\s*(\d+(?:\.\d+)?)\s*<\/per-minute>/i)?.[1]
      const nextBpm = Number(tempoAttr ?? perMinute)
      if (Number.isFinite(nextBpm) && nextBpm > 0) timing.bpm = nextBpm
      continue
    }
    if (/^<backup\b/i.test(token)) {
      const dur = Number(token.match(/<duration>\s*(\d+(?:\.\d+)?)\s*<\/duration>/i)?.[1] ?? 0)
      if (Number.isFinite(dur) && dur > 0) measureCursorTicks = Math.max(0, measureCursorTicks - dur)
      continue
    }
    if (/^<forward\b/i.test(token)) {
      const dur = Number(token.match(/<duration>\s*(\d+(?:\.\d+)?)\s*<\/duration>/i)?.[1] ?? 0)
      if (Number.isFinite(dur) && dur > 0) {
        measureCursorTicks += dur
        maxMeasureTicks = Math.max(maxMeasureTicks, measureCursorTicks)
      }
      continue
    }

    const parsed = parseNote(token, match.index, match.index + token.length, mode, {
      ...options,
      keySignatureAccidentals: timing.keySignatureAccidentals,
    })
    const usPerTick = 60_000_000 / Math.max(1, timing.bpm) / Math.max(0.001, timing.divisions)
    if (parsed.isChord) {
      parsed.startUs = lastNonChordStartUs
    } else {
      parsed.startUs = timing.measureStartUs + measureCursorTicks * usPerTick
      lastNonChordStartUs = parsed.startUs
      if (!parsed.isGrace) {
        measureCursorTicks += parsed.durationTicks
        maxMeasureTicks = Math.max(maxMeasureTicks, measureCursorTicks)
      }
    }
    notes.push(parsed)
  }

  timing.measureStartUs += maxMeasureTicks * (60_000_000 / Math.max(1, timing.bpm) / Math.max(0.001, timing.divisions))
  if (!notes.length) return measureXml

  const chordGroups: ParsedMeasureNote[][] = []
  let currentGroup: ParsedMeasureNote[] | null = null
  for (const note of notes) {
    if (!note.isPitched) {
      currentGroup = null
      continue
    }
    if (note.isChord && currentGroup) {
      currentGroup.push(note)
    } else {
      currentGroup = [note]
      chordGroups.push(currentGroup)
    }
  }

  for (const group of chordGroups) {
    const candidates = group.filter(note => !note.isTieStop)
    if (!candidates.length) continue

    const staff = candidates[0].staff
    const placement: 'above' | 'below' = (partHasMultipleStaves ? staff >= 2 : partIndex >= 1) ? 'below' : 'above'
    const ordered = [...candidates].sort((a, b) => placement === 'above' ? b.midi - a.midi : a.midi - b.midi)

    if (useFingerHints && fingerLookup) {
      const hand: 'left' | 'right' = placement === 'below' ? 'left' : 'right'
      let injectedCount = 0
      for (const note of ordered) {
        if (injectedCount >= MAX_CHORD_FINGERS) break
        const finger = consumeMatchingFinger(fingerLookup, note.midi, hand, note.startUs)
        if (!finger) continue
        note.xml = injectFingering(note.xml, String(finger), placement)
        injectedCount += 1
      }
      continue
    }

    const seenLabels = new Set<string>()
    let injectedCount = 0
    for (const note of ordered) {
      if (!note.label) continue
      if (injectedCount >= MAX_CHORD_LABELS) break
      if (seenLabels.has(note.label)) continue
      seenLabels.add(note.label)
      note.xml = injectFingering(note.xml, note.label, placement)
      injectedCount += 1
    }
  }

  let cursor = 0
  let result = ''
  for (const note of notes) {
    result += measureXml.slice(cursor, note.start)
    result += note.xml
    cursor = note.end
  }
  result += measureXml.slice(cursor)
  return result
}

export function rewriteMusicXmlWithNoteLabels(
  musicXml: string,
  mode: SheetMusicNoteLabelMode,
  options: FormatSheetNoteLabelOptions = {},
): string {
  const sanitized = stripIllegalXmlChars(musicXml)
  if (!sanitized) return sanitized
  const useFingerHints = isEffectiveFingerHintMode(mode, options.noteLabelMode)
  const fingerLookup = useFingerHints ? buildFingerLookup(options) : null
  if (useFingerHints && (!fingerLookup || fingerLookup.count === 0)) {
    return sanitized
  }

  let partIndex = 0
  return sanitized.replace(/<part\b[^>]*>[\s\S]*?<\/part>/gi, partXml => {
    const currentPartIndex = partIndex++
    const partHasMultipleStaves =
      /<staves>\s*[2-9]\d*\s*<\/staves>/i.test(partXml) ||
      /<staff>\s*[2-9]\d*\s*<\/staff>/i.test(partXml)
    const timing: MeasureTimingState = {
      divisions: 1,
      bpm: 120,
      measureStartUs: 0,
      keySignatureAccidentals: options.keySignatureAccidentals ?? 0,
    }
    return partXml.replace(/<measure\b[^>]*>[\s\S]*?<\/measure>/gi, measureXml =>
      rewriteMeasure(measureXml, currentPartIndex, partHasMultipleStaves, mode, options, timing, useFingerHints, fingerLookup),
    )
  })
}
