import assert from 'node:assert/strict'
import { drawPatternOverlay, getSurfacePatternCanvas } from '../src/modules/render/surfacePatterns'

const originalDocument = globalThis.document
const tileContext = {
  globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1,
  clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, fill() {},
}
const tile = { width: 0, height: 0, getContext() { return tileContext } }
Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => tile } })

try {
  assert.equal(getSurfacePatternCanvas('diamonds', '#ffffff'), tile)
  assert.equal(tile.width, 64)
  assert.equal(tile.height, 64)
  const transforms: Array<{ e: number; f: number } | undefined> = []
  const fills: Array<[number, number, number, number]> = []
  const context = {
    globalAlpha: 1,
    fillStyle: '',
    createPattern(image: CanvasImageSource) {
      assert.equal(image, tile)
      return { setTransform: (m?: DOMMatrix2DInit) => transforms.push(m && { e: m.e ?? 0, f: m.f ?? 0 }) } as CanvasPattern
    },
    save() {}, restore() {},
    fillRect(x: number, y: number, w: number, h: number) { fills.push([x, y, w, h]) },
  }
  drawPatternOverlay(context as unknown as CanvasRenderingContext2D, 'diamonds', '#ffffff', 0.7, 12, 20, 30, 80, 12, 0)
  drawPatternOverlay(context as unknown as CanvasRenderingContext2D, 'diamonds', '#ffffff', 0.7, 12, 70, 30, 12, 12, 0)
  assert.deepEqual(transforms, [{ e: 12, f: 0 }, { e: 12, f: 0 }])
  assert.deepEqual(fills, [[12, 20, 30, 80], [12, 70, 30, 12]])
} finally {
  if (originalDocument) Object.defineProperty(globalThis, 'document', { configurable: true, value: originalDocument })
  else delete (globalThis as { document?: Document }).document
}
