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

export interface IndexedSheetOverlay {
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
  systemOverlays?: IndexedSheetOverlay[]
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

export interface SheetRenderTheme {
  backgroundColor: string
  inkColor: string
  activeNoteColor: string
  measureHighlightColor: string
}

export const DEFAULT_SHEET_RENDER_THEME: Readonly<SheetRenderTheme> = {
  backgroundColor: '#f8fafc',
  inkColor: '#111827',
  activeNoteColor: '#0b84d8',
  measureHighlightColor: 'rgba(78, 183, 235, 0.22)',
}

export const REPEAT_PREVIEW_GAP_CSS = 22

export interface SheetRepeatPreview {
  loopEndCss: number
  loopStartCss: number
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
  theme?: SheetRenderTheme
  repeatPreview?: SheetRepeatPreview | null
}

export const TILE_SCORE_WIDTH_CSS = 1024
const MAX_TILES = 16
const MAX_CONCURRENT_RASTERS = 4
const TILE_PAD_CSS = 120
const DEFAULT_MEASURE_VB_PAD = 200
const SPANNER_SELECTOR = '.pedal, .slur, .tie, .hairpin, .octave, .dir, .harm, .tempo, .dynam, .fing'
const SYSTEM_PREFIX_CLASSES = ['grpSym', 'barLine', 'systemDivider', 'label', 'labelAbbr'] as const
const DRAWABLE_SELECTOR = 'use, path, line, rect, polygon, polyline, circle, ellipse, text'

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

function hasDrawableDescendant(el: Element): boolean {
  if (typeof el.matches === 'function' && el.matches(DRAWABLE_SELECTOR)) return true
  return el.querySelector(DRAWABLE_SELECTOR) !== null
}

function parsePointsBounds(pointsAttr: string): SvgBounds | null {
  if (!pointsAttr) return null
  const nums = pointsAttr.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)
  if (!nums || nums.length < 2) return null
  const bounds: SvgBounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity }
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const x = Number(nums[i])
    const y = Number(nums[i + 1])
    includePoint(bounds, x, y)
  }
  return Number.isFinite(bounds.minX) ? bounds : null
}

function transformBounds(bounds: SvgBounds, tx: number, ty: number, sx: number, sy: number): SvgBounds {
  const x1 = bounds.minX * sx + tx
  const x2 = bounds.maxX * sx + tx
  const y1 = bounds.minY * sy + ty
  const y2 = bounds.maxY * sy + ty
  return {
    minX: Math.min(x1, x2),
    maxX: Math.max(x1, x2),
    minY: Math.min(y1, y2),
    maxY: Math.max(y1, y2),
  }
}

export function computeElementBoundsVb(
  root: Element,
  glyphDefs: Map<string, SheetGlyphDef>,
): SvgBounds | null {
  const acc: SvgBounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity }

  const visit = (el: Element, tx: number, ty: number, sx: number, sy: number): void => {
    const tag = (el.localName || el.tagName || '').toLowerCase()
    const localTs = parseSvgTranslateScale(el.getAttribute('transform'))

    if (tag === 'use') {
      const href = getUseHref(el)
      const b = href.startsWith('#')
        ? computeUseBoundsVb(
          { kind: 'use', glyphId: href.slice(1), x: localTs.x, y: localTs.y, scaleX: localTs.scaleX, scaleY: localTs.scaleY },
          glyphDefs,
        )
        : null
      if (b) {
        mergeBounds(acc, transformBounds(b, tx, ty, sx, sy))
      } else {
        includePoint(acc, localTs.x * sx + tx, localTs.y * sy + ty)
      }
      return
    }

    const ntx = tx + localTs.x * sx
    const nty = ty + localTs.y * sy
    const nsx = sx * localTs.scaleX
    const nsy = sy * localTs.scaleY

    if (tag === 'path') {
      const b = parseSvgPathBounds(el.getAttribute('d') ?? '')
      if (b) mergeBounds(acc, transformBounds(b, ntx, nty, nsx, nsy))
    } else if (tag === 'line') {
      const x1 = parseFloat(el.getAttribute('x1') ?? '')
      const y1 = parseFloat(el.getAttribute('y1') ?? '')
      const x2 = parseFloat(el.getAttribute('x2') ?? '')
      const y2 = parseFloat(el.getAttribute('y2') ?? '')
      if (Number.isFinite(x1) && Number.isFinite(y1)) includePoint(acc, x1 * nsx + ntx, y1 * nsy + nty)
      if (Number.isFinite(x2) && Number.isFinite(y2)) includePoint(acc, x2 * nsx + ntx, y2 * nsy + nty)
    } else if (tag === 'rect') {
      const x = parseFloat(el.getAttribute('x') ?? '0')
      const y = parseFloat(el.getAttribute('y') ?? '0')
      const w = parseFloat(el.getAttribute('width') ?? '')
      const h = parseFloat(el.getAttribute('height') ?? '')
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h)) {
        mergeBounds(acc, transformBounds({ minX: x, maxX: x + w, minY: y, maxY: y + h }, ntx, nty, nsx, nsy))
      }
    } else if (tag === 'polygon' || tag === 'polyline') {
      const b = parsePointsBounds(el.getAttribute('points') ?? '')
      if (b) mergeBounds(acc, transformBounds(b, ntx, nty, nsx, nsy))
    } else if (tag === 'circle') {
      const cx = parseFloat(el.getAttribute('cx') ?? '')
      const cy = parseFloat(el.getAttribute('cy') ?? '')
      const r = Math.abs(parseFloat(el.getAttribute('r') ?? ''))
      if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(r)) {
        mergeBounds(acc, transformBounds({ minX: cx - r, maxX: cx + r, minY: cy - r, maxY: cy + r }, ntx, nty, nsx, nsy))
      }
    } else if (tag === 'ellipse') {
      const cx = parseFloat(el.getAttribute('cx') ?? '')
      const cy = parseFloat(el.getAttribute('cy') ?? '')
      const rx = Math.abs(parseFloat(el.getAttribute('rx') ?? ''))
      const ry = Math.abs(parseFloat(el.getAttribute('ry') ?? ''))
      if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(rx) && Number.isFinite(ry)) {
        mergeBounds(acc, transformBounds({ minX: cx - rx, maxX: cx + rx, minY: cy - ry, maxY: cy + ry }, ntx, nty, nsx, nsy))
      }
    } else if (tag === 'text' || tag === 'tspan') {
      const x = parseFloat(el.getAttribute('x') ?? '')
      const y = parseFloat(el.getAttribute('y') ?? '')
      if (Number.isFinite(x)) {
        includePoint(acc, x * nsx + ntx, (Number.isFinite(y) ? y : 0) * nsy + nty)
      }
    }

    if (el.children) {
      for (const child of el.children) {
        visit(child, ntx, nty, nsx, nsy)
      }
    }
  }

  visit(root, 0, 0, 1, 1)
  return Number.isFinite(acc.minX) ? acc : null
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

  // Extract system prefix (brace + left barline) and spatially indexed system-level overlays
  // (e.g. volta brackets <g class="ending systemMilestone">, cross-measure spanners)
  const prefixParts: string[] = []
  const systemOverlays: IndexedSheetOverlay[] = []
  const collectSystemChildren = (container: Element, isFirstSystem: boolean) => {
    for (const child of container.children) {
      if (child.classList.contains('measure')) continue
      if (child.querySelector('.measure')) {
        collectSystemChildren(child, isFirstSystem)
        continue
      }
      if (!hasDrawableDescendant(child)) continue
      if (isFirstSystem && hasAnyClass(child, SYSTEM_PREFIX_CLASSES)) {
        prefixParts.push(serializer.serializeToString(child))
        continue
      }
      const bounds = computeElementBoundsVb(child, glyphDefs)
      systemOverlays.push({
        paintLeftVb: bounds ? marginX + bounds.minX - 120 : -Infinity,
        paintRightVb: bounds ? marginX + bounds.maxX + 240 : Infinity,
        markup: serializer.serializeToString(child),
      })
    }
  }
  const systemEls = Array.from(defSvg.querySelectorAll('g.system'))
  for (let i = 0; i < systemEls.length; i += 1) {
    collectSystemChildren(systemEls[i], i === 0)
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
    const staffLineEls: Element[] = []
    for (const staffEl of directChildrenByClass(measureEl, 'staff')) {
      for (const child of staffEl.children) {
        if ((child.localName || child.tagName).toLowerCase() !== 'path') continue
        const b = parseSvgPathBounds(child.getAttribute('d') ?? '')
        if (!b) continue
        if (b.minX < staffMinX) staffMinX = b.minX
        if (b.maxX > staffMaxX) staffMaxX = b.maxX
        if (Math.abs(b.maxY - b.minY) <= 2 && b.maxX > b.minX) {
          staffLineEls.push(child)
        }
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
    if (staffLinesCss.length > 0) {
      for (const el of staffLineEls) el.remove()
    }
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
    systemOverlays,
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

export function selectOverlaysForTile(
  parsed: Pick<ParsedSheetSvg, 'systemOverlays' | 'unitToCss'>,
  startCss: number,
  endCss: number,
  padCss = TILE_PAD_CSS,
): IndexedSheetOverlay[] {
  const overlays = parsed.systemOverlays
  if (!overlays?.length) return []
  const unitToCss = parsed.unitToCss > 0 ? parsed.unitToCss : 1
  const minVb = (startCss - padCss) / unitToCss
  const maxVb = (endCss + padCss) / unitToCss
  const selected: IndexedSheetOverlay[] = []
  for (const overlay of overlays) {
    if (overlay.paintRightVb >= minVb && overlay.paintLeftVb <= maxVb) {
      selected.push(overlay)
    }
  }
  return selected
}

function isDefaultDarkInk(color: string): boolean {
  const c = color.trim().toLowerCase()
  return c === '#111827' || c === '#000' || c === '#000000' || c === 'black'
}

export function buildTileSvgMarkup(
  parsed: ParsedSheetSvg,
  startCss: number,
  widthCss: number,
  pixelW: number,
  pixelH: number,
  inkColor = DEFAULT_SHEET_RENDER_THEME.inkColor,
): string {
  const safeW = Math.max(1, widthCss)
  const unitToCss = parsed.unitToCss > 0 ? parsed.unitToCss : 1
  const tileVbX = startCss / unitToCss
  const tileVbW = safeW / unitToCss
  const selected = selectMeasuresForTile(parsed, startCss, startCss + safeW)
  const selectedOverlays = selectOverlaysForTile(parsed, startCss, startCss + safeW)
  const includePrefix = startCss <= 1 && parsed.systemPrefixMarkup.length > 0
  const body = selected.map(m => m.markup).join('')
  const overlaysMarkup = selectedOverlays.map(o => o.markup).join('')
  const idAttr = parsed.svgId ? ` id="${parsed.svgId}"` : ''
  const customInk = !isDefaultDarkInk(inkColor)
  const safeInk = inkColor.replace(/["<>]/g, '')
  const inkStyleOverride = customInk
    ? `<style type="text/css">`
      + `.definition-scale, .definition-scale text, .definition-scale tspan { color: ${safeInk} !important; fill: ${safeInk}; }`
      + `.definition-scale [fill="black"], .definition-scale [fill="#000"], .definition-scale [fill="#000000"], .definition-scale [fill="rgb(0,0,0)"], .definition-scale [fill="currentColor"] { fill: ${safeInk} !important; }`
      + `.definition-scale [stroke="black"], .definition-scale [stroke="#000"], .definition-scale [stroke="#000000"], .definition-scale [stroke="rgb(0,0,0)"], .definition-scale [stroke="currentColor"] { stroke: ${safeInk} !important; }`
      + `.definition-scale use { fill: ${safeInk} !important; }`
      + `</style>`
    : ''
  return (
    `<svg${idAttr} width="${Math.max(1, Math.round(pixelW))}" height="${Math.max(1, Math.round(pixelH))}" `
    + `version="1.1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">`
    + parsed.defsMarkup
    + parsed.stylesMarkup
    + inkStyleOverride
    + `<svg class="definition-scale" color="${safeInk}" fill="${safeInk}" font-family="${parsed.fontFamily}" `
    + `viewBox="${tileVbX.toFixed(2)} ${parsed.vbY.toFixed(2)} ${tileVbW.toFixed(2)} ${parsed.vbH.toFixed(2)}">`
    + `<g class="page-margin" transform="translate(${parsed.marginX}, ${parsed.marginY})">`
    + (includePrefix ? parsed.systemPrefixMarkup : '')
    + body
    + overlaysMarkup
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

  private tileKey(tileIndex: number, qScale: number, dpr: number, inkColor: string): string {
    return `${tileIndex}@${qScale}@${dpr.toFixed(2)}@${inkColor}`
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

  private requestTile(tileIndex: number, qScale: number, dpr: number, inkColor: string): void {
    if (this.destroyed || typeof document === 'undefined' || typeof Image === 'undefined') return
    const key = this.tileKey(tileIndex, qScale, dpr, inkColor)
    if (this.tileCache.has(key) || this.inFlight.has(key)) return
    if (this.inFlight.size >= MAX_CONCURRENT_RASTERS) return

    const startCss = tileIndex * TILE_SCORE_WIDTH_CSS
    if (startCss >= this.parsed.widthCss) return
    const widthCss = Math.min(TILE_SCORE_WIDTH_CSS, this.parsed.widthCss - startCss)
    const pixelW = Math.max(1, Math.round(widthCss * qScale * dpr))
    const pixelH = Math.max(1, Math.round(this.parsed.heightCss * qScale * dpr))
    const svgText = buildTileSvgMarkup(this.parsed, startCss, widthCss, pixelW, pixelH, inkColor)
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

  prewarmTiles(tileIndices: number[], scale: number, dpr: number, inkColor = DEFAULT_SHEET_RENDER_THEME.inkColor): void {
    const qScale = this.quantizeScale(scale)
    const maxIndex = Math.max(0, Math.ceil(this.parsed.widthCss / TILE_SCORE_WIDTH_CSS) - 1)
    for (const idx of tileIndices) {
      if (idx >= 0 && idx <= maxIndex) this.requestTile(idx, qScale, dpr, inkColor)
    }
  }

  private drawStaffLinesSpan(
    ctx: CanvasRenderingContext2D,
    x1: number,
    x2: number,
    scale: number,
    scoreTopPx: number,
    dpr: number,
    color: string,
  ): void {
    if (x2 <= x1 || !this.parsed.staffLinesCss.length) return
    const safeDpr = dpr > 0 ? dpr : 1
    const rawPx = 0.75 * scale * safeDpr
    const thicknessPx = Math.max(1, Math.round(rawPx))
    const thicknessCss = thicknessPx / safeDpr
    const alpha = Math.min(1, Math.max(0.72, rawPx / thicknessPx))
    ctx.save()
    ctx.fillStyle = color
    ctx.globalAlpha = ctx.globalAlpha * alpha
    for (const lineY of this.parsed.staffLinesCss) {
      const py = Math.round((scoreTopPx + lineY * scale) * safeDpr) / safeDpr
      ctx.fillRect(x1, py, x2 - x1, thicknessCss)
    }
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
      theme = DEFAULT_SHEET_RENDER_THEME,
      repeatPreview = null,
    } = state
    if (viewportW <= 0 || viewportH <= 0 || scale <= 0) return

    const bgColor = theme.backgroundColor || DEFAULT_SHEET_RENDER_THEME.backgroundColor
    const inkColor = theme.inkColor || DEFAULT_SHEET_RENDER_THEME.inkColor
    const activeColor = theme.activeNoteColor || DEFAULT_SHEET_RENDER_THEME.activeNoteColor
    const measureFill = theme.measureHighlightColor || DEFAULT_SHEET_RENDER_THEME.measureHighlightColor

    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = bgColor
    ctx.fillRect(0, 0, viewportW, viewportH)

    const header = this.getHeaderState(playheadCssX)
    const headerWidthPx = header.headerWidthCss * scale
    const firstHeaderEndPx = this.parsed.firstHeaderEndCss * scale - scrollX
    const clipLeftPx = Math.max(headerWidthPx, firstHeaderEndPx)
    const snappedScoreTop = Math.round(scoreTopPx * dpr) / dpr

    // Bridge staff lines between sticky header and Measure 1 content
    if (clipLeftPx > headerWidthPx) {
      this.drawStaffLinesSpan(ctx, headerWidthPx, Math.min(viewportW, clipLeftPx + 1), scale, snappedScoreTop, dpr, inkColor)
    }

    const scaledScoreH = this.parsed.heightCss * scale
    const qScale = this.quantizeScale(scale)
    const maxTileIdx = Math.max(0, Math.ceil(this.parsed.widthCss / TILE_SCORE_WIDTH_CSS) - 1)
    const loopEndPx = repeatPreview ? repeatPreview.loopEndCss * scale - scrollX : Infinity

    // Prewarm the first repeat-target tile shortly before it scrolls into view
    if (allowNewRasters && repeatPreview && loopEndPx < viewportW + 300) {
      const previewTileIdx = Math.max(0, Math.min(maxTileIdx, Math.floor(repeatPreview.loopStartCss / TILE_SCORE_WIDTH_CSS)))
      if (!this.tileCache.has(this.tileKey(previewTileIdx, qScale, dpr, inkColor))) {
        this.requestTile(previewTileIdx, qScale, dpr, inkColor)
      }
    }

    const showRepeatPreview = Boolean(
      repeatPreview
      && repeatPreview.loopEndCss > repeatPreview.loopStartCss + 20
      && loopEndPx > clipLeftPx
      && loopEndPx < viewportW,
    )
    const mainClipRightPx = showRepeatPreview ? loopEndPx : viewportW

    ctx.save()
    ctx.beginPath()
    ctx.rect(clipLeftPx, 0, Math.max(0, mainClipRightPx - clipLeftPx), viewportH)
    ctx.clip()

    // Measure highlight underneath transparent rasterized score tiles
    if (highlightMeasureIndex !== null) {
      const m = this.parsed.measures[highlightMeasureIndex]
      if (m) {
        const mx = m.leftCss * scale - scrollX
        const mw = m.widthCss * scale
        ctx.fillStyle = measureFill
        ctx.fillRect(mx, snappedScoreTop, mw, scaledScoreH)
        ctx.save()
        ctx.globalAlpha = 0.28
        ctx.fillStyle = activeColor
        ctx.fillRect(mx, snappedScoreTop, 1, scaledScoreH)
        ctx.fillRect(mx + mw - 1, snappedScoreTop, 1, scaledScoreH)
        ctx.restore()
      }
    }

    // Crisp device-pixel-snapped staff lines across the entire score body
    const lastMeasure = this.parsed.measures[this.parsed.measures.length - 1]
    const scoreStaffRightCss = lastMeasure ? lastMeasure.leftCss + lastMeasure.widthCss : this.parsed.widthCss
    const scoreBodyRightPx = Math.min(mainClipRightPx, scoreStaffRightCss * scale - scrollX)
    if (scoreBodyRightPx > clipLeftPx) {
      this.drawStaffLinesSpan(ctx, clipLeftPx, scoreBodyRightPx, scale, snappedScoreTop, dpr, inkColor)
    }

    // Blit visible tiles + prefetch 1 tile ahead
    const visibleLeftCss = Math.max(0, (clipLeftPx + scrollX) / scale)
    const visibleRightCss = Math.min(this.parsed.widthCss, (mainClipRightPx + scrollX) / scale)
    const tileStart = Math.max(0, Math.floor(visibleLeftCss / TILE_SCORE_WIDTH_CSS))
    const tileEnd = Math.min(maxTileIdx, Math.floor(visibleRightCss / TILE_SCORE_WIDTH_CSS))

    for (let idx = tileStart; idx <= tileEnd; idx += 1) {
      const key = this.tileKey(idx, qScale, dpr, inkColor)
      let tile = this.tileCache.get(key)
      if (tile) {
        tile.lastUsed = ++this.useCounter
      } else {
        if (allowNewRasters) this.requestTile(idx, qScale, dpr, inkColor)
        const fb = this.fallbackByIndex.get(idx)
        tile = fb && fb.key.endsWith(`@${inkColor}`) ? fb : undefined
      }
      const startCss = idx * TILE_SCORE_WIDTH_CSS
      const widthCss = Math.min(TILE_SCORE_WIDTH_CSS, this.parsed.widthCss - startCss)
      const dx = startCss * scale - scrollX
      const dw = widthCss * scale
      if (tile) {
        const blitH = Math.abs(scale - qScale) < 0.001 ? tile.canvas.height / dpr : scaledScoreH
        ctx.drawImage(tile.canvas, dx, snappedScoreTop, dw, blitH)
      }
    }
    if (allowNewRasters && tileEnd + 1 <= maxTileIdx) {
      this.requestTile(tileEnd + 1, qScale, dpr, inkColor)
    }

    // Highlight active playing notes directly via Path2D overlay
    ctx.save()
    ctx.translate(-scrollX, snappedScoreTop)
    ctx.scale(scale, scale)
    for (const noteId of activeNoteIds) {
      const note = this.parsed.notes.get(noteId)
      if (!note) continue
      this.drawOps(ctx, note.drawOps, activeColor)
    }
    ctx.restore()
    ctx.restore()

    // Spliced MusicXML repeat bridge & lookahead measures after repeat barline
    if (showRepeatPreview && repeatPreview) {
      const seamGapPx = REPEAT_PREVIEW_GAP_CSS * scale
      const previewStartPx = loopEndPx + seamGapPx
      const bridgeEndPx = Math.min(viewportW, previewStartPx)

      // Bridge staff lines (same crisp style as lead-in bridge before Measure 1)
      this.drawStaffLinesSpan(ctx, loopEndPx, bridgeEndPx, scale, snappedScoreTop, dpr, inkColor)

      // Subtle vertical dashed divider and repeat badge centered in the bridge gap
      const seamMidX = Math.round((loopEndPx + seamGapPx * 0.5) * dpr) / dpr
      if (seamMidX > loopEndPx && seamMidX < viewportW && this.parsed.staffLinesCss.length) {
        const topLineY = snappedScoreTop + this.parsed.staffLinesCss[0] * scale
        const bottomLineY = snappedScoreTop + this.parsed.staffLinesCss[this.parsed.staffLinesCss.length - 1] * scale
        ctx.save()
        ctx.globalAlpha = 0.42
        ctx.strokeStyle = activeColor
        ctx.lineWidth = 1
        ctx.setLineDash?.([3, 3])
        ctx.beginPath?.()
        ctx.moveTo?.(seamMidX, topLineY - 6 * scale)
        ctx.lineTo?.(seamMidX, bottomLineY + 6 * scale)
        ctx.stroke?.()
        ctx.setLineDash?.([])
        ctx.globalAlpha = 0.85
        ctx.fillStyle = activeColor
        ctx.font = `700 ${Math.max(10, Math.round(12 * scale))}px system-ui, sans-serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'bottom'
        ctx.fillText?.('↻', seamMidX, Math.max(12, topLineY - 8 * scale))
        ctx.restore()
      }

      if (previewStartPx < viewportW) {
        const previewScrollX = repeatPreview.loopStartCss * scale - previewStartPx
        const previewContentEndPx = Math.min(viewportW, scoreStaffRightCss * scale - previewScrollX)
        ctx.save()
        ctx.beginPath()
        ctx.rect(previewStartPx, 0, Math.max(0, viewportW - previewStartPx), viewportH)
        ctx.clip()

        if (previewContentEndPx > previewStartPx) {
          ctx.save()
          ctx.globalAlpha = 0.045
          ctx.fillStyle = activeColor
          ctx.fillRect(previewStartPx, snappedScoreTop, previewContentEndPx - previewStartPx, scaledScoreH)
          ctx.restore()
          this.drawStaffLinesSpan(ctx, previewStartPx, previewContentEndPx, scale, snappedScoreTop, dpr, inkColor)
        }

        const pVisibleLeftCss = Math.max(0, repeatPreview.loopStartCss)
        const pVisibleRightCss = Math.min(this.parsed.widthCss, (viewportW + previewScrollX) / scale)
        const pTileStart = Math.max(0, Math.floor(pVisibleLeftCss / TILE_SCORE_WIDTH_CSS))
        const pTileEnd = Math.min(maxTileIdx, Math.floor(pVisibleRightCss / TILE_SCORE_WIDTH_CSS))

        for (let idx = pTileStart; idx <= pTileEnd; idx += 1) {
          const key = this.tileKey(idx, qScale, dpr, inkColor)
          let tile = this.tileCache.get(key)
          if (tile) {
            tile.lastUsed = ++this.useCounter
          } else {
            if (allowNewRasters) this.requestTile(idx, qScale, dpr, inkColor)
            const fb = this.fallbackByIndex.get(idx)
            tile = fb && fb.key.endsWith(`@${inkColor}`) ? fb : undefined
          }
          const startCss = idx * TILE_SCORE_WIDTH_CSS
          const widthCss = Math.min(TILE_SCORE_WIDTH_CSS, this.parsed.widthCss - startCss)
          const dx = startCss * scale - previewScrollX
          const dw = widthCss * scale
          if (tile) {
            const blitH = Math.abs(scale - qScale) < 0.001 ? tile.canvas.height / dpr : scaledScoreH
            ctx.drawImage(tile.canvas, dx, snappedScoreTop, dw, blitH)
          }
        }
        ctx.restore()
      }
    }

    // Sticky left Staff Header (cached onto offscreen canvas)
    if (headerWidthPx > 0) {
      const shadowPad = 6
      const totalHeaderCssW = Math.ceil(headerWidthPx + shadowPad)
      const hKey = `${header.headerWidthCss}@${scale.toFixed(3)}@${dpr.toFixed(2)}@${viewportH}@${snappedScoreTop.toFixed(2)}@${bpmLabel}@${header.fromXCss}@${bgColor}@${inkColor}`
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
          hCtx.fillStyle = bgColor
          hCtx.fillRect(0, 0, headerWidthPx, viewportH)
          const grad = hCtx.createLinearGradient(headerWidthPx, 0, headerWidthPx + shadowPad, 0)
          grad.addColorStop(0, 'rgba(15, 23, 42, 0.14)')
          grad.addColorStop(1, 'rgba(15, 23, 42, 0)')
          hCtx.fillStyle = grad
          hCtx.fillRect(headerWidthPx, 0, shadowPad, viewportH)

          this.drawStaffLinesSpan(hCtx, 0, headerWidthPx, scale, snappedScoreTop, dpr, inkColor)

          for (const { symbol, leftCss } of header.symbols) {
            hCtx.save()
            hCtx.translate((leftCss - symbol.minXCss) * scale, snappedScoreTop)
            hCtx.scale(scale, scale)
            this.drawOps(hCtx, symbol.ops, inkColor)
            hCtx.restore()
          }

          if (bpmLabel) {
            const topLine = this.parsed.staffLinesCss[0] ?? 0
            const bpmTopCss = Math.max(0, topLine - 36)
            hCtx.save()
            hCtx.translate(0, snappedScoreTop)
            hCtx.scale(scale, scale)
            hCtx.fillStyle = inkColor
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

  hasPendingTiles(
    viewportW: number,
    scale: number,
    scrollX: number,
    dpr: number,
    inkColor = DEFAULT_SHEET_RENDER_THEME.inkColor,
  ): boolean {
    if (this.inFlight.size > 0) return true
    const maxTileIdx = Math.max(0, Math.ceil(this.parsed.widthCss / TILE_SCORE_WIDTH_CSS) - 1)
    const qScale = this.quantizeScale(scale)
    const visibleLeftCss = Math.max(0, scrollX / scale)
    const visibleRightCss = Math.min(this.parsed.widthCss, (viewportW + scrollX) / scale)
    const tileStart = Math.max(0, Math.floor(visibleLeftCss / TILE_SCORE_WIDTH_CSS))
    const tileEnd = Math.min(maxTileIdx, Math.floor(visibleRightCss / TILE_SCORE_WIDTH_CSS))
    for (let idx = tileStart; idx <= tileEnd; idx += 1) {
      if (!this.tileCache.has(this.tileKey(idx, qScale, dpr, inkColor))) return true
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
