import type { Canvas2DContext } from './hitLineRenderer'
import { drawPatternOverlay } from './surfacePatterns'
import type { FallingNoteStyleKind, ThemeFallingNoteStyle } from '../theme/themeTypes'

export interface FallingNoteSpriteOptions {
  color: string
  blackKey?: boolean
  outline?: boolean
  softBevel?: boolean
  /** Device pixels per CSS pixel; masters are painted at this scale so blits stay crisp. */
  scale?: number
  theme?: Partial<ThemeFallingNoteStyle>
  glowColor?: string
  patternOrigin?: { x: number; y: number }
  overlayImage?: HTMLImageElement | null
  overlayImageKey?: string
}

const PAD = 8
const RADIUS_WHITE = 5
const RADIUS_BLACK = 4
const BLACK_KEY_DARKEN = 0.72
const WHITE_KEY_BRIGHTEN = 1.25

function parseColorRgb(hex: string): [number, number, number] | null {
  const s = hex.trim()
  if (/^#[\da-f]{6}$/i.test(s)) {
    const v = Number.parseInt(s.slice(1), 16)
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
  }
  if (/^#[\da-f]{3}$/i.test(s)) {
    return [
      Number.parseInt(s[1] + s[1], 16),
      Number.parseInt(s[2] + s[2], 16),
      Number.parseInt(s[3] + s[3], 16),
    ]
  }
  return null
}

function rgbToHex(r: number, g: number, b: number): string {
  const cr = Math.max(0, Math.min(255, Math.round(r)))
  const cg = Math.max(0, Math.min(255, Math.round(g)))
  const cb = Math.max(0, Math.min(255, Math.round(b)))
  return `#${((1 << 24) | (cr << 16) | (cg << 8) | cb).toString(16).slice(1)}`
}

function adjustHex(hex: string, factor: number): string {
  const rgb = parseColorRgb(hex)
  if (!rgb) return hex
  return rgbToHex(rgb[0] * factor, rgb[1] * factor, rgb[2] * factor)
}

function mixHex(baseHex: string, tintHex: string, strength: number): string {
  const a = parseColorRgb(baseHex)
  const b = parseColorRgb(tintHex)
  if (!a || !b || strength <= 0) return baseHex
  const t = Math.max(0, Math.min(1, strength))
  return rgbToHex(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)
}

function rgbaFromHex(hex: string, alpha: number): string {
  const rgb = parseColorRgb(hex)
  if (!rgb) return hex
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${Math.max(0, Math.min(1, alpha)).toFixed(3)})`
}

function shiftHueHex(hex: string, deg: number): string {
  const rgb = parseColorRgb(hex)
  if (!rgb) return hex
  const rad = (deg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const r = rgb[0], g = rgb[1], b = rgb[2]
  const nr = (0.213 + 0.787 * cos - 0.213 * sin) * r + (0.715 - 0.715 * cos - 0.715 * sin) * g + (0.072 - 0.072 * cos + 0.928 * sin) * b
  const ng = (0.213 - 0.213 * cos + 0.143 * sin) * r + (0.715 + 0.285 * cos + 0.14 * sin) * g + (0.072 - 0.072 * cos - 0.283 * sin) * b
  const nb = (0.213 - 0.213 * cos - 0.787 * sin) * r + (0.715 - 0.715 * cos + 0.715 * sin) * g + (0.072 + 0.928 * cos + 0.072 * sin) * b
  return rgbToHex(nr, ng, nb)
}

function resolveNoteColor(options: FallingNoteSpriteOptions): string {
  const base = options.blackKey ? adjustHex(options.color, BLACK_KEY_DARKEN) : adjustHex(options.color, WHITE_KEY_BRIGHTEN)
  const tint = options.theme?.colorTint
  const strength = options.theme?.tintStrength ?? 0
  if (tint && strength > 0) return mixHex(base, tint, strength)
  return base
}

function themeSignature(options: FallingNoteSpriteOptions): string {
  const t = options.theme
  if (!t) return 'classic'
  return [
    t.style ?? 'classic',
    t.cornerRadius ?? '',
    t.opacity ?? 1,
    t.glowIntensity ?? 0,
    t.colorTint ?? '',
    t.tintStrength ?? 0,
    t.borderColor ?? '',
    t.borderWidth ?? 0,
    t.pattern ?? 'none',
    t.patternOpacity ?? 0,
    t.patternColor ?? '',
    t.overlayImage?.opacity ?? 0,
    options.overlayImageKey ?? '',
    options.glowColor ?? '',
  ].join(',')
}

// ponytail: nine-part master is assembled once per key width, then drawn as three
// vertical slices when note height varies; upgrade only if widths vary each frame.
const MASTER_W = 48
const MASTER_H = 64
const SHORT_H = 24
const CORNER = 8

function spriteKey(options: FallingNoteSpriteOptions, rw: number, tall: boolean, scale: number) {
  return `${options.color}|${options.blackKey ? 'b' : 'w'}|${options.outline ? 'o' : 'n'}|${options.softBevel ? 's' : 'f'}|${rw}|${tall ? 't' : 's'}|${scale}|${themeSignature(options)}`
}

function stableSpriteKey(options: FallingNoteSpriteOptions, rw: number, rh: number, scale: number) {
  return `${options.color}|${options.blackKey ? 'b' : 'w'}|${options.outline ? 'o' : 'n'}|${options.softBevel ? 's' : 'f'}|${rw}x${rh}|${scale}|${themeSignature(options)}`
}

function roundedRectPath(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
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

function drawCoverImage(
  ctx: Canvas2DContext,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  opacity: number,
) {
  if (!img.naturalWidth || !img.naturalHeight || opacity <= 0) return
  const imgRatio = img.naturalWidth / img.naturalHeight
  const boxRatio = w / Math.max(1, h)
  let dw = w
  let dh = h
  let dx = x
  let dy = y
  if (imgRatio > boxRatio) {
    dw = h * imgRatio
    dx = x + (w - dw) / 2
  } else {
    dh = w / imgRatio
    dy = y + (h - dh) / 2
  }
  ctx.save()
  ctx.globalAlpha *= Math.max(0, Math.min(1, opacity))
  ctx.drawImage(img, dx, dy, dw, dh)
  ctx.restore()
}

function paintNoteBody(
  ctx: Canvas2DContext,
  options: FallingNoteSpriteOptions,
  x: number,
  y: number,
  w: number,
  h: number,
  s: number,
) {
  const t = options.theme
  const style: FallingNoteStyleKind = t?.style ?? 'classic'
  const baseColor = resolveNoteColor(options)
  const noteOpacity = Math.max(0.25, Math.min(1, t?.opacity ?? 1))
  const glowIntensity = Math.max(0, Math.min(1.5, t?.glowIntensity ?? 0.55))
  const defaultRadius = options.blackKey ? RADIUS_BLACK : RADIUS_WHITE
  const radius = (t?.cornerRadius !== undefined ? (options.blackKey ? Math.max(0, t.cornerRadius - 1) : t.cornerRadius) : defaultRadius) * s
  const innerInset = Math.max(0.5, s)
  const glowCol = options.glowColor && options.glowColor.trim() ? options.glowColor.trim() : baseColor

  ctx.save()
  ctx.globalAlpha = noteOpacity

  // 1) Outer shadow / glow halo
  ctx.save()
  if (style === 'neon' || style === 'aurora' || style === 'crystal' || style === 'outline') {
    const blurBase = style === 'neon' ? 6.5 : style === 'outline' ? 5.5 : 4.2
    ctx.shadowColor = rgbaFromHex(glowCol, Math.min(0.9, 0.35 + glowIntensity * 0.4))
    ctx.shadowBlur = blurBase * (0.4 + glowIntensity * 0.7) * s
    ctx.shadowOffsetX = 0
    ctx.shadowOffsetY = 0
  } else {
    ctx.shadowColor = 'rgba(0,0,0,0.36)'
    ctx.shadowBlur = 3.2 * s
    ctx.shadowOffsetX = 2.5 * s
    ctx.shadowOffsetY = 3 * s
  }
  roundedRectPath(ctx, x, y, w, h, radius)
  if (style === 'outline') {
    ctx.fillStyle = rgbaFromHex(baseColor, 0.16)
    ctx.fill()
  } else if (style === 'glass') {
    ctx.fillStyle = rgbaFromHex(baseColor, 0.62)
    ctx.fill()
  } else {
    ctx.fillStyle = baseColor
    ctx.fill()
  }
  ctx.restore()

  // 2) Material body finish clipped to the rounded silhouette
  ctx.save()
  roundedRectPath(ctx, x, y, w, h, radius)
  ctx.clip()

  if (style === 'classic') {
    const bevel = ctx.createLinearGradient(x, y, options.softBevel ? x : x + w, y + h)
    if (options.softBevel) {
      bevel.addColorStop(0, 'rgba(255,255,255,0.12)')
      bevel.addColorStop(0.32, 'rgba(255,255,255,0.03)')
      bevel.addColorStop(1, 'rgba(0,0,0,0.28)')
    } else {
      bevel.addColorStop(0, 'rgba(255,255,255,0.15)')
      bevel.addColorStop(0.22, 'rgba(255,255,255,0.04)')
      bevel.addColorStop(0.58, 'rgba(0,0,0,0)')
      bevel.addColorStop(1, 'rgba(0,0,0,0.38)')
    }
    ctx.fillStyle = bevel
    ctx.fillRect(x, y, w, h)
    if (!options.softBevel) {
      roundedRectPath(ctx, x + innerInset, y + innerInset, Math.max(0, w - innerInset * 2), Math.max(1, 1.5 * s), s)
      ctx.fillStyle = 'rgba(255,255,255,0.12)'
      ctx.fill()
    }
  } else if (style === 'neon') {
    const core = ctx.createLinearGradient(x, y, x + w, y)
    core.addColorStop(0, rgbaFromHex(baseColor, 0.95))
    core.addColorStop(0.5, mixHex(baseColor, '#ffffff', 0.42))
    core.addColorStop(1, rgbaFromHex(baseColor, 0.95))
    ctx.fillStyle = core
    ctx.fillRect(x, y, w, h)
    const sheen = ctx.createLinearGradient(x, y, x, y + h)
    sheen.addColorStop(0, 'rgba(255,255,255,0.4)')
    sheen.addColorStop(0.35, 'rgba(255,255,255,0.05)')
    sheen.addColorStop(1, 'rgba(0,0,0,0.2)')
    ctx.fillStyle = sheen
    ctx.fillRect(x, y, w, h)
  } else if (style === 'glass') {
    const glass = ctx.createLinearGradient(x, y, x + w, y + h)
    glass.addColorStop(0, 'rgba(255,255,255,0.42)')
    glass.addColorStop(0.28, 'rgba(255,255,255,0.1)')
    glass.addColorStop(0.7, 'rgba(255,255,255,0.02)')
    glass.addColorStop(1, 'rgba(255,255,255,0.22)')
    ctx.fillStyle = glass
    ctx.fillRect(x, y, w, h)
    // Specular diagonal ribbon
    ctx.fillStyle = 'rgba(255,255,255,0.26)'
    ctx.beginPath()
    ctx.moveTo(x + w * 0.14, y)
    ctx.lineTo(x + w * 0.38, y)
    ctx.lineTo(x + w * 0.18, y + h)
    ctx.lineTo(x + w * 0.02, y + h)
    ctx.closePath()
    ctx.fill()
  } else if (style === 'chrome') {
    const metal = ctx.createLinearGradient(x, y, x + w, y)
    metal.addColorStop(0, adjustHex(baseColor, 0.38))
    metal.addColorStop(0.22, mixHex(baseColor, '#ffffff', 0.55))
    metal.addColorStop(0.45, adjustHex(baseColor, 0.5))
    metal.addColorStop(0.68, mixHex(baseColor, '#ffffff', 0.72))
    metal.addColorStop(1, adjustHex(baseColor, 0.32))
    ctx.fillStyle = metal
    ctx.fillRect(x, y, w, h)
    const band = ctx.createLinearGradient(x, y, x, y + h)
    band.addColorStop(0, 'rgba(255,255,255,0.34)')
    band.addColorStop(0.48, 'rgba(0,0,0,0.08)')
    band.addColorStop(0.52, 'rgba(255,255,255,0.22)')
    band.addColorStop(1, 'rgba(0,0,0,0.32)')
    ctx.fillStyle = band
    ctx.fillRect(x, y, w, h)
  } else if (style === 'aurora') {
    const shiftA = shiftHueHex(baseColor, 42)
    const shiftB = shiftHueHex(baseColor, -36)
    const grad = ctx.createLinearGradient(x, y, x + w, y + h)
    grad.addColorStop(0, shiftA)
    grad.addColorStop(0.46, baseColor)
    grad.addColorStop(0.78, shiftB)
    grad.addColorStop(1, mixHex(shiftA, '#ffffff', 0.32))
    ctx.fillStyle = grad
    ctx.fillRect(x, y, w, h)
    const gloss = ctx.createLinearGradient(x, y, x, y + h)
    gloss.addColorStop(0, 'rgba(255,255,255,0.28)')
    gloss.addColorStop(0.5, 'rgba(255,255,255,0.04)')
    gloss.addColorStop(1, 'rgba(0,0,0,0.22)')
    ctx.fillStyle = gloss
    ctx.fillRect(x, y, w, h)
  } else if (style === 'crystal') {
    const dark = adjustHex(baseColor, 0.42)
    const mid = adjustHex(baseColor, 0.84)
    const bright = mixHex(baseColor, '#ffffff', 0.66)
    const rimLight = mixHex(baseColor, '#ffffff', 0.82)
    const bev = Math.min(w * 0.28, h * 0.34, 7 * s)
    // Outer gem crown base
    const baseGrad = ctx.createLinearGradient(x, y, x + w, y + h)
    baseGrad.addColorStop(0, bright)
    baseGrad.addColorStop(0.5, mid)
    baseGrad.addColorStop(1, dark)
    ctx.fillStyle = baseGrad
    ctx.fillRect(x, y, w, h)
    // Fixed-size top/left lit crown bevels
    ctx.fillStyle = 'rgba(255,255,255,0.42)'
    ctx.beginPath()
    ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w - bev, y + bev); ctx.lineTo(x + bev, y + bev)
    ctx.closePath(); ctx.fill()
    ctx.fillStyle = 'rgba(255,255,255,0.22)'
    ctx.beginPath()
    ctx.moveTo(x, y); ctx.lineTo(x + bev, y + bev); ctx.lineTo(x + bev, y + h - bev); ctx.lineTo(x, y + h)
    ctx.closePath(); ctx.fill()
    // Fixed-size bottom/right shadow crown bevels
    ctx.fillStyle = 'rgba(0,0,0,0.26)'
    ctx.beginPath()
    ctx.moveTo(x + w, y); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - bev, y + h - bev); ctx.lineTo(x + w - bev, y + bev)
    ctx.closePath(); ctx.fill()
    ctx.fillStyle = 'rgba(0,0,0,0.34)'
    ctx.beginPath()
    ctx.moveTo(x, y + h); ctx.lineTo(x + bev, y + h - bev); ctx.lineTo(x + w - bev, y + h - bev); ctx.lineTo(x + w, y + h)
    ctx.closePath(); ctx.fill()
    // Inner gem table with crisp diagonal specular cut
    const tx = x + bev, ty = y + bev
    const tw = Math.max(0, w - bev * 2), th = Math.max(0, h - bev * 2)
    if (tw > 1 && th > 1) {
      const tableGrad = ctx.createLinearGradient(tx, ty, tx + tw, ty + th)
      tableGrad.addColorStop(0, mixHex(baseColor, '#ffffff', 0.36))
      tableGrad.addColorStop(0.5, mid)
      tableGrad.addColorStop(1, adjustHex(baseColor, 0.62))
      ctx.fillStyle = tableGrad
      ctx.fillRect(tx, ty, tw, th)
      ctx.strokeStyle = rgbaFromHex(rimLight, 0.55)
      ctx.lineWidth = Math.max(0.75, 0.9 * s)
      ctx.strokeRect(tx, ty, tw, th)
    }
    // Fixed-size corner facet cuts
    ctx.strokeStyle = rgbaFromHex(rimLight, 0.45)
    ctx.lineWidth = Math.max(0.75, 0.85 * s)
    ctx.beginPath()
    ctx.moveTo(x, y); ctx.lineTo(tx, ty)
    ctx.moveTo(x + w, y); ctx.lineTo(tx + tw, ty)
    ctx.moveTo(x, y + h); ctx.lineTo(tx, ty + th)
    ctx.moveTo(x + w, y + h); ctx.lineTo(tx + tw, ty + th)
    ctx.stroke()
  } else if (style === 'marble') {
    const base = ctx.createLinearGradient(x, y, x + w, y + h)
    base.addColorStop(0, mixHex(baseColor, '#ffffff', 0.14))
    base.addColorStop(0.55, adjustHex(baseColor, 0.86))
    base.addColorStop(1, adjustHex(baseColor, 0.56))
    ctx.fillStyle = base
    ctx.fillRect(x, y, w, h)
    drawPatternOverlay(ctx, 'marble', mixHex(baseColor, '#ffffff', 0.78), 0.42, x, y, w, h)
    const satin = ctx.createLinearGradient(x, y, x, y + h)
    satin.addColorStop(0, 'rgba(255,255,255,0.2)')
    satin.addColorStop(1, 'rgba(0,0,0,0.22)')
    ctx.fillStyle = satin
    ctx.fillRect(x, y, w, h)
  }

  // 3) Procedural pattern overlay
  if (t?.pattern && t.pattern !== 'none' && (t.patternOpacity ?? 0) > 0) {
    drawPatternOverlay(ctx, t.pattern, t.patternColor || '#ffffff', t.patternOpacity ?? 0, x, y, w, h, options.patternOrigin?.x, options.patternOrigin?.y)
  }

  // 4) Custom image overlay
  if (options.overlayImage && t?.overlayImage && t.overlayImage.kind !== 'none' && t.overlayImage.opacity > 0) {
    drawCoverImage(ctx, options.overlayImage, x, y, w, h, t.overlayImage.opacity)
  }

  ctx.restore()

  // 5) Crisp borders & style rims
  if (style === 'outline') {
    ctx.lineWidth = Math.max(1.5 * s, (t?.borderWidth || 2) * s)
    ctx.strokeStyle = t?.borderWidth && t.borderWidth > 0 && t.borderColor ? t.borderColor : mixHex(baseColor, '#ffffff', 0.42)
    roundedRectPath(ctx, x + ctx.lineWidth * 0.5, y + ctx.lineWidth * 0.5, Math.max(0, w - ctx.lineWidth), Math.max(0, h - ctx.lineWidth), Math.max(0, radius - ctx.lineWidth * 0.5))
    ctx.stroke()
  } else if (t?.borderWidth && t.borderWidth > 0) {
    ctx.lineWidth = t.borderWidth * s
    ctx.strokeStyle = t.borderColor || 'rgba(255,255,255,0.5)'
    roundedRectPath(ctx, x + ctx.lineWidth * 0.5, y + ctx.lineWidth * 0.5, Math.max(0, w - ctx.lineWidth), Math.max(0, h - ctx.lineWidth), Math.max(0, radius - ctx.lineWidth * 0.5))
    ctx.stroke()
  } else if (style === 'neon' || style === 'glass' || style === 'crystal') {
    ctx.lineWidth = Math.max(1, 1.15 * s)
    ctx.strokeStyle = style === 'glass' ? 'rgba(255,255,255,0.58)' : rgbaFromHex(mixHex(baseColor, '#ffffff', 0.55), 0.72)
    roundedRectPath(ctx, x + 0.5 * s, y + 0.5 * s, Math.max(0, w - s), Math.max(0, h - s), Math.max(0, radius - 0.5 * s))
    ctx.stroke()
  } else if (options.outline) {
    ctx.lineWidth = Math.max(1, s)
    ctx.strokeStyle = 'rgba(0,0,0,0.32)'
    roundedRectPath(ctx, x, y, w, h, radius)
    ctx.stroke()
  }

  ctx.restore()
}

function paintMaster(options: FallingNoteSpriteOptions, rw: number, mh: number, scale: number): HTMLCanvasElement | OffscreenCanvas {
  const s = scale
  const RW = Math.max(1, Math.round(rw * s))
  const MH = Math.max(1, Math.round(mh * s))
  const pad = Math.ceil(PAD * s)
  const cw = RW + pad * 2
  const ch = MH + pad * 2
  const canvas = typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(cw, ch)
    : (() => { const c = document.createElement('canvas'); c.width = cw; c.height = ch; return c })()
  const ctx = canvas.getContext('2d') as Canvas2DContext | null
  if (!ctx) return canvas
  paintNoteBody(ctx, options, pad, pad, RW, MH, s)
  return canvas
}

export function paintFallingNoteDirect(ctx: Canvas2DContext, options: FallingNoteSpriteOptions, x: number, y: number, w: number, h: number) {
  paintNoteBody(ctx, options, x, y, w, h, 1)
}

const spriteCache = new Map<string, HTMLCanvasElement | OffscreenCanvas>()

function getMasterSprite(options: FallingNoteSpriteOptions, rw: number, tall: boolean, scale: number) {
  const key = spriteKey(options, rw, tall, scale)
  const cached = spriteCache.get(key)
  if (cached) return cached
  const baseKey = spriteKey(options, MASTER_W, tall, scale)
  let base = spriteCache.get(baseKey)
  if (!base) {
    base = paintMaster(options, MASTER_W, tall ? MASTER_H : SHORT_H, scale)
    if (spriteCache.size > 256) spriteCache.clear()
    spriteCache.set(baseKey, base)
  }
  if (rw === MASTER_W) return base
  const pad = Math.ceil(PAD * scale)
  const width = Math.max(1, Math.round(rw * scale)) + 2 * pad
  const canvas = typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(width, base.height)
    : (() => { const c = document.createElement('canvas'); c.width = width; c.height = base.height; return c })()
  const ctx = canvas.getContext('2d') as Canvas2DContext | null
  if (ctx) {
    const tRadius = options.theme?.cornerRadius
    const defaultR = options.blackKey ? RADIUS_BLACK : RADIUS_WHITE
    const sourceCap = pad + (tRadius !== undefined ? (options.blackKey ? Math.max(0, tRadius - 1) : tRadius) : defaultR) * scale
    const verticalCap = pad + CORNER * scale
    const targetCap = Math.min(sourceCap, width / 2)
    const rows = [0, verticalCap, base.height - verticalCap, base.height]
    const columns = [0, sourceCap, base.width - sourceCap, base.width]
    const targetColumns = [0, targetCap, width - targetCap, width]
    for (let row = 0; row < 3; row += 1) {
      for (let column = 0; column < 3; column += 1) {
        const segmentWidth = targetColumns[column + 1] - targetColumns[column]
        if (segmentWidth <= 0) continue
        ctx.drawImage(base, columns[column], rows[row], columns[column + 1] - columns[column], rows[row + 1] - rows[row], targetColumns[column], rows[row], segmentWidth, rows[row + 1] - rows[row])
      }
    }
  }
  if (spriteCache.size > 256) spriteCache.clear()
  spriteCache.set(key, canvas)
  return canvas
}

// Stable full-size sprites for realtime views: falling notes keep fixed w/h while only
// x/y move (only notes crossing the hit line resize), so a baked exact-size sprite gives
// one 1:1 blit per note with corners pixel-identical to direct paint. Notes whose size
// changed since last frame use the direct-paint fallback, so the cache never thrashes.
const stableSpriteCache = new Map<string, HTMLCanvasElement | OffscreenCanvas>()
const lastSizeById = new Map<string, string>()

function padCss(scale: number) {
  return Math.ceil(PAD * scale) / scale
}

export function drawStableFallingNoteSprite(
  ctx: Canvas2DContext,
  options: FallingNoteSpriteOptions,
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
  fallback: () => void,
) {
  const scale = options.scale && options.scale > 0 ? options.scale : 1
  const scaleQ = Math.round(scale * 100) / 100
  const rw = Math.max(1, Math.round(w))
  const rh = Math.max(1, Math.round(h))
  const key = stableSpriteKey(options, rw, rh, scaleQ)
  if (lastSizeById.get(id) !== key) {
    lastSizeById.set(id, key)
    if (lastSizeById.size > 4096) {
      const oldest = lastSizeById.keys().next().value
      if (oldest !== undefined) lastSizeById.delete(oldest)
    }
    fallback()
    return
  }
  let sprite = stableSpriteCache.get(key)
  if (!sprite) {
    sprite = paintMaster(options, rw, rh, scale)
    if (stableSpriteCache.size > 512) stableSpriteCache.clear()
    stableSpriteCache.set(key, sprite)
  }
  const p = padCss(scale)
  ctx.drawImage(sprite, Math.round(x) - p, Math.round(y) - p, rw + p * 2, rh + p * 2)
}

// 3-slice vertical for offline export: top cap + stretched middle + bottom cap.
// Width 1:1, corners intact.
export function drawFallingNoteSprite(
  ctx: Canvas2DContext,
  options: FallingNoteSpriteOptions,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const scale = options.scale && options.scale > 0 ? options.scale : 1
  const rw = Math.max(1, Math.round(w))
  const rh = Math.max(1, Math.round(h))
  const tall = rh >= CORNER * 2 + 4
  const sprite = getMasterSprite(options, rw, tall, Math.round(scale * 100) / 100)
  const sw = sprite.width
  const c = CORNER * scale + Math.ceil(PAD * scale)
  const dx = Math.round(x) - Math.ceil(PAD * scale) / scale
  const dy = Math.round(y) - Math.ceil(PAD * scale) / scale
  const dw = rw + (Math.ceil(PAD * scale) / scale) * 2
  const dh = rh + (Math.ceil(PAD * scale) / scale) * 2
  // ponytail: note shorter than both caps — single scaled blit, avoids crushed 3-slice math.
  if (dh < (c / scale) * 2 + 1) {
    ctx.drawImage(sprite, dx, dy, dw, dh)
    return
  }
  const srcMidH = Math.max(1, sprite.height - c * 2)
  const midH = Math.max(1, dh - (c / scale) * 2)
  const capH = c / scale
  ctx.drawImage(sprite, 0, 0, sw, c, dx, dy, dw, capH)
  ctx.drawImage(sprite, 0, c, sw, srcMidH, dx, dy + capH, dw, midH)
  ctx.drawImage(sprite, 0, c + srcMidH, sw, c, dx, dy + capH + midH, dw, capH)
}
