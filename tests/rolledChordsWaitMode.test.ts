import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateChordCompletion } from '../src/modules/game/hitDetection'
import { createPlaySession, type SessionNote } from '../src/modules/game/playSession'
import { createDefaultTrackProperties } from '../src/modules/game/trackProperties'

function makeChordNote(id: string, noteId: number): SessionNote {
  return {
    id,
    trackId: 0,
    noteId,
    start: 1_000_000,
    end: 2_000_000,
    velocity: 80,
    channel: 0,
    hand: 'left',
    state: 'waiting',
  }
}

test('evaluateChordCompletion requires simultaneous hold when rolled chords disabled', () => {
  const chord = [
    makeChordNote('c2', 36),
    makeChordNote('g2', 43),
    makeChordNote('e3', 52),
  ]
  const latched = new Set<string>()

  const step1 = evaluateChordCompletion(chord, new Set([36]), latched, 36, false)
  assert.equal(step1.complete, false)
  assert.equal(latched.size, 0)

  // Release 36, press 43 and 52 -> still incomplete in strict mode
  const step2 = evaluateChordCompletion(chord, new Set([43, 52]), latched, 52, false)
  assert.equal(step2.complete, false)

  // Hold all three simultaneously -> complete
  const step3 = evaluateChordCompletion(chord, new Set([36, 43, 52]), latched, 36, false)
  assert.equal(step3.complete, true)
})

test('evaluateChordCompletion supports rolled chords across >1 octave and ignores repeats', () => {
  const tracks = createDefaultTrackProperties([{ trackId: 0, role: 'left' }])
  tracks[0].mode = 'youPlay'
  const chord = [
    makeChordNote('c2', 36),
    makeChordNote('g2', 43),
    makeChordNote('e3', 52),
  ]
  const session = createPlaySession(chord, [], tracks, {
    mode: 'noteMemory',
    handSelection: 'left',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 2_000_000,
  })

  // Press and release C2
  const r1 = evaluateChordCompletion(chord, new Set([36]), session.melodyWaitLatchedNoteIds, 36, true)
  assert.equal(r1.complete, false)
  assert.deepEqual(r1.newlyLatched.map(n => n.id), ['c2'])

  // Press and release G2
  const r2 = evaluateChordCompletion(chord, new Set([43]), session.melodyWaitLatchedNoteIds, 43, true)
  assert.equal(r2.complete, false)
  assert.deepEqual(r2.newlyLatched.map(n => n.id), ['g2'])

  // Re-press G2 before E3: still latched, newlyLatched is empty, not complete yet
  const rRepeat = evaluateChordCompletion(chord, new Set([43]), session.melodyWaitLatchedNoteIds, 43, true)
  assert.equal(rRepeat.complete, false)
  assert.equal(rRepeat.newlyLatched.length, 0)
  assert.equal(session.melodyWaitLatchedNoteIds.has('c2'), true)
  assert.equal(session.melodyWaitLatchedNoteIds.has('g2'), true)

  // Press E3 while previous two were released -> chord completes!
  const r3 = evaluateChordCompletion(chord, new Set([52]), session.melodyWaitLatchedNoteIds, 52, true)
  assert.equal(r3.complete, true)
  assert.deepEqual(r3.newlyLatched.map(n => n.id), ['e3'])
})

test('evaluateChordCompletion clears stale latches when disabled and latches already-held chord keys when enabled', () => {
  const chord = [
    makeChordNote('c4', 60),
    makeChordNote('e4', 64),
    makeChordNote('g4', 67),
  ]
  const latched = new Set<string>()

  // Already holding C4 while hitting E4 latches both C4 and E4
  const step1 = evaluateChordCompletion(chord, new Set([60, 64]), latched, 64, true)
  assert.equal(step1.complete, false)
  assert.deepEqual(step1.newlyLatched.map(n => n.id), ['c4', 'e4'])
  assert.equal(latched.has('c4'), true)
  assert.equal(latched.has('e4'), true)

  // Disabling rolled chords immediately clears stale latches
  const disabledStep = evaluateChordCompletion(chord, new Set([67]), latched, 67, false)
  assert.equal(disabledStep.complete, false)
  assert.equal(latched.size, 0)
})
