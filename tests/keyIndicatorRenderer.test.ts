import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clampKeyIndicatorOutlineThickness,
  clampKeyIndicatorSizeOffset,
  clampKeyIndicatorYOffset,
  computeKeyIndicatorGeometry,
  computeKeyTintAlpha,
  drawBlackKeyTint,
  drawKeyIndicatorBadge,
  drawWaitKeyIndicator,
  drawWhiteKeyTint,
} from '../src/modules/render/keyIndicatorRenderer'
import {
  clampFingerBadgeOffsetY,
  clampFingerBadgeSizeOffset,
  computeFingerBadgeGeometry,
  drawFingerBadgeOnRoll,
  resolveFingerBadgeIsSquare,
} from '../src/modules/render/pianoRollLayout'

function createMockContext() {
  const calls: { op: string; args: unknown[] }[] = []
  const alphaStack: number[] = []
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    miterLimit: 10,
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      alphaStack.push(this.globalAlpha)
      calls.push({ op: 'save', args: [] })
    },
    restore() {
      if (alphaStack.length) this.globalAlpha = alphaStack.pop()!
      calls.push({ op: 'restore', args: [] })
    },
    beginPath() { calls.push({ op: 'beginPath', args: [] }) },
    closePath() { calls.push({ op: 'closePath', args: [] }) },
    moveTo(x: number, y: number) { calls.push({ op: 'moveTo', args: [x, y] }) },
    lineTo(x: number, y: number) { calls.push({ op: 'lineTo', args: [x, y] }) },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) { calls.push({ op: 'quadraticCurveTo', args: [cpx, cpy, x, y] }) },
    arc(x: number, y: number, r: number, start: number, end: number) { calls.push({ op: 'arc', args: [x, y, r, start, end] }) },
    fill() { calls.push({ op: 'fill', args: [this.fillStyle, this.shadowBlur, this.shadowOffsetY, this.globalAlpha] }) },
    stroke() { calls.push({ op: 'stroke', args: [this.strokeStyle, this.lineWidth] }) },
    strokeText(text: string, x: number, y: number) { calls.push({ op: 'strokeText', args: [text, x, y] }) },
    fillText(text: string, x: number, y: number) { calls.push({ op: 'fillText', args: [text, x, y] }) },
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls }
}

test('clampKeyIndicatorOutlineThickness clamps values into 0..8 and defaults to 0', () => {
  assert.equal(clampKeyIndicatorOutlineThickness(undefined), 0)
  assert.equal(clampKeyIndicatorOutlineThickness(Number.NaN), 0)
  assert.equal(clampKeyIndicatorOutlineThickness(-3), 0)
  assert.equal(clampKeyIndicatorOutlineThickness(0), 0)
  assert.equal(clampKeyIndicatorOutlineThickness(3.6), 4)
  assert.equal(clampKeyIndicatorOutlineThickness(12), 8)
})

test('drawKeyIndicatorBadge omits outer white ring and uses drop shadow when outlineThickness is 0', () => {
  const { ctx, calls } = createMockContext()
  const geom = drawKeyIndicatorBadge(ctx, {
    rect: { x: 100, y: 0, width: 40, height: 150, key: { black: false } },
    variant: 'wait',
    color: '#22C55E',
    label: 'C',
    showLabel: true,
    outlineThickness: 0,
    isWaitHighlight: true,
  })

  assert.equal(geom.outlineThickness, 0)
  const arcs = calls.filter(call => call.op === 'arc')
  assert.equal(arcs.length, 1)
  assert.equal(arcs[0].args[2], geom.radius)

  const fills = calls.filter(call => call.op === 'fill')
  assert.equal(fills.length, 1)
  assert.equal(fills[0].args[0], '#22C55E')
  assert.equal(fills[0].args[1], 8)
  assert.equal(fills[0].args[2], 2)

  const fillTexts = calls.filter(call => call.op === 'fillText')
  assert.equal(fillTexts.length, 1)
  assert.equal(fillTexts[0].args[0], 'C')
})

test('drawKeyIndicatorBadge draws outer white ring at radius + outlineThickness when outlineThickness > 0', () => {
  const { ctx, calls } = createMockContext()
  const geom = drawKeyIndicatorBadge(ctx, {
    rect: { x: 100, y: 0, width: 40, height: 150, key: { black: false } },
    variant: 'wait',
    color: '#22C55E',
    label: 'F',
    showLabel: true,
    outlineThickness: 5,
    isWaitHighlight: true,
  })

  assert.equal(geom.outlineThickness, 5)
  const arcs = calls.filter(call => call.op === 'arc')
  assert.equal(arcs.length, 2)
  assert.equal(arcs[0].args[2], geom.radius + 5)
  assert.equal(arcs[1].args[2], geom.radius)

  const fills = calls.filter(call => call.op === 'fill')
  assert.equal(fills[0].args[0], 'rgba(255, 255, 255, 0.82)')
  assert.equal(fills[1].args[0], '#22C55E')
})

test('computeKeyIndicatorGeometry preserves wait and reached base positions', () => {
  const waitGeom = computeKeyIndicatorGeometry({
    rect: { x: 10, y: 0, width: 40, height: 150, key: { black: false } },
    variant: 'wait',
  })
  const reachedGeom = computeKeyIndicatorGeometry({
    rect: { x: 10, y: 0, width: 40, height: 150, key: { black: false } },
    variant: 'reached',
  })
  assert.equal(waitGeom.cx, 30)
  assert.equal(waitGeom.cy, 75)
  assert.equal(reachedGeom.cy, 111)
})

test('computeKeyIndicatorGeometry applies sizeOffset and separate black/white Y offsets with safe clamping', () => {
  assert.equal(clampKeyIndicatorSizeOffset(-20), -6)
  assert.equal(clampKeyIndicatorSizeOffset(30), 12)
  assert.equal(clampKeyIndicatorYOffset(-50), -35)
  assert.equal(clampKeyIndicatorYOffset(50), 35)

  const whiteDefault = computeKeyIndicatorGeometry({
    rect: { x: 0, y: 0, width: 60, height: 150, key: { black: false } },
    variant: 'reached',
  })
  const whiteAdjusted = computeKeyIndicatorGeometry({
    rect: { x: 0, y: 0, width: 60, height: 150, key: { black: false } },
    variant: 'reached',
    sizeOffset: 6,
    blackKeyYOffset: 25,
    whiteKeyYOffset: -10,
  })
  assert.equal(whiteAdjusted.radius, whiteDefault.radius + 6)
  assert.equal(Math.round(whiteAdjusted.cy), Math.round(150 * 0.64))

  const blackAdjusted = computeKeyIndicatorGeometry({
    rect: { x: 0, y: 2, width: 32, height: 95, key: { black: true } },
    variant: 'reached',
    blackKeyYOffset: -20,
    whiteKeyYOffset: 25,
  })
  assert.equal(Math.round(blackAdjusted.cy), Math.round(2 + 95 * 0.16))

  const whiteClampedLow = computeKeyIndicatorGeometry({
    rect: { x: 0, y: 0, width: 60, height: 150, key: { black: false } },
    variant: 'reached',
    whiteKeyYOffset: 35,
  })
  assert.equal(whiteClampedLow.cy, 150 * 0.92)
})

test('computeFingerBadgeGeometry adjusts radius and vertical position cleanly', () => {
  assert.equal(clampFingerBadgeSizeOffset(-15), -6)
  assert.equal(clampFingerBadgeSizeOffset(20), 12)
  assert.equal(clampFingerBadgeOffsetY(-50), -30)
  assert.equal(clampFingerBadgeOffsetY(50), 30)

  const base = computeFingerBadgeGeometry(100, 40, 200, 0, 0)
  assert.equal(base.cx, 120)
  assert.equal(base.radius, 12.8)
  assert.equal(base.cy, 200 - 12.8)

  const raised = computeFingerBadgeGeometry(100, 40, 200, 4, 15)
  assert.equal(raised.radius, 16.8)
  assert.equal(raised.cy, 200 - 16.8 - 15)
})

test('resolveFingerBadgeIsSquare handles auto, circle, and square modes', () => {
  assert.equal(resolveFingerBadgeIsSquare('auto', 'manual'), true)
  assert.equal(resolveFingerBadgeIsSquare('auto', 'auto'), false)
  assert.equal(resolveFingerBadgeIsSquare('auto', undefined), false)
  assert.equal(resolveFingerBadgeIsSquare('circle', 'manual'), false)
  assert.equal(resolveFingerBadgeIsSquare('square', 'auto'), true)
})

test('drawKeyIndicatorBadge and drawFingerBadgeOnRoll render square vs circle geometry', () => {
  const keySquare = createMockContext()
  drawKeyIndicatorBadge(keySquare.ctx, {
    rect: { x: 20, y: 0, width: 40, height: 150, key: { black: false } },
    variant: 'reached',
    color: '#3B82F6',
    shape: 'square',
    outlineThickness: 0,
  })
  assert.equal(keySquare.calls.some(c => c.op === 'arc'), false)
  assert.equal(keySquare.calls.some(c => c.op === 'quadraticCurveTo'), true)

  const fingerCircle = createMockContext()
  drawFingerBadgeOnRoll(fingerCircle.ctx, {
    x: 10,
    width: 40,
    bottom: 200,
    finger: 3,
    isSquare: false,
    colored: true,
  })
  assert.equal(fingerCircle.calls.some(c => c.op === 'arc'), true)
  assert.equal(fingerCircle.calls.some(c => c.op === 'quadraticCurveTo'), false)

  const fingerSquare = createMockContext()
  drawFingerBadgeOnRoll(fingerSquare.ctx, {
    x: 10,
    width: 40,
    bottom: 200,
    finger: 3,
    isSquare: true,
    colored: true,
  })
  assert.equal(fingerSquare.calls.some(c => c.op === 'arc'), false)
  assert.equal(fingerSquare.calls.some(c => c.op === 'quadraticCurveTo'), true)
})

test('drawWaitKeyIndicator renders a textless colored dot with white border and drop shadow', () => {
  const { ctx, calls } = createMockContext()
  const geom = drawWaitKeyIndicator(ctx, {
    rect: { x: 100, y: 0, width: 24, height: 150, key: { black: false } },
    color: '#22C55E',
  })

  const arcs = calls.filter(call => call.op === 'arc')
  assert.equal(arcs.length, 2)
  assert.ok((arcs[0].args[2] as number) > (arcs[1].args[2] as number))
  assert.equal(arcs[1].args[2], geom.radius)

  const fills = calls.filter(call => call.op === 'fill')
  assert.equal(fills.length, 2)
  assert.equal(fills[0].args[0], '#ffffff')
  assert.ok((fills[0].args[1] as number) > 0)
  assert.ok((fills[0].args[2] as number) > 0)
  assert.equal(fills[1].args[0], '#22C55E')
  assert.equal(fills[1].args[1], 0)

  assert.equal(calls.some(call => call.op === 'fillText' || call.op === 'strokeText'), false)
})

test('computeKeyTintAlpha caps tint strictly below solid pressed state and preserves stepped preview ordering', () => {
  assert.equal(computeKeyTintAlpha(0, false), 0)
  assert.equal(computeKeyTintAlpha(-0.4, true), 0)
  assert.equal(computeKeyTintAlpha(Number.NaN, false), 0)

  const whiteWait = computeKeyTintAlpha(1, false, 'wait')
  const blackWait = computeKeyTintAlpha(1, true, 'wait')
  const whitePreview = computeKeyTintAlpha(1, false, 'preview')
  const blackPreview = computeKeyTintAlpha(1, true, 'preview')

  assert.ok(whiteWait > 0 && whiteWait <= 0.60)
  assert.ok(blackWait > 0 && blackWait <= 0.68)
  assert.ok(whitePreview > 0 && whitePreview <= 0.60)
  assert.ok(blackPreview > 0 && blackPreview <= 0.66)

  const steps = [1.0, 0.76, 0.54, 0.34].map(alpha => computeKeyTintAlpha(alpha, false, 'preview'))
  assert.ok(steps[0] > steps[1] && steps[1] > steps[2] && steps[2] > steps[3])
})

test('drawWhiteKeyTint and drawBlackKeyTint skip alpha <= 0 and draw semi-transparent key surface fills', () => {
  const skipped = createMockContext()
  drawWhiteKeyTint(skipped.ctx, { x: 0, y: 0, width: 30, height: 150, key: { black: false } }, '#22C55E', 0)
  drawBlackKeyTint(skipped.ctx, { x: 20, y: 2, width: 18, height: 95, key: { black: true } }, '#22C55E', -0.2)
  assert.equal(skipped.calls.length, 0)

  const white = createMockContext()
  drawWhiteKeyTint(white.ctx, { x: 10, y: 0, width: 30, height: 150, key: { black: false } }, '#22C55E', 0.45)
  assert.equal(white.calls[0].op, 'save')
  assert.equal(white.calls[white.calls.length - 1].op, 'restore')
  assert.equal(white.calls.filter(c => c.op === 'fill').length, 1)
  assert.equal(white.calls.find(c => c.op === 'fill')?.args[0], '#22C55E')
  assert.equal(white.calls.find(c => c.op === 'fill')?.args[3], 0.45)
  assert.equal(white.ctx.globalAlpha, 1)

  const black = createMockContext()
  drawBlackKeyTint(black.ctx, { x: 25, y: 2, width: 20, height: 95, key: { black: true } }, '#38BDF8', 0.52)
  assert.equal(black.calls[0].op, 'save')
  assert.equal(black.calls[black.calls.length - 1].op, 'restore')
  assert.equal(black.calls.filter(c => c.op === 'fill').length, 1)
  assert.equal(black.calls.find(c => c.op === 'fill')?.args[0], '#38BDF8')
  assert.equal(black.calls.find(c => c.op === 'fill')?.args[3], 0.52)
  assert.equal(black.ctx.globalAlpha, 1)
})
