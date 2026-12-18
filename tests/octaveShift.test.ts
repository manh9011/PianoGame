import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { usePlayerStore } from '../src/stores/playerStore'
import { useSettingsStore } from '../src/stores/settingsStore'
import { clampOctaveShift, createPlaySession, type SessionNote } from '../src/modules/game/playSession'
import { createDefaultTrackProperties } from '../src/modules/game/trackProperties'
import { MidiPlayerClock } from '../src/modules/midi/midiPlayerClock'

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

function setupWaitPlayer(notes: SessionNote[], octaveShift: number) {
  setActivePinia(createPinia())
  const settings = useSettingsStore()
  settings.keyboardRangeMode = '88-keys'
  const player = usePlayerStore()
  const tracks = createDefaultTrackProperties([{ trackId: 0, role: 'right' }])
  player.session = createPlaySession(notes, [], tracks, {
    mode: 'listen',
    handSelection: 'both',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift,
    durationUs: 10_000_000,
  })
  player.clock = new MidiPlayerClock(
    10_000_000,
    () => 100,
    state => {
      if (!player.session) return
      player.session.currentUs = state.currentUs
      player.playbackRunning = state.running && !state.finished
    },
    { leadInUs: 0 },
  )
  player.configureSession({ mode: 'noteMemory', handSelection: 'right', speed: 100 })
  return player
}

function withRafStub(fn: () => void) {
  const prevRaf = globalThis.requestAnimationFrame
  const prevCancel = globalThis.cancelAnimationFrame
  let nextId = 1
  globalThis.requestAnimationFrame = (() => nextId++) as typeof requestAnimationFrame
  globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame
  try {
    fn()
  } finally {
    globalThis.requestAnimationFrame = prevRaf
    globalThis.cancelAnimationFrame = prevCancel
  }
}

test('clampOctaveShift clamps out-of-range and non-finite values', () => {
  assert.equal(clampOctaveShift(-10), -3)
  assert.equal(clampOctaveShift(44), 3)
  assert.equal(clampOctaveShift(Number.NaN), 0)
  assert.equal(clampOctaveShift(Number.POSITIVE_INFINITY), 0)
  assert.equal(clampOctaveShift(1.6), 2)
  assert.equal(clampOctaveShift(-1.4), -1)
  for (let shift = -3; shift <= 3; shift += 1) {
    assert.equal(clampOctaveShift(shift), shift)
  }
})

test('pointer clicks on virtual keyboard ignore octaveShift and advance wait mode including chords', () => {
  withRafStub(() => {
    const player = setupWaitPlayer(
      [
        makePlayableNote('n1', 60, 1_000_000),
        makePlayableNote('n2', 64, 2_000_000),
        makePlayableNote('n3', 67, 2_000_000),
      ],
      -1,
    )
    try {
      const session = player.session!
      assert.equal(session.octaveShift, -1)

      player.enterMelodyWait(session, session.notes[0], 100)
      assert.equal(session.melodyWaitNoteId, 'n1')

      // Pointer click at visual C4 (60) succeeds even though octaveShift = -1
      player.noteInput(60, true, { source: 'pointer' })
      assert.equal(session.notes[0].state, 'hit')
      assert.equal(session.melodyWaitNoteId, undefined)
      assert.equal(player.clock!.state.running, true)
      player.noteInput(60, false, { source: 'pointer' })

      // Pointer chord click at E4 (64) + G4 (67) also completes and advances
      player.enterMelodyWait(session, session.notes[1], 200)
      assert.equal(session.melodyWaitNoteId, 'n2')
      player.noteInput(64, true, { source: 'pointer' })
      assert.equal(player.clock!.state.running, false)
      player.noteInput(67, true, { source: 'pointer' })
      assert.equal(session.notes[1].state, 'hit')
      assert.equal(session.notes[2].state, 'hit')
      assert.equal(session.melodyWaitNoteId, undefined)
      assert.equal(player.clock!.state.running, true)
    } finally {
      player.clock?.stop()
    }
  })
})

test('midi input respects octaveShift and setOctaveShift updates active wait mode live', () => {
  withRafStub(() => {
    const player = setupWaitPlayer(
      [
        makePlayableNote('n1', 60, 1_000_000),
        makePlayableNote('n2', 60, 2_000_000),
      ],
      -1,
    )
    try {
      const session = player.session!
      player.enterMelodyWait(session, session.notes[0], 100)

      // While octaveShift = -1, MIDI 60 (C4) does not hit C4 (60), whereas MIDI 48 (C3 = 60 + (-1)*12) does
      player.noteInput(60, true, { source: 'midi' })
      assert.equal(session.notes[0].state, 'waiting')
      assert.equal(player.clock!.state.running, false)
      player.noteInput(60, false, { source: 'midi' })

      player.noteInput(48, true, { source: 'midi' })
      assert.equal(session.notes[0].state, 'hit')
      assert.equal(session.melodyWaitNoteId, undefined)
      assert.equal(player.clock!.state.running, true)
      player.noteInput(48, false, { source: 'midi' })

      // Live reset via setOctaveShift(0) immediately lets MIDI 60 match n2
      player.enterMelodyWait(session, session.notes[1], 200)
      player.setOctaveShift(0)
      assert.equal(session.octaveShift, 0)

      player.noteInput(60, true, { source: 'midi' })
      assert.equal(session.notes[1].state, 'hit')
      assert.equal(session.melodyWaitNoteId, undefined)
      assert.equal(player.clock!.state.running, true)
    } finally {
      player.clock?.stop()
    }
  })
})
