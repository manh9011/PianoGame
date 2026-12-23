import test from 'node:test'
import assert from 'node:assert/strict'
import { Midi } from '@tonejs/midi'
import {
  SheetTimemapCursor,
  buildSheetTimeAligner,
  extractVerovioMidiOnsets,
  groupOnsetFrames,
  normalizeVerovioTimemap,
  stripRepeatSuffix,
} from '../src/modules/sheet/sheetPlaybackIndex.ts'

test('stripRepeatSuffix removes -rend suffix only', () => {
  assert.equal(stripRepeatSuffix('note-123-rend2'), 'note-123')
  assert.equal(stripRepeatSuffix('note-123'), 'note-123')
  assert.equal(stripRepeatSuffix('note-rend1-abc'), 'note-rend1-abc')
})

test('normalizeVerovioTimemap parses JSON strings, filters empty entries, and sorts stably', () => {
  const json = JSON.stringify([
    { tstamp: 500, off: ['a'] },
    { tstamp: 100 },
    { tstamp: 200, on: ['b'] },
    { tstamp: 0, on: ['a'] },
    { tstamp: 200, off: ['x'] },
  ])
  const entries = normalizeVerovioTimemap(json)
  assert.deepEqual(entries, [
    { tstamp: 0, on: ['a'] },
    { tstamp: 200, on: ['b'] },
    { tstamp: 200, off: ['x'] },
    { tstamp: 500, off: ['a'] },
  ])

  assert.deepEqual(normalizeVerovioTimemap('{invalid'), [])
  assert.deepEqual(normalizeVerovioTimemap(null), [])
})

test('SheetTimemapCursor steps forward, skips unchanged frames, handles same-tstamp off/on, and resets on seek back', () => {
  const cursor = new SheetTimemapCursor(normalizeVerovioTimemap([
    { tstamp: 0, on: ['n1'] },
    { tstamp: 500, off: ['n1'], on: ['n2-rend2'] },
    { tstamp: 1000, on: ['n2-rend2'], off: ['n2-rend2'] },
    { tstamp: 1500, off: ['n2-rend2'] },
  ]))

  assert.equal(cursor.size, 4)

  const s0 = cursor.advanceTo(0, 3)
  assert.equal(s0.changed, true)
  assert.deepEqual([...s0.active.values()], [{ id: 'n1', baseId: 'n1', onset: 0 }])

  // Frame between events reports no change
  const s1 = cursor.advanceTo(250, 3)
  assert.equal(s1.changed, false)
  assert.equal(s1.active.size, 1)

  // Tolerance picks up event at 500ms when at 498ms
  const s2 = cursor.advanceTo(498, 3)
  assert.equal(s2.changed, true)
  assert.deepEqual([...s2.active.values()], [{ id: 'n2-rend2', baseId: 'n2', onset: 500 }])

  // Same timestamp processes off before on, so newly started note stays active
  const s3 = cursor.advanceTo(1000, 3)
  assert.equal(s3.changed, true)
  assert.deepEqual([...s3.active.values()], [{ id: 'n2-rend2', baseId: 'n2', onset: 1000 }])

  // Advance past end clears note
  const s4 = cursor.advanceTo(1600, 3)
  assert.equal(s4.changed, true)
  assert.equal(s4.active.size, 0)

  // Seeking backward replays from 0
  const sBack = cursor.advanceTo(100, 3)
  assert.equal(sBack.changed, true)
  assert.deepEqual([...sBack.active.values()], [{ id: 'n1', baseId: 'n1', onset: 0 }])
})

test('SheetTimeAligner keeps identity when playback and Verovio timelines already match', () => {
  const frames = groupOnsetFrames([
    { startMs: 0, pitch: 60 },
    { startMs: 5, pitch: 64 },
    { startMs: 500, pitch: 62 },
    { startMs: 1000, pitch: 65 },
    { startMs: 1500, pitch: 67 },
  ])
  const aligner = buildSheetTimeAligner(frames, frames)
  assert.ok(aligner)
  assert.equal(aligner.isIdentity, true)
  assert.equal(aligner.toSheetMs(750), 750)
})

test('SheetTimeAligner corrects mid-song fermata/ritardando drift (Issue #6 Bug 1)', () => {
  // Simulate a piece where playback MIDI holds a fermata (+1500ms delay after beat 4)
  // while Verovio ignores the fermata and stays 1500ms earlier on subsequent bars.
  const pitches = [
    [60, 64], [62, 65], [64, 67], [65, 69],
    // After fermata:
    [56, 63, 66, 70], [58, 65, 68, 71], [61, 68, 70, 73], [63, 70, 73, 75],
  ]
  const verovioFrames = pitches.map((chord, idx) => ({ ms: idx * 500, pitches: chord }))
  const sessionFrames = pitches.map((chord, idx) => ({
    ms: idx * 500 + (idx >= 4 ? 1500 : 0),
    pitches: chord,
  }))

  const aligner = buildSheetTimeAligner(sessionFrames, verovioFrames)
  assert.ok(aligner)
  assert.equal(aligner.isIdentity, false)

  // Before fermata: 1:1
  assert.equal(Math.round(aligner.toSheetMs(1000)), 1000)
  // During fermata hold (interpolated smoothly between 1500->3500 sessionMs to 1500->2000 sheetMs)
  assert.equal(Math.round(aligner.toSheetMs(2500)), 1750)
  // After fermata: session 3500ms maps back to Verovio 2000ms (no longer 1500ms ahead!)
  assert.equal(Math.round(aligner.toSheetMs(3500)), 2000)
  assert.equal(Math.round(aligner.toSheetMs(4500)), 3000)
  // Backward seek remains exact
  assert.equal(Math.round(aligner.toSheetMs(500)), 500)
})

test('SheetTimeAligner handles leading silence and extra grace notes cleanly', () => {
  const verovioFrames = [
    { ms: 0, pitches: [60] },
    { ms: 500, pitches: [62] },
    { ms: 1000, pitches: [64] },
    { ms: 1500, pitches: [65] },
    { ms: 2000, pitches: [67] },
  ]
  // Playback MIDI has +800ms leading silence plus an extra grace note before 64
  const sessionFrames = [
    { ms: 800, pitches: [60] },
    { ms: 1300, pitches: [62] },
    { ms: 1740, pitches: [63] }, // extra grace note
    { ms: 1800, pitches: [64] },
    { ms: 2300, pitches: [65] },
    { ms: 2800, pitches: [67] },
  ]

  const aligner = buildSheetTimeAligner(sessionFrames, verovioFrames)
  assert.ok(aligner)
  assert.equal(Math.round(aligner.toSheetMs(800)), 0)
  assert.equal(Math.round(aligner.toSheetMs(1800)), 1000)
  assert.equal(Math.round(aligner.toSheetMs(2800)), 2000)
})

test('extractVerovioMidiOnsets parses base64 MIDI produced by Verovio', () => {
  const midi = new Midi()
  midi.header.setTempo(120)
  const track = midi.addTrack()
  track.addNote({ midi: 60, time: 0, duration: 0.5 })
  track.addNote({ midi: 64, time: 0.01, duration: 0.5 })
  track.addNote({ midi: 67, time: 1.0, duration: 0.5 })
  const base64 = Buffer.from(midi.toArray()).toString('base64')

  const frames = extractVerovioMidiOnsets(base64)
  assert.equal(frames.length, 2)
  assert.deepEqual(frames[0].pitches, [60, 64])
  assert.deepEqual(frames[1].pitches, [67])
  assert.ok(Math.abs(frames[1].ms - 1000) < 5)
})
