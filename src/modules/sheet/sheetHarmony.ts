import { Chord, Note } from '@tonaljs/tonal'
import { stripIllegalXmlChars } from './xmlSanitize'
import type { SheetHarmonyEvent, SheetKeySignatureEvent, SheetNoteEvent, SheetSourceTrack } from './sheetTypes'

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
