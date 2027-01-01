import { Chord, Note } from '@tonaljs/tonal'
import { stripIllegalXmlChars } from './xmlSanitize'
import type { SheetHarmonyEvent, SheetKeySignatureEvent, SheetNoteEvent, SheetSourceTrack, SheetTimeSignatureEvent } from './sheetTypes'

const FIFTHS_BY_KEY: Record<string, number> = {
  C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7,
  F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7,
  a: 0, e: 1, b: 2, 'f#': 3, 'c#': 4, 'g#': 5, 'd#': 6, 'a#': 7,
  d: -1, g: -2, c: -3, f: -4, bb: -5, eb: -6, ab: -7,
}

const NOTE_NAMES_BY_KEY_MAJOR: Record<number, readonly string[]> = {
  [-7]: ['Dbb', 'Db', 'Ebb', 'Eb', 'Fb', 'F', 'Gb', 'Abb', 'Ab', 'Bbb', 'Bb', 'Cb'],
  [-6]: ['C', 'Db', 'Ebb', 'Eb', 'Fb', 'F', 'Gb', 'Abb', 'Ab', 'Bbb', 'Bb', 'Cb'],
  [-5]: ['C', 'Db', 'Ebb', 'Eb', 'Fb', 'F', 'Gb', 'G', 'Ab', 'Bbb', 'Bb', 'Cb'],
  [-4]: ['C', 'Db', 'D', 'Eb', 'Fb', 'F', 'Gb', 'G', 'Ab', 'Bbb', 'Bb', 'Cb'],
  [-3]: ['C', 'Db', 'D', 'Eb', 'Fb', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'Cb'],
  [-2]: ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'Cb'],
  [-1]: ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'],
  [0]: ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'],
  [1]: ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'],
  [2]: ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'],
  [3]: ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'],
  [4]: ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'],
  [5]: ['C', 'C#', 'D', 'D#', 'E', 'E#', 'F#', 'G', 'G#', 'A', 'A#', 'B'],
  [6]: ['B#', 'C#', 'D', 'D#', 'E', 'E#', 'F#', 'G', 'G#', 'A', 'A#', 'B'],
  [7]: ['B#', 'C#', 'D', 'D#', 'E', 'E#', 'F#', 'Fx', 'G#', 'A', 'A#', 'B'],
}

const NOTE_NAMES_BY_KEY_MINOR: Record<number, readonly string[]> = {
  [-7]: ['C', 'Db', 'D', 'Eb', 'Fb', 'F', 'Gb', 'G', 'Ab', 'Bbb', 'Bb', 'Cb'],
  [-6]: ['C', 'Db', 'D', 'Eb', 'Fb', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'Cb'],
  [-5]: ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'Cb'],
  [-4]: ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'],
  [-3]: ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'],
  [-2]: ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'],
  [-1]: ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'],
  [0]: ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'],
  [1]: ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'],
  [2]: ['C', 'C#', 'D', 'D#', 'E', 'E#', 'F#', 'G', 'G#', 'A', 'A#', 'B'],
  [3]: ['B#', 'C#', 'D', 'D#', 'E', 'E#', 'F#', 'G', 'G#', 'A', 'A#', 'B'],
  [4]: ['B#', 'C#', 'D', 'D#', 'E', 'E#', 'F#', 'Fx', 'G#', 'A', 'A#', 'B'],
  [5]: ['B#', 'C#', 'Cx', 'D#', 'E', 'E#', 'F#', 'Fx', 'G#', 'A', 'A#', 'B'],
  [6]: ['B#', 'C#', 'Cx', 'D#', 'E', 'E#', 'F#', 'Fx', 'G#', 'Gx', 'A#', 'B'],
  [7]: ['B#', 'C#', 'Cx', 'D#', 'Dx', 'E#', 'F#', 'Fx', 'G#', 'Gx', 'A#', 'B'],
}

const CHORD_TRACK_NAME_RE = /(?:chord|harmony|hợp\s*âm)/i

const SUFFIX_TO_KIND: Record<string, { kind: string; kindText: string }> = {
  '': { kind: 'major', kindText: '' },
  M: { kind: 'major', kindText: '' },
  m: { kind: 'minor', kindText: 'm' },
  '7': { kind: 'dominant', kindText: '7' },
  maj7: { kind: 'major-seventh', kindText: 'maj7' },
  M7: { kind: 'major-seventh', kindText: 'maj7' },
  m7: { kind: 'minor-seventh', kindText: 'm7' },
  dim: { kind: 'diminished', kindText: 'dim' },
  dim7: { kind: 'diminished-seventh', kindText: 'dim7' },
  m7b5: { kind: 'half-diminished', kindText: 'm7b5' },
  aug: { kind: 'augmented', kindText: 'aug' },
  sus2: { kind: 'suspended-second', kindText: 'sus2' },
  sus4: { kind: 'suspended-fourth', kindText: 'sus4' },
  '6': { kind: 'major-sixth', kindText: '6' },
  m6: { kind: 'minor-sixth', kindText: 'm6' },
  '9': { kind: 'dominant-ninth', kindText: '9' },
  maj9: { kind: 'major-ninth', kindText: 'maj9' },
  M9: { kind: 'major-ninth', kindText: 'maj9' },
  m9: { kind: 'minor-ninth', kindText: 'm9' },
  add9: { kind: 'major', kindText: 'add9' },
  Madd9: { kind: 'major', kindText: 'add9' },
  madd9: { kind: 'minor', kindText: 'madd9' },
  '5': { kind: 'power', kindText: '5' },
}

function escapeXml(text: string): string {
  return stripIllegalXmlChars(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function getPitchClass(midi: number): number {
  return ((midi % 12) + 12) % 12
}

function pitchClassName(midi: number, fifths: number, mode: 'major' | 'minor'): string {
  const chroma = getPitchClass(midi)
  const dict = mode === 'major' ? NOTE_NAMES_BY_KEY_MAJOR : NOTE_NAMES_BY_KEY_MINOR
  return dict[fifths]?.[chroma] ?? Note.fromMidiSharps(midi).replace(/\d/g, '')
}

function keyToFifths(key: string | number): number {
  if (typeof key === 'number' && Number.isFinite(key)) {
    return Math.max(-7, Math.min(7, Math.round(key)))
  }
  const normalized = String(key).trim().replace(/♭/g, 'b').replace(/♯/g, '#')
  return FIFTHS_BY_KEY[normalized] ?? 0
}

function activeKeyAt(
  tick: number,
  keySignatures: readonly SheetKeySignatureEvent[],
): { fifths: number; mode: 'major' | 'minor' } {
  let fifths = 0
  let mode: 'major' | 'minor' = 'major'
  for (const ks of keySignatures) {
    if (ks.tick > tick) break
    fifths = keyToFifths(ks.key)
    mode = ks.scale?.toLowerCase().startsWith('minor') ? 'minor' : 'major'
  }
  return { fifths, mode }
}

function clusterNotes(notes: readonly SheetNoteEvent[], onsetTolerance: number): SheetNoteEvent[][] {
  const sorted = [...notes].sort((a, b) => a.startTick - b.startTick || b.endTick - a.endTick || a.pitch - b.pitch)
  const clusters: SheetNoteEvent[][] = []
  for (const note of sorted) {
    const last = clusters[clusters.length - 1]
    const lastStart = last?.[0]?.startTick
    if (last && lastStart != null && Math.abs(note.startTick - lastStart) <= onsetTolerance) {
      last.push(note)
    } else {
      clusters.push([note])
    }
  }
  return clusters
}

function parseAlter(alterStr: string | undefined): number {
  if (!alterStr) return 0
  if (alterStr === 'bb') return -2
  if (alterStr === 'b') return -1
  if (alterStr === '#') return 1
  if (alterStr === '##' || alterStr === 'x') return 2
  return 0
}

function formatAlter(alter: number): string {
  if (alter === -2) return 'bb'
  if (alter === -1) return 'b'
  if (alter === 1) return '#'
  if (alter === 2) return '##'
  return ''
}

function parseChordSymbol(rawSymbol: string, tick: number): SheetHarmonyEvent | null {
  const [mainPart, bassPart] = rawSymbol.split('/')
  const rootMatch = mainPart.match(/^([A-G])(bb|b|##|x|#)?(.*)$/)
  if (!rootMatch) return null

  const rootStep = rootMatch[1]
  const rootAlter = parseAlter(rootMatch[2])
  const suffix = rootMatch[3] ?? ''
  const mapped = SUFFIX_TO_KIND[suffix] ?? {
    kind: 'other',
    kindText: suffix.replace(/^M(?=[0-9]|add)/, 'maj'),
  }

  let bassStep: string | undefined
  let bassAlter: number | undefined
  if (bassPart) {
    const bassMatch = bassPart.match(/^([A-G])(bb|b|##|x|#)?$/)
    if (bassMatch) {
      const candidateStep = bassMatch[1]
      const candidateAlter = parseAlter(bassMatch[2])
      if (candidateStep !== rootStep || candidateAlter !== rootAlter) {
        bassStep = candidateStep
        bassAlter = candidateAlter
      }
    }
  }

  const bassStr = bassStep ? `/${bassStep}${formatAlter(bassAlter ?? 0)}` : ''
  const symbol = `${rootStep}${formatAlter(rootAlter)}${mapped.kindText}${bassStr}`
  return {
    tick,
    symbol,
    rootStep,
    rootAlter,
    kind: mapped.kind,
    kindText: mapped.kindText,
    ...(bassStep ? { bassStep, bassAlter } : {}),
  }
}

export function isChordTrack(
  track: SheetSourceTrack,
  allNonEmptyTracks: readonly SheetSourceTrack[],
  ppq: number,
): boolean {
  if (allNonEmptyTracks.length < 2 || track.notes.length < 2 || track.channel === 9) {
    return false
  }

  // Rule A: explicit track name match
  if (CHORD_TRACK_NAME_RE.test(track.name)) {
    return true
  }

  // Rule B: MuseScore unnamed block-chord playback heuristic
  if (allNonEmptyTracks.length < 3) {
    return false
  }

  const safePpq = Math.max(1, ppq)
  const onsetTolerance = Math.max(1, Math.round(safePpq / 96))
  const clusters = clusterNotes(track.notes, onsetTolerance)
  if (clusters.length < 2) return false

  let maxTrackClusters = 0
  for (const other of allNonEmptyTracks) {
    const count = clusterNotes(other.notes, onsetTolerance).length
    if (count > maxTrackClusters) maxTrackClusters = count
  }
  if (clusters.length > maxTrackClusters * 0.70) return false

  let blockChordCount = 0
  let uniformVelCount = 0
  let nonOverlapCount = 0
  let prevMaxEnd = -Infinity
  let totalDuration = 0
  let minPitch = Infinity
  let maxPitch = -Infinity
  const velocities = new Set<number>()

  for (const note of track.notes) {
    velocities.add(note.velocity)
    if (note.pitch < minPitch) minPitch = note.pitch
    if (note.pitch > maxPitch) maxPitch = note.pitch
  }
  if (velocities.size > 8) return false
  if (maxPitch - minPitch > 42) return false

  for (let ci = 0; ci < clusters.length; ci += 1) {
    const cluster = clusters[ci]
    let minEnd = Infinity
    let maxEnd = -Infinity
    const firstVel = cluster[0].velocity
    let uniformVel = true
    for (const note of cluster) {
      if (note.endTick < minEnd) minEnd = note.endTick
      if (note.endTick > maxEnd) maxEnd = note.endTick
      if (note.velocity !== firstVel) uniformVel = false
    }
    if (cluster.length >= 3 && maxEnd - minEnd <= onsetTolerance) {
      blockChordCount += 1
    }
    if (uniformVel) uniformVelCount += 1
    if (ci > 0 && cluster[0].startTick >= prevMaxEnd - onsetTolerance) {
      nonOverlapCount += 1
    }
    prevMaxEnd = maxEnd
    totalDuration += Math.max(0, maxEnd - cluster[0].startTick)
  }

  if (uniformVelCount / clusters.length < 0.95) return false
  if (blockChordCount / clusters.length < 0.85) return false
  if (nonOverlapCount / Math.max(1, clusters.length - 1) < 0.90) return false
  const avgDuration = totalDuration / clusters.length
  return avgDuration >= safePpq * 1.0
}

export function detectChordTrackHarmonies(
  track: SheetSourceTrack,
  keySignatures: readonly SheetKeySignatureEvent[],
  ppq: number,
): SheetHarmonyEvent[] {
  const safePpq = Math.max(1, ppq)
  const onsetTolerance = Math.max(1, Math.round(safePpq / 96))
  const clusters = clusterNotes(track.notes, onsetTolerance)
  const byTick = new Map<number, SheetHarmonyEvent>()

  for (const cluster of clusters) {
    const startTick = cluster[0].startTick
    const midiNotes = cluster.map(n => n.pitch)
    const { fifths, mode } = activeKeyAt(startTick, keySignatures)

    const seenPcs = new Set<number>()
    const noteNames = [...midiNotes]
      .sort((a, b) => a - b)
      .reduce<string[]>((acc, midi) => {
        const pc = getPitchClass(midi)
        if (seenPcs.has(pc)) return acc
        seenPcs.add(pc)
        acc.push(pitchClassName(midi, fifths, mode))
        return acc
      }, [])

    if (noteNames.length < 2) continue
    const candidates = Chord.detect(noteNames)
    if (!candidates.length) continue

    const bassPc = getPitchClass(Math.min(...midiNotes))
    const majorTonic = getPitchClass(fifths * 7)
    const tonic = mode === 'major' ? majorTonic : getPitchClass(majorTonic + 9)
    const intervals = mode === 'major' ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10]
    const scale = new Set(intervals.map(i => getPitchClass(tonic + i)))

    const scored = candidates.map((name, index) => {
      const chordInfo = Chord.get(name)
      const rootChroma = chordInfo.tonic ? Note.chroma(chordInfo.tonic) : -1
      let score = 0
      if (rootChroma === bassPc) score += 2.5
      if (rootChroma >= 0) {
        if (scale.has(rootChroma)) score += 1.5
        if (rootChroma === tonic) score += 1
        if (rootChroma === getPitchClass(tonic + 7)) score += 0.6
      }
      const [symbol] = name.split('/')
      const suffix = symbol.replace(/^[A-G](?:bb|b|##|x|#)?/, '')
      const alteredTones = symbol.match(/(?:#|b)(?:5|9|11|13)/g)?.length ?? 0
      const complexityPenalty = alteredTones * 4 + (name.includes('/') ? 0.5 : 0)
      const simpleBonus = ['', 'M', 'm', '7', 'm7', 'maj7', 'M7'].includes(suffix) ? 0.8 : 0
      return { name, score: score + simpleBonus - complexityPenalty - index * 0.1 }
    })

    scored.sort((a, b) => b.score - a.score)
    const parsed = parseChordSymbol(scored[0].name, startTick)
    if (parsed) {
      byTick.set(startTick, parsed)
    }
  }

  return [...byTick.values()].sort((a, b) => a.tick - b.tick)
}

const KRUMHANSL_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88] as const
const KRUMHANSL_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17] as const

const FIFTHS_FROM_MAJOR_PC = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5] as const
const FIFTHS_FROM_MINOR_PC = [-3, 4, -1, 6, 1, -4, 3, -2, 5, 0, -5, 2] as const

function pearsonCorrelation(x: readonly number[], y: readonly number[]): number {
  let sx = 0
  let sy = 0
  for (let i = 0; i < 12; i += 1) {
    sx += x[i]
    sy += y[i]
  }
  const mx = sx / 12
  const my = sy / 12
  let num = 0
  let dx2 = 0
  let dy2 = 0
  for (let i = 0; i < 12; i += 1) {
    const dx = x[i] - mx
    const dy = y[i] - my
    num += dx * dy
    dx2 += dx * dx
    dy2 += dy * dy
  }
  const denom = Math.sqrt(dx2 * dy2)
  return denom > 0 ? num / denom : 0
}

function estimateGlobalKey(notes: readonly SheetNoteEvent[]): { fifths: number; mode: 'major' | 'minor' } {
  const chroma = new Array<number>(12).fill(0)
  for (const note of notes) {
    const dur = Math.max(1, note.endTick - note.startTick)
    const bassBoost = note.pitch < 60 ? 1.3 : 1.0
    chroma[getPitchClass(note.pitch)] += dur * bassBoost * (note.velocity / 127)
  }
  let bestScore = -Infinity
  let bestFifths = 0
  let bestMode: 'major' | 'minor' = 'major'
  for (let root = 0; root < 12; root += 1) {
    const rotated = Array.from({ length: 12 }, (_, i) => chroma[(root + i) % 12])
    const maj = pearsonCorrelation(rotated, KRUMHANSL_MAJOR)
    if (maj > bestScore) {
      bestScore = maj
      bestFifths = FIFTHS_FROM_MAJOR_PC[root]
      bestMode = 'major'
    }
    const min = pearsonCorrelation(rotated, KRUMHANSL_MINOR)
    if (min > bestScore) {
      bestScore = min
      bestFifths = FIFTHS_FROM_MINOR_PC[root]
      bestMode = 'minor'
    }
  }
  return { fifths: bestFifths, mode: bestMode }
}

interface ChordTemplate {
  suffix: string
  kind: string
  kindText: string
  intervals: readonly number[]
  weights: readonly number[]
  isExtended: boolean
  isDiminished: boolean
}

const LEAD_SHEET_TEMPLATES: readonly ChordTemplate[] = [
  { suffix: '', kind: 'major', kindText: '', intervals: [0, 4, 7], weights: [1.3, 1.0, 0.85], isExtended: false, isDiminished: false },
  { suffix: 'm', kind: 'minor', kindText: 'm', intervals: [0, 3, 7], weights: [1.3, 1.0, 0.85], isExtended: false, isDiminished: false },
  { suffix: '7', kind: 'dominant', kindText: '7', intervals: [0, 4, 7, 10], weights: [1.25, 0.95, 0.7, 0.9], isExtended: true, isDiminished: false },
  { suffix: 'm7', kind: 'minor-seventh', kindText: 'm7', intervals: [0, 3, 7, 10], weights: [1.25, 0.95, 0.7, 0.85], isExtended: true, isDiminished: false },
  { suffix: 'maj7', kind: 'major-seventh', kindText: 'maj7', intervals: [0, 4, 7, 11], weights: [1.25, 0.95, 0.7, 0.85], isExtended: true, isDiminished: false },
  { suffix: 'sus4', kind: 'suspended-fourth', kindText: 'sus4', intervals: [0, 5, 7], weights: [1.2, 0.9, 0.8], isExtended: true, isDiminished: false },
  { suffix: 'dim', kind: 'diminished', kindText: 'dim', intervals: [0, 3, 6], weights: [1.2, 0.95, 0.9], isExtended: false, isDiminished: true },
  { suffix: 'm7b5', kind: 'half-diminished', kindText: 'm7b5', intervals: [0, 3, 6, 10], weights: [1.2, 0.9, 0.85, 0.85], isExtended: true, isDiminished: true },
]

interface ScoredChordCandidate {
  rootPc: number
  template: ChordTemplate
  bassPc: number | null
  score: number
  signature: string
  event: SheetHarmonyEvent
}

function buildKeyScale(fifths: number, mode: 'major' | 'minor'): { tonic: number; scale: Set<number> } {
  const majorTonic = getPitchClass(fifths * 7)
  const tonic = mode === 'major' ? majorTonic : getPitchClass(majorTonic + 9)
  const intervals = mode === 'major' ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10]
  return { tonic, scale: new Set(intervals.map(i => getPitchClass(tonic + i))) }
}

function scoreHarmonyWindow(
  notes: readonly SheetNoteEvent[],
  wStart: number,
  wEnd: number,
  ppq: number,
  beatTicks: number,
  fifths: number,
  mode: 'major' | 'minor',
  prevSignature: string | null,
): ScoredChordCandidate | null {
  const chroma = new Array<number>(12).fill(0)
  const bassWeights = new Array<number>(12).fill(0)
  const distinctPcs = new Set<number>()
  let totalWeight = 0
  let totalBassWeight = 0
  let strongBassWeight = 0
  let strongBassPc = -1

  for (const note of notes) {
    if (note.endTick <= wStart || note.startTick >= wEnd) continue
    const ovStart = Math.max(note.startTick, wStart)
    const ovEnd = Math.min(note.endTick, wEnd)
    const overlap = ovEnd - ovStart
    if (overlap <= 0) continue

    const pc = getPitchClass(note.pitch)
    distinctPcs.add(pc)
    const registerWeight = note.pitch < 60 ? 1.6 : note.pitch < 72 ? 1.1 : 0.75
    const distFromWinStart = Math.max(0, note.startTick - wStart)
    const beatOffset = beatTicks > 0 ? (distFromWinStart % beatTicks) / beatTicks : 0
    const metricWeight = distFromWinStart <= ppq * 0.15 || beatOffset <= 0.15 || beatOffset >= 0.85 ? 1.4 : 0.85
    const velWeight = 0.45 + 0.55 * (Math.max(1, note.velocity) / 127)
    const w = overlap * registerWeight * metricWeight * velWeight

    chroma[pc] += w
    totalWeight += w

    if (note.pitch < 64) {
      const pitchLowBoost = note.pitch < 48 ? 1.6 : note.pitch < 60 ? 1.25 : 0.65
      const bw = overlap * pitchLowBoost * metricWeight * velWeight
      bassWeights[pc] += bw
      totalBassWeight += bw
      if (note.pitch < 60 && bw > strongBassWeight) {
        strongBassWeight = bw
        strongBassPc = pc
      }
    }
  }

  if (totalWeight <= 0 || distinctPcs.size < 2) return null

  const normalized = chroma.map(v => v / totalWeight)
  const { tonic, scale } = buildKeyScale(fifths, mode)
  const dominantPc = getPitchClass(tonic + 7)
  const bassRootPc = strongBassPc >= 0 ? strongBassPc : bassWeights.indexOf(Math.max(...bassWeights))
  const hasBass = totalBassWeight > 0 && bassRootPc >= 0

  let best: ScoredChordCandidate | null = null

  for (let rootPc = 0; rootPc < 12; rootPc += 1) {
    for (const template of LEAD_SHEET_TEMPLATES) {
      const chordPcs = template.intervals.map(i => getPitchClass(rootPc + i))
      const chordSet = new Set(chordPcs)

      // Require the root and at least one other chord tone to have meaningful support
      if (normalized[rootPc] < 0.08) continue
      const presentCount = chordPcs.filter(pc => normalized[pc] >= 0.06).length
      if (presentCount < 2) continue

      let coverage = 0
      let maxCoverage = 0
      for (let i = 0; i < chordPcs.length; i += 1) {
        const w = template.weights[i]
        coverage += normalized[chordPcs[i]] * w
        maxCoverage += w * 0.45
      }
      let nonChord = 0
      for (let pc = 0; pc < 12; pc += 1) {
        if (!chordSet.has(pc)) nonChord += normalized[pc]
      }

      let score = (coverage / Math.max(0.5, maxCoverage)) * 2.2 - nonChord * 1.45

      // Extension parsimony: only pick 7th/sus4 when the extension tone carries real weight
      if (template.isExtended) {
        const extPc = chordPcs[template.intervals.length - 1]
        if (normalized[extPc] < 0.12) continue
        score -= 0.18
      } else if (template.isDiminished) {
        score -= 0.25
      }

      // Diatonic key prior
      const allDiatonic = chordPcs.every(pc => scale.has(pc))
      if (allDiatonic) score += 0.42
      else if (scale.has(rootPc)) score += 0.14
      else score -= 0.18
      if (rootPc === tonic && (template.suffix === '' || template.suffix === 'm')) score += 0.14
      if (rootPc === dominantPc && (template.suffix === '' || template.suffix === '7')) score += 0.08

      // Bass root / inversion bonus
      if (hasBass) {
        if (bassRootPc === rootPc) score += 0.72
        else if (bassRootPc === chordPcs[1] || bassRootPc === chordPcs[2]) score += 0.18
        else score -= 0.25
      }

      // Mild continuity bonus
      const rootName = pitchClassName(rootPc, fifths, mode)
      const sig = `${rootPc}:${template.suffix}`
      if (prevSignature && prevSignature === sig) score += 0.12

      if (!best || score > best.score) {
        let bassPc: number | null = null
        if (
          strongBassPc >= 0
          && strongBassPc !== rootPc
          && strongBassWeight / Math.max(1e-6, totalBassWeight) >= 0.45
          && (strongBassPc === chordPcs[1] || strongBassPc === chordPcs[2])
        ) {
          bassPc = strongBassPc
        }
        const bassSuffix = bassPc !== null ? `/${pitchClassName(bassPc, fifths, mode)}` : ''
        const event = parseChordSymbol(`${rootName}${template.suffix}${bassSuffix}`, wStart)
        if (event) {
          best = {
            rootPc,
            template,
            bassPc,
            score,
            signature: `${rootPc}:${template.suffix}:${bassPc ?? ''}`,
            event,
          }
        }
      }
    }
  }

  return best
}

function buildMeasureWindows(
  timeSignatures: readonly SheetTimeSignatureEvent[],
  ppq: number,
  durationTick: number,
): Array<{ startTick: number; endTick: number; beatTicks: number; quarterBeats: number }> {
  const safePpq = Math.max(1, ppq)
  const sigs = timeSignatures.length
    ? [...timeSignatures].sort((a, b) => a.tick - b.tick)
    : [{ tick: 0, numerator: 4, denominator: 4 }]
  if (sigs[0].tick > 0) sigs.unshift({ tick: 0, numerator: 4, denominator: 4 })

  const windows: Array<{ startTick: number; endTick: number; beatTicks: number; quarterBeats: number }> = []
  let tick = 0
  let sigIdx = 0
  const maxEnd = Math.max(0, durationTick)

  while (tick < maxEnd) {
    while (sigIdx + 1 < sigs.length && sigs[sigIdx + 1].tick <= tick) {
      sigIdx += 1
    }
    const sig = sigs[sigIdx]
    const num = Math.max(1, sig.numerator || 4)
    const den = Math.max(1, sig.denominator || 4)
    const measureTicks = Math.max(1, Math.round(safePpq * num * (4 / den)))
    const nextSigTick = sigIdx + 1 < sigs.length ? sigs[sigIdx + 1].tick : Infinity
    const endTick = Math.min(maxEnd, nextSigTick, tick + measureTicks)
    if (endTick <= tick) break
    const beatTicks = Math.max(1, Math.round(safePpq * (4 / den)))
    const quarterBeats = (endTick - tick) / safePpq
    windows.push({ startTick: tick, endTick, beatTicks, quarterBeats })
    tick = endTick
  }

  return windows
}

export function inferHarmoniesFromNotes(
  tracks: readonly SheetSourceTrack[],
  timeSignatures: readonly SheetTimeSignatureEvent[],
  keySignatures: readonly SheetKeySignatureEvent[],
  ppq: number,
  durationTick: number,
): SheetHarmonyEvent[] {
  const notes: SheetNoteEvent[] = []
  for (const track of tracks) {
    if (track.channel === 9 || track.isChordTrack) continue
    for (const note of track.notes) notes.push(note)
  }
  if (notes.length < 3 || durationTick <= 0) return []
  const allPcs = new Set(notes.map(n => getPitchClass(n.pitch)))
  if (allPcs.size < 2) return []

  const effectiveKeys: readonly SheetKeySignatureEvent[] = keySignatures.length > 0
    ? keySignatures
    : (() => {
        const est = estimateGlobalKey(notes)
        return [{ tick: 0, key: est.fifths, scale: est.mode }]
      })()

  const windows = buildMeasureWindows(timeSignatures, ppq, durationTick)
  const rawEvents: SheetHarmonyEvent[] = []
  let lastEmittedSymbol: string | null = null
  let prevSig: string | null = null
  let noteCursor = 0
  const sortedNotes = [...notes].sort((a, b) => a.startTick - b.startTick || a.endTick - b.endTick)
  let activeNotes: SheetNoteEvent[] = []

  for (const win of windows) {
    // Advance sliding window of overlapping notes
    while (noteCursor < sortedNotes.length && sortedNotes[noteCursor].startTick < win.endTick) {
      activeNotes.push(sortedNotes[noteCursor])
      noteCursor += 1
    }
    activeNotes = activeNotes.filter(n => n.endTick > win.startTick)

    if (!activeNotes.length) {
      lastEmittedSymbol = null
      prevSig = null
      continue
    }

    const { fifths, mode } = activeKeyAt(win.startTick, effectiveKeys)
    const whole = scoreHarmonyWindow(activeNotes, win.startTick, win.endTick, ppq, win.beatTicks, fifths, mode, prevSig)

    let chosen: ScoredChordCandidate[] = []
    if (win.quarterBeats >= 3.8) {
      const midTick = Math.round((win.startTick + win.endTick) / 2)
      const h1 = scoreHarmonyWindow(activeNotes, win.startTick, midTick, ppq, win.beatTicks, fifths, mode, prevSig)
      const h2 = scoreHarmonyWindow(activeNotes, midTick, win.endTick, ppq, win.beatTicks, fifths, mode, h1?.signature ?? prevSig)
      if (h1 && h2 && h1.event.symbol !== h2.event.symbol) {
        const combined = (h1.score + h2.score) / 2
        const wholeScore = whole?.score ?? -Infinity
        const strongBeat3BassShift = h2.bassPc === null && h1.rootPc !== h2.rootPc && h2.score >= wholeScore * 0.92
        const beatsWhole = wholeScore <= 0
          ? combined > wholeScore + 0.35
          : combined >= wholeScore * 1.15
        if (beatsWhole || (strongBeat3BassShift && combined >= wholeScore * 1.06)) {
          chosen = [h1, h2]
        }
      }
    }

    if (!chosen.length && whole) {
      chosen = [whole]
    }

    if (!chosen.length) {
      lastEmittedSymbol = null
      prevSig = null
      continue
    }

    for (const item of chosen) {
      if (item.event.symbol !== lastEmittedSymbol) {
        rawEvents.push(item.event)
        lastEmittedSymbol = item.event.symbol
      }
      prevSig = `${item.rootPc}:${item.template.suffix}`
    }
  }

  return rawEvents.sort((a, b) => a.tick - b.tick)
}

export function harmonyToMusicXml(harmony: SheetHarmonyEvent, offsetUnits?: number): string {
  const rootAlterXml = harmony.rootAlter !== 0 ? `<root-alter>${harmony.rootAlter}</root-alter>` : ''
  const bassXml = harmony.bassStep
    ? `<bass><bass-step>${escapeXml(harmony.bassStep)}</bass-step>${(harmony.bassAlter ?? 0) !== 0 ? `<bass-alter>${harmony.bassAlter}</bass-alter>` : ''}</bass>`
    : ''
  const offsetXml = offsetUnits && offsetUnits > 0 ? `<offset>${Math.round(offsetUnits)}</offset>` : ''
  return `<harmony placement="above">`
    + `<root><root-step>${escapeXml(harmony.rootStep)}</root-step>${rootAlterXml}</root>`
    + `<kind text="${escapeXml(harmony.kindText)}">${escapeXml(harmony.kind)}</kind>`
    + bassXml
    + offsetXml
    + `</harmony>`
}
