import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clampFloatingPosition,
  clampFloatingRatio,
  clampFloatingScale,
  computeCornerResizeResult,
  computeMaxScaleForViewport,
  computePointerAnchoredFloatingPosition,
  FLOATING_CONTROLLER_DEFAULT_SCALE,
  FLOATING_CONTROLLER_MAX_SCALE,
  FLOATING_CONTROLLER_MIN_SCALE,
  isOverDockTarget,
  positionToRatio,
  ratioToClampedPosition,
  shouldUndockFromTopBar,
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

test('layout toggle keeps ratio anchored without drift between grid and horizontal dimensions', () => {
  const vw = 1280
  const vh = 720
  const startPos = { x: 1080, y: 400 }
  const ratio = positionToRatio(startPos.x, startPos.y, 164, 164, vw, vh)

  const horizPos = ratioToClampedPosition(ratio.xRatio, ratio.yRatio, 540, 52, vw, vh)
  assert.ok(horizPos.x >= 8 && horizPos.x + 540 <= vw - 8)
  assert.ok(horizPos.y >= 8 && horizPos.y + 52 <= vh - 8)

  const restoredGrid = ratioToClampedPosition(ratio.xRatio, ratio.yRatio, 164, 164, vw, vh)
  assert.deepEqual(restoredGrid, startPos)
})

test('isOverDockTarget detects pointer or floating center near dock without false positives on wide horizontal bar', () => {
  const dock = { left: 420, top: 8, right: 860, bottom: 44, width: 440, height: 36 }
  const emptyDock = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }

  assert.equal(isOverDockTarget(500, 26, null, emptyDock), false)
  assert.equal(isOverDockTarget(405, 55, { left: 10, top: 10, right: 174, bottom: 174, width: 164, height: 164 }, dock), true)
  assert.equal(
    isOverDockTarget(100, 200, { left: 560, top: 20, right: 724, bottom: 184, width: 164, height: 164 }, dock),
    true,
  )
  // Wide horizontal bar anchored near top-left whose right edge reaches close to dock,
  // while pointer and center remain clearly outside dock
  assert.equal(
    isOverDockTarget(60, 26, { left: 12, top: 8, right: 552, bottom: 60, width: 540, height: 52 }, dock),
    false,
  )
})

test('shouldUndockFromTopBar triggers past drag threshold or below top bar bottom', () => {
  assert.equal(shouldUndockFromTopBar(400, 24, 405, 29, 54), false)
  assert.equal(shouldUndockFromTopBar(400, 24, 415, 24, 54), true)
  assert.equal(shouldUndockFromTopBar(400, 24, 400, 59, 54), true)
})

test('computePointerAnchoredFloatingPosition anchors grid at top center and horizontal/collapsed at left grip with clamping', () => {
  assert.deepEqual(computePointerAnchoredFloatingPosition(500, 200, 164, 164, 'grid', 1280, 720), { x: 418, y: 184 })
  assert.deepEqual(computePointerAnchoredFloatingPosition(500, 200, 540, 52, 'horizontal', 1280, 720), { x: 486, y: 174 })
  assert.deepEqual(computePointerAnchoredFloatingPosition(500, 200, 120, 46, 'collapsed', 1280, 720), { x: 486, y: 177 })
  assert.deepEqual(computePointerAnchoredFloatingPosition(5, 5, 164, 164, 'grid', 1280, 720), { x: 8, y: 8 })
  assert.deepEqual(computePointerAnchoredFloatingPosition(1270, 710, 540, 52, 'horizontal', 1280, 720), { x: 732, y: 660 })
})

test('clampFloatingScale clamps values into min/max range with fallback and 2-decimal rounding', () => {
  assert.equal(clampFloatingScale(undefined), FLOATING_CONTROLLER_DEFAULT_SCALE)
  assert.equal(clampFloatingScale(Number.NaN), FLOATING_CONTROLLER_DEFAULT_SCALE)
  assert.equal(clampFloatingScale(0.2), FLOATING_CONTROLLER_MIN_SCALE)
  assert.equal(clampFloatingScale(3.5), FLOATING_CONTROLLER_MAX_SCALE)
  assert.equal(clampFloatingScale(1.234), 1.23)
})

test('computeMaxScaleForViewport caps wide horizontal bars on narrow viewports', () => {
  assert.equal(computeMaxScaleForViewport(164, 164, 1280, 720), FLOATING_CONTROLLER_MAX_SCALE)
  const narrowMax = computeMaxScaleForViewport(540, 52, 660, 720)
  assert.ok(narrowMax >= FLOATING_CONTROLLER_MIN_SCALE && narrowMax < FLOATING_CONTROLLER_MAX_SCALE)
  assert.ok(540 * narrowMax <= 660 - 16)
})

test('computeCornerResizeResult anchors opposite corner for all 4 corners and clamps safely', () => {
  const startRect = { left: 400, top: 300, right: 564, bottom: 464, width: 164, height: 164 }

  const seGrow = computeCornerResizeResult({
    corner: 'se',
    startScale: 1,
    startRect,
    deltaX: 41,
    deltaY: 41,
    viewportWidth: 1280,
    viewportHeight: 720,
  })
  assert.equal(seGrow.scale, 1.25)
  assert.deepEqual(seGrow.position, { x: 400, y: 300 })

  const nwGrow = computeCornerResizeResult({
    corner: 'nw',
    startScale: 1,
    startRect,
    deltaX: -41,
    deltaY: -41,
    viewportWidth: 1280,
    viewportHeight: 720,
  })
  assert.equal(nwGrow.scale, 1.25)
  assert.equal(nwGrow.position.x + Math.round(164 * nwGrow.scale), startRect.right)
  assert.equal(nwGrow.position.y + Math.round(164 * nwGrow.scale), startRect.bottom)

  const neGrow = computeCornerResizeResult({
    corner: 'ne',
    startScale: 1,
    startRect,
    deltaX: 41,
    deltaY: -41,
    viewportWidth: 1280,
    viewportHeight: 720,
  })
  assert.equal(neGrow.scale, 1.25)
  assert.equal(neGrow.position.x, startRect.left)
  assert.equal(neGrow.position.y + Math.round(164 * neGrow.scale), startRect.bottom)

  const swShrink = computeCornerResizeResult({
    corner: 'sw',
    startScale: 1,
    startRect,
    deltaX: 1000,
    deltaY: -1000,
    viewportWidth: 1280,
    viewportHeight: 720,
  })
  assert.equal(swShrink.scale, FLOATING_CONTROLLER_MIN_SCALE)
  assert.equal(swShrink.position.x + Math.round(164 * swShrink.scale), startRect.right)
  assert.equal(swShrink.position.y, startRect.top)
})
