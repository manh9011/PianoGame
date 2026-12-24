export interface SvgBounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

export interface SvgTranslateScale {
  x: number
  y: number
  scaleX: number
  scaleY: number
}

export interface SheetGlyphDef {
  id: string
  d: string
  flipY: boolean
  bounds: SvgBounds | null
}

export type SheetDrawOp =
  | {
    kind: 'use'
    glyphId: string
    x: number
    y: number
    scaleX: number
    scaleY: number
  }
  | {
    kind: 'path'
    d: string
    strokeWidth: number
    fill: string | null
    stroke: string | null
  }

export interface SheetHeaderSymbol {
  xCss: number
  minXCss: number
  widthCss: number
  glyphSignature: string
  ops: SheetDrawOp[]
}

export interface IndexedSheetMeasure {
  index: number
  leftCss: number
  widthCss: number
  paintLeftVb: number
  paintRightVb: number
  markup: string
}

export interface IndexedSheetNote {
  id: string
  measureIndex: number
  leftCss: number
  rightCss: number
  drawOps: SheetDrawOp[]
}

export interface ParsedSheetSvg {
  svgId: string
  widthCss: number
  heightCss: number
  vbX: number
  vbY: number
  vbW: number
  vbH: number
  unitToCss: number
  marginX: number
  marginY: number
  fontFamily: string
  defsMarkup: string
  stylesMarkup: string
  systemPrefixMarkup: string
  glyphDefs: Map<string, SheetGlyphDef>
  staffLinesCss: number[]
  firstHeaderEndCss: number
  headerColumns: SheetHeaderSymbol[][][]
  measures: IndexedSheetMeasure[]
  notes: Map<string, IndexedSheetNote>
}

export interface SheetHeaderState {
  headerWidthCss: number
  fromXCss: number
  untilXCss: number
  symbols: Array<{ symbol: SheetHeaderSymbol; leftCss: number }>
}

export interface SheetDrawFrameState {
  viewportW: number
  viewportH: number
  dpr: number
  scale: number
  scrollX: number
  scoreTopPx: number
  playheadCssX: number
  activeNoteIds: Iterable<string>
  highlightMeasureIndex: number | null
  bpmLabel: string
  allowNewRasters?: boolean
}

export const TILE_SCORE_WIDTH_CSS = 1024
const MAX_TILES = 16
const MAX_CONCURRENT_RASTERS = 4
const TILE_PAD_CSS = 120
const DEFAULT_MEASURE_VB_PAD = 200
const SPANNER_SELECTOR = '.pedal, .slur, .tie, .hairpin, .octave, .dir, .harm, .tempo, .dynam, .fing'

const PATH_TOKEN_RE = /[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g
const TRANSLATE_RE = /translate\(\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(?:[\s,]+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?))?\s*\)/
const SCALE_RE = /scale\(\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(?:[\s,]+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?))?\s*\)/

function includePoint(bounds: SvgBounds, x: number, y: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  if (x < bounds.minX) bounds.minX = x
  if (x > bounds.maxX) bounds.maxX = x
  if (y < bounds.minY) bounds.minY = y
  if (y > bounds.maxY) bounds.maxY = y
}

function mergeBounds(target: SvgBounds, other: SvgBounds | null): void {
  if (!other) return
  includePoint(target, other.minX, other.minY)
  includePoint(target, other.maxX, other.maxY)
}

export function parseSvgPathBounds(d: string): SvgBounds | null {
  if (!d) return null
  const tokens = d.match(PATH_TOKEN_RE)
  if (!tokens || !tokens.length) return null

  const bounds: SvgBounds = {
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
  }

  let i = 0
  let cmd = ''
  let curX = 0
  let curY = 0
  let subX = 0
  let subY = 0

  const isCommand = (tok: string) => tok.length === 1 && ((tok >= 'A' && tok <= 'Z') || (tok >= 'a' && tok <= 'z'))
  const nextNum = (): number => {
    const val = Number(tokens[i++])
    return Number.isFinite(val) ? val : 0
  }

  while (i < tokens.length) {
    if (isCommand(tokens[i])) {
      cmd = tokens[i++]
    } else if (!cmd) {
      i++
      continue
    }

    switch (cmd) {
      case 'M': {
        curX = nextNum()
        curY = nextNum()
        subX = curX
        subY = curY
        includePoint(bounds, curX, curY)
        cmd = 'L'
        break
      }
      case 'm': {
        curX += nextNum()
        curY += nextNum()
        subX = curX
        subY = curY
        includePoint(bounds, curX, curY)
        cmd = 'l'
        break
      }
      case 'L': {
        curX = nextNum()
        curY = nextNum()
        includePoint(bounds, curX, curY)
        break
      }
      case 'l': {
        curX += nextNum()
        curY += nextNum()
        includePoint(bounds, curX, curY)
        break
      }
      case 'H': {
        curX = nextNum()
        includePoint(bounds, curX, curY)
        break
      }
      case 'h': {
        curX += nextNum()
        includePoint(bounds, curX, curY)
        break
      }
      case 'V': {
        curY = nextNum()
        includePoint(bounds, curX, curY)
        break
      }
      case 'v': {
        curY += nextNum()
        includePoint(bounds, curX, curY)
        break
      }
      case 'C': {
        const x1 = nextNum(), y1 = nextNum()
        const x2 = nextNum(), y2 = nextNum()
        curX = nextNum(); curY = nextNum()
        includePoint(bounds, x1, y1)
        includePoint(bounds, x2, y2)
        includePoint(bounds, curX, curY)
        break
      }
      case 'c': {
        const x1 = curX + nextNum(), y1 = curY + nextNum()
        const x2 = curX + nextNum(), y2 = curY + nextNum()
        curX += nextNum(); curY += nextNum()
        includePoint(bounds, x1, y1)
        includePoint(bounds, x2, y2)
        includePoint(bounds, curX, curY)
        break
      }
      case 'S':
      case 'Q': {
        const x1 = nextNum(), y1 = nextNum()
        curX = nextNum(); curY = nextNum()
        includePoint(bounds, x1, y1)
        includePoint(bounds, curX, curY)
        break
      }
      case 's':
      case 'q': {
        const x1 = curX + nextNum(), y1 = curY + nextNum()
        curX += nextNum(); curY += nextNum()
        includePoint(bounds, x1, y1)
        includePoint(bounds, curX, curY)
        break
      }
      case 'T': {
        curX = nextNum()
        curY = nextNum()
        includePoint(bounds, curX, curY)
        break
      }
      case 't': {
        curX += nextNum()
        curY += nextNum()
        includePoint(bounds, curX, curY)
        break
      }
      case 'A': {
        const rx = Math.abs(nextNum()), ry = Math.abs(nextNum())
        i += 3 // xAxisRotation, largeArcFlag, sweepFlag
        const endX = nextNum(), endY = nextNum()
        includePoint(bounds, endX, endY)
        includePoint(bounds, (curX + endX) / 2 - rx * 0.25, (curY + endY) / 2 - ry * 0.25)
        includePoint(bounds, (curX + endX) / 2 + rx * 0.25, (curY + endY) / 2 + ry * 0.25)
        curX = endX
        curY = endY
        break
      }
      case 'a': {
        const rx = Math.abs(nextNum()), ry = Math.abs(nextNum())
        i += 3
        const endX = curX + nextNum(), endY = curY + nextNum()
        includePoint(bounds, endX, endY)
        includePoint(bounds, (curX + endX) / 2 - rx * 0.25, (curY + endY) / 2 - ry * 0.25)
        includePoint(bounds, (curX + endX) / 2 + rx * 0.25, (curY + endY) / 2 + ry * 0.25)
        curX = endX
        curY = endY
        break
      }
      case 'Z':
      case 'z': {
        curX = subX
        curY = subY
        cmd = ''
        break
      }
      default: {
        i++
        break
      }
    }
  }

  if (!Number.isFinite(bounds.minX)) return null
  return bounds
}

export function parseSvgTranslateScale(transform: string | null | undefined): SvgTranslateScale {
  if (!transform) return { x: 0, y: 0, scaleX: 1, scaleY: 1 }
  let x = 0
  let y = 0
  let scaleX = 1
  let scaleY = 1
  const tMatch = TRANSLATE_RE.exec(transform)
  if (tMatch) {
    x = Number(tMatch[1]) || 0
    y = tMatch[2] !== undefined ? Number(tMatch[2]) || 0 : 0
  }
  const sMatch = SCALE_RE.exec(transform)
  if (sMatch) {
    scaleX = Number(sMatch[1])
    if (!Number.isFinite(scaleX) || scaleX === 0) scaleX = 1
    scaleY = sMatch[2] !== undefined ? Number(sMatch[2]) : scaleX
    if (!Number.isFinite(scaleY) || scaleY === 0) scaleY = scaleX
  }
  return { x, y, scaleX, scaleY }
}

function getUseHref(el: Element): string {
  return (
    el.getAttribute('xlink:href')
    || el.getAttribute('href')
    || el.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
    || ''
  )
}

function computeUseBoundsVb(op: Extract<SheetDrawOp, { kind: 'use' }>, glyphDefs: Map<string, SheetGlyphDef>): SvgBounds | null {
  const glyph = glyphDefs.get(op.glyphId)
  if (!glyph?.bounds) return null
  const b = glyph.bounds
  const minX = op.x + b.minX * op.scaleX
  const maxX = op.x + b.maxX * op.scaleX
  const rawY1 = glyph.flipY ? -b.maxY : b.minY
  const rawY2 = glyph.flipY ? -b.minY : b.maxY
  const minY = op.y + Math.min(rawY1, rawY2) * op.scaleY
  const maxY = op.y + Math.max(rawY1, rawY2) * op.scaleY
  return { minX, maxX, minY, maxY }
}

function collectDrawOps(root: Element): SheetDrawOp[] {
  const ops: SheetDrawOp[] = []
  const elements = root.querySelectorAll('use, path')
  for (const el of elements) {
    const tag = el.localName || el.tagName.toLowerCase()
    if (tag === 'use') {
      const href = getUseHref(el)
      if (!href.startsWith('#')) continue
      const glyphId = href.slice(1)
      const ts = parseSvgTranslateScale(el.getAttribute('transform'))
      ops.push({ kind: 'use', glyphId, x: ts.x, y: ts.y, scaleX: ts.scaleX, scaleY: ts.scaleY })
    } else if (tag === 'path') {
      const d = el.getAttribute('d') ?? ''
      if (!d) continue
      const sw = Number(el.getAttribute('stroke-width') ?? 0)
      const fill = el.getAttribute('fill')
      const stroke = el.getAttribute('stroke')
      ops.push({ kind: 'path', d, strokeWidth: Number.isFinite(sw) ? sw : 0, fill, stroke })
    }
  }
  return ops
}

function computeOpsBoundsVb(ops: SheetDrawOp[], glyphDefs: Map<string, SheetGlyphDef>): SvgBounds | null {
  const acc: SvgBounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity }
  for (const op of ops) {
    if (op.kind === 'use') {
      const b = computeUseBoundsVb(op, glyphDefs)
      if (b) mergeBounds(acc, b)
      else includePoint(acc, op.x, op.y)
    } else {
      mergeBounds(acc, parseSvgPathBounds(op.d))
    }
  }
  return Number.isFinite(acc.minX) ? acc : null
}

function parsePixelSize(raw: string | null, fallback: number): number {
  if (!raw) return fallback
  const n = parseFloat(raw)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function computeElementMinXVb(root: Element, glyphDefs: Map<string, SheetGlyphDef>): number {
  let minX = Infinity
  for (const el of root.querySelectorAll('use, path, text')) {
    const tag = el.localName || el.tagName.toLowerCase()
    if (tag === 'use') {
      const href = getUseHref(el)
      const ts = parseSvgTranslateScale(el.getAttribute('transform'))
      const b = href.startsWith('#')
        ? computeUseBoundsVb({ kind: 'use', glyphId: href.slice(1), x: ts.x, y: ts.y, scaleX: ts.scaleX, scaleY: ts.scaleY }, glyphDefs)
        : null
      const x = b ? b.minX : ts.x
      if (x < minX) minX = x
    } else if (tag === 'path') {
      const b = parseSvgPathBounds(el.getAttribute('d') ?? '')
      if (b && b.minX < minX) minX = b.minX
    } else if (tag === 'text') {
      const x = parseFloat(el.getAttribute('x') ?? '')
      if (Number.isFinite(x) && x < minX) minX = x
    }
  }
  return minX
}

function directChildrenByClass(parent: Element, className: string): Element[] {
  const result: Element[] = []
  for (const child of parent.children) {
    if (child.classList.contains(className)) result.push(child)
  }
  return result
}

function hasAnyClass(el: Element, classes: readonly string[]): boolean {
  for (const c of classes) {
    if (el.classList.contains(c)) return true
  }
  return false
}

export function parseVerovioSvg(
  svgMarkup: string,
  options: { withNoteLabels?: boolean } = {},
): ParsedSheetSvg | null {
  if (!svgMarkup || typeof DOMParser === 'undefined') return null
  const parser = new DOMParser()
  const doc = parser.parseFromString(svgMarkup, 'image/svg+xml')
  const outerSvg = doc.documentElement
  if (!outerSvg || outerSvg.tagName.toLowerCase() !== 'svg') return null
  const svgId = outerSvg.getAttribute('id') ?? ''

  const defSvg = outerSvg.querySelector('svg.definition-scale')
  if (!defSvg) return null

  const viewBoxRaw = (defSvg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  if (viewBoxRaw.length !== 4 || !viewBoxRaw.every(Number.isFinite)) return null
  const [vbX, vbY, vbW, vbH] = viewBoxRaw
  if (vbW <= 0 || vbH <= 0) return null

  const widthCss = parsePixelSize(outerSvg.getAttribute('width'), vbW)
  const heightCss = parsePixelSize(outerSvg.getAttribute('height'), vbH)
  const unitToCss = widthCss / vbW
  const fontFamily = defSvg.getAttribute('font-family') ?? 'Times, Tinos, serif'

  const pageMarginEl = defSvg.querySelector('g.page-margin')
  const marginTs = parseSvgTranslateScale(pageMarginEl?.getAttribute('transform'))
  const marginX = marginTs.x
  const marginY = marginTs.y

  const serializer = new XMLSerializer()

  // Extract <defs> markup and glyph bounds
  const defsEl = outerSvg.querySelector('defs')
  const defsMarkup = defsEl ? serializer.serializeToString(defsEl) : ''
  const glyphDefs = new Map<string, SheetGlyphDef>()
  if (defsEl) {
    for (const pathEl of defsEl.querySelectorAll('path[id]')) {
      const id = pathEl.getAttribute('id')
      const d = pathEl.getAttribute('d') ?? ''
      if (!id || !d) continue
      const flipY = /scale\(\s*1\s*,\s*-1\s*\)/.test(pathEl.getAttribute('transform') ?? '')
      glyphDefs.set(id, { id, d, flipY, bounds: parseSvgPathBounds(d) })
    }
  }

  // Extract ALL <style> tags (opening rules + trailing @font-face woff2)
  const styleParts: string[] = []
  for (const child of outerSvg.children) {
    if ((child.localName || child.tagName).toLowerCase() === 'style') {
      styleParts.push(serializer.serializeToString(child))
    }
  }
  if (options.withNoteLabels) {
    styleParts.push(
      `<style type="text/css">.fing text{font-style:normal;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-weight:600;fill:#1e293b;}</style>`,
    )
  }
  const stylesMarkup = styleParts.join('')

  // Extract system prefix (brace + left barline) from first <g class="system">
  const systemEl = defSvg.querySelector('g.system')
  const prefixParts: string[] = []
  if (systemEl) {
    for (const child of systemEl.children) {
      if (hasAnyClass(child, ['measure', 'section', 'pageMilestone', 'systemMilestone', 'systemMilestoneEnd', 'pageMilestoneEnd'])) {
        continue
      }
      prefixParts.push(serializer.serializeToString(child))
    }
  }
  const systemPrefixMarkup = prefixParts.join('')

  const measureEls = Array.from(defSvg.querySelectorAll('g.measure'))
  if (!measureEls.length) return null

  // Extract staff lines from measure 0
  const staffLinesCss: number[] = []
  for (const staffEl of directChildrenByClass(measureEls[0], 'staff')) {
    for (const child of staffEl.children) {
      if ((child.localName || child.tagName).toLowerCase() !== 'path') continue
      const b = parseSvgPathBounds(child.getAttribute('d') ?? '')
      if (b) staffLinesCss.push((marginY + b.minY) * unitToCss)
    }
  }

  // Index sticky header columns (clef, keySig, meterSig) across all measures
  let firstHeaderEndVb = 0
  const headerColumns: SheetHeaderSymbol[][][] = ['clef', 'keySig', 'meterSig'].map(name => {
    const rows: SheetHeaderSymbol[][] = []
    for (let mIdx = 0; mIdx < measureEls.length; mIdx += 1) {
      const measureEl = measureEls[mIdx]
      const staves = directChildrenByClass(measureEl, 'staff')
      for (let row = 0; row < staves.length; row += 1) {
        const staffEl = staves[row]
        for (const symEl of staffEl.querySelectorAll(`.${name}`)) {
          const ops = collectDrawOps(symEl)
          if (!ops.length) continue
          const bounds = computeOpsBoundsVb(ops, glyphDefs)
          if (!bounds) continue
          const widthVb = Math.max(0, bounds.maxX - bounds.minX)
          const xCss = (marginX + bounds.minX) * unitToCss
          const widthCss = widthVb * unitToCss
          if (mIdx === 0 && !symEl.closest('.layer') && widthVb > 0) {
            firstHeaderEndVb = Math.max(firstHeaderEndVb, marginX + bounds.maxX)
          }
          const glyphSignature = ops
            .filter((op): op is Extract<SheetDrawOp, { kind: 'use' }> => op.kind === 'use')
            .map(op => op.glyphId)
            .join(',')
          const changes = (rows[row] ??= [])
          if (name === 'clef' && changes.length && glyphSignature && changes[changes.length - 1].glyphSignature === glyphSignature) {
            continue
          }
          changes.push({
            xCss,
            minXCss: xCss,
            widthCss,
            glyphSignature,
            ops,
          })
        }
      }
    }
    return rows
  })
  const firstHeaderEndCss = firstHeaderEndVb * unitToCss

  // Shift measure 0's .tempo mark right of firstHeaderEnd so its quarter-note glyph is not clipped
  if (firstHeaderEndVb > 0) {
    const padVb = 6 / unitToCss
    const targetVb = (firstHeaderEndVb - marginX) + (8 / unitToCss)
    for (const tempoEl of measureEls[0].querySelectorAll('g.tempo')) {
      tempoEl.removeAttribute('transform')
      const minX = computeElementMinXVb(tempoEl, glyphDefs)
      if (Number.isFinite(minX) && minX + marginX < firstHeaderEndVb + padVb) {
        const dx = Math.ceil(targetVb - minX)
        tempoEl.setAttribute('transform', `translate(${dx}, 0)`)
      }
    }
  }

  // Index measures and notes
  const measures: IndexedSheetMeasure[] = []
  const notes = new Map<string, IndexedSheetNote>()
  for (let mIdx = 0; mIdx < measureEls.length; mIdx += 1) {
    const measureEl = measureEls[mIdx]
    let staffMinX = Infinity
    let staffMaxX = -Infinity
    for (const staffEl of directChildrenByClass(measureEl, 'staff')) {
      for (const child of staffEl.children) {
        if ((child.localName || child.tagName).toLowerCase() !== 'path') continue
        const b = parseSvgPathBounds(child.getAttribute('d') ?? '')
        if (!b) continue
        if (b.minX < staffMinX) staffMinX = b.minX
        if (b.maxX > staffMaxX) staffMaxX = b.maxX
      }
    }
    if (!Number.isFinite(staffMinX) || !Number.isFinite(staffMaxX)) {
      staffMinX = 0
      staffMaxX = 0
    }

    let paintLeftVb = marginX + staffMinX - DEFAULT_MEASURE_VB_PAD
    let paintRightVb = marginX + staffMaxX + DEFAULT_MEASURE_VB_PAD
    for (const spannerEl of measureEl.querySelectorAll(SPANNER_SELECTOR)) {
      const spOps = collectDrawOps(spannerEl)
      const spBounds = computeOpsBoundsVb(spOps, glyphDefs)
      if (spBounds) {
        paintLeftVb = Math.min(paintLeftVb, marginX + spBounds.minX - 60)
        paintRightVb = Math.max(paintRightVb, marginX + spBounds.maxX + 60)
      }
      if ((spannerEl.localName || spannerEl.tagName).toLowerCase() === 'text') {
        const tx = parseFloat(spannerEl.getAttribute('x') ?? '')
        if (Number.isFinite(tx)) {
          paintLeftVb = Math.min(paintLeftVb, marginX + tx - 120)
          paintRightVb = Math.max(paintRightVb, marginX + tx + 240)
        }
      }
    }

    for (const noteEl of measureEl.querySelectorAll('g.note[id]')) {
      const id = noteEl.getAttribute('id')
      if (!id) continue
      const drawOps = collectDrawOps(noteEl)
      const noteheadEl = noteEl.querySelector('g.notehead')
      const headOps = noteheadEl ? collectDrawOps(noteheadEl) : drawOps
      const bounds = computeOpsBoundsVb(headOps, glyphDefs) ?? computeOpsBoundsVb(drawOps, glyphDefs)
      if (!bounds) continue
      notes.set(id, {
        id,
        measureIndex: mIdx,
        leftCss: (marginX + bounds.minX) * unitToCss,
        rightCss: (marginX + bounds.maxX) * unitToCss,
        drawOps,
      })
    }

    const leftCss = (marginX + staffMinX) * unitToCss
    const widthCss = Math.max(0, staffMaxX - staffMinX) * unitToCss
    const markup = serializer.serializeToString(measureEl)
    measures.push({
      index: mIdx,
      leftCss,
      widthCss,
      paintLeftVb,
      paintRightVb,
      markup,
    })
  }

  return {
    svgId,
    widthCss,
    heightCss,
    vbX,
    vbY,
    vbW,
    vbH,
    unitToCss,
    marginX,
    marginY,
    fontFamily,
    defsMarkup,
    stylesMarkup,
    systemPrefixMarkup,
    glyphDefs,
    staffLinesCss,
    firstHeaderEndCss,
    headerColumns,
    measures,
    notes,
  }
}

export function selectMeasuresForTile(
  parsed: Pick<ParsedSheetSvg, 'measures' | 'unitToCss'>,
  startCss: number,
  endCss: number,
  padCss = TILE_PAD_CSS,
): IndexedSheetMeasure[] {
  const unitToCss = parsed.unitToCss > 0 ? parsed.unitToCss : 1
  const minVb = (startCss - padCss) / unitToCss
  const maxVb = (endCss + padCss) / unitToCss
  const selected: IndexedSheetMeasure[] = []
  for (const measure of parsed.measures) {
    if (measure.paintRightVb >= minVb && measure.paintLeftVb <= maxVb) {
      selected.push(measure)
    }
  }
  return selected
}

export function buildTileSvgMarkup(
  parsed: ParsedSheetSvg,
  startCss: number,
  widthCss: number,
  pixelW: number,
  pixelH: number,
): string {
  const safeW = Math.max(1, widthCss)
  const unitToCss = parsed.unitToCss > 0 ? parsed.unitToCss : 1
  const tileVbX = startCss / unitToCss
  const tileVbW = safeW / unitToCss
  const selected = selectMeasuresForTile(parsed, startCss, startCss + safeW)
  const includePrefix = startCss <= 1 && parsed.systemPrefixMarkup.length > 0
  const body = selected.map(m => m.markup).join('')
  const idAttr = parsed.svgId ? ` id="${parsed.svgId}"` : ''
  return (
    `<svg${idAttr} width="${Math.max(1, Math.round(pixelW))}" height="${Math.max(1, Math.round(pixelH))}" `
    + `version="1.1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">`
    + parsed.defsMarkup
    + parsed.stylesMarkup
    + `<svg class="definition-scale" color="black" font-family="${parsed.fontFamily}" `
    + `viewBox="${tileVbX.toFixed(2)} ${parsed.vbY.toFixed(2)} ${tileVbW.toFixed(2)} ${parsed.vbH.toFixed(2)}">`
    + `<g class="page-margin" transform="translate(${parsed.marginX}, ${parsed.marginY})">`
    + (includePrefix ? parsed.systemPrefixMarkup : '')
    + body
    + `</g></svg></svg>`
  )
}

export function computeHeaderState(
  parsed: ParsedSheetSvg,
  playheadCssX: number,
): SheetHeaderState {
  if (!parsed.headerColumns.length) {
    return { headerWidthCss: 0, fromXCss: -Infinity, untilXCss: Infinity, symbols: [] }
  }
  const position = Math.max(parsed.firstHeaderEndCss, playheadCssX)
  let fromXCss = -Infinity
  let untilXCss = Infinity
  const symbols: Array<{ symbol: SheetHeaderSymbol; leftCss: number }> = []
  let left = 7
  for (const column of parsed.headerColumns) {
    let width = 0
    for (const changes of column) {
      if (!changes?.length) continue
      let index = changes.length - 1
      while (index >= 0 && changes[index].xCss > position) index--
      const symbol = index >= 0 ? changes[index] : undefined
      fromXCss = Math.max(fromXCss, symbol?.xCss ?? -Infinity)
      untilXCss = Math.min(untilXCss, changes[index + 1]?.xCss ?? Infinity)
      if (!symbol || symbol.widthCss <= 0) continue
      symbols.push({ symbol, leftCss: left })
      width = Math.max(width, symbol.widthCss)
    }
    if (width > 0) left += width + 8
  }
  return {
    headerWidthCss: symbols.length ? Math.max(72, Math.ceil(left)) : 0,
    fromXCss,
    untilXCss,
    symbols,
  }
}

export function computeScrollBounds(params: {
  viewportWidth: number
  scoreWidthCss: number
  firstHeaderEndCss: number
  headerWidthCss: number
  scale: number
  centered: boolean
}): { minScrollX: number; maxScrollX: number } {
  const { viewportWidth, scoreWidthCss, firstHeaderEndCss, headerWidthCss, scale, centered } = params
  const scaledScore = scoreWidthCss * scale
  if (centered) {
    const minScrollX = -(viewportWidth / 2) + firstHeaderEndCss * scale
    const maxScrollX = Math.max(minScrollX, scaledScore - viewportWidth / 2)
    return { minScrollX, maxScrollX }
  }
  const minScrollX = (firstHeaderEndCss - headerWidthCss) * scale
  const maxScrollX = Math.max(minScrollX, scaledScore - viewportWidth)
  return { minScrollX, maxScrollX }
}

export function computeScrollTarget(params: {
  playheadCssX: number
  viewportWidth: number
  scoreWidthCss: number
  firstHeaderEndCss: number
  headerWidthCss: number
  scale: number
  centered: boolean
}): number {
  const { playheadCssX, viewportWidth, firstHeaderEndCss, headerWidthCss, scale, centered } = params
  const { minScrollX, maxScrollX } = computeScrollBounds(params)
  const raw = centered
    ? playheadCssX * scale - viewportWidth / 2
    : playheadCssX * scale - Math.max(headerWidthCss * scale + 12, viewportWidth * 0.35)
  return Math.max(minScrollX, Math.min(maxScrollX, raw))
}

interface CachedTile {
  key: string
  tileIndex: number
  startCss: number
  widthCss: number
  canvas: HTMLCanvasElement
  lastUsed: number
}

export class SheetCanvasRenderer {
  private readonly parsed: ParsedSheetSvg
  private readonly onTileReady?: () => void
  private readonly tileCache = new Map<string, CachedTile>()
  private readonly fallbackByIndex = new Map<number, CachedTile>()
  private readonly inFlight = new Set<string>()
  private readonly pathCache = new Map<string, Path2D>()
  private cachedHeader: SheetHeaderState | null = null
  private headerCanvas: HTMLCanvasElement | null = null
  private headerCacheKey = ''
  private generation = 0
  private useCounter = 0
  private destroyed = false

  constructor(parsed: ParsedSheetSvg, onTileReady?: () => void) {
    this.parsed = parsed
    this.onTileReady = onTileReady
  }

  get score(): ParsedSheetSvg {
    return this.parsed
  }

  getHeaderState(playheadCssX: number): SheetHeaderState {
    const pos = Math.max(this.parsed.firstHeaderEndCss, playheadCssX)
    if (this.cachedHeader && pos >= this.cachedHeader.fromXCss && pos < this.cachedHeader.untilXCss) {
      return this.cachedHeader
    }
    this.cachedHeader = computeHeaderState(this.parsed, playheadCssX)
    return this.cachedHeader
  }

  private quantizeScale(scale: number): number {
    return Math.round(scale * 100) / 100
  }

  private tileKey(tileIndex: number, qScale: number, dpr: number): string {
    return `${tileIndex}@${qScale}@${dpr.toFixed(2)}`
  }

  private getPath2D(d: string): Path2D | null {
    if (typeof Path2D === 'undefined') return null
    let p = this.pathCache.get(d)
    if (!p) {
      p = new Path2D(d)
      this.pathCache.set(d, p)
    }
    return p
  }

  private drawOps(ctx: CanvasRenderingContext2D, ops: SheetDrawOp[], color: string): void {
    const unit = this.parsed.unitToCss
    const mx = this.parsed.marginX
    const my = this.parsed.marginY
    ctx.fillStyle = color
    ctx.strokeStyle = color
    for (const op of ops) {
      if (op.kind === 'use') {
        const glyph = this.parsed.glyphDefs.get(op.glyphId)
        if (!glyph) continue
        const p = this.getPath2D(glyph.d)
        if (!p) continue
        ctx.save()
        ctx.translate((mx + op.x) * unit, (my + op.y) * unit)
        ctx.scale(op.scaleX * unit, (glyph.flipY ? -op.scaleY : op.scaleY) * unit)
        ctx.fill(p)
        ctx.restore()
      } else {
        const p = this.getPath2D(op.d)
        if (!p) continue
        ctx.save()
        ctx.translate(mx * unit, my * unit)
        ctx.scale(unit, unit)
        if ((op.fill && op.fill !== 'none') || (!op.fill && op.strokeWidth === 0)) ctx.fill(p)
        if (op.stroke !== 'none' && op.strokeWidth > 0) {
          ctx.lineWidth = op.strokeWidth
          ctx.stroke(p)
        }
        ctx.restore()
      }
    }
  }

  private evictIfNeeded(): void {
    while (this.tileCache.size > MAX_TILES) {
      let oldestKey = ''
      let oldestUse = Infinity
      for (const [k, tile] of this.tileCache) {
        if (tile.lastUsed < oldestUse) {
          oldestUse = tile.lastUsed
          oldestKey = k
        }
      }
      if (!oldestKey) break
      this.tileCache.delete(oldestKey)
    }
  }

  private requestTile(tileIndex: number, qScale: number, dpr: number): void {
    if (this.destroyed || typeof document === 'undefined' || typeof Image === 'undefined') return
    const key = this.tileKey(tileIndex, qScale, dpr)
    if (this.tileCache.has(key) || this.inFlight.has(key)) return
    if (this.inFlight.size >= MAX_CONCURRENT_RASTERS) return

    const startCss = tileIndex * TILE_SCORE_WIDTH_CSS
    if (startCss >= this.parsed.widthCss) return
    const widthCss = Math.min(TILE_SCORE_WIDTH_CSS, this.parsed.widthCss - startCss)
    const pixelW = Math.max(1, Math.ceil(widthCss * qScale * dpr))
    const pixelH = Math.max(1, Math.ceil(this.parsed.heightCss * qScale * dpr))
    const svgText = buildTileSvgMarkup(this.parsed, startCss, widthCss, pixelW, pixelH)
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const gen = this.generation
    this.inFlight.add(key)

    const img = new Image()
    img.decoding = 'async'
    const cleanup = () => {
      URL.revokeObjectURL(url)
      this.inFlight.delete(key)
    }
    img.onload = () => {
      if (this.destroyed || gen !== this.generation) {
        cleanup()
        return
      }
      try {
        const canvas = document.createElement('canvas')
        canvas.width = pixelW
        canvas.height = pixelH
        const tileCtx = canvas.getContext('2d')
        if (tileCtx) tileCtx.drawImage(img, 0, 0, pixelW, pixelH)
        const entry: CachedTile = {
          key,
          tileIndex,
          startCss,
          widthCss,
          canvas,
          lastUsed: ++this.useCounter,
        }
        this.tileCache.set(key, entry)
        this.fallbackByIndex.set(tileIndex, entry)
        this.evictIfNeeded()
        this.onTileReady?.()
      } finally {
        cleanup()
      }
    }
    img.onerror = () => {
      cleanup()
    }
    img.src = url
  }

  prewarmTiles(tileIndices: number[], scale: number, dpr: number): void {
    const qScale = this.quantizeScale(scale)
    const maxIndex = Math.max(0, Math.ceil(this.parsed.widthCss / TILE_SCORE_WIDTH_CSS) - 1)
    for (const idx of tileIndices) {
      if (idx >= 0 && idx <= maxIndex) this.requestTile(idx, qScale, dpr)
    }
  }

  private drawStaffLinesSpan(
    ctx: CanvasRenderingContext2D,
    x1: number,
    x2: number,
    scale: number,
    scoreTopPx: number,
    color: string,
  ): void {
    if (x2 <= x1 || !this.parsed.staffLinesCss.length) return
    ctx.save()
    ctx.strokeStyle = color
    ctx.lineWidth = Math.max(0.6, 0.65 * scale)
    ctx.beginPath()
    for (const lineY of this.parsed.staffLinesCss) {
      const py = scoreTopPx + lineY * scale
      ctx.moveTo(x1, py)
      ctx.lineTo(x2, py)
    }
    ctx.stroke()
    ctx.restore()
  }

  drawFrame(ctx: CanvasRenderingContext2D, state: SheetDrawFrameState): void {
    const {
      viewportW,
      viewportH,
      dpr,
      scale,
      scrollX,
      scoreTopPx,
      playheadCssX,
      activeNoteIds,
      highlightMeasureIndex,
      bpmLabel,
      allowNewRasters = true,
    } = state
    if (viewportW <= 0 || viewportH <= 0 || scale <= 0) return

    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = '#f8fafc'
    ctx.fillRect(0, 0, viewportW, viewportH)

    const header = this.getHeaderState(playheadCssX)
    const headerWidthPx = header.headerWidthCss * scale
    const firstHeaderEndPx = this.parsed.firstHeaderEndCss * scale - scrollX
    const clipLeftPx = Math.max(headerWidthPx, firstHeaderEndPx)

    // Bridge staff lines between sticky header and Measure 1 content
    if (clipLeftPx > headerWidthPx) {
      this.drawStaffLinesSpan(ctx, headerWidthPx, Math.min(viewportW, clipLeftPx + 2), scale, scoreTopPx, '#111827')
    }

    const scaledScoreH = this.parsed.heightCss * scale
    const qScale = this.quantizeScale(scale)

    ctx.save()
    ctx.beginPath()
    ctx.rect(clipLeftPx, 0, Math.max(0, viewportW - clipLeftPx), viewportH)
    ctx.clip()

    // Measure highlight underneath transparent rasterized score tiles
    if (highlightMeasureIndex !== null) {
      const m = this.parsed.measures[highlightMeasureIndex]
      if (m) {
        const mx = m.leftCss * scale - scrollX
        const mw = m.widthCss * scale
        ctx.fillStyle = 'rgba(78, 183, 235, 0.22)'
        ctx.fillRect(mx, scoreTopPx, mw, scaledScoreH)
        ctx.fillStyle = 'rgba(20, 139, 199, 0.25)'
        ctx.fillRect(mx, scoreTopPx, 1, scaledScoreH)
        ctx.fillStyle = 'rgba(20, 139, 199, 0.2)'
        ctx.fillRect(mx + mw - 1, scoreTopPx, 1, scaledScoreH)
      }
    }

    // Blit visible tiles + prefetch 1 tile ahead
    const maxTileIdx = Math.max(0, Math.ceil(this.parsed.widthCss / TILE_SCORE_WIDTH_CSS) - 1)
    const visibleLeftCss = Math.max(0, (clipLeftPx + scrollX) / scale)
    const visibleRightCss = Math.min(this.parsed.widthCss, (viewportW + scrollX) / scale)
    const tileStart = Math.max(0, Math.floor(visibleLeftCss / TILE_SCORE_WIDTH_CSS))
    const tileEnd = Math.min(maxTileIdx, Math.floor(visibleRightCss / TILE_SCORE_WIDTH_CSS))

    for (let idx = tileStart; idx <= tileEnd; idx += 1) {
      const key = this.tileKey(idx, qScale, dpr)
      let tile = this.tileCache.get(key)
      if (tile) {
        tile.lastUsed = ++this.useCounter
      } else {
        if (allowNewRasters) this.requestTile(idx, qScale, dpr)
        tile = this.fallbackByIndex.get(idx)
      }
      const startCss = idx * TILE_SCORE_WIDTH_CSS
      const widthCss = Math.min(TILE_SCORE_WIDTH_CSS, this.parsed.widthCss - startCss)
      const dx = startCss * scale - scrollX
      const dw = widthCss * scale
      if (tile) {
        ctx.drawImage(tile.canvas, dx, scoreTopPx, dw, scaledScoreH)
      } else {
        this.drawStaffLinesSpan(ctx, dx, dx + dw, scale, scoreTopPx, '#cbd5e1')
      }
    }
    if (allowNewRasters && tileEnd + 1 <= maxTileIdx) {
      this.requestTile(tileEnd + 1, qScale, dpr)
    }

    // Highlight active playing notes directly via Path2D overlay
    ctx.save()
    ctx.translate(-scrollX, scoreTopPx)
    ctx.scale(scale, scale)
    for (const noteId of activeNoteIds) {
      const note = this.parsed.notes.get(noteId)
      if (!note) continue
      this.drawOps(ctx, note.drawOps, '#0b84d8')
    }
    ctx.restore()
    ctx.restore()

    // Sticky left Staff Header (cached onto offscreen canvas)
    if (headerWidthPx > 0) {
      const shadowPad = 6
      const totalHeaderCssW = Math.ceil(headerWidthPx + shadowPad)
      const hKey = `${header.headerWidthCss}@${scale.toFixed(3)}@${dpr.toFixed(2)}@${viewportH}@${scoreTopPx.toFixed(1)}@${bpmLabel}@${header.fromXCss}`
      const hPxW = Math.max(1, Math.ceil(totalHeaderCssW * dpr))
      const hPxH = Math.max(1, Math.ceil(viewportH * dpr))
      if (!this.headerCanvas || this.headerCacheKey !== hKey) {
        if (!this.headerCanvas) this.headerCanvas = document.createElement('canvas')
        if (this.headerCanvas.width !== hPxW || this.headerCanvas.height !== hPxH) {
          this.headerCanvas.width = hPxW
          this.headerCanvas.height = hPxH
        }
        const hCtx = this.headerCanvas.getContext('2d')
        if (hCtx) {
          hCtx.save()
          hCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
          hCtx.clearRect(0, 0, totalHeaderCssW, viewportH)
          hCtx.fillStyle = '#f8fafc'
          hCtx.fillRect(0, 0, headerWidthPx, viewportH)
          const grad = hCtx.createLinearGradient(headerWidthPx, 0, headerWidthPx + shadowPad, 0)
          grad.addColorStop(0, 'rgba(15, 23, 42, 0.14)')
          grad.addColorStop(1, 'rgba(15, 23, 42, 0)')
          hCtx.fillStyle = grad
          hCtx.fillRect(headerWidthPx, 0, shadowPad, viewportH)

          this.drawStaffLinesSpan(hCtx, 0, headerWidthPx, scale, scoreTopPx, '#111827')

          for (const { symbol, leftCss } of header.symbols) {
            hCtx.save()
            hCtx.translate((leftCss - symbol.minXCss) * scale, scoreTopPx)
            hCtx.scale(scale, scale)
            this.drawOps(hCtx, symbol.ops, '#111827')
            hCtx.restore()
          }

          if (bpmLabel) {
            const topLine = this.parsed.staffLinesCss[0] ?? 0
            const bpmTopCss = Math.max(0, topLine - 36)
            hCtx.save()
            hCtx.translate(0, scoreTopPx)
            hCtx.scale(scale, scale)
            hCtx.fillStyle = '#111827'
            hCtx.font = '600 12px system-ui, sans-serif'
            hCtx.textAlign = 'center'
            hCtx.textBaseline = 'top'
            hCtx.fillText(bpmLabel, header.headerWidthCss / 2, bpmTopCss)
            hCtx.restore()
          }
          hCtx.restore()
        }
        this.headerCacheKey = hKey
      }
      ctx.drawImage(this.headerCanvas, 0, 0, totalHeaderCssW, viewportH)
    }

    ctx.restore()
  }

  hasPendingTiles(viewportW: number, scale: number, scrollX: number, dpr: number): boolean {
    if (this.inFlight.size > 0) return true
    const maxTileIdx = Math.max(0, Math.ceil(this.parsed.widthCss / TILE_SCORE_WIDTH_CSS) - 1)
    const qScale = this.quantizeScale(scale)
    const visibleLeftCss = Math.max(0, scrollX / scale)
    const visibleRightCss = Math.min(this.parsed.widthCss, (viewportW + scrollX) / scale)
    const tileStart = Math.max(0, Math.floor(visibleLeftCss / TILE_SCORE_WIDTH_CSS))
    const tileEnd = Math.min(maxTileIdx, Math.floor(visibleRightCss / TILE_SCORE_WIDTH_CSS))
    for (let idx = tileStart; idx <= tileEnd; idx += 1) {
      if (!this.tileCache.has(this.tileKey(idx, qScale, dpr))) return true
    }
    return false
  }

  resetCache(): void {
    this.generation += 1
    this.tileCache.clear()
    this.fallbackByIndex.clear()
    this.inFlight.clear()
    this.headerCanvas = null
    this.headerCacheKey = ''
  }

  destroy(): void {
    this.destroyed = true
    this.resetCache()
    this.pathCache.clear()
    this.cachedHeader = null
  }
}
