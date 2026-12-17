import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clampFloatingPosition,
  clampFloatingRatio,
  positionToRatio,
  ratioToClampedPosition,
} from '../src/modules/render/floatingControllerPosition'

test('clampFloatingRatio clamps values into [0, 1] with fallback', () => {
  assert.equal(clampFloatingRatio(undefined, 0.25), 0.25)
  assert.equal(clampFloatingRatio(Number.NaN, 0.5), 0.5)
  assert.equal(clampFloatingRatio(-0.3, 0), 0)
  assert.equal(clampFloatingRatio(1.4, 0), 1)
  assert.equal(clampFloatingRatio(0.42, 0), 0.42)
})

test('clampFloatingPosition enforces viewport margin bounds on all 4 edges and tiny viewports', () => {
  assert.deepEqual(clampFloatingPosition(-40, -10, 160, 160, 1280, 720), { x: 8, y: 8 })
  assert.deepEqual(clampFloatingPosition(2000, 900, 160, 160, 1280, 720), { x: 1112, y: 552 })
  assert.deepEqual(clampFloatingPosition(300, 250, 160, 160, 1280, 720), { x: 300, y: 250 })
  assert.deepEqual(clampFloatingPosition(50, 50, 200, 200, 150, 150), { x: 8, y: 8 })
})

test('positionToRatio and ratioToClampedPosition round-trip and stay inside viewport on resize', () => {
  const ratio = positionToRatio(1112, 552, 160, 160, 1280, 720)
  assert.equal(ratio.xRatio, 1)
  assert.equal(ratio.yRatio, 1)

  const resized = ratioToClampedPosition(ratio.xRatio, ratio.yRatio, 160, 160, 800, 600)
  assert.deepEqual(resized, { x: 632, y: 432 })

  const midRatio = positionToRatio(300, 200, 160, 160, 1280, 720)
  const restored = ratioToClampedPosition(midRatio.xRatio, midRatio.yRatio, 160, 160, 1280, 720)
  assert.deepEqual(restored, { x: 300, y: 200 })
})
