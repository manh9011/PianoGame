import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatSheetNoteLabel,
  layoutSheetNoteLabels,
  resolveSpelledAccidental,
  type ExtractedSheetNote,
} from '../src/modules/sheet/sheetNoteLabels'

function makeSheetNote(overrides: Partial<ExtractedSheetNote> & Pick<ExtractedSheetNote, 'id' | 'x' | 'pname' | 'oct'>): ExtractedSheetNote {
  return {
    staffIndex: 0,
    staffCount: 2,
    chordId: null,
    yTop: 40,
    yBottom: 48,
    staffTop: 32,
    staffBottom: 68,
    accid: null,
    accidGes: null,
    isTieContinuation: false,
    ...overrides,
  }
}

test('resolveSpelledAccidental honors explicit, gestural, natural cancel, double accidentals, and MIDI fallback', () => {
  assert.equal(resolveSpelledAccidental('s', 'f', 'd', 4), 's')
  assert.equal(resolveSpelledAccidental('n', 'f', 'b', 4), '')
  assert.equal(resolveSpelledAccidental(null, 'f', 'g', 4), 'f')
  assert.equal(resolveSpelledAccidental('x', null, 'f', 4), 'ss')
  assert.equal(resolveSpelledAccidental('ff', null, 'e', 4), 'ff')
  // Db major MIDI fallback: Db4 = 61 vs D4 natural = 62 -> flat
  assert.equal(resolveSpelledAccidental(null, null, 'd', 4, 61), 'f')
  // F# major MIDI fallback: F#4 = 66 vs F4 natural = 65 -> sharp
  assert.equal(resolveSpelledAccidental(null, null, 'f', 4, 66), 's')
  assert.equal(resolveSpelledAccidental(null, null, 'c', 4, 60), '')
})

test('formatSheetNoteLabel formats english, solfege, scale-number, and custom Korean/chromatic note names', () => {
  const noteGb = { pname: 'g', oct: 4, accid: null, accidGes: 'f', midiPitch: 66 }
  const noteAb = { pname: 'a', oct: 4, accid: null, accidGes: 'f', midiPitch: 68 }
  const noteBb = { pname: 'b', oct: 4, accid: null, accidGes: 'f', midiPitch: 70 }
  const noteDb = { pname: 'd', oct: 5, accid: null, accidGes: 'f', midiPitch: 73 }
  const noteF = { pname: 'f', oct: 4, accid: null, accidGes: null, midiPitch: 65 }

  assert.equal(formatSheetNoteLabel(noteGb, 'english'), 'G♭')
  assert.equal(formatSheetNoteLabel(noteAb, 'solfege'), 'La♭')
  assert.equal(formatSheetNoteLabel(noteDb, 'scale-number'), '2♭')
  assert.equal(formatSheetNoteLabel(noteF, 'english'), 'F')

  const korean7 = { customNamesEnabled: true, customNamesText: '도,레,미,파,솔,라,시' }
  assert.equal(formatSheetNoteLabel(noteF, 'auto', korean7), '파')
  assert.equal(formatSheetNoteLabel(noteGb, 'auto', korean7), '솔♭')
  assert.equal(formatSheetNoteLabel(noteAb, 'auto', korean7), '라♭')
  assert.equal(formatSheetNoteLabel(noteBb, 'auto', korean7), '시♭')
  assert.equal(formatSheetNoteLabel(noteDb, 'auto', korean7), '레♭')

  // 12-name custom list indexes by chromatic pitch class
  const custom12 = { customNamesEnabled: true, customNamesText: 'N0,N1,N2,N3,N4,N5,N6,N7,N8,N9,N10,N11' }
  assert.equal(formatSheetNoteLabel(noteGb, 'auto', custom12), 'N6')
})

test('layoutSheetNoteLabels skips ties, places treble above and bass below, stacks chords, and adds padding', () => {
  const layout = layoutSheetNoteLabels(
    [
      // Tie continuation should be skipped
      makeSheetNote({ id: 'tie1', x: 100, pname: 'c', oct: 5, isTieContinuation: true }),
      // Treble chord with duplicate pitch name -> deduplicated, stacked descending
      makeSheetNote({ id: 'rh1', staffIndex: 0, chordId: 'c1', x: 150, pname: 'c', oct: 5, yTop: 10, midiPitch: 72 }),
      makeSheetNote({ id: 'rh2', staffIndex: 0, chordId: 'c1', x: 150, pname: 'g', oct: 4, yTop: 22, midiPitch: 67 }),
      makeSheetNote({ id: 'rh3', staffIndex: 0, chordId: 'c1', x: 150, pname: 'c', oct: 4, yTop: 34, midiPitch: 60 }),
      // Bass note placed below staff with padding needed
      makeSheetNote({
        id: 'lh1',
        staffIndex: 1,
        x: 150,
        pname: 'e',
        oct: 2,
        yTop: 100,
        yBottom: 112,
        staffTop: 80,
        staffBottom: 110,
        midiPitch: 40,
      }),
    ],
    'english',
    120,
  )

  assert.equal(layout.labels.some(l => l.noteIds.includes('tie1')), false)
  const rhLabels = layout.labels.filter(l => l.staffIndex === 0)
  assert.equal(rhLabels.length, 2, 'octave duplicate C should be deduplicated within chord')
  assert.equal(rhLabels[0].text, 'C')
  assert.equal(rhLabels[1].text, 'G')
  assert.ok(rhLabels[1].y < rhLabels[0].y, 'stacked upper chord labels move upward')

  const lhLabels = layout.labels.filter(l => l.staffIndex === 1)
  assert.equal(lhLabels.length, 1)
  assert.equal(lhLabels[0].placement, 'below')
  assert.equal(lhLabels[0].text, 'E')

  assert.ok(layout.padTop > 0, 'high treble chord should add top padding')
  assert.ok(layout.padBottom > 0, 'low bass note should add bottom padding')
})

test('layoutSheetNoteLabels staggers dense horizontal labels to prevent overlap', () => {
  const layout = layoutSheetNoteLabels(
    [
      makeSheetNote({ id: 'n1', x: 100, pname: 'c', oct: 5 }),
      makeSheetNote({ id: 'n2', x: 108, pname: 'd', oct: 5 }),
      makeSheetNote({ id: 'n3', x: 116, pname: 'e', oct: 5 }),
    ],
    'solfege',
    120,
  )
  assert.equal(layout.labels.length, 3)
  assert.notEqual(layout.labels[0].y, layout.labels[1].y)
})
