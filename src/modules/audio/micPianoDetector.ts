/**
 * Pure TypeScript real-time polyphonic piano pitch-to-MIDI detector.
 * Zero browser/Vue dependencies so it can be unit-tested directly in Node.
 *
 * Pipeline:
 * 1. Anti-aliased decimation to 16 kHz into a 4096-sample ring buffer (3.9 Hz/bin resolution).
 * 2. Every HOP_SIZE (384 samples = 24 ms): Hann window + Radix-2 FFT magnitude spectrum.
 * 3. Adaptive background noise-floor tracking during quiet frames.
 * 4. Greedy polyphonic harmonic scoring & subtraction with piano inharmonicity (B) and A4 detuning.
 * 5. Per-note hysteresis state machine with fast attack confirmation, re-triggering, and safe release.
 */

import type { KeyboardRange } from '../../types/settings'

export const TARGET_SAMPLE_RATE = 16000
export const FFT_SIZE = 4096
export const HOP_SIZE = 384

const MIN_MIDI = 21
const MAX_MIDI = 108
const NOTE_COUNT = MAX_MIDI - MIN_MIDI + 1
const HALF_FFT = FFT_SIZE >> 1
const MAX_HOLD_FRAMES = Math.round((10 * TARGET_SAMPLE_RATE) / HOP_SIZE)
const RELEASE_FRAMES = 3

const HARMONIC_WEIGHTS = [1.0, 0.72, 0.50, 0.34, 0.22, 0.14] as const
const SUBTRACT_HARMONICS = 8

export interface DetectedMidiNoteEvent {
  note: number
  velocity: number
  on: boolean
}

export interface MicTrackerOptions {
  sensitivity?: number // 0..100 (default 55)
  a4TuningCents?: number // -60..+60
  noteRange?: KeyboardRange | null
  maxPolyphony?: number // default 6
}

export interface ProcessBlockResult {
  events: DetectedMidiNoteEvent[]
  rms: number
  activeNotes: number[]
}

function buildHannWindow(size: number): Float32Array {
  const win = new Float32Array(size)
  const scale = (2 * Math.PI) / (size - 1)
  for (let i = 0; i < size; i++) {
    win[i] = 0.5 * (1 - Math.cos(scale * i))
  }
  return win
}

class Radix2Fft {
  private readonly size: number
  private readonly bitRev: Uint32Array
  private readonly cosTable: Float32Array
  private readonly sinTable: Float32Array

  constructor(size: number) {
    this.size = size
    this.bitRev = new Uint32Array(size)
    const bits = Math.round(Math.log2(size))
    for (let i = 0; i < size; i++) {
      let x = i
      let r = 0
      for (let b = 0; b < bits; b++) {
        r = (r << 1) | (x & 1)
        x >>= 1
      }
      this.bitRev[i] = r
    }
    const half = size >> 1
    this.cosTable = new Float32Array(half)
    this.sinTable = new Float32Array(half)
    for (let i = 0; i < half; i++) {
      const angle = (-2 * Math.PI * i) / size
      this.cosTable[i] = Math.cos(angle)
      this.sinTable[i] = Math.sin(angle)
    }
  }

  forward(real: Float32Array, imag: Float32Array): void {
    const n = this.size
    const bitRev = this.bitRev
    for (let i = 0; i < n; i++) {
      const j = bitRev[i]
      if (j > i) {
        const tr = real[i]
        real[i] = real[j]
        real[j] = tr
        const ti = imag[i]
        imag[i] = imag[j]
        imag[j] = ti
      }
    }

    const cosTable = this.cosTable
    const sinTable = this.sinTable
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1
      const step = n / len
      for (let start = 0; start < n; start += len) {
        for (let k = 0; k < half; k++) {
          const tableIdx = k * step
          const wr = cosTable[tableIdx]
          const wi = sinTable[tableIdx]
          const evenIdx = start + k
          const oddIdx = evenIdx + half
          const or = real[oddIdx]
          const oi = imag[oddIdx]
          const tr = wr * or - wi * oi
          const ti = wr * oi + wi * or
          real[oddIdx] = real[evenIdx] - tr
          imag[oddIdx] = imag[evenIdx] - ti
          real[evenIdx] += tr
          imag[evenIdx] += ti
        }
      }
    }
  }
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v
}

function pianoInharmonicity(midi: number): number {
  // Subtle realistic string stiffness coefficient (higher in treble, very small in mid/bass)
  if (midi < 40) return 0.00004
  if (midi < 60) return 0.00008
  if (midi < 84) return 0.00018
  return 0.00035
}

export class PianoPitchTracker {
  private readonly fft = new Radix2Fft(FFT_SIZE)
  private readonly window = buildHannWindow(FFT_SIZE)
  private readonly ring = new Float32Array(FFT_SIZE)
  private readonly real = new Float32Array(FFT_SIZE)
  private readonly imag = new Float32Array(FFT_SIZE)
  private readonly mag = new Float32Array(HALF_FFT + 1)
  private readonly noiseFloor = new Float32Array(HALF_FFT + 1)
  private readonly residual = new Float32Array(HALF_FFT + 1)
  private readonly pickedEnergy = new Float32Array(NOTE_COUNT)
  private readonly smoothedEnergy = new Float32Array(NOTE_COUNT)
  private readonly prevSmoothed = new Float32Array(NOTE_COUNT)
  private readonly onsetCount = new Uint8Array(NOTE_COUNT)
  private readonly releaseCount = new Uint8Array(NOTE_COUNT)
  private readonly holdFrames = new Uint16Array(NOTE_COUNT)
  private readonly isActive = new Uint8Array(NOTE_COUNT)

  private ringWrite = 0
  private hopAccum = 0
  private resamplePos = 0
  private resampleSum = 0
  private resampleCount = 0
  private noiseFrames = 0
  private lastRms = 0

  private sensitivity = 55
  private a4TuningCents = 0
  private lowNote = MIN_MIDI
  private highNote = MAX_MIDI
  private maxPolyphony = 6

  // Precomputed bin indices for each note & harmonic (rebuilt when a4TuningCents changes)
  private readonly harmonicBins: Float32Array[] = Array.from({ length: NOTE_COUNT }, () => new Float32Array(SUBTRACT_HARMONICS))

  constructor(options: MicTrackerOptions = {}) {
    this.updateOptions(options)
    this.rebuildHarmonicTable()
  }

  updateOptions(options: MicTrackerOptions): void {
    if (options.sensitivity !== undefined && Number.isFinite(options.sensitivity)) {
      this.sensitivity = clamp(Math.round(options.sensitivity), 0, 100)
    }
    if (options.maxPolyphony !== undefined && Number.isFinite(options.maxPolyphony)) {
      this.maxPolyphony = clamp(Math.round(options.maxPolyphony), 1, 12)
    }
    if (options.noteRange !== undefined) {
      if (options.noteRange) {
        const lo = clamp(Math.round(Math.min(options.noteRange.lowNote, options.noteRange.highNote)), MIN_MIDI, MAX_MIDI)
        const hi = clamp(Math.round(Math.max(options.noteRange.lowNote, options.noteRange.highNote)), MIN_MIDI, MAX_MIDI)
        this.lowNote = lo
        this.highNote = hi
      } else {
        this.lowNote = MIN_MIDI
        this.highNote = MAX_MIDI
      }
    }
    if (options.a4TuningCents !== undefined && Number.isFinite(options.a4TuningCents)) {
      const next = clamp(Math.round(options.a4TuningCents), -60, 60)
      if (next !== this.a4TuningCents) {
        this.a4TuningCents = next
        this.rebuildHarmonicTable()
      }
    }
  }

  private rebuildHarmonicTable(): void {
    const a4Hz = 440 * Math.pow(2, this.a4TuningCents / 1200)
    const binScale = FFT_SIZE / TARGET_SAMPLE_RATE
    for (let idx = 0; idx < NOTE_COUNT; idx++) {
      const midi = MIN_MIDI + idx
      const f0 = a4Hz * Math.pow(2, (midi - 69) / 12)
      const b = pianoInharmonicity(midi)
      const bins = this.harmonicBins[idx]
      for (let h = 1; h <= SUBTRACT_HARMONICS; h++) {
        const fh = h * f0 * Math.sqrt(1 + b * h * h)
        bins[h - 1] = fh * binScale
      }
    }
  }

  private getThresholds(): { rmsGate: number; onsetThreshold: number; sustainThreshold: number } {
    const s = this.sensitivity / 100
    // Higher sensitivity = lower thresholds
    const rmsGate = 0.016 - s * 0.0135 // 0.016 @ 0 -> 0.0025 @ 100
    const onsetThreshold = 0.022 - s * 0.0175 // 0.022 @ 0 -> 0.0045 @ 100
    const sustainThreshold = onsetThreshold * 0.42
    return { rmsGate, onsetThreshold, sustainThreshold }
  }

  processBlock(samples: Float32Array, inputSampleRate: number): ProcessBlockResult {
    const events: DetectedMidiNoteEvent[] = []
    if (!samples.length || !Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
      return { events, rms: this.lastRms, activeNotes: this.getActiveNotes() }
    }

    const ratio = inputSampleRate / TARGET_SAMPLE_RATE
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i]
      if (ratio <= 1.001) {
        this.pushSample(sample, events)
      } else {
        this.resampleSum += sample
        this.resampleCount += 1
        this.resamplePos += 1
        if (this.resamplePos >= ratio) {
          this.resamplePos -= ratio
          const averaged = this.resampleCount > 0 ? this.resampleSum / this.resampleCount : sample
          this.resampleSum = 0
          this.resampleCount = 0
          this.pushSample(averaged, events)
        }
      }
    }

    return {
      events,
      rms: this.lastRms,
      activeNotes: this.getActiveNotes(),
    }
  }

  flushRelease(): DetectedMidiNoteEvent[] {
    const events: DetectedMidiNoteEvent[] = []
    for (let idx = 0; idx < NOTE_COUNT; idx++) {
      if (this.isActive[idx]) {
        this.isActive[idx] = 0
        this.holdFrames[idx] = 0
        this.onsetCount[idx] = 0
        this.releaseCount[idx] = 0
        events.push({ note: MIN_MIDI + idx, velocity: 0, on: false })
      }
    }
    return events
  }

  reset(): void {
    this.ring.fill(0)
    this.noiseFloor.fill(0)
    this.pickedEnergy.fill(0)
    this.smoothedEnergy.fill(0)
    this.prevSmoothed.fill(0)
    this.onsetCount.fill(0)
    this.releaseCount.fill(0)
    this.holdFrames.fill(0)
    this.isActive.fill(0)
    this.ringWrite = 0
    this.hopAccum = 0
    this.resamplePos = 0
    this.resampleSum = 0
    this.resampleCount = 0
    this.noiseFrames = 0
    this.lastRms = 0
  }

  getActiveNotes(): number[] {
    const out: number[] = []
    for (let idx = 0; idx < NOTE_COUNT; idx++) {
      if (this.isActive[idx]) out.push(MIN_MIDI + idx)
    }
    return out
  }

  private pushSample(sample: number, events: DetectedMidiNoteEvent[]): void {
    this.ring[this.ringWrite] = sample
    this.ringWrite = (this.ringWrite + 1) & (FFT_SIZE - 1)
    this.hopAccum += 1
    if (this.hopAccum >= HOP_SIZE) {
      this.hopAccum = 0
      this.analyzeFrame(events)
    }
  }

  private readPeak(spec: Float32Array, centerBin: number, halfWidth: number): { bin: number; amp: number } {
    const lo = Math.max(1, Math.floor(centerBin - halfWidth))
    const hi = Math.min(HALF_FFT - 1, Math.ceil(centerBin + halfWidth))
    let bestBin = lo
    let bestAmp = 0
    for (let k = lo; k <= hi; k++) {
      const a = spec[k]
      if (a > bestAmp) {
        bestAmp = a
        bestBin = k
      }
    }
    return { bin: bestBin, amp: bestAmp }
  }

  private readFundamentalPeak(
    mag: Float32Array,
    residual: Float32Array,
    centerBin: number,
    midi: number,
  ): { bin: number; amp: number; refinedBin: number } | null {
    const halfSemitoneBins = centerBin * (Math.pow(2, 0.45 / 12) - 1)
    const searchHalf = Math.max(1.0, Math.min(2.2, halfSemitoneBins))
    const lo = Math.max(1, Math.floor(centerBin - searchHalf))
    const hi = Math.min(HALF_FFT - 1, Math.ceil(centerBin + searchHalf))
    let bestBin = -1
    let bestAmp = 0
    for (let k = lo; k <= hi; k++) {
      // Check peak on unmodified magnitude spectrum so subtraction never creates fake cliff-edge peaks
      if (mag[k] < mag[k - 1] || mag[k] < mag[k + 1]) continue
      const a = residual[k]
      if (a > bestAmp) {
        bestAmp = a
        bestBin = k
      }
    }
    if (bestBin < 0 || bestAmp <= 0) return null
    const y0 = mag[bestBin - 1]
    const y1 = mag[bestBin]
    const y2 = mag[bestBin + 1]
    const denom = y0 - 2 * y1 + y2
    const delta = Math.abs(denom) > 1e-9 ? clamp(0.5 * ((y0 - y2) / denom), -0.5, 0.5) : 0
    const refinedBin = bestBin + delta
    // Verify the peak truly belongs to this semitone (±45 cents) to reject adjacent-semitone skirts
    const cents = Math.abs(1200 * Math.log2(refinedBin / centerBin))
    const maxCents = midi < 40 ? 52 : 45
    if (cents > maxCents) return null
    return { bin: bestBin, amp: bestAmp, refinedBin }
  }

  private energyToVelocity(energy: number, onsetThreshold: number): number {
    const ratio = Math.max(1, energy / Math.max(onsetThreshold, 1e-5))
    const norm = clamp(Math.log2(ratio) / 5.5, 0, 1)
    return clamp(Math.round(36 + norm * 84), 24, 120)
  }

  private analyzeFrame(events: DetectedMidiNoteEvent[]): void {
    const ring = this.ring
    const real = this.real
    const imag = this.imag
    const win = this.window
    let sumSq = 0
    const mask = FFT_SIZE - 1
    for (let i = 0; i < FFT_SIZE; i++) {
      const s = ring[(this.ringWrite + i) & mask]
      sumSq += s * s
      real[i] = s * win[i]
      imag[i] = 0
    }
    const rms = Math.sqrt(sumSq / FFT_SIZE)
    this.lastRms = rms

    const { rmsGate, onsetThreshold, sustainThreshold } = this.getThresholds()

    this.fft.forward(real, imag)

    const mag = this.mag
    const norm = 4 / FFT_SIZE // compensates for Hann window coherent gain (0.5) * (2 / N)
    for (let k = 0; k <= HALF_FFT; k++) {
      mag[k] = Math.hypot(real[k], imag[k]) * norm
    }

    // Adaptive per-bin noise floor update when quiet
    const floor = this.noiseFloor
    if (rms < rmsGate * 2.2) {
      this.noiseFrames += 1
      const alpha = this.noiseFrames < 8 ? 0.35 : 0.08
      for (let k = 0; k <= HALF_FFT; k++) {
        floor[k] = floor[k] * (1 - alpha) + mag[k] * alpha
      }
    }

    const residual = this.residual
    for (let k = 0; k <= HALF_FFT; k++) {
      const v = mag[k] - floor[k] * 1.4
      residual[k] = v > 0 ? v : 0
    }

    this.pickedEnergy.fill(0)

    if (rms >= rmsGate) {
      const lowIdx = this.lowNote - MIN_MIDI
      const highIdx = this.highNote - MIN_MIDI
      const picked = new Uint8Array(NOTE_COUNT)
      let firstPickScore = 0

      for (let pick = 0; pick < this.maxPolyphony; pick++) {
        let bestIdx = -1
        let bestScore = 0
        let bestRawAmp = 0

        for (let idx = lowIdx; idx <= highIdx; idx++) {
          if (picked[idx]) continue
          const midi = MIN_MIDI + idx
          const bins = this.harmonicBins[idx]
          const f1Bin = bins[0]
          if (f1Bin >= HALF_FFT - 2) continue

          const p1 = this.readFundamentalPeak(mag, residual, f1Bin, midi)
          if (!p1) continue
          const e1 = p1.amp
          const halfWidth = midi < 48 ? 1.15 : 1.5

          const f2Bin = bins[1]
          const e2 = f2Bin < HALF_FFT - 2 ? this.readPeak(residual, f2Bin, Math.min(2.0, halfWidth + 0.25)).amp : 0
          const f3Bin = bins[2]
          const e3 = f3Bin < HALF_FFT - 2 ? this.readPeak(residual, f3Bin, Math.min(2.2, halfWidth + 0.4)).amp : 0

          // Fundamental presence / sub-harmonic rejection
          if (midi >= 36) {
            if (e1 < onsetThreshold * 0.42 || e1 < e2 * 0.28) continue
          } else {
            // Very low bass piano keys have weaker fundamental relative to 2nd/3rd harmonics
            if (e1 < onsetThreshold * 0.16 && !(e2 >= onsetThreshold * 0.45 && e3 >= onsetThreshold * 0.28)) continue
          }

          let weightedSum = 0
          let weightTotal = 0
          let activeHarmonics = 0
          for (let h = 0; h < HARMONIC_WEIGHTS.length; h++) {
            const hBin = bins[h]
            if (hBin >= HALF_FFT - 2) break
            const w = HARMONIC_WEIGHTS[h]
            const amp = h === 0 ? e1 : h === 1 ? e2 : h === 2 ? e3 : this.readPeak(residual, hBin, Math.min(2.4, halfWidth + h * 0.2)).amp
            weightedSum += amp * w
            weightTotal += w
            if (amp >= sustainThreshold * 0.7) activeHarmonics += 1
          }
          if (weightTotal <= 0) continue

          let score = weightedSum / weightTotal
          // Favor strong fundamentals so a real note beats its sub-harmonics and lone upper partials
          score += e1 * 0.38
          if (activeHarmonics >= 2) score *= 1.08

          if (score > bestScore) {
            bestScore = score
            bestIdx = idx
            bestRawAmp = Math.max(e1, score)
          }
        }

        const minScore = pick === 0 ? sustainThreshold * 0.9 : Math.max(sustainThreshold * 0.9, firstPickScore * 0.14)
        if (bestIdx < 0 || bestScore < minScore) break
        if (pick === 0) firstPickScore = bestScore

        picked[bestIdx] = 1
        this.pickedEnergy[bestIdx] = bestRawAmp

        // Subtract picked note's harmonics from residual (capped to avoid erasing real octave notes)
        const bins = this.harmonicBins[bestIdx]
        const f1Peak = this.readPeak(residual, bins[0], 1.5)
        const a0 = Math.max(f1Peak.amp, bestScore)
        for (let h = 0; h < SUBTRACT_HARMONICS; h++) {
          const hBin = bins[h]
          if (hBin >= HALF_FFT - 2) break
          const hPeak = this.readPeak(residual, hBin, h === 0 ? 1.5 : 2.2)
          const center = hPeak.amp > 0 ? hPeak.bin : hBin
          const cap = h === 0 ? hPeak.amp : a0 * (1.1 / Math.pow(h + 1, 0.55))
          const span = h === 0 ? 2 : 2.5
          const lo = Math.max(1, Math.floor(center - span))
          const hi = Math.min(HALF_FFT - 1, Math.ceil(center + span))
          for (let k = lo; k <= hi; k++) {
            const sub = Math.min(residual[k], cap)
            residual[k] -= sub
          }
        }
      }
    }

    // Update per-note onset / re-trigger / release state machine
    for (let idx = 0; idx < NOTE_COUNT; idx++) {
      const midi = MIN_MIDI + idx
      const e = this.pickedEnergy[idx]
      const prev = this.smoothedEnergy[idx]
      this.prevSmoothed[idx] = prev
      const smoothed = e >= prev ? e * 0.72 + prev * 0.28 : e * 0.35 + prev * 0.65
      this.smoothedEnergy[idx] = smoothed
      const flux = Math.max(0, e - prev)

      if (this.isActive[idx]) {
        this.holdFrames[idx] += 1
        // Repeated strike re-trigger detection
        if (
          this.holdFrames[idx] >= 4 &&
          e >= Math.max(onsetThreshold, prev * 1.75) &&
          flux >= onsetThreshold * 0.75
        ) {
          events.push({ note: midi, velocity: 0, on: false })
          events.push({ note: midi, velocity: this.energyToVelocity(e, onsetThreshold), on: true })
          this.holdFrames[idx] = 0
          this.releaseCount[idx] = 0
          continue
        }

        if (e < sustainThreshold || this.holdFrames[idx] >= MAX_HOLD_FRAMES) {
          this.releaseCount[idx] += 1
          if (this.releaseCount[idx] >= RELEASE_FRAMES || this.holdFrames[idx] >= MAX_HOLD_FRAMES) {
            this.isActive[idx] = 0
            this.holdFrames[idx] = 0
            this.releaseCount[idx] = 0
            this.onsetCount[idx] = 0
            events.push({ note: midi, velocity: 0, on: false })
          }
        } else {
          this.releaseCount[idx] = 0
        }
      } else {
        if (e >= onsetThreshold) {
          // Fast 1-frame confirmation on crisp attack, 2-frame on softer onset
          const strongJump = e >= onsetThreshold * 1.55 && flux >= onsetThreshold * 0.9
          this.onsetCount[idx] += 1
          if (strongJump || this.onsetCount[idx] >= 2) {
            this.isActive[idx] = 1
            this.holdFrames[idx] = 0
            this.releaseCount[idx] = 0
            this.onsetCount[idx] = 0
            events.push({ note: midi, velocity: this.energyToVelocity(e, onsetThreshold), on: true })
          }
        } else {
          this.onsetCount[idx] = 0
        }
      }
    }
  }
}
