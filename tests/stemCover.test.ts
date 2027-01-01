import assert from 'node:assert/strict'
import test from 'node:test'

import { istft, stft } from '../src/modules/stemCover/demucsFft'
import type { DemucsStemName } from '../src/modules/stemCover/demucsModel'
import { arrangePianoCover, estimateBpmFromAudio } from '../src/modules/stemCover/pianoArranger'
import {
  mergeCoverNotes,
  mixSelectedAccompaniment,
  mixSelectedStems,
  type MelodyNoteEvent,
} from '../src/modules/stemCover/stemCoverMerger'
import type { MidiNote } from '../src/modules/transkun/midiWriter'
import { postProcessTranscription } from '../src/modules/transkun/postProcess'

test('demucsFft stft/istft round-trip reconstructs multi-tone signal accurately', () => {
  const fftSize = 4096
  const hopSize = 1024
  const len = 32768
  const signal = new Float32Array(len)
  for (let i = 0; i < len; i += 1) {
    const t = i / 44100
    signal[i] =
      0.5 * Math.sin(2 * Math.PI * 261.63 * t) +
      0.3 * Math.sin(2 * Math.PI * 440.0 * t) +
      0.2 * Math.cos(2 * Math.PI * 880.0 * t)
  }
  const spec = stft(signal, fftSize, hopSize)
  const recon = istft(spec.real, spec.imag, spec.numFrames, spec.numBins, fftSize, hopSize, len)

  // Exclude outer FFT edge windows where overlap-add Hann weights taper down.
  const margin = fftSize
  let errSq = 0
  let count = 0
  for (let i = margin; i < len - margin; i += 1) {
    const d = recon[i] - signal[i]
    errSq += d * d
    count += 1
  }
  const rmse = Math.sqrt(errSq / count)
  assert.ok(rmse < 1e-5, `Expected STFT/iSTFT round-trip RMSE < 1e-5, got ${rmse}`)
})

test('mixSelectedAccompaniment and mixSelectedStems respect all 6 separate stems and peak limit', () => {
  const len = 100
  const fill = (v: number) => {
    const a = new Float32Array(len)
    a.fill(v)
    return a
  }
  const stems: Record<DemucsStemName, Float32Array> = {
    drums: fill(0.4),
    bass: fill(0.1),
    other: fill(0.15),
    vocals: fill(0.2),
    guitar: fill(0.1),
    piano: fill(0.25),
  }

  const pianoAndBass = mixSelectedAccompaniment(stems, {
    vocals: true,
    piano: true,
    guitar: false,
    other: false,
    bass: true,
    drums: false,
  })
  assert.deepEqual(pianoAndBass.includedStems, ['piano', 'bass'])
  assert.ok(Math.abs(pianoAndBass.audio[0] - (0.25 * 1.0 + 0.1 * 0.95)) < 1e-6)

  const guitarAndDrums = mixSelectedAccompaniment(stems, {
    vocals: false,
    piano: false,
    guitar: true,
    other: false,
    bass: false,
    drums: true,
  })
  assert.deepEqual(guitarAndDrums.includedStems, ['guitar', 'drums'])
  assert.ok(Math.abs(guitarAndDrums.audio[0] - (0.1 * 0.95 + 0.4 * 0.75)) < 1e-6)

  const directAll6 = mixSelectedStems(stems, {
    vocals: true,
    piano: true,
    guitar: true,
    other: true,
    bass: true,
    drums: true,
  })
  assert.deepEqual(directAll6.includedStems, ['vocals', 'piano', 'guitar', 'other', 'bass', 'drums'])
  assert.ok(directAll6.audio[0] <= 0.980001)

  const clipped = mixSelectedStems(
    { ...stems, piano: fill(0.9), guitar: fill(0.9), other: fill(0.9), bass: fill(0.9), drums: fill(0.9) },
    { vocals: true, piano: true, guitar: true, other: true, bass: true, drums: true },
  )
  assert.ok(clipped.audio[0] <= 0.980001)
})

test('mergeCoverNotes deduplicates unisons, removes minor-2nd clashes, caps polyphony, and works with shared postProcessTranscription', () => {
  const sr = 44100
  const vocalNotes: MelodyNoteEvent[] = [
    { startSec: 0.0, endSec: 0.5, pitch: 72, amplitude: 0.85 }, // C5
    { startSec: 0.5, endSec: 1.0, pitch: 74, amplitude: 0.82 }, // D5
    { startSec: 1.0, endSec: 1.5, pitch: 76, amplitude: 0.86 }, // E5
    { startSec: 1.5, endSec: 2.0, pitch: 79, amplitude: 0.88 }, // G5
  ]

  const accompNotes: MidiNote[] = [
    { pitch: 72, onsetSample: Math.round(0.01 * sr), durationSample: Math.round(0.45 * sr), velocity: 70 }, // unison dup -> drop
    { pitch: 73, onsetSample: Math.round(0.1 * sr), durationSample: Math.round(0.3 * sr), velocity: 65 }, // minor 2nd vs C5 -> drop
    // Dense 8-note chord at t=0.0 -> should keep bass (48) + 5 strongest = 6 accomp notes
    { pitch: 48, onsetSample: 0, durationSample: Math.round(0.9 * sr), velocity: 55 },
    { pitch: 55, onsetSample: 0, durationSample: Math.round(0.9 * sr), velocity: 80 },
    { pitch: 60, onsetSample: 0, durationSample: Math.round(0.9 * sr), velocity: 78 },
    { pitch: 64, onsetSample: 0, durationSample: Math.round(0.9 * sr), velocity: 76 },
    { pitch: 67, onsetSample: 0, durationSample: Math.round(0.9 * sr), velocity: 74 },
    { pitch: 76, onsetSample: 0, durationSample: Math.round(0.9 * sr), velocity: 72 },
    { pitch: 79, onsetSample: 0, durationSample: Math.round(0.9 * sr), velocity: 50 },
    { pitch: 84, onsetSample: 0, durationSample: Math.round(0.9 * sr), velocity: 40 },
    // Bar 2 bass
    { pitch: 43, onsetSample: Math.round(1.0 * sr), durationSample: Math.round(0.9 * sr), velocity: 70 },
    { pitch: 55, onsetSample: Math.round(1.0 * sr), durationSample: Math.round(0.9 * sr), velocity: 68 },
  ]

  const merged = mergeCoverNotes(vocalNotes, accompNotes, [], sr)
  const pitchesAt0 = merged.notes.filter(n => n.onsetSample < Math.round(0.05 * sr)).map(n => n.pitch)
  assert.ok(pitchesAt0.includes(48), 'Bass note must be kept')
  assert.ok(pitchesAt0.includes(72), 'Vocal C5 must be kept')
  assert.equal(pitchesAt0.filter(p => p === 72).length, 1, 'Unison C5 must be deduplicated')
  assert.ok(!pitchesAt0.includes(84), 'Weakest excess chord tone should be dropped by polyphony cap')
  assert.ok(!merged.notes.some(n => n.pitch === 73), 'Minor-2nd clash C#5 against C5 must be dropped')
  assert.equal(pitchesAt0.length, 7, 'Expected 1 vocal + 6 capped accompaniment notes at t=0')

  const pp = postProcessTranscription(merged.notes, merged.pedal, sr, {
    title: 'Stem Cover Test',
    handSize: 'M',
    splitMode: 'overflow',
    beatsPerBar: 4,
    beatUnit: 4,
    bpm: 120,
    key: 'C',
    notation: 'readable',
    pedalMode: 'detected',
    restoreOctaves: true,
  })
  assert.ok(pp.quantizedMidi.length > 0)
  assert.ok(pp.splitMidi.length > 0)
  assert.match(pp.musicXml, /<score-partwise/)
  assert.match(pp.musicXml, /<note\b/)
  assert.ok(pp.summary.counts.rh > 0)
  assert.ok(pp.summary.counts.lh > 0)
})

test('estimateBpmFromAudio detects synthetic 120 BPM drum click track accurately', () => {
  const sr = 44100
  const durationSec = 8
  const audio = new Float32Array(sr * durationSec)
  const beatSamples = Math.round(sr * 0.5) // 120 BPM
  for (let start = 0; start < audio.length; start += beatSamples) {
    const burst = Math.min(Math.round(sr * 0.04), audio.length - start)
    for (let i = 0; i < burst; i += 1) {
      audio[start + i] = Math.exp(-i / (sr * 0.008)) * Math.sin((2 * Math.PI * 110 * i) / sr)
    }
  }
  const bpm = estimateBpmFromAudio(audio, sr)
  assert.ok(bpm !== undefined && Math.abs(bpm - 120) <= 2, `Expected ~120 BPM, got ${bpm}`)
})

test('arrangePianoCover extracts Am-F-C-G chords, keeps LH below melody, and preserves intro skyline', () => {
  const sr = 44100
  const barSec = 2.5 // 96 BPM @ 4/4

  // Bar 0: instrumental intro (no vocals, high melody E5 + Am pad)
  // Bars 1..4: Am -> F -> C -> G with clean vocal melody + chaotic extra notes
  const barChords: Array<{ root: number; triad: number[]; melodyPitch: number }> = [
    { root: 45, triad: [57, 60, 64], melodyPitch: 76 }, // Bar 0 intro Am
    { root: 45, triad: [57, 60, 64], melodyPitch: 72 }, // Bar 1 Am, vocal C5
    { root: 41, triad: [53, 57, 60], melodyPitch: 69 }, // Bar 2 F, vocal A4
    { root: 36, triad: [48, 52, 55], melodyPitch: 67 }, // Bar 3 C, vocal G4
    { root: 43, triad: [55, 59, 62], melodyPitch: 64 }, // Bar 4 G, vocal E4
  ]

  const accompNotes: MidiNote[] = []
  const vocalNotes: MelodyNoteEvent[] = []

  for (let b = 0; b < barChords.length; b += 1) {
    const startSec = b * barSec
    const { root, triad, melodyPitch } = barChords[b]
    accompNotes.push({
      pitch: root,
      onsetSample: Math.round(startSec * sr),
      durationSample: Math.round(barSec * 0.95 * sr),
      velocity: 88,
    })
    for (const p of triad) {
      accompNotes.push({
        pitch: p,
        onsetSample: Math.round(startSec * sr),
        durationSample: Math.round(barSec * 0.95 * sr),
        velocity: 78,
      })
    }
    // Add chaotic short off-pitch glitch note to ensure arranger filters noise out
    accompNotes.push({
      pitch: root + 1,
      onsetSample: Math.round((startSec + 0.6) * sr),
      durationSample: Math.round(0.08 * sr),
      velocity: 38,
    })
    if (b === 0) {
      // Instrumental intro lead note (no vocals)
      accompNotes.push({
        pitch: melodyPitch,
        onsetSample: Math.round(startSec * sr),
        durationSample: Math.round(1.0 * sr),
        velocity: 86,
      })
    } else {
      vocalNotes.push({
        startSec,
        endSec: startSec + barSec * 0.85,
        pitch: melodyPitch,
        amplitude: 0.85,
      })
    }
  }

  for (const style of ['auto', 'balladArpeggio', 'brokenChord', 'blockChords', 'alberti', 'waltz'] as const) {
    const arranged = arrangePianoCover(
      { vocalNotes, accompNotes, accompPedal: [], sampleRate: sr },
      { style, bpm: 96, beatsPerBar: 4, beatUnit: 4, key: 'C' },
    )
    assert.ok(arranged.chordSummary.includes('Am'), `[${style}] expected Am in ${arranged.chordSummary}`)
    assert.ok(arranged.chordSummary.includes('F'), `[${style}] expected F in ${arranged.chordSummary}`)
    assert.ok(arranged.chordSummary.includes('C'), `[${style}] expected C in ${arranged.chordSummary}`)
    assert.ok(arranged.chordSummary.includes('G'), `[${style}] expected G in ${arranged.chordSummary}`)
    assert.ok(arranged.pedal.some(p => p.on), `[${style}] expected sustain pedal events`)

    // Intro skyline melody E5 (76) preserved even with no vocals in bar 0
    assert.ok(
      arranged.notes.some(n => n.onsetSample < sr && n.pitch === 76),
      `[${style}] expected instrumental intro skyline E5`,
    )

    // Verify no same-pitch overlaps
    const sorted = [...arranged.notes].sort((a, b) => a.onsetSample - b.onsetSample || a.pitch - b.pitch)
    const lastEnd = new Map<number, number>()
    for (const n of sorted) {
      const prevEnd = lastEnd.get(n.pitch) ?? -1
      assert.ok(n.onsetSample >= prevEnd, `[${style}] overlapping same-pitch note ${n.pitch}`)
      lastEnd.set(n.pitch, n.onsetSample + n.durationSample)
    }

    // Verify accompaniment ceiling on bar 4 (vocal E4=64 -> accomp <= 62)
    const bar4Accomp = arranged.notes.filter(
      n => n.onsetSample >= Math.round(4 * barSec * sr) && n.velocity <= 74,
    )
    assert.ok(bar4Accomp.length > 0, `[${style}] expected accompaniment notes in bar 4`)
    assert.ok(bar4Accomp.every(n => n.pitch <= 62), `[${style}] expected accomp <= 62 under E4 melody`)

    const pp = postProcessTranscription(arranged.notes, arranged.pedal, sr, {
      title: `Piano Cover ${style}`,
      bpm: arranged.bpm,
      beatsPerBar: 4,
      beatUnit: 4,
    })
    assert.ok(pp.musicXml.includes('<score-partwise'), `[${style}] expected valid MusicXML`)
  }
})

test('arrangePianoCover produces zero phantom chords on empty silence', () => {
  const res = arrangePianoCover(
    { vocalNotes: [], accompNotes: [], accompPedal: [], sampleRate: 44100 },
    { style: 'balladArpeggio', bpm: 90, beatsPerBar: 4, beatUnit: 4 },
  )
  assert.equal(res.notes.length, 0)
  assert.equal(res.chordCount, 0)
})
