import assert from 'node:assert/strict'
import { FALLING_NOTE_STYLES } from '../src/modules/theme/themeTypes'
import {
  MATERIAL_REALISTIC,
  MATERIAL_REFLECTIVE,
  MATERIAL_SPRITE,
  SHAPE_ANGLED,
  SHAPE_GEM,
  computeUncroppedFallingNoteRect,
  computeUncroppedFreePlayNoteRect,
  hashNoteSeed,
  parseCssColorToSrgb,
  resolveNoteShaderProfile,
  resolveShaderNoteTint,
  shouldUseWebGLNoteStyle,
} from '../src/modules/render/notefall/noteLookProfiles'
import { drawStableFallingNoteSprite } from '../src/modules/render/fallingNoteSprites'

// 1. All 8 styles produce finite, valid shader profiles
for (const style of FALLING_NOTE_STYLES) {
  const p = resolveNoteShaderProfile(style, { style, cornerRadius: 5, glowIntensity: 0.7 }, '', 28)
  assert.equal(p.style, style)
  assert.ok(Number.isFinite(p.marginPx) && p.marginPx >= 2, `${style} marginPx invalid`)
  assert.ok(Number.isFinite(p.bevelW) && p.bevelW > 0, `${style} bevelW invalid`)
  assert.ok(Number.isFinite(p.patternTile) && p.patternTile > 0, `${style} patternTile invalid`)
  assert.ok(Number.isFinite(p.opacity) && p.opacity >= 0.25 && p.opacity <= 1, `${style} opacity invalid`)
}

// 2. Crystal profile uses cut-gem shape + crystal light + crystal normal + locked pattern
const crystal = resolveNoteShaderProfile('crystal', { style: 'crystal', cornerRadius: 5, glowIntensity: 0.8 }, '', 24)
assert.equal(crystal.material, MATERIAL_REFLECTIVE)
assert.equal(crystal.shape, SHAPE_GEM)
assert.equal(crystal.pattern, 'crystal')
assert.equal(crystal.bump, 'crystal')
assert.equal(crystal.patternLock, 1)
assert.ok(crystal.facetEdges > 0, 'crystal must enable baked facet edge lines')
assert.ok(crystal.glowStrength > 0, 'crystal must emit outer glow')

// 3. Other notable styles map to expected notefall materials/shapes
assert.equal(shouldUseWebGLNoteStyle(undefined), false)
assert.equal(shouldUseWebGLNoteStyle('classic'), false)
for (const style of FALLING_NOTE_STYLES) {
  assert.equal(shouldUseWebGLNoteStyle(style), style !== 'classic')
}
assert.equal(resolveNoteShaderProfile('marble', undefined, undefined, 24).material, MATERIAL_REALISTIC)
assert.equal(resolveNoteShaderProfile('outline', undefined, undefined, 24).shape, SHAPE_ANGLED)
assert.equal(resolveNoteShaderProfile('classic', undefined, undefined, 24).material, MATERIAL_SPRITE)
assert.equal(resolveNoteShaderProfile('neon', undefined, undefined, 24).material, MATERIAL_SPRITE)

// 4. Falling-note uncropped height is strictly invariant across the entire hit-line crossing
const windowUs = 3_250_000
const viewportH = 650
const startUs = 2_000_000
const endUs = 4_000_000 // 2s note
const expectedHeight = ((endUs - startUs) / windowUs) * viewportH
for (const currentUs of [0, 1_000_000, 2_000_000, 2_500_000, 3_500_000, 3_950_000]) {
  const rect = computeUncroppedFallingNoteRect(startUs, endUs, currentUs, windowUs, viewportH, 8)
  assert.ok(Math.abs(rect.height - expectedHeight) < 1e-6, `height drifted at currentUs=${currentUs}: ${rect.height} vs ${expectedHeight}`)
  assert.ok(Math.abs((rect.bottomY - rect.topY) - rect.height) < 1e-6)
}

// 5. FreePlay uncropped height is strictly invariant as time advances
const fpStart = 1_000_000
const fpEnd = 2_500_000
const rollH = 520
const fpExpected = ((fpEnd - fpStart) / windowUs) * rollH
for (const viewStart of [0, 500_000, 1_200_000, 2_000_000]) {
  const rect = computeUncroppedFreePlayNoteRect(fpStart, fpEnd, viewStart, windowUs, rollH, 8)
  assert.ok(Math.abs(rect.height - fpExpected) < 1e-6, `freeplay height drifted at viewStart=${viewStart}`)
}

// 6. hashNoteSeed determinism & range
const sA1 = hashNoteSeed('note-42')
const sA2 = hashNoteSeed('note-42')
const sB = hashNoteSeed('note-43')
assert.deepEqual(sA1, sA2)
assert.ok(sA1[0] >= 0 && sA1[0] < 1 && sA1[1] >= 0 && sA1[1] < 1)
assert.notDeepEqual(sA1, sB)

// 7. parseCssColorToSrgb formats
assert.deepEqual(parseCssColorToSrgb('#fff'), [1, 1, 1, 1])
const hex = parseCssColorToSrgb('#336699')
assert.ok(Math.abs(hex[0] - 0x33 / 255) < 1e-6)
assert.ok(Math.abs(hex[1] - 0x66 / 255) < 1e-6)
assert.ok(Math.abs(hex[2] - 0x99 / 255) < 1e-6)
assert.equal(hex[3], 1)
const rgba = parseCssColorToSrgb('rgba(128, 64, 255, 0.5)')
assert.ok(Math.abs(rgba[0] - 128 / 255) < 1e-6)
assert.ok(Math.abs(rgba[3] - 0.5) < 1e-6)

// 8. resolveShaderNoteTint darkens black keys relative to white keys
const wTint = resolveShaderNoteTint('#44aa88', false, undefined)
const bTint = resolveShaderNoteTint('#44aa88', true, undefined)
assert.ok(wTint[1] > bTint[1], 'white key tint should be brighter than black key tint')

// 9. fallingNoteSprites 2D cache key ignores patternOrigin (no per-frame cache thrash)
const origDoc = globalThis.document
const noopCtx = {
  globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, shadowColor: '', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
  save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {},
  fill() {}, stroke() {}, fillRect() {}, strokeRect() {}, clip() {}, drawImage() {},
  createLinearGradient: () => ({ addColorStop() {} }),
}
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: { createElement: () => ({ width: 0, height: 0, getContext: () => noopCtx }) },
})
try {
  let fallbackCalls = 0
  let drawImageCalls = 0
  const targetCtx = { ...noopCtx, drawImage: () => { drawImageCalls += 1 } } as unknown as CanvasRenderingContext2D
  // Frame 1: records size & runs fallback
  drawStableFallingNoteSprite(targetCtx, { color: '#44aa88', theme: { style: 'crystal' }, patternOrigin: { x: 10, y: 100 } }, 'cache-test', 10, 100, 30, 80, () => { fallbackCalls += 1 })
  // Frame 2: same size, different patternOrigin.y — MUST hit cache, NOT fallback
  drawStableFallingNoteSprite(targetCtx, { color: '#44aa88', theme: { style: 'crystal' }, patternOrigin: { x: 10, y: 120 } }, 'cache-test', 10, 120, 30, 80, () => { fallbackCalls += 1 })
  assert.equal(fallbackCalls, 1, 'stableSpriteCache must not thrash when patternOrigin moves')
  assert.equal(drawImageCalls, 1, 'second frame should blit cached sprite')
} finally {
  if (origDoc) Object.defineProperty(globalThis, 'document', { configurable: true, value: origDoc })
  else delete (globalThis as { document?: Document }).document
}
