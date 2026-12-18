import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { usePlayerStore } from '../src/stores/playerStore'
import { useSettingsStore } from '../src/stores/settingsStore'
import { findPlayableWaitingNoteDueBy, resolveNoteStateAfterSeek } from '../src/modules/game/hitDetection'
import { createPlaySession, type SessionNote } from '../src/modules/game/playSession'
import { createDefaultTrackProperties } from '../src/modules/game/trackProperties'
import { MidiPlayerClock } from '../src/modules/midi/midiPlayerClock'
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

function setupNoteMemoryPlayer(notes: SessionNote[]) {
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
    octaveShift: 0,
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

test('wait mode resumes cleanly after seeking onto a waiting note, into a gap, and across drag-seek unblock', () => {
  withRafStub(() => {
    const player = setupNoteMemoryPlayer([
      makePlayableNote('n1', 60, 1_000_000),
      makePlayableNote('n2', 64, 3_000_000),
    ])
    try {
      const session = player.session!
      player.enterMelodyWait(session, session.notes[0], 100)
      assert.equal(session.melodyWaitNoteId, 'n1')
      assert.equal(player.clock!.state.running, false)

      // 1. Seek directly onto n2 -> latches n2, then pressing E4 (64) hits and resumes playback
      player.seekToUs(3_000_000)
      assert.equal(session.melodyWaitNoteId, 'n2')
      assert.equal(player.clock!.state.running, false)
      player.noteInput(64, true, { source: 'midi' })
      assert.equal(session.notes[1].state, 'hit')
      assert.equal(session.melodyWaitNoteId, undefined)
      assert.equal(player.clock!.state.running, true)
      assert.equal(session.paused, false)
      player.noteInput(64, false, { source: 'midi' })

      // 2. While waiting on n1, seek forward past n1 into an empty gap -> resumes playback without snapping back
      player.seekToUs(1_000_000)
      assert.equal(session.melodyWaitNoteId, 'n1')
      player.seekToUs(2_000_000)
      assert.equal(session.melodyWaitNoteId, undefined)
      assert.equal(player.clock!.state.running, true)
      assert.equal(session.paused, false)

      // 3. Drag-seek (blockPlaybackOutput -> seekToUs -> unblockPlaybackOutput) resumes cleanly on unblock
      player.enterMelodyWait(session, session.notes[1], 200)
      assert.equal(session.melodyWaitNoteId, 'n2')
      player.blockPlaybackOutput()
      player.seekToUs(3_500_000)
      assert.equal(player.clock!.state.running, false)
      player.unblockPlaybackOutput()
      assert.equal(player.clock!.state.running, true)
      assert.equal(session.paused, false)
    } finally {
      player.clock?.stop()
    }
  })
})

test('wait mode resumes when paused at a waiting note even if melodyWaitNoteId was not latched', () => {
  withRafStub(() => {
    const player = setupNoteMemoryPlayer([
      makePlayableNote('n1', 60, 1_000_000),
      makePlayableNote('n2', 64, 2_000_000),
    ])
    try {
      const session = player.session!
      session.currentUs = 1_000_000
      session.paused = true
      session.melodyWaitNoteId = undefined
      player.playbackManuallyStopped = false

      player.noteInput(60, true, { source: 'midi' })
      assert.equal(session.notes[0].state, 'hit')
      assert.equal(player.clock!.state.running, true)
      assert.equal(session.paused, false)
    } finally {
      player.clock?.stop()
    }
  })
})

test('stopPlayback prevents seek from auto-resuming playback in wait mode', () => {
  withRafStub(() => {
    const player = setupNoteMemoryPlayer([
      makePlayableNote('n1', 60, 1_000_000),
      makePlayableNote('n2', 64, 3_000_000),
    ])
    try {
      const session = player.session!
      player.enterMelodyWait(session, session.notes[0], 100)
      player.stopPlayback()
      assert.equal(player.playbackManuallyStopped, true)

      player.seekToUs(2_000_000)
      assert.equal(player.clock!.state.running, false)
      assert.equal(session.paused, true)
    } finally {
      player.clock?.stop()
    }
  })
})
