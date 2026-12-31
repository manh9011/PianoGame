import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createFingeringBackup,
  matchBackupAssignmentsToNotes,
  parseFingeringBackup,
  serializeFingeringBackup,
} from '../src/modules/fingering/fingeringBackup'
import { generatePianoFingering } from '../src/modules/fingering/pianoFingering'
import { getBuiltinTheme } from '../src/modules/theme/builtinThemes'
import type { SessionNote } from '../src/modules/game/playSession'

function makeNote(id: string, noteId: number, start: number, hand: 'left' | 'right', extra: Partial<SessionNote> = {}): SessionNote {
  return {
    id,
    trackId: hand === 'right' ? 0 : 1,
    noteId,
    start,
    end: start + 400_000,
    velocity: 80,
    channel: 0,
    state: 'waiting',
    hand,
    ...extra,
  }
}

test('fingering backup preserves hand-only overrides alongside fingered notes and stays v1 compatible', () => {
  const notes: SessionNote[] = [
    makeNote('n1', 60, 0, 'left', { handOverride: true, finger: null }),
    makeNote('n2', 64, 500_000, 'right', { finger: 3, fingerSource: 'manual' }),
    makeNote('n3', 67, 1_000_000, 'right', { finger: null }),
  ]
  const backup = createFingeringBackup({ title: 'Test Song', playbackHash: 'abc' }, notes, 'M')
  assert.equal(backup.version, 1)
  assert.equal(backup.assignments.length, 2)
  assert.equal(backup.assignments[0].noteId, 'n1')
  assert.equal(backup.assignments[0].finger, null)
  assert.equal(backup.assignments[0].handOverride, true)
  assert.equal(backup.assignments[1].noteId, 'n2')
  assert.equal(backup.assignments[1].finger, 3)

  const parsed = parseFingeringBackup(serializeFingeringBackup(backup))
  assert.equal(parsed.assignments.length, 2)
  const matched = matchBackupAssignmentsToNotes(parsed, notes)
  assert.equal(matched.exactCount, 2)
  assert.equal(matched.matched[0].hand, 'left')
  assert.equal(matched.matched[0].handOverride, true)
  assert.equal(matched.matched[0].finger, null)
  assert.equal(matched.matched[1].finger, 3)
})

test('generatePianoFingering preserves manual anchors and respects startUs/endUs window', () => {
  const input = [
    { id: 'a1', start: 0, end: 300_000, noteId: 60, hand: 'right' as const, finger: 1 as const, fingerSource: 'manual' as const },
    { id: 'a2', start: 400_000, end: 700_000, noteId: 62, hand: 'right' as const },
    { id: 'a3', start: 800_000, end: 1_100_000, noteId: 64, hand: 'right' as const },
    { id: 'a4', start: 5_000_000, end: 5_300_000, noteId: 72, hand: 'right' as const },
  ]
  const result = generatePianoFingering(input, { hand: 'right', handSize: 'M', startUs: 0, endUs: 1_500_000 })
  const a1 = result.assignments.find(a => a.noteId === 'a1')
  assert.ok(a1)
  assert.equal(a1.finger, 1)
  assert.equal(a1.source, 'manual')
  assert.ok(result.assignments.some(a => a.noteId === 'a2'))
  assert.ok(!result.assignments.some(a => a.noteId === 'a4'), 'out-of-window note must be excluded')
})

test('optional Liquid Glass built-in preset exists without replacing default themes', () => {
  const liquid = getBuiltinTheme('builtin:liquid-glass')
  assert.ok(liquid)
  assert.equal(liquid.notes.style, 'glass')
  assert.ok(liquid.sheet.backgroundOpacity < 1)
  assert.ok(liquid.keyboard.opacity < 1)
  assert.ok(liquid.customCss.includes('-webkit-backdrop-filter'))
  assert.ok(liquid.customCss.includes('backdrop-filter'))
})
