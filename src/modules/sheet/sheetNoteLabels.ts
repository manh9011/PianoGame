import type { LabelMode, SheetMusicNoteLabelMode } from '../../types/settings'
import { getVirtualPianoLabel } from '../render/pianoLabels'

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
  sessionNotes?: readonly SheetNoteFingerInput[]
  visibleFingers?: readonly number[]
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
const MOVABLE_DO_PITCH_CLASS: Record<number, string> = { 0: 'Do', 2: 'Re', 4: 'Mi', 5: 'Fa', 7: 'So', 9: 'La', 11: 'Ti' }
const SCALE_NUMBER_PITCH_CLASS: Record<number, string> = { 0: '1', 2: '2', 4: '3', 5: '4', 7: '5', 9: '6', 11: '7' }
const WHITE_PITCH_CLASSES = new Set([0, 2, 4, 5, 7, 9, 11])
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

function parseCustomTokens(input?: string): string[] | null {
  if (!input) return null
  const tokens = input.split(',').map(token => token.trim())
  if ((tokens.length !== 7 && tokens.length !== 12) || tokens.some(token => !token)) return null
  return tokens
}

function escapeXml(text: string): string {
  return text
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
    const inherited = options.noteLabelMode ?? 'simple-all'
    const safeOctave = Number.isFinite(octave) ? Math.round(octave) : 4
    const midi = (safeOctave + 1) * 12 + NATURAL_SEMITONES[diatonic] + roundedAlter
    const pitchClass = ((midi % 12) + 12) % 12
    const customTokens = options.customNamesEnabled ? parseCustomTokens(options.customNamesText) : null

    switch (inherited) {
      case 'octaves':
        return pitchClass === 0 ? `C${safeOctave}` : ''
      case 'virtual-piano':
        return getVirtualPianoLabel(midi) ?? ''
      case 'english':
        return `${ENGLISH_DIATONIC[diatonic]}${glyph}`
      case 'fixed-do':
        return `${SOLFEGE_DIATONIC[diatonic]}${glyph}`
      case 'movable-do':
        return MOVABLE_DO_PITCH_CLASS[pitchClass] ?? ''
      case 'scale-number':
        return SCALE_NUMBER_PITCH_CLASS[pitchClass] ?? ''
      case 'simple':
        if (!WHITE_PITCH_CLASSES.has(pitchClass)) return ''
        if (customTokens?.length === 7 && roundedAlter === 0) return customTokens[diatonic]
        if (customTokens?.length === 12) return customTokens[pitchClass]
        return ENGLISH_DIATONIC[diatonic]
      case 'simple-all':
      default:
        if (customTokens?.length === 7) return `${customTokens[diatonic]}${glyph}`
        if (customTokens?.length === 12) return customTokens[pitchClass]
        return `${ENGLISH_DIATONIC[diatonic]}${glyph}`
    }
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
  const visible = options.visibleFingers ? new Set(options.visibleFingers) : null
  let count = 0

  for (const note of options.sessionNotes ?? []) {
    const finger = note.finger ? Math.round(note.finger) : 0
    if (finger < 1 || finger > 5) continue
    if (visible && !visible.has(finger)) continue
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
    return noteXml.replace(/<\/notations>/i, `<technical>${fingeringTag}</technical></notations>`)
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

    const parsed = parseNote(token, match.index, match.index + token.length, mode, options)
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
  if (!musicXml) return musicXml
  const useFingerHints = isEffectiveFingerHintMode(mode, options.noteLabelMode)
  const fingerLookup = useFingerHints ? buildFingerLookup(options) : null
  if (useFingerHints && (!fingerLookup || fingerLookup.count === 0)) {
    return musicXml
  }

  let partIndex = 0
  return musicXml.replace(/<part\b[^>]*>[\s\S]*?<\/part>/gi, partXml => {
    const currentPartIndex = partIndex++
    const partHasMultipleStaves =
      /<staves>\s*[2-9]\d*\s*<\/staves>/i.test(partXml) ||
      /<staff>\s*[2-9]\d*\s*<\/staff>/i.test(partXml)
    const timing: MeasureTimingState = { divisions: 1, bpm: 120, measureStartUs: 0 }
    return partXml.replace(/<measure\b[^>]*>[\s\S]*?<\/measure>/gi, measureXml =>
      rewriteMeasure(measureXml, currentPartIndex, partHasMultipleStaves, mode, options, timing, useFingerHints, fingerLookup),
    )
  })
}
