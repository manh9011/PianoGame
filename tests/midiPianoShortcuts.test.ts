import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createMidiPianoGestureTracker,
  formatMidiPianoShortcut,
  formatMidiPianoShortcutLabel,
  parseMidiPianoShortcut,
} from '../src/modules/midi/midiPianoShortcuts.ts'

test('canonical MIDI shortcut tokens validate and sort note IDs', () => {
  assert.equal(formatMidiPianoShortcut(2, [40, 36, 38]), 'MidiPiano:2:36,38,40')
  assert.deepEqual(parseMidiPianoShortcut('MidiPiano:2:36,38,40'), { presses: 2, chord: [36, 38, 40] })
  for (const token of ['MidiPiano:2:40,36', 'MidiPiano:2:2,2', 'MidiPiano:4:60', 'MidiPiano:1:128', 'MidiPiano:01:60']) {
    assert.equal(parseMidiPianoShortcut(token), null)
  }
  assert.equal(formatMidiPianoShortcut(1, [60, 60]), null)
  assert.equal(formatMidiPianoShortcutLabel([60, 64]), 'C4 + E4')
})

test('gesture tracker fires after identical overlapping chords within adjacent onset window', () => {
  const tracker = createMidiPianoGestureTracker([{ id: 'chord', shortcut: { presses: 2, chord: [60, 64] } }])
  tracker.noteOn(60, 0)
  tracker.noteOn(64, 80)
  tracker.noteOff(60, 120)
  tracker.noteOff(64, 130)
  tracker.noteOn(64, 300)
  tracker.noteOn(60, 350)
  tracker.noteOff(64, 370)
  assert.deepEqual(tracker.noteOff(60, 380), ['chord'])
})

test('gesture tracker rejects extra, rolled, late, and duplicate-held pitches without losing physical holds', () => {
  const tracker = createMidiPianoGestureTracker([{ id: 'chord', shortcut: { presses: 1, chord: [60, 64] } }])
  tracker.noteOn(60, 0)
  tracker.noteOn(62, 10)
  tracker.noteOff(60, 20)
  tracker.noteOff(62, 30)
  tracker.noteOn(60, 100)
  tracker.noteOn(60, 110)
  tracker.noteOn(64, 120)
  tracker.noteOff(60, 130)
  assert.deepEqual(tracker.noteOff(64, 140), ['chord'])

  tracker.noteOn(60, 200)
  tracker.noteOn(64, 301)
  tracker.noteOff(60, 310)
  assert.deepEqual(tracker.noteOff(64, 320), [])
})

test('gesture tracker requires full simultaneous overlap before first release', () => {
  const tracker = createMidiPianoGestureTracker([{ id: 'chord', shortcut: { presses: 1, chord: [36, 38, 40] } }])
  tracker.noteOn(36, 0)
  tracker.noteOn(38, 10)
  tracker.noteOff(36, 20)
  tracker.noteOn(40, 30)
  tracker.noteOff(38, 40)
  assert.deepEqual(tracker.noteOff(40, 50), [])
})

test('gesture tracker measures 400ms between adjacent first onsets', () => {
  const tracker = createMidiPianoGestureTracker([{ id: 'single', shortcut: { presses: 3, chord: [36] } }])
  for (const time of [0, 300, 600]) {
    tracker.noteOn(36, time)
    assert.deepEqual(tracker.noteOff(36, time + 10), time === 600 ? ['single'] : [])
  }
})

test('shared tracker rejects subset shortcut when larger chord pitches overlap', () => {
  const tracker = createMidiPianoGestureTracker([
    { id: 'single', shortcut: { presses: 3, chord: [36] } },
    { id: 'chord', shortcut: { presses: 2, chord: [36, 38, 40] } },
  ])
  for (const [note, time] of [[36, 0], [38, 20], [40, 40]] as const) tracker.noteOn(note, time)
  assert.deepEqual(tracker.noteOff(40, 100), [])
  assert.deepEqual(tracker.noteOff(36, 120), [])
  assert.deepEqual(tracker.noteOff(38, 140), [])
  for (const [note, time] of [[40, 200], [36, 220], [38, 240]] as const) tracker.noteOn(note, time)
  tracker.noteOff(36, 300)
  tracker.noteOff(38, 320)
  assert.deepEqual(tracker.noteOff(40, 340), ['chord'])
})

test('shared tracker still permits exact standalone single-note binding', () => {
  const tracker = createMidiPianoGestureTracker([
    { id: 'single', shortcut: { presses: 1, chord: [36] } },
    { id: 'chord', shortcut: { presses: 1, chord: [36, 38, 40] } },
  ])
  tracker.noteOn(36, 0)
  assert.deepEqual(tracker.noteOff(36, 20), ['single'])
})
