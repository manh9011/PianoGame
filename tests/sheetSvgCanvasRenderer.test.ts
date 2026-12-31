import test from 'node:test'
import assert from 'node:assert/strict'
import {
  REPEAT_PREVIEW_GAP_CSS,
  buildTileSvgMarkup,
  computeElementBoundsVb,
  computeScrollBounds,
  computeScrollTarget,
  parseSvgPathBounds,
  parseSvgTranslateScale,
  parseVerovioSvg,
  selectMeasuresForTile,
  selectOverlaysForTile,
  SheetCanvasRenderer,
  type ParsedSheetSvg,
  type SheetGlyphDef,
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

test('buildTileSvgMarkup injects custom ink color overrides for dark/custom sheet themes', () => {
  const parsed = {
    svgId: 'vrv-svg',
    widthCss: 2000,
    heightCss: 400,
    vbX: 0,
    vbY: 0,
    vbW: 40000,
    vbH: 8000,
    unitToCss: 0.05,
    marginX: 0,
    marginY: 0,
    fontFamily: 'Leipzig',
    defsMarkup: '<defs/>',
    stylesMarkup: '<style/>',
    systemPrefixMarkup: '',
    glyphDefs: new Map(),
    staffLinesCss: [],
    firstHeaderEndCss: 90,
    headerColumns: [],
    measures: [{ index: 0, leftCss: 0, widthCss: 400, paintLeftVb: 0, paintRightVb: 8000, markup: '<g class="measure"/>' }],
    notes: new Map(),
  }

  const defaultTile = buildTileSvgMarkup(parsed, 0, 1024, 1024, 400)
  assert.match(defaultTile, /color="#111827"/)
  assert.doesNotMatch(defaultTile, /!important/)

  const darkTile = buildTileSvgMarkup(parsed, 0, 1024, 1024, 400, '#e5e7eb')
  assert.match(darkTile, /color="#e5e7eb"/)
  assert.match(darkTile, /fill: #e5e7eb !important/)
  assert.match(darkTile, /stroke: #e5e7eb !important/)
})

test('SheetCanvasRenderer.drawFrame snaps staff lines to integer device pixels across score body at 70% scale', () => {
  const parsed = makeParsedFixture()
  const renderer = new SheetCanvasRenderer(parsed)
  for (const dpr of [1, 2]) {
    const rects: Array<{ x: number; y: number; w: number; h: number; alpha: number }> = []
    const alphaStack: number[] = []
    const ctx = {
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      save() { alphaStack.push(this.globalAlpha) },
      restore() { this.globalAlpha = alphaStack.pop() ?? 1 },
      setTransform() {},
      clearRect(x: number, y: number, w: number, h: number) {
        rects.push({ x, y, w, h, alpha: this.globalAlpha })
      },
      beginPath() {},
      rect() {},
      clip() {},
      translate() {},
      scale() {},
      drawImage() {},
      fillRect(x: number, y: number, w: number, h: number) {
        rects.push({ x, y, w, h, alpha: this.globalAlpha })
      },
    } as unknown as CanvasRenderingContext2D

    renderer.drawFrame(ctx, {
      viewportW: 1200,
      viewportH: 300,
      dpr,
      scale: 0.7,
      scrollX: 0,
      scoreTopPx: 12.3,
      playheadCssX: 100,
      activeNoteIds: [],
      highlightMeasureIndex: null,
      bpmLabel: '',
      allowNewRasters: false,
    })

    assert.deepEqual(rects[0], { x: 0, y: 0, w: 1200, h: 300, alpha: 1 })
    assert.equal(rects.filter(r => r.w === 1200 && r.h === 300).length, 1)
    // Staff lines should remain crisp across score body.
    const staffRects = rects.filter(r => r.y > 0 && r.h <= 2 && r.w > 500)
    assert.equal(staffRects.length, 5, `expected 5 staff lines at dpr=${dpr}`)
    for (const r of staffRects) {
      assert.equal(Math.abs(r.y * dpr - Math.round(r.y * dpr)), 0, `staff line y must snap to device pixel at dpr=${dpr}`)
      assert.equal(Math.abs(r.h * dpr - Math.round(r.h * dpr)), 0, `staff line height must be integer device px at dpr=${dpr}`)
      assert.ok(r.alpha >= 0.72 && r.alpha <= 1)
    }
  }
  renderer.destroy()
})

test('SheetCanvasRenderer.drawFrame clips at repeat barline and draws spliced bridge and lookahead preview', () => {
  const parsed = makeParsedFixture()
  const renderer = new SheetCanvasRenderer(parsed)
  const clipRects: Array<{ x: number; y: number; w: number; h: number }> = []
  const rects: Array<{ x: number; y: number; w: number; h: number; alpha: number }> = []
  const texts: Array<{ text: string; x: number; y: number }> = []
  const alphaStack: number[] = []
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() { alphaStack.push(this.globalAlpha) },
    restore() { this.globalAlpha = alphaStack.pop() ?? 1 },
    setTransform() {},
    clearRect() {},
    beginPath() {},
    rect(x: number, y: number, w: number, h: number) { clipRects.push({ x, y, w, h }) },
    clip() {},
    translate() {},
    scale() {},
    drawImage() {},
    setLineDash() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillText(text: string, x: number, y: number) { texts.push({ text, x, y }) },
    fillRect(x: number, y: number, w: number, h: number) {
      rects.push({ x, y, w, h, alpha: this.globalAlpha })
    },
  } as unknown as CanvasRenderingContext2D

  renderer.drawFrame(ctx, {
    viewportW: 1200,
    viewportH: 300,
    dpr: 1,
    scale: 1,
    scrollX: 0,
    scoreTopPx: 0,
    playheadCssX: 100,
    activeNoteIds: [],
    highlightMeasureIndex: null,
    bpmLabel: '',
    allowNewRasters: false,
    repeatPreview: {
      loopEndCss: 850,
      loopStartCss: 90,
    },
  })

  // Main body clipped exactly at loopEndPx (850)
  assert.ok(clipRects.some(c => c.x === 90 && c.w === 760))
  // Preview clipped starting at loopEndPx + REPEAT_PREVIEW_GAP_CSS
  const previewStartPx = 850 + REPEAT_PREVIEW_GAP_CSS
  assert.ok(clipRects.some(c => c.x === previewStartPx && c.w === 1200 - previewStartPx))
  // Repeat badge rendered inside bridge gap
  assert.ok(texts.some(t => t.text === '↻' && t.x > 850 && t.x < previewStartPx))
  // Bridge staff lines and preview staff lines both rendered (5 each)
  const bridgeLines = rects.filter(r => r.x === 850 && r.w === REPEAT_PREVIEW_GAP_CSS && r.h <= 2)
  assert.equal(bridgeLines.length, 5)
  const previewLines = rects.filter(r => r.x === previewStartPx && r.w > 200 && r.h <= 2)
  assert.equal(previewLines.length, 5)

  renderer.destroy()
})

test('selectOverlaysForTile and buildTileSvgMarkup emit volta and cross-tile system overlays after measures', () => {
  const parsed: ParsedSheetSvg = {
    ...makeParsedFixture(),
    systemOverlays: [
      {
        paintLeftVb: 26000, // 1300px
        paintRightVb: 34000, // 1700px
        markup: '<g class="ending systemMilestone" id="end1"><g class="voltaBracket"/></g>',
      },
      {
        paintLeftVb: 18000, // 900px
        paintRightVb: 24000, // 1200px
        markup: '<g class="ending systemMilestone" id="end-cross"><g class="voltaBracket"/></g>',
      },
      {
        paintLeftVb: -Infinity,
        paintRightVb: Infinity,
        markup: '<g class="dir" id="unbounded"/>',
      },
    ],
  }

  const tile0Overlays = selectOverlaysForTile(parsed, 0, 1024)
  assert.equal(tile0Overlays.length, 2)
  assert.ok(tile0Overlays.some(o => o.markup.includes('id="end-cross"')))
  assert.ok(tile0Overlays.some(o => o.markup.includes('id="unbounded"')))
  assert.ok(!tile0Overlays.some(o => o.markup.includes('id="end1"')))

  const tile1Overlays = selectOverlaysForTile(parsed, 1024, 2000)
  assert.equal(tile1Overlays.length, 3)

  const tile0Svg = buildTileSvgMarkup(parsed, 0, 1024, 1024, 400)
  assert.match(tile0Svg, /class="grpSym"/)
  assert.match(tile0Svg, /id="end-cross"/)
  assert.match(tile0Svg, /id="unbounded"/)
  assert.doesNotMatch(tile0Svg, /id="end1"/)

  const tile1Svg = buildTileSvgMarkup(parsed, 1024, 976, 976, 400)
  assert.doesNotMatch(tile1Svg, /class="grpSym"/)
  assert.match(tile1Svg, /id="end1"/)
  assert.match(tile1Svg, /id="end-cross"/)
  assert.match(tile1Svg, /id="unbounded"/)
  // Overlay markup must appear after measures so brackets paint on top
  const lastMeasurePos = tile1Svg.lastIndexOf('<g class="measure"')
  const overlayPos = tile1Svg.indexOf('id="end1"')
  assert.ok(lastMeasurePos >= 0 && overlayPos > lastMeasurePos)
})

function makeMockElement(
  tag: string,
  attrs: Record<string, string> = {},
  children: MockElement[] = [],
  textContent = '',
): MockElement {
  return new MockElement(tag, attrs, children, textContent)
}

class MockElement {
  readonly tagName: string
  readonly localName: string
  readonly attrs: Record<string, string>
  readonly children: MockElement[]
  readonly textContent: string
  readonly classList: { contains: (c: string) => boolean }

  constructor(tag: string, attrs: Record<string, string> = {}, children: MockElement[] = [], textContent = '') {
    this.tagName = tag
    this.localName = tag
    this.attrs = attrs
    this.children = children
    this.textContent = textContent
    const classes = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean))
    this.classList = { contains: (c: string) => classes.has(c) }
  }

  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null
  }

  getAttributeNS(_ns: string, name: string): string | null {
    return this.getAttribute(name)
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = value
  }

  removeAttribute(name: string): void {
    delete this.attrs[name]
  }

  remove(): void {}

  closest(_sel: string): MockElement | null {
    return null
  }

  matches(selector: string): boolean {
    const parts = selector.split(',').map(s => s.trim()).filter(Boolean)
    return parts.some(part => {
      if (part.startsWith('.')) return this.classList.contains(part.slice(1))
      const tagMatch = /^([a-zA-Z0-9_-]+)(?:\.([a-zA-Z0-9_-]+))?(\[id\])?$/.exec(part)
      if (!tagMatch) return false
      if (tagMatch[1].toLowerCase() !== this.localName.toLowerCase()) return false
      if (tagMatch[2] && !this.classList.contains(tagMatch[2])) return false
      if (tagMatch[3] && !this.getAttribute('id')) return false
      return true
    })
  }

  querySelectorAll(selector: string): MockElement[] {
    const out: MockElement[] = []
    const walk = (node: MockElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  serialize(): string {
    const attrStr = Object.entries(this.attrs).map(([k, v]) => ` ${k}="${v}"`).join('')
    if (!this.children.length && !this.textContent) return `<${this.tagName}${attrStr}/>`
    return `<${this.tagName}${attrStr}>${this.textContent}${this.children.map(c => c.serialize()).join('')}</${this.tagName}>`
  }
}

test('computeElementBoundsVb handles volta brackets, shapes, nested transforms, and use glyphs without double transform', () => {
  const glyphDefs = new Map<string, SheetGlyphDef>([
    ['E0A4', { id: 'E0A4', d: 'M0 -100 L200 100', flipY: false, bounds: { minX: 0, maxX: 200, minY: -100, maxY: 100 } }],
  ])

  const ending = makeMockElement('g', { class: 'ending systemMilestone' }, [
    makeMockElement('g', { class: 'voltaBracket' }, [
      makeMockElement('text', { x: '50200', y: '2100' }, [], '1'),
      makeMockElement('path', { d: 'M50000 1800 L58000 1800' }),
    ]),
  ])
  assert.deepEqual(computeElementBoundsVb(ending, glyphDefs), {
    minX: 50000,
    maxX: 58000,
    minY: 1800,
    maxY: 2100,
  })

  const shapes = makeMockElement('g', { transform: 'translate(100, 50) scale(2, 2)' }, [
    makeMockElement('line', { x1: '0', y1: '10', x2: '20', y2: '30' }),
    makeMockElement('rect', { x: '30', y: '0', width: '10', height: '20' }),
    makeMockElement('polygon', { points: '5,5 50,15 25,40' }),
    // <use> transform should be applied once (in local coords), then parent transform applied once
    makeMockElement('use', { href: '#E0A4', transform: 'translate(10, 0) scale(0.5, 0.5)' }),
  ])
  const b = computeElementBoundsVb(shapes, glyphDefs)
  assert.ok(b)
  // x range in local coords: min(0, 5, 10) = 0; max(20, 40, 50, 10+200*0.5=110) = 110
  // after parent translate(100, 50) scale(2, 2): minX = 100, maxX = 320
  assert.equal(b.minX, 100)
  assert.equal(b.maxX, 320)
  // y range in local coords: min(10, 0, 5, -50) = -50; max(30, 20, 40, 50) = 50
  // after parent translate(100, 50) scale(2, 2): minY = -50, maxY = 150
  assert.equal(b.minY, -50)
  assert.equal(b.maxY, 150)
})

test('parseVerovioSvg preserves populated ending systemMilestone overlays, skips empty milestones, and keeps grpSym as prefix', () => {
  const grpSym = makeMockElement('g', { class: 'grpSym' }, [
    makeMockElement('path', { d: 'M0 1000 L0 3000' }),
  ])
  const emptyMilestone = makeMockElement('g', { class: 'section systemMilestone', id: 'sec-empty' })
  const emptyMilestoneEnd = makeMockElement('g', { class: 'systemMilestoneEnd', id: 'sec-end' })
  const staffPath = makeMockElement('path', { d: 'M0 1000 L8000 1000' })
  const measure0 = makeMockElement('g', { class: 'measure', id: 'm0' }, [
    makeMockElement('g', { class: 'staff' }, [staffPath]),
  ])
  const endingOverlay = makeMockElement('g', { class: 'ending systemMilestone', id: 'ending-1' }, [
    makeMockElement('g', { class: 'voltaBracket' }, [
      makeMockElement('text', { x: '50200', y: '800' }, [], '1'),
      makeMockElement('path', { d: 'M50000 600 L58000 600' }),
    ]),
  ])
  const systemEl = makeMockElement('g', { class: 'system' }, [
    grpSym,
    emptyMilestone,
    measure0,
    emptyMilestoneEnd,
    endingOverlay,
  ])
  const pageMargin = makeMockElement('g', { class: 'page-margin', transform: 'translate(1000, 300)' }, [systemEl])
  const defSvg = makeMockElement('svg', { class: 'definition-scale', viewBox: '0 0 80000 8000' }, [pageMargin])
  const outerSvg = makeMockElement('svg', { id: 'vrv', width: '4000px', height: '400px' }, [
    makeMockElement('defs'),
    defSvg,
  ])

  const prevDomParser = (globalThis as Record<string, unknown>).DOMParser
  const prevXmlSerializer = (globalThis as Record<string, unknown>).XMLSerializer
  ;(globalThis as Record<string, unknown>).DOMParser = class {
    parseFromString() {
      return { documentElement: outerSvg }
    }
  }
  ;(globalThis as Record<string, unknown>).XMLSerializer = class {
    serializeToString(node: MockElement) {
      return node.serialize()
    }
  }

  try {
    const parsed = parseVerovioSvg('<svg/>')
    assert.ok(parsed)
    assert.match(parsed.systemPrefixMarkup, /class="grpSym"/)
    assert.doesNotMatch(parsed.systemPrefixMarkup, /ending-1/)
    assert.doesNotMatch(parsed.systemPrefixMarkup, /sec-empty/)
    assert.equal(parsed.systemOverlays?.length, 1)
    assert.equal(parsed.systemOverlays?.[0].paintLeftVb, 1000 + 50000 - 120)
    assert.equal(parsed.systemOverlays?.[0].paintRightVb, 1000 + 58000 + 240)
    assert.match(parsed.systemOverlays?.[0].markup ?? '', /class="ending systemMilestone"/)
    assert.match(parsed.systemOverlays?.[0].markup ?? '', /class="voltaBracket"/)
  } finally {
    if (prevDomParser === undefined) delete (globalThis as Record<string, unknown>).DOMParser
    else (globalThis as Record<string, unknown>).DOMParser = prevDomParser
    if (prevXmlSerializer === undefined) delete (globalThis as Record<string, unknown>).XMLSerializer
    else (globalThis as Record<string, unknown>).XMLSerializer = prevXmlSerializer
  }
})
