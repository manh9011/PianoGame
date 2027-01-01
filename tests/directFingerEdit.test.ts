import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canDirectEditFingerNotes,
  DEFAULT_TAP_MAX_DISTANCE_PX,
  DEFAULT_TOUCH_TAP_MAX_DISTANCE_PX,
  findNoteAtPoint,
  isTapGesture,
} from '../src/modules/render/pianoRollLayout'

test('isTapGesture distinguishes taps/clicks from drag gestures and long presses', () => {
  assert.equal(isTapGesture(100, 200, 103, 204, 120, DEFAULT_TAP_MAX_DISTANCE_PX), true)
  assert.equal(isTapGesture(100, 200, 106, 200, 100, DEFAULT_TAP_MAX_DISTANCE_PX), true)
  assert.equal(isTapGesture(100, 200, 107, 200, 100, DEFAULT_TAP_MAX_DISTANCE_PX), false)
  assert.equal(isTapGesture(100, 200, 105, 206, 100, DEFAULT_TOUCH_TAP_MAX_DISTANCE_PX), true)
  assert.equal(isTapGesture(100, 200, 108, 206, 100, DEFAULT_TOUCH_TAP_MAX_DISTANCE_PX), false)
  assert.equal(isTapGesture(100, 200, 100, 200, 700, DEFAULT_TAP_MAX_DISTANCE_PX), false)
})

test('findNoteAtPoint selects topmost overlapping note and handles boundary hits', () => {
  const notes = [
    { id: 'back', x: 50, y: 200, width: 30, height: 80 },
    { id: 'front', x: 65, y: 180, width: 30, height: 60 },
  ]

  assert.equal(findNoteAtPoint(notes, 55, 160)?.id, 'back')
  assert.equal(findNoteAtPoint(notes, 70, 150)?.id, 'front')
  assert.equal(findNoteAtPoint(notes, 50, 120)?.id, 'back')
  assert.equal(findNoteAtPoint(notes, 49, 150), null)
  assert.equal(findNoteAtPoint(notes, 96, 150), null)
  assert.equal(findNoteAtPoint(notes, 70, 201), null)
})

test('canDirectEditFingerNotes allows direct click when falling notes and directFingerEdit are enabled regardless of showFingerHints', () => {
  for (const mode of ['practice', 'noteMemory', 'listen']) {
    assert.equal(
      canDirectEditFingerNotes({
        mode,
        bookmarkMode: false,
        customHandActive: false,
        showFallingNotes: true,
        directFingerEdit: true,
      }),
      true,
    )
  }

  assert.equal(
    canDirectEditFingerNotes({
      mode: 'performance',
      bookmarkMode: false,
      customHandActive: false,
      showFallingNotes: true,
      directFingerEdit: true,
    }),
    false,
  )
  assert.equal(
    canDirectEditFingerNotes({
      mode: 'practice',
      bookmarkMode: true,
      customHandActive: false,
      showFallingNotes: true,
      directFingerEdit: true,
    }),
    false,
  )
  assert.equal(
    canDirectEditFingerNotes({
      mode: 'practice',
      bookmarkMode: false,
      customHandActive: true,
      showFallingNotes: true,
      directFingerEdit: true,
    }),
    false,
  )
  assert.equal(
    canDirectEditFingerNotes({
      mode: 'practice',
      bookmarkMode: false,
      customHandActive: false,
      showFallingNotes: false,
      directFingerEdit: true,
    }),
    false,
  )
  assert.equal(
    canDirectEditFingerNotes({
      mode: 'practice',
      bookmarkMode: false,
      customHandActive: false,
      showFallingNotes: true,
      directFingerEdit: false,
    }),
    false,
  )
})
