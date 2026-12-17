import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clampKeyIndicatorOutlineThickness,
  computeKeyIndicatorGeometry,
  drawKeyIndicatorBadge,
} from '../src/modules/render/keyIndicatorRenderer'

function createMockContext() {
  const calls: { op: string; args: unknown[] }[] = []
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
    save() { calls.push({ op: 'save', args: [] }) },
    restore() { calls.push({ op: 'restore', args: [] }) },
    beginPath() { calls.push({ op: 'beginPath', args: [] }) },
    closePath() { calls.push({ op: 'closePath', args: [] }) },
    moveTo(x: number, y: number) { calls.push({ op: 'moveTo', args: [x, y] }) },
    lineTo(x: number, y: number) { calls.push({ op: 'lineTo', args: [x, y] }) },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) { calls.push({ op: 'quadraticCurveTo', args: [cpx, cpy, x, y] }) },
    arc(x: number, y: number, r: number, start: number, end: number) { calls.push({ op: 'arc', args: [x, y, r, start, end] }) },
    fill() { calls.push({ op: 'fill', args: [this.fillStyle, this.shadowBlur, this.shadowOffsetY] }) },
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
