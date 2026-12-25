import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { writeMidi } from 'midi-file'
import { usePlayerStore } from '../src/stores/playerStore'
import { useProfileStore } from '../src/stores/profileStore'
import { getNoteRenderLayerPriority, pickHighestPriorityCandidate, sortNotesByRenderLayer, type TrackProperties } from '../src/modules/game/trackProperties'
import { findNoteAtPoint } from '../src/modules/render/pianoRollLayout'
import { createRecordRenderScene } from '../src/modules/render/record/recordRenderModel'
import { computeUpcomingKeyPreviews } from '../src/modules/render/upcomingKeyPreview'
import { AutoNotePlayer } from '../src/modules/audio/autoNotePlayer'
import { createPlaySession } from '../src/modules/game/playSession'

function buildThreeTrackSong() {
  const ppq = 480
  const midiBytes = writeMidi({
    header: { format: 1, numTracks: 3, ticksPerBeat: ppq },
    tracks: [
      // Track 0: Right hand melody (all >= C4)
      [
        { deltaTime: 0, meta: true, type: 'setTempo', microsecondsPerBeat: 500000 },
        { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 70, velocity: 90 },
        { deltaTime: ppq * 2, channel: 0, type: 'noteOff', noteNumber: 70, velocity: 0 },
        { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 75, velocity: 90 },
        { deltaTime: ppq * 2, channel: 0, type: 'noteOff', noteNumber: 75, velocity: 0 },
        { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 82, velocity: 90 },
        { deltaTime: ppq * 2, channel: 0, type: 'noteOff', noteNumber: 82, velocity: 0 },
        { deltaTime: 0, meta: true, type: 'endOfTrack' },
      ],
      // Track 1: Background chord accompaniment (mixed pitches below and above C4)
      [
        { deltaTime: 0, channel: 1, type: 'noteOn', noteNumber: 55, velocity: 75 },
        { deltaTime: 0, channel: 1, type: 'noteOn', noteNumber: 63, velocity: 75 },
        { deltaTime: 0, channel: 1, type: 'noteOn', noteNumber: 67, velocity: 75 },
        { deltaTime: ppq * 2, channel: 1, type: 'noteOff', noteNumber: 55, velocity: 0 },
        { deltaTime: 0, channel: 1, type: 'noteOff', noteNumber: 63, velocity: 0 },
        { deltaTime: 0, channel: 1, type: 'noteOff', noteNumber: 67, velocity: 0 },
        { deltaTime: 0, meta: true, type: 'endOfTrack' },
      ],
      // Track 2: Left hand bass (all < C4)
      [
        { deltaTime: 0, channel: 2, type: 'noteOn', noteNumber: 48, velocity: 85 },
        { deltaTime: ppq * 2, channel: 2, type: 'noteOff', noteNumber: 48, velocity: 0 },
        { deltaTime: 0, channel: 2, type: 'noteOn', noteNumber: 43, velocity: 85 },
        { deltaTime: ppq * 2, channel: 2, type: 'noteOff', noteNumber: 43, velocity: 0 },
        { deltaTime: 0, meta: true, type: 'endOfTrack' },
      ],
    ],
  })

  return {
    id: 'song-bg-fingering',
    title: 'Background Track Fingering Test',
    hash: 'bg-fingering-hash',
    playbackHash: 'bg-fingering-hash',
    data: Buffer.from(midiBytes).toString('base64'),
    noteCount: 8,
    durationMs: 3000,
    trackCount: 3,
    addedAt: 0,
  } as any
}

test('background tracks are completely excluded from auto, manual, saved, and imported fingering', async () => {
  setActivePinia(createPinia())
  const player = usePlayerStore()
  const profiles = useProfileStore()
  const song = buildThreeTrackSong()

  try {
    await player.loadSong(song)
    assert.ok(player.session)

    const t0 = player.session.tracks.find(t => t.trackId === 0)!
    const t1 = player.session.tracks.find(t => t.trackId === 1)!
    const t2 = player.session.tracks.find(t => t.trackId === 2)!
    assert.equal(t0.role, 'right')
    assert.equal(t1.role, 'background')
    assert.equal(t2.role, 'left')

    // 1. Fresh loadSong sets background track notes to hand='unknown' and finger=null
    const bgNotesInitial = player.session.notes.filter(n => n.trackId === 1)
    assert.ok(bgNotesInitial.length === 3)
    for (const note of bgNotesInitial) {
      assert.equal(note.hand, 'unknown')
      assert.equal(note.finger ?? null, null)
    }

    // 2. autoAssignFingers ignores background track even if stale/manual fingers exist on it, and clears them
    player.session.notes = player.session.notes.map(note =>
      note.trackId === 1 ? { ...note, hand: 'right', finger: 5, fingerSource: 'manual' } : note
    )
    await player.autoAssignFingers('M', 'drop')
    assert.equal(player.fingeringError, null)

    const rhNotes = player.session.notes.filter(n => n.trackId === 0)
    const bgNotesAfterAuto = player.session.notes.filter(n => n.trackId === 1)
    const lhNotes = player.session.notes.filter(n => n.trackId === 2)
    assert.ok(rhNotes.every(n => n.hand === 'right' && n.finger != null))
    assert.ok(lhNotes.every(n => n.hand === 'left' && n.finger != null))
    for (const note of bgNotesAfterAuto) {
      assert.equal(note.hand, 'unknown')
      assert.equal(note.finger ?? null, null)
      assert.equal(note.fingerSource, undefined)
    }

    // 3. setNoteFinger refuses to assign a finger to a background track note
    const bgTarget = bgNotesAfterAuto[0]
    player.setNoteFinger(bgTarget.id, 4, 'right', 'manual')
    const bgAfterManualAttempt = player.session.notes.find(n => n.id === bgTarget.id)!
    assert.equal(bgAfterManualAttempt.hand, 'unknown')
    assert.equal(bgAfterManualAttempt.finger ?? null, null)

    // 4. applyImportedFingering ignores entries targeting background tracks
    const rhFirst = rhNotes[0]
    player.applyImportedFingering([
      { noteId: bgTarget.id, hand: 'right', finger: 3, source: 'manual' },
      { noteId: rhFirst.id, hand: 'right', finger: 2, source: 'manual' },
    ], 'M')
    const bgAfterImport = player.session.notes.find(n => n.id === bgTarget.id)!
    const rhAfterImport = player.session.notes.find(n => n.id === rhFirst.id)!
    assert.equal(bgAfterImport.hand, 'unknown')
    assert.equal(bgAfterImport.finger ?? null, null)
    assert.equal(rhAfterImport.finger, 2)

    // 5. Switching a hand track to 'background' via setTrackRole clears auto & manual fingers and purges saved fingering
    player.setTrackRole(0, 'background')
    const t0AfterBg = player.session.notes.filter(n => n.trackId === 0)
    for (const note of t0AfterBg) {
      assert.equal(note.hand, 'unknown')
      assert.equal(note.finger ?? null, null)
      assert.equal(note.fingerSource, undefined)
    }
    const savedAfterBg = profiles.fingeringFor(song.id)
    assert.ok(savedAfterBg)
    const t0NoteIds = new Set(t0AfterBg.map(n => n.id))
    const t1NoteIds = new Set(bgNotesAfterAuto.map(n => n.id))
    assert.equal(savedAfterBg.assignments.some(a => t0NoteIds.has(a.noteId) || t1NoteIds.has(a.noteId)), false)

    // 6. Reloading song with stale saved fingering for background tracks does NOT restore them
    profiles.saveFingering(song.id, [
      { noteId: bgTarget.id, hand: 'right', finger: 5, source: 'manual' },
      { noteId: rhFirst.id, hand: 'right', finger: 1, source: 'auto' },
      { noteId: lhNotes[0].id, hand: 'left', finger: 5, source: 'auto' },
    ])
    await player.loadSong(song)
    const reloadedBg0 = player.session.notes.find(n => n.id === rhFirst.id)!
    const reloadedBg1 = player.session.notes.find(n => n.id === bgTarget.id)!
    const reloadedLh = player.session.notes.find(n => n.id === lhNotes[0].id)!
    assert.equal(reloadedBg0.hand, 'unknown')
    assert.equal(reloadedBg0.finger ?? null, null)
    assert.equal(reloadedBg1.hand, 'unknown')
    assert.equal(reloadedBg1.finger ?? null, null)
    assert.equal(reloadedLh.hand, 'left')
    assert.equal(reloadedLh.finger, 5)
  } finally {
    player.clock?.stop()
  }
})

test('render layer order prioritizes right hand above left hand above background and findNoteAtPoint matches', () => {
  const tracks: TrackProperties[] = [
    { trackId: 0, mode: 'youPlay', color: '#4e9a06', hitColor: '#fff', blackColor: '#000', role: 'right', handAssignment: 'right', instrumentProgram: 0 },
    { trackId: 1, mode: 'youPlay', color: '#729fcf', hitColor: '#fff', blackColor: '#000', role: 'left', handAssignment: 'left', instrumentProgram: 0 },
    { trackId: 2, mode: 'playedAutomatically', color: '#f57900', hitColor: '#fff', blackColor: '#000', role: 'background', instrumentProgram: 0 },
  ]
  const tracksById = new Map(tracks.map(t => [t.trackId, t]))

  assert.equal(getNoteRenderLayerPriority(tracks[0], 'right'), 2)
  assert.equal(getNoteRenderLayerPriority(tracks[1], 'left'), 1)
  assert.equal(getNoteRenderLayerPriority(tracks[2], 'right'), 0)

  const overlapping = [
    { id: 'rh-1', trackId: 0, hand: 'right' as const, x: 10, y: 100, width: 20, height: 60 },
    { id: 'lh-1', trackId: 1, hand: 'left' as const, x: 10, y: 100, width: 20, height: 60 },
    { id: 'bg-1', trackId: 2, hand: 'unknown' as const, x: 10, y: 100, width: 20, height: 60 },
    { id: 'bg-2', trackId: 2, hand: 'unknown' as const, x: 10, y: 100, width: 20, height: 60 },
  ]
  const sorted = sortNotesByRenderLayer(overlapping, tracksById)
  assert.deepEqual(sorted.map(n => n.id), ['bg-1', 'bg-2', 'lh-1', 'rh-1'])
  assert.equal(findNoteAtPoint(sorted, 20, 80)?.id, 'rh-1')

  const leftAndBg = sortNotesByRenderLayer([overlapping[1], overlapping[2]], tracksById)
  assert.deepEqual(leftAndBg.map(n => n.id), ['bg-1', 'lh-1'])
  assert.equal(findNoteAtPoint(leftAndBg, 20, 80)?.id, 'lh-1')
})

test('createRecordRenderScene preserves track role and strips fingers from background notes', () => {
  const tracks: TrackProperties[] = [
    { trackId: 0, mode: 'youPlay', color: '#4e9a06', hitColor: '#fff', blackColor: '#000', role: 'right', handAssignment: 'right', instrumentProgram: 0 },
    { trackId: 1, mode: 'playedAutomatically', color: '#f57900', hitColor: '#fff', blackColor: '#000', role: 'background', instrumentProgram: 0 },
  ]
  const session = createPlaySession([
    { id: 'rh', trackId: 0, noteId: 72, start: 0, end: 500_000, velocity: 90, channel: 0, hand: 'right', finger: 5, fingerSource: 'auto', state: 'waiting' },
    { id: 'bg', trackId: 1, noteId: 72, start: 0, end: 500_000, velocity: 90, channel: 1, hand: 'right', finger: 3, fingerSource: 'manual', state: 'waiting' },
  ], [], tracks, { speed: 100, leadInDuration: 0, zoomPercent: 100, octaveShift: 0 })

  const scene = createRecordRenderScene(session, 'Test')
  assert.equal(scene.tracks.find(t => t.trackId === 0)?.role, 'right')
  assert.equal(scene.tracks.find(t => t.trackId === 1)?.role, 'background')
  assert.equal(scene.notes.find(n => n.id === 'rh')?.finger, 5)
  assert.equal(scene.notes.find(n => n.id === 'bg')?.finger, null)
  assert.equal(scene.notes.find(n => n.id === 'bg')?.fingerSource, undefined)
})

test('AutoNotePlayer active key priority keeps right > left > background even when lower priority starts later', () => {
  const tracks: TrackProperties[] = [
    { trackId: 0, mode: 'playedAutomatically', color: '#4e9a06', hitColor: '#fff', blackColor: '#000', role: 'right', handAssignment: 'right', instrumentProgram: 0 },
    { trackId: 1, mode: 'playedAutomatically', color: '#729fcf', hitColor: '#fff', blackColor: '#000', role: 'left', handAssignment: 'left', instrumentProgram: 0 },
    { trackId: 2, mode: 'playedAutomatically', color: '#f57900', hitColor: '#fff', blackColor: '#000', role: 'background', instrumentProgram: 0 },
  ]
  const session = createPlaySession([], [], tracks, { mode: 'listen', handSelection: 'both', speed: 100, leadInDuration: 0, zoomPercent: 100, octaveShift: 0 })
  const autoPlayer = new AutoNotePlayer()
  const addAutoActive = (autoPlayer as unknown as {
    addAutoActiveNote: (s: typeof session, id: string, noteId: number, hand: 'left' | 'right' | 'unknown', trackId: number) => void
  }).addAutoActiveNote.bind(autoPlayer)

  // Left starts first, then background starts later -> left must still win
  addAutoActive(session, 'n-lh', 60, 'left', 1)
  addAutoActive(session, 'n-bg', 60, 'unknown', 2)
  assert.equal(session.autoActiveNoteTrackIds.get(60), 1)
  assert.equal(session.autoActiveNoteHands.get(60), 'left')

  // Right starts, then another background note starts -> right must win
  addAutoActive(session, 'n-rh', 60, 'right', 0)
  addAutoActive(session, 'n-bg-2', 60, 'unknown', 2)
  assert.equal(session.autoActiveNoteTrackIds.get(60), 0)
  assert.equal(session.autoActiveNoteHands.get(60), 'right')
})

test('keyboard priority helper and upcomingKeyPreview prioritize right > left > background', () => {
  const tracks: TrackProperties[] = [
    { trackId: 0, mode: 'playedAutomatically', color: '#4e9a06', hitColor: '#fff', blackColor: '#000', role: 'right', handAssignment: 'right', instrumentProgram: 0 },
    { trackId: 1, mode: 'playedAutomatically', color: '#729fcf', hitColor: '#fff', blackColor: '#000', role: 'left', handAssignment: 'left', instrumentProgram: 0 },
    { trackId: 2, mode: 'playedAutomatically', color: '#f57900', hitColor: '#fff', blackColor: '#000', role: 'background', instrumentProgram: 0 },
  ]
  const tracksById = new Map(tracks.map(t => [t.trackId, t]))

  const bgAuto = { source: 'auto', trackId: 2, hand: 'unknown' as const }
  const lhTimeline = { source: 'timeline', trackId: 1, hand: 'left' as const }
  const rhInput = { source: 'input', trackId: 0, hand: 'right' as const }
  const lhInput = { source: 'input', trackId: 1, hand: 'left' as const }
  assert.equal(
    pickHighestPriorityCandidate([bgAuto, lhTimeline], c => getNoteRenderLayerPriority(tracksById.get(c.trackId), c.hand))?.source,
    'timeline',
  )
  assert.equal(
    pickHighestPriorityCandidate([bgAuto, lhInput, rhInput], c => getNoteRenderLayerPriority(tracksById.get(c.trackId), c.hand))?.source,
    'input',
  )
  assert.equal(
    pickHighestPriorityCandidate([rhInput, lhInput], c => getNoteRenderLayerPriority(tracksById.get(c.trackId), c.hand))?.trackId,
    0,
  )
  assert.equal(
    pickHighestPriorityCandidate([lhInput, lhTimeline], c => getNoteRenderLayerPriority(tracksById.get(c.trackId), c.hand))?.source,
    'input',
  )

  const notes = [
    { id: 'bg-early', trackId: 2, noteId: 60, start: 100_000, end: 500_000, velocity: 80, channel: 1, hand: 'unknown' as const, finger: 3, state: 'waiting' as const },
    { id: 'lh-later', trackId: 1, noteId: 60, start: 250_000, end: 600_000, velocity: 80, channel: 2, hand: 'left' as const, finger: 1, state: 'waiting' as const },
    { id: 'rh-same', trackId: 0, noteId: 60, start: 300_000, end: 700_000, velocity: 80, channel: 0, hand: 'right' as const, finger: 2, state: 'waiting' as const },
    { id: 'bg-only', trackId: 2, noteId: 64, start: 100_000, end: 500_000, velocity: 80, channel: 1, hand: 'unknown' as const, finger: 4, state: 'waiting' as const },
  ]
  for (const previewMode of ['distance', 'arpeggio'] as const) {
    const previews = computeUpcomingKeyPreviews({
      notes,
      tracks,
      handSelection: 'both',
      mode: 'listen',
      currentUs: 0,
      windowUs: 2_000_000,
      tempoMap: [{ pulse: 0, timeUs: 0, microsecondsPerQuarter: 500_000 }],
      previewMode,
      opacityLevel: 80,
    })
    const c4 = previews.find(p => p.noteId === 60)!
    const e4 = previews.find(p => p.noteId === 64)!
    assert.equal(c4.color, '#4e9a06')
    assert.equal(c4.finger, 2)
    assert.equal(e4.color, '#f57900')
    assert.equal(e4.finger, null)
  }
})
