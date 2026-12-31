import type { SurfacePatternKind } from '../theme/themeTypes'

type PatternCanvas = HTMLCanvasElement | OffscreenCanvas
type PatternCtx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

const patternCache = new Map<string, PatternCanvas>()
const MAX_PATTERN_CACHE = 48

function makeTile(size: number): { canvas: PatternCanvas; ctx: PatternCtx | null } {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(size, size)
    return { canvas, ctx: canvas.getContext('2d') as PatternCtx | null }
  }
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  return { canvas, ctx: canvas.getContext('2d') }
}

function drawSakuraPetal(ctx: PatternCtx, cx: number, cy: number, r: number, angle: number) {
  ctx.save()
  ctx.translate(cx, cy)
  ctx.rotate(angle)
  ctx.beginPath()
  ctx.moveTo(0, r * 0.5)
  ctx.bezierCurveTo(-r * 0.9, r * 0.1, -r * 0.85, -r * 0.95, 0, -r)
  ctx.bezierCurveTo(r * 0.85, -r * 0.95, r * 0.9, r * 0.1, 0, r * 0.5)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

function drawStar5(ctx: PatternCtx, cx: number, cy: number, outerR: number, innerR: number) {
  ctx.beginPath()
  for (let i = 0; i < 10; i += 1) {
    const angle = (Math.PI / 5) * i - Math.PI / 2
    const r = i % 2 === 0 ? outerR : innerR
    const x = cx + Math.cos(angle) * r
    const y = cy + Math.sin(angle) * r
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.closePath()
  ctx.fill()
}

function paintPatternTile(kind: Exclude<SurfacePatternKind, 'none'>, color: string): PatternCanvas | null {
  if (typeof document === 'undefined' && typeof OffscreenCanvas === 'undefined') return null
  const size = kind === 'carbon' || kind === 'dots' ? 24 : kind === 'stripes' || kind === 'grid' ? 28 : 64
  const { canvas, ctx } = makeTile(size)
  if (!ctx) return null

  ctx.clearRect(0, 0, size, size)
  ctx.fillStyle = color
  ctx.strokeStyle = color
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  switch (kind) {
    case 'wood': {
      ctx.lineWidth = 1.15
      for (let y = 4; y < size; y += 7) {
        ctx.globalAlpha = y % 14 === 4 ? 0.55 : 0.3
        ctx.beginPath()
        ctx.moveTo(0, y)
        ctx.bezierCurveTo(size * 0.3, y + Math.sin(y) * 2.6, size * 0.65, y - Math.cos(y) * 2.6, size, y)
        ctx.stroke()
      }
      ctx.globalAlpha = 0.22
      ctx.beginPath()
      ctx.ellipse(26, 22, 10, 3.2, 0.12, 0, Math.PI * 2)
      ctx.stroke()
      break
    }
    case 'marble': {
      ctx.lineWidth = 1.4
      ctx.globalAlpha = 0.52
      ctx.beginPath()
      ctx.moveTo(0, 12)
      ctx.bezierCurveTo(18, 22, 28, 6, 44, 30)
      ctx.bezierCurveTo(52, 42, 58, 36, 64, 52)
      ctx.stroke()

      ctx.lineWidth = 0.85
      ctx.globalAlpha = 0.34
      ctx.beginPath()
      ctx.moveTo(8, 0)
      ctx.bezierCurveTo(16, 24, 34, 38, 64, 46)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(0, 48)
      ctx.bezierCurveTo(22, 34, 42, 54, 64, 24)
      ctx.stroke()
      break
    }
    case 'carbon': {
      const half = size / 2
      ctx.globalAlpha = 0.55
      ctx.fillRect(0, 0, half, half)
      ctx.fillRect(half, half, half, half)
      ctx.globalAlpha = 0.22
      ctx.fillRect(half, 0, half, half)
      ctx.fillRect(0, half, half, half)
      break
    }
    case 'sakura': {
      ctx.globalAlpha = 0.68
      drawSakuraPetal(ctx, 18, 18, 7, 0.4)
      drawSakuraPetal(ctx, 48, 44, 6.5, -0.55)
      ctx.globalAlpha = 0.42
      drawSakuraPetal(ctx, 46, 14, 4.8, 1.1)
      drawSakuraPetal(ctx, 14, 48, 5, -1.2)
      ctx.beginPath()
      ctx.arc(32, 32, 1.6, 0, Math.PI * 2)
      ctx.fill()
      break
    }
    case 'frost': {
      ctx.lineWidth = 1.15
      const drawCrystal = (cx: number, cy: number, r: number, alpha: number) => {
        ctx.save()
        ctx.translate(cx, cy)
        ctx.globalAlpha = alpha
        for (let i = 0; i < 6; i += 1) {
          ctx.rotate(Math.PI / 3)
          ctx.beginPath()
          ctx.moveTo(0, 0)
          ctx.lineTo(0, -r)
          ctx.moveTo(0, -r * 0.55)
          ctx.lineTo(-r * 0.26, -r * 0.8)
          ctx.moveTo(0, -r * 0.55)
          ctx.lineTo(r * 0.26, -r * 0.8)
          ctx.stroke()
        }
        ctx.restore()
      }
      drawCrystal(20, 20, 10, 0.62)
      drawCrystal(48, 48, 8, 0.48)
      ctx.globalAlpha = 0.45
      ctx.beginPath()
      ctx.arc(48, 16, 1.5, 0, Math.PI * 2)
      ctx.arc(14, 48, 1.2, 0, Math.PI * 2)
      ctx.fill()
      break
    }
    case 'gold-filigree': {
      ctx.lineWidth = 1.15
      ctx.globalAlpha = 0.58
      ctx.beginPath()
      ctx.arc(32, 32, 16, 0, Math.PI * 2)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(0, 32)
      ctx.quadraticCurveTo(16, 10, 32, 0)
      ctx.quadraticCurveTo(48, 10, 64, 32)
      ctx.quadraticCurveTo(48, 54, 32, 64)
      ctx.quadraticCurveTo(16, 54, 0, 32)
      ctx.stroke()
      ctx.globalAlpha = 0.42
      drawStar5(ctx, 32, 32, 5, 2)
      break
    }
    case 'stripes': {
      ctx.lineWidth = 4
      ctx.globalAlpha = 0.5
      ctx.beginPath()
      ctx.moveTo(-size, size)
      ctx.lineTo(size, -size)
      ctx.moveTo(0, size * 2)
      ctx.lineTo(size * 2, 0)
      ctx.moveTo(0, size)
      ctx.lineTo(size, 0)
      ctx.stroke()
      break
    }
    case 'dots': {
      ctx.globalAlpha = 0.65
      ctx.beginPath()
      ctx.arc(6, 6, 2.2, 0, Math.PI * 2)
      ctx.arc(18, 18, 2.2, 0, Math.PI * 2)
      ctx.fill()
      break
    }
    case 'grid': {
      ctx.lineWidth = 1
      ctx.globalAlpha = 0.5
      ctx.beginPath()
      ctx.moveTo(0.5, 0)
      ctx.lineTo(0.5, size)
      ctx.moveTo(0, 0.5)
      ctx.lineTo(size, 0.5)
      ctx.stroke()
      break
    }
    case 'diamonds': {
      ctx.lineWidth = 1
      ctx.globalAlpha = 0.3
      ctx.beginPath()
      ctx.moveTo(32, 1)
      ctx.lineTo(63, 32)
      ctx.lineTo(32, 63)
      ctx.lineTo(1, 32)
      ctx.closePath()
      ctx.stroke()
      ctx.globalAlpha = 0.55
      ctx.beginPath()
      ctx.moveTo(32, 8)
      ctx.lineTo(56, 32)
      ctx.lineTo(32, 56)
      ctx.lineTo(8, 32)
      ctx.closePath()
      ctx.stroke()
      ctx.globalAlpha = 0.18
      ctx.beginPath()
      ctx.moveTo(32, 8)
      ctx.lineTo(32, 32)
      ctx.lineTo(8, 32)
      ctx.closePath()
      ctx.fill()
      ctx.beginPath()
      ctx.moveTo(32, 8)
      ctx.lineTo(56, 32)
      ctx.lineTo(32, 32)
      ctx.closePath()
      ctx.fill()
      ctx.globalAlpha = 0.72
      ctx.lineWidth = 0.8
      ctx.beginPath()
      ctx.moveTo(32, 16)
      ctx.lineTo(48, 32)
      ctx.lineTo(32, 48)
      ctx.lineTo(16, 32)
      ctx.closePath()
      ctx.stroke()
      ctx.globalAlpha = 0.5
      ctx.beginPath()
      ctx.moveTo(32, 21)
      ctx.lineTo(43, 32)
      ctx.lineTo(32, 43)
      ctx.lineTo(21, 32)
      ctx.closePath()
      ctx.fill()
      ctx.globalAlpha = 0.82
      drawStar5(ctx, 32, 32, 4.2, 1.7)
      break
    }
    case 'waves': {
      ctx.lineWidth = 1.35
      for (let y = 10; y < size; y += 16) {
        ctx.globalAlpha = y % 32 === 10 ? 0.58 : 0.34
        ctx.beginPath()
        ctx.moveTo(0, y)
        ctx.bezierCurveTo(16, y - 6, 32, y + 6, 48, y - 4)
        ctx.bezierCurveTo(54, y - 7, 60, y - 2, 64, y)
        ctx.stroke()
      }
      break
    }
    case 'stars': {
      ctx.globalAlpha = 0.72
      drawStar5(ctx, 16, 18, 5.5, 2.2)
      drawStar5(ctx, 48, 42, 4.6, 1.9)
      ctx.globalAlpha = 0.45
      drawStar5(ctx, 46, 14, 3.2, 1.3)
      ctx.beginPath()
      ctx.arc(20, 50, 1.8, 0, Math.PI * 2)
      ctx.arc(34, 30, 1.2, 0, Math.PI * 2)
      ctx.fill()
      break
    }
  }
  ctx.globalAlpha = 1
  return canvas
}

export function getSurfacePatternCanvas(kind: SurfacePatternKind, color: string): PatternCanvas | null {
  if (kind === 'none') return null
  const safeColor = color?.trim() || '#ffffff'
  const key = `${kind}|${safeColor}`
  const existing = patternCache.get(key)
  if (existing) return existing
  const tile = paintPatternTile(kind, safeColor)
  if (!tile) return null
  if (patternCache.size >= MAX_PATTERN_CACHE) {
    const oldest = patternCache.keys().next().value
    if (oldest !== undefined) patternCache.delete(oldest)
  }
  patternCache.set(key, tile)
  return tile
}

export function drawPatternOverlay(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  kind: SurfacePatternKind,
  color: string,
  opacity: number,
  x: number,
  y: number,
  w: number,
  h: number,
  originX = x,
  originY = y,
): void {
  if (kind === 'none' || opacity <= 0 || w <= 0 || h <= 0) return
  const tile = getSurfacePatternCanvas(kind, color)
  if (!tile) return
  const pattern = ctx.createPattern(tile as CanvasImageSource, 'repeat')
  if (!pattern) return
  pattern.setTransform({ e: originX, f: originY })
  ctx.save()
  ctx.globalAlpha = Math.max(0, Math.min(1, opacity))
  ctx.fillStyle = pattern
  ctx.fillRect(x, y, w, h)
  ctx.restore()
}
