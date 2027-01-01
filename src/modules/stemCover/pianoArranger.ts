import type { MidiNote, PedalChange } from '../transkun/midiWriter'
import { mergeCoverNotes, type MelodyNoteEvent } from './stemCoverMerger'

export const PIANO_ACCOMP_STYLES = [
  'auto',
  'balladArpeggio',
  'brokenChord',
  'blockChords',
  'alberti',
  'waltz',
  'raw',
] as const

export type PianoAccompanimentStyle = (typeof PIANO_ACCOMP_STYLES)[number]
export type ResolvedPianoAccompanimentStyle = Exclude<PianoAccompanimentStyle, 'auto'>

export interface PianoArrangeInput {
  vocalNotes: readonly MelodyNoteEvent[]
  accompNotes: readonly MidiNote[]
  accompPedal: readonly PedalChange[]
  sampleRate: number
  drumsBpm?: number
}

export interface PianoArrangeOptions {
  style: PianoAccompanimentStyle
  bpm?: number
  beatsPerBar?: number
  beatUnit?: number
  key?: string
}

export interface PianoArrangeResult {
  notes: MidiNote[]
  pedal: PedalChange[]
  bpm: number
  resolvedStyle: ResolvedPianoAccompanimentStyle
  chordCount: number
  chordSummary: string
}

type ChordQuality = 'maj' | 'min' | 'dom7' | 'dim'

interface ChordTemplate {
  rootPc: number
  quality: ChordQuality
  intervals: readonly number[]
  label: string
  isDim: boolean
}

interface HarmonicSlot {
  startSec: number
  endSec: number
  isBarStart: boolean
  barIdx: number
  chord: ChordTemplate | null
  bassPc: number | null
  hasMelodyVocal: boolean
}

const PC_NAMES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const
const PC_NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const

const KEY_TO_TONIC_PC: Record<string, { tonicPc: number; mode: 'major' | 'minor' }> = {
  C: { tonicPc: 0, mode: 'major' },
  G: { tonicPc: 7, mode: 'major' },
  D: { tonicPc: 2, mode: 'major' },
  A: { tonicPc: 9, mode: 'major' },
  E: { tonicPc: 4, mode: 'major' },
  B: { tonicPc: 11, mode: 'major' },
  'F#': { tonicPc: 6, mode: 'major' },
  'C#': { tonicPc: 1, mode: 'major' },
  F: { tonicPc: 5, mode: 'major' },
  Bb: { tonicPc: 10, mode: 'major' },
  Eb: { tonicPc: 3, mode: 'major' },
  Ab: { tonicPc: 8, mode: 'major' },
  Db: { tonicPc: 1, mode: 'major' },
  Gb: { tonicPc: 6, mode: 'major' },
  Cb: { tonicPc: 11, mode: 'major' },
  Am: { tonicPc: 9, mode: 'minor' },
  Em: { tonicPc: 4, mode: 'minor' },
  Bm: { tonicPc: 11, mode: 'minor' },
  'F#m': { tonicPc: 6, mode: 'minor' },
  'C#m': { tonicPc: 1, mode: 'minor' },
  'G#m': { tonicPc: 8, mode: 'minor' },
  'D#m': { tonicPc: 3, mode: 'minor' },
  'A#m': { tonicPc: 10, mode: 'minor' },
  Dm: { tonicPc: 2, mode: 'minor' },
  Gm: { tonicPc: 7, mode: 'minor' },
  Cm: { tonicPc: 0, mode: 'minor' },
  Fm: { tonicPc: 5, mode: 'minor' },
  Bbm: { tonicPc: 10, mode: 'minor' },
  Ebm: { tonicPc: 3, mode: 'minor' },
  Abm: { tonicPc: 8, mode: 'minor' },
}

const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88] as const
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17] as const

const CHORD_TEMPLATES: readonly ChordTemplate[] = (() => {
  const out: ChordTemplate[] = []
  const defs: Array<{ quality: ChordQuality; suffix: string; intervals: number[]; isDim: boolean }> = [
    { quality: 'maj', suffix: '', intervals: [0, 4, 7], isDim: false },
    { quality: 'min', suffix: 'm', intervals: [0, 3, 7], isDim: false },
    { quality: 'dom7', suffix: '7', intervals: [0, 4, 7, 10], isDim: false },
    { quality: 'dim', suffix: 'dim', intervals: [0, 3, 6], isDim: true },
  ]
  for (let root = 0; root < 12; root += 1) {
    const name = [1, 3, 8, 10].includes(root) ? PC_NAMES_FLAT[root] : PC_NAMES_SHARP[root]
    for (const def of defs) {
      out.push({
        rootPc: root,
        quality: def.quality,
        intervals: def.intervals,
        label: `${name}${def.suffix}`,
        isDim: def.isDim,
      })
    }
  }
  return out
})()

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function mod12(v: number): number {
  return ((v % 12) + 12) % 12
}

/**
 * Estimates BPM from a mono audio signal (typically the separated Demucs drums stem)
 * using a 100 Hz RMS onset-flux envelope and log-normal weighted autocorrelation.
 */
export function estimateBpmFromAudio(samples: Float32Array, sampleRate: number): number | undefined {
  if (samples.length < sampleRate * 4 || sampleRate <= 0) return undefined
  const winSize = Math.max(1, Math.round(sampleRate * 0.02))
  const hopSize = Math.max(1, Math.round(sampleRate * 0.01)) // 100 Hz envelope
  const nFrames = Math.floor((samples.length - winSize) / hopSize)
  if (nFrames < 200) return undefined

  const rms = new Float32Array(nFrames)
  for (let f = 0; f < nFrames; f += 1) {
    const start = f * hopSize
    let sumSq = 0
    for (let i = 0; i < winSize; i += 1) {
      const v = samples[start + i]
      sumSq += v * v
    }
    rms[f] = Math.sqrt(sumSq / winSize)
  }

  const flux = new Float32Array(nFrames)
  let fluxSum = 0
  for (let f = 1; f < nFrames; f += 1) {
    const d = rms[f] - rms[f - 1]
    if (d > 0) {
      flux[f] = d
      fluxSum += d
    }
  }
  if (fluxSum < 1e-3) return undefined

  const meanFlux = fluxSum / nFrames
  const minLag = Math.round((60 / 165) * 100) // 165 BPM
  const maxLag = Math.min(Math.floor(nFrames / 2), Math.round((60 / 60) * 100)) // 60 BPM
  let bestLag = 61 // ~98 BPM
  let bestScore = -Infinity

  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let ac = 0
    const count = nFrames - lag
    for (let i = 0; i < count; i += 1) {
      ac += (flux[i] - meanFlux) * (flux[i + lag] - meanFlux)
    }
    ac /= Math.max(1, count)
    const bpm = 6000 / lag
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 98) / 0.65) ** 2)
    const score = ac * prior
    if (score > bestScore) {
      bestScore = score
      bestLag = lag
    }
  }

  const bpm = Math.round(6000 / bestLag)
  return clamp(bpm, 60, 165)
}

function estimateBpmFromOnsets(onsetsSec: readonly number[]): number {
  if (onsetsSec.length < 8) return 96
  const maxSec = onsetsSec[onsetsSec.length - 1]
  if (maxSec < 4) return 96
  const nFrames = Math.ceil(maxSec * 100) + 1
  const env = new Float32Array(nFrames)
  for (const t of onsetsSec) {
    const idx = Math.round(t * 100)
    if (idx >= 0 && idx < nFrames) {
      env[idx] += 1
      if (idx > 0) env[idx - 1] += 0.35
      if (idx + 1 < nFrames) env[idx + 1] += 0.35
    }
  }
  let meanVal = 0
  for (let i = 0; i < nFrames; i += 1) meanVal += env[i]
  meanVal /= nFrames

  const minLag = Math.round((60 / 165) * 100)
  const maxLag = Math.min(Math.floor(nFrames / 2), Math.round((60 / 60) * 100))
  let bestLag = 61
  let bestScore = -Infinity
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let ac = 0
    const count = nFrames - lag
    for (let i = 0; i < count; i += 1) {
      ac += (env[i] - meanVal) * (env[i + lag] - meanVal)
    }
    const bpm = 6000 / lag
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 98) / 0.65) ** 2)
    const score = (ac / Math.max(1, count)) * prior
    if (score > bestScore) {
      bestScore = score
      bestLag = lag
    }
  }
  return clamp(Math.round(6000 / bestLag), 60, 165)
}

function findBestAnchorSec(onsetsSec: readonly number[], quarterSec: number): number {
  if (onsetsSec.length === 0 || quarterSec <= 0) return 0
  const bins = 24
  let bestBin = 0
  let bestScore = -1
  for (let b = 0; b < bins; b += 1) {
    const anchor = (b / bins) * quarterSec
    let score = 0
    for (const t of onsetsSec) {
      const rel = ((t - anchor) % quarterSec + quarterSec) % quarterSec
      const dist = Math.min(rel, quarterSec - rel) / quarterSec
      if (dist < 0.14) score += 1 - dist / 0.14
    }
    if (score > bestScore) {
      bestScore = score
      bestBin = b
    }
  }
  return (bestBin / bins) * quarterSec
}

function resolveKey(
  notes: ReadonlyArray<{ pitch: number; durSec: number; weight: number }>,
  requestedKey?: string,
): { tonicPc: number; mode: 'major' | 'minor'; diatonicPcs: Set<number> } {
  const normalized = String(requestedKey ?? 'auto').trim().replace(/♭/g, 'b').replace(/♯/g, '#')
  let tonicPc = 0
  let mode: 'major' | 'minor' = 'major'

  if (normalized !== 'auto' && KEY_TO_TONIC_PC[normalized]) {
    tonicPc = KEY_TO_TONIC_PC[normalized].tonicPc
    mode = KEY_TO_TONIC_PC[normalized].mode
  } else {
    const hist = new Float64Array(12)
    for (const n of notes) {
      hist[mod12(n.pitch)] += n.durSec * n.weight
    }
    let bestScore = -Infinity
    for (let t = 0; t < 12; t += 1) {
      let maj = 0
      let min = 0
      for (let pc = 0; pc < 12; pc += 1) {
        maj += hist[pc] * MAJOR_PROFILE[mod12(pc - t)]
        min += hist[pc] * MINOR_PROFILE[mod12(pc - t)]
      }
      if (maj > bestScore) {
        bestScore = maj
        tonicPc = t
        mode = 'major'
      }
      if (min > bestScore) {
        bestScore = min
        tonicPc = t
        mode = 'minor'
      }
    }
  }

  const intervals = mode === 'major' ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10]
  const diatonicPcs = new Set(intervals.map(i => mod12(tonicPc + i)))
  return { tonicPc, mode, diatonicPcs }
}

function scoreChordTemplate(
  template: ChordTemplate,
  chroma: Float64Array,
  bassChroma: Float64Array,
  totalChroma: number,
  diatonicPcs: Set<number>,
  leadingTonePc: number,
): number {
  const root = template.rootPc
  const third = mod12(root + template.intervals[1])
  const fifth = mod12(root + template.intervals[2])
  const seventh = template.intervals.length > 3 ? mod12(root + template.intervals[3]) : -1

  const norm = totalChroma > 1e-6 ? totalChroma : 1
  const chordSet = new Set(template.intervals.map(iv => mod12(root + iv)))

  let score =
    (chroma[root] / norm) * 1.35 +
    (chroma[third] / norm) * 1.15 +
    (chroma[fifth] / norm) * 0.85

  if (seventh >= 0) {
    score += (chroma[seventh] / norm) * 0.4 - 0.12
  }

  let nonChord = 0
  for (let pc = 0; pc < 12; pc += 1) {
    if (!chordSet.has(pc)) nonChord += chroma[pc] / norm
  }
  score -= nonChord * 0.55

  // Bass weighting: strong bonus for root bass, smaller bonus for 1st-inversion slash bass.
  let bassTotal = 0
  for (let pc = 0; pc < 12; pc += 1) bassTotal += bassChroma[pc]
  if (bassTotal > 1e-6) {
    score += (bassChroma[root] / bassTotal) * 0.85
    score += (bassChroma[third] / bassTotal) * 0.35
  }

  // Diatonic key consistency bonus.
  let inKeyCount = 0
  for (const pc of chordSet) {
    if (diatonicPcs.has(pc)) inKeyCount += 1
  }
  score += (inKeyCount / chordSet.size) * 0.35

  // Softly discourage diminished chords unless the root is the leading tone.
  if (template.isDim) {
    score -= root === leadingTonePc ? 0.15 : 0.45
  }

  return score
}

function buildCleanMelody(
  vocalNotes: readonly MelodyNoteEvent[],
  accompNotes: readonly MidiNote[],
  sampleRate: number,
  slotBounds: Array<{ startSec: number; endSec: number; hasVocal: boolean }>,
): MidiNote[] {
  const melody: MidiNote[] = []

  // 1. Clean singing vocal melody
  const cleanedVocals = vocalNotes
    .filter(n => n.endSec - n.startSec >= 0.065)
    .map(n => ({
      pitch: clamp(Math.round(n.pitch), 48, 96),
      onsetSample: Math.max(0, Math.round(n.startSec * sampleRate)),
      durationSample: Math.max(1, Math.round((n.endSec - n.startSec) * sampleRate)),
      velocity: clamp(Math.round(82 + n.amplitude * 26), 82, 108),
    }))
    .sort((a, b) => a.onsetSample - b.onsetSample || a.pitch - b.pitch)

  for (let i = 0; i < cleanedVocals.length; i += 1) {
    const cur = cleanedVocals[i]
    const next = cleanedVocals[i + 1]
    if (next && cur.onsetSample + cur.durationSample > next.onsetSample) {
      cur.durationSample = Math.max(0, next.onsetSample - cur.onsetSample)
    }
    if (cur.durationSample >= Math.round(0.05 * sampleRate)) {
      melody.push(cur)
    }
  }

  // 2. Instrumental intro/interlude skyline melody where vocals are absent
  const skylineCandidates: Array<{ startSec: number; endSec: number; pitch: number; velocity: number }> = []
  for (const n of accompNotes) {
    const startSec = n.onsetSample / sampleRate
    const durSec = n.durationSample / sampleRate
    if (n.pitch < 57 || n.velocity < 52 || durSec < 0.11) continue
    const slot = slotBounds.find(s => startSec >= s.startSec && startSec < s.endSec)
    if (slot && !slot.hasVocal) {
      skylineCandidates.push({
        startSec,
        endSec: startSec + durSec,
        pitch: clamp(n.pitch, 57, 96),
        velocity: clamp(Math.round(n.velocity * 0.95 + 12), 76, 102),
      })
    }
  }

  skylineCandidates.sort((a, b) => a.startSec - b.startSec || b.pitch - a.pitch)
  const skyline: MidiNote[] = []
  let idx = 0
  while (idx < skylineCandidates.length) {
    let best = skylineCandidates[idx]
    let j = idx + 1
    while (j < skylineCandidates.length && skylineCandidates[j].startSec - skylineCandidates[idx].startSec <= 0.12) {
      if (skylineCandidates[j].pitch > best.pitch) best = skylineCandidates[j]
      j += 1
    }
    skyline.push({
      pitch: best.pitch,
      onsetSample: Math.max(0, Math.round(best.startSec * sampleRate)),
      durationSample: Math.max(1, Math.round((best.endSec - best.startSec) * sampleRate)),
      velocity: best.velocity,
    })
    idx = j
  }

  for (let i = 0; i < skyline.length; i += 1) {
    const cur = skyline[i]
    const next = skyline[i + 1]
    if (next && cur.onsetSample + cur.durationSample > next.onsetSample) {
      cur.durationSample = Math.max(0, next.onsetSample - cur.onsetSample)
    }
    if (cur.durationSample >= Math.round(0.06 * sampleRate)) {
      melody.push(cur)
    }
  }

  melody.sort((a, b) => a.onsetSample - b.onsetSample || a.pitch - b.pitch)
  // Resolve any overlap across vocal/skyline boundary
  for (let i = 0; i < melody.length - 1; i += 1) {
    const cur = melody[i]
    const next = melody[i + 1]
    if (cur.onsetSample + cur.durationSample > next.onsetSample) {
      cur.durationSample = Math.max(0, next.onsetSample - cur.onsetSample)
    }
  }
  return melody.filter(n => n.durationSample >= 1)
}

function chooseBassMidi(bassPc: number, prevBass: number | null): number {
  const candidates: number[] = []
  for (let m = 36; m <= 48; m += 1) {
    if (mod12(m) === bassPc) candidates.push(m)
  }
  if (candidates.length === 0) return 36 + bassPc
  if (prevBass === null) {
    // Prefer a warm octave around C2-G2
    return candidates.reduce((best, c) => (Math.abs(c - 43) < Math.abs(best - 43) ? c : best))
  }
  return candidates.reduce((best, c) => (Math.abs(c - prevBass) < Math.abs(best - prevBass) ? c : best))
}

function buildUpperVoicing(
  chord: ChordTemplate,
  ceiling: number,
  prevCenter: number | null,
): number[] {
  const safeCeiling = Math.max(55, ceiling)
  const floor = 48 // Low Interval Limit: no closed triads below C3
  const pcs = chord.intervals.slice(0, 3).map(iv => mod12(chord.rootPc + iv))

  const realizations: number[][] = []
  for (const r of [0, 1, 2]) {
    const orderedPcs = [pcs[r], pcs[(r + 1) % 3], pcs[(r + 2) % 3]]
    for (let baseOct = 36; baseOct <= 60; baseOct += 12) {
      const n0 = baseOct + orderedPcs[0]
      if (n0 < floor) continue
      let n1 = baseOct + orderedPcs[1]
      while (n1 <= n0) n1 += 12
      let n2 = baseOct + orderedPcs[2]
      while (n2 <= n1) n2 += 12
      if (n2 <= safeCeiling && n2 - n0 <= 12) {
        realizations.push([n0, n1, n2])
      }
    }
  }

  if (realizations.length === 0) {
    // Compact fallback strictly respecting ceiling & floor
    const fallback: number[] = []
    for (const pc of pcs) {
      let m = 48 + pc
      while (m > safeCeiling && m - 12 >= floor) m -= 12
      if (!fallback.includes(m)) fallback.push(m)
    }
    return fallback.sort((a, b) => a - b)
  }

  const targetCenter = prevCenter ?? 56
  return realizations.reduce((best, cand) => {
    const candCenter = (cand[0] + cand[1] + cand[2]) / 3
    const bestCenter = (best[0] + best[1] + best[2]) / 3
    return Math.abs(candCenter - targetCenter) < Math.abs(bestCenter - targetCenter) ? cand : best
  })
}

function resolveStyle(
  requested: PianoAccompanimentStyle,
  bpm: number,
  beatsPerBar: number,
  beatUnit: number,
): ResolvedPianoAccompanimentStyle {
  if (requested !== 'auto') return requested
  if (beatsPerBar === 3 || (beatsPerBar === 6 && beatUnit === 8)) return 'waltz'
  if (bpm < 88) return 'balladArpeggio'
  if (bpm < 118) return 'brokenChord'
  return 'blockChords'
}

/**
 * Transforms separated stem transcriptions into a clean, idiomatic solo-piano arrangement
 * with Viterbi-smoothed chord extraction, voice-led left-hand patterns, melody-floor safety,
 * Low Interval Limit protection, and chord-change sustain pedaling.
 */
export function arrangePianoCover(
  input: PianoArrangeInput,
  options: PianoArrangeOptions,
): PianoArrangeResult {
  const { vocalNotes, accompNotes, accompPedal, sampleRate, drumsBpm } = input
  const beatsPerBar = Math.max(1, Math.round(options.beatsPerBar ?? 4))
  const beatUnit = Math.max(1, Math.round(options.beatUnit ?? 4))
  const barQuarters = (beatsPerBar * 4) / beatUnit

  const allOnsetsSec: number[] = []
  for (const n of accompNotes) allOnsetsSec.push(n.onsetSample / sampleRate)
  for (const n of vocalNotes) allOnsetsSec.push(n.startSec)
  allOnsetsSec.sort((a, b) => a - b)

  const resolvedBpm =
    options.bpm && options.bpm > 0
      ? clamp(Math.round(options.bpm), 40, 220)
      : drumsBpm && drumsBpm > 0
        ? clamp(Math.round(drumsBpm), 60, 165)
        : estimateBpmFromOnsets(allOnsetsSec)

  if (options.style === 'raw') {
    const rawMerged = mergeCoverNotes(vocalNotes, accompNotes, accompPedal, sampleRate)
    return {
      notes: rawMerged.notes,
      pedal: rawMerged.pedal,
      bpm: resolvedBpm,
      resolvedStyle: 'raw',
      chordCount: 0,
      chordSummary: '',
    }
  }

  let maxEndSec = 0
  for (const n of vocalNotes) {
    if (n.endSec > maxEndSec) maxEndSec = n.endSec
  }
  for (const n of accompNotes) {
    const end = (n.onsetSample + n.durationSample) / sampleRate
    if (end > maxEndSec) maxEndSec = end
  }
  if (maxEndSec <= 0.05) {
    return {
      notes: [],
      pedal: [],
      bpm: resolvedBpm,
      resolvedStyle: resolveStyle(options.style, resolvedBpm, beatsPerBar, beatUnit),
      chordCount: 0,
      chordSummary: '',
    }
  }

  const quarterSec = 60 / resolvedBpm
  const barSec = barQuarters * quarterSec
  const anchorSec = findBestAnchorSec(allOnsetsSec, quarterSec)
  const slotsPerBar = barQuarters >= 4 ? 2 : 1
  const slotSec = barSec / slotsPerBar
  const numSlots = Math.max(1, Math.ceil(Math.max(0, maxEndSec - anchorSec) / slotSec))

  // Global key detection
  const keyNotes: Array<{ pitch: number; durSec: number; weight: number }> = []
  for (const n of accompNotes) {
    keyNotes.push({ pitch: n.pitch, durSec: n.durationSample / sampleRate, weight: n.velocity / 100 })
  }
  for (const n of vocalNotes) {
    keyNotes.push({ pitch: n.pitch, durSec: n.endSec - n.startSec, weight: 0.7 })
  }
  const key = resolveKey(keyNotes, options.key)
  const leadingTonePc = mod12(key.tonicPc - 1)

  // Build harmonic slots + Viterbi HMM chord progression
  const slots: HarmonicSlot[] = []
  const activeSlotIndices: number[] = []
  const emissionMatrix: number[][] = []
  const bassPcBySlot: Array<number | null> = []

  for (let s = 0; s < numSlots; s += 1) {
    const startSec = anchorSec + s * slotSec
    const endSec = Math.min(maxEndSec, startSec + slotSec)
    const isBarStart = s % slotsPerBar === 0
    const barIdx = Math.floor(s / slotsPerBar)

    const chroma = new Float64Array(12)
    const bassChroma = new Float64Array(12)
    let hasVocal = false

    for (const n of accompNotes) {
      const nStart = n.onsetSample / sampleRate
      const nEnd = (n.onsetSample + n.durationSample) / sampleRate
      const ov = Math.min(nEnd, endSec) - Math.max(nStart, startSec)
      if (ov <= 0.02) continue
      const pc = mod12(n.pitch)
      const velW = n.velocity / 100
      if (n.pitch < 52) {
        bassChroma[pc] += ov * velW * (n.pitch < 45 ? 1.5 : 1.1)
        chroma[pc] += ov * velW * 0.9
      } else if (n.pitch <= 76) {
        chroma[pc] += ov * velW * 1.0
      } else {
        chroma[pc] += ov * velW * 0.45
      }
    }

    for (const v of vocalNotes) {
      const ov = Math.min(v.endSec, endSec) - Math.max(v.startSec, startSec)
      if (ov <= 0.02) continue
      hasVocal = true
      chroma[mod12(Math.round(v.pitch))] += ov * 0.35
    }

    let totalChroma = 0
    for (let pc = 0; pc < 12; pc += 1) totalChroma += chroma[pc]

    let bestBassPc: number | null = null
    let bestBassVal = 0
    for (let pc = 0; pc < 12; pc += 1) {
      if (bassChroma[pc] > bestBassVal) {
        bestBassVal = bassChroma[pc]
        bestBassPc = pc
      }
    }

    slots.push({
      startSec,
      endSec,
      isBarStart,
      barIdx,
      chord: null,
      bassPc: bestBassPc,
      hasMelodyVocal: hasVocal,
    })
    bassPcBySlot.push(bestBassPc)

    if (totalChroma >= 0.08) {
      activeSlotIndices.push(s)
      const scores = CHORD_TEMPLATES.map(tpl =>
        scoreChordTemplate(tpl, chroma, bassChroma, totalChroma, key.diatonicPcs, leadingTonePc),
      )
      emissionMatrix.push(scores)
    }
  }

  // Viterbi decoding over active harmonic slots
  if (activeSlotIndices.length > 0) {
    const T = activeSlotIndices.length
    const S = CHORD_TEMPLATES.length
    const dp: Float64Array[] = Array.from({ length: T }, () => new Float64Array(S))
    const back: Int16Array[] = Array.from({ length: T }, () => new Int16Array(S))

    for (let c = 0; c < S; c += 1) {
      dp[0][c] = emissionMatrix[0][c]
    }

    for (let t = 1; t < T; t += 1) {
      const slotIdx = activeSlotIndices[t]
      const slot = slots[slotIdx]
      const changePenalty = slot.isBarStart ? -0.12 : -0.3
      const stayBonus = slot.isBarStart ? 0.15 : 0.6

      // Precompute global best previous state for O(T * S) transition
      let bestGlobal = -Infinity
      let bestGlobalIdx = 0
      for (let p = 0; p < S; p += 1) {
        if (dp[t - 1][p] > bestGlobal) {
          bestGlobal = dp[t - 1][p]
          bestGlobalIdx = p
        }
      }

      for (let c = 0; c < S; c += 1) {
        const stayScore = dp[t - 1][c] + stayBonus
        const changeScore = bestGlobal + changePenalty
        if (stayScore >= changeScore) {
          dp[t][c] = emissionMatrix[t][c] + stayScore
          back[t][c] = c
        } else {
          dp[t][c] = emissionMatrix[t][c] + changeScore
          back[t][c] = bestGlobalIdx
        }
      }
    }

    let bestLast = 0
    for (let c = 1; c < S; c += 1) {
      if (dp[T - 1][c] > dp[T - 1][bestLast]) bestLast = c
    }

    const path = new Int16Array(T)
    path[T - 1] = bestLast
    for (let t = T - 2; t >= 0; t -= 1) {
      path[t] = back[t + 1][path[t + 1]]
    }

    for (let t = 0; t < T; t += 1) {
      const slotIdx = activeSlotIndices[t]
      slots[slotIdx].chord = CHORD_TEMPLATES[path[t]]
    }
  }

  // Build clean melody (vocals + instrumental skyline where vocals are absent)
  const melodyNotes = buildCleanMelody(
    vocalNotes,
    accompNotes,
    sampleRate,
    slots.map(s => ({ startSec: s.startSec, endSec: s.endSec, hasVocal: s.hasMelodyVocal })),
  )

  // Merge contiguous slots sharing the same chord into harmonic spans (max 1 full bar each for clean rhythm)
  interface ChordSpan {
    startSec: number
    endSec: number
    chord: ChordTemplate
    bassPc: number
    isFullBar: boolean
  }

  const spans: ChordSpan[] = []
  for (let s = 0; s < slots.length; s += 1) {
    const slot = slots[s]
    if (!slot.chord) continue
    const prev = spans[spans.length - 1]
    const sameBar = prev && Math.floor(s / slotsPerBar) === Math.floor((s - 1) / slotsPerBar)
    if (
      prev &&
      sameBar &&
      prev.chord.label === slot.chord.label &&
      Math.abs(prev.endSec - slot.startSec) < 0.01
    ) {
      prev.endSec = slot.endSec
      prev.isFullBar = true
    } else {
      const rawBass = bassPcBySlot[s]
      const thirdPc = mod12(slot.chord.rootPc + slot.chord.intervals[1])
      const bassPc =
        rawBass !== null && (rawBass === slot.chord.rootPc || rawBass === thirdPc)
          ? rawBass
          : slot.chord.rootPc
      spans.push({
        startSec: slot.startSec,
        endSec: slot.endSec,
        chord: slot.chord,
        bassPc,
        isFullBar: slotsPerBar === 1,
      })
    }
  }

  const resolvedStyle = resolveStyle(options.style, resolvedBpm, beatsPerBar, beatUnit)
  const accompOut: MidiNote[] = []
  const pedalOut: PedalChange[] = []

  const addAccompNote = (pitch: number, startSec: number, durSec: number, velocity: number, ceiling: number) => {
    const safePitch = clamp(Math.round(pitch), 28, ceiling)
    const onsetSample = Math.max(0, Math.round(startSec * sampleRate))
    const durationSample = Math.max(1, Math.round(Math.max(0.06, durSec) * sampleRate))
    accompOut.push({
      pitch: safePitch,
      onsetSample,
      durationSample,
      velocity: clamp(Math.round(velocity), 48, 74),
    })
  }

  let prevBassMidi: number | null = null
  let prevCenter: number | null = null
  const eighthSec = quarterSec / 2

  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i]
    const spanDur = span.endSec - span.startSec
    if (spanDur < 0.12) continue

    // Clean chord-change sustain pedal
    if (pedalOut.length > 0) {
      pedalOut.push({ sample: Math.max(0, Math.round((span.startSec - 0.02) * sampleRate)), on: false })
    }
    pedalOut.push({ sample: Math.max(0, Math.round(span.startSec * sampleRate)), on: true })

    // Compute melody floor strictly inside this span
    let melodyFloor = 60
    let foundMelody = false
    for (const m of melodyNotes) {
      const mStart = m.onsetSample / sampleRate
      const mEnd = (m.onsetSample + m.durationSample) / sampleRate
      if (mStart < span.endSec && mEnd > span.startSec) {
        if (!foundMelody || m.pitch < melodyFloor) {
          melodyFloor = m.pitch
          foundMelody = true
        }
      }
    }
    const ceiling = Math.min(melodyFloor - 2, 64)
    const bassMidi = chooseBassMidi(span.bassPc, prevBassMidi)
    prevBassMidi = bassMidi

    const fifthMidi = clamp(bassMidi + 7, 36, ceiling)
    const octaveMidi = clamp(bassMidi + 12, 48, ceiling)
    const thirdInterval = span.chord.intervals[1] // 3 or 4
    const tenthMidi = clamp(bassMidi + 12 + thirdInterval, 48, ceiling)
    const upperVoicing = buildUpperVoicing(span.chord, ceiling, prevCenter)
    prevCenter = upperVoicing.reduce((a, b) => a + b, 0) / Math.max(1, upperVoicing.length)

    const fitCeiling = (p: number) => {
      let m = p
      while (m > ceiling && m - 12 >= 36) m -= 12
      return m
    }

    if (resolvedStyle === 'balladArpeggio') {
      const isTriple = beatsPerBar === 3 || (beatsPerBar === 6 && beatUnit === 8)
      const seq = isTriple
        ? [bassMidi, fifthMidi, octaveMidi, tenthMidi, octaveMidi, fifthMidi]
        : span.isFullBar
          ? [bassMidi, fifthMidi, octaveMidi, fifthMidi, tenthMidi, octaveMidi, fifthMidi, tenthMidi]
          : [bassMidi, fifthMidi, octaveMidi, tenthMidi]
      const step = isTriple ? spanDur / 6 : eighthSec
      for (let k = 0; k < seq.length; k += 1) {
        const t = span.startSec + k * step
        if (t >= span.endSec - 0.03) break
        const dur = k === 0 ? span.endSec - t : Math.min(step * 1.8, span.endSec - t)
        const vel = k === 0 ? 68 : k % 4 === 0 ? 62 : 54
        addAccompNote(fitCeiling(seq[k]), t, dur, vel, ceiling)
      }
    } else if (resolvedStyle === 'brokenChord') {
      const step = quarterSec
      const beatsInSpan = Math.max(1, Math.round(spanDur / step))
      for (let b = 0; b < beatsInSpan; b += 1) {
        const t = span.startSec + b * step
        if (t >= span.endSec - 0.03) break
        const beatEnd = Math.min(t + step * 0.95, span.endSec)
        if (b % 4 === 0) {
          addAccompNote(bassMidi, t, Math.min(step * 1.9, span.endSec - t), 68, ceiling)
        } else if (b % 4 === 1 || b % 4 === 3) {
          addAccompNote(fitCeiling(fifthMidi), t, beatEnd - t, 56, ceiling)
        } else {
          // Beat 3: octave + 3rd gentle dyad
          const p1 = fitCeiling(octaveMidi)
          const p2 = fitCeiling(tenthMidi)
          addAccompNote(p1, t, beatEnd - t, 60, ceiling)
          if (p2 !== p1 && p2 >= 48) addAccompNote(p2, t, beatEnd - t, 58, ceiling)
        }
      }
    } else if (resolvedStyle === 'blockChords') {
      const step = quarterSec
      const beatsInSpan = Math.max(1, Math.round(spanDur / step))
      for (let b = 0; b < beatsInSpan; b += 1) {
        const t = span.startSec + b * step
        if (t >= span.endSec - 0.03) break
        const dur = Math.min(step * 0.9, span.endSec - t)
        if (b === 0 || (span.isFullBar && beatsPerBar === 4 && b === 2)) {
          addAccompNote(bassMidi, t, Math.min(step * 1.9, span.endSec - t), b === 0 ? 70 : 64, ceiling)
        }
        const vel = b === 0 ? 66 : b % 2 === 0 ? 60 : 52
        for (const p of upperVoicing) {
          addAccompNote(p, t, dur, vel, ceiling)
        }
      }
    } else if (resolvedStyle === 'alberti') {
      const [low, mid, high] =
        upperVoicing.length >= 3
          ? upperVoicing
          : [fitCeiling(octaveMidi), fitCeiling(fifthMidi), fitCeiling(tenthMidi)]
      const pat = [low, high, mid, high]
      const steps = Math.max(1, Math.floor(spanDur / eighthSec))
      for (let k = 0; k < steps; k += 1) {
        const t = span.startSec + k * eighthSec
        if (t >= span.endSec - 0.03) break
        const dur = Math.min(eighthSec * 0.95, span.endSec - t)
        const vel = k % 4 === 0 ? 64 : k % 2 === 0 ? 58 : 52
        addAccompNote(pat[k % 4], t, dur, vel, ceiling)
      }
    } else if (resolvedStyle === 'waltz') {
      const isTriple = beatsPerBar === 3 || (beatsPerBar === 6 && beatUnit === 8)
      const step = isTriple && beatUnit === 8 ? quarterSec * 0.75 : quarterSec
      const beatsInSpan = Math.max(1, Math.round(spanDur / step))
      const fifthBass = chooseBassMidi(mod12(span.chord.rootPc + 7), bassMidi)
      for (let b = 0; b < beatsInSpan; b += 1) {
        const t = span.startSec + b * step
        if (t >= span.endSec - 0.03) break
        const dur = Math.min(step * 0.9, span.endSec - t)
        if (isTriple) {
          if (b % 3 === 0) {
            addAccompNote(bassMidi, t, dur, 70, ceiling)
          } else {
            for (const p of upperVoicing) addAccompNote(p, t, dur, 55, ceiling)
          }
        } else {
          // 4/4 stride-ballad feel: Bass - Chord - 5thBass - Chord
          if (b % 4 === 0) {
            addAccompNote(bassMidi, t, dur, 70, ceiling)
          } else if (b % 4 === 2) {
            addAccompNote(fifthBass, t, dur, 64, ceiling)
          } else {
            for (const p of upperVoicing) addAccompNote(p, t, dur, 55, ceiling)
          }
        }
      }
    }
  }

  if (pedalOut.length > 0) {
    pedalOut.push({ sample: Math.max(0, Math.round(maxEndSec * sampleRate)), on: false })
  }

  // Merge melody + generated accompaniment and resolve same-pitch overlaps cleanly
  const combined = [...melodyNotes, ...accompOut].sort(
    (a, b) => a.onsetSample - b.onsetSample || a.pitch - b.pitch,
  )
  const lastByPitch = new Map<number, MidiNote>()
  for (const n of combined) {
    const prev = lastByPitch.get(n.pitch)
    if (prev && n.onsetSample < prev.onsetSample + prev.durationSample) {
      prev.durationSample = Math.max(0, n.onsetSample - prev.onsetSample)
    }
    lastByPitch.set(n.pitch, n)
  }

  const notes = combined
    .filter(n => n.durationSample >= 1)
    .sort((a, b) => a.onsetSample - b.onsetSample || a.pitch - b.pitch)

  const distinctChords: string[] = []
  for (const sp of spans) {
    if (distinctChords[distinctChords.length - 1] !== sp.chord.label) {
      distinctChords.push(sp.chord.label)
    }
  }
  const chordSummary =
    distinctChords.length > 8
      ? `${distinctChords.slice(0, 8).join(' → ')} …`
      : distinctChords.join(' → ')

  return {
    notes,
    pedal: pedalOut,
    bpm: resolvedBpm,
    resolvedStyle,
    chordCount: distinctChords.length,
    chordSummary,
  }
}
