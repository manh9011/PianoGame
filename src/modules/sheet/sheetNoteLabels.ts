import type { SheetMusicNoteLabelMode } from '../../types/settings'

export interface FormatSheetNoteLabelOptions {
  customNamesText?: string
  customNamesEnabled?: boolean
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
  const diatonic = DIATONIC_INDEX[step.trim().toUpperCase()]
  if (diatonic === undefined) return ''

  const roundedAlter = Number.isFinite(alter) ? Math.round(alter) : 0
  const glyph = accidentalGlyphForAlter(roundedAlter)

  if (mode === 'auto' && options.customNamesEnabled) {
    const customTokens = parseCustomTokens(options.customNamesText)
    if (customTokens?.length === 7) return `${customTokens[diatonic]}${glyph}`
    if (customTokens?.length === 12) {
      const safeOctave = Number.isFinite(octave) ? Math.round(octave) : 4
      const midi = (safeOctave + 1) * 12 + NATURAL_SEMITONES[diatonic] + roundedAlter
      const pitchClass = ((midi % 12) + 12) % 12
      return customTokens[pitchClass]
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
  midi: number
  staff: number
  label: string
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
      midi: 0,
      staff: 1,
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
    midi,
    staff: Number.isFinite(staff) && staff > 0 ? staff : 1,
    label: diatonic !== undefined ? formatMusicXmlPitchLabel(step, alter, octave, mode, options) : '',
  }
}

function rewriteMeasure(
  measureXml: string,
  partIndex: number,
  partHasMultipleStaves: boolean,
  mode: SheetMusicNoteLabelMode,
  options: FormatSheetNoteLabelOptions,
): string {
  const notePattern = /<note\b[^>]*>[\s\S]*?<\/note>/gi
  const notes: ParsedMeasureNote[] = []
  let match: RegExpExecArray | null
  while ((match = notePattern.exec(measureXml)) !== null) {
    notes.push(parseNote(match[0], match.index, match.index + match[0].length, mode, options))
  }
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
    const candidates = group.filter(note => !note.isTieStop && note.label)
    if (!candidates.length) continue

    const staff = candidates[0].staff
    const placement: 'above' | 'below' = (partHasMultipleStaves ? staff >= 2 : partIndex >= 1) ? 'below' : 'above'
    const ordered = [...candidates].sort((a, b) => placement === 'above' ? b.midi - a.midi : a.midi - b.midi)

    const seenLabels = new Set<string>()
    let injectedCount = 0
    for (const note of ordered) {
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
  let partIndex = 0
  return musicXml.replace(/<part\b[^>]*>[\s\S]*?<\/part>/gi, partXml => {
    const currentPartIndex = partIndex++
    const partHasMultipleStaves =
      /<staves>\s*[2-9]\d*\s*<\/staves>/i.test(partXml) ||
      /<staff>\s*[2-9]\d*\s*<\/staff>/i.test(partXml)
    return partXml.replace(/<measure\b[^>]*>[\s\S]*?<\/measure>/gi, measureXml =>
      rewriteMeasure(measureXml, currentPartIndex, partHasMultipleStaves, mode, options),
    )
  })
}
