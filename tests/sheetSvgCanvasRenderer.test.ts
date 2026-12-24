import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildTileSvgMarkup,
  computeScrollBounds,
  computeScrollTarget,
  parseSvgPathBounds,
  parseSvgTranslateScale,
  selectMeasuresForTile,
  type ParsedSheetSvg,
} from '../src/modules/sheet/sheetSvgCanvasRenderer'

test('parseSvgPathBounds tracks absolute and relative commands accurately', () => {
  const staff = parseSvgPathBounds('M0 3357 L7109 3357')
  assert.deepEqual(staff, { minX: 0, maxX: 7109, minY: 3357, maxY: 3357 })

  const rel = parseSvgPathBounds('m 10 20 l 30 -5 h 15 v 40 c 5 5 10 15 20 0 z')
  assert.ok(rel)
  assert.equal(rel.minX, 10)
  assert.equal(rel.maxX, 75)
  assert.equal(rel.minY, 15)
  assert.equal(rel.maxY, 70)

  assert.equal(parseSvgPathBounds(''), null)
  assert.equal(parseSvgPathBounds('   '), null)
})

test('parseSvgTranslateScale parses translate and optional uniform/xy scale', () => {
  assert.deepEqual(parseSvgTranslateScale('translate(1000, 300)'), {
    x: 1000,
    y: 300,
    scaleX: 1,
    scaleY: 1,
  })
  assert.deepEqual(parseSvgTranslateScale('translate(5456, 2907) scale(0.72, 0.72)'), {
    x: 5456,
    y: 2907,
    scaleX: 0.72,
    scaleY: 0.72,
  })
  assert.deepEqual(parseSvgTranslateScale('translate(120) scale(0.5)'), {
    x: 120,
    y: 0,
    scaleX: 0.5,
    scaleY: 0.5,
  })
  assert.deepEqual(parseSvgTranslateScale(null), {
    x: 0,
    y: 0,
    scaleX: 1,
    scaleY: 1,
  })
})

function makeParsedFixture(): ParsedSheetSvg {
  return {
    svgId: 'v1abc',
    widthCss: 2000,
    heightCss: 400,
    vbX: 0,
    vbY: 0,
    vbW: 40000,
    vbH: 8000,
    unitToCss: 0.05, // 1 CSS px = 20 vb units
    marginX: 1000,
    marginY: 300,
    fontFamily: 'Times, Tinos, serif',
    defsMarkup: '<defs><path id="E0A4" d="M0 0 L100 100"/></defs>',
    stylesMarkup: '<style>.tempo{font-weight:bold;}</style><style>@font-face{font-family:Leipzig;}</style>',
    systemPrefixMarkup: '<g class="grpSym"><path d="M0 0 L0 100"/></g>',
    glyphDefs: new Map(),
    staffLinesCss: [100, 110, 120, 130, 140],
    firstHeaderEndCss: 90,
    headerColumns: [],
    measures: [
      // Long pedal spanner starting in m0 extends into tile 1 (up to vb 30000 = 1500px)
      { index: 0, leftCss: 50, widthCss: 400, paintLeftVb: 800, paintRightVb: 30000, markup: '<g class="measure" data-m="0"/>' },
      { index: 1, leftCss: 450, widthCss: 400, paintLeftVb: 8800, paintRightVb: 17200, markup: '<g class="measure" data-m="1"/>' },
      { index: 2, leftCss: 1400, widthCss: 400, paintLeftVb: 27800, paintRightVb: 36200, markup: '<g class="measure" data-m="2"/>' },
    ],
    notes: new Map(),
  }
}

test('selectMeasuresForTile includes normal overlaps and multi-bar spanners', () => {
  const parsed = makeParsedFixture()
  const tile1 = selectMeasuresForTile(parsed, 1024, 2000)
  // Measure 0 MUST be included because its pedal extends to vb 30000 (1500px)
  assert.deepEqual(tile1.map(m => m.index), [0, 2])
})

test('buildTileSvgMarkup includes defs, all style tags, font-face, prefix only on tile 0, and valid viewBox', () => {
  const parsed = makeParsedFixture()
  const tile0 = buildTileSvgMarkup(parsed, 0, 1024, 1024, 400)
  assert.match(tile0, /^<svg id="v1abc" /)
  assert.match(tile0, /<defs>/)
  assert.match(tile0, /@font-face/)
  assert.match(tile0, /class="grpSym"/)
  assert.match(tile0, /viewBox="0\.00 0\.00 20480\.00 8000\.00"/)

  const tile1 = buildTileSvgMarkup(parsed, 1024, 976, 976, 400)
  assert.match(tile1, /^<svg id="v1abc" /)
  assert.match(tile1, /<defs>/)
  assert.match(tile1, /@font-face/)
  assert.doesNotMatch(tile1, /class="grpSym"/)
  assert.match(tile1, /data-m="0"/) // long pedal spanner carried into tile 1
  assert.match(tile1, /data-m="2"/)
  assert.match(tile1, /viewBox="20480\.00 0\.00 19520\.00 8000\.00"/)
})

test('computeScrollTarget handles centered and non-centered modes with clamps', () => {
  const base = {
    viewportWidth: 1000,
    scoreWidthCss: 5000,
    firstHeaderEndCss: 90,
    headerWidthCss: 110,
    scale: 1,
  }
  const centeredBounds = computeScrollBounds({ ...base, centered: true })
  assert.equal(centeredBounds.minScrollX, -410)
  assert.equal(centeredBounds.maxScrollX, 4500)
  assert.equal(computeScrollTarget({ ...base, centered: true, playheadCssX: 0 }), -410)
  assert.equal(computeScrollTarget({ ...base, centered: true, playheadCssX: 2000 }), 1500)
  assert.equal(computeScrollTarget({ ...base, centered: true, playheadCssX: 9999 }), 4500)

  const leftBounds = computeScrollBounds({ ...base, centered: false })
  assert.equal(leftBounds.minScrollX, -20)
  assert.equal(leftBounds.maxScrollX, 4000)
  assert.equal(computeScrollTarget({ ...base, centered: false, playheadCssX: 0 }), -20)
  assert.equal(computeScrollTarget({ ...base, centered: false, playheadCssX: 2000 }), 1650)
  assert.equal(computeScrollTarget({ ...base, centered: false, playheadCssX: 9999 }), 4000)
})
