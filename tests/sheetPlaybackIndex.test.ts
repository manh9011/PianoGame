import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeVerovioTimemap,
  SheetTimemapCursor,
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
