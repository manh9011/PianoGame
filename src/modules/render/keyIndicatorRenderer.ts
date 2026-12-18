import type { KeyIndicatorShape } from '../../types/settings'
import { keyboardWhiteKeyTopOffset, type Canvas2DContext } from './hitLineRenderer'

export interface KeyIndicatorRect {
  x: number
  y?: number
  width: number
  height: number
  key: {
    black: boolean
  }
}

export type KeyIndicatorVariant = 'wait' | 'reached' | 'preview'

export interface KeyIndicatorGeometryInput {
  rect: KeyIndicatorRect
  variant?: KeyIndicatorVariant
  outlineThickness?: number
  sizeOffset?: number
  blackKeyYOffset?: number
  whiteKeyYOffset?: number
  labelSizeOffset?: number
}

export interface KeyIndicatorGeometry {
  cx: number
  cy: number
  radius: number
  outlineThickness: number
  fontSize: number
  maxTextWidth: number
}

export interface KeyIndicatorDrawOptions extends KeyIndicatorGeometryInput {
  color: string
  label?: string | null
  showLabel?: boolean
  shape?: KeyIndicatorShape
  alpha?: number
  isWaitHighlight?: boolean
}

export function clampKeyIndicatorOutlineThickness(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0
  return Math.max(0, Math.min(8, Math.round(value)))
}

export function clampKeyIndicatorSizeOffset(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0
  return Math.max(-6, Math.min(12, Math.round(value)))
}

export function clampKeyIndicatorYOffset(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0
  return Math.max(-35, Math.min(35, Math.round(value)))
}

export function computeKeyIndicatorGeometry(input: KeyIndicatorGeometryInput): KeyIndicatorGeometry {
  const { rect, variant = 'reached' } = input
  const isBlack = rect.key.black
  const rectY = rect.y ?? 0
  const cx = rect.x + rect.width / 2

  const baseRatio = variant === 'wait'
    ? (isBlack ? 0.52 : 0.5)
    : (isBlack ? 0.36 : 0.74)

  const yOffsetPercent = isBlack
    ? clampKeyIndicatorYOffset(input.blackKeyYOffset)
    : clampKeyIndicatorYOffset(input.whiteKeyYOffset)

  const minRatio = isBlack ? 0.12 : 0.15
  const maxRatio = isBlack ? 0.88 : 0.92
  const finalRatio = Math.max(minRatio, Math.min(maxRatio, baseRatio + yOffsetPercent / 100))
  const cy = rectY + rect.height * finalRatio

  const baseRadius = variant === 'wait'
    ? Math.max(5, Math.min(rect.width, rect.height) * (isBlack ? 0.22 : 0.16))
    : Math.max(1, Math.min(rect.width * 0.45, rect.height * (isBlack ? 0.18 : 0.09)))

  const sizeOffset = clampKeyIndicatorSizeOffset(input.sizeOffset)
  const minRadius = Math.max(3, Math.min(rect.width * 0.18, 5))
  const maxRadius = Math.max(minRadius, Math.min(rect.width * 0.48, rect.height * 0.36))
  const radius = Math.max(minRadius, Math.min(maxRadius, baseRadius + sizeOffset))

  const labelSizeOffset = input.labelSizeOffset ?? 0
  const baseFontSize = variant === 'wait'
    ? Math.max(9, radius * 1.4)
    : Math.max(7, isBlack ? 10 + labelSizeOffset : 14 + labelSizeOffset * 2)
  const fontSize = Math.max(6, Math.min(radius * 1.45, baseFontSize))

  return {
    cx,
    cy,
    radius,
    outlineThickness: clampKeyIndicatorOutlineThickness(input.outlineThickness),
    fontSize,
    maxTextWidth: radius * 1.85,
  }
}

function traceShapePath(
  ctx: Canvas2DContext,
  cx: number,
  cy: number,
  radius: number,
  shape: KeyIndicatorShape,
) {
  ctx.beginPath()
  if (shape === 'square') {
    const x = cx - radius
    const y = cy - radius
    const size = radius * 2
    const cornerRadius = Math.max(2, Math.min(radius * 0.35, radius))
    ctx.moveTo(x + cornerRadius, y)
    ctx.lineTo(x + size - cornerRadius, y)
    ctx.quadraticCurveTo(x + size, y, x + size, y + cornerRadius)
    ctx.lineTo(x + size, y + size - cornerRadius)
    ctx.quadraticCurveTo(x + size, y + size, x + size - cornerRadius, y + size)
    ctx.lineTo(x + cornerRadius, y + size)
    ctx.quadraticCurveTo(x, y + size, x, y + size - cornerRadius)
    ctx.lineTo(x, y + cornerRadius)
    ctx.quadraticCurveTo(x, y, x + cornerRadius, y)
    ctx.closePath()
    return
  }
  ctx.arc(cx, cy, radius, 0, Math.PI * 2)
}

/**
 * Draws a keyboard indicator badge (wait-mode target, reached-note label, or upcoming preview).
 * When outlineThickness is 0, the thick white outer ring is omitted and replaced with a soft drop shadow.
 */
export function drawKeyIndicatorBadge(ctx: Canvas2DContext, options: KeyIndicatorDrawOptions): KeyIndicatorGeometry {
  const geom = computeKeyIndicatorGeometry(options)
  const shape: KeyIndicatorShape = options.shape ?? 'circle'
  const alpha = options.alpha ?? 1
  if (alpha <= 0) return geom

  ctx.save()
  if (alpha < 1) {
    ctx.globalAlpha *= Math.max(0, Math.min(1, alpha))
  }

  if (geom.outlineThickness > 0) {
    traceShapePath(ctx, geom.cx, geom.cy, geom.radius + geom.outlineThickness, shape)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.82)'
    if (options.isWaitHighlight) {
      ctx.shadowColor = options.color
      ctx.shadowBlur = 14
    }
    ctx.fill()

    traceShapePath(ctx, geom.cx, geom.cy, geom.radius, shape)
    ctx.fillStyle = options.color
    ctx.shadowBlur = 0
    ctx.fill()

    ctx.lineWidth = options.isWaitHighlight ? Math.max(1.5, geom.radius * 0.18) : 1
    ctx.strokeStyle = options.isWaitHighlight
      ? 'rgba(0, 0, 0, 0.42)'
      : options.rect.key.black ? 'rgba(255, 255, 255, 0.85)' : 'rgba(17, 17, 17, 0.6)'
    ctx.stroke()
  } else {
    ctx.shadowColor = options.isWaitHighlight ? 'rgba(0, 0, 0, 0.55)' : 'rgba(0, 0, 0, 0.45)'
    ctx.shadowBlur = options.isWaitHighlight ? 8 : 6
    ctx.shadowOffsetX = 0
    ctx.shadowOffsetY = 2

    traceShapePath(ctx, geom.cx, geom.cy, geom.radius, shape)
    ctx.fillStyle = options.color
    ctx.fill()

    ctx.shadowColor = 'transparent'
    ctx.shadowBlur = 0
    ctx.shadowOffsetX = 0
    ctx.shadowOffsetY = 0

    ctx.lineWidth = 1
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.25)'
    ctx.stroke()
  }

  if (options.showLabel && options.label) {
    ctx.font = `700 ${geom.fontSize}px sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.miterLimit = 2
    ctx.lineWidth = geom.outlineThickness === 0 ? 2 : 2.5
    ctx.strokeStyle = geom.outlineThickness === 0 ? 'rgba(0, 0, 0, 0.82)' : '#111'
    ctx.fillStyle = '#fff'
    ctx.strokeText(options.label, geom.cx, geom.cy, geom.maxTextWidth)
    ctx.fillText(options.label, geom.cx, geom.cy, geom.maxTextWidth)
  }

  ctx.restore()
  return geom
}

export interface WaitKeyIndicatorOptions {
  rect: KeyIndicatorRect
  color: string
  sizeOffset?: number
  blackKeyYOffset?: number
  whiteKeyYOffset?: number
}

/**
 * Draws the Wait Mode target indicator as a clean textless colored dot
 * with a crisp white outer border and soft drop shadow.
 */
export function drawWaitKeyIndicator(ctx: Canvas2DContext, options: WaitKeyIndicatorOptions): KeyIndicatorGeometry {
  const geom = computeKeyIndicatorGeometry({
    rect: options.rect,
    variant: 'wait',
    sizeOffset: options.sizeOffset,
    blackKeyYOffset: options.blackKeyYOffset,
    whiteKeyYOffset: options.whiteKeyYOffset,
  })
  const dotRadius = Math.max(5.5, geom.radius)
  const borderWidth = Math.max(2, Math.min(3.5, dotRadius * 0.36))

  ctx.save()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.5)'
  ctx.shadowBlur = 7
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = 2

  ctx.beginPath()
  ctx.arc(geom.cx, geom.cy, dotRadius + borderWidth, 0, Math.PI * 2)
  ctx.fillStyle = '#ffffff'
  ctx.fill()

  ctx.shadowColor = 'transparent'
  ctx.shadowBlur = 0
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = 0

  ctx.beginPath()
  ctx.arc(geom.cx, geom.cy, dotRadius, 0, Math.PI * 2)
  ctx.fillStyle = options.color
  ctx.fill()
  ctx.restore()

  return {
    ...geom,
    radius: dotRadius,
  }
}

export type KeyTintVariant = 'preview' | 'wait'

export function computeKeyTintAlpha(rawAlpha: number, isBlack: boolean, variant: KeyTintVariant = 'preview'): number {
  const a = Math.max(0, Math.min(1, Number.isFinite(rawAlpha) ? rawAlpha : 0))
  if (a <= 0) return 0
  if (!isBlack) {
    return variant === 'wait'
      ? Math.max(0.22, Math.min(0.60, a * 0.72))
      : Math.max(0.10, Math.min(0.60, a * 0.62))
  }
  return variant === 'wait'
    ? Math.max(0.28, Math.min(0.68, a * 0.78))
    : Math.max(0.16, Math.min(0.66, a * 0.68))
}

function traceRoundedTintRect(ctx: Canvas2DContext, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + w - radius, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius)
  ctx.lineTo(x + w, y + h - radius)
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h)
  ctx.lineTo(x + radius, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius)
  ctx.lineTo(x, y + radius)
  ctx.quadraticCurveTo(x, y, x + radius, y)
  ctx.closePath()
}

export function drawWhiteKeyTint(
  ctx: Canvas2DContext,
  rect: KeyIndicatorRect,
  color: string,
  alpha: number,
  topOffset = keyboardWhiteKeyTopOffset(),
): void {
  if (alpha <= 0) return
  const drawX = rect.x + 0.75
  const drawY = (rect.y ?? 0) - topOffset + 0.5
  const drawWidth = Math.max(0, rect.width - 1.5)
  const drawHeight = Math.max(0, rect.height - 1 - drawY)
  if (drawWidth <= 0 || drawHeight <= 0) return

  ctx.save()
  ctx.globalAlpha *= Math.max(0, Math.min(1, alpha))
  traceRoundedTintRect(ctx, drawX, drawY, drawWidth, drawHeight, 3.5)
  ctx.fillStyle = color
  ctx.fill()
  ctx.restore()
}

export function drawBlackKeyTint(
  ctx: Canvas2DContext,
  rect: KeyIndicatorRect,
  color: string,
  alpha: number,
): void {
  if (alpha <= 0) return
  const slotX = Math.round(rect.x) + 0.5
  const slotY = Math.round(rect.y ?? 2) + 0.5
  const slotW = Math.max(10, Math.round(rect.width) - 1)
  const slotH = Math.max(24, Math.round(rect.height) - 1)
  const gapX = Math.max(2, Math.round(slotW * 0.09))
  const gapBottom = Math.max(2, Math.round(slotH * 0.025))
  const bx = slotX + gapX - 0.5
  const by = slotY
  const bw = Math.max(0, slotW - gapX * 2 + 1)
  const bh = Math.max(0, slotH - gapBottom + 2)
  if (bw <= 0 || bh <= 0) return

  ctx.save()
  ctx.globalAlpha *= Math.max(0, Math.min(1, alpha))
  traceRoundedTintRect(ctx, bx, by, bw, bh, 3)
  ctx.fillStyle = color
  ctx.fill()
  ctx.restore()
}
