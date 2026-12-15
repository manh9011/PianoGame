import test from 'node:test'
import assert from 'node:assert/strict'
import {
  getCustomRangeCapabilities,
  getKeyboardRange,
  getKeyboardViewport,
  shiftCustomKeyboardRange,
  zoomCustomKeyboardRange,
} from '../src/modules/render/keyboardRange'
import { WHITE_KEY_COUNT } from '../src/modules/render/pianoGeometry'
import { layoutNotes } from '../src/modules/render/pianoRollLayout'
import { findHit, findPlayableWaitingNoteDueBy, markMisses } from '../src/modules/game/hitDetection'
import { createPlaySession, type SessionNote } from '../src/modules/game/playSession'
import { createDefaultTrackProperties } from '../src/modules/game/trackProperties'
import { recordHit } from '../src/modules/game/scoring'
import { summarizeStats } from '../src/modules/game/songStatistics'

function makeNote(id: string, noteId: number, start = 0, end = 500_000): SessionNote {
  return {
    id,
    trackId: 0,
    noteId,
    start,
    end,
    velocity: 80,
    channel: 0,
    hand: 'right',
    state: 'waiting',
  }
}

test('getKeyboardRange supports 18/25/49/61/88 and song-only modes', () => {
  assert.deepEqual(getKeyboardRange('18-keys', []), { lowNote: 48, highNote: 65 })
  assert.deepEqual(getKeyboardRange('25-keys', []), { lowNote: 48, highNote: 72 })
  assert.deepEqual(getKeyboardRange('49-keys', []), { lowNote: 36, highNote: 84 })
  assert.deepEqual(getKeyboardRange('61-keys', []), { lowNote: 36, highNote: 96 })
  assert.deepEqual(getKeyboardRange('88-keys', []), { lowNote: 21, highNote: 108 })

  const songNotes = [makeNote('a', 60), makeNote('b', 72)]
  assert.deepEqual(getKeyboardRange('song-only', songNotes), { lowNote: 60, highNote: 72 })
})

test('getKeyboardViewport computes exact white key spans and snaps black boundaries outward', () => {
  const full = getKeyboardViewport({ lowNote: 48, highNote: 72 }, false)
  assert.equal(full.startWhiteX, 0)
  assert.equal(full.whiteKeyCount, WHITE_KEY_COUNT)

  // 25-keys (C3=48 to C5=72) = 15 white keys, starting at C3 (A0,B0 + 2 octaves = white x = 16)
  const vp25 = getKeyboardViewport(getKeyboardRange('25-keys', []), true)
  assert.equal(vp25.startWhiteX, 16)
  assert.equal(vp25.whiteKeyCount, 15)
  assert.equal(vp25.lowNote, 48)
  assert.equal(vp25.highNote, 72)

  // 49-keys (C2=36 to C6=84) = 29 white keys
  const vp49 = getKeyboardViewport(getKeyboardRange('49-keys', []), true)
  assert.equal(vp49.whiteKeyCount, 29)
  assert.equal(vp49.lowNote, 36)
  assert.equal(vp49.highNote, 84)

  // 61-keys (C2=36 to C7=96) = 36 white keys
  const vp61 = getKeyboardViewport(getKeyboardRange('61-keys', []), true)
  assert.equal(vp61.whiteKeyCount, 36)
  assert.equal(vp61.lowNote, 36)
  assert.equal(vp61.highNote, 96)

  // Black-key boundaries (C#4=61..F#4=66) snap outward to C4..G4 and enforce >= 7 white keys
  const vpBlack = getKeyboardViewport({ lowNote: 61, highNote: 66 }, true)
  assert.equal(vpBlack.whiteKeyCount >= 7, true)
  assert.equal(vpBlack.lowNote <= 60, true)
  assert.equal(vpBlack.highNote >= 67, true)
})

test('layoutNotes aligns falling notes with zoomed keyboard viewport and invalidates cache across viewports', () => {
  const notes = [makeNote('c3', 48, 0, 1_000_000), makeNote('c5', 72, 0, 1_000_000)]
  const vp25 = getKeyboardViewport({ lowNote: 48, highNote: 72 }, true)
  const vp88 = getKeyboardViewport({ lowNote: 21, highNote: 108 }, false)

  const laid25 = layoutNotes(notes, 0, 3.25, 1500, 500, vp25)
  assert.equal(laid25.length, 2)
  // unitWidth = 1500 / 15 = 100px per white key
  assert.ok(laid25[0].x >= 0 && laid25[0].x < 10, `leftmost key starts near x=0, got ${laid25[0].x}`)
  assert.ok(laid25[1].x >= 1400 && laid25[1].x + laid25[1].width <= 1500, `rightmost key ends near 1500, got ${laid25[1].x + laid25[1].width}`)
  assert.ok(laid25[0].width > 90 && laid25[0].width <= 100)

  // Calling with full 88-key viewport must not reuse 25-key geometry cache
  const laid88 = layoutNotes(notes, 0, 3.25, 1500, 500, vp88)
  assert.ok(laid88[0].width < 40, `88-key width should be narrow, got ${laid88[0].width}`)
})

test('layoutNotes excludes out-of-viewport adjacent black keys across sorted, unsorted, and long-note paths', () => {
  // 25-keys viewport spans C3 (48) to C5 (72); B2 (47) and C#5 (73) are immediately outside
  const vp25 = getKeyboardViewport(getKeyboardRange('25-keys', []), true)

  // Normal sorted path
  const sortedNotes = [
    makeNote('b2', 47, 0, 1_000_000),
    makeNote('c3', 48, 0, 1_000_000),
    makeNote('c5', 72, 0, 1_000_000),
    makeNote('cs5', 73, 0, 1_000_000),
  ]
  assert.deepEqual(layoutNotes(sortedNotes, 0, 3.25, 1500, 500, vp25).map(n => n.id), ['c3', 'c5'])

  // Unsorted path
  const unsortedNotes = [
    makeNote('cs5', 73, 200_000, 1_000_000),
    makeNote('c3', 48, 100_000, 1_000_000),
    makeNote('b2', 47, 50_000, 1_000_000),
  ]
  assert.deepEqual(layoutNotes(unsortedNotes, 0, 3.25, 1500, 500, vp25).map(n => n.id), ['c3'])

  // Long-duration useEndIndex path (maxDurationUs > windowUs * 2)
  const longNotes = [
    makeNote('c3-long', 48, 0, 20_000_000),
    makeNote('cs5-long', 73, 0, 20_000_000),
  ]
  assert.deepEqual(layoutNotes(longNotes, 0, 3.25, 1500, 500, vp25).map(n => n.id), ['c3-long'])
})

test('custom keyboard range supports zoom in/out, shift left/right, and boundary clamps', () => {
  const full = getKeyboardRange('88-keys', [])
  const fullCaps = getCustomRangeCapabilities(full)
  assert.equal(fullCaps.canZoomOut, false)
  assert.equal(fullCaps.canZoomIn, true)
  assert.equal(fullCaps.canShiftLeft, false)
  assert.equal(fullCaps.canShiftRight, false)
  assert.equal(fullCaps.totalKeyCount, 88)

  // Zoom in from 88-keys shrinks both ends by 1 white key
  const zoomedIn = zoomCustomKeyboardRange(full, 'in', 1)
  assert.ok(zoomedIn.lowNote > full.lowNote)
  assert.ok(zoomedIn.highNote < full.highNote)
  const zoomedCaps = getCustomRangeCapabilities(zoomedIn)
  assert.equal(zoomedCaps.whiteKeyCount, WHITE_KEY_COUNT - 2)
  assert.equal(zoomedCaps.canShiftLeft, true)
  assert.equal(zoomedCaps.canShiftRight, true)

  // Shift left preserves exact white-key span
  const shiftedLeft = shiftCustomKeyboardRange(zoomedIn, 'left', 1)
  assert.equal(shiftedLeft.lowNote, 21)
  assert.equal(getCustomRangeCapabilities(shiftedLeft).whiteKeyCount, zoomedCaps.whiteKeyCount)
  assert.equal(getCustomRangeCapabilities(shiftedLeft).canShiftLeft, false)

  // Zoom out while pinned at A0 absorbs remaining step on the right edge back to full 88-keys
  const backToFull = zoomCustomKeyboardRange(shiftedLeft, 'out', 1)
  assert.deepEqual(backToFull, full)

  // Repeated zoom in stops cleanly at 7 white keys minimum
  let narrow = full
  for (let i = 0; i < 40; i += 1) narrow = zoomCustomKeyboardRange(narrow, 'in', 1)
  const narrowCaps = getCustomRangeCapabilities(narrow)
  assert.equal(narrowCaps.whiteKeyCount, 7)
  assert.equal(narrowCaps.canZoomIn, false)

  // getKeyboardRange('custom', ...) uses provided customRange
  assert.deepEqual(getKeyboardRange('custom', [], { lowNote: 48, highNote: 72 }), { lowNote: 48, highNote: 72 })
})

test('notes outside displayed keyboard range auto-pass without blocking, missing, or earning points', () => {
  const tracks = createDefaultTrackProperties([{ trackId: 0, role: 'right' }])
  tracks[0].mode = 'youPlay'

  const notes = [
    makeNote('out-low', 36, 100_000, 400_000),  // C2 (outside C3..C5)
    makeNote('in-mid', 60, 500_000, 900_000),   // C4 (inside C3..C5)
    makeNote('out-high', 84, 1_000_000, 1_400_000), // C6 (outside C3..C5)
  ]
  const session = createPlaySession(notes, [], tracks, {
    mode: 'noteMemory',
    handSelection: 'right',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 2_000_000,
  })
  session.setupComplete = true
  session.keyboardRange = getKeyboardRange('custom', notes, { lowNote: 48, highNote: 72 })

  // At t = 200ms, out-low is due, but Wait Mode does NOT stop for it and player cannot hit it for points
  assert.equal(findPlayableWaitingNoteDueBy(session.notes, session.tracks, session.handSelection, 200_000, session).note, undefined)
  assert.equal(findHit(session.notes, session.tracks, session.handSelection, 36, 100_000, session), null)

  // Passing out-low does NOT mark it as missed
  assert.deepEqual(markMisses(session.notes, session.tracks, session.handSelection, 490_000, session), [])
  assert.equal(session.notes[0].state, 'waiting')

  // At t = 500ms, in-mid IS waited on and CAN be hit
  const due = findPlayableWaitingNoteDueBy(session.notes, session.tracks, session.handSelection, 500_000, session).note
  assert.equal(due?.id, 'in-mid')
  const hit = findHit(session.notes, session.tracks, session.handSelection, 60, 500_000, session)
  assert.equal(hit?.id, 'in-mid')
  hit!.state = 'hit'
  recordHit(session.score, hit!, 500_000, 60, 1000)

  // At end of song, out-high also auto-passes without wait or miss
  assert.equal(findPlayableWaitingNoteDueBy(session.notes, session.tracks, session.handSelection, 1_500_000, session).note, undefined)
  assert.deepEqual(markMisses(session.notes, session.tracks, session.handSelection, 2_000_000, session), [])

  // Final stats: song completes cleanly, only 1 of 3 notes earned points (no points awarded for 2 out-of-range notes)
  session.finished = true
  const stats = summarizeStats(session.score, session)
  assert.equal(stats.notesHit, 1)
  assert.equal(stats.totalPlayableNotes, 3)
  assert.equal(stats.missedNotes, 0)
  assert.equal(stats.progressRatio, 1)
  assert.ok(stats.ratingScore < stats.ratingMax, `ratingScore (${stats.ratingScore}) must be less than ratingMax (${stats.ratingMax}) when out-of-range notes were skipped`)
})
