import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { computeFingerEndUs, splitHandsByC4, splitHandsSmart } from '../src/modules/game/customHandSplit'
import {
  createDefaultTrackProperties,
  getSessionHandAvailability,
  getSheetTrackIds,
  getSheetTrackSelectionKey,
  hashCustomNoteHands,
  isHandSelectionAvailable,
  isTrackRoleComplete,
  TRACK_INVISIBLE_COLOR,
} from '../src/modules/game/trackProperties'
import { handMatches, isPlayableNote } from '../src/modules/game/hitDetection'
import { createPlaySession, type SessionNote } from '../src/modules/game/playSession'
import { summarizeStats } from '../src/modules/game/songStatistics'
import { trackSelectionKeyForTracks } from '../src/modules/game/scoreKeys'
import {
  findNotesInTimeXMarquee,
  normalizeSelectionRect,
  rectIntersectsNoteBox,
} from '../src/modules/render/pianoRollLayout'
import { getKeyboardViewport } from '../src/modules/render/keyboardRange'
import { filterSheetSourceTracks } from '../src/modules/sheet/sheetSource'
import type { SheetSourceModel } from '../src/modules/sheet/sheetTypes'
import { createVoicePlans } from '../src/modules/sheet/voiceStaffPartition'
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

test('getSheetTrackIds and getSheetTrackSelectionKey fall back to visible non-hidden background tracks', () => {
  // Single-track visible background song
  const singleBg = [
    { trackId: 0, role: 'background' as const, color: '#ef2929', mode: 'playedAutomatically' as const },
  ]
  assert.deepEqual(getSheetTrackIds(singleBg), [0])
  assert.equal(getSheetTrackSelectionKey(singleBg), '0:background')

  // Multi-track with playable track still excludes background
  const mixed = [
    { trackId: 0, role: 'right' as const, color: '#4e9a06', mode: 'youPlay' as const },
    { trackId: 1, role: 'background' as const, color: '#f57900', mode: 'playedAutomatically' as const },
  ]
  assert.deepEqual(getSheetTrackIds(mixed), [0])
  assert.equal(getSheetTrackSelectionKey(mixed), '0:right')

  // All-background song skips playedButHidden (e.g. percussion)
  const allBgWithHidden = [
    { trackId: 0, role: 'background' as const, color: '#ef2929', mode: 'playedAutomatically' as const },
    { trackId: 1, role: 'background' as const, color: '#f57900', mode: 'playedButHidden' as const },
  ]
  assert.deepEqual(getSheetTrackIds(allBgWithHidden), [0])
  assert.equal(getSheetTrackSelectionKey(allBgWithHidden), '0:background')

  // All tracks invisible returns empty
  const allInvisible = [
    { trackId: 0, role: 'background' as const, color: TRACK_INVISIBLE_COLOR, mode: 'playedAutomatically' as const },
    { trackId: 1, role: 'right' as const, color: TRACK_INVISIBLE_COLOR, mode: 'youPlay' as const },
  ]
  assert.deepEqual(getSheetTrackIds(allInvisible), [])
  assert.equal(getSheetTrackSelectionKey(allInvisible), '')
})

test('createVoicePlans returns empty array without throwing when filterSheetSourceTracks yields no tracks', () => {
  const model: SheetSourceModel = {
    ppq: 480,
    name: 'Empty Test',
    durationTick: 960,
    tempos: [{ tick: 0, bpm: 120, microsecondsPerQuarter: 500_000 }],
    timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
    keySignatures: [],
    tracks: [{
      index: 0,
      name: 'Piano',
      channel: 0,
      instrument: { program: 0, name: 'acoustic grand piano', family: 'piano' },
      notes: [{
        sourceTrackIndex: 0,
        sourceNoteIndex: 0,
        channel: 0,
        pitch: 60,
        velocity: 80,
        startTick: 0,
        endTick: 480,
        notationStartTick: 0,
        notationEndTick: 480,
        staff: 1,
      }],
      controls: [],
      programs: [{ tick: 0, program: 0, channel: 0 }],
      pitchBends: [],
    }],
  }
  const filtered = filterSheetSourceTracks(model, [])
  assert.equal(filtered.tracks.length, 0)
  assert.deepEqual(createVoicePlans(filtered), [])
})

test('marquee selection helpers handle reversed drags, partial overlap, visual floor, and viewport bounds', () => {
  assert.deepEqual(normalizeSelectionRect(100, 200, 40, 80), {
    left: 40,
    top: 80,
    right: 100,
    bottom: 200,
  })

  const rect = normalizeSelectionRect(50, 50, 120, 120)
  // Partial overlap on right/bottom edge
  assert.equal(rectIntersectsNoteBox(rect, { x: 40, y: 60, width: 15, height: 20 }), true)
  // Completely outside horizontally
  assert.equal(rectIntersectsNoteBox(rect, { x: 130, y: 100, width: 20, height: 30 }), false)
  // Completely outside vertically (remember top = y - height)
  assert.equal(rectIntersectsNoteBox(rect, { x: 70, y: 40, width: 20, height: 20 }), false)

  const viewportWidth = 520 // 52 white keys -> 10px per white key
  const viewportHeight = 400
  const windowUs = 4_000_000
  const viewport = getKeyboardViewport({ lowNote: 48, highNote: 72 }, true)
  const notes = [
    // Inside box (C4 = 60, middle time)
    { id: 'c4', noteId: 60, start: 1_000_000, end: 1_500_000 },
    // Very short note whose visual 8px floor (= 80_000 us) overlaps minUs = 1_050_000
    { id: 'short-floor', noteId: 62, start: 990_000, end: 1_000_000 },
    // Out of time range (too late)
    { id: 'late', noteId: 60, start: 3_000_000, end: 3_500_000 },
    // Outside keyboard viewport (noteId 84 > highNote 72)
    { id: 'out-of-vp', noteId: 84, start: 1_000_000, end: 1_500_000 },
    // Outside X range (noteId 48 far left of C4..D4 box)
    { id: 'far-left', noteId: 48, start: 1_000_000, end: 1_500_000 },
  ]

  // Compute X span for C4 (60) and D4 (62)
  const unitW = viewportWidth / viewport.whiteKeyCount
  const c4X = (23 - viewport.startWhiteX) * unitW
  const d4X = (24 - viewport.startWhiteX) * unitW
  const forward = findNotesInTimeXMarquee(notes, {
    minX: c4X + 2,
    maxX: d4X + unitW * 0.5,
    minUs: 1_050_000,
    maxUs: 2_000_000,
    viewportWidth,
    viewportHeight,
    windowUs,
    viewport,
  })
  const reversed = findNotesInTimeXMarquee(notes, {
    minX: d4X + unitW * 0.5,
    maxX: c4X + 2,
    minUs: 2_000_000,
    maxUs: 1_050_000,
    viewportWidth,
    viewportHeight,
    windowUs,
    viewport,
  })

  assert.deepEqual(forward.map(n => n.id), ['c4', 'short-floor'])
  assert.deepEqual(reversed.map(n => n.id), ['c4', 'short-floor'])
})

test('getSessionHandAvailability and isHandSelectionAvailable gate hands Synthesia-style', () => {
  // Left only
  const leftOnly = getSessionHandAvailability(
    [{ trackId: 0, role: 'left', mode: 'youPlay', color: '#729fcf' }],
    [{ trackId: 0, hand: 'left' }],
  )
  assert.deepEqual(leftOnly, { hasLeft: true, hasRight: false })
  assert.equal(isHandSelectionAvailable('left', leftOnly), true)
  assert.equal(isHandSelectionAvailable('right', leftOnly), false)
  assert.equal(isHandSelectionAvailable('both', leftOnly), false)

  // Right only
  const rightOnly = getSessionHandAvailability(
    [{ trackId: 0, role: 'right', mode: 'youPlay', color: '#4e9a06' }],
    [{ trackId: 0, hand: 'right' }],
  )
  assert.deepEqual(rightOnly, { hasLeft: false, hasRight: true })
  assert.equal(isHandSelectionAvailable('left', rightOnly), false)
  assert.equal(isHandSelectionAvailable('right', rightOnly), true)
  assert.equal(isHandSelectionAvailable('both', rightOnly), false)

  // Background only
  const bgOnly = getSessionHandAvailability(
    [{ trackId: 0, role: 'background', mode: 'playedAutomatically', color: '#f57900' }],
    [{ trackId: 0, hand: 'unknown' }],
  )
  assert.deepEqual(bgOnly, { hasLeft: false, hasRight: false })
  assert.equal(isHandSelectionAvailable('both', bgOnly), false)

  // Custom track with both LH & RH
  const customBoth = getSessionHandAvailability(
    [{ trackId: 0, role: 'custom', mode: 'youPlay', color: '#729fcf' }],
    [{ trackId: 0, hand: 'left' }, { trackId: 0, hand: 'right' }, { trackId: 0, hand: 'unknown' }],
  )
  assert.deepEqual(customBoth, { hasLeft: true, hasRight: true })
  assert.equal(isHandSelectionAvailable('both', customBoth), true)

  // Custom track with RH + background only
  const customRightOnly = getSessionHandAvailability(
    [{ trackId: 0, role: 'custom', mode: 'youPlay', color: '#4e9a06' }],
    [{ trackId: 0, hand: 'right' }, { trackId: 0, hand: 'unknown' }],
  )
  assert.deepEqual(customRightOnly, { hasLeft: false, hasRight: true })

  // Hidden/invisible track excluded
  const hiddenTrack = getSessionHandAvailability(
    [
      { trackId: 0, role: 'left', mode: 'playedButHidden', color: '#729fcf' },
      { trackId: 1, role: 'right', mode: 'youPlay', color: TRACK_INVISIBLE_COLOR },
    ],
    [{ trackId: 0, hand: 'left' }, { trackId: 1, hand: 'right' }],
  )
  assert.deepEqual(hiddenTrack, { hasLeft: false, hasRight: false })
})

test('playerStore.previewTrackCustomHands previews live without mutating track role and restores cleanly on cancel', () => {
  setActivePinia(createPinia())
  const player = usePlayerStore()
  const tracks = createDefaultTrackProperties([{ trackId: 0, role: 'right' }])
  tracks[0].mode = 'youPlay'
  const notes: SessionNote[] = [
    makeNote('p1', 48, 0, 500_000, 80, 0, 'right'),
    makeNote('p2', 60, 0, 500_000, 80, 0, 'right'),
    makeNote('p3', 72, 0, 500_000, 80, 0, 'right'),
  ]
  player.session = createPlaySession(notes, [], tracks, {
    mode: 'listen',
    handSelection: 'both',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 1_000_000,
  })

  player.previewTrackCustomHands(0, { p1: 'left', p2: 'background' })
  assert.equal(player.session.tracks[0].role, 'right')
  assert.equal(player.session.tracks[0].customNoteHands, undefined)
  assert.equal(player.session.notes[0].hand, 'left')
  assert.equal(player.session.notes[1].hand, 'unknown')
  assert.equal(player.session.notes[2].hand, 'right')

  player.restoreTrackCustomHandsPreview(0)
  assert.equal(player.session.notes[0].hand, 'right')
  assert.equal(player.session.notes[1].hand, 'right')
  assert.equal(player.session.notes[2].hand, 'right')
})
