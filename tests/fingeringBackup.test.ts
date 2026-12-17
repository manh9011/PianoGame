import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildFingeringBackupFileName,
  checkBackupSongMatch,
  createFingeringBackup,
  FingeringBackupError,
  matchBackupAssignmentsToNotes,
  parseFingeringBackup,
  serializeFingeringBackup,
} from '../src/modules/fingering/fingeringBackup'
import type { SessionNote } from '../src/modules/game/playSession'

function makeNote(
  id: string,
  noteId: number,
  start: number,
  hand: 'left' | 'right' = 'right',
  finger: number | null = null,
  fingerSource?: 'manual' | 'auto',
): SessionNote {
  return {
    id,
    trackId: 0,
    noteId,
    start,
    end: start + 250_000,
    velocity: 80,
    channel: 0,
    hand,
    finger,
    fingerSource,
    state: 'waiting',
  }
}

test('createFingeringBackup, serializeFingeringBackup, and parseFingeringBackup round-trip cleanly', () => {
  const notes = [
    makeNote('0:0:60:0:480', 60, 0, 'right', 1, 'manual'),
    makeNote('0:0:64:480:960', 64, 500_000, 'right', 3, 'auto'),
    makeNote('0:0:67:960:1440', 67, 1_000_000, 'right', null),
  ]

  const backup = createFingeringBackup(
    { title: 'Canon in D / Part 1?', playbackHash: 'hash-123', notationHash: 'not-456' },
    notes,
    'M',
  )
  assert.equal(backup.assignments.length, 2)
  assert.equal(backup.handSize, 'M')
  assert.equal(buildFingeringBackupFileName('Canon in D / Part 1?'), 'Canon in D Part 1.fingerings.json')

  const parsed = parseFingeringBackup(serializeFingeringBackup(backup))
  assert.equal(parsed.songHash, 'hash-123')
  assert.equal(parsed.notationHash, 'not-456')
  assert.equal(parsed.assignments.length, 2)
  assert.equal(parsed.assignments[0].finger, 1)
  assert.equal(parsed.assignments[0].source, 'manual')
  assert.equal(parsed.assignments[1].source, 'auto')
})

test('parseFingeringBackup rejects malformed JSON, wrong format, and empty assignments', () => {
  assert.throws(() => parseFingeringBackup('{not-json'), (err: unknown) =>
    err instanceof FingeringBackupError && err.code === 'INVALID_JSON',
  )
  assert.throws(() => parseFingeringBackup(JSON.stringify({ format: 'other', version: 1, assignments: [] })), (err: unknown) =>
    err instanceof FingeringBackupError && err.code === 'INVALID_FORMAT',
  )
  assert.throws(() => parseFingeringBackup(JSON.stringify({
    format: 'pianogame-fingering',
    version: 1,
    assignments: [{ noteId: 'x', hand: 'right', finger: 9 }],
  })), (err: unknown) =>
    err instanceof FingeringBackupError && err.code === 'EMPTY_ASSIGNMENTS',
  )
})

test('checkBackupSongMatch detects exact, notation, and mismatch songs', () => {
  const backup = createFingeringBackup(
    { title: 'Piece', playbackHash: 'abc', notationHash: 'xml-1' },
    [makeNote('n1', 60, 0, 'right', 2, 'manual')],
  )
  assert.equal(checkBackupSongMatch(backup, { playbackHash: 'abc' }), 'exact')
  assert.equal(checkBackupSongMatch(backup, { playbackHash: 'xyz', notationHash: 'xml-1' }), 'notation')
  assert.equal(checkBackupSongMatch(backup, { playbackHash: 'xyz', notationHash: 'xml-2' }), 'mismatch')
})

test('matchBackupAssignmentsToNotes supports exact noteId matching and 15ms pitch+startUs fallback without double matching', () => {
  const sourceNotes = [
    makeNote('0:0:60:0:480', 60, 0, 'right', 1, 'manual'),
    makeNote('0:0:64:480:960', 64, 500_000, 'right', 3, 'manual'),
    makeNote('0:0:67:960:1440', 67, 1_000_000, 'right', 5, 'auto'),
  ]
  const backup = createFingeringBackup({ title: 'Test', playbackHash: 'h1' }, sourceNotes)

  const targetNotes = [
    makeNote('0:0:60:0:480', 60, 0, 'right'), // exact ID match
    makeNote('alt-e4', 64, 508_000, 'right'), // within 15ms fallback
    makeNote('alt-g4-far', 67, 1_050_000, 'right'), // >15ms away -> unmatched
  ]

  const result = matchBackupAssignmentsToNotes(backup, targetNotes)
  assert.equal(result.exactCount, 1)
  assert.equal(result.fallbackCount, 1)
  assert.equal(result.unmatchedCount, 1)
  assert.deepEqual(
    result.matched.map(m => ({ noteId: m.noteId, finger: m.finger })),
    [
      { noteId: '0:0:60:0:480', finger: 1 },
      { noteId: 'alt-e4', finger: 3 },
    ],
  )
})
