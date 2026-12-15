import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { usePlayerStore } from '../src/stores/playerStore'
import { useSettingsStore } from '../src/stores/settingsStore'
import { applySessionOptions, createPlaySession, type SessionNote } from '../src/modules/game/playSession'
import { createDefaultTrackProperties } from '../src/modules/game/trackProperties'
import { findHit, findPlayableWaitingNoteDueBy } from '../src/modules/game/hitDetection'
import { awardHoldPoints } from '../src/modules/game/scoring'
import { MidiPlayerClock } from '../src/modules/midi/midiPlayerClock'

function makeNote(id: string, noteId: number, start: number, end: number, hand: 'left' | 'right' = 'right'): SessionNote {
  return {
    id,
    trackId: 0,
    noteId,
    start,
    end,
    velocity: 90,
    channel: 0,
    hand,
    state: 'waiting',
  }
}

function createConfiguredPlayer(notes: SessionNote[], leadInDuration = 3) {
  setActivePinia(createPinia())
  const settings = useSettingsStore()
  settings.keyboardRangeMode = '88-keys'
  const player = usePlayerStore()
  const tracks = createDefaultTrackProperties([{ trackId: 0, role: 'right' }])
  player.session = createPlaySession(notes, [], tracks, {
    mode: 'listen',
    handSelection: 'both',
    speed: 100,
    leadInDuration,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 10_000_000,
  })
  player.clock = new MidiPlayerClock(10_000_000, () => 100, () => {}, { leadInUs: leadInDuration * 1_000_000 })
  return { player, settings }
}

test('configureSession after prior playback resets currentUs and preserves waiting notes for practice, performance, and noteMemory', () => {
  const notes = [
    makeNote('n1', 60, 1_000_000, 1_600_000),
    makeNote('n2', 64, 2_000_000, 2_600_000),
    makeNote('n3', 67, 3_000_000, 3_600_000),
  ]
  const { player } = createConfiguredPlayer(notes, 3)

  // Simulate playing song all the way to 8s in listen mode
  player.configureSession({ mode: 'listen', handSelection: 'both', speed: 100 })
  player.session!.currentUs = 8_000_000
  player.currentProgress = 0.8

  // Switch to practice (Luyện nhịp)
  player.configureSession({ mode: 'practice', handSelection: 'right', speed: 100 })
  assert.equal(player.session!.currentUs, -3_000_000)
  assert.equal(player.currentProgress, 0)
  assert.deepEqual(player.session!.notes.map(n => n.state), ['waiting', 'waiting', 'waiting'])

  // Play note 1 on time and hold for 400ms -> must hit and score points
  player.session!.currentUs = 1_000_000
  player.noteInput(60, true, { source: 'midi' })
  assert.equal(player.session!.notes[0].state, 'hit')
  assert.equal(player.session!.score.notesUserActuallyPlayed, 1)
  assert.equal(player.session!.score.strayNotes, 0)
  awardHoldPoints(player.session!.score, 1_400_000, 'practice')
  assert.ok(player.session!.score.score > 0, 'practice mode should award points when holding hit note')
  player.noteInput(60, false, { source: 'midi' })

  // Simulate advancing to end of song, then switch to performance (Biểu diễn)
  player.session!.currentUs = 10_000_000
  player.configureSession({ mode: 'performance', handSelection: 'right', speed: 100 })
  assert.equal(player.session!.currentUs, -3_000_000)
  assert.deepEqual(player.session!.notes.map(n => n.state), ['waiting', 'waiting', 'waiting'])

  player.session!.currentUs = 1_000_000
  player.noteInput(60, true, { source: 'midi' })
  assert.equal(player.session!.notes[0].state, 'hit')
  assert.equal(player.session!.score.notesUserActuallyPlayed, 1)
  assert.equal(player.session!.score.strayNotes, 0)
  awardHoldPoints(player.session!.score, 1_400_000, 'performance')
  assert.ok(player.session!.score.score > 0, 'performance mode should award points when holding hit note')
  player.noteInput(60, false, { source: 'midi' })

  // Simulate advancing again, then switch to noteMemory (Luyện giai điệu)
  player.session!.currentUs = 9_500_000
  player.configureSession({ mode: 'noteMemory', handSelection: 'right', speed: 100 })
  assert.equal(player.session!.currentUs, -3_000_000)
  assert.deepEqual(player.session!.notes.map(n => n.state), ['waiting', 'waiting', 'waiting'])

  // Wait mode must detect and wait on the very first note
  const due = findPlayableWaitingNoteDueBy(
    player.session!.notes,
    player.session!.tracks,
    player.session!.handSelection,
    1_000_000,
    player.session!,
  )
  assert.equal(due.note?.id, 'n1')

  // And findHit must match it
  const hit = findHit(
    player.session!.notes,
    player.session!.tracks,
    player.session!.handSelection,
    60,
    1_000_000,
    player.session!,
  )
  assert.equal(hit?.id, 'n1')
})

test('refreshKeyboardRange mid-song in noteMemory preserves staggered chord notes within CHORD_START_TOLERANCE_US', () => {
  const notes = [
    makeNote('early-out', 36, 500_000, 900_000),
    makeNote('chord-a', 60, 1_998_500, 2_500_000),
    makeNote('chord-b', 64, 2_000_000, 2_500_000),
  ]
  const { player, settings } = createConfiguredPlayer(notes, 0)
  player.configureSession({ mode: 'noteMemory', handSelection: 'right', speed: 100 })
  player.session!.currentUs = 2_000_000
  player.session!.melodyWaitNoteId = 'chord-b'

  settings.keyboardRangeMode = '88-keys'
  player.refreshKeyboardRange()

  assert.equal(player.session!.notes[0].state, 'done')
  assert.equal(player.session!.notes[1].state, 'waiting')
  assert.equal(player.session!.notes[2].state, 'waiting')
})

test('applySessionOptions resets currentUs to negative leadInDuration', () => {
  const notes = [makeNote('n1', 60, 1_000_000, 1_500_000)]
  const tracks = createDefaultTrackProperties([{ trackId: 0, role: 'right' }])
  const session = createPlaySession(notes, [], tracks, {
    mode: 'listen',
    handSelection: 'both',
    speed: 100,
    leadInDuration: 4,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 5_000_000,
  })
  session.currentUs = 4_500_000
  applySessionOptions(session, { mode: 'practice', handSelection: 'right', speed: 100 })
  assert.equal(session.currentUs, -4_000_000)
  assert.equal(session.notes[0].state, 'waiting')
})
