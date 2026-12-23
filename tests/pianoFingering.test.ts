import test from 'node:test'
import assert from 'node:assert/strict'
import { generatePianoFingering, handSizeInfo, keyX } from '../src/modules/fingering/pianoFingering'
import type { FingeringInputNote } from '../src/modules/fingering/fingeringTypes'

function makeNote(
  id: string,
  noteId: number,
  startMs: number,
  durationMs: number,
  hand: 'left' | 'right' = 'right',
  finger?: 1 | 2 | 3 | 4 | 5,
  fingerSource?: 'manual' | 'auto',
): FingeringInputNote {
  return {
    id,
    noteId,
    start: Math.round(startMs * 1000),
    end: Math.round((startMs + durationMs) * 1000),
    hand,
    finger: finger ?? null,
    fingerSource,
  }
}

function makeStepRows(
  rows: Array<Array<[number, number?]>>,
  hand: 'left' | 'right' = 'right',
  stepMs = 71.875, // 69 ticks at 120 BPM, 480 PPQ ≈ 71.875 ms
  defaultDurationMs = 66.667, // 64 ticks at 120 BPM, 480 PPQ ≈ 66.667 ms
): FingeringInputNote[] {
  const notes: FingeringInputNote[] = []
  rows.forEach((row, i) => {
    row.forEach(([midi, durMs = defaultDurationMs], k) => {
      notes.push(makeNote(`r${i}-n${k}`, midi, i * stepMs, durMs, hand))
    })
  })
  return notes
}

test('keyX uses physical piano geometry and handSizeInfo matches vpiano-3d default M=1.09', () => {
  assert.equal(handSizeInfo('M').factor, 1.09)
  assert.ok(Math.abs((keyX(62) - keyX(60)) - 2.4) < 1e-9)
  assert.ok(Math.abs((keyX(65) - keyX(64)) - 2.4) < 1e-9) // E-F white key gap equals C-D
  assert.ok(keyX(61) < (keyX(60) + keyX(62)) / 2) // C# offset -0.14
  assert.ok(keyX(63) > (keyX(62) + keyX(64)) / 2) // D# offset +0.14
})

test('long trill with held octave countervoice is symmetric for right and left hand', () => {
  for (const [hand, base, dir] of [['right', 87, 1], ['left', 51, -1]] as const) {
    const rows: Array<Array<[number, number?]>> = Array.from({ length: 159 }, (_, i) => {
      const row: Array<[number, number?]> = [[base + dir * (i % 2)]]
      if (i >= 56 && i < 156 && i % 4 === 0) row.push([base - 12 * dir])
      return row
    })
    const notes = makeStepRows(rows, hand)
    const result = generatePianoFingering(notes, { hand: 'both', handSize: 'M' })
    const byId = new Map(result.assignments.map(a => [a.noteId, a.finger]))
    assert.equal(result.assignments.length, notes.length)

    const mainFingers = rows.map((row, i) => {
      if (row.length === 2) assert.equal(byId.get(`r${i}-n1`), 1)
      const main = byId.get(`r${i}-n0`)!
      if (i < 40) assert.equal(main, 2 + (i % 2))
      if (i >= 54) assert.equal(main, 4 + (i % 2))
      return main
    })
    for (let i = 1; i < mainFingers.length; i++) {
      assert.ok((mainFingers[i] - mainFingers[i - 1]) * (i % 2 ? 1 : -1) > 0)
    }
  }
})

test('held octave lead and countervoice above trill follow vpiano-3d planning', () => {
  const alternating: Array<Array<[number, number?]>> = Array.from({ length: 40 }, (_, i) => [[80 + (i % 2)]])
  alternating[16].push([90, 137.5]) // 132 ticks at 120 BPM, 480 PPQ
  const rows: Array<Array<[number, number?]>> = [[[68, 270.8]], ...alternating]
  const notes = makeStepRows(rows, 'right')
  const result = generatePianoFingering(notes, { hand: 'both', handSize: 'M' })
  const byId = new Map(result.assignments.map(a => [a.noteId, a.finger]))

  assert.deepEqual([0, 1, 2, 3, 4].map(i => byId.get(`r${i}-n0`)), [1, 4, 5, 4, 5])
  assert.equal(byId.get('r17-n1'), 5)
  assert.ok(byId.get('r17-n0')! < 4)
  assert.ok(byId.get('r18-n0')! < 5)
})

test('octave turn cells and held rolled arpeggio produce [1, 4, 5, 4] and [1, 3, 5]', () => {
  const cellRows: Array<Array<[number, number?]>> = [60, 72, 73, 72, 58, 70, 72, 70, 56, 68, 69, 68].map(m => [[m]])
  const cellResult = generatePianoFingering(makeStepRows(cellRows, 'right'), { hand: 'both', handSize: 'M' })
  const cellById = new Map(cellResult.assignments.map(a => [a.noteId, a.finger]))
  assert.deepEqual(
    cellRows.map((_, i) => cellById.get(`r${i}-n0`)),
    [1, 4, 5, 4, 1, 4, 5, 4, 1, 4, 5, 4],
  )

  const arpeggioNotes = makeStepRows([[[60, 448]], [[64, 333]], [[67, 167]]], 'right')
  const arpeggioResult = generatePianoFingering(arpeggioNotes, { hand: 'both', handSize: 'M' })
  const arpById = new Map(arpeggioResult.assignments.map(a => [a.noteId, a.finger]))
  assert.deepEqual([0, 1, 2].map(i => arpById.get(`r${i}-n0`)), [1, 3, 5])
})

test('overflowVoiceMode handles drop, redistribute, and keep matching vpiano-3d', () => {
  // Single wide LH chord: G1(31) + G2(43) + G4(67) + B4(71)
  const wideLh = [
    makeNote('g1', 31, 0, 500, 'left'),
    makeNote('g2', 43, 0, 500, 'left'),
    makeNote('g4', 67, 0, 500, 'left'),
    makeNote('b4', 71, 0, 500, 'left'),
  ]
  const lhDrop = generatePianoFingering(wideLh, { hand: 'both', handSize: 'M', overflowVoiceMode: 'drop' })
  assert.deepEqual(
    lhDrop.assignments.map(a => a.noteId).sort(),
    ['g1', 'g2'],
  )

  const rhViewDrop = generatePianoFingering(
    wideLh.map(n => ({ ...n, hand: 'right' })),
    { hand: 'both', handSize: 'M', overflowVoiceMode: 'drop' },
  )
  assert.deepEqual(
    rhViewDrop.assignments.map(a => a.noteId).sort(),
    ['b4', 'g4'],
  )

  // Two-hand redistribute: LH upper Voice 2 (G4+B4) moves to RH alongside D5(74)
  const twoHand = [
    makeNote('d5', 74, 0, 500, 'right'),
    ...wideLh,
  ]
  const dropRes = generatePianoFingering(twoHand, { hand: 'both', handSize: 'M', overflowVoiceMode: 'drop' })
  assert.deepEqual(
    dropRes.assignments.filter(a => a.hand === 'right').map(a => a.noteId),
    ['d5'],
  )
  assert.deepEqual(
    dropRes.assignments.filter(a => a.hand === 'left').map(a => a.noteId).sort(),
    ['g1', 'g2'],
  )

  const redistRes = generatePianoFingering(twoHand, { hand: 'both', handSize: 'M', overflowVoiceMode: 'redistribute' })
  assert.deepEqual(
    redistRes.assignments.filter(a => a.hand === 'right').map(a => a.noteId).sort(),
    ['b4', 'd5', 'g4'],
  )
  assert.deepEqual(
    redistRes.assignments.filter(a => a.hand === 'left').map(a => a.noteId).sort(),
    ['g1', 'g2'],
  )

  const keepRes = generatePianoFingering(twoHand, { hand: 'both', handSize: 'M', overflowVoiceMode: 'keep' })
  assert.deepEqual(
    keepRes.assignments.filter(a => a.hand === 'left').map(a => a.noteId).sort(),
    ['b4', 'g1', 'g2', 'g4'],
  )
  assert.deepEqual(
    keepRes.assignments.filter(a => a.hand === 'right').map(a => a.noteId),
    ['d5'],
  )
})

test('manual finger anchors are preserved and impossible locks never abort DP', () => {
  // Adjacent different pitches both manually locked to finger 1 (impossible without fallback)
  const notes = [
    makeNote('n0', 60, 0, 200, 'right', 1, 'manual'),
    makeNote('n1', 64, 250, 200, 'right', 1, 'manual'),
    makeNote('n2', 67, 500, 200, 'right'),
  ]
  const res = generatePianoFingering(notes, { hand: 'both', handSize: 'M' })
  const byId = new Map(res.assignments.map(a => [a.noteId, a]))
  assert.equal(res.assignments.length, 3)
  assert.equal(byId.get('n0')?.finger, 1)
  assert.equal(byId.get('n0')?.source, 'manual')
  assert.equal(byId.get('n1')?.finger, 1)
  assert.equal(byId.get('n1')?.source, 'manual')
  assert.ok((byId.get('n2')?.finger ?? 0) >= 1 && (byId.get('n2')?.finger ?? 0) <= 5)

  // Manual finger on a dropped Voice 2+ note is still preserved
  const droppedManual = [
    makeNote('g1', 31, 0, 500, 'left'),
    makeNote('g2', 43, 0, 500, 'left'),
    makeNote('g4', 67, 0, 500, 'left', 2, 'manual'),
  ]
  const droppedRes = generatePianoFingering(droppedManual, { hand: 'both', handSize: 'M', overflowVoiceMode: 'drop' })
  const droppedById = new Map(droppedRes.assignments.map(a => [a.noteId, a]))
  assert.equal(droppedById.get('g4')?.finger, 2)
  assert.equal(droppedById.get('g4')?.source, 'manual')
})
