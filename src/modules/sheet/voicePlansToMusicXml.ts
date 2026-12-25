import { getEnglishNoteName } from '../render/pianoLabels'
import { harmonyToMusicXml } from './sheetHarmony'
import { planStaffClefsAndOctaveShifts } from './sheetClefOctavePlanner'
import type { MeasureOctaveShiftPlan, OctaveShift, StaffClef } from './sheetClefOctavePlanner'
import { quantizeTempoTimeline } from './sheetTempoQuantizer'
import type { TempoVisualMark } from './sheetTempoQuantizer'
import { stripIllegalXmlChars } from './xmlSanitize'
import { SheetMusicError } from './sheetTypes'
import type { SheetGraceNote, SheetHarmonyEvent, SheetSourceModel, SheetVoiceEvent, SheetVoicePlan } from './sheetTypes'

const DIVISIONS = 24 // whole=96, half=48, quarter=24, eighth=12, 16th=6, 32nd=3, triplet 8th=8, triplet 16th=4

interface DurationSpec {
  duration: number
  type: 'whole' | 'half' | 'quarter' | 'eighth' | '16th' | '32nd' | '64th'
  dots: 0 | 1 | 2
  triplet?: boolean
}

const SINGLE_GLYPH_DURATIONS: readonly DurationSpec[] = [
  { duration: 144, type: 'whole', dots: 1 },
  { duration: 96, type: 'whole', dots: 0 },
  { duration: 72, type: 'half', dots: 1 },
  { duration: 48, type: 'half', dots: 0 },
  { duration: 36, type: 'quarter', dots: 1 },
  { duration: 24, type: 'quarter', dots: 0 },
  { duration: 18, type: 'eighth', dots: 1 },
  { duration: 16, type: 'quarter', dots: 0, triplet: true },
  { duration: 12, type: 'eighth', dots: 0 },
  { duration: 9, type: '16th', dots: 1 },
  { duration: 8, type: 'eighth', dots: 0, triplet: true },
  { duration: 6, type: '16th', dots: 0 },
  { duration: 4, type: '16th', dots: 0, triplet: true },
  { duration: 3, type: '32nd', dots: 0 },
  { duration: 2, type: '32nd', dots: 0, triplet: true },
  { duration: 1, type: '64th', dots: 0 },
]

const STANDARD_GLYPH_BY_DURATION = new Map<number, DurationSpec>()
for (const spec of SINGLE_GLYPH_DURATIONS) {
  if (!STANDARD_GLYPH_BY_DURATION.has(spec.duration)) {
    STANDARD_GLYPH_BY_DURATION.set(spec.duration, spec)
  }
}

const REST_GLYPH_DURATIONS: readonly DurationSpec[] = SINGLE_GLYPH_DURATIONS.filter(spec => !spec.triplet)
const TRIPLET_REST_GLYPHS: readonly DurationSpec[] = SINGLE_GLYPH_DURATIONS.filter(spec => spec.triplet)
const NOTE_GLYPH_DURATIONS: readonly DurationSpec[] = SINGLE_GLYPH_DURATIONS

function isTripletPosition(unit: number): boolean {
  const mod = ((unit % 12) + 12) % 12
  return mod === 4 || mod === 8
}

interface CrossStaffAlignmentContext {
  beatOnsets: readonly number[]
  otherHasSubBeat: boolean
}

interface PedalSpanEvent {
  offsetUnit: number
  type: 'start' | 'change' | 'stop'
}

interface MeasureDynamicMarking {
  mark: 'pp' | 'p' | 'mp' | 'mf' | 'f' | 'ff'
  soundDynamics: number
}

interface MeasureSpan {
  index: number
  number: number
  startUnit: number
  endUnit: number
  durationUnits: number
  beats: number
  beatType: number
  fifths: number
  mode: 'major' | 'minor'
  timeSigChanged: boolean
  keySigChanged: boolean
  tempoChanges: Array<{ offsetUnit: number; bpm: number; visual?: TempoVisualMark }>
  pedalEvents: PedalSpanEvent[]
  harmonies: Array<{ offsetUnit: number; event: SheetHarmonyEvent }>
}

interface LyricToken {
  number: number
  syllabic: 'single' | 'begin' | 'middle' | 'end'
  text: string
}

interface NormalizedVoiceEvent {
  startUnit: number
  endUnit: number
  pitches: number[]
  velocity: number
  arpeggiate?: 'up' | 'down'
  graceNotes?: SheetGraceNote[]
  staccato?: boolean
  accent?: boolean
  legatoToNext?: boolean
  slurStart?: boolean
  slurStop?: boolean
}

interface NormalizedVoice {
  plan: SheetVoicePlan
  events: NormalizedVoiceEvent[]
}

export interface SpelledPitch {
  step: string
  alter: number
  octave: number
}

const PITCH_CLASS_BY_STEP: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
}

const FIFTHS_BY_KEY: Record<string, number> = {
  C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7,
  F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7,
  a: 0, e: 1, b: 2, 'f#': 3, 'c#': 4, 'g#': 5, 'd#': 6, 'a#': 7,
  d: -1, g: -2, c: -3, f: -4, bb: -5, eb: -6, ab: -7,
}

const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'] as const
const FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'] as const

function escapeXml(text: string): string {
  return stripIllegalXmlChars(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function tickToUnit(tick: number, ppq: number): number {
  return Math.max(0, Math.round((tick / Math.max(1, ppq)) * DIVISIONS))
}

function keyToFifths(key: string | number): number {
  if (typeof key === 'number' && Number.isFinite(key)) {
    return Math.max(-7, Math.min(7, Math.round(key)))
  }
  const normalized = String(key).trim().replace(/♭/g, 'b').replace(/♯/g, '#')
  return FIFTHS_BY_KEY[normalized] ?? 0
}

function keyAlterMap(fifths: number): Record<string, number> {
  const map: Record<string, number> = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 }
  const clamped = Math.max(-7, Math.min(7, Math.round(fifths)))
  if (clamped > 0) {
    for (let i = 0; i < clamped; i += 1) map[SHARP_ORDER[i]] = 1
  } else if (clamped < 0) {
    for (let i = 0; i < -clamped; i += 1) map[FLAT_ORDER[i]] = -1
  }
  return map
}

function alterForNoteName(name: string): number {
  if (name.endsWith('bb')) return -2
  if (name.endsWith('b')) return -1
  if (name.endsWith('##') || name.endsWith('x')) return 2
  if (name.endsWith('#')) return 1
  return 0
}

export function spelledPitchToMidi(spelled: SpelledPitch): number {
  return (spelled.octave + 1) * 12 + (PITCH_CLASS_BY_STEP[spelled.step] ?? 0) + spelled.alter
}

export function spellPitch(midi: number, fifths: number): SpelledPitch {
  const name = getEnglishNoteName(midi, fifths)
  const step = name[0] ?? 'C'
  const alter = alterForNoteName(name)
  // Do NOT wrap rawSemitone mod 12 before computing octave:
  // Cb (0 - 1 = -1) belongs to the octave ABOVE (e.g. MIDI 59 = Cb4, not Cb3),
  // and B# (11 + 1 = 12) belongs to the octave BELOW (e.g. MIDI 60 = B#3, not B#4).
  const rawSemitone = (PITCH_CLASS_BY_STEP[step] ?? 0) + alter
  const octave = Math.round((midi - rawSemitone) / 12) - 1
  const spelled: SpelledPitch = { step, alter, octave }
  if (spelledPitchToMidi(spelled) !== midi) {
    const pc = ((midi % 12) + 12) % 12
    const fallbackSteps = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B']
    const fallbackAlters = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0]
    return {
      step: fallbackSteps[pc] ?? 'C',
      alter: fallbackAlters[pc] ?? 0,
      octave: Math.floor(midi / 12) - 1,
    }
  }
  return spelled
}

function accidentalName(alter: number): string | null {
  if (alter === -2) return 'flat-flat'
  if (alter === -1) return 'flat'
  if (alter === 0) return 'natural'
  if (alter === 1) return 'sharp'
  if (alter === 2) return 'double-sharp'
  return null
}

function measureUnitLength(beats: number, beatType: number): number {
  return Math.max(DIVISIONS, Math.round(DIVISIONS * beats * (4 / Math.max(1, beatType))))
}

function isCompoundMeter(beats: number, beatType: number): boolean {
  return beatType === 8 && beats >= 6 && beats % 3 === 0
}

function metricBeatUnit(beats: number, beatType: number): number {
  if (isCompoundMeter(beats, beatType)) return 36 // dotted quarter
  return Math.max(1, Math.round(DIVISIONS * (4 / Math.max(1, beatType))))
}

function strongSplitBoundaries(beats: number, beatType: number): number[] {
  const length = measureUnitLength(beats, beatType)
  const beatUnit = metricBeatUnit(beats, beatType)
  if (beats === 4 && beatType === 4) return [48]
  if (beats === 2 && beatType === 2) return [48]
  if (isCompoundMeter(beats, beatType)) {
    if (beats === 12) return [72]
    if (beats === 9) return [72]
    const out: number[] = []
    for (let u = beatUnit; u < length; u += beatUnit) out.push(u)
    return out
  }
  if (beats >= 5) {
    const half = Math.ceil(beats / 2) * beatUnit
    if (half > 0 && half < length) return [half]
  }
  return []
}

function normalizeVoiceEvents(events: readonly SheetVoiceEvent[], ppq: number): NormalizedVoiceEvent[] {
  const out: NormalizedVoiceEvent[] = []
  for (const event of events) {
    if (!event.pitches.length) continue
    const startUnit = tickToUnit(event.startTick, ppq)
    let endUnit = tickToUnit(event.endTick, ppq)
    if (endUnit <= startUnit) endUnit = startUnit + 3 // min 32nd fallback
    const pitches = [...new Set(event.pitches)].sort((a, b) => a - b)

    const prev = out[out.length - 1]
    if (prev && prev.endUnit > startUnit) {
      prev.endUnit = startUnit
      if (prev.endUnit <= prev.startUnit) out.pop()
    }
    out.push({
      startUnit,
      endUnit,
      pitches,
      velocity: event.velocity,
      arpeggiate: event.arpeggiate,
      graceNotes: event.graceNotes,
      staccato: event.staccato,
      accent: event.accent,
      legatoToNext: event.legatoToNext,
    })
  }
  return out
}

function sameNormalizedPitches(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function assignVoiceSlurs(events: NormalizedVoiceEvent[]): void {
  const maxPhraseNotes = 8
  const maxPhraseUnits = 192
  let i = 0
  while (i < events.length - 1) {
    const startIdx = i
    let endIdx = i
    while (endIdx < events.length - 1) {
      const cur = events[endIdx]
      const next = events[endIdx + 1]
      if (!cur.legatoToNext || cur.staccato || next.staccato) break
      if (cur.endUnit !== next.startUnit) break
      if (sameNormalizedPitches(cur.pitches, next.pitches)) break
      const curTop = cur.pitches[cur.pitches.length - 1]
      const nextTop = next.pitches[next.pitches.length - 1]
      if (Math.abs(nextTop - curTop) > 12) break
      const nextLen = (endIdx + 1) - startIdx + 1
      const nextSpan = next.endUnit - events[startIdx].startUnit
      if (nextLen > maxPhraseNotes || nextSpan > maxPhraseUnits) break
      endIdx += 1
    }
    if (endIdx > startIdx) {
      events[startIdx].slurStart = true
      events[endIdx].slurStop = true
      i = endIdx + 1
    } else {
      i += 1
    }
  }
}

function tempoDirectionXml(item: { bpm: number; visual?: TempoVisualMark }): string {
  if (!item.visual) {
    return `<direction><sound tempo="${item.bpm}"/></direction>`
  }
  if (item.visual.kind === 'metronome') {
    const displayBpm = item.visual.displayBpm ?? Math.round(item.bpm)
    return `<direction placement="above"><direction-type><metronome parentheses="no"><beat-unit>quarter</beat-unit><per-minute>${displayBpm}</per-minute></metronome></direction-type><sound tempo="${item.bpm}"/></direction>`
  }
  const word = item.visual.kind === 'rit'
    ? 'rit.'
    : item.visual.kind === 'accel'
      ? 'accel.'
      : 'a tempo'
  return `<direction placement="above"><direction-type><words font-style="italic">${word}</words></direction-type><sound tempo="${item.bpm}"/></direction>`
}

function buildMeasures(model: SheetSourceModel, maxEndUnit: number): MeasureSpan[] {
  const ppq = model.ppq || 480
  const timeSigs = (model.timeSignatures.length ? model.timeSignatures : [{ tick: 0, numerator: 4, denominator: 4 }])
    .map(ts => ({
      unit: tickToUnit(ts.tick, ppq),
      beats: Math.max(1, Math.round(ts.numerator || 4)),
      beatType: Math.max(1, Math.round(ts.denominator || 4)),
    }))
    .sort((a, b) => a.unit - b.unit)

  const keySigs = model.keySignatures
    .map(ks => ({
      unit: tickToUnit(ks.tick, ppq),
      fifths: keyToFifths(ks.key),
      mode: (ks.scale?.toLowerCase().startsWith('minor') ? 'minor' : 'major') as 'major' | 'minor',
    }))
    .sort((a, b) => a.unit - b.unit)

  const tempos = (model.tempos.length ? model.tempos : [{ tick: 0, bpm: 120, microsecondsPerQuarter: 500000 }])
    .map(t => ({
      unit: tickToUnit(t.tick, ppq),
      bpm: Math.max(20, Math.min(400, Math.round(t.bpm * 100) / 100)),
    }))
    .sort((a, b) => a.unit - b.unit)

  let tsCursor = 0
  let ksCursor = 0
  let currentBeats = timeSigs[0]?.beats ?? 4
  let currentBeatType = timeSigs[0]?.beatType ?? 4
  let currentFifths = 0
  let currentMode: 'major' | 'minor' = 'major'

  const targetEnd = Math.max(maxEndUnit, measureUnitLength(currentBeats, currentBeatType))
  const measures: MeasureSpan[] = []
  let startUnit = 0
  let measureIdx = 0

  while (startUnit < targetEnd) {
    let timeSigChanged = measureIdx === 0
    while (tsCursor < timeSigs.length && timeSigs[tsCursor].unit <= startUnit) {
      const next = timeSigs[tsCursor++]
      if (measureIdx === 0 || next.beats !== currentBeats || next.beatType !== currentBeatType) {
        currentBeats = next.beats
        currentBeatType = next.beatType
        timeSigChanged = true
      }
    }

    let keySigChanged = measureIdx === 0
    while (ksCursor < keySigs.length && keySigs[ksCursor].unit <= startUnit) {
      const next = keySigs[ksCursor++]
      if (measureIdx === 0 || next.fifths !== currentFifths || next.mode !== currentMode) {
        currentFifths = next.fifths
        currentMode = next.mode
        keySigChanged = true
      }
    }

    const durationUnits = measureUnitLength(currentBeats, currentBeatType)
    const endUnit = startUnit + durationUnits

    measures.push({
      index: measureIdx,
      number: measureIdx + 1,
      startUnit,
      endUnit,
      durationUnits,
      beats: currentBeats,
      beatType: currentBeatType,
      fifths: currentFifths,
      mode: currentMode,
      timeSigChanged,
      keySigChanged,
      tempoChanges: [],
      pedalEvents: [],
      harmonies: [],
    })

    startUnit = endUnit
    measureIdx += 1
  }

  const totalEndUnit = measures[measures.length - 1]?.endUnit ?? maxEndUnit
  const quantizedTempos = quantizeTempoTimeline(tempos, measures, totalEndUnit)
  let mIdx = 0
  for (const t of quantizedTempos) {
    while (mIdx < measures.length - 1 && measures[mIdx].endUnit <= t.unit) {
      mIdx += 1
    }
    const measure = measures[mIdx]
    const offsetUnit = Math.max(0, Math.min(measure.durationUnits - 1, t.unit - measure.startUnit))
    measure.tempoChanges.push({
      offsetUnit,
      bpm: t.bpm,
      ...(t.visual ? { visual: t.visual } : {}),
    })
  }

  return measures
}

function splitDurationGreedy(
  duration: number,
  catalog: readonly DurationSpec[],
): DurationSpec[] {
  const result: DurationSpec[] = []
  let remaining = Math.max(0, Math.round(duration))
  while (remaining > 0) {
    let picked: DurationSpec | null = null
    for (const spec of catalog) {
      if (spec.duration <= remaining) {
        picked = spec
        break
      }
    }
    if (!picked) break
    result.push(picked)
    remaining -= picked.duration
  }
  return result
}

function decomposeRestSegment(
  offset: number,
  duration: number,
  beats: number,
  beatType: number,
): DurationSpec[] {
  const end = offset + duration
  const length = measureUnitLength(beats, beatType)
  if (duration <= 0) return []

  // Exact full-measure rest
  if (offset === 0 && duration === length) {
    return REST_GLYPH_DURATIONS.find(s => s.duration === duration)
      ? [STANDARD_GLYPH_BY_DURATION.get(duration)!]
      : splitDurationGreedy(duration, REST_GLYPH_DURATIONS)
  }

  // Triplet-aligned rest segments inside a beat
  if (isTripletPosition(offset) || isTripletPosition(end)) {
    const startQuarter = Math.floor(offset / DIVISIONS)
    const endQuarter = Math.floor((end - 1) / DIVISIONS)
    if (startQuarter < endQuarter) {
      const splitPoint = isTripletPosition(offset)
        ? (startQuarter + 1) * DIVISIONS
        : endQuarter * DIVISIONS
      if (splitPoint > offset && splitPoint < end) {
        return [
          ...decomposeRestSegment(offset, splitPoint - offset, beats, beatType),
          ...decomposeRestSegment(splitPoint, end - splitPoint, beats, beatType),
        ]
      }
    }
    const exactTriplet = TRIPLET_REST_GLYPHS.find(s => s.duration === duration)
    if (exactTriplet) return [exactTriplet]
    return splitDurationGreedy(duration, TRIPLET_REST_GLYPHS)
  }

  // Split rests across middle of 4/4 / 2/2 or compound beat groups so notation stays easy to read
  const splits = strongSplitBoundaries(beats, beatType)
  for (const b of splits) {
    if (offset < b && end > b) {
      return [
        ...decomposeRestSegment(offset, b - offset, beats, beatType),
        ...decomposeRestSegment(b, end - b, beats, beatType),
      ]
    }
  }

  const beatUnit = metricBeatUnit(beats, beatType)
  if (isCompoundMeter(beats, beatType)) {
    const isCleanCompoundMultiBeat =
      offset % beatUnit === 0 &&
      duration % beatUnit === 0 &&
      STANDARD_GLYPH_BY_DURATION.has(duration)
    if (!isCleanCompoundMultiBeat) {
      const nextCompoundBeat = (Math.floor(offset / beatUnit) + 1) * beatUnit
      if (nextCompoundBeat > offset && nextCompoundBeat < end) {
        return [
          ...decomposeRestSegment(offset, nextCompoundBeat - offset, beats, beatType),
          ...decomposeRestSegment(nextCompoundBeat, end - nextCompoundBeat, beats, beatType),
        ]
      }
    }
  }

  // In 4/4, avoid single half rest spanning beats 2..3 (offset 24..72)
  if (duration > beatUnit && offset % beatUnit !== 0) {
    const nextBeat = Math.min(end, Math.ceil(offset / beatUnit) * beatUnit)
    if (nextBeat > offset && nextBeat < end) {
      return [
        ...decomposeRestSegment(offset, nextBeat - offset, beats, beatType),
        ...decomposeRestSegment(nextBeat, end - nextBeat, beats, beatType),
      ]
    }
  }

  const exact = REST_GLYPH_DURATIONS.find(s => s.duration === duration)
  if (exact && (duration <= beatUnit || offset % beatUnit === 0)) {
    return [exact]
  }

  // Emit largest rest fitting before the next beat when starting off-beat
  if (offset % beatUnit !== 0) {
    const nextBeat = Math.min(end, Math.ceil(offset / beatUnit) * beatUnit)
    return [
      ...splitDurationGreedy(nextBeat - offset, REST_GLYPH_DURATIONS),
      ...decomposeRestSegment(nextBeat, end - nextBeat, beats, beatType),
    ]
  }

  return splitDurationGreedy(duration, REST_GLYPH_DURATIONS)
}

function decomposeNoteSegment(
  offset: number,
  duration: number,
  beats: number,
  beatType: number,
  crossStaff?: CrossStaffAlignmentContext,
): DurationSpec[] {
  const end = offset + duration
  const length = measureUnitLength(beats, beatType)
  if (duration <= 0) return []

  // Protect triplet notes (including quarter-note triplets spanning beat boundaries)
  if (isTripletPosition(offset) || isTripletPosition(end)) {
    const exactTriplet = STANDARD_GLYPH_BY_DURATION.get(duration)
    if (exactTriplet?.triplet) return [exactTriplet]
    if (isTripletPosition(end) && !isTripletPosition(offset)) {
      const startQuarter = Math.floor(offset / DIVISIONS)
      const endQuarter = Math.floor((end - 1) / DIVISIONS)
      if (startQuarter < endQuarter) {
        const lastQuarter = endQuarter * DIVISIONS
        if (lastQuarter > offset && lastQuarter < end) {
          return [
            ...decomposeNoteSegment(offset, lastQuarter - offset, beats, beatType, crossStaff),
            ...decomposeNoteSegment(lastQuarter, end - lastQuarter, beats, beatType, crossStaff),
          ]
        }
      }
    }
  }

  const beatUnit = metricBeatUnit(beats, beatType)
  const splits = strongSplitBoundaries(beats, beatType)

  // Cross-staff alignment ties: break sustained notes on opposite-staff beat boundaries
  if (crossStaff && crossStaff.beatOnsets.length > 0) {
    // Rule 1: Off-beat start crossing opposite-staff beat onset
    if (offset % beatUnit !== 0) {
      const firstBeat = crossStaff.beatOnsets.find(b => b > offset && b < end)
      if (firstBeat != null) {
        return [
          ...decomposeNoteSegment(offset, firstBeat - offset, beats, beatType, crossStaff),
          ...decomposeNoteSegment(firstBeat, end - firstBeat, beats, beatType, crossStaff),
        ]
      }
    }

    // Rule 2: Mid-bar sustained note crossing strong boundary where opposite staff attacks
    if (offset > 0) {
      const strongBeat = splits.find(b => b > offset && b < end && crossStaff.beatOnsets.includes(b))
      if (strongBeat != null) {
        return [
          ...decomposeNoteSegment(offset, strongBeat - offset, beats, beatType, crossStaff),
          ...decomposeNoteSegment(strongBeat, end - strongBeat, beats, beatType, crossStaff),
        ]
      }
    }

    // Rule 3: Mid-bar sustained note in non-binary meters, ending off-beat, or over sub-beat accompaniment
    const isCleanSecondHalf = splits.includes(offset) && end === length
    if (
      offset > 0 &&
      duration > beatUnit &&
      !isCleanSecondHalf &&
      (!splits.length || end % beatUnit !== 0 || crossStaff.otherHasSubBeat)
    ) {
      const firstBeat = crossStaff.beatOnsets.find(b => b > offset && b < end)
      if (firstBeat != null) {
        return [
          ...decomposeNoteSegment(offset, firstBeat - offset, beats, beatType, crossStaff),
          ...decomposeNoteSegment(firstBeat, end - firstBeat, beats, beatType, crossStaff),
        ]
      }
    }
  }

  // Keep clean full-bar and dotted-half-from-beat-1 notes intact without forcing unnecessary ties
  if (
    (offset === 0 && duration === length && STANDARD_GLYPH_BY_DURATION.has(duration)) ||
    (beats === 4 && beatType === 4 && offset === 0 && duration === 72) ||
    (beats === 4 && beatType === 4 && offset === 24 && duration === 72)
  ) {
    return [STANDARD_GLYPH_BY_DURATION.get(duration)!]
  }

  // Split notes crossing strong metric boundaries (e.g. middle of 4/4 or compound beat groups)
  for (const b of splits) {
    if (offset < b && end > b) {
      const allowHalfSyncopation = beats === 4 && beatType === 4 && offset === 24 && end === 72
      if (!allowHalfSyncopation) {
        return [
          ...decomposeNoteSegment(offset, b - offset, beats, beatType, crossStaff),
          ...decomposeNoteSegment(b, end - b, beats, beatType, crossStaff),
        ]
      }
    }
  }

  if (isCompoundMeter(beats, beatType)) {
    const isCleanCompoundMultiBeat =
      offset % beatUnit === 0 &&
      duration % beatUnit === 0 &&
      STANDARD_GLYPH_BY_DURATION.has(duration)
    if (!isCleanCompoundMultiBeat) {
      const nextCompoundBeat = (Math.floor(offset / beatUnit) + 1) * beatUnit
      if (nextCompoundBeat > offset && nextCompoundBeat < end) {
        return [
          ...decomposeNoteSegment(offset, nextCompoundBeat - offset, beats, beatType, crossStaff),
          ...decomposeNoteSegment(nextCompoundBeat, end - nextCompoundBeat, beats, beatType, crossStaff),
        ]
      }
    }
  }

  const exact = STANDARD_GLYPH_BY_DURATION.get(duration)
  if (exact) return [exact]

  // If starting off-beat and crossing a beat line into a multi-glyph duration, align cleanly at beat
  if (offset % beatUnit !== 0) {
    const nextBeat = Math.ceil(offset / beatUnit) * beatUnit
    if (nextBeat > offset && nextBeat < end) {
      const head = splitDurationGreedy(nextBeat - offset, NOTE_GLYPH_DURATIONS)
      const tail = decomposeNoteSegment(nextBeat, end - nextBeat, beats, beatType, crossStaff)
      return [...head, ...tail]
    }
  }

  return splitDurationGreedy(duration, NOTE_GLYPH_DURATIONS)
}

type BeamValue = 'begin' | 'continue' | 'end' | 'forward hook' | 'backward hook'

interface BeamTag {
  number: number
  value: BeamValue
}

interface MeasureRestItem {
  kind: 'rest'
  offsetUnit: number
  spec: DurationSpec
  fullMeasure: boolean
  tupletStart?: { bracket: boolean }
  tupletStop?: boolean
}

const DYNAMIC_LEVELS: ReadonlyArray<{ mark: MeasureDynamicMarking['mark']; soundDynamics: number; center: number }> = [
  { mark: 'pp', soundDynamics: 33, center: 28 },
  { mark: 'p', soundDynamics: 49, center: 44 },
  { mark: 'mp', soundDynamics: 64, center: 60 },
  { mark: 'mf', soundDynamics: 80, center: 77 },
  { mark: 'f', soundDynamics: 98, center: 95 },
  { mark: 'ff', soundDynamics: 118, center: 114 },
]

function dynamicLevelIndexForVelocity(velocity: number): number {
  if (velocity < 36) return 0
  if (velocity < 52) return 1
  if (velocity < 68) return 2
  if (velocity < 86) return 3
  if (velocity < 105) return 4
  return 5
}

function computeMeasureDynamics(
  measures: readonly MeasureSpan[],
  voices: readonly NormalizedVoice[],
): Map<number, MeasureDynamicMarking> {
  const result = new Map<number, MeasureDynamicMarking>()
  if (!measures.length || !voices.length) return result

  const sumByMeasure = new Float64Array(measures.length)
  const countByMeasure = new Int32Array(measures.length)

  for (const voice of voices) {
    let mIdx = 0
    for (const event of voice.events) {
      while (mIdx < measures.length - 1 && measures[mIdx].endUnit <= event.startUnit) {
        mIdx += 1
      }
      if (event.startUnit >= measures[mIdx].startUnit && event.startUnit < measures[mIdx].endUnit) {
        sumByMeasure[mIdx] += event.velocity
        countByMeasure[mIdx] += 1
      }
    }
  }

  let lastLevelIdx = -1
  let lastEmittedMeasure = -999

  for (let m = 0; m < measures.length; m += 1) {
    if (countByMeasure[m] === 0) continue
    const avgVelocity = sumByMeasure[m] / countByMeasure[m]
    const levelIdx = dynamicLevelIndexForVelocity(avgVelocity)

    if (lastLevelIdx === -1) {
      const lvl = DYNAMIC_LEVELS[levelIdx]
      result.set(m, { mark: lvl.mark, soundDynamics: lvl.soundDynamics })
      lastLevelIdx = levelIdx
      lastEmittedMeasure = m
      continue
    }

    if (levelIdx === lastLevelIdx) continue
    const jump = Math.abs(levelIdx - lastLevelIdx)
    const centerDiff = Math.abs(avgVelocity - DYNAMIC_LEVELS[lastLevelIdx].center)
    if (jump >= 2 || (centerDiff >= 10 && m - lastEmittedMeasure >= 2)) {
      const lvl = DYNAMIC_LEVELS[levelIdx]
      result.set(m, { mark: lvl.mark, soundDynamics: lvl.soundDynamics })
      lastLevelIdx = levelIdx
      lastEmittedMeasure = m
    }
  }

  return result
}

const PEDAL_GRID_UNITS = 6 // 16th-note grid at DIVISIONS = 24

function extractPedalEvents(
  plans: readonly SheetVoicePlan[],
  ppq: number,
  maxEndUnit: number,
): Array<{ unit: number; type: 'start' | 'change' | 'stop' }> {
  const seen = new Set<string>()
  const raw: Array<{ tick: number; value: number }> = []
  for (const plan of plans) {
    for (const control of plan.controls) {
      if (control.controller !== 64) continue
      const key = `${control.tick}:${control.value}`
      if (seen.has(key)) continue
      seen.add(key)
      raw.push({ tick: control.tick, value: control.value })
    }
  }
  if (!raw.length) return []

  raw.sort((a, b) => a.tick - b.tick || a.value - b.value)

  // Collect raw state transitions BEFORE quantizing so a legato release+repress
  // falling inside the same 16th-note slot still produces a pedal 'change' notch.
  const transitions: Array<{ unit: number; pressed: boolean }> = []
  let isDown = false
  for (const ev of raw) {
    const pressed = ev.value >= 64
    if (pressed === isDown) continue
    isDown = pressed
    transitions.push({ unit: tickToUnit(ev.tick, ppq), pressed })
  }

  const quantize = (unit: number) => Math.max(0, Math.round(unit / PEDAL_GRID_UNITS) * PEDAL_GRID_UNITS)

  // Merge quick release+repress (<= 16th note) into 'change', drop tiny pressed blips (< 16th)
  const out: Array<{ unit: number; type: 'start' | 'change' | 'stop' }> = []
  let pedalActive = false
  for (let i = 0; i < transitions.length; i += 1) {
    const cur = transitions[i]
    const next = transitions[i + 1]

    if (!pedalActive && cur.pressed) {
      if (next && !next.pressed && next.unit - cur.unit < PEDAL_GRID_UNITS) {
        i += 1
        continue
      }
      const qUnit = quantize(cur.unit)
      const prev = out[out.length - 1]
      if (prev && prev.unit === qUnit && prev.type === 'stop') {
        prev.type = 'change'
      } else {
        out.push({ unit: qUnit, type: 'start' })
      }
      pedalActive = true
    } else if (pedalActive && !cur.pressed) {
      if (next && next.pressed && next.unit - cur.unit <= PEDAL_GRID_UNITS) {
        out.push({ unit: quantize(next.unit), type: 'change' })
        i += 1
        // pedal remains active
      } else {
        out.push({ unit: quantize(cur.unit), type: 'stop' })
        pedalActive = false
      }
    }
  }

  if (pedalActive) {
    const endUnit = Math.max(maxEndUnit, out[out.length - 1].unit + PEDAL_GRID_UNITS)
    out.push({ unit: endUnit, type: 'stop' })
  }

  return out
}

function attachPedalEventsToMeasures(
  measures: MeasureSpan[],
  pedalEvents: readonly { unit: number; type: 'start' | 'change' | 'stop' }[],
): void {
  if (!measures.length || !pedalEvents.length) return
  let mIdx = 0
  for (const ev of pedalEvents) {
    while (mIdx < measures.length - 1 && measures[mIdx].endUnit < ev.unit) {
      mIdx += 1
    }
    const measure = measures[mIdx]
    // Attach an event sitting exactly on a barline to the end of the previous measure when it is 'stop',
    // or start of the next measure when it is 'start' / 'change'
    let target = measure
    if (ev.unit === measure.endUnit && ev.type !== 'stop' && mIdx < measures.length - 1) {
      target = measures[mIdx + 1]
    }
    const offsetUnit = Math.max(0, Math.min(target.durationUnits, ev.unit - target.startUnit))
    const prev = target.pedalEvents[target.pedalEvents.length - 1]
    if (prev && prev.offsetUnit === offsetUnit && prev.type === ev.type) continue
    target.pedalEvents.push({ offsetUnit, type: ev.type })
  }
}

function pedalXml(type: 'start' | 'change' | 'stop'): string {
  const damper = type === 'stop' ? 'no' : 'yes'
  // Horizontal square-bracket pedal line without "Ped." text or "*" asterisk
  return `<direction placement="below"><direction-type><pedal type="${type}" line="yes" sign="no"/></direction-type><sound damper-pedal="${damper}"/></direction>`
}

function dynamicXml(marking: MeasureDynamicMarking): string {
  return `<direction placement="below"><direction-type><dynamics><${marking.mark}/></dynamics></direction-type><sound dynamics="${marking.soundDynamics}"/></direction>`
}

function attachHarmoniesToMeasures(
  measures: MeasureSpan[],
  harmonies: readonly SheetHarmonyEvent[] | undefined,
  ppq: number,
): void {
  if (!measures.length || !harmonies?.length) return
  let mIdx = 0
  for (const event of harmonies) {
    let unit = tickToUnit(event.tick, ppq)
    const snapped = Math.round(unit / 6) * 6
    if (Math.abs(unit - snapped) <= 2) unit = snapped

    while (mIdx < measures.length - 1 && measures[mIdx].endUnit <= unit) {
      mIdx += 1
    }
    const measure = measures[mIdx]
    const offsetUnit = Math.max(0, Math.min(measure.durationUnits - 1, unit - measure.startUnit))
    const existingIdx = measure.harmonies.findIndex(h => h.offsetUnit === offsetUnit)
    if (existingIdx >= 0) {
      measure.harmonies[existingIdx] = { offsetUnit, event }
    } else {
      measure.harmonies.push({ offsetUnit, event })
    }
  }
  for (const measure of measures) {
    measure.harmonies.sort((a, b) => a.offsetUnit - b.offsetUnit)
  }
}

function matchLyricsToVoiceEvents(
  model: SheetSourceModel,
  normalizedVoices: readonly NormalizedVoice[],
  firstStaff: number,
  ppq: number,
): Map<NormalizedVoiceEvent, LyricToken[]> {
  const result = new Map<NormalizedVoiceEvent, LyricToken[]>()
  const rawLyrics = model.lyrics
  if (!rawLyrics?.length) return result

  const part1Voices = normalizedVoices
    .filter(v => v.plan.staff === firstStaff)
    .sort((a, b) => a.plan.id - b.plan.id)
  if (!part1Voices.length) return result

  const primaryVoiceEvents = part1Voices[0].events
  const secondaryVoiceEvents = part1Voices.slice(1).flatMap(v => v.events)

  const findNearest = (events: readonly NormalizedVoiceEvent[], targetUnit: number, maxDist: number): NormalizedVoiceEvent | null => {
    let best: NormalizedVoiceEvent | null = null
    let bestDist = maxDist + 1
    for (const ev of events) {
      const dist = Math.abs(ev.startUnit - targetUnit)
      if (dist <= maxDist && dist < bestDist) {
        best = ev
        bestDist = dist
      } else if (ev.startUnit - targetUnit > maxDist) {
        break
      }
    }
    return best
  }

  let inWord = false
  for (const raw of rawLyrics) {
    let text = raw.text.trim()
    if (!text) continue

    let syllabic: LyricToken['syllabic']
    if (text.endsWith('-') && text.length > 1) {
      text = text.slice(0, -1).trim()
      if (!text) continue
      syllabic = inWord ? 'middle' : 'begin'
      inWord = true
    } else {
      syllabic = inWord ? 'end' : 'single'
      inWord = false
    }

    const lyricUnit = tickToUnit(raw.tick, ppq)
    const matched = findNearest(primaryVoiceEvents, lyricUnit, 6)
      ?? findNearest(primaryVoiceEvents, lyricUnit, 12)
      ?? findNearest(secondaryVoiceEvents, lyricUnit, 6)
    if (!matched) continue

    const list = result.get(matched) ?? []
    list.push({ number: list.length + 1, syllabic, text })
    result.set(matched, list)
  }

  return result
}

interface MeasureChordItem {
  kind: 'chord'
  offsetUnit: number
  spec: DurationSpec
  pitches: readonly number[]
  velocity: number
  tieStart: boolean
  tieStop: boolean
  beams: BeamTag[]
  tupletStart?: { bracket: boolean }
  tupletStop?: boolean
  arpeggiate?: 'up' | 'down'
  graceNotes?: SheetGraceNote[]
  lyrics?: LyricToken[]
  staccato?: boolean
  accent?: boolean
  slurStart?: boolean
  slurStop?: boolean
  octaveOpenShift?: OctaveShift
  octaveCloseShift?: boolean
}

interface MeasureHarmonyItem {
  kind: 'harmony'
  offsetUnit: number
  event: SheetHarmonyEvent
  forwardOffset?: number
}

interface MeasureTempoItem {
  kind: 'tempo'
  bpm: number
  visual?: TempoVisualMark
}

interface MeasurePedalItem {
  kind: 'pedal'
  pedalType: 'start' | 'change' | 'stop'
}

interface MeasureDynamicItem {
  kind: 'dynamic'
  marking: MeasureDynamicMarking
}

type MeasureVoiceItem = MeasureRestItem | MeasureChordItem | MeasureTempoItem | MeasurePedalItem | MeasureDynamicItem | MeasureHarmonyItem

function beamLevelForType(type: DurationSpec['type']): number {
  switch (type) {
    case 'eighth': return 1
    case '16th': return 2
    case '32nd': return 3
    case '64th': return 4
    default: return 0
  }
}

function beamGroupBoundaries(beats: number, beatType: number, items: readonly MeasureVoiceItem[]): number[] {
  const length = measureUnitLength(beats, beatType)
  if (isCompoundMeter(beats, beatType)) {
    const out: number[] = []
    for (let u = 36; u < length; u += 36) out.push(u)
    return out
  }
  if (beatType === 8) {
    if (beats === 3) return []
    if (beats === 5) return [36]
    if (beats === 7) return [36, 60]
  }
  if ((beats === 4 && beatType === 4) || (beats === 2 && beatType === 2)) {
    const halfNeedsBeatSplit = (start: number, end: number) =>
      items.some(item =>
        (item.kind === 'chord' || item.kind === 'rest') &&
        item.offsetUnit >= start &&
        item.offsetUnit < end &&
        (item.spec.triplet === true || (item.kind === 'chord' && beamLevelForType(item.spec.type) >= 2)),
      )
    const boundaries: number[] = []
    if (halfNeedsBeatSplit(0, 48)) boundaries.push(24)
    boundaries.push(48)
    if (halfNeedsBeatSplit(48, 96)) boundaries.push(72)
    return boundaries
  }
  if (beats === 2 && beatType === 4) {
    const needsBeatSplit = items.some(item =>
      (item.kind === 'chord' || item.kind === 'rest') &&
      (item.spec.triplet === true || (item.kind === 'chord' && beamLevelForType(item.spec.type) >= 2)),
    )
    return needsBeatSplit ? [24] : []
  }

  const beatUnit = metricBeatUnit(beats, beatType)
  const out: number[] = []
  for (let u = beatUnit; u < length; u += beatUnit) out.push(u)
  return out
}

function groupIndexForOffset(offsetUnit: number, boundaries: readonly number[]): number {
  let idx = 0
  while (idx < boundaries.length && offsetUnit >= boundaries[idx]) idx += 1
  return idx
}

function assignRunBeams(run: MeasureChordItem[]): void {
  if (run.length < 2) return
  const has32nd = run.some(item => beamLevelForType(item.spec.type) >= 3)
  for (let i = 0; i < run.length; i += 1) {
    const item = run[i]
    const level = beamLevelForType(item.spec.type)
    const beams: BeamTag[] = []
    for (let l = 1; l <= level; l += 1) {
      const breakBeforeHere = has32nd && l >= 2 && item.offsetUnit % 12 === 0
      const breakAfterHere = has32nd && l >= 2 && i < run.length - 1 && run[i + 1].offsetUnit % 12 === 0
      const hasPrev = !breakBeforeHere && i > 0 && beamLevelForType(run[i - 1].spec.type) >= l
      const hasNext = !breakAfterHere && i < run.length - 1 && beamLevelForType(run[i + 1].spec.type) >= l
      let value: BeamValue
      if (hasPrev && hasNext) value = 'continue'
      else if (!hasPrev && hasNext) value = 'begin'
      else if (hasPrev && !hasNext) value = 'end'
      else if (breakBeforeHere) value = 'forward hook'
      else if (breakAfterHere) value = 'backward hook'
      else if (i === 0) value = 'forward hook'
      else if (i === run.length - 1) value = 'backward hook'
      else value = (i % 2 === 0) ? 'forward hook' : 'backward hook'
      beams.push({ number: l, value })
    }
    item.beams = beams
  }
}

function computeMeasureBeams(items: MeasureVoiceItem[], beats: number, beatType: number): void {
  const boundaries = beamGroupBoundaries(beats, beatType, items)
  let run: MeasureChordItem[] = []
  let runGroup = -1

  const flush = () => {
    if (run.length >= 2) assignRunBeams(run)
    run = []
    runGroup = -1
  }

  for (const item of items) {
    if (item.kind === 'tempo' || item.kind === 'pedal' || item.kind === 'dynamic' || item.kind === 'harmony') continue
    if (item.kind === 'rest') {
      flush()
      continue
    }
    const level = beamLevelForType(item.spec.type)
    if (level === 0) {
      flush()
      continue
    }
    const group = groupIndexForOffset(item.offsetUnit, boundaries)
    if (run.length > 0 && group !== runGroup) {
      flush()
    }
    runGroup = group
    run.push(item)
  }
  flush()
}

function computeMeasureTuplets(items: MeasureVoiceItem[]): void {
  let run: Array<MeasureChordItem | MeasureRestItem> = []
  let runDuration = 0

  const closeRun = () => {
    const allChordsContinuouslyBeamed = run.every((it, idx) => {
      if (it.kind !== 'chord' || it.beams.length === 0) return false
      const b1 = it.beams.find(b => b.number === 1)
      if (!b1) return false
      if (idx === 0) return b1.value === 'begin'
      if (idx === run.length - 1) return b1.value === 'end'
      return b1.value === 'continue'
    })
    run[0].tupletStart = { bracket: !allChordsContinuouslyBeamed }
    run[run.length - 1].tupletStop = true
    run = []
    runDuration = 0
  }

  for (const item of items) {
    if (item.kind === 'tempo' || item.kind === 'pedal' || item.kind === 'dynamic' || item.kind === 'harmony') continue
    if (item.kind === 'rest' && item.fullMeasure) {
      run = []
      runDuration = 0
      continue
    }
    if (!item.spec.triplet) {
      run = []
      runDuration = 0
      continue
    }
    run.push(item)
    runDuration += item.spec.duration

    if (run.length >= 2) {
      const startOffset = run[0].offsetUnit
      const is16thTriplet =
        run.every(it => it.spec.duration <= 4) &&
        startOffset % 12 === 0 &&
        runDuration === 12
      const isQuarterSpanTriplet =
        startOffset % 24 === 0 &&
        runDuration === 24
      const isHalfSpanTriplet =
        startOffset % 24 === 0 &&
        runDuration === 48
      if (is16thTriplet || isQuarterSpanTriplet || isHalfSpanTriplet) {
        closeRun()
      }
    }
  }
}

function dotsXml(dots: 0 | 1 | 2): string {
  return dots === 2 ? '<dot/><dot/>' : dots === 1 ? '<dot/>' : ''
}

function tupletNotationsXml(
  tupletStart?: { bracket: boolean },
  tupletStop?: boolean,
): string {
  return `${tupletStart ? `<tuplet type="start" number="1" bracket="${tupletStart.bracket ? 'yes' : 'no'}"/>` : ''}`
    + `${tupletStop ? '<tuplet type="stop" number="1"/>' : ''}`
}

function emitRestXml(
  spec: DurationSpec,
  voiceNumber: number,
  hidden: boolean,
  fullMeasure = false,
  tupletStart?: { bracket: boolean },
  tupletStop?: boolean,
): string {
  const printAttr = hidden ? ' print-object="no"' : ''
  if (fullMeasure) {
    return `<note${printAttr}><rest measure="yes"/><duration>${spec.duration}</duration><voice>${voiceNumber}</voice></note>`
  }
  const timeModTag = spec.triplet
    ? '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>'
    : ''
  const notationsBody = tupletNotationsXml(tupletStart, tupletStop)
  const notationsTag = notationsBody ? `<notations>${notationsBody}</notations>` : ''
  // Strict MusicXML 4.0 DTD child order:
  // rest -> duration -> voice -> type -> dot -> time-modification -> notations
  return `<note${printAttr}><rest/><duration>${spec.duration}</duration><voice>${voiceNumber}</voice><type>${spec.type}</type>${dotsXml(spec.dots)}${timeModTag}${notationsTag}</note>`
}

function emitChordSliceXml(
  pitches: readonly number[],
  velocity: number,
  spec: DurationSpec,
  voiceNumber: number,
  fifths: number,
  inMeasureAlters: Map<string, number>,
  baseAlters: Record<string, number>,
  tieStart: boolean,
  tieStop: boolean,
  stemDirection: 'up' | 'down' | null,
  beams: readonly BeamTag[],
  tupletStart?: { bracket: boolean },
  tupletStop?: boolean,
  arpeggiate?: 'up' | 'down',
  graceNotes?: readonly SheetGraceNote[],
  lyrics?: readonly LyricToken[],
  staccato?: boolean,
  accent?: boolean,
  slurStart?: boolean,
  slurStop?: boolean,
): string {
  const dynamicsPct = Math.max(1, Math.min(141, Math.round((velocity / 90) * 100)))
  const stemTag = stemDirection ? `<stem>${stemDirection}</stem>` : ''
  let xml = ''

  // Emit grace notes BEFORE the main chord (MusicXML 4.0: no <duration>)
  if (graceNotes?.length) {
    const isMultiGrace = graceNotes.length > 1
    const graceType = isMultiGrace ? '16th' : 'eighth'
    for (let gi = 0; gi < graceNotes.length; gi += 1) {
      const g = graceNotes[gi]
      const gSpelled = spellPitch(g.pitch, fifths)
      const gKey = `${gSpelled.step}${gSpelled.octave}`
      const gPrevAlter = inMeasureAlters.has(gKey)
        ? inMeasureAlters.get(gKey)!
        : (baseAlters[gSpelled.step] ?? 0)
      let gAccTag = ''
      if (gSpelled.alter !== gPrevAlter) {
        const acc = accidentalName(gSpelled.alter)
        if (acc) gAccTag = `<accidental>${acc}</accidental>`
        inMeasureAlters.set(gKey, gSpelled.alter)
      }
      const gAlterXml = gSpelled.alter !== 0 ? `<alter>${gSpelled.alter}</alter>` : ''
      let gBeamTags = ''
      if (isMultiGrace) {
        if (gi === 0) gBeamTags = '<beam number="1">begin</beam><beam number="2">begin</beam>'
        else if (gi === graceNotes.length - 1) gBeamTags = '<beam number="1">end</beam><beam number="2">end</beam>'
        else gBeamTags = '<beam number="1">continue</beam><beam number="2">continue</beam>'
      }
      xml += `<note dynamics="${dynamicsPct}">`
        + `<grace${g.slash ? ' slash="yes"' : ''}/>`
        + `<pitch><step>${gSpelled.step}</step>${gAlterXml}<octave>${gSpelled.octave}</octave></pitch>`
        + `<voice>${voiceNumber}</voice>`
        + `<type>${graceType}</type>`
        + gAccTag
        + stemTag
        + gBeamTags
        + '</note>'
    }
  }

  const tieTags = `${tieStop ? '<tie type="stop"/>' : ''}${tieStart ? '<tie type="start"/>' : ''}`
  const typeAndDots = `<type>${spec.type}</type>${dotsXml(spec.dots)}`
  const timeModTag = spec.triplet
    ? '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>'
    : ''
  const beamTags = beams.map(b => `<beam number="${b.number}">${b.value}</beam>`).join('')
  const tieNotations = `${tieStop ? '<tied type="stop"/>' : ''}${tieStart ? '<tied type="start"/>' : ''}`
  const slurNotations = `${slurStop ? '<slur type="stop" number="1"/>' : ''}${slurStart ? '<slur type="start" number="1"/>' : ''}`
  const tupletNotations = tupletNotationsXml(tupletStart, tupletStop)
  const articulationsBody = `${accent ? '<accent/>' : ''}${staccato ? '<staccato/>' : ''}`
  const articulationsNotations = articulationsBody ? `<articulations>${articulationsBody}</articulations>` : ''
  const arpeggiateTag = arpeggiate && pitches.length >= 2
    ? (arpeggiate === 'down'
        ? '<arpeggiate number="1" direction="down"/>'
        : '<arpeggiate number="1"/>')
    : ''
  const lyricsXml = (lyrics ?? [])
    .map(l => `<lyric number="${l.number}"><syllabic>${l.syllabic}</syllabic><text>${escapeXml(l.text)}</text></lyric>`)
    .join('')

  for (let i = 0; i < pitches.length; i += 1) {
    const isChord = i > 0
    const spelled = spellPitch(pitches[i], fifths)
    const alterKey = `${spelled.step}${spelled.octave}`
    const prevAlter = inMeasureAlters.has(alterKey)
      ? inMeasureAlters.get(alterKey)!
      : (baseAlters[spelled.step] ?? 0)

    let accidentalTag = ''
    if (!tieStop && spelled.alter !== prevAlter) {
      const acc = accidentalName(spelled.alter)
      if (acc) accidentalTag = `<accidental>${acc}</accidental>`
      inMeasureAlters.set(alterKey, spelled.alter)
    }

    const alterXml = spelled.alter !== 0 ? `<alter>${spelled.alter}</alter>` : ''
    const notationsBody = isChord
      ? `${tieNotations}${arpeggiateTag}`
      : `${tieNotations}${slurNotations}${tupletNotations}${articulationsNotations}${arpeggiateTag}`
    const notationsTag = notationsBody ? `<notations>${notationsBody}</notations>` : ''
    // Strict MusicXML 4.0 DTD child order:
    // chord -> pitch -> duration -> tie -> voice -> type -> dot -> accidental -> time-modification -> stem -> beam -> notations -> lyric
    xml += `<note dynamics="${dynamicsPct}">${isChord ? '<chord/>' : ''}`
      + `<pitch><step>${spelled.step}</step>${alterXml}<octave>${spelled.octave}</octave></pitch>`
      + `<duration>${spec.duration}</duration>`
      + tieTags
      + `<voice>${voiceNumber}</voice>`
      + typeAndDots
      + accidentalTag
      + timeModTag
      + stemTag
      + (isChord ? '' : beamTags)
      + notationsTag
      + (isChord ? '' : lyricsXml)
      + '</note>'
  }
  return xml
}

function octaveShiftXml(action: 'start' | 'stop', shift?: OctaveShift): string {
  if (action === 'stop') {
    return '<direction><direction-type><octave-shift type="stop" size="8" number="1"/></direction-type><staff>1</staff></direction>'
  }
  if (shift === 1) {
    return '<direction placement="above"><direction-type><octave-shift type="down" size="8" number="1"/></direction-type><staff>1</staff></direction>'
  }
  if (shift === -1) {
    return '<direction placement="below"><direction-type><octave-shift type="up" size="8" number="1"/></direction-type><staff>1</staff></direction>'
  }
  return ''
}

function measureAttributesXml(measure: MeasureSpan, clef: StaffClef, emitClef: boolean): string {
  const parts: string[] = []
  if (measure.index === 0) {
    parts.push(`<divisions>${DIVISIONS}</divisions>`)
  }
  if (measure.keySigChanged) {
    parts.push(`<key><fifths>${measure.fifths}</fifths><mode>${measure.mode}</mode></key>`)
  }
  if (measure.timeSigChanged) {
    parts.push(`<time><beats>${measure.beats}</beats><beat-type>${measure.beatType}</beat-type></time>`)
  }
  if (emitClef) {
    const sign = clef === 'bass' ? 'F' : 'G'
    const line = clef === 'bass' ? 4 : 2
    parts.push(`<clef><sign>${sign}</sign><line>${line}</line></clef>`)
  }
  return parts.length ? `<attributes>${parts.join('')}</attributes>` : ''
}

function renderVoiceMeasure(
  voice: NormalizedVoice,
  eventCursorRef: { idx: number },
  measure: MeasureSpan,
  voiceNumber: number,
  hideRests: boolean,
  stemDirection: 'up' | 'down' | null,
  baseAlters: Record<string, number>,
  inMeasureAlters: Map<string, number>,
  emitTempos: boolean,
  emitPedals: boolean,
  emitHarmonies: boolean,
  dynamicMarking: MeasureDynamicMarking | null,
  lyricsByEvent: ReadonlyMap<NormalizedVoiceEvent, LyricToken[]>,
  crossStaff?: CrossStaffAlignmentContext,
  octaveShiftPlan?: MeasureOctaveShiftPlan,
  isMultiVoice = false,
): string {
  let cursor = measure.startUnit
  let tempoIdx = 0
  let pedalIdx = 0
  let harmonyIdx = 0
  const items: MeasureVoiceItem[] = []

  const flushTemposUpTo = (unit: number) => {
    if (!emitTempos) return
    while (tempoIdx < measure.tempoChanges.length && measure.startUnit + measure.tempoChanges[tempoIdx].offsetUnit <= unit) {
      const tempo = measure.tempoChanges[tempoIdx++]
      items.push({ kind: 'tempo', bpm: tempo.bpm, ...(tempo.visual ? { visual: tempo.visual } : {}) })
    }
  }

  const flushPedalsUpTo = (unit: number) => {
    if (!emitPedals) return
    while (pedalIdx < measure.pedalEvents.length && measure.startUnit + measure.pedalEvents[pedalIdx].offsetUnit <= unit) {
      const pedal = measure.pedalEvents[pedalIdx++]
      items.push({ kind: 'pedal', pedalType: pedal.type })
    }
  }

  const flushHarmoniesForSlice = (sliceStartOffset: number, sliceEndOffset: number) => {
    if (!emitHarmonies) return
    while (harmonyIdx < measure.harmonies.length && measure.harmonies[harmonyIdx].offsetUnit < sliceEndOffset) {
      const h = measure.harmonies[harmonyIdx++]
      const forwardOffset = h.offsetUnit > sliceStartOffset ? h.offsetUnit - sliceStartOffset : undefined
      items.push({ kind: 'harmony', offsetUnit: h.offsetUnit, event: h.event, forwardOffset })
    }
  }

  flushTemposUpTo(measure.startUnit)
  if (dynamicMarking) {
    items.push({ kind: 'dynamic', marking: dynamicMarking })
  }
  flushPedalsUpTo(measure.startUnit)

  const events = voice.events
  while (eventCursorRef.idx < events.length && events[eventCursorRef.idx].endUnit <= measure.startUnit) {
    eventCursorRef.idx += 1
  }

  let idx = eventCursorRef.idx
  while (idx < events.length && events[idx].startUnit < measure.endUnit) {
    const event = events[idx]
    const sliceStart = Math.max(measure.startUnit, event.startUnit)
    const sliceEnd = Math.min(measure.endUnit, event.endUnit)

    if (sliceStart > cursor) {
      const restSpecs = decomposeRestSegment(cursor - measure.startUnit, sliceStart - cursor, measure.beats, measure.beatType)
      for (const spec of restSpecs) {
        flushTemposUpTo(cursor)
        flushPedalsUpTo(cursor)
        const localOffset = cursor - measure.startUnit
        flushHarmoniesForSlice(localOffset, localOffset + spec.duration)
        items.push({ kind: 'rest', offsetUnit: localOffset, spec, fullMeasure: false })
        cursor += spec.duration
      }
    }

    if (sliceEnd > sliceStart) {
      const noteSpecs = decomposeNoteSegment(
        sliceStart - measure.startUnit,
        sliceEnd - sliceStart,
        measure.beats,
        measure.beatType,
        crossStaff,
      )
      const tiedFromPrevious = event.startUnit < measure.startUnit
      const tiedToNext = event.endUnit > measure.endUnit
      const eventOpenShift = !isMultiVoice ? (octaveShiftPlan?.eventOpenShift.get(event.startUnit) ?? 0) : 0
      const eventCloseShift = !isMultiVoice ? Boolean(octaveShiftPlan?.eventCloseShift.has(event.startUnit)) : false

      for (let s = 0; s < noteSpecs.length; s += 1) {
        const spec = noteSpecs[s]
        flushTemposUpTo(cursor)
        flushPedalsUpTo(cursor)
        const localOffset = cursor - measure.startUnit
        flushHarmoniesForSlice(localOffset, localOffset + spec.duration)
        const tieStop = tiedFromPrevious || s > 0
        const tieStart = tiedToNext || s < noteSpecs.length - 1
        items.push({
          kind: 'chord',
          offsetUnit: localOffset,
          spec,
          pitches: event.pitches,
          velocity: event.velocity,
          tieStart,
          tieStop,
          beams: [],
          arpeggiate: !tiedFromPrevious && s === 0 ? event.arpeggiate : undefined,
          graceNotes: !tiedFromPrevious && s === 0 ? event.graceNotes : undefined,
          lyrics: !tiedFromPrevious && s === 0 ? lyricsByEvent.get(event) : undefined,
          accent: !tiedFromPrevious && s === 0 ? event.accent : undefined,
          staccato: !tiedFromPrevious && !tiedToNext && noteSpecs.length === 1 ? event.staccato : undefined,
          slurStart: !tiedFromPrevious && s === 0 ? event.slurStart : undefined,
          slurStop: !tiedToNext && s === noteSpecs.length - 1 ? event.slurStop : undefined,
          octaveOpenShift: s === 0 && eventOpenShift !== 0 ? eventOpenShift : undefined,
          octaveCloseShift: s === noteSpecs.length - 1 && eventCloseShift ? true : undefined,
        })
        cursor += spec.duration
      }
    }

    if (event.endUnit <= measure.endUnit) {
      idx += 1
      eventCursorRef.idx = idx
    } else {
      // Continues into the next measure; keep eventCursorRef at idx
      break
    }
  }

  if (cursor < measure.endUnit) {
    const isEmptyMeasure = cursor === measure.startUnit && voiceNumber === 1
    if (isEmptyMeasure) {
      flushTemposUpTo(measure.startUnit)
      flushPedalsUpTo(measure.startUnit)
      flushHarmoniesForSlice(0, measure.durationUnits)
      items.push({
        kind: 'rest',
        offsetUnit: 0,
        spec: { duration: measure.durationUnits, type: 'whole', dots: 0 },
        fullMeasure: true,
      })
    } else {
      const restSpecs = decomposeRestSegment(cursor - measure.startUnit, measure.endUnit - cursor, measure.beats, measure.beatType)
      for (const spec of restSpecs) {
        flushTemposUpTo(cursor)
        flushPedalsUpTo(cursor)
        const localOffset = cursor - measure.startUnit
        flushHarmoniesForSlice(localOffset, localOffset + spec.duration)
        items.push({ kind: 'rest', offsetUnit: localOffset, spec, fullMeasure: false })
        cursor += spec.duration
      }
    }
  }

  flushTemposUpTo(measure.endUnit)
  flushPedalsUpTo(measure.endUnit)
  computeMeasureBeams(items, measure.beats, measure.beatType)
  computeMeasureTuplets(items)

  let xml = ''
  if (isMultiVoice && voiceNumber === 1 && octaveShiftPlan?.measureOpenShift) {
    xml += octaveShiftXml('start', octaveShiftPlan.measureOpenShift)
  }
  for (const item of items) {
    if (item.kind === 'tempo') {
      xml += tempoDirectionXml(item)
    } else if (item.kind === 'dynamic') {
      xml += dynamicXml(item.marking)
    } else if (item.kind === 'pedal') {
      xml += pedalXml(item.pedalType)
    } else if (item.kind === 'harmony') {
      xml += harmonyToMusicXml(item.event, item.forwardOffset)
    } else if (item.kind === 'rest') {
      xml += emitRestXml(item.spec, voiceNumber, hideRests, item.fullMeasure, item.tupletStart, item.tupletStop)
    } else {
      if (item.octaveOpenShift) {
        xml += octaveShiftXml('start', item.octaveOpenShift)
      }
      xml += emitChordSliceXml(
        item.pitches,
        item.velocity,
        item.spec,
        voiceNumber,
        measure.fifths,
        inMeasureAlters,
        baseAlters,
        item.tieStart,
        item.tieStop,
        stemDirection,
        item.beams,
        item.tupletStart,
        item.tupletStop,
        item.arpeggiate,
        item.graceNotes,
        item.lyrics,
        item.staccato,
        item.accent,
        item.slurStart,
        item.slurStop,
      )
      if (item.octaveCloseShift) {
        xml += octaveShiftXml('stop')
      }
    }
  }
  return xml
}

export function buildMusicXmlFromVoicePlans(
  model: SheetSourceModel,
  plans: readonly SheetVoicePlan[],
): string {
  if (!plans.length) throw new SheetMusicError('sheetMusic.errors.noVoices', 'noVoices')

  const ppq = model.ppq || 480
  const normalizedVoices: NormalizedVoice[] = plans
    .map(plan => ({ plan, events: normalizeVoiceEvents(plan.events, ppq) }))
    .filter(v => v.events.length > 0)

  if (!normalizedVoices.length) throw new SheetMusicError('sheetMusic.errors.noVoices', 'noVoices')

  const maxEndUnit = Math.max(...normalizedVoices.flatMap(v => v.events.map(e => e.endUnit)))
  const measures = buildMeasures(model, maxEndUnit)
  const measureDynamics = computeMeasureDynamics(measures, normalizedVoices)
  attachPedalEventsToMeasures(measures, extractPedalEvents(plans, ppq, maxEndUnit))
  attachHarmoniesToMeasures(measures, model.harmonies, ppq)

  const staffGroups = new Map<number, NormalizedVoice[]>()
  for (const voice of normalizedVoices) {
    const group = staffGroups.get(voice.plan.staff)
    if (group) group.push(voice)
    else staffGroups.set(voice.plan.staff, [voice])
  }

  for (const group of staffGroups.values()) {
    group.sort((a, b) => a.plan.id - b.plan.id)
    if (group[0]) assignVoiceSlurs(group[0].events)
  }

  const staffs = [...staffGroups.keys()].sort((a, b) => a - b)
  const lyricsByEvent = matchLyricsToVoiceEvents(model, normalizedVoices, staffs[0], ppq)

  // Precompute per-staff onset stats per measure for cross-staff alignment ties
  interface StaffMeasureOnsets {
    beatOnsets: Set<number>
    hasSubBeat: boolean
  }
  const staffMeasureOnsets = new Map<number, StaffMeasureOnsets[]>()
  if (staffs.length >= 2) {
    for (const staff of staffs) {
      const perMeasure: StaffMeasureOnsets[] = measures.map(() => ({
        beatOnsets: new Set<number>(),
        hasSubBeat: false,
      }))
      const staffVoices = staffGroups.get(staff) ?? []
      for (const voice of staffVoices) {
        let mIdx = 0
        for (const event of voice.events) {
          while (mIdx < measures.length - 1 && measures[mIdx].endUnit <= event.startUnit) {
            mIdx += 1
          }
          const measure = measures[mIdx]
          if (event.startUnit < measure.startUnit || event.startUnit >= measure.endUnit) continue
          const offset = event.startUnit - measure.startUnit
          const duration = Math.min(measure.endUnit, event.endUnit) - event.startUnit
          const beatUnit = metricBeatUnit(measure.beats, measure.beatType)
          const bucket = perMeasure[mIdx]
          if (offset > 0 && offset % beatUnit === 0) {
            bucket.beatOnsets.add(offset)
          }
          if (offset % beatUnit !== 0 || duration < beatUnit) {
            bucket.hasSubBeat = true
          }
        }
      }
      staffMeasureOnsets.set(staff, perMeasure)
    }
  }

  const getCrossStaffContext = (staff: number, measureIdx: number): CrossStaffAlignmentContext | undefined => {
    if (staffs.length < 2) return undefined
    const beatOnsetSet = new Set<number>()
    let otherHasSubBeat = false
    for (const otherStaff of staffs) {
      if (otherStaff === staff) continue
      const bucket = staffMeasureOnsets.get(otherStaff)?.[measureIdx]
      if (!bucket) continue
      for (const b of bucket.beatOnsets) beatOnsetSet.add(b)
      if (bucket.hasSubBeat) otherHasSubBeat = true
    }
    if (!beatOnsetSet.size) return undefined
    return {
      beatOnsets: [...beatOnsetSet].sort((a, b) => a - b),
      otherHasSubBeat,
    }
  }
  const partListItems = staffs.map(staff => `<score-part id="P${staff}"><part-name></part-name></score-part>`).join('')
  const partList = staffs.length >= 2
    ? `<part-group type="start" number="1"><group-symbol>brace</group-symbol><group-barline>yes</group-barline></part-group>${partListItems}<part-group type="stop" number="1"/>`
    : partListItems

  const partsXml = staffs.map((staff, staffIdx) => {
    const voices = (staffGroups.get(staff) ?? []).sort((a, b) => a.plan.id - b.plan.id)
    const homeClef: StaffClef = voices[0]?.plan.clef ?? (staff === 2 ? 'bass' : 'treble')
    const clefOctavePlan = planStaffClefsAndOctaveShifts(
      measures,
      voices.map(v => v.events),
      homeClef,
      spellPitch,
    )
    const cursors = voices.map(() => ({ idx: 0 }))
    const measureChunks: string[] = []

    for (let m = 0; m < measures.length; m += 1) {
      const measure = measures[m]
      const baseAlters = keyAlterMap(measure.fifths)
      const inMeasureAlters = new Map<string, number>()

      const activeIndices: number[] = []
      for (let v = 0; v < voices.length; v += 1) {
        const events = voices[v].events
        let i = cursors[v].idx
        while (i < events.length && events[i].endUnit <= measure.startUnit) i += 1
        cursors[v].idx = i
        if (i < events.length && events[i].startUnit < measure.endUnit) {
          activeIndices.push(v)
        }
      }

      const currentClef = clefOctavePlan.measureClefs[m]
      const emitClef = m === 0 || currentClef !== clefOctavePlan.measureClefs[m - 1]
      const octaveShiftPlan = clefOctavePlan.measureShifts[m]
      const attrsXml = measureAttributesXml(measure, currentClef, emitClef)
      let body = attrsXml

      if (!activeIndices.length) {
        if (staffIdx === 0) {
          for (const tempo of measure.tempoChanges) {
            body += tempoDirectionXml(tempo)
          }
          const dyn = measureDynamics.get(m)
          if (dyn) body += dynamicXml(dyn)
          for (const h of measure.harmonies) {
            body += harmonyToMusicXml(h.event, h.offsetUnit > 0 ? h.offsetUnit : undefined)
          }
        }
        const emitPedalsHere = staffIdx === staffs.length - 1
        if (emitPedalsHere) {
          for (const p of measure.pedalEvents) {
            if (p.offsetUnit < measure.durationUnits) body += pedalXml(p.type)
          }
        }
        body += emitRestXml({ duration: measure.durationUnits, type: 'whole', dots: 0 }, 1, false, true)
        if (emitPedalsHere) {
          for (const p of measure.pedalEvents) {
            if (p.offsetUnit >= measure.durationUnits) body += pedalXml(p.type)
          }
        }
      } else {
        const multiVoice = activeIndices.length > 1
        for (let r = 0; r < activeIndices.length; r += 1) {
          const voiceIdx = activeIndices[r]
          const voiceNumber = r + 1
          if (r > 0) {
            body += `<backup><duration>${measure.durationUnits}</duration></backup>`
          }
          const stemDir = multiVoice ? (r === 0 ? 'up' : 'down') : null
          body += renderVoiceMeasure(
            voices[voiceIdx],
            cursors[voiceIdx],
            measure,
            voiceNumber,
            r > 0,
            stemDir,
            baseAlters,
            inMeasureAlters,
            staffIdx === 0 && r === 0,
            staffIdx === staffs.length - 1 && r === 0,
            staffIdx === 0 && r === 0,
            staffIdx === 0 && r === 0 ? (measureDynamics.get(m) ?? null) : null,
            lyricsByEvent,
            getCrossStaffContext(staff, m),
            r === 0 ? octaveShiftPlan : undefined,
            multiVoice,
          )
        }
        if (multiVoice && octaveShiftPlan.measureCloseShift) {
          body += octaveShiftXml('stop')
        }
      }

      if (m === measures.length - 1) {
        body += '<barline location="right"><bar-style>light-heavy</bar-style></barline>'
      } else if (measures[m + 1].fifths !== measure.fifths) {
        body += '<barline location="right"><bar-style>light-light</bar-style></barline>'
      }
      measureChunks.push(`<measure number="${measure.number}">${body}</measure>`)
    }

    return `<part id="P${staff}">${measureChunks.join('')}</part>`
  }).join('')

  const titleXml = model.name
    ? `<work><work-title>${escapeXml(model.name)}</work-title></work>`
    : ''

  return `<?xml version="1.0" encoding="UTF-8"?>\n`
    + `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n`
    + `<score-partwise version="4.0">${titleXml}<part-list>${partList}</part-list>${partsXml}</score-partwise>`
}
