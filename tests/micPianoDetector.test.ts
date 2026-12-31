import test from 'node:test'
import assert from 'node:assert/strict'
import { centsToA4Hz, detectFundamentalHz } from '../src/modules/audio/a4Tuner'
import { PianoPitchTracker, type DetectedMidiNoteEvent } from '../src/modules/audio/micPianoDetector'

const SR = 48000

function midiToHz(midi: number, a4Hz = 440): number {
  return a4Hz * Math.pow(2, (midi - 69) / 12)
}

function synthPianoNote(
  buf: Float32Array,
  midi: number,
  startSec: number,
  durSec: number,
  amp = 0.25,
  a4Hz = 440,
): void {
  const start = Math.floor(startSec * SR)
  const end = Math.min(buf.length, Math.floor((startSec + durSec) * SR))
  const f0 = midiToHz(midi, a4Hz)
  const b = midi < 40 ? 0.00004 : midi < 60 ? 0.00008 : midi < 84 ? 0.00018 : 0.00035
  const harmonics = [1.0, 0.52, 0.3, 0.16, 0.09, 0.05]
  for (let i = start; i < end; i++) {
    const t = (i - start) / SR
    const env = Math.min(1, t / 0.006) * Math.exp(-t * 1.4)
    let sum = 0
    for (let h = 1; h <= harmonics.length; h++) {
      const fh = h * f0 * Math.sqrt(1 + b * h * h)
      if (fh >= SR * 0.45) break
      sum += harmonics[h - 1] * Math.sin(2 * Math.PI * fh * t)
    }
    buf[i] += amp * env * sum
  }
}

function runTracker(buf: Float32Array, options = {}): DetectedMidiNoteEvent[] {
  const tracker = new PianoPitchTracker(options)
  const all: DetectedMidiNoteEvent[] = []
  const blockSize = 1024
  for (let offset = 0; offset < buf.length; offset += blockSize) {
    const slice = buf.subarray(offset, Math.min(buf.length, offset + blockSize))
    const res = tracker.processBlock(slice, SR)
    all.push(...res.events)
  }
  return all
}

test('centsToA4Hz and detectFundamentalHz identify standard and flat upright A4', () => {
  assert.equal(centsToA4Hz(0), 440)
  assert.equal(centsToA4Hz(-32), 431.9)
  assert.equal(centsToA4Hz(100), 455.5)

  const a4 = new Float32Array(4096)
  for (let i = 0; i < a4.length; i++) {
    const t = i / SR
    a4[i] = 0.25 * Math.sin(2 * Math.PI * 440 * t) + 0.12 * Math.sin(2 * Math.PI * 880 * t)
  }
  const detected440 = detectFundamentalHz(a4, SR)
  assert.ok(detected440 !== null && Math.abs(detected440 - 440) < 0.8, `expected ~440Hz, got ${detected440}`)

  const flatA4 = new Float32Array(4096)
  for (let i = 0; i < flatA4.length; i++) {
    const t = i / SR
    flatA4[i] = 0.25 * Math.sin(2 * Math.PI * 432 * t) + 0.1 * Math.sin(2 * Math.PI * 864 * t)
  }
  const detected432 = detectFundamentalHz(flatA4, SR)
  assert.ok(detected432 !== null && Math.abs(detected432 - 432) < 0.8, `expected ~432Hz, got ${detected432}`)

  // Silence returns null
  assert.equal(detectFundamentalHz(new Float32Array(4096), SR), null)
})

test('PianoPitchTracker detects single harmonic-rich notes without ghost overtones', () => {
  for (const target of [45, 60, 84]) {
    const buf = new Float32Array(Math.floor(SR * 1.15))
    synthPianoNote(buf, target, 0.1, 0.55, 0.28)
    const events = runTracker(buf, { sensitivity: 55 })
    const noteOns = [...new Set(events.filter(e => e.on).map(e => e.note))]
    assert.deepEqual(noteOns, [target], `expected only MIDI ${target}, got ${JSON.stringify(noteOns)}`)
    assert.ok(events.some(e => !e.on && e.note === target), `expected release for MIDI ${target}`)
  }
})

test('PianoPitchTracker detects polyphonic C major triad and octave C3+C4', () => {
  const triad = new Float32Array(Math.floor(SR * 0.9))
  synthPianoNote(triad, 60, 0.1, 0.55, 0.2)
  synthPianoNote(triad, 64, 0.1, 0.55, 0.2)
  synthPianoNote(triad, 67, 0.1, 0.55, 0.2)
  const triadOns = [...new Set(runTracker(triad, { sensitivity: 55 }).filter(e => e.on).map(e => e.note))].sort((a, b) => a - b)
  assert.ok(triadOns.includes(60) && triadOns.includes(64) && triadOns.includes(67), `missing triad note in ${JSON.stringify(triadOns)}`)

  const octave = new Float32Array(Math.floor(SR * 0.9))
  synthPianoNote(octave, 48, 0.1, 0.55, 0.22)
  synthPianoNote(octave, 60, 0.1, 0.55, 0.22)
  const octOns = [...new Set(runTracker(octave, { sensitivity: 55 }).filter(e => e.on).map(e => e.note))].sort((a, b) => a - b)
  assert.ok(octOns.includes(48) && octOns.includes(60), `missing octave note in ${JSON.stringify(octOns)}`)
})

test('PianoPitchTracker re-triggers repeated strikes and respects A4 tuning offset', () => {
  const repeat = new Float32Array(Math.floor(SR * 1.4))
  synthPianoNote(repeat, 64, 0.08, 0.35, 0.26)
  synthPianoNote(repeat, 64, 0.58, 0.35, 0.28)
  const repeatOns = runTracker(repeat, { sensitivity: 55 }).filter(e => e.on && e.note === 64)
  assert.ok(repeatOns.length >= 2, `expected repeated strike on E4 (64), got ${repeatOns.length}`)

  const flatHz = 440 * Math.pow(2, -35 / 1200)
  const flatBuf = new Float32Array(Math.floor(SR * 0.9))
  synthPianoNote(flatBuf, 69, 0.1, 0.55, 0.28, flatHz)
  const detunedOns = [...new Set(runTracker(flatBuf, { sensitivity: 55, a4TuningCents: -35 }).filter(e => e.on).map(e => e.note))]
  assert.deepEqual(detunedOns, [69], `expected detuned A4 (69), got ${JSON.stringify(detunedOns)}`)
})

test('PianoPitchTracker flushRelease turns off all held notes', () => {
  const tracker = new PianoPitchTracker({ sensitivity: 55 })
  const buf = new Float32Array(Math.floor(SR * 0.45))
  synthPianoNote(buf, 60, 0.05, 0.4, 0.28)
  tracker.processBlock(buf, SR)
  assert.ok(tracker.getActiveNotes().includes(60))
  const released = tracker.flushRelease()
  assert.ok(released.some(e => e.note === 60 && !e.on))
  assert.deepEqual(tracker.getActiveNotes(), [])
})
