import type { FallingNoteStyleKind, ThemeFallingNoteStyle } from '../../theme/themeTypes'

export const MATERIAL_FLAT = 0
export const MATERIAL_REFLECTIVE = 1
export const MATERIAL_REALISTIC = 2
export const MATERIAL_SPRITE = 3

export const SHAPE_ROUND = 0
export const SHAPE_GEM = 1
export const SHAPE_ANGLED = 2

export type NotePatternKind = 'none' | 'water' | 'crystal' | 'lights'
export type NoteBumpKind = 'none' | 'crystal' | 'cast'

export function shouldUseWebGLNoteStyle(style: FallingNoteStyleKind | undefined): boolean {
  return Boolean(style && style !== 'classic')
}

export interface ResolvedNoteShaderProfile {
  style: FallingNoteStyleKind
  material: number
  shape: number
  pattern: NotePatternKind
  bump: NoteBumpKind
  useSilk: boolean
  silkAmount: number
  silkTile: number
  silkSpeed: number

  cornerRadiusPx: number
  opacity: number
  bevelW: number
  bevelD: number
  bevelProfile: number
  bevelSoft: number
  bevelReflect: number
  rimShade: number
  rimFade: number

  lightAzimuth: number
  lightElevation: number
  keyI: number
  fillI: number
  ambient: number
  reflect: number
  sheen: number
  transparency: number
  saturation: number

  albedoGain: number
  specular: number
  emission: number
  surfaceContrast: number

  patternTile: number
  patternDensity: number
  patternSharpness: number
  patternSpeed: number
  patternDrift: number
  patternLock: number
  patternDistort: number
  patternContrast: number
  patternBrightness: number
  patternAmount: number
  patternKnee: number
  patternKneeSoft: number
  patternRibbon: number

  bumpTile: number
  bumpDepth: number
  bumpSoft: number
  bumpMelt: number
  bumpScatter: boolean
  facetEdges: number

  cloud: number
  cloudTile: number
  cloudSoft: number
  cloudClear: number

  highlight: number
  highlightThr: number
  highlightSoft: number

  frost: number
  frostGrain: number
  frostTile: number
  frostVeil: number

  bandW: number
  bandBright: number
  bandBlend: number
  bandColor: [number, number, number]
  gapW: number
  gapDark: number

  auroraAmount: number
  auroraScale: number
  angledInteriorAlpha: number

  s2dRimW: number
  s2dRimTiltDeg: number
  s2dGloss: number
  s2dGlossPow: number
  s2dExposure: number
  s2dWhiten: number
  s2dWhitenStart: number
  s2dKeySplit: number
  s2dShimmer: number
  s2dShimmerGain: number
  s2dShimmerScale: number
  s2dShimmerSpeed: number
  s2dOutline: number
  s2dOutW: number
  s2dOutTint: number
  s2dOutShade: number
  s2dOutGrey: number
  s2dOutBright: number

  borderW: number
  borderColor: [number, number, number, number]

  glowStrength: number
  glowRadiusPx: number
  glowTail: number
  glowWhiten: number
  useCustomGlowColor: boolean
  glowColorSrgb: [number, number, number]

  marginPx: number
}

export function srgbToLinearChannel(c: number): number {
  const clamped = Math.max(0, c)
  if (clamped >= 1) return clamped
  return clamped < 0.04045 ? clamped / 12.92 : ((clamped + 0.055) / 1.055) ** 2.4
}

export function linearToSrgbChannel(c: number): number {
  const clamped = Math.max(0, c)
  if (clamped >= 1) return clamped
  return clamped < 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055
}

export function parseCssColorToSrgb(
  input: string | undefined,
  fallback: [number, number, number, number] = [1, 1, 1, 1],
): [number, number, number, number] {
  if (!input) return fallback
  const s = input.trim()
  if (/^#[\da-f]{6}$/i.test(s)) {
    const v = Number.parseInt(s.slice(1), 16)
    return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255, 1]
  }
  if (/^#[\da-f]{3}$/i.test(s)) {
    return [
      Number.parseInt(s[1] + s[1], 16) / 255,
      Number.parseInt(s[2] + s[2], 16) / 255,
      Number.parseInt(s[3] + s[3], 16) / 255,
      1,
    ]
  }
  const rgbaMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(s)
  if (rgbaMatch) {
    const r = Math.max(0, Math.min(255, Number(rgbaMatch[1]))) / 255
    const g = Math.max(0, Math.min(255, Number(rgbaMatch[2]))) / 255
    const b = Math.max(0, Math.min(255, Number(rgbaMatch[3]))) / 255
    const a = rgbaMatch[4] !== undefined ? Math.max(0, Math.min(1, Number(rgbaMatch[4]))) : 1
    return [r, g, b, a]
  }
  return fallback
}

/** Deterministic per-note seed pair in [0, 1) using FNV-1a 32-bit mixing. */
export function hashNoteSeed(id: string): [number, number] {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < id.length; i += 1) {
    const c = id.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= c + ((h2 << 6) + (h2 >> 2))
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  h1 ^= h1 >>> 16
  h2 ^= h2 >>> 13
  return [(h1 >>> 0) / 4294967296, (h2 >>> 0) / 4294967296]
}

export function resolveShaderNoteTint(
  hex: string,
  blackKey: boolean,
  theme: Partial<ThemeFallingNoteStyle> | undefined,
): [number, number, number] {
  const [sr, sg, sb] = parseCssColorToSrgb(hex, [0.4, 0.7, 0.95, 1])
  const factor = blackKey ? 0.72 : 1.06
  let r = Math.min(1, sr * factor)
  let g = Math.min(1, sg * factor)
  let b = Math.min(1, sb * factor)

  const tintStr = theme?.colorTint
  const tintStrength = Math.max(0, Math.min(1, theme?.tintStrength ?? 0))
  if (tintStr && tintStrength > 0) {
    const [tr, tg, tb] = parseCssColorToSrgb(tintStr, [1, 1, 1, 1])
    r += (tr - r) * tintStrength
    g += (tg - g) * tintStrength
    b += (tb - b) * tintStrength
  }

  return [srgbToLinearChannel(r), srgbToLinearChannel(g), srgbToLinearChannel(b)]
}

/**
 * Uncropped falling-note vertical rect in CSS px (notes fall DOWN toward viewportHeight).
 * `height` depends ONLY on note duration and zoom window — never on `currentUs`.
 */
export function computeUncroppedFallingNoteRect(
  startUs: number,
  endUs: number,
  currentUs: number,
  windowUs: number,
  viewportHeight: number,
  minHeightPx = 8,
): { topY: number; bottomY: number; height: number } {
  const safeWindow = Math.max(1, windowUs)
  const bottomY = viewportHeight - ((startUs - currentUs) / safeWindow) * viewportHeight
  const rawTopY = viewportHeight - ((endUs - currentUs) / safeWindow) * viewportHeight
  const height = Math.max(minHeightPx, bottomY - rawTopY)
  const topY = bottomY - height
  return { topY, bottomY, height }
}

/**
 * Uncropped free-play note vertical rect in CSS px (notes scroll UP from rollHeight toward 0).
 * `height` depends ONLY on note duration and zoom window — never on `viewStartUs`.
 */
export function computeUncroppedFreePlayNoteRect(
  startUs: number,
  endUs: number,
  viewStartUs: number,
  windowUs: number,
  rollHeight: number,
  minHeightPx = 8,
): { topY: number; bottomY: number; height: number } {
  const safeWindow = Math.max(1, windowUs)
  const rawTopY = ((startUs - viewStartUs) / safeWindow) * rollHeight
  const rawBottomY = ((endUs - viewStartUs) / safeWindow) * rollHeight
  const height = Math.max(minHeightPx, rawBottomY - rawTopY)
  const topY = rawBottomY - height
  return { topY, bottomY: rawBottomY, height }
}

export function resolveNoteShaderProfile(
  style: FallingNoteStyleKind,
  theme: Partial<ThemeFallingNoteStyle> | undefined,
  glowColor: string | undefined,
  unitPx: number,
): ResolvedNoteShaderProfile {
  const u = Math.max(8, unitPx)
  const opacity = Math.max(0.25, Math.min(1, theme?.opacity ?? 1))
  const glowFactor = Math.max(0, Math.min(1.5, theme?.glowIntensity ?? 0.55))
  const userRadius = theme?.cornerRadius !== undefined ? Math.max(0, theme.cornerRadius) : 5
  const hasBorder = (theme?.borderWidth ?? 0) > 0
  const borderW = hasBorder ? Math.max(0, theme!.borderWidth!) : 0
  const borderColor = parseCssColorToSrgb(theme?.borderColor, [1, 1, 1, 0.5])

  const hasCustomGlow = Boolean(glowColor && glowColor.trim())
  const glowParsed = parseCssColorToSrgb(glowColor, [1, 1, 1, 1])
  const glowColorSrgb: [number, number, number] = [glowParsed[0], glowParsed[1], glowParsed[2]]

  const base: ResolvedNoteShaderProfile = {
    style,
    material: MATERIAL_SPRITE,
    shape: SHAPE_ROUND,
    pattern: 'none',
    bump: 'none',
    useSilk: false,
    silkAmount: 0,
    silkTile: 6 * u,
    silkSpeed: 0.45,

    cornerRadiusPx: Math.min(u * 0.42, userRadius),
    opacity,
    bevelW: 0.18 * u,
    bevelD: 1.5,
    bevelProfile: 0,
    bevelSoft: 0.5,
    bevelReflect: 1,
    rimShade: 0,
    rimFade: 1,

    lightAzimuth: -20,
    lightElevation: 35,
    keyI: 0.55,
    fillI: 0.15,
    ambient: 0.12,
    reflect: 1,
    sheen: 0.35,
    transparency: 0,
    saturation: 1,

    albedoGain: 1.6,
    specular: 0.5,
    emission: 0,
    surfaceContrast: 1,

    patternTile: 28 * u,
    patternDensity: 0.35,
    patternSharpness: 1,
    patternSpeed: 0.5,
    patternDrift: 0,
    patternLock: 0.85,
    patternDistort: 0.15,
    patternContrast: 1.5,
    patternBrightness: 0.25,
    patternAmount: 1,
    patternKnee: 0,
    patternKneeSoft: 0.3,
    patternRibbon: 0,

    bumpTile: 12 * u,
    bumpDepth: 0,
    bumpSoft: 0,
    bumpMelt: 0,
    bumpScatter: true,
    facetEdges: 0,

    cloud: 0,
    cloudTile: 3 * u,
    cloudSoft: 0.6,
    cloudClear: 0,

    highlight: 0,
    highlightThr: 0.7,
    highlightSoft: 0.45,

    frost: 0,
    frostGrain: 0,
    frostTile: 0.04 * u,
    frostVeil: 0,

    bandW: 0,
    bandBright: 1,
    bandBlend: 0,
    bandColor: [1, 1, 1],
    gapW: 0,
    gapDark: 0,

    auroraAmount: 0,
    auroraScale: 5.5 * u,
    angledInteriorAlpha: 0,

    s2dRimW: 0.16 * u,
    s2dRimTiltDeg: 58,
    s2dGloss: 0.14,
    s2dGlossPow: 24,
    s2dExposure: 1.62,
    s2dWhiten: 0.52,
    s2dWhitenStart: 0.68,
    s2dKeySplit: 0.04,
    s2dShimmer: 0,
    s2dShimmerGain: 1.15,
    s2dShimmerScale: 2.5 * u,
    s2dShimmerSpeed: 0.5,
    s2dOutline: 2,
    s2dOutW: Math.max(1, 0.04 * u),
    s2dOutTint: 0.35,
    s2dOutShade: 0.32,
    s2dOutGrey: 0.08,
    s2dOutBright: 0.85,

    borderW,
    borderColor,

    glowStrength: 0,
    glowRadiusPx: 0.28 * u,
    glowTail: 0.35,
    glowWhiten: 0.2,
    useCustomGlowColor: hasCustomGlow,
    glowColorSrgb,

    marginPx: 2,
  }

  switch (style) {
    case 'crystal': {
      base.material = MATERIAL_REFLECTIVE
      base.shape = SHAPE_GEM
      base.pattern = 'crystal'
      base.bump = 'crystal'
      base.cornerRadiusPx = Math.min(u * 0.42, Math.max(3, userRadius * 1.35))
      base.bevelW = 0.28 * u
      base.bevelD = 0.88
      base.bevelReflect = 1.0
      base.rimFade = 0.8
      base.patternTile = 18 * u
      base.patternDensity = 0.55
      base.patternSpeed = 0.55
      base.patternLock = 1.0
      base.patternDistort = 0.3
      base.patternContrast = 1.55
      base.patternBrightness = 0.24
      base.patternAmount = 1.0
      base.bumpTile = 8.5 * u
      base.bumpDepth = 0.58
      base.bumpSoft = 0
      base.bumpScatter = true
      base.facetEdges = 1.65
      base.lightAzimuth = -24
      base.lightElevation = 38
      base.keyI = 0.72
      base.fillI = 0.22
      base.ambient = 0.2
      base.reflect = 0.92
      base.sheen = 0.78
      base.saturation = 1.2
      base.transparency = 0.08
      base.highlight = 0.55
      base.highlightThr = 0.82
      base.highlightSoft = 0.36
      base.glowStrength = 0.55 * glowFactor
      base.glowRadiusPx = 0.28 * u
      base.glowTail = 0.35
      base.glowWhiten = 0.25
      break
    }
    case 'glass': {
      base.material = MATERIAL_REFLECTIVE
      base.shape = SHAPE_ROUND
      base.pattern = 'water'
      base.bump = 'crystal'
      base.bevelW = 0.2 * u
      base.bevelD = 1.55
      base.bumpTile = 18 * u
      base.bumpDepth = 0.9
      base.bumpSoft = 1.4
      base.bumpScatter = true
      base.facetEdges = 1.2
      base.patternTile = 36 * u
      base.patternDensity = 0.35
      base.patternSharpness = 0.8
      base.patternSpeed = 0.45
      base.patternLock = 0.85
      base.patternDistort = 0.38
      base.patternContrast = 1.9
      base.patternBrightness = 0.18
      base.transparency = 0.44
      base.sheen = 0.55
      base.saturation = 1.05
      base.keyI = 0.75
      base.fillI = 0.12
      base.ambient = 0.08
      base.bandW = 0.065 * u
      base.bandBright = 1.15
      base.bandBlend = 0.7
      base.gapW = 0.04 * u
      base.gapDark = 0.45
      base.frost = 0.15
      base.frostGrain = 0.25
      base.frostTile = 0.04 * u
      base.frostVeil = 0.14
      base.highlight = 0.95
      base.highlightThr = 0.65
      base.highlightSoft = 0.5
      base.glowStrength = 0.32 * glowFactor
      base.glowRadiusPx = 0.26 * u
      base.glowTail = 0.32
      break
    }
    case 'marble': {
      base.material = MATERIAL_REALISTIC
      base.shape = SHAPE_ROUND
      base.pattern = 'lights'
      base.bump = 'none'
      base.useSilk = true
      base.silkAmount = 0.45
      base.silkTile = 6 * u
      base.silkSpeed = 0.45
      base.albedoGain = 2.15
      base.specular = 0.55
      base.emission = 0.18
      base.surfaceContrast = 2.3
      base.bevelW = 0.2 * u
      base.bevelD = 1.6
      base.bumpTile = 26 * u
      base.bumpDepth = 0.5
      base.bumpScatter = true
      base.patternTile = 24 * u
      base.patternDrift = 1.1 * u
      base.patternLock = 0.5
      base.patternDistort = 0.1
      base.patternContrast = 1.2
      base.patternBrightness = 0.25
      base.patternAmount = 0.32
      base.keyI = 0.52
      base.fillI = 0.16
      base.ambient = 0.32
      base.sheen = 0.15
      base.saturation = 1.2
      base.rimShade = 0.28
      base.glowStrength = 0.22 * glowFactor
      base.glowRadiusPx = 0.22 * u
      break
    }
    case 'chrome': {
      base.material = MATERIAL_REFLECTIVE
      base.shape = SHAPE_ROUND
      base.pattern = 'water'
      base.bump = 'cast'
      base.bevelW = 0.26 * u
      base.bevelD = 2.4
      base.bevelProfile = 0.35
      base.bevelSoft = 0.4
      base.bumpTile = 8 * u
      base.bumpDepth = 0.32
      base.bumpScatter = true
      base.patternTile = 34 * u
      base.patternDensity = 0.35
      base.patternSharpness = 1.2
      base.patternSpeed = 0.42
      base.patternLock = 0.85
      base.patternDistort = 0.22
      base.patternContrast = 1.6
      base.patternBrightness = 0.12
      base.patternRibbon = 0.45
      base.patternKnee = 0.85
      base.patternKneeSoft = 0.4
      base.sheen = 0.58
      base.highlight = 0.55
      base.highlightThr = 0.8
      base.highlightSoft = 0.38
      base.saturation = 0.65
      base.keyI = 0.58
      base.fillI = 0.26
      base.ambient = 0.14
      base.rimShade = 0.26
      base.glowStrength = 0.25 * glowFactor
      base.glowRadiusPx = 0.24 * u
      break
    }
    case 'aurora': {
      base.material = MATERIAL_REFLECTIVE
      base.shape = SHAPE_ROUND
      base.pattern = 'water'
      base.bump = 'none'
      base.auroraAmount = 0.65
      base.auroraScale = 5.5 * u
      base.bevelW = 0.24 * u
      base.bevelD = 2.2
      base.patternTile = 30 * u
      base.patternDensity = 0.36
      base.patternSharpness = 1.1
      base.patternSpeed = 0.55
      base.patternLock = 0.85
      base.patternDistort = 0.18
      base.patternContrast = 1.75
      base.patternBrightness = 0.34
      base.sheen = 0.65
      base.keyI = 0.5
      base.fillI = 0.18
      base.ambient = 0.14
      base.saturation = 1.24
      base.rimShade = 0.15
      base.glowStrength = 0.58 * glowFactor
      base.glowRadiusPx = 0.3 * u
      base.glowTail = 0.42
      break
    }
    case 'neon': {
      base.material = MATERIAL_SPRITE
      base.shape = SHAPE_ROUND
      base.pattern = 'none'
      base.bump = 'none'
      base.s2dRimW = 0.22 * u
      base.s2dRimTiltDeg = 65
      base.s2dGloss = 0.32
      base.s2dGlossPow = 20
      base.s2dExposure = 1.85
      base.s2dWhiten = 0.72
      base.s2dWhitenStart = 0.55
      base.s2dShimmer = 0.35
      base.s2dShimmerScale = 2.6 * u
      base.s2dShimmerSpeed = 0.55
      base.s2dOutline = 1
      base.s2dOutW = Math.max(1.2, 0.08 * u)
      base.s2dOutTint = 0.85
      base.s2dOutShade = 1.25
      base.s2dOutBright = 1.45
      base.glowStrength = 0.88 * glowFactor
      base.glowRadiusPx = 0.36 * u
      base.glowTail = 0.48
      base.glowWhiten = 0.28
      break
    }
    case 'outline': {
      base.material = MATERIAL_REFLECTIVE
      base.shape = SHAPE_ANGLED
      base.pattern = 'lights'
      base.bump = 'none'
      base.bevelW = Math.max(2.2, hasBorder ? borderW * 1.15 : 0.14 * u)
      base.bevelD = 2.8
      base.patternTile = 44 * u
      base.patternDrift = 1.2 * u
      base.patternLock = 0.5
      base.patternDistort = 0.1
      base.patternContrast = 1.15
      base.patternBrightness = 0.35
      base.sheen = 0.5
      base.keyI = 0.85
      base.lightElevation = 82
      base.fillI = 0.15
      base.ambient = 0.25
      base.angledInteriorAlpha = 0.16
      base.glowStrength = 0.65 * glowFactor
      base.glowRadiusPx = 0.3 * u
      base.glowTail = 0.4
      break
    }
    case 'classic':
    default: {
      base.material = MATERIAL_SPRITE
      base.shape = SHAPE_ROUND
      base.pattern = 'none'
      base.bump = 'none'
      base.s2dRimW = 0.16 * u
      base.s2dRimTiltDeg = 58
      base.s2dGloss = 0.14
      base.s2dGlossPow = 24
      base.s2dExposure = 1.62
      base.s2dWhiten = 0.52
      base.s2dWhitenStart = 0.68
      base.s2dKeySplit = 0.04
      base.s2dOutline = 2
      base.s2dOutW = Math.max(1.0, 0.04 * u)
      base.s2dOutTint = 0.35
      base.s2dOutShade = 0.32
      base.s2dOutGrey = 0.08
      base.s2dOutBright = 0.85
      base.glowStrength = Math.max(0, (glowFactor - 0.6) * 0.45)
      base.glowRadiusPx = 0.24 * u
      break
    }
  }

  const glowPad = base.glowStrength > 0.005
    ? base.glowRadiusPx * (base.glowTail > 0 ? 3.8 : 2.2)
    : 0
  const outPad = base.material === MATERIAL_SPRITE && base.s2dOutline > 0 ? base.s2dOutW : 0
  base.marginPx = Math.max(2, glowPad, outPad) + 2

  return base
}
