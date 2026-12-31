import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlaySession, type SessionNote } from '../src/modules/game/playSession'
import { TRACK_INVISIBLE_COLOR, type TrackProperties } from '../src/modules/game/trackProperties'
import { createKeyboardLayout3d, CENTER_WHITE_X, WHITE_KEY_PITCH } from '../src/modules/hand3d/pianoLayout3d'
import { createPianoKeys } from '../src/modules/render/pianoGeometry'
import {
  compileSessionChoreography,
  getSustainPedalAtBeat,
  resolveVisibleHands,
  resolveWaitGuideNotes,
  sessionNeedsAutoFingering,
} from '../src/modules/hand3d/sessionChoreographyAdapter'
import {
  clampHand3dCameraTilt,
  clampHand3dDynamics,
  clampHand3dOpacity,
  clampHand3dRestCurl,
  clampHand3dScale,
  HAND3D_DEFAULTS,
  normalizeHand3dFingerRing,
  normalizeHand3dQuality,
  normalizeHand3dSkinTone,
  normalizeHand3dWristAccessory,
} from '../src/modules/hand3d/types'

function makeNote(overrides: Partial<SessionNote> & { id: string; noteId: number; start: number }): SessionNote {
  return {
    id: overrides.id,
    noteId: overrides.noteId,
    start: overrides.start,
    end: overrides.end ?? overrides.start + 400_000,
    velocity: overrides.velocity ?? 90,
    trackId: overrides.trackId ?? 0,
    channel: overrides.channel ?? 0,
    hand: overrides.hand ?? 'right',
    finger: overrides.finger,
    fingerSource: overrides.fingerSource,
    state: 'waiting',
  }
}

function makeTracks(): TrackProperties[] {
  return [
    { trackId: 0, name: 'Right', instrument: 'Piano', program: 0, hand: 'right', mode: 'youPlay', color: '#4ade80', muted: false, volume: 100 },
    { trackId: 1, name: 'Left', instrument: 'Piano', program: 0, hand: 'left', mode: 'youPlay', color: '#60a5fa', muted: false, volume: 100 },
  ]
}

test('3D keyboard layout aligns every white and black key center with 2D pianoGeometry', () => {
  const layout = createKeyboardLayout3d()
  const keys2d = createPianoKeys()
  assert.equal(layout.keysMap.size, 88)
  for (const k2 of keys2d) {
    const k3 = layout.keysMap.get(k2.noteId)
    assert.ok(k3, `missing 3D key for MIDI ${k2.noteId}`)
    const expectedX = ((k2.x + k2.width * 0.5) - CENTER_WHITE_X) * WHITE_KEY_PITCH
    assert.ok(Math.abs(k3.x - expectedX) < 1e-9, `X mismatch for MIDI ${k2.noteId}`)
    assert.equal(k3.isBlack, k2.black)
  }
})

test('3D choreography and visible hands follow selected one-hand practice mode', () => {
  const tracks = makeTracks()
  const notes = [
    makeNote({ id: 'r1', noteId: 72, start: 0, trackId: 0, hand: 'right', finger: 3 }),
    makeNote({ id: 'l1', noteId: 48, start: 0, trackId: 1, hand: 'left', finger: 3 }),
  ]
  const createSession = (handSelection: 'left' | 'right' | 'both') => createPlaySession(notes, [], tracks, {
    mode: 'practice', handSelection, speed: 100, leadInDuration: 0, zoomPercent: 100, octaveShift: 0,
  })

  const right = compileSessionChoreography(createSession('right'))
  assert.equal(right.hasRightNotes, true)
  assert.equal(right.hasLeftNotes, false)
  assert.equal(right.events.length, 1)
  assert.equal(right.events[0].hand, 'right')
  assert.deepEqual(resolveVisibleHands('auto', right.hasLeftNotes, right.hasRightNotes, 'right'), { showLeft: false, showRight: true })
  assert.deepEqual(resolveVisibleHands('both', right.hasLeftNotes, right.hasRightNotes, 'right'), { showLeft: false, showRight: true })

  const left = compileSessionChoreography(createSession('left'))
  assert.equal(left.hasLeftNotes, true)
  assert.equal(left.hasRightNotes, false)
  assert.equal(left.events.length, 1)
  assert.equal(left.events[0].hand, 'left')
  assert.deepEqual(resolveVisibleHands('auto', left.hasLeftNotes, left.hasRightNotes, 'left'), { showLeft: true, showRight: false })
  assert.deepEqual(resolveVisibleHands('both', left.hasLeftNotes, left.hasRightNotes, 'left'), { showLeft: true, showRight: false })

  const both = compileSessionChoreography(createSession('both'))
  assert.equal(both.events.length, 2)
  assert.deepEqual(resolveVisibleHands('auto', both.hasLeftNotes, both.hasRightNotes, 'both'), { showLeft: true, showRight: true })
})

test('compileSessionChoreography respects assigned fingers, skips invisible tracks, and keeps visual note pitch', () => {
  const tracks = makeTracks()
  tracks[1].color = TRACK_INVISIBLE_COLOR
  const notes = [
    makeNote({ id: 'n1', noteId: 60, start: 500_000, trackId: 0, hand: 'right', finger: 1, fingerSource: 'manual' }),
    makeNote({ id: 'n2', noteId: 64, start: 510_000, trackId: 0, hand: 'right', finger: 3, fingerSource: 'manual' }),
    makeNote({ id: 'n3', noteId: 48, start: 500_000, trackId: 1, hand: 'left', finger: 5, fingerSource: 'auto' }),
  ]
  const session = createPlaySession(notes, [{ id: 'cc1', controllerNumber: 64, value: 127, timeUs: 500_000, channel: 0, trackId: 0 }], tracks, {
    mode: 'practice',
    handSelection: 'both',
    speed: 100,
    leadInDuration: 3,
    zoomPercent: 100,
    octaveShift: 1,
  })

  const compiled = compileSessionChoreography(session)
  assert.equal(compiled.hasRightNotes, true)
  assert.equal(compiled.hasLeftNotes, false)
  assert.equal(compiled.events.length, 1)
  assert.deepEqual(
    compiled.events[0].notes.map(n => ({ midi: n.midi, finger: n.finger })),
    [{ midi: 60, finger: 1 }, { midi: 64, finger: 3 }],
  )
  assert.equal(getSustainPedalAtBeat(compiled.pedalEvents, 0.5), 0)
  assert.equal(getSustainPedalAtBeat(compiled.pedalEvents, 1.0), 1)
})

test('sessionNeedsAutoFingering triggers only when visible hand notes have no fingers assigned', () => {
  const tracks = makeTracks()
  const unassigned = createPlaySession(
    [makeNote({ id: 'u1', noteId: 60, start: 0, hand: 'right', finger: null })],
    [],
    tracks,
    { speed: 100, leadInDuration: 0, zoomPercent: 100, octaveShift: 0 },
  )
  assert.equal(sessionNeedsAutoFingering(unassigned), true)

  const assigned = createPlaySession(
    [makeNote({ id: 'a1', noteId: 60, start: 0, hand: 'right', finger: 2, fingerSource: 'manual' })],
    [],
    tracks,
    { speed: 100, leadInDuration: 0, zoomPercent: 100, octaveShift: 0 },
  )
  assert.equal(sessionNeedsAutoFingering(assigned), false)
})

test('resolveWaitGuideNotes returns pending chord notes by hand during noteMemory wait', () => {
  const tracks = makeTracks()
  const notes = [
    makeNote({ id: 'r1', noteId: 60, start: 1_000_000, trackId: 0, hand: 'right', finger: 1 }),
    makeNote({ id: 'r2', noteId: 67, start: 1_000_000, trackId: 0, hand: 'right', finger: 5 }),
    makeNote({ id: 'l1', noteId: 48, start: 1_000_000, trackId: 1, hand: 'left', finger: 5 }),
  ]
  const session = createPlaySession(notes, [], tracks, {
    mode: 'noteMemory',
    handSelection: 'both',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
  })
  session.melodyWaitNoteId = 'r1'
  session.melodyWaitLatchedNoteIds.add('r1')

  const guide = resolveWaitGuideNotes(session)
  assert.deepEqual(guide.right, [{ midi: 67, finger: 5 }])
  assert.deepEqual(guide.left, [{ midi: 48, finger: 5 }])
})

test('hand3d clamp helpers and visible hand resolution stay within bounds', () => {
  assert.equal(clampHand3dOpacity(0.02), 0.15)
  assert.equal(clampHand3dOpacity(1.5), 1)
  assert.equal(clampHand3dScale(0.5), 0.78)
  assert.equal(clampHand3dScale(2.0), 1.22)
  assert.equal(clampHand3dRestCurl(-1), 0)
  assert.equal(clampHand3dRestCurl(2), 1)
  assert.equal(clampHand3dDynamics(0.1), 0.55)
  assert.equal(clampHand3dDynamics(3.0), 1.5)
  assert.equal(clampHand3dCameraTilt(-5), 0)
  assert.equal(clampHand3dCameraTilt(45), 30)

  assert.deepEqual(resolveVisibleHands('auto', false, true), { showLeft: false, showRight: true })
  assert.deepEqual(resolveVisibleHands('both', false, true), { showLeft: true, showRight: true })
  assert.deepEqual(resolveVisibleHands('left', false, true), { showLeft: true, showRight: false })

  assert.equal(HAND3D_DEFAULTS.hand3dOpacity, 0.6)
  assert.equal(HAND3D_DEFAULTS.hand3dVisibleHands, 'auto')
  assert.equal(HAND3D_DEFAULTS.hand3dSkinTone, 'fair')
  assert.equal(HAND3D_DEFAULTS.hand3dWristAccessory, 'beads')
  assert.equal(HAND3D_DEFAULTS.hand3dFingerRing, 'gem')
  assert.equal(HAND3D_DEFAULTS.hand3dCameraTilt, 0)
  assert.equal(HAND3D_DEFAULTS.hand3dScale, 1.0)
  assert.equal(HAND3D_DEFAULTS.hand3dRestCurl, 0.35)
  assert.equal(HAND3D_DEFAULTS.hand3dDynamics, 1.15)
  assert.equal(HAND3D_DEFAULTS.hand3dQuality, 'balanced')
  assert.equal(normalizeHand3dSkinTone('invalid'), 'fair')
  assert.equal(normalizeHand3dWristAccessory('invalid'), 'beads')
  assert.equal(normalizeHand3dFingerRing('invalid'), 'gem')
  assert.equal(normalizeHand3dQuality('eco'), 'balanced')
  assert.equal(normalizeHand3dQuality('high'), 'high')
})

test('3D choreography, wait guide, and auto-fingering ignore visible background tracks even with hand/finger data', () => {
  const tracks: TrackProperties[] = [
    { trackId: 0, mode: 'youPlay', color: '#4ade80', hitColor: '#fff', blackColor: '#000', role: 'right', handAssignment: 'right', instrumentProgram: 0, muted: false, volume: 100 },
    { trackId: 1, mode: 'playedAutomatically', color: '#f57900', hitColor: '#fff', blackColor: '#000', role: 'background', instrumentProgram: 0, muted: false, volume: 100 },
  ]
  const notes = [
    makeNote({ id: 'bg1', noteId: 60, start: 1_000_000, trackId: 1, hand: 'right', finger: 3, fingerSource: 'auto' }),
    makeNote({ id: 'bg2', noteId: 64, start: 1_000_000, trackId: 1, hand: 'left', finger: 1, fingerSource: 'manual' }),
    makeNote({ id: 'rh1', noteId: 72, start: 1_000_000, trackId: 0, hand: 'right', finger: null }),
  ]
  const session = createPlaySession(notes, [], tracks, {
    mode: 'noteMemory',
    handSelection: 'both',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
  })
  session.melodyWaitNoteId = 'rh1'

  assert.equal(sessionNeedsAutoFingering(session), true)
  const compiled = compileSessionChoreography(session)
  assert.equal(compiled.hasLeftNotes, false)
  assert.equal(compiled.hasRightNotes, true)
  assert.equal(compiled.events.length, 1)
  assert.deepEqual(compiled.events[0].notes.map(n => n.midi), [72])

  const guide = resolveWaitGuideNotes(session)
  assert.equal(guide.left, null)
  assert.equal(guide.right?.length, 1)
  assert.equal(guide.right?.[0].midi, 72)

  // Only background notes present -> never trigger auto-fingering or render 3D hands
  const bgOnly = createPlaySession(notes.slice(0, 2), [], tracks, {
    mode: 'practice',
    handSelection: 'both',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
  })
  assert.equal(sessionNeedsAutoFingering(bgOnly), false)
  const bgCompiled = compileSessionChoreography(bgOnly)
  assert.equal(bgCompiled.totalHandNotes, 0)
  assert.equal(bgCompiled.events.length, 0)
})
