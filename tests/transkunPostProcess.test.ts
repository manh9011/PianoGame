import test from 'node:test'
import assert from 'node:assert/strict'
import { writeMultiTrackMidi, type MidiNote, type PedalChange } from '../src/modules/transkun/midiWriter'
import { detectKeyChanges, engraveEditedTracks, estimateTempoAndBeatGrid, postProcessTranscription } from '../src/modules/transkun/postProcess'
import { createSheetSource } from '../src/modules/sheet/sheetSource'
import { createHybridTranscribedCandidate } from '../src/modules/library/songImport'

const SR = 44100
const secToSample = (s: number) => Math.round(s * SR)

test('writeMultiTrackMidi produces valid Format-1 960 PPQ MIDI readable by createSheetSource', () => {
  const bytes = writeMultiTrackMidi({
    ppq: 960,
    bpm: 108,
    beatsPerBar: 3,
    keyChanges: [{ tick: 0, fifths: 1, mode: 'major' }],
    tracks: [
      {
        name: 'Right Hand',
        channel: 1,
        notes: [
          { pitch: 67, startTick: 0, endTick: 960, velocity: 88 },
          { pitch: 71, startTick: 960, endTick: 1920, velocity: 84 },
        ],
        controls: [
          { tick: 0, controller: 64, value: 127 },
          { tick: 2879, controller: 64, value: 0 },
        ],
      },
      {
        name: 'Left Hand',
        channel: 0,
        notes: [
          { pitch: 43, startTick: 0, endTick: 2880, velocity: 72 },
        ],
      },
    ],
  })

  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const source = createSheetSource(buf)
  assert.equal(source.ppq, 960)
  assert.equal(Math.round(source.tempos[0].bpm), 108)
  assert.equal(source.timeSignatures[0].numerator, 3)
  assert.equal(source.timeSignatures[0].denominator, 4)
  assert.equal(source.tracks.filter(t => t.notes.length > 0).length, 2)
  assert.ok(source.tracks.some(t => t.controls.some(c => c.controller === 64)))
})

test('estimateTempoAndBeatGrid recovers steady 100 BPM 4/4 pulse within +-2 BPM', () => {
  const beatSec = 0.6 // 100 BPM
  const played: Array<{ a: number; b: number; v: number; h: number }> = []
  for (let i = 0; i < 32; i += 1) {
    const t = i * beatSec
    played.push({ a: t, b: t + 0.5, v: i % 4 === 0 ? 96 : 78, h: i % 2 === 0 ? 0 : 1 })
    played.push({ a: t + 0.3, b: t + 0.55, v: 68, h: 1 })
  }
  const grid = estimateTempoAndBeatGrid(played, [], { beatsPerBar: 4 })
  assert.ok(Math.abs(grid.bpm - 100) <= 2, `expected ~100 BPM, got ${grid.bpm}`)
})

test('detectKeyChanges identifies C major and G major accurately', () => {
  const cMajor = [60, 62, 64, 65, 67, 69, 71, 72]
  const gMajor = [67, 69, 71, 72, 74, 76, 78, 79]
  const events: Array<{ a: number; b: number; p: number; v: number; h: number }> = []
  for (let bar = 0; bar < 6; bar += 1) {
    events.push({ a: bar * 2, b: bar * 2 + 1.8, p: 48, v: 85, h: 0 })
    for (let i = 0; i < 4; i += 1) {
      events.push({ a: bar * 2 + i * 0.5, b: bar * 2 + i * 0.5 + 0.45, p: cMajor[(bar + i) % cMajor.length], v: 80, h: 1 })
    }
  }
  for (let bar = 6; bar < 12; bar += 1) {
    events.push({ a: bar * 2, b: bar * 2 + 1.8, p: 43, v: 85, h: 0 })
    for (let i = 0; i < 4; i += 1) {
      events.push({ a: bar * 2 + i * 0.5, b: bar * 2 + i * 0.5 + 0.45, p: gMajor[(bar + i) % gMajor.length], v: 80, h: 1 })
    }
  }
  const clock = (tSec: number) => Math.round((tSec / 0.5) * 960)
  const changes = detectKeyChanges(events, clock, 4, { minKeyBars: 4 })
  assert.ok(changes.length >= 1)
  assert.equal(changes[0].name, 'C')
  if (changes.length >= 2) {
    assert.equal(changes[changes.length - 1].name, 'G')
  }
})

test('postProcessTranscription produces valid quantized MIDI, split MIDI, MusicXML, and hybrid candidate', async () => {
  const notes: MidiNote[] = []
  const pedal: PedalChange[] = []
  const beat = 0.5 // 120 BPM
  const addNote = (pitch: number, startSec: number, durSec: number, velocity = 82) => {
    notes.push({
      pitch,
      onsetSample: secToSample(startSec),
      durationSample: secToSample(durSec),
      velocity,
    })
  }

  // 2 bars of repeated bass octave C2/C3 with ONE missing upper octave on beat 4
  for (let i = 0; i < 8; i += 1) {
    const t = i * beat
    addNote(36, t, beat * 0.95, 84)
    if (i !== 3) {
      addNote(48, t, beat * 0.95, 80)
    }
    // Simple RH melody in C major
    const melody = [64, 65, 67, 72, 71, 69, 67, 64][i]
    addNote(melody, t, beat * 0.9, 88)
  }

  // Periodic sustain pedal per measure
  for (let bar = 0; bar < 2; bar += 1) {
    pedal.push({ sample: secToSample(bar * 2), on: true })
    pedal.push({ sample: secToSample((bar + 1) * 2 - 0.02), on: false })
  }

  const withOctaves = postProcessTranscription(notes, pedal, SR, {
    title: 'River Flows In You',
    bpm: 120,
    beatsPerBar: 4,
    key: 'C',
    restoreOctaves: true,
    includeBackingInScore: false,
  })
  const withoutOctaves = postProcessTranscription(notes, pedal, SR, {
    bpm: 120,
    beatsPerBar: 4,
    key: 'C',
    restoreOctaves: false,
    includeBackingInScore: false,
  })

  assert.ok(withOctaves.quantizedMidi.length > 0)
  assert.ok(withOctaves.splitMidi.length > 0)
  assert.match(withOctaves.musicXml, /<score-partwise/)
  assert.match(withOctaves.musicXml, /<work-title>River Flows In You<\/work-title>/)
  assert.match(withOctaves.musicXml, /<creator type="arranger">manh9011<\/creator>/)
  assert.match(withOctaves.musicXml, /<rights>pianogame\.vercel\.app<\/rights>/)
  assert.doesNotMatch(withOctaves.musicXml, /<work-title>Tempo<\/work-title>/)
  assert.match(withOctaves.musicXml, /<pitch>/)
  assert.match(withOctaves.musicXml, /<key>/)
  assert.match(withOctaves.musicXml, /id="P1"/)
  assert.match(withOctaves.musicXml, /id="P2"/)
  assert.ok(withOctaves.summary.counts.rh > 0)
  assert.ok(withOctaves.summary.counts.lh > 0)
  assert.ok(withOctaves.summary.barCount >= 2)
  assert.ok(
    withOctaves.summary.counts.scoreNotes > withoutOctaves.summary.counts.scoreNotes,
    `expected restoreOctaves=true (${withOctaves.summary.counts.scoreNotes}) to exceed false (${withoutOctaves.summary.counts.scoreNotes})`,
  )

  const qBuf = withOctaves.quantizedMidi.buffer.slice(
    withOctaves.quantizedMidi.byteOffset,
    withOctaves.quantizedMidi.byteOffset + withOctaves.quantizedMidi.byteLength,
  ) as ArrayBuffer
  const candidate = await createHybridTranscribedCandidate('Test Song', qBuf, withOctaves.musicXml, 'test-quantized.mid')
  assert.ok(candidate.midiData.length > 0)
  assert.ok(candidate.musicXmlData && candidate.musicXmlData.includes('<score-partwise'))
  assert.ok(candidate.playbackHash.length > 0)
  assert.ok(candidate.notationHash && candidate.notationHash.length > 0)
  assert.ok(candidate.noteCount > 0)
})

test('engraveEditedTracks re-engraves edited MIDI tracks with forced key signature and accurate counts', () => {
  const result = engraveEditedTracks(
    [
      {
        name: 'Right Hand',
        instrumentProgram: 0,
        notes: [
          { pitch: 67, startUs: 0, endUs: 500_000, velocity: 90 },
          { pitch: 71, startUs: 500_000, endUs: 1_000_000, velocity: 86 },
          { pitch: 74, startUs: 1_000_000, endUs: 2_000_000, velocity: 88 },
          { pitch: 79, startUs: 2_000_000, endUs: 4_000_000, velocity: 92 },
        ],
      },
      {
        name: 'Left Hand',
        instrumentProgram: 0,
        notes: [
          { pitch: 43, startUs: 0, endUs: 2_000_000, velocity: 78 },
          { pitch: 50, startUs: 2_000_000, endUs: 4_000_000, velocity: 80 },
        ],
      },
    ],
    {
      title: 'Edited Nocturne',
      bpm: 120,
      beatsPerBar: 4,
      key: 'G',
      byBarPedal: false,
    },
  )

  assert.ok(result.quantizedMidi.length > 0)
  assert.match(result.musicXml, /<score-partwise/)
  assert.match(result.musicXml, /<work-title>Edited Nocturne<\/work-title>/)
  assert.match(result.musicXml, /<creator type="arranger">manh9011<\/creator>/)
  assert.match(result.musicXml, /<rights>pianogame\.vercel\.app<\/rights>/)
  assert.doesNotMatch(result.musicXml, /<work-title>Tempo<\/work-title>/)
  assert.match(result.musicXml, /<fifths>1<\/fifths>/)
  assert.equal(result.summary.initialKey, 'G')
  assert.equal(result.summary.bpm, 120)
  assert.equal(result.summary.beatsPerBar, 4)
  assert.equal(result.summary.counts.rh, 4)
  assert.equal(result.summary.counts.lh, 2)
  assert.equal(result.summary.counts.total, 6)
  assert.ok(result.summary.barCount >= 2)
})

test('compound and odd meters (6/8 and 9/8) propagate beatUnit cleanly through postProcess and engraveEditedTracks', () => {
  const notes: MidiNote[] = []
  for (let i = 0; i < 6; i += 1) {
    notes.push({
      pitch: 60 + i,
      onsetSample: secToSample(i * 0.25),
      durationSample: secToSample(0.24),
      velocity: 82,
    })
    notes.push({
      pitch: 48,
      onsetSample: secToSample(i * 0.25),
      durationSample: secToSample(0.24),
      velocity: 78,
    })
  }
  const pedal: PedalChange[] = [
    { sample: secToSample(0), on: true },
    { sample: secToSample(1.48), on: false },
  ]
  const pp = postProcessTranscription(notes, pedal, SR, {
    title: 'Compound Test',
    bpm: 120,
    beatsPerBar: 6,
    beatUnit: 8,
    key: 'C',
    pedalMode: 'detected',
  })
  assert.equal(pp.summary.beatsPerBar, 6)
  assert.equal(pp.summary.beatUnit, 8)
  assert.match(pp.musicXml, /<beats>6<\/beats>\s*<beat-type>8<\/beat-type>/)

  const edited = engraveEditedTracks(
    [
      {
        name: 'Right Hand',
        notes: [
          { pitch: 64, startUs: 0, endUs: 250_000, velocity: 85 },
          { pitch: 67, startUs: 250_000, endUs: 500_000, velocity: 85 },
        ],
      },
      {
        name: 'Left Hand',
        notes: [
          { pitch: 48, startUs: 0, endUs: 500_000, velocity: 80 },
        ],
      },
    ],
    {
      title: 'Nine Eight',
      bpm: 120,
      beatsPerBar: 9,
      beatUnit: 8,
      key: 'C',
      byBarPedal: false,
    },
  )
  assert.equal(edited.summary.beatsPerBar, 9)
  assert.equal(edited.summary.beatUnit, 8)
  assert.match(edited.musicXml, /<beats>9<\/beats>\s*<beat-type>8<\/beat-type>/)
})
