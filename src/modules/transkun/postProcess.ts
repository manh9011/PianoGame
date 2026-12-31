import { splitHandsSmart, type CustomHandSplitControlChange } from '../game/customHandSplit'
import type { HandSizePreset } from '../fingering/fingeringTypes'
import { createSheetSource } from '../sheet/sheetSource'
import { createVoicePlans } from '../sheet/voiceStaffPartition'
import { buildMusicXmlFromVoicePlans } from '../sheet/voicePlansToMusicXml'
import { applyMusicXmlExportMetadata } from '../musicxml/musicXmlExportMetadata'
import type { SheetControlEvent, SheetVoiceEvent, SheetVoicePlan } from '../sheet/sheetTypes'
import {
  writeMidi,
  writeMultiTrackMidi,
  type MidiNote,
  type MultiTrackMidiControl,
  type MultiTrackMidiNote,
  type MultiTrackMidiTrack,
  type PedalChange,
} from './midiWriter'

export type TranskunSplitMode = 'overflow' | 'balanced' | 'light'
export type TranskunPostProcessStage = 'handSplit' | 'tempoKey' | 'quantize' | 'engrave'

export const TRANSKUN_TIME_SIGNATURES = [
  '4/4', '3/4', '2/4', '6/8', '12/8', '2/2', '9/8', '3/8',
  '5/4', '6/4', '7/4', '3/2', '4/2',
  '5/8', '7/8', '4/8', '8/8', '10/8', '11/8',
] as const
export type TranskunTimeSignature = (typeof TRANSKUN_TIME_SIGNATURES)[number]

export function parseTranskunTimeSignature(sig?: string): { beatsPerBar: number; beatUnit: number; barQuarters: number } {
  const m = String(sig ?? '').trim().match(/^(\d+)\s*\/\s*(\d+)$/)
  if (!m) return { beatsPerBar: 4, beatUnit: 4, barQuarters: 4 }
  const beatsPerBar = clamp(Math.round(Number(m[1])), 1, 16)
  const rawUnit = Math.round(Number(m[2]))
  const beatUnit = [1, 2, 4, 8, 16, 32].includes(rawUnit) ? rawUnit : 4
  return { beatsPerBar, beatUnit, barQuarters: (beatsPerBar * 4) / beatUnit }
}

export interface TranskunPostProcessOptions {
  title?: string
  handSize?: HandSizePreset
  splitMode?: TranskunSplitMode
  maxSpanSemitones?: number
  chordToleranceMs?: number
  beatsPerBar?: number
  beatUnit?: number
  bpm?: number
  key?: string
  feel?: 'auto' | 'slow'
  notation?: 'readable' | 'original'
  pedalMode?: 'auto' | 'bar' | 'detected'
  includeBackingInScore?: boolean
  restoreOctaves?: boolean
  minKeyBars?: number
}

export interface TranskunKeyChange {
  bar: number
  name: string
  fifths: number
  mode: 'major' | 'minor'
}

export interface TranskunPostProcessSummary {
  bpm: number
  beatsPerBar: number
  beatUnit?: number
  initialKey: string
  keyChanges: TranskunKeyChange[]
  barCount: number
  byBarPedal: boolean
  counts: {
    total: number
    rh: number
    lh: number
    backing: number
    scoreNotes: number
  }
}

export interface TranskunPostProcessResult {
  quantizedMidi: Uint8Array
  splitMidi: Uint8Array
  rawMidi: Uint8Array
  musicXml: string
  summary: TranskunPostProcessSummary
  pedalControlsTick?: MultiTrackMidiControl[]
}

export interface EditedTrackInput {
  name: string
  instrumentProgram?: number
  notes: ReadonlyArray<{ pitch: number; startUs: number; endUs: number; velocity: number }>
}

export interface EngraveEditedTracksOptions {
  title?: string
  bpm: number
  beatsPerBar: number
  beatUnit?: number
  key?: string
  pedalControlsTick?: ReadonlyArray<MultiTrackMidiControl>
  byBarPedal?: boolean
  minKeyBars?: number
}

export interface EngraveEditedTracksResult {
  quantizedMidi: Uint8Array
  musicXml: string
  summary: TranskunPostProcessSummary
  pedalControlsTick: MultiTrackMidiControl[]
}

export interface TempoGridResult {
  bpm: number
  beats: number[]
  anchor: number
  byBarPedal: boolean
  clock: (tSec: number) => number
  barToSeconds: (bar: number) => number
}

interface RowNote {
  id: string
  h: 0 | 1 | 2 // 0=LH, 1=RH, 2=Backing
  p: number
  a: number // seconds
  b: number // seconds
  v: number // 1..127
}

interface CleanEvent {
  h: 0 | 1
  p: number
  a: number // start tick (960 ppq)
  b: number // end tick (960 ppq)
  v: number
}

const PPQ = 960
const MAJOR_KEYS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'] as const
const MINOR_KEYS = ['Abm', 'Ebm', 'Bbm', 'Fm', 'Cm', 'Gm', 'Dm', 'Am', 'Em', 'Bm', 'F#m', 'C#m', 'G#m', 'D#m', 'A#m'] as const
const ALL_KEYS: readonly string[] = [...MAJOR_KEYS, ...MINOR_KEYS]
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88] as const
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17] as const

export const TRANSKUN_KEY_OPTIONS: readonly string[] = ['auto', ...MAJOR_KEYS]

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value))
}

function median(values: readonly number[]): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >>> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function mean(values: readonly number[]): number {
  if (!values.length) return 0
  let s = 0
  for (let i = 0; i < values.length; i += 1) s += values[i]
  return s / values.length
}

function keyInfo(name: string): { fifths: number; mode: 'major' | 'minor' } {
  const minorIdx = (MINOR_KEYS as readonly string[]).indexOf(name)
  if (minorIdx >= 0) return { fifths: minorIdx - 7, mode: 'minor' }
  const majorIdx = (MAJOR_KEYS as readonly string[]).indexOf(name)
  if (majorIdx >= 0) return { fifths: majorIdx - 7, mode: 'major' }
  return { fifths: 0, mode: 'major' }
}

function toMusicalSymbols(name: string): string {
  return name.replace(/b/g, '♭').replace(/#/g, '♯')
}

export function formatTranskunKeyOption(key: string): string {
  if (key === 'auto') return 'auto'
  const { fifths } = keyInfo(key)
  const idx = fifths + 7
  const major = toMusicalSymbols(MAJOR_KEYS[idx])
  const minor = toMusicalSymbols(MINOR_KEYS[idx])
  if (fifths > 0) return `${major} / ${minor} (${fifths}♯)`
  if (fifths < 0) return `${major} / ${minor} (${Math.abs(fifths)}♭)`
  return `${major} / ${minor}`
}

export function formatTranskunKeyLabel(key: string): string {
  if (key === 'auto') return 'auto'
  const { fifths } = keyInfo(key)
  const name = toMusicalSymbols(key)
  if (fifths > 0) return `${name} (${fifths}♯)`
  if (fifths < 0) return `${name} (${Math.abs(fifths)}♭)`
  return name
}

function scalePcs(fifths: number): number[] {
  return [0, 2, 4, 5, 7, 9, 11].map(k => ((7 * fifths + k) % 12 + 12) % 12)
}

function dot(a: readonly number[], b: readonly number[]): number {
  let s = 0
  for (let i = 0; i < a.length; i += 1) s += a[i] * b[i]
  return s
}

function rolledDot(hist: readonly number[], profile: readonly number[], tonic: number): number {
  let s = 0
  for (let pc = 0; pc < 12; pc += 1) {
    s += hist[pc] * profile[((pc - tonic) % 12 + 12) % 12]
  }
  return s
}

function gaussianSmooth(input: Float64Array, sigma: number): Float64Array {
  const radius = Math.max(1, Math.ceil(sigma * 3))
  const kernel: number[] = []
  let ksum = 0
  for (let i = -radius; i <= radius; i += 1) {
    const val = Math.exp(-(i * i) / (2 * sigma * sigma))
    kernel.push(val)
    ksum += val
  }
  for (let i = 0; i < kernel.length; i += 1) kernel[i] /= ksum
  const out = new Float64Array(input.length)
  for (let i = 0; i < input.length; i += 1) {
    let sum = 0
    for (let k = -radius; k <= radius; k += 1) {
      const idx = clamp(i + k, 0, input.length - 1)
      sum += input[idx] * kernel[k + radius]
    }
    out[i] = sum
  }
  return out
}

function trackBeatsDp(env: Float64Array, targetBpm: number): number[] {
  const period = clamp(Math.round((60 / targetBpm) * 100), 25, 200)
  const n = env.length
  if (n < period * 2) return []
  const meanEnv = (() => {
    let s = 0
    for (let i = 0; i < n; i += 1) s += env[i]
    return s / Math.max(1, n)
  })()
  const localScore = new Float64Array(n)
  for (let i = 0; i < n; i += 1) {
    localScore[i] = env[i] - meanEnv * 0.25
  }

  const dp = new Float64Array(n)
  const back = new Int32Array(n).fill(-1)
  const lo = Math.max(1, Math.round(period * 0.5))
  const hi = Math.min(n - 1, Math.round(period * 1.8))
  const tightness = 12

  for (let i = 0; i < n; i += 1) {
    let bestPrev = 0
    let bestIdx = -1
    const start = Math.max(0, i - hi)
    const end = i - lo
    for (let j = start; j <= end; j += 1) {
      const gap = i - j
      const pen = tightness * (Math.log(gap / period) ** 2)
      const val = dp[j] - pen
      if (val > bestPrev) {
        bestPrev = val
        bestIdx = j
      }
    }
    dp[i] = localScore[i] + bestPrev
    back[i] = bestIdx
  }

  let bestEnd = 0
  for (let i = Math.max(0, n - Math.round(period * 1.5)); i < n; i += 1) {
    if (dp[i] > dp[bestEnd]) bestEnd = i
  }
  const beats: number[] = []
  let idx = bestEnd
  while (idx >= 0) {
    beats.push(idx / 100)
    idx = back[idx]
  }
  beats.reverse()
  return beats
}

function estimateRawBpmFromEnvelope(env: Float64Array): number {
  // Autocorrelation over lags 28..150 (40..214 BPM at 100 Hz)
  const n = env.length
  let meanVal = 0
  for (let i = 0; i < n; i += 1) meanVal += env[i]
  meanVal /= Math.max(1, n)
  let bestLag = 63 // ~95 BPM
  let bestScore = -Infinity
  const maxLag = Math.min(150, Math.floor(n / 2))
  for (let lag = 28; lag <= maxLag; lag += 1) {
    let ac = 0
    for (let i = 0; i < n - lag; i += 1) {
      ac += (env[i] - meanVal) * (env[i + lag] - meanVal)
    }
    const bpm = 6000 / lag
    const prior = Math.exp(-0.5 * ((Math.log2(bpm / 95)) / 0.85) ** 2)
    const score = ac * prior
    if (score > bestScore) {
      bestScore = score
      bestLag = lag
    }
  }
  return 6000 / bestLag
}

function phaseCoherence(ts: readonly number[], aw: readonly number[], bpm: number): number {
  let re = 0
  let im = 0
  let wsum = 0
  const k = (4 * Math.PI * bpm) / 60
  for (let i = 0; i < ts.length; i += 1) {
    const angle = k * ts[i]
    re += aw[i] * Math.cos(angle)
    im += aw[i] * Math.sin(angle)
    wsum += aw[i]
  }
  return wsum > 0 ? Math.hypot(re, im) / wsum : 0
}

function bisectClosest(sorted: readonly number[], target: number): number {
  if (!sorted.length) return target
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (sorted[mid] < target) lo = mid + 1
    else hi = mid
  }
  if (lo === 0) return sorted[0]
  if (lo >= sorted.length) return sorted[sorted.length - 1]
  return Math.abs(sorted[lo - 1] - target) <= Math.abs(sorted[lo] - target) ? sorted[lo - 1] : sorted[lo]
}

function interp(x: number, xs: readonly number[], ys: readonly number[]): number {
  if (!xs.length) return x
  if (x <= xs[0]) return ys[0]
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1]
  let lo = 0
  let hi = xs.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (xs[mid] <= x) lo = mid
    else hi = mid
  }
  const t = (x - xs[lo]) / Math.max(1e-9, xs[lo + 1] - xs[lo])
  return ys[lo] + t * (ys[lo + 1] - ys[lo])
}

/**
 * Port of Transkun-PianoGame-Sustain.ipynb `split.py` tempo, beat-grid,
 * downbeat, and periodic bar-pedal detection.
 */
export function estimateTempoAndBeatGrid(
  played: ReadonlyArray<{ a: number; b: number; v: number; h: number }>,
  pedalReleasesSec: readonly number[],
  options: { manualBpm?: number; beatsPerBar?: number; beatUnit?: number; feel?: 'auto' | 'slow'; pedalMode?: 'auto' | 'bar' | 'detected' } = {},
): TempoGridResult {
  const beatsPerBar = options.beatsPerBar ?? 4
  const beatUnit = options.beatUnit ?? 4
  const meter = (beatsPerBar * 4) / beatUnit
  const feel = options.feel ?? 'auto'
  const pedalMode = options.pedalMode ?? 'auto'
  const manual = (options.manualBpm ?? 0) > 0

  const attacks: Array<[number, number]> = []
  const ordered = [...played].sort((x, y) => x.a - y.a)
  for (const n of ordered) {
    const w = Math.sqrt(clamp(n.b - n.a, 0.08, 2)) * (0.4 + n.v / 100)
    const weighted = w * (n.h === 0 ? 1.4 : 1)
    if (!attacks.length || n.a - attacks[attacks.length - 1][0] > 0.055) {
      attacks.push([n.a, weighted])
    } else {
      attacks[attacks.length - 1][1] += weighted
    }
  }

  if (!attacks.length) {
    const bpm = manual ? clamp(options.manualBpm!, 10, 400) : 120
    return {
      bpm,
      beats: [],
      anchor: 0,
      byBarPedal: pedalMode === 'bar',
      clock: t => Math.max(0, Math.round((t * bpm / 60) * PPQ)),
      barToSeconds: bar => ((bar - 1) * meter * 60) / bpm,
    }
  }

  const ts = attacks.map(a => a[0])
  const aw = attacks.map(a => Math.sqrt(a[1]))
  let bpm = manual ? clamp(options.manualBpm!, 10, 400) : 120
  let beats: number[] = []

  if (!manual) {
    const envLen = Math.max(200, Math.ceil(ts[ts.length - 1] * 100) + 200)
    const rawEnv = new Float64Array(envLen)
    for (let i = 0; i < ts.length; i += 1) {
      const idx = clamp(Math.round(ts[i] * 100), 0, envLen - 1)
      rawEnv[idx] += aw[i]
    }
    const env = gaussianSmooth(rawEnv, 2)

    let rawRate = 88
    if (ts.length >= 5) {
      rawRate = estimateRawBpmFromEnvelope(env)
      const tracked = trackBeatsDp(env, rawRate)
      if (tracked.length >= 4) {
        beats = tracked
        const diffs: number[] = []
        for (let i = 1; i < beats.length; i += 1) diffs.push(beats[i] - beats[i - 1])
        const medDiff = median(diffs)
        if (medDiff > 0) rawRate = 60 / medDiff
      } else {
        const iois: number[] = []
        for (let i = 1; i < ts.length; i += 1) iois.push(ts[i] - ts[i - 1])
        const medIoi = median(iois)
        rawRate = medIoi > 0 ? 60 / medIoi : 80
        while (rawRate < 55) rawRate *= 2
        while (rawRate > 145) rawRate /= 2
      }
    } else {
      const iois: number[] = []
      for (let i = 1; i < ts.length; i += 1) iois.push(ts[i] - ts[i - 1])
      const medIoi = median(iois)
      rawRate = medIoi > 0 ? 60 / medIoi : 80
      while (rawRate < 55) rawRate *= 2
      while (rawRate > 145) rawRate /= 2
    }

    const totalAw = aw.reduce((s, v) => s + v, 0) || 1
    const lengths: number[] = []
    for (let i = 1; i < ts.length; i += 1) lengths.push(ts[i] - ts[i - 1])

    const metric = (rate: number): number => {
      const u = 60 / rate
      let re = 0
      let im = 0
      for (let i = 0; i < ts.length; i += 1) {
        const angle = (4 * Math.PI * ts[i]) / u
        re += aw[i] * Math.cos(angle)
        im += aw[i] * Math.sin(angle)
      }
      const phase = Math.atan2(im, re) / (4 * Math.PI)
      let errSum = 0
      for (let i = 0; i < ts.length; i += 1) {
        const q = ts[i] / u - phase
        const err = Math.abs(2 * q - Math.round(2 * q)) / 2
        errSum += Math.min(err, 0.2) * aw[i]
      }
      let cost = (errSum / totalAw) * 2
      if (lengths.length) {
        let shortCnt = 0
        let longCnt = 0
        for (const l of lengths) {
          const ratio = l / u
          if (ratio < 0.31) shortCnt += 1
          if (ratio > 1.7) longCnt += 1
        }
        cost += 0.32 * (shortCnt / lengths.length) + 0.12 * (longCnt / lengths.length)
      }
      const targetCenter = feel === 'slow' ? 75 : 94
      cost += 0.24 * Math.abs(Math.log2(rate / targetCenter))
      if (feel === 'slow' && rate > 105) cost += 0.65
      if (rate > 149) cost += 0.19
      return cost
    }

    const candidates = [0.25, 0.5, 1, 2, 4]
      .map(m => rawRate * m)
      .filter(r => r >= 40 && r <= 210)
    let chosen = candidates.length ? candidates[0] : clamp(rawRate, 40, 210)
    let bestCost = Infinity
    for (const r of candidates) {
      const c = metric(r)
      if (c < bestCost) {
        bestCost = c
        chosen = r
      }
    }

    if (beats.length >= 4) {
      const stride = Math.round(rawRate / chosen)
      if (stride > 1) {
        let bestSub: number[] = beats
        let bestEnergy = -1
        for (let j = 0; j < stride; j += 1) {
          const sub: number[] = []
          let energy = 0
          for (let k = j; k < beats.length; k += stride) {
            sub.push(beats[k])
            const idx = clamp(Math.round(beats[k] * 100), 0, envLen - 1)
            energy += env[idx]
          }
          if (energy > bestEnergy) {
            bestEnergy = energy
            bestSub = sub
          }
        }
        beats = bestSub
      } else if (chosen > rawRate) {
        const mul = Math.max(2, Math.round(chosen / rawRate))
        const expanded: number[] = []
        for (let i = 0; i < beats.length - 1; i += 1) {
          for (let m = 0; m < mul; m += 1) {
            expanded.push(beats[i] + ((beats[i + 1] - beats[i]) * m) / mul)
          }
        }
        expanded.push(beats[beats.length - 1])
        beats = expanded
      }
    }
    bpm = Math.round(chosen * 100) / 100
  }

  bpm = clamp(bpm, 10, 400)
  let unit = 60 / bpm

  if (beats.length >= 4) {
    beats = beats.filter(b => b >= ts[0] - 0.1 && b <= ts[ts.length - 1] + 0.1)
    if (beats.length > 3) {
      const snapLimit = Math.min(0.065, 0.15 * unit)
      for (let j = 0; j < beats.length; j += 1) {
        const near = bisectClosest(ts, beats[j])
        if (Math.abs(near - beats[j]) < snapLimit) beats[j] = near
      }
      const span = beats[beats.length - 1] - beats[0]
      if (span > 0) {
        bpm = clamp(Math.round((60 / (span / (beats.length - 1))) * 100) / 100, 10, 400)
        unit = 60 / bpm
      }
    }
  }

  // Fine regular-grid BPM refinement when the performance is steady
  if (!manual && ts.length > 20 && ts[ts.length - 1] - ts[0] > 12) {
    const sampleStep = Math.max(1, Math.floor(ts.length / 2400))
    const subTs: number[] = []
    const subW: number[] = []
    for (let i = 0; i < ts.length; i += sampleStep) {
      subTs.push(ts[i])
      subW.push(1)
    }
    const loBpm = bpm * 0.965
    const hiBpm = bpm * 1.035
    let bestR = bpm
    let bestAmp = -1
    for (let i = 0; i <= 140; i += 1) {
      const r = loBpm + ((hiBpm - loBpm) * i) / 140
      const amp = phaseCoherence(subTs, subW, r)
      if (amp > bestAmp) {
        bestAmp = amp
        bestR = r
      }
    }
    if (bestAmp > 0.73) {
      const step = (hiBpm - loBpm) / 140
      const fineLo = bestR - step * 2
      const fineHi = bestR + step * 2
      let fineBest = bestR
      let fineAmp = bestAmp
      for (let i = 0; i <= 32; i += 1) {
        const r = fineLo + ((fineHi - fineLo) * i) / 32
        const amp = phaseCoherence(subTs, subW, r)
        if (amp > fineAmp) {
          fineAmp = amp
          fineBest = r
        }
      }
      bpm = Math.round(fineBest * 10000) / 10000
      unit = 60 / bpm
      beats = []
    }
  }

  const beatIndices = beats.map((_, i) => i)
  const base = (t: number): number => {
    if (beats.length < 4) return (t - ts[0]) / unit
    if (t < beats[0]) return (t - beats[0]) / unit
    if (t > beats[beats.length - 1]) return beats.length - 1 + (t - beats[beats.length - 1]) / unit
    return interp(t, beats, beatIndices)
  }

  const qs = ts.map(t => base(t))
  const slotStep = beatUnit === 8 ? 0.5 : 1
  const slotCount = Math.max(1, Math.round(meter / slotStep))
  const accent = new Array<number>(slotCount).fill(0)
  for (let i = 0; i < qs.length; i += 1) {
    for (let k = 0; k < slotCount; k += 1) {
      const target = k * slotStep
      const diff = (((qs[i] - target + meter / 2) % meter) + meter) % meter - meter / 2
      if (Math.abs(diff) < 0.13) accent[k] += aw[i]
    }
  }
  const totalAccent = accent.reduce((s, v) => s + v, 0) || 1
  const maxAccent = Math.max(...accent)
  let anchor = accent.indexOf(maxAccent) * slotStep
  if (beats.length < 4 || maxAccent - accent[0] < 0.12 * totalAccent) anchor = 0

  // Test pedal releases independently for periodic bar-pedal evidence
  const up = pedalReleasesSec.map(t => base(t))
  let phaseRe = 0
  let phaseIm = 0
  for (const q of qs) {
    phaseRe += Math.cos(4 * Math.PI * q)
    phaseIm += Math.sin(4 * Math.PI * q)
  }
  const phase = Math.atan2(phaseIm, phaseRe) / (4 * Math.PI)
  let bestCov = 0
  let bestPrec = 0
  let barPhase = anchor
  const qSpanBars = Math.max(1, (qs[qs.length - 1] - qs[0]) / meter)
  const phaseSlots = Math.max(1, Math.round(meter * 2))
  for (let slot = 0; slot < phaseSlots; slot += 1) {
    const x = phase + slot / 2
    const barsHit = new Set<number>()
    let hits = 0
    for (const u of up) {
      const err = (((u - x + meter / 2) % meter) + meter) % meter - meter / 2
      if (Math.abs(err) < 0.16) {
        hits += 1
        barsHit.add(Math.round((u - x) / meter))
      }
    }
    const cov = barsHit.size / qSpanBars
    const prec = up.length ? hits / up.length : 0
    if (cov > bestCov || (cov === bestCov && prec > bestPrec)) {
      bestCov = cov
      bestPrec = prec
      barPhase = x
    }
  }
  const periodic = pedalReleasesSec.length >= 6 && bestCov >= 0.69 && bestPrec >= 0.64
  if (periodic) anchor = barPhase
  const byBarPedal = pedalMode === 'bar' || (pedalMode === 'auto' && periodic)

  anchor += Math.floor((base(ts[0]) - anchor + 0.09) / meter) * meter

  const clock = (tSec: number): number => Math.max(0, Math.round((base(tSec) - anchor) * PPQ))
  const barToSeconds = (bar: number): number => {
    if (bar <= 1) return 0
    const q = (bar - 1) * meter + anchor
    if (beats.length < 4) return ts[0] + q * unit
    if (q < 0) return beats[0] + q * unit
    if (q > beats.length - 1) return beats[beats.length - 1] + (q - beats.length + 1) * unit
    return interp(q, beatIndices, beats)
  }

  return { bpm, beats, anchor, byBarPedal, clock, barToSeconds }
}

/**
 * Port of Transkun-PianoGame-Sustain.ipynb `split.py` 30-key global + segmental DP modulation detector.
 */
export function detectKeyChanges(
  events: ReadonlyArray<{ a: number; b: number; p: number; v: number; h: number }>,
  clock: (tSec: number) => number,
  meter: number,
  options: { key?: string; minKeyBars?: number } = {},
): TranskunKeyChange[] {
  const selected = options.key ?? 'auto'
  const minimum = Math.max(2, Math.min(12, Math.round(options.minKeyBars ?? 4)))
  if (!events.length) return [{ bar: 1, name: 'C', fifths: 0, mode: 'major' }]

  if (selected !== 'auto' && ALL_KEYS.includes(selected)) {
    const info = keyInfo(selected)
    return [{ bar: 1, name: selected, fifths: info.fifths, mode: info.mode }]
  }

  // Global estimate fallback
  const gHist = new Array<number>(12).fill(0)
  const gBass = new Array<number>(12).fill(0)
  const gTail = new Array<number>(12).fill(0)
  const finish = Math.max(...events.map(e => e.b))
  for (const n of events) {
    const pc = ((n.p % 12) + 12) % 12
    const w = Math.sqrt(clamp(n.b - n.a, 0.08, 2)) * (0.4 + n.v / 100)
    gHist[pc] += w
    if (n.h === 0) gBass[pc] += w
    if (n.b > finish - 1.2) gTail[pc] += w
  }
  const normalize = (arr: number[]) => {
    const sum = arr.reduce((s, v) => s + v, 0) || 1e-9
    for (let i = 0; i < arr.length; i += 1) arr[i] /= sum
  }
  normalize(gHist)
  normalize(gBass)
  normalize(gTail)

  let bestGlobal = 'C'
  let bestGlobalScore = -Infinity
  for (let i = 0; i < 15; i += 1) {
    const fifth = i - 7
    const sc = scalePcs(fifth)
    const pairs: Array<{ name: string; root: number; profile: readonly number[]; isMinor: boolean }> = [
      { name: MAJOR_KEYS[i], root: sc[0], profile: MAJOR_PROFILE, isMinor: false },
      { name: MINOR_KEYS[i], root: sc[5], profile: MINOR_PROFILE, isMinor: true },
    ]
    for (const pair of pairs) {
      let fit = 0
      for (const pc of sc) fit += gHist[pc]
      if (pair.isMinor) fit += 0.38 * gHist[(pair.root + 11) % 12]
      const score = 4 * fit + 0.23 * rolledDot(gHist, pair.profile, pair.root) + 0.22 * gBass[pair.root] + 0.19 * gTail[pair.root] - 0.012 * Math.abs(fifth)
      if (score > bestGlobalScore) {
        bestGlobalScore = score
        bestGlobal = pair.name
      }
    }
  }

  const barLen = PPQ * meter
  const count = Math.max(1, 1 + Math.max(...events.map(x => Math.floor((clock(x.a) + 55) / barLen))))
  if (count < 2 * minimum) {
    const info = keyInfo(bestGlobal)
    return [{ bar: 1, name: bestGlobal, fifths: info.fifths, mode: info.mode }]
  }

  const H: number[][] = Array.from({ length: count }, () => new Array<number>(12).fill(0))
  const B: number[][] = Array.from({ length: count }, () => new Array<number>(12).fill(0))
  const T: number[][] = Array.from({ length: count }, () => new Array<number>(12).fill(0))

  for (const x of events) {
    const tick = clock(x.a) + 55
    const barIdx = clamp(Math.floor(tick / barLen), 0, count - 1)
    const off = tick - barIdx * barLen
    const pc = ((x.p % 12) + 12) % 12
    const w = (0.35 + x.v / 110) * Math.sqrt(clamp(x.b - x.a, 0.07, 1.4))
    H[barIdx][pc] += w * (off < 170 ? 1.28 : 1)
    if (x.h === 0) B[barIdx][pc] += w * (off < 170 ? 2 : 1)
    if (off > barLen * 0.65) T[barIdx][pc] += w
  }

  const support = H.map(row => Math.min(row.reduce((s, v) => s + v, 0) / 3, 1))
  for (let i = 0; i < count; i += 1) {
    normalize(H[i])
    normalize(B[i])
    normalize(T[i])
  }

  const L = ALL_KEYS.length
  const quality: number[][] = Array.from({ length: count }, () => new Array<number>(L).fill(0))
  const fifthsList = ALL_KEYS.map(k => keyInfo(k).fifths)

  for (let j = 0; j < L; j += 1) {
    const k = ALL_KEYS[j]
    const info = keyInfo(k)
    const isMinor = info.mode === 'minor'
    const tonic = ((7 * info.fifths + (isMinor ? 9 : 0)) % 12 + 12) % 12
    const sc = scalePcs(info.fifths)
    const profile = isMinor ? MINOR_PROFILE : MAJOR_PROFILE
    const dom = (tonic + 7) % 12
    const leading = (tonic + 11) % 12

    for (let i = 0; i < count; i += 1) {
      let diatonic = 0
      for (const pc of sc) diatonic += H[i][pc]
      if (isMinor) diatonic += 0.22 * H[i][leading]
      let q = support[i] * (4.4 * diatonic + 0.22 * dot(H[i], profile.map((_, idx) => profile[((idx - tonic) % 12 + 12) % 12])) + 0.3 * B[i][tonic] + 0.1 * T[i][tonic] - 0.014 * Math.abs(info.fifths))
      if (i > 0) q += 0.9 * B[i - 1][dom] * B[i][tonic]
      if (i === 0) q += 0.7 * B[0][tonic]
      quality[i][j] = q
    }
  }

  const prefix: number[][] = Array.from({ length: count + 1 }, () => new Array<number>(L).fill(0))
  for (let i = 0; i < count; i += 1) {
    for (let j = 0; j < L; j += 1) prefix[i + 1][j] = prefix[i][j] + quality[i][j]
  }

  const dp: number[][] = Array.from({ length: count + 1 }, () => new Array<number>(L).fill(-Infinity))
  const links: Array<{ start: number[]; prev: number[] } | null> = new Array(count + 1).fill(null)
  const best = new Array<number>(L).fill(0)
  const start = new Array<number>(L).fill(0)
  const prev = new Array<number>(L).fill(-1)

  for (let end = minimum; end <= count; end += 1) {
    const cut = end - minimum
    if (cut >= minimum) {
      for (let j = 0; j < L; j += 1) {
        let winIdx = -1
        let winGain = -Infinity
        for (let p = 0; p < L; p += 1) {
          if (p === j) continue
          const sameFifth = fifthsList[p] === fifthsList[j] ? 1.7 : 0
          const pen = 3.0 + 0.085 * Math.abs(fifthsList[p] - fifthsList[j]) + sameFifth
          const gain = dp[cut][p] - pen - prefix[cut][j]
          if (gain > winGain) {
            winGain = gain
            winIdx = p
          }
        }
        if (winGain > best[j]) {
          best[j] = winGain
          start[j] = cut
          prev[j] = winIdx
        }
      }
    }
    for (let j = 0; j < L; j += 1) dp[end][j] = prefix[end][j] + best[j]
    links[end] = { start: [...start], prev: [...prev] }
  }

  const out: TranskunKeyChange[] = []
  let i = count
  let j = 0
  for (let idx = 1; idx < L; idx += 1) {
    if (dp[i][idx] > dp[i][j]) j = idx
  }
  while (i > 0) {
    const lk = links[i]
    if (!lk) break
    const name = ALL_KEYS[j]
    const info = keyInfo(name)
    out.push({ bar: lk.start[j] + 1, name, fifths: info.fifths, mode: info.mode })
    const nextI = lk.start[j]
    j = lk.prev[j]
    i = nextI
  }
  out.reverse()
  return out.length ? out : [{ bar: 1, name: bestGlobal, fifths: keyInfo(bestGlobal).fifths, mode: keyInfo(bestGlobal).mode }]
}

function refitCluster(group: RowNote[], maxSpan: number): void {
  group.sort((a, b) => a.p - b.p)
  let bestK = 0
  let bestCost = Infinity
  for (let k = 0; k <= group.length; k += 1) {
    let cost = 0
    const sides = [group.slice(0, k), group.slice(k)]
    for (let h = 0; h < 2; h += 1) {
      const ch = sides[h]
      if (!ch.length) continue
      const span = ch[ch.length - 1].p - ch[0].p
      cost += 10_000 * (Math.max(0, span - maxSpan) + Math.max(0, ch.length - 5)) + span * span * 0.04
      for (const n of ch) {
        cost += (n.h < 2 && n.h !== h ? 10 : 0) + 0.45 * Math.max(0, h ? 57 - n.p : n.p - 63)
      }
    }
    if (cost < bestCost) {
      bestCost = cost
      bestK = k
    }
  }
  for (let i = 0; i < group.length; i += 1) {
    group[i].h = i >= bestK ? 1 : 0
  }
}

function applyBarPedalToMusicXml(musicXml: string): string {
  // Strip existing pedal directions
  let xml = musicXml.replace(/<direction\b[^>]*>(?:(?!<\/direction>).)*?<pedal\b[\s\S]*?<\/direction>\s*/g, '')
  // Update metronome per-minute text to match sound tempo if present
  xml = xml.replace(/(<direction\b[^>]*>[\s\S]*?<per-minute>)[^<]*(<\/per-minute>[\s\S]*?<sound\b[^>]*tempo="([^"]+)"[\s\S]*?<\/direction>)/g, '$1$3$2')

  const partMatches = [...xml.matchAll(/<part\s+id="[^"]*">[\s\S]*?<\/part>/g)]
  if (!partMatches.length) return xml
  const lastMatch = partMatches[partMatches.length - 1]
  const partStart = lastMatch.index ?? 0
  const partText = lastMatch[0]

  const startMarker = '<direction placement="below"><direction-type><pedal type="start" line="yes" sign="no"/></direction-type><sound damper-pedal="yes"/></direction>'
  const stopMarker = '<direction placement="below"><direction-type><pedal type="stop" line="yes" sign="no"/></direction-type><sound damper-pedal="no"/></direction>'

  const updatedPart = partText.replace(/<measure\b[^>]*>[\s\S]*?<\/measure>/g, measure => {
    let m = measure
    const firstBody = m.search(/<(?:note|forward|backup)\b/)
    if (firstBody >= 0) {
      m = `${m.slice(0, firstBody)}${startMarker}${m.slice(firstBody)}`
    }
    const rightBarline = m.indexOf('<barline location="right"')
    if (rightBarline >= 0) {
      m = `${m.slice(0, rightBarline)}${stopMarker}${m.slice(rightBarline)}`
    } else {
      m = m.replace(/<\/measure>$/, `${stopMarker}</measure>`)
    }
    return m
  })

  return `${xml.slice(0, partStart)}${updatedPart}${xml.slice(partStart + partText.length)}`
}

interface RefinedNoteRow {
  h: 0 | 1
  p: number
  a: number
  b: number
  v: number
  t: number
}

function refineVoicesAndEvents(
  clean: CleanEvent[],
  played: RowNote[],
  plans: SheetVoicePlan[],
  clock: (tSec: number) => number,
  meter: number,
  maxSpan: number,
  pedalIntervalsTick: ReadonlyArray<[number, number]>,
  restoreOctaves: boolean,
): { refinedNotes: CleanEvent[]; revisedPlans: SheetVoicePlan[] } {
  const srcByPitch = new Map<number, Array<{ tick: number; v: number }>>()
  for (const n of played) {
    const list = srcByPitch.get(n.p) ?? []
    list.push({ tick: clock(n.a), v: n.v })
    srcByPitch.set(n.p, list)
  }

  const groups = new Map<number, RefinedNoteRow[]>()
  const sortedClean = [...clean].sort((x, y) => x.a - y.a || x.p - y.p)
  for (const e of sortedClean) {
    const q = srcByPitch.get(e.p)
    let rawTick = e.a
    let vel = e.v
    if (q && q.length) {
      let bestIdx = 0
      let bestDiff = Math.abs(q[0].tick - e.a)
      for (let i = 1; i < q.length; i += 1) {
        const d = Math.abs(q[i].tick - e.a)
        if (d < bestDiff) {
          bestDiff = d
          bestIdx = i
        }
      }
      if (bestDiff <= 300) {
        const popped = q.splice(bestIdx, 1)[0]
        rawTick = popped.tick
        vel = popped.v
      }
    }
    const list = groups.get(e.a) ?? []
    list.push({ h: e.h, p: e.p, a: e.a, b: e.b, v: vel, t: rawTick })
    groups.set(e.a, list)
  }

  const times = [...groups.keys()].sort((a, b) => a - b)
  const allRows: RefinedNoteRow[] = []
  for (const t of times) {
    for (const r of groups.get(t)!) allRows.push(r)
  }
  const positions = allRows.map(r => r.a)
  const lowerBound = (target: number) => {
    let lo = 0
    let hi = positions.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (positions[mid] < target) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  const upperBound = (target: number) => {
    let lo = 0
    let hi = positions.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (positions[mid] <= target) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  // Local velocity-separation re-split around middle register
  const halfWidth = meter * PPQ * 3
  for (const a of times) {
    const g = groups.get(a)!.sort((x, y) => x.p - y.p)
    const l1 = lowerBound(a - halfWidth)
    const r1 = lowerBound(a)
    const l2 = upperBound(a)
    const r2 = upperBound(a + halfWidth)
    const lhVels: number[] = []
    const rhVels: number[] = []
    for (let i = l1; i < r1; i += 1) {
      if (allRows[i].h === 0) lhVels.push(allRows[i].v)
      else rhVels.push(allRows[i].v)
    }
    for (let i = l2; i < r2; i += 1) {
      if (allRows[i].h === 0) lhVels.push(allRows[i].v)
      else rhVels.push(allRows[i].v)
    }
    if (Math.min(lhVels.length, rhVels.length) < 6) continue
    const lo = median(lhVels)
    const hi = median(rhVels)
    if (hi - lo < 12) continue

    let bestK = 0
    let bestCost = 1e9
    for (let k = 0; k <= g.length; k += 1) {
      let s = 0
      let valid = true
      const parts = [g.slice(0, k), g.slice(k)]
      for (let h = 0; h < 2; h += 1) {
        const ch = parts[h]
        if (!ch.length) continue
        if (ch.length > 5 || ch[ch.length - 1].p - ch[0].p > maxSpan) {
          valid = false
          break
        }
        for (const row of ch) {
          const z = clamp((row.v - (lo + hi) / 2) / ((hi - lo) / 2), -2, 2)
          s += (row.h !== h ? 1.15 : 0) + (0.5 - h) * z + 0.16 * Math.max(0, h ? 57 - row.p : row.p - 63)
        }
      }
      if (!valid) continue
      if (k > 0 && k < g.length) {
        s -= Math.min(1.8, Math.max(0, (g[k].v - g[k - 1].v - 6) / 8))
      }
      if (s < bestCost) {
        bestCost = s
        bestK = k
      }
    }
    if (bestCost < 1e6) {
      for (let i = 0; i < g.length; i += 1) g[i].h = i >= bestK ? 1 : 0
    }
  }

  // Track regular solo runs across the middle register
  const runs: RefinedNoteRow[][] = []
  for (const a of times) {
    const g = groups.get(a)!
    if (g.length !== 1) {
      runs.push([])
      continue
    }
    const n = g[0]
    let run = runs.length ? runs[runs.length - 1] : []
    const last = run.length ? run[run.length - 1] : null
    const prev = run.length > 1 ? run[run.length - 2] : null
    if (!last || a - last.a > 720 || Math.abs(n.p - last.p) > 9 || (prev && a - last.a !== last.a - prev.a)) {
      run = []
      runs.push(run)
    }
    run.push(n)
  }
  for (const run of runs) {
    if (run.length < 2) continue
    const ps = run.map(n => n.p)
    const minP = Math.min(...ps)
    const maxP = Math.max(...ps)
    const sortedAsc = ps.every((p, idx) => idx === 0 || p >= ps[idx - 1])
    if (run.length >= 5 && ps[0] <= 48 && maxP <= 72 && run[1].h === 0) {
      for (const n of run) n.h = 0
    } else if (run.length >= 5 && ps[0] >= 76 && minP >= 57 && run[1].h === 1) {
      for (const n of run) n.h = 1
    } else if (run.length >= 2 && run.length <= 4 && sortedAsc && ps[0] <= 58 && ps[ps.length - 1] <= 69 && run[0].h === 0) {
      const maxStep = Math.max(...ps.slice(1).map((p, idx) => p - ps[idx]))
      if (ps[1] - ps[0] >= 4 && run[0].v <= 56 && run[1].v - run[0].v <= 26 && run[1].a - run[0].a >= 360) {
        for (const n of run) n.h = 0
      } else if (run.length >= 3 && maxStep <= 3 && Math.min(...run.map(n => n.v)) >= 60 && run[run.length - 1].h === 1) {
        for (const n of run) n.h = 1
      }
    }
  }

  // Repeated voicing surrounded by same hand belongs to accompaniment
  for (let i = 1; i < times.length - 1; i += 1) {
    const a = times[i]
    const g = groups.get(a)!
    if (g.length < 2 || g.length > 5) continue
    const minP = Math.min(...g.map(n => n.p))
    const maxP = Math.max(...g.map(n => n.p))
    const minV = Math.min(...g.map(n => n.v))
    const maxV = Math.max(...g.map(n => n.v))
    if (maxP - minP > maxSpan || maxV - minV > 9) continue
    const pitches = new Set(g.map(n => n.p))
    for (const h of [0, 1] as const) {
      const flanks = [groups.get(times[i - 1])!, groups.get(times[i + 1])!]
      const flanked = flanks.every(fl => fl.some(n => n.h === h && g.some(m => Math.abs(n.p - m.p) <= 7)))
      if (!flanked) continue
      let support = 0
      for (let k = Math.max(0, i - 8); k < Math.min(times.length, i + 9); k += 1) {
        if (k === i || Math.abs(times[k] - a) > meter * PPQ) continue
        const handNotes = groups.get(times[k])!.filter(n => n.h === h)
        if (handNotes.length === pitches.size && handNotes.every(n => pitches.has(n.p))) {
          support += 1
        }
      }
      if (support >= 2) {
        for (const n of g) n.h = h
        break
      }
    }
  }

  // Detect upper octave or held-bass chord carry
  for (let i = 0; i < times.length; i += 1) {
    const a = times[i]
    const g = [...groups.get(a)!].sort((x, y) => x.p - y.p)
    if (g.length < 2) continue
    const right = g.filter(n => n.h === 1)
    const left = g.filter(n => n.h === 0)
    if (!right.length || !left.length) continue
    const edge = left[left.length - 1]
    const span = right[right.length - 1].p - edge.p
    if (span > maxSpan || right.length >= 5) continue
    const adjTimes: number[] = []
    for (let k = Math.max(0, i - 3); k < Math.min(times.length, i + 4); k += 1) {
      if (k !== i && Math.abs(times[k] - a) <= 1440) adjTimes.push(times[k])
    }
    const doubles = adjTimes.some(t => {
      const ag = groups.get(t)!
      const maxAdjP = Math.max(...ag.map(n => n.p))
      return ag.some(n => n.h === 1 && n.p === maxAdjP - 12)
    })
    const combined = new Set([edge.p, ...right.map(n => n.p)])
    const repeats = adjTimes.some(t => {
      const rh = groups.get(t)!.filter(n => n.h === 1)
      return rh.length === combined.size && rh.every(n => combined.has(n.p))
    })
    const octave = span === 12 && edge.p >= 60 && (repeats || (doubles && left.length === 1) || (left.length > 1 && edge.v - left[left.length - 2].v >= 8))
    const held = left.length === 2 && left[0].p <= 51 && edge.p - left[0].p >= 7 && left[0].b - a >= 2400 && right[0].b - a <= 720 && right.length >= 2 && span <= 10 && right[0].v - edge.v <= 6
    if (octave || held) {
      edge.h = 1
      const endSet = new Set(right.map(n => n.b))
      if (endSet.size === 1) edge.b = right[0].b
    }
  }

  // Track grace-note clusters so they remain indivisible
  const lockedTicks = new Set<number>()
  const originalByTick = new Map<number, Array<{ h: 0 | 1; e: SheetVoiceEvent }>>()
  for (const plan of plans) {
    const h: 0 | 1 = plan.staff === 2 ? 0 : 1
    for (const e of plan.events) {
      const list = originalByTick.get(e.startTick) ?? []
      list.push({ h, e })
      originalByTick.set(e.startTick, list)
      if (e.graceNotes?.length) lockedTicks.add(e.startTick)
    }
  }

  // Legato gap fill & expressive micro-onset
  const resultNotes: CleanEvent[] = []
  const notationEndMap = new Map<string, { start: number; end: number }>()
  for (const h of [0, 1] as const) {
    const seq = times.filter(a => groups.get(a)!.some(n => n.h === h))
    for (let idx = 0; idx < seq.length; idx += 1) {
      const a = seq[idx]
      const c = idx + 1 < seq.length ? seq[idx + 1] : null
      const g = groups.get(a)!.filter(n => n.h === h)
      for (const row of g) {
        const gap = c !== null ? c - a : 0
        let b = row.b
        if (c !== null && gap >= 240 && gap <= meter * PPQ && b - a >= 240 && b - a < gap && (gap <= PPQ || b - a >= gap * 0.6)) {
          b = c
        }
        const upperLimit = c !== null ? Math.min(b, c) - 40 : b - 40
        const start = groups.get(a)!.length >= 2 && row.t - a >= 50 && row.t - a <= 280 && row.t < upperLimit ? row.t : a
        if (!lockedTicks.has(a)) {
          resultNotes.push({ h, p: row.p, a: start, b: Math.max(start + 1, b), v: row.v })
          notationEndMap.set(`${h}:${row.p}:${a}`, { start, end: Math.max(a + 1, b) })
        }
      }
    }
  }
  for (const e of clean) {
    if (lockedTicks.has(e.a)) resultNotes.push(e)
  }

  // Prevent same-pitch overlaps inside each hand
  const following = new Map<string, number>()
  const revIdx = [...resultNotes.keys()].sort((i, j) => resultNotes[j].a - resultNotes[i].a)
  for (const idx of revIdx) {
    const n = resultNotes[idx]
    const k = `${n.h}:${n.p}`
    const nextStart = following.get(k)
    const end = nextStart !== undefined ? Math.max(n.a + 1, Math.min(n.b, nextStart)) : n.b
    resultNotes[idx] = { ...n, b: end }
    following.set(k, n.a)
  }

  // Rebuild voice lanes
  const voices: Record<0 | 1, SheetVoiceEvent[][]> = { 0: [], 1: [] }
  const pushEvent = (h: 0 | 1, event: SheetVoiceEvent) => {
    for (const lane of voices[h]) {
      if (lane[lane.length - 1].endTick <= event.startTick) {
        lane.push(event)
        return
      }
    }
    voices[h].push([event])
  }

  const sortedOrigTicks = [...originalByTick.keys()].sort((a, b) => a - b)
  for (const a of sortedOrigTicks) {
    const items = originalByTick.get(a)!
    if (lockedTicks.has(a)) {
      for (const item of items) pushEvent(item.h, { ...item.e, pitches: [...item.e.pitches] })
      continue
    }
    const gAll = groups.get(a) ?? []
    for (const h of [0, 1] as const) {
      const g = gAll.filter(n => n.h === h).sort((x, y) => x.p - y.p)
      if (!g.length) continue
      const buckets = new Map<number, Array<{ p: number; v: number; start: number }>>()
      for (const row of g) {
        const mapped = notationEndMap.get(`${h}:${row.p}:${a}`) ?? { start: a, end: row.b }
        const list = buckets.get(mapped.end) ?? []
        list.push({ p: row.p, v: row.v, start: mapped.start })
        buckets.set(mapped.end, list)
      }
      const bucketEnds = [...buckets.keys()].sort((x, y) => y - x)
      const maxOrigEnd = items.reduce((m, it) => Math.max(m, it.e.endTick), 0)
      for (const end of bucketEnds) {
        const ch = buckets.get(end)!
        const ps = ch.map(c => c.p)
        const matching = items.find(it => it.h === h && it.e.pitches.length === ps.length && [...it.e.pitches].sort((x, y) => x - y).every((p, idx) => p === ps[idx]))
        const ev: SheetVoiceEvent = {
          ...(matching ? { ...matching.e } : {}),
          startTick: a,
          endTick: Math.max(a + 1, end),
          channel: h,
          velocity: Math.round(mean(ch.map(c => c.v))),
          pitches: ps,
          sourceTrackIndexes: [1 - h],
        }
        if (end > maxOrigEnd) delete ev.staccato
        if (ch.length > 1) {
          const starts = ch.map(c => c.start)
          if (Math.max(...starts) - Math.min(...starts) >= 50) {
            ev.arpeggiate = ch[ch.length - 1].start >= ch[0].start ? 'up' : 'down'
          }
        }
        pushEvent(h, ev)
      }
    }
  }

  // Sustain rest extension when CC64 holds through trailing gap within a measure
  const barLen = meter * PPQ
  const pedalHolds = (a: number, b: number) => pedalIntervalsTick.some(([l, r]) => l <= a + 120 && r >= b - 90)
  for (const h of [0, 1] as const) {
    for (const lane of voices[h]) {
      for (let i = 0; i < lane.length; i += 1) {
        const ev = lane[i]
        if (ev.graceNotes?.length || ev.staccato || ev.arpeggiate) continue
        const barEnd = (Math.floor(ev.startTick / barLen) + 1) * barLen
        const nextTick = i + 1 < lane.length ? lane[i + 1].startTick : barEnd
        const targetEnd = Math.min(barEnd, nextTick)
        const d = ev.endTick - ev.startTick
        if (targetEnd <= ev.endTick || targetEnd - ev.endTick < 120) continue
        if (!pedalHolds(ev.startTick, targetEnd)) continue
        const maxP = Math.max(...ev.pitches)
        const rem = barEnd - ev.startTick
        const toBarEnd = targetEnd === barEnd
        const shouldExtend =
          (toBarEnd && (d >= 960 || (h === 0 && d >= 480 && rem <= 2400 && maxP <= 60)))
          || (!toBarEnd && targetEnd - ev.startTick <= 1440 && d >= 480 && (h === 1 || ev.pitches.length >= 2))
          || (!toBarEnd && d >= 960 && ev.pitches.length >= 2)
        if (shouldExtend) {
          ev.endTick = targetEnd
        }
      }
    }
  }

  // Repeated bass-octave restoration (sustain.py)
  if (restoreOctaves && maxSpan >= 12) {
    const bassEvents: SheetVoiceEvent[] = []
    for (const lane of voices[0]) {
      for (const ev of lane) bassEvents.push(ev)
    }
    bassEvents.sort((a, b) => a.startTick - b.startTick)

    const octaveRuns: SheetVoiceEvent[][] = []
    for (const ev of bassEvents) {
      const ps = [...ev.pitches].sort((a, b) => a - b)
      const d = ev.endTick - ev.startTick
      const isCandidate = ps.length >= 1 && ps[0] <= 48 && d >= 240 && d <= 960
        && (ps.length === 1 || (ps.length === 2 && ps[1] === ps[0] + 12))
      if (!isCandidate) {
        octaveRuns.push([])
        continue
      }
      let run = octaveRuns.length ? octaveRuns[octaveRuns.length - 1] : []
      const last = run.length ? run[run.length - 1] : null
      if (!last || Math.min(...last.pitches) !== ps[0] || last.endTick !== ev.startTick) {
        run = []
        octaveRuns.push(run)
      }
      run.push(ev)
    }

    for (const run of octaveRuns) {
      if (run.length < 6) continue
      const known = run
        .map((ev, idx) => (ev.pitches.length === 2 ? idx : -1))
        .filter(idx => idx >= 0)
      if (known.length < 4 || known.length < 0.45 * run.length) continue
      for (let k = 0; k < run.length; k += 1) {
        if (run[k].pitches.length !== 1) continue
        if (Math.min(...known.map(j => Math.abs(k - j))) > 3) continue
        const ev = run[k]
        if (ev.graceNotes?.length || ev.arpeggiate) continue
        const p = ev.pitches[0]
        const upper = p + 12
        const conflict = resultNotes.some(rn => rn.p === upper && rn.a < ev.endTick && rn.b > ev.startTick)
        if (conflict) continue
        ev.pitches = [p, upper]
        resultNotes.push({ h: 0, p: upper, a: ev.startTick, b: ev.endTick, v: ev.velocity })
      }
    }
  }

  const revisedPlans: SheetVoicePlan[] = []
  for (const h of [1, 0] as const) {
    const template = plans.find(plan => plan.staff === (2 - h))
    voices[h].forEach((lane, idx) => {
      if (!lane.length) return
      revisedPlans.push({
        id: revisedPlans.length + 1,
        staff: 2 - h,
        clef: h === 1 ? 'treble' : 'bass',
        name: `${h === 1 ? 'RH' : 'LH'} Voice ${idx + 1}`,
        channel: h,
        program: 0,
        events: lane,
        controls: template?.controls ?? [],
        programs: template?.programs ?? [{ tick: 0, program: 0, channel: h }],
        pitchBends: template?.pitchBends ?? [],
      })
    })
  }

  return { refinedNotes: resultNotes, revisedPlans }
}

/**
 * Full Transkun -> PianoGame post-processing pipeline ported from
 * `Transkun-PianoGame-Sustain.ipynb` Cell 4.
 */
export function postProcessTranscription(
  notes: readonly MidiNote[],
  pedal: readonly PedalChange[],
  sampleRate: number,
  options: TranskunPostProcessOptions = {},
  onStage?: (stage: TranskunPostProcessStage) => void,
): TranskunPostProcessResult {
  const safeRate = Math.max(1, sampleRate)
  const handSize = options.handSize ?? 'M'
  const splitMode = options.splitMode ?? 'overflow'
  const maxSpan = clamp(Math.round(options.maxSpanSemitones ?? 12), 7, 14)
  const chordTolMs = clamp(options.chordToleranceMs ?? 38, 10, 80)
  const beatsPerBar = options.beatsPerBar ?? 4
  const beatUnit = options.beatUnit ?? 4
  const meter = (beatsPerBar * 4) / beatUnit
  const feel = options.feel ?? 'auto'
  const notation = options.notation ?? 'readable'
  const pedalMode = options.pedalMode ?? 'auto'
  const includeBacking = Boolean(options.includeBackingInScore)
  const restoreOctaves = options.restoreOctaves !== false
  const minKeyBars = clamp(Math.round(options.minKeyBars ?? 4), 2, 12)

  const rawMidi = writeMidi([...notes], [...pedal], safeRate)
  if (!notes.length) {
    return {
      quantizedMidi: rawMidi,
      splitMidi: rawMidi,
      rawMidi,
      musicXml: '',
      summary: {
        bpm: options.bpm && options.bpm > 0 ? options.bpm : 120,
        beatsPerBar,
        beatUnit,
        initialKey: 'C',
        keyChanges: [{ bar: 1, name: 'C', fifths: 0, mode: 'major' }],
        barCount: 0,
        byBarPedal: false,
        counts: { total: 0, rh: 0, lh: 0, backing: 0, scoreNotes: 0 },
      },
    }
  }

  // Stage 1: Smart hand split (LH / RH / Backing)
  onStage?.('handSplit')
  const sortedRaw = [...notes].sort((a, b) => a.onsetSample - b.onsetSample || a.pitch - b.pitch)
  const splitInput = sortedRaw.map((n, i) => ({
    id: String(i),
    noteId: n.pitch,
    start: Math.round((n.onsetSample / safeRate) * 1_000_000),
    end: Math.round(((n.onsetSample + Math.max(1, n.durationSample)) / safeRate) * 1_000_000),
    velocity: clamp(Math.round(n.velocity), 1, 127),
  }))
  const ccInput: CustomHandSplitControlChange[] = pedal
    .map(p => ({
      controllerNumber: 64,
      timeUs: Math.round((p.sample / safeRate) * 1_000_000),
      value: p.on ? 127 : 0,
    }))
    .sort((a, b) => a.timeUs - b.timeUs)

  const splitRes = splitHandsSmart(splitInput, ccInput, {
    handSize,
    mode: splitMode,
    maxSpanSemitones: maxSpan,
    chordToleranceMs: chordTolMs,
  })

  const rows: RowNote[] = sortedRaw.map((n, i) => {
    const id = String(i)
    const role = splitRes.assignments[id]
    const h: 0 | 1 | 2 = role === 'left' ? 0 : role === 'right' ? 1 : 2
    const a = n.onsetSample / safeRate
    const b = (n.onsetSample + Math.max(1, n.durationSample)) / safeRate
    return { id, h, p: n.pitch, a, b, v: clamp(Math.round(n.velocity), 1, 127) }
  })

  const played: RowNote[] = includeBacking
    ? rows.map(r => ({ ...r }))
    : rows.filter(r => r.h < 2).map(r => ({ ...r }))
  if (!played.length) {
    for (const r of rows) played.push({ ...r, h: r.p < 60 ? 0 : 1 })
  }
  if (includeBacking) {
    const clusterGap = Math.max(0.12, chordTolMs / 1000)
    const clusters: RowNote[][] = []
    for (const n of played) {
      if (!clusters.length || n.a - clusters[clusters.length - 1][0].a > clusterGap) clusters.push([])
      clusters[clusters.length - 1].push(n)
    }
    for (const g of clusters) {
      const hasBack = g.some(n => n.h === 2)
      const lhPs = g.filter(n => n.h === 0).map(n => n.p)
      const rhPs = g.filter(n => n.h === 1).map(n => n.p)
      const lhOver = lhPs.length > 1 && Math.max(...lhPs) - Math.min(...lhPs) > maxSpan
      const rhOver = rhPs.length > 1 && Math.max(...rhPs) - Math.min(...rhPs) > maxSpan
      if (hasBack || lhOver || rhOver) refitCluster(g, maxSpan)
    }
  }

  // Stage 2: Tempo, beat grid, downbeat & key detection
  onStage?.('tempoKey')
  const pedalReleasesSec = pedal.filter(p => !p.on).map(p => p.sample / safeRate)
  const tempoGrid = estimateTempoAndBeatGrid(played, pedalReleasesSec, {
    manualBpm: options.bpm,
    beatsPerBar,
    beatUnit,
    feel,
    pedalMode,
  })
  const keyChanges = detectKeyChanges(played, tempoGrid.clock, meter, {
    key: options.key,
    minKeyBars,
  })

  const pedalControlsPerformance: MultiTrackMidiControl[] = pedal
    .map(p => ({
      tick: Math.max(0, Math.round((p.sample / safeRate) * PPQ * (tempoGrid.bpm / 60))),
      controller: 64,
      value: p.on ? 127 : 0,
    }))
    .sort((a, b) => a.tick - b.tick)

  const perfKeyChanges = keyChanges.map(kc => ({
    tick: Math.max(0, Math.round(tempoGrid.barToSeconds(kc.bar) * PPQ * (tempoGrid.bpm / 60))),
    fifths: kc.fifths,
    mode: kc.mode,
  }))
  const quantKeyChanges = keyChanges.map(kc => ({
    tick: Math.round((kc.bar - 1) * meter * PPQ),
    fifths: kc.fifths,
    mode: kc.mode,
  }))

  const toPerfNotes = (h: 0 | 1 | 2): MultiTrackMidiNote[] =>
    rows
      .filter(n => n.h === h)
      .map(n => {
        const startTick = Math.max(0, Math.round(n.a * PPQ * (tempoGrid.bpm / 60)))
        const endTick = Math.max(startTick + 1, Math.round(n.b * PPQ * (tempoGrid.bpm / 60)))
        return { pitch: n.p, startTick, endTick, velocity: n.v }
      })

  const splitTracks = [
    { name: 'Right Hand', channel: 1, program: 0, notes: toPerfNotes(1), controls: pedalControlsPerformance },
    { name: 'Left Hand', channel: 0, program: 0, notes: toPerfNotes(0), controls: pedalControlsPerformance },
  ]
  const backingNotes = toPerfNotes(2)
  if (backingNotes.length) {
    splitTracks.push({ name: 'Backing', channel: 2, program: 0, notes: backingNotes, controls: pedalControlsPerformance })
  }
  const splitMidi = writeMultiTrackMidi({
    title: options.title,
    ppq: PPQ,
    bpm: tempoGrid.bpm,
    beatsPerBar,
    beatUnit,
    keyChanges: perfKeyChanges,
    tracks: splitTracks,
  })

  // Stage 3: Adaptive readable onset/duration quantization
  onStage?.('quantize')
  const engraved: CleanEvent[] = []
  const tolSec = chordTolMs / 1000
  for (const h of [0, 1] as const) {
    const groups: RowNote[][] = []
    for (const n of played) {
      if (n.h !== h) continue
      const last = groups.length ? groups[groups.length - 1] : null
      if (!last || n.a - last[0].a > tolSec || last.some(x => x.p === n.p)) {
        groups.push([])
      }
      groups[groups.length - 1].push(n)
    }
    const starts = groups.map(g => tempoGrid.clock(g[0].a))
    const snapped: number[] = []
    for (let j = 0; j < starts.length; j += 1) {
      const t = starts[j]
      const dPrev = j > 0 ? t - starts[j - 1] : 9999
      const dNext = j + 1 < starts.length ? starts[j + 1] - t : 9999
      const dist = Math.min(dPrev, dNext)
      let grid = dist >= 340 && Math.abs(t - Math.round(t / 480) * 480) <= 125
        ? 480
        : dist >= 195 ? 240 : 1
      if (dist < 400 && Math.round(t / 320) % 3 !== 0 && Math.abs(t - Math.round(t / 320) * 320) < 45) {
        grid = 320
      }
      let x = Math.round(t / grid) * grid
      if ((snapped.length && x <= snapped[snapped.length - 1]) || (j + 1 < starts.length && x >= starts[j + 1])) {
        x = t
      }
      snapped.push(x)
    }
    const nextPitch = new Map<number, number>()
    for (let j = groups.length - 1; j >= 0; j -= 1) {
      const a = snapped[j]
      const gap = j + 1 < groups.length ? snapped[j + 1] - a : 960
      for (const n of groups[j]) {
        let length = Math.max(1, tempoGrid.clock(n.b) - starts[j])
        if (gap <= 960 && length >= 0.38 * gap && length <= 1.22 * gap) length = gap
        else if (gap >= 450 && length < 450) length = 480
        else if (gap >= 215 && length < 215) length = 240
        else if (Math.abs(length - Math.round(length / 480) * 480) <= 115) length = Math.max(240, Math.round(length / 480) * 480)
        const nextP = nextPitch.get(n.p)
        const b = nextP !== undefined ? Math.min(a + length, nextP) : a + length
        nextPitch.set(n.p, a)
        engraved.push({ h, p: n.p, a, b: Math.max(a + 1, b), v: n.v })
      }
    }
  }

  const alignedEvents: CleanEvent[] = notation === 'readable'
    ? engraved
    : played.map(n => {
        const a = tempoGrid.clock(n.a)
        return { h: n.h as 0 | 1, p: n.p, a, b: Math.max(a + 1, tempoGrid.clock(n.b)), v: n.v }
      })

  const barTicks = Math.max(1, Math.round(PPQ * meter))
  const maxAlignedEnd = alignedEvents.reduce((m, e) => Math.max(m, e.b), barTicks)
  const barCountEst = Math.max(1, Math.ceil(maxAlignedEnd / barTicks))
  const pedalControlsTick: MultiTrackMidiControl[] = tempoGrid.byBarPedal
    ? Array.from({ length: barCountEst }, (_, bar) => ([
        { tick: bar * barTicks, controller: 64, value: 127 },
        { tick: (bar + 1) * barTicks - 1, controller: 64, value: 0 },
      ])).flat()
    : pedal.map(p => ({
        tick: tempoGrid.clock(p.sample / safeRate),
        controller: 64,
        value: p.on ? 127 : 0,
      })).sort((a, b) => a.tick - b.tick)

  const alignedMidi = writeMultiTrackMidi({
    title: options.title,
    ppq: PPQ,
    bpm: tempoGrid.bpm,
    beatsPerBar,
    beatUnit,
    keyChanges: quantKeyChanges,
    tracks: [
      {
        name: 'Right Hand',
        channel: 1,
        program: 0,
        notes: alignedEvents.filter(e => e.h === 1).map(e => ({ pitch: e.p, startTick: e.a, endTick: e.b, velocity: e.v })),
        controls: pedalControlsTick,
      },
      {
        name: 'Left Hand',
        channel: 0,
        program: 0,
        notes: alignedEvents.filter(e => e.h === 0).map(e => ({ pitch: e.p, startTick: e.a, endTick: e.b, velocity: e.v })),
        controls: pedalControlsTick,
      },
    ],
  })

  // Stage 4: Voice partitioning, sustain/octave refinement, MusicXML 4.0 engraving
  onStage?.('engrave')
  const alignedBuf = alignedMidi.buffer.slice(alignedMidi.byteOffset, alignedMidi.byteOffset + alignedMidi.byteLength) as ArrayBuffer
  const source = createSheetSource(alignedBuf)
  const initialPlans = createVoicePlans(source)
  for (const plan of initialPlans) {
    for (const e of plan.events) {
      if (e.pitches.length > 5 || (e.pitches.length > 1 && Math.max(...e.pitches) - Math.min(...e.pitches) > maxSpan)) {
        e.arpeggiate = 'up'
      }
    }
  }

  const cleanEvents: CleanEvent[] = []
  for (const plan of initialPlans) {
    const h: 0 | 1 = plan.staff === 2 ? 0 : 1
    for (const e of plan.events) {
      let a = e.startTick
      const b = e.endTick
      const grace = e.graceNotes ?? []
      const step = grace.length ? Math.min(70, Math.max(1, Math.floor((b - a) / (grace.length + 2)))) : 0
      for (const g of grace) {
        cleanEvents.push({ h, p: g.pitch, a, b: a + step, v: e.velocity })
        a += step
      }
      for (const p of e.pitches) cleanEvents.push({ h, p, a, b, v: e.velocity })
    }
  }

  const pedalIntervalsTick: Array<[number, number]> = []
  let pedalDownAt: number | null = null
  for (const cc of pedalControlsTick) {
    if (cc.controller !== 64) continue
    if (cc.value >= 64 && pedalDownAt === null) pedalDownAt = cc.tick
    else if (cc.value < 64 && pedalDownAt !== null) {
      pedalIntervalsTick.push([pedalDownAt, cc.tick])
      pedalDownAt = null
    }
  }

  const { refinedNotes, revisedPlans } = refineVoicesAndEvents(
    cleanEvents,
    played,
    initialPlans,
    tempoGrid.clock,
    meter,
    maxSpan,
    pedalIntervalsTick,
    restoreOctaves,
  )

  // Ensure key signature metadata is carried verbatim into MusicXML source model
  const normalizedControls: SheetControlEvent[] = pedalControlsTick.map(c => ({
    tick: c.tick,
    controller: c.controller,
    value: c.value,
    channel: 0,
  }))
  const finalSource = {
    ...source,
    keySignatures: keyChanges.map(kc => ({
      tick: Math.round((kc.bar - 1) * meter * PPQ),
      key: kc.fifths,
      scale: kc.mode,
    })),
  }
  const plansWithControls = revisedPlans.map(plan => ({
    ...plan,
    controls: plan.controls.length ? plan.controls : normalizedControls,
  }))

  let musicXml = buildMusicXmlFromVoicePlans(finalSource, plansWithControls)
  if (tempoGrid.byBarPedal) {
    musicXml = applyBarPedalToMusicXml(musicXml)
  }
  if (musicXml) {
    musicXml = applyMusicXmlExportMetadata(musicXml, options.title?.trim() || 'Transcription')
  }

  const finalBarCount = (musicXml.match(/<measure\b/g)?.length ?? 0) / Math.max(1, (musicXml.match(/<part\s+id=/g)?.length ?? 1))
  const finalQuantizedMidi = writeMultiTrackMidi({
    title: options.title,
    ppq: PPQ,
    bpm: tempoGrid.bpm,
    beatsPerBar,
    beatUnit,
    keyChanges: quantKeyChanges,
    tracks: [
      {
        name: 'Right Hand',
        channel: 1,
        program: 0,
        notes: refinedNotes.filter(e => e.h === 1).map(e => ({ pitch: e.p, startTick: e.a, endTick: e.b, velocity: e.v })),
        controls: pedalControlsTick,
      },
      {
        name: 'Left Hand',
        channel: 0,
        program: 0,
        notes: refinedNotes.filter(e => e.h === 0).map(e => ({ pitch: e.p, startTick: e.a, endTick: e.b, velocity: e.v })),
        controls: pedalControlsTick,
      },
    ],
  })

  return {
    quantizedMidi: finalQuantizedMidi,
    splitMidi,
    rawMidi,
    musicXml,
    pedalControlsTick,
    summary: {
      bpm: Math.round(tempoGrid.bpm * 100) / 100,
      beatsPerBar,
      beatUnit,
      initialKey: keyChanges[0]?.name ?? 'C',
      keyChanges,
      barCount: Math.max(1, Math.round(finalBarCount)),
      byBarPedal: tempoGrid.byBarPedal,
      counts: {
        total: rows.length,
        rh: rows.filter(r => r.h === 1).length,
        lh: rows.filter(r => r.h === 0).length,
        backing: rows.filter(r => r.h === 2).length,
        scoreNotes: refinedNotes.length,
      },
    },
  }
}

export function engraveEditedTracks(
  tracks: ReadonlyArray<EditedTrackInput>,
  options: EngraveEditedTracksOptions,
): EngraveEditedTracksResult {
  const bpm = clamp(Math.round((options.bpm || 120) * 100) / 100, 20, 300)
  const beatsPerBar = options.beatsPerBar
  const beatUnit = options.beatUnit ?? 4
  const meter = (beatsPerBar * 4) / beatUnit
  const usToTick = (us: number) => Math.max(0, Math.round((us / 1_000_000) * PPQ * (bpm / 60)))

  const nonEmpty = tracks
    .map((track, index) => {
      const notes: MultiTrackMidiNote[] = track.notes
        .map(note => {
          const startTick = usToTick(note.startUs)
          const endTick = Math.max(startTick + 60, usToTick(note.endUs))
          return {
            pitch: clamp(Math.round(note.pitch), 0, 127),
            startTick,
            endTick,
            velocity: clamp(Math.round(note.velocity), 1, 127),
          }
        })
        .sort((a, b) => a.startTick - b.startTick || a.pitch - b.pitch)
      return { track, index, notes }
    })
    .filter(item => item.notes.length > 0)

  let maxEndTick = 0
  let totalNotes = 0
  let rh = 0
  let lh = 0
  let backing = 0
  const allEventsSec: Array<{ a: number; b: number; p: number; v: number; h: number }> = []

  const usedChannels = new Set<number>()
  let nextFallbackChannel = 0
  const allocChannel = (name: string): number => {
    const lower = name.toLowerCase()
    if (lower.includes('right') && !usedChannels.has(1)) {
      usedChannels.add(1)
      return 1
    }
    if (lower.includes('left') && !usedChannels.has(0)) {
      usedChannels.add(0)
      return 0
    }
    if (lower.includes('back') && !usedChannels.has(2)) {
      usedChannels.add(2)
      return 2
    }
    while (usedChannels.has(nextFallbackChannel) || nextFallbackChannel === 9) {
      nextFallbackChannel += 1
    }
    const ch = nextFallbackChannel % 16
    usedChannels.add(ch)
    nextFallbackChannel += 1
    return ch
  }

  for (const item of nonEmpty) {
    const lower = item.track.name.toLowerCase()
    let inferredHand: 'rh' | 'lh' | 'backing' | 'mixed' = 'mixed'
    if (lower.includes('right')) inferredHand = 'rh'
    else if (lower.includes('left')) inferredHand = 'lh'
    else if (lower.includes('back')) inferredHand = 'backing'
    else if (nonEmpty.length === 2) inferredHand = item.index === nonEmpty[0].index ? 'rh' : 'lh'

    for (const n of item.notes) {
      if (n.endTick > maxEndTick) maxEndTick = n.endTick
      totalNotes += 1
      let h = 1
      if (inferredHand === 'rh') {
        rh += 1
        h = 1
      } else if (inferredHand === 'lh') {
        lh += 1
        h = 0
      } else if (inferredHand === 'backing') {
        backing += 1
        h = 2
      } else if (n.pitch >= 60) {
        rh += 1
        h = 1
      } else {
        lh += 1
        h = 0
      }
      const a = (n.startTick / PPQ) * (60 / bpm)
      const b = (n.endTick / PPQ) * (60 / bpm)
      allEventsSec.push({ a, b, p: n.pitch, v: n.velocity, h })
    }
  }

  const pedalLimit = maxEndTick + PPQ
  const pedalControlsTick: MultiTrackMidiControl[] = (options.pedalControlsTick ?? [])
    .filter(c => c.tick >= 0 && c.tick <= pedalLimit)
    .map(c => ({
      tick: Math.round(c.tick),
      controller: c.controller,
      value: clamp(Math.round(c.value), 0, 127),
    }))
    .sort((a, b) => a.tick - b.tick)

  const clock = (tSec: number) => Math.round(tSec * PPQ * (bpm / 60))
  const keyChanges = detectKeyChanges(allEventsSec, clock, meter, {
    key: options.key,
    minKeyBars: options.minKeyBars,
  })
  const quantKeyChanges = keyChanges.map(kc => ({
    tick: Math.round((kc.bar - 1) * meter * PPQ),
    fifths: kc.fifths,
    mode: kc.mode,
  }))

  const midiTracks: MultiTrackMidiTrack[] = nonEmpty.map((item, idx) => ({
    name: item.track.name || (idx === 0 ? 'Right Hand' : idx === 1 ? 'Left Hand' : `Track ${idx + 1}`),
    channel: allocChannel(item.track.name),
    program: item.track.instrumentProgram ?? 0,
    notes: item.notes,
    controls: pedalControlsTick,
  }))

  if (!midiTracks.length) {
    midiTracks.push({ name: 'Piano', channel: 0, program: 0, notes: [], controls: [] })
  }

  const quantizedMidi = writeMultiTrackMidi({
    title: options.title,
    ppq: PPQ,
    bpm,
    beatsPerBar,
    beatUnit,
    keyChanges: quantKeyChanges,
    tracks: midiTracks,
  })

  let musicXml = ''
  let barCount = 1
  if (totalNotes > 0) {
    const midiBuf = quantizedMidi.buffer.slice(quantizedMidi.byteOffset, quantizedMidi.byteOffset + quantizedMidi.byteLength) as ArrayBuffer
    const source = createSheetSource(midiBuf)
    const plans = createVoicePlans(source)
    const normalizedControls: SheetControlEvent[] = pedalControlsTick.map(c => ({
      tick: c.tick,
      controller: c.controller,
      value: c.value,
      channel: 0,
    }))
    const finalSource = {
      ...source,
      keySignatures: keyChanges.map(kc => ({
        tick: Math.round((kc.bar - 1) * meter * PPQ),
        key: kc.fifths,
        scale: kc.mode,
      })),
    }
    const plansWithControls = plans.map(plan => ({
      ...plan,
      controls: plan.controls.length ? plan.controls : normalizedControls,
    }))
    musicXml = buildMusicXmlFromVoicePlans(finalSource, plansWithControls)
    if (options.byBarPedal) {
      musicXml = applyBarPedalToMusicXml(musicXml)
    }
    if (musicXml) {
      musicXml = applyMusicXmlExportMetadata(musicXml, options.title?.trim() || 'Transcription')
    }
    const rawBarCount = (musicXml.match(/<measure\b/g)?.length ?? 0) / Math.max(1, (musicXml.match(/<part\s+id=/g)?.length ?? 1))
    barCount = Math.max(1, Math.round(rawBarCount))
  }

  return {
    quantizedMidi,
    musicXml,
    pedalControlsTick,
    summary: {
      bpm,
      beatsPerBar,
      beatUnit,
      initialKey: keyChanges[0]?.name ?? 'C',
      keyChanges,
      barCount,
      byBarPedal: Boolean(options.byBarPedal),
      counts: {
        total: totalNotes,
        rh,
        lh,
        backing,
        scoreNotes: totalNotes,
      },
    },
  }
}
