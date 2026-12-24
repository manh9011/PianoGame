import test from 'node:test'
import assert from 'node:assert/strict'
import { writeMidi } from 'midi-file'
import { parseMidi } from '../src/modules/midi/midiParser'

function toArrayBuffer(bytes: number[]): ArrayBuffer {
  const arr = new Uint8Array(bytes)
  return arr.buffer.slice(arr.byteOffset, arr.byteOffset + arr.byteLength)
}

function utf8RawBytes(text: string): string {
  return String.fromCharCode(...new TextEncoder().encode(text))
}

test('extracts quantized mid-song tempo changes (rit., a tempo, accel., section BPM) into midiMarker', () => {
  const ppq = 480
  const bpmToUs = (bpm: number) => Math.round(60_000_000 / bpm)
  const midiBytes = writeMidi({
    header: { format: 1, numTracks: 2, ticksPerBeat: ppq },
    tracks: [
      [
        { deltaTime: 0, meta: true, type: 'setTempo', microsecondsPerBeat: bpmToUs(120) },
        // Measure 4-5 slowdown ramp (rit.)
        { deltaTime: ppq * 12, meta: true, type: 'setTempo', microsecondsPerBeat: bpmToUs(110) },
        { deltaTime: ppq, meta: true, type: 'setTempo', microsecondsPerBeat: bpmToUs(100) },
        { deltaTime: ppq, meta: true, type: 'setTempo', microsecondsPerBeat: bpmToUs(90) },
        // Measure 6 return to base (a tempo)
        { deltaTime: ppq * 2, meta: true, type: 'setTempo', microsecondsPerBeat: bpmToUs(120) },
        // Measure 8-9 speedup ramp (accel.)
        { deltaTime: ppq * 8, meta: true, type: 'setTempo', microsecondsPerBeat: bpmToUs(130) },
        { deltaTime: ppq, meta: true, type: 'setTempo', microsecondsPerBeat: bpmToUs(140) },
        { deltaTime: ppq, meta: true, type: 'setTempo', microsecondsPerBeat: bpmToUs(150) },
        // Measure 11 sustained new section tempo (held 3 bars)
        { deltaTime: ppq * 10, meta: true, type: 'setTempo', microsecondsPerBeat: bpmToUs(90) },
        { deltaTime: 0, meta: true, type: 'endOfTrack' },
      ],
      [
        ...Array.from({ length: 14 }, (_, m) => [
          { deltaTime: 0, channel: 0, type: 'noteOn' as const, noteNumber: 60 + (m % 5), velocity: 80 },
          { deltaTime: ppq * 4, channel: 0, type: 'noteOff' as const, noteNumber: 60 + (m % 5), velocity: 0 },
        ]).flat(),
        { deltaTime: 0, meta: true, type: 'endOfTrack' },
      ],
    ],
  })

  const parsed = parseMidi(toArrayBuffer(midiBytes))
  const tempoMarkers = parsed.bookmarks.filter(b => b.source === 'midiMarker' && b.metaType === 'tempo')
  assert.deepEqual(tempoMarkers.map(m => m.label), ['rit.', 'a tempo', 'accel.', '♩ = 90'])
})

test('extracts mid-song time signature and program changes into midiMarker', () => {
  const ppq = 480
  const midiBytes = writeMidi({
    header: { format: 1, numTracks: 2, ticksPerBeat: ppq },
    tracks: [
      [
        { deltaTime: 0, meta: true, type: 'timeSignature', numerator: 4, denominator: 4, metronome: 24, thirtyseconds: 8 },
        { deltaTime: ppq * 8, meta: true, type: 'timeSignature', numerator: 3, denominator: 4, metronome: 24, thirtyseconds: 8 },
        { deltaTime: 0, meta: true, type: 'endOfTrack' },
      ],
      [
        { deltaTime: 0, channel: 0, type: 'programChange', programNumber: 0 },
        { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 60, velocity: 80 },
        { deltaTime: ppq * 8, channel: 0, type: 'noteOff', noteNumber: 60, velocity: 0 },
        // Mid-song switch to Violin (program 40)
        { deltaTime: 0, channel: 0, type: 'programChange', programNumber: 40 },
        { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 64, velocity: 80 },
        { deltaTime: ppq * 6, channel: 0, type: 'noteOff', noteNumber: 64, velocity: 0 },
        { deltaTime: 0, meta: true, type: 'endOfTrack' },
      ],
    ],
  })

  const parsed = parseMidi(toArrayBuffer(midiBytes))
  const tsMarkers = parsed.bookmarks.filter(b => b.source === 'midiMarker' && b.metaType === 'timeSignature')
  const progMarkers = parsed.bookmarks.filter(b => b.source === 'midiMarker' && b.metaType === 'programChange')
  assert.deepEqual(tsMarkers.map(m => m.label), ['3/4'])
  assert.equal(progMarkers.length, 1)
  assert.match(progMarkers[0].label, /violin/i)
})

test('extracts track-1 marker and UTF-8 text/cuePoint while filtering @ karaoke directives and boilerplate', () => {
  const ppq = 480
  const midiBytes = writeMidi({
    header: { format: 1, numTracks: 2, ticksPerBeat: ppq },
    tracks: [
      [
        { deltaTime: 0, meta: true, type: 'text', text: 'Created by MuseScore' },
        { deltaTime: 0, meta: true, type: 'text', text: '@KMIDI KARAOKE FILE' },
        { deltaTime: 0, meta: true, type: 'endOfTrack' },
      ],
      [
        { deltaTime: 0, meta: true, type: 'marker', text: utf8RawBytes('Điệp khúc') },
        { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 60, velocity: 80 },
        { deltaTime: ppq * 4, channel: 0, type: 'noteOff', noteNumber: 60, velocity: 0 },
        { deltaTime: ppq * 12, meta: true, type: 'cuePoint', text: utf8RawBytes('Cao trào') },
        { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 67, velocity: 85 },
        { deltaTime: ppq * 4, channel: 0, type: 'noteOff', noteNumber: 67, velocity: 0 },
        { deltaTime: 0, meta: true, type: 'endOfTrack' },
      ],
    ],
  })

  const parsed = parseMidi(toArrayBuffer(midiBytes))
  const markers = parsed.bookmarks.filter(b => b.source === 'midiMarker')
  const metadata = parsed.bookmarks.filter(b => b.source === 'metadata')
  assert.deepEqual(markers.map(m => m.label), ['Điệp khúc'])
  assert.deepEqual(metadata.map(m => m.label), ['Cao trào'])
})

test('detects major dynamic shift (p -> ff) and long-rest section re-entry into metadata', () => {
  const ppq = 480
  const midiBytes = writeMidi({
    header: { format: 1, numTracks: 1, ticksPerBeat: ppq },
    tracks: [[
      // Bars 1-2: soft (p, vel=45)
      { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 60, velocity: 45 },
      { deltaTime: ppq * 4, channel: 0, type: 'noteOff', noteNumber: 60, velocity: 0 },
      { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 62, velocity: 45 },
      { deltaTime: ppq * 4, channel: 0, type: 'noteOff', noteNumber: 62, velocity: 0 },
      // Bar 3: complete 1-bar rest (4 beats silence) -> section re-entry at bar 4
      // Bars 4-5: loud climax (ff, vel=115)
      { deltaTime: ppq * 4, channel: 0, type: 'noteOn', noteNumber: 67, velocity: 115 },
      { deltaTime: ppq * 4, channel: 0, type: 'noteOff', noteNumber: 67, velocity: 0 },
      { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 72, velocity: 115 },
      { deltaTime: ppq * 4, channel: 0, type: 'noteOff', noteNumber: 72, velocity: 0 },
      // Extra bar so bar 4 is not the final measure
      { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 72, velocity: 115 },
      { deltaTime: ppq * 4, channel: 0, type: 'noteOff', noteNumber: 72, velocity: 0 },
      { deltaTime: 0, meta: true, type: 'endOfTrack' },
    ]],
  })

  const parsed = parseMidi(toArrayBuffer(midiBytes))
  const metadata = parsed.bookmarks.filter(b => b.source === 'metadata')
  assert.ok(metadata.length >= 1, 'Expected at least one metadata landmark')
  assert.ok(metadata.some(m => m.metaType === 'section' && m.label === '§ m.4'), `Expected § m.4, got ${JSON.stringify(metadata)}`)

  // Without silence gap, major dynamic shift p -> ff emits metadata dynamic bookmark
  const dynOnlyBytes = writeMidi({
    header: { format: 1, numTracks: 1, ticksPerBeat: ppq },
    tracks: [[
      { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 60, velocity: 45 },
      { deltaTime: ppq * 8, channel: 0, type: 'noteOff', noteNumber: 60, velocity: 0 },
      { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 67, velocity: 115 },
      { deltaTime: ppq * 8, channel: 0, type: 'noteOff', noteNumber: 67, velocity: 0 },
      { deltaTime: 0, meta: true, type: 'endOfTrack' },
    ]],
  })
  const dynParsed = parseMidi(toArrayBuffer(dynOnlyBytes))
  const dynMeta = dynParsed.bookmarks.filter(b => b.source === 'metadata')
  assert.ok(dynMeta.some(m => m.metaType === 'dynamic' && m.label === 'ff'), `Expected ff dynamic marker, got ${JSON.stringify(dynMeta)}`)
})
