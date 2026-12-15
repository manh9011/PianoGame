import test from 'node:test'
import assert from 'node:assert/strict'
import { findPlayableWaitingNoteDueBy, resolveNoteStateAfterSeek } from '../src/modules/game/hitDetection'
import { createPlaySession, type SessionNote } from '../src/modules/game/playSession'
import { createDefaultTrackProperties } from '../src/modules/game/trackProperties'
import { normalizeWheelDeltaY } from '../src/modules/render/pianoRollLayout'

function makePlayableNote(id: string, noteId: number, start: number): SessionNote {
  return {
    id,
    trackId: 0,
    noteId,
    start,
    end: start + 500_000,
    velocity: 80,
    channel: 0,
    hand: 'right',
    state: 'waiting',
  }
}

test('resolveNoteStateAfterSeek prevents wait-mode forward wheel scroll from snapping back', () => {
  const tracks = createDefaultTrackProperties([{ trackId: 0, role: 'right' }])
  tracks[0].mode = 'youPlay'
  const notes = [
    makePlayableNote('n1', 60, 5_000_000),
    makePlayableNote('n2', 64, 6_000_000),
  ]
  const session = createPlaySession(notes, [], tracks, {
    mode: 'noteMemory',
    handSelection: 'right',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 8_000_000,
  })
  session.setupComplete = true

  // Standard Windows wheel forward scroll (+325_000us < HIT_WINDOW_US = 330_000us)
  const smallForwardSeekUs = 5_325_000
  session.notes = session.notes.map(note => ({
    ...note,
    state: resolveNoteStateAfterSeek(note, session.mode, session.tracks, session.handSelection, smallForwardSeekUs, undefined, session),
  }))

  assert.equal(session.notes[0].state, 'done')
  assert.equal(session.notes[1].state, 'waiting')
  const dueAfterForward = findPlayableWaitingNoteDueBy(session.notes, session.tracks, session.handSelection, smallForwardSeekUs, session)
  assert.equal(dueAfterForward.note, undefined, 'wait mode must not snap back to n1 after forward scroll')

  // Tiny trackpad forward scroll (+50_000us) from n2
  const trackpadSeekUs = 6_050_000
  session.notes = session.notes.map(note => ({
    ...note,
    state: resolveNoteStateAfterSeek(note, session.mode, session.tracks, session.handSelection, trackpadSeekUs, undefined, session),
  }))
  assert.equal(session.notes[1].state, 'done')

  // Backward wheel scroll restores notes at/after seekUs to waiting
  const backwardSeekUs = 4_675_000
  session.notes = session.notes.map(note => ({
    ...note,
    state: resolveNoteStateAfterSeek(note, session.mode, session.tracks, session.handSelection, backwardSeekUs, undefined, session),
  }))
  assert.equal(session.notes[0].state, 'waiting')
  assert.equal(session.notes[1].state, 'waiting')

  // Seeking exactly to n1.start keeps n1 waiting
  const exactSeekUs = 5_000_000
  assert.equal(
    resolveNoteStateAfterSeek(session.notes[0], session.mode, session.tracks, session.handSelection, exactSeekUs, undefined, session),
    'waiting',
  )
})

test('resolveNoteStateAfterSeek keeps HIT_WINDOW_US buffer in practice mode', () => {
  const tracks = createDefaultTrackProperties([{ trackId: 0, role: 'right' }])
  tracks[0].mode = 'youPlay'
  const note = makePlayableNote('n1', 60, 5_000_000)

  assert.equal(resolveNoteStateAfterSeek(note, 'practice', tracks, 'right', 5_200_000, undefined), 'waiting')
  assert.equal(resolveNoteStateAfterSeek(note, 'practice', tracks, 'right', 5_400_000, undefined), 'done')
})

test('normalizeWheelDeltaY converts pixel, line, and page delta modes', () => {
  assert.equal(normalizeWheelDeltaY(-100, 0, 800), -100)
  assert.equal(normalizeWheelDeltaY(-3, 1, 800), -99)
  assert.equal(normalizeWheelDeltaY(1, 2, 720), 720)
})
