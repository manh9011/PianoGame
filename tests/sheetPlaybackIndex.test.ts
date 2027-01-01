import test from 'node:test'
import assert from 'node:assert/strict'
import { Midi } from '@tonejs/midi'
import {
  SheetTimemapCursor,
  buildSheetTimeAligner,
  extractRepeatJumps,
  extractVerovioMidiOnsets,
  findUpcomingRepeatJump,
  groupOnsetFrames,
  normalizeVerovioTimemap,
  resolveSheetPlayheadStep,
  stripRepeatSuffix,
} from '../src/modules/sheet/sheetPlaybackIndex.ts'

test('stripRepeatSuffix removes -rend suffix only', () => {
  assert.equal(stripRepeatSuffix('note-123-rend2'), 'note-123')
  assert.equal(stripRepeatSuffix('note-123'), 'note-123')
  assert.equal(stripRepeatSuffix('note-rend1-abc'), 'note-rend1-abc')
})

test('normalizeVerovioTimemap parses JSON strings, filters empty entries, and sorts stably', () => {
  const json = JSON.stringify([
    { tstamp: 500, off: ['a'] },
    { tstamp: 100 },
    { tstamp: 200, on: ['b'] },
    { tstamp: 0, on: ['a'] },
    { tstamp: 200, off: ['x'] },
  ])
  const entries = normalizeVerovioTimemap(json)
  assert.deepEqual(entries, [
    { tstamp: 0, on: ['a'] },
    { tstamp: 200, on: ['b'] },
    { tstamp: 200, off: ['x'] },
    { tstamp: 500, off: ['a'] },
  ])

  assert.deepEqual(normalizeVerovioTimemap('{invalid'), [])
  assert.deepEqual(normalizeVerovioTimemap(null), [])
})

test('SheetTimemapCursor steps forward, skips unchanged frames, handles same-tstamp off/on, and resets on seek back', () => {
  const cursor = new SheetTimemapCursor(normalizeVerovioTimemap([
    { tstamp: 0, on: ['n1'] },
    { tstamp: 500, off: ['n1'], on: ['n2-rend2'] },
    { tstamp: 1000, on: ['n2-rend2'], off: ['n2-rend2'] },
    { tstamp: 1500, off: ['n2-rend2'] },
  ]))

  assert.equal(cursor.size, 4)

  const s0 = cursor.advanceTo(0, 3)
  assert.equal(s0.changed, true)
  assert.deepEqual([...s0.active.values()], [{ id: 'n1', baseId: 'n1', onset: 0 }])

  // Frame between events reports no change
  const s1 = cursor.advanceTo(250, 3)
  assert.equal(s1.changed, false)
  assert.equal(s1.active.size, 1)

  // Tolerance picks up event at 500ms when at 498ms
  const s2 = cursor.advanceTo(498, 3)
  assert.equal(s2.changed, true)
  assert.deepEqual([...s2.active.values()], [{ id: 'n2-rend2', baseId: 'n2', onset: 500 }])

  // Same timestamp processes off before on, so newly started note stays active
  const s3 = cursor.advanceTo(1000, 3)
  assert.equal(s3.changed, true)
  assert.deepEqual([...s3.active.values()], [{ id: 'n2-rend2', baseId: 'n2', onset: 1000 }])

  // Advance past end clears note
  const s4 = cursor.advanceTo(1600, 3)
  assert.equal(s4.changed, true)
  assert.equal(s4.active.size, 0)

  // Seeking backward replays from 0
  const sBack = cursor.advanceTo(100, 3)
  assert.equal(sBack.changed, true)
  assert.deepEqual([...sBack.active.values()], [{ id: 'n1', baseId: 'n1', onset: 0 }])
})

test('SheetTimeAligner keeps identity when playback and Verovio timelines already match', () => {
  const frames = groupOnsetFrames([
    { startMs: 0, pitch: 60 },
    { startMs: 5, pitch: 64 },
    { startMs: 500, pitch: 62 },
    { startMs: 1000, pitch: 65 },
    { startMs: 1500, pitch: 67 },
  ])
  const aligner = buildSheetTimeAligner(frames, frames)
  assert.ok(aligner)
  assert.equal(aligner.isIdentity, true)
  assert.equal(aligner.toSheetMs(750), 750)
})

test('SheetTimeAligner corrects mid-song fermata/ritardando drift (Issue #6 Bug 1)', () => {
  // Simulate a piece where playback MIDI holds a fermata (+1500ms delay after beat 4)
  // while Verovio ignores the fermata and stays 1500ms earlier on subsequent bars.
  const pitches = [
    [60, 64], [62, 65], [64, 67], [65, 69],
    // After fermata:
    [56, 63, 66, 70], [58, 65, 68, 71], [61, 68, 70, 73], [63, 70, 73, 75],
  ]
  const verovioFrames = pitches.map((chord, idx) => ({ ms: idx * 500, pitches: chord }))
  const sessionFrames = pitches.map((chord, idx) => ({
    ms: idx * 500 + (idx >= 4 ? 1500 : 0),
    pitches: chord,
  }))

  const aligner = buildSheetTimeAligner(sessionFrames, verovioFrames)
  assert.ok(aligner)
  assert.equal(aligner.isIdentity, false)

  // Before fermata: 1:1
  assert.equal(Math.round(aligner.toSheetMs(1000)), 1000)
  // During fermata hold (interpolated smoothly between 1500->3500 sessionMs to 1500->2000 sheetMs)
  assert.equal(Math.round(aligner.toSheetMs(2500)), 1750)
  // After fermata: session 3500ms maps back to Verovio 2000ms (no longer 1500ms ahead!)
  assert.equal(Math.round(aligner.toSheetMs(3500)), 2000)
  assert.equal(Math.round(aligner.toSheetMs(4500)), 3000)
  // Backward seek remains exact
  assert.equal(Math.round(aligner.toSheetMs(500)), 500)
})

test('SheetTimeAligner handles leading silence and extra grace notes cleanly', () => {
  const verovioFrames = [
    { ms: 0, pitches: [60] },
    { ms: 500, pitches: [62] },
    { ms: 1000, pitches: [64] },
    { ms: 1500, pitches: [65] },
    { ms: 2000, pitches: [67] },
  ]
  // Playback MIDI has +800ms leading silence plus an extra grace note before 64
  const sessionFrames = [
    { ms: 800, pitches: [60] },
    { ms: 1300, pitches: [62] },
    { ms: 1740, pitches: [63] }, // extra grace note
    { ms: 1800, pitches: [64] },
    { ms: 2300, pitches: [65] },
    { ms: 2800, pitches: [67] },
  ]

  const aligner = buildSheetTimeAligner(sessionFrames, verovioFrames)
  assert.ok(aligner)
  assert.equal(Math.round(aligner.toSheetMs(800)), 0)
  assert.equal(Math.round(aligner.toSheetMs(1800)), 1000)
  assert.equal(Math.round(aligner.toSheetMs(2800)), 2000)
})

test('extractVerovioMidiOnsets parses base64 MIDI produced by Verovio', () => {
  const midi = new Midi()
  midi.header.setTempo(120)
  const track = midi.addTrack()
  track.addNote({ midi: 60, time: 0, duration: 0.5 })
  track.addNote({ midi: 64, time: 0.01, duration: 0.5 })
  track.addNote({ midi: 67, time: 1.0, duration: 0.5 })
  const base64 = Buffer.from(midi.toArray()).toString('base64')

  const frames = extractVerovioMidiOnsets(base64)
  assert.equal(frames.length, 2)
  assert.deepEqual(frames[0].pitches, [60, 64])
  assert.deepEqual(frames[1].pitches, [67])
  assert.ok(Math.abs(frames[1].ms - 1000) < 5)
})

test('SheetTimemapCursor.hasRepeats detects -rend repeat suffixes', () => {
  const linear = new SheetTimemapCursor(normalizeVerovioTimemap([
    { tstamp: 0, on: ['n1'] },
    { tstamp: 500, off: ['n1'], on: ['n2'] },
  ]))
  assert.equal(linear.hasRepeats, false)

  const repeated = new SheetTimemapCursor(normalizeVerovioTimemap([
    { tstamp: 0, on: ['n1'] },
    { tstamp: 500, off: ['n1'], on: ['n1-rend2'] },
  ]))
  assert.equal(repeated.hasRepeats, true)
})

test('resolveSheetPlayheadStep never pulls backward when older sustained or tied note outlives shorter note', () => {
  for (const scoreHasRepeats of [false, true]) {
    const res = resolveSheetPlayheadStep({
      timedNotes: [
        { left: 100, right: 112, measureIndex: 2, onset: 1000, isRepeatInstance: false },
      ],
      currentPlayheadX: 420,
      lastAnchorOnsetMs: 2500,
      currentMeasureIndex: 3,
      onsetToleranceMs: 3,
      scoreHasRepeats,
    })
    assert.deepEqual(res, {
      playheadX: 420,
      lastAnchorOnsetMs: 2500,
      measureIndex: 3,
      jumpedBackward: false,
    })
  }
})

test('resolveSheetPlayheadStep stays monotonic forward on non-repeat scores even on large backward X offset', () => {
  const res = resolveSheetPlayheadStep({
    timedNotes: [
      { left: 200, right: 212, measureIndex: 3, onset: 3000, isRepeatInstance: false },
    ],
    currentPlayheadX: 350,
    lastAnchorOnsetMs: 2500,
    currentMeasureIndex: 4,
    onsetToleranceMs: 3,
    scoreHasRepeats: false,
  })
  assert.deepEqual(res, {
    playheadX: 350,
    lastAnchorOnsetMs: 3000,
    measureIndex: 4,
    jumpedBackward: false,
  })
})

test('resolveSheetPlayheadStep allows backward jump on MusicXML repeat scores', () => {
  // Repeat via -rend2 instance
  const rendJump = resolveSheetPlayheadStep({
    timedNotes: [
      { left: 120, right: 132, measureIndex: 0, onset: 8000, isRepeatInstance: true },
    ],
    currentPlayheadX: 900,
    lastAnchorOnsetMs: 7500,
    currentMeasureIndex: 7,
    onsetToleranceMs: 3,
    scoreHasRepeats: true,
  })
  assert.deepEqual(rendJump, {
    playheadX: 126,
    lastAnchorOnsetMs: 8000,
    measureIndex: 0,
    jumpedBackward: true,
  })

  // Repeat jumping to earlier measure
  const measureJump = resolveSheetPlayheadStep({
    timedNotes: [
      { left: 140, right: 152, measureIndex: 1, onset: 9000, isRepeatInstance: false },
    ],
    currentPlayheadX: 900,
    lastAnchorOnsetMs: 8500,
    currentMeasureIndex: 7,
    onsetToleranceMs: 3,
    scoreHasRepeats: true,
  })
  assert.deepEqual(measureJump, {
    playheadX: 146,
    lastAnchorOnsetMs: 9000,
    measureIndex: 1,
    jumpedBackward: true,
  })
})

test('resolveSheetPlayheadStep snaps cleanly on first real note after load or loop-region restart', () => {
  const res = resolveSheetPlayheadStep({
    timedNotes: [
      { left: 180, right: 192, measureIndex: 2, onset: 2000, isRepeatInstance: false },
      { left: 180, right: 192, measureIndex: 1, onset: 2000, isRepeatInstance: false },
    ],
    currentPlayheadX: 500, // provisional proportionalPlayheadX estimate
    lastAnchorOnsetMs: -Infinity,
    currentMeasureIndex: null,
    onsetToleranceMs: 3,
    scoreHasRepeats: false,
  })
  assert.deepEqual(res, {
    playheadX: 186,
    lastAnchorOnsetMs: 2000,
    measureIndex: 2,
    jumpedBackward: false,
  })
})

test('extractRepeatJumps detects linear, single, 3x, multi-repeat, and Volta repeat structures', () => {
  const measures = [
    { leftCss: 50, widthCss: 200 },   // m0: 50..250
    { leftCss: 250, widthCss: 200 },  // m1: 250..450
    { leftCss: 450, widthCss: 200 },  // m2: 450..650
    { leftCss: 650, widthCss: 200 },  // m3: 650..850
    { leftCss: 850, widthCss: 200 },  // m4: 850..1050
  ]
  const noteLocations = new Map([
    ['n0', { leftCss: 100, measureIndex: 0 }],
    ['n1', { leftCss: 300, measureIndex: 1 }],
    ['n2', { leftCss: 500, measureIndex: 2 }],
    ['n3', { leftCss: 700, measureIndex: 3 }],
    ['n4', { leftCss: 900, measureIndex: 4 }],
  ])
  const firstHeaderEndCss = 80

  // Linear score: no jumps
  const linearJumps = extractRepeatJumps([
    { tstamp: 0, on: ['n0'] },
    { tstamp: 1000, on: ['n1'] },
    { tstamp: 2000, on: ['n2'] },
  ], noteLocations, measures, firstHeaderEndCss)
  assert.deepEqual(linearJumps, [])

  // Single repeat (M0..M2 :| -> M0) clamps loopStartCss to firstHeaderEndCss
  const singleJumps = extractRepeatJumps([
    { tstamp: 0, on: ['n0'] },
    { tstamp: 1000, on: ['n1'] },
    { tstamp: 2000, on: ['n2'] },
    { tstamp: 3000, on: ['n0-rend2'] },
    { tstamp: 4000, on: ['n1-rend2'] },
    { tstamp: 5000, on: ['n3'] }, // Volta 2nd ending forward
  ], noteLocations, measures, firstHeaderEndCss)
  assert.deepEqual(singleJumps, [
    {
      triggerMs: 3000,
      fromMeasureIndex: 2,
      toMeasureIndex: 0,
      loopEndCss: 650,
      loopStartCss: 80,
    },
  ])

  // 3x repeat + second separate repeat (M3..M4 :| -> M3)
  const multiJumps = extractRepeatJumps([
    { tstamp: 0, on: ['n0'] },
    { tstamp: 1000, on: ['n1'] },
    { tstamp: 2000, on: ['n0-rend2'] },
    { tstamp: 3000, on: ['n1-rend2'] },
    { tstamp: 4000, on: ['n0-rend3'] },
    { tstamp: 5000, on: ['n1-rend3'] },
    { tstamp: 6000, on: ['n3'] },
    { tstamp: 7000, on: ['n4'] },
    { tstamp: 8000, on: ['n3-rend2'] },
    { tstamp: 9000, on: ['n4-rend2'] },
  ], noteLocations, measures, firstHeaderEndCss)
  assert.equal(multiJumps.length, 3)
  assert.equal(multiJumps[0].triggerMs, 2000)
  assert.equal(multiJumps[1].triggerMs, 4000)
  assert.equal(multiJumps[2].triggerMs, 8000)
  assert.equal(multiJumps[2].fromMeasureIndex, 4)
  assert.equal(multiJumps[2].toMeasureIndex, 3)
  assert.equal(multiJumps[2].loopStartCss, 650)
  assert.equal(multiJumps[2].loopEndCss, 1050)

  // findUpcomingRepeatJump progression
  assert.equal(findUpcomingRepeatJump(multiJumps, 0)?.triggerMs, 2000)
  assert.equal(findUpcomingRepeatJump(multiJumps, 2000)?.triggerMs, 4000)
  assert.equal(findUpcomingRepeatJump(multiJumps, 4500)?.triggerMs, 8000)
  assert.equal(findUpcomingRepeatJump(multiJumps, 8000), null)
})

test('normalizeVerovioTimemap keeps measureOn only when present and SheetTimemapCursor holds measureId across rests', () => {
  const entries = normalizeVerovioTimemap([
    { tstamp: 0, measureOn: 'm1', on: ['n1'] },
    { tstamp: 500, off: ['n1'] }, // rest inside m1
    { tstamp: 1000, measureOn: 'm2-rend2' }, // full-measure rest bar
    { tstamp: 2000, measureOn: 'm3', on: ['n3'] },
  ])
  assert.equal(entries.length, 4)
  assert.equal(entries[0].measureOn, 'm1')
  assert.equal('measureOn' in entries[1], false)
  assert.equal(entries[2].measureOn, 'm2-rend2')

  const cursor = new SheetTimemapCursor(entries)
  const s0 = cursor.advanceTo(0, 3)
  assert.equal(s0.measureId, 'm1')
  assert.equal(s0.active.size, 1)

  // Note off -> both hands rest inside m1, measureId stays 'm1'
  const s1 = cursor.advanceTo(600, 3)
  assert.equal(s1.active.size, 0)
  assert.equal(s1.measureId, 'm1')

  // Full-measure rest bar -> measureId advances to stripped 'm2'
  const s2 = cursor.advanceTo(1100, 3)
  assert.equal(s2.changed, true)
  assert.equal(s2.active.size, 0)
  assert.equal(s2.measureId, 'm2')

  // Seeking backward to before 0 resets measureId cleanly
  const sBack = cursor.advanceTo(100, 3)
  assert.equal(sBack.measureId, 'm1')
  cursor.reset()
  assert.equal(cursor.advanceTo(-10, 3).measureId, null)
})
