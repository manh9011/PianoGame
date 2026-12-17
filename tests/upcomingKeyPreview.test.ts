import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clampKeyOpacityPreviewLevel,
  computeUpcomingKeyPreviews,
} from '../src/modules/render/upcomingKeyPreview'
import type { SessionNote } from '../src/modules/game/playSession'
import { createDefaultTrackProperties } from '../src/modules/game/trackProperties'

function makeNote(
  id: string,
  noteId: number,
  start: number,
  hand: 'left' | 'right' = 'right',
  trackId = 0,
): SessionNote {
  return {
    id,
    trackId,
    noteId,
    start,
    end: start + 300_000,
    velocity: 80,
    channel: 0,
    hand,
    finger: 1,
    state: 'waiting',
  }
}

const baseTracks = createDefaultTrackProperties([0, 1])
const defaultTracks = [
  { ...baseTracks[0], mode: 'youPlay' as const },
  { ...baseTracks[1], mode: 'playedAutomatically' as const, color: '#38BDF8' },
]

const defaultTempo = [{ pulse: 0, microseconds: 0, microsecondsPerQuarter: 500_000 }]

test('clampKeyOpacityPreviewLevel clamps between 10 and 100 with default 60', () => {
  assert.equal(clampKeyOpacityPreviewLevel(undefined), 60)
  assert.equal(clampKeyOpacityPreviewLevel(2), 10)
  assert.equal(clampKeyOpacityPreviewLevel(125), 100)
  assert.equal(clampKeyOpacityPreviewLevel(75.4), 75)
})

test('distance mode produces monotonic decreasing alpha with distance, deduplicates pitches, and excludes blocked keys', () => {
  const notes = [
    makeNote('past', 58, 0),
    makeNote('c1', 60, 200_000),
    makeNote('e1', 64, 700_000),
    makeNote('g1', 67, 1_200_000),
    makeNote('c2', 60, 1_300_000), // duplicate pitch later
    makeNote('too-far', 72, 4_000_000),
    makeNote('auto-track', 74, 300_000, 'right', 1), // non-youPlay track in practice mode
    makeNote('left-hand', 48, 250_000, 'left', 0), // wrong hand for right selection
  ]

  const previews = computeUpcomingKeyPreviews({
    notes,
    tracks: defaultTracks,
    handSelection: 'right',
    mode: 'practice',
    currentUs: 100_000,
    windowUs: 3_250_000,
    tempoMap: defaultTempo,
    keyboardRange: { lowNote: 21, highNote: 108 },
    previewMode: 'distance',
    opacityLevel: 80,
    excludeNoteIds: new Set([67]),
  })

  const byId = new Map(previews.map(item => [item.noteId, item]))
  assert.equal(byId.has(58), false)
  assert.equal(byId.has(67), false) // excluded
  assert.equal(byId.has(72), false) // beyond lookahead
  assert.equal(byId.has(74), false) // non-youPlay in practice mode
  assert.equal(byId.has(48), false) // left hand filtered out
  assert.equal(byId.has(60), true)
  assert.equal(byId.has(64), true)
  assert.ok(byId.get(60)!.alpha > byId.get(64)!.alpha)
})

test('arpeggio mode assigns stepped descending opacity across sequential steps and shares step opacity for chords', () => {
  const notes = [
    // Step 0: C4 + E4 chord at 200ms
    makeNote('c4', 60, 200_000, 'right'),
    makeNote('e4', 64, 210_000, 'right'),
    // Step 1: G4 at 400ms
    makeNote('g4', 67, 400_000, 'right'),
    // Step 2: B4 at 600ms
    makeNote('b4', 71, 600_000, 'right'),
    // Gap > arpeggioMaxGapUs (425ms at 120 BPM) -> separate phrase ignored
    makeNote('c5', 72, 1_300_000, 'right'),
  ]

  const previews = computeUpcomingKeyPreviews({
    notes,
    tracks: defaultTracks,
    handSelection: 'both',
    mode: 'practice',
    currentUs: 0,
    windowUs: 3_250_000,
    tempoMap: defaultTempo,
    keyboardRange: { lowNote: 21, highNote: 108 },
    previewMode: 'arpeggio',
    opacityLevel: 100,
  })

  const byId = new Map(previews.map(item => [item.noteId, item]))
  assert.equal(byId.get(60)?.stepIndex, 0)
  assert.equal(byId.get(64)?.stepIndex, 0)
  assert.equal(byId.get(60)?.alpha, byId.get(64)?.alpha)
  assert.equal(byId.get(67)?.stepIndex, 1)
  assert.equal(byId.get(71)?.stepIndex, 2)
  assert.ok(byId.get(60)!.alpha > byId.get(67)!.alpha)
  assert.ok(byId.get(67)!.alpha > byId.get(71)!.alpha)
  assert.equal(byId.has(72), false)
})

test('listen mode previews visible tracks regardless of youPlay flag', () => {
  const notes = [makeNote('auto', 65, 250_000, 'right', 1)]
  const previews = computeUpcomingKeyPreviews({
    notes,
    tracks: defaultTracks,
    handSelection: 'both',
    mode: 'listen',
    currentUs: 0,
    windowUs: 3_250_000,
    tempoMap: defaultTempo,
    keyboardRange: { lowNote: 21, highNote: 108 },
    previewMode: 'distance',
    opacityLevel: 70,
  })
  assert.equal(previews.length, 1)
  assert.equal(previews[0].noteId, 65)
  assert.equal(previews[0].color, '#38BDF8')
})
