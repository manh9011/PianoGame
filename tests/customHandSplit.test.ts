import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { computeFingerEndUs, splitHandsByC4, splitHandsSmart } from '../src/modules/game/customHandSplit'
import { createDefaultTrackProperties, getSheetTrackIds, getSheetTrackSelectionKey, hashCustomNoteHands, isTrackRoleComplete } from '../src/modules/game/trackProperties'
import { handMatches, isPlayableNote } from '../src/modules/game/hitDetection'
import { createPlaySession, type SessionNote } from '../src/modules/game/playSession'
import { summarizeStats } from '../src/modules/game/songStatistics'
import { trackSelectionKeyForTracks } from '../src/modules/game/scoreKeys'
import { AutoNotePlayer } from '../src/modules/audio/autoNotePlayer'
import { usePlayerStore } from '../src/stores/playerStore'
import { useProfileStore } from '../src/stores/profileStore'

function makeNote(id: string, noteId: number, start: number, end: number, velocity = 80, trackId = 0, hand: SessionNote['hand'] = 'left'): SessionNote {
  return { id, trackId, noteId, start, end, velocity, channel: 0, hand, defaultHand: hand, state: 'waiting' }
}

test('computeFingerEndUs caps finger occupation during sustain pedal or short overlap without mutating end', () => {
  const notes = [
    { id: 'n1', noteId: 60, start: 0, end: 1_000_000, velocity: 80 },
    { id: 'n2', noteId: 64, start: 500_000, end: 900_000, velocity: 80 },
    { id: 'n3', noteId: 67, start: 940_000, end: 1_200_000, velocity: 80 },
  ]
  const withoutPedal = computeFingerEndUs(notes, [], 38_000)
  assert.equal(withoutPedal[0], 940_000)
  assert.equal(withoutPedal[1], 900_000)

  const withPedal = computeFingerEndUs(notes, [{ controllerNumber: 64, timeUs: 100_000, value: 127 }], 38_000)
  assert.equal(withPedal[0], 500_000)
  assert.equal(notes[0].end, 1_000_000)
})

test('splitHandsByC4 splits at C4 and filters unplayable overflow chords to background', () => {
  const notes = [
    makeNote('bass', 48, 0, 500_000, 90),
    makeNote('c4', 60, 0, 500_000, 90),
    makeNote('rh1', 62, 1_000_000, 1_500_000, 88),
    makeNote('rh2', 64, 1_000_000, 1_500_000, 60),
    makeNote('rh3', 65, 1_000_000, 1_500_000, 58),
    makeNote('rh4', 67, 1_000_000, 1_500_000, 56),
    makeNote('rh5', 69, 1_000_000, 1_500_000, 54),
    makeNote('rh6', 72, 1_000_000, 1_500_000, 92),
  ]
  const res = splitHandsByC4(notes)
  assert.equal(res.assignments.bass, 'left')
  assert.equal(res.assignments.c4, 'right')
  assert.equal(res.assignments.rh1, 'right')
  assert.equal(res.assignments.rh6, 'right')
  assert.equal(res.counts.background >= 1, true)
  assert.equal(res.counts.left + res.counts.right + res.counts.background, notes.length)
})

test('splitHandsSmart partitions two-hand passage and demotes impossible chord overflow to background', () => {
  const notes = [
    // Simple two-hand bar
    makeNote('l1', 48, 0, 450_000, 82),
    makeNote('l2', 55, 0, 450_000, 78),
    makeNote('r1', 64, 0, 450_000, 85),
    makeNote('r2', 72, 0, 450_000, 88),
    // Impossible dense 12-note simultaneous cluster
    ...Array.from({ length: 12 }, (_, i) => makeNote(`c${i}`, 40 + i * 3, 1_000_000, 1_500_000, i === 0 || i === 11 ? 95 : 55)),
  ]
  const res = splitHandsSmart(notes)
  assert.equal(res.assignments.l1, 'left')
  assert.equal(res.assignments.l2, 'left')
  assert.equal(res.assignments.r1, 'right')
  assert.equal(res.assignments.r2, 'right')
  assert.ok(res.counts.background >= 2, `expected overflow notes moved to background, got ${JSON.stringify(res.counts)}`)
  assert.equal(res.counts.left + res.counts.right + res.counts.background, notes.length)
})

test('custom TrackRole updates playability, auto-play background notes, score counts, and score bucket key', () => {
  const tracks = createDefaultTrackProperties([{ trackId: 0, role: 'custom' }])
  tracks[0].customNoteHands = { nL: 'left', nR: 'right', nB: 'background' }
  assert.equal(isTrackRoleComplete(tracks[0]), true)
  assert.deepEqual(getSheetTrackIds(tracks), [0])

  const key1 = getSheetTrackSelectionKey(tracks)
  assert.equal(key1, `0:custom:${hashCustomNoteHands(tracks[0].customNoteHands)}`)
  tracks[0].customNoteHands = { nL: 'right', nR: 'right', nB: 'background' }
  const key2 = trackSelectionKeyForTracks(tracks)
  assert.notEqual(key1, key2)

  tracks[0].mode = 'youPlay'
  const notes: SessionNote[] = [
    makeNote('nL', 48, 0, 500_000, 80, 0, 'left'),
    makeNote('nR', 67, 0, 500_000, 80, 0, 'right'),
    makeNote('nB', 60, 0, 500_000, 80, 0, 'unknown'),
  ]
  const session = createPlaySession(notes, [], tracks, {
    mode: 'practice',
    handSelection: 'both',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 1_000_000,
  })
  session.setupComplete = true

  assert.equal(handMatches('both', session.notes[2]), false)
  assert.equal(isPlayableNote(session.notes[0], tracks, 'both', session), true)
  assert.equal(isPlayableNote(session.notes[1], tracks, 'both', session), true)
  assert.equal(isPlayableNote(session.notes[2], tracks, 'both', session), false)
  assert.equal(isPlayableNote(session.notes[0], tracks, 'left', session), true)
  assert.equal(isPlayableNote(session.notes[1], tracks, 'left', session), false)

  const statsBoth = summarizeStats(session.score, session)
  assert.equal(statsBoth.totalPlayableNotes, 2)
  assert.equal(statsBoth.trackSelectionKey, key2)
  assert.equal(summarizeStats(session.score, session, { handSelection: 'left' }).totalPlayableNotes, 1)
  assert.equal(summarizeStats(session.score, session, { handSelection: 'right' }).totalPlayableNotes, 1)

  const played: string[] = []
  const autoPlayer = new AutoNotePlayer()
  ;(autoPlayer as unknown as { usingSynth: boolean }).usingSynth = true
  ;(autoPlayer as unknown as { synth: unknown }).synth = {
    noteOn: async (key: string) => { played.push(key) },
    noteOff: () => {},
    allNotesOff: () => {},
  }
  session.currentUs = 100_000
  autoPlayer.tick(session)
  assert.deepEqual(played, ['nB'])
})

test('playerStore.setTrackCustomHands updates note hands, persists custom map, and switches roles cleanly', () => {
  setActivePinia(createPinia())
  const player = usePlayerStore()
  const profiles = useProfileStore()
  player.song = {
    id: 'song-custom-test',
    hash: 'hash-custom-test',
    title: 'Custom Hand Test',
    durationMs: 2000,
    trackCount: 1,
    noteCount: 3,
    addedAt: 1,
    sourceType: 'midi',
  } as NonNullable<typeof player.song>

  const tracks = createDefaultTrackProperties([{ trackId: 0, role: 'right' }])
  tracks[0].mode = 'youPlay'
  const notes: SessionNote[] = [
    makeNote('a', 48, 0, 500_000, 80, 0, 'right'),
    makeNote('b', 60, 0, 500_000, 80, 0, 'right'),
    makeNote('c', 72, 0, 500_000, 80, 0, 'right'),
  ]
  player.session = createPlaySession(notes, [], tracks, {
    mode: 'practice',
    handSelection: 'both',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 1_000_000,
  })

  player.setTrackCustomHands(0, { a: 'left', b: 'background' })
  assert.equal(player.session.tracks[0].role, 'custom')
  assert.deepEqual(player.session.tracks[0].customNoteHands, { a: 'left', b: 'background' })
  assert.equal(player.session.notes[0].hand, 'left')
  assert.equal(player.session.notes[1].hand, 'unknown')
  assert.equal(player.session.notes[2].hand, 'right')

  const saved = profiles.trackSettingsFor('song-custom-test')
  assert.equal(saved?.tracks[0].role, 'custom')
  assert.deepEqual(saved?.tracks[0].customNoteHands, { a: 'left', b: 'background' })

  player.setTrackRole(0, 'right')
  assert.equal(player.session.tracks[0].customNoteHands, undefined)
  assert.equal(player.session.notes[0].hand, 'right')
  assert.equal(player.session.notes[1].hand, 'right')
})
