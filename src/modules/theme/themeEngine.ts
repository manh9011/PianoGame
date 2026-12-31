import { BUILTIN_THEMES, cloneThemeMod, DEFAULT_DARK_THEME_ID } from './builtinThemes'
import {
  DEFAULT_DARK_STAGE_STYLE,
  DEFAULT_FALLING_NOTE_STYLE,
  DEFAULT_IMAGE_OVERLAY,
  DEFAULT_KEYBOARD_STYLE,
  DEFAULT_SHEET_STYLE,
  DEFAULT_THUMBNAIL_CONFIG,
  DEFAULT_WALLPAPER_CONFIG,
  FALLING_NOTE_STYLES,
  SHEET_THEME_PRESETS,
  SURFACE_PATTERN_KINDS,
  type AmbientParticleKind,
  type FallingNoteStyleKind,
  type PianoGameThemeMod,
  type SheetThemeMode,
  type StoredSongThemeAssignment,
  type SurfacePatternKind,
  type ThemeFallingNoteStyle,
  type ThemeImageOverlayConfig,
  type ThemeKeyboardStyle,
  type ThemePlayStageStyle,
  type ThemeSheetStyle,
  type ThemeThumbnailConfig,
  type ThemeWallpaperConfig,
  type WallpaperMediaType,
  type WallpaperSourceKind,
} from './themeTypes'

export const THEME_VARS_STYLE_ID = 'pg-theme-vars'
export const THEME_MOD_STYLE_ID = 'pg-theme-mod-css'

const CLEAN_HEX_COLOR_RE = /^#[0-9a-f]{6}$/i
const VALID_AMBIENT = new Set<AmbientParticleKind>(['none', 'snow', 'petals', 'fireflies', 'leaves', 'stars'])
const VALID_WALLPAPER_KINDS = new Set<WallpaperSourceKind>(['none', 'asset', 'url', 'youtube'])
const VALID_MEDIA_TYPES = new Set<WallpaperMediaType>(['image', 'video', 'youtube'])
const VALID_SHEET_MODES = new Set<SheetThemeMode>(['light', 'dark', 'custom'])
const VALID_NOTE_STYLES = new Set<FallingNoteStyleKind>(FALLING_NOTE_STYLES)
const VALID_PATTERNS = new Set<SurfacePatternKind>(SURFACE_PATTERN_KINDS)
const CSS_VAR_NAME_RE = /^--[a-zA-Z0-9_-]{2,64}$/
const YOUTUBE_ID_RE = /^[a-zA-Z0-9_-]{11}$/

export interface EmbeddedThemeImages {
  wallpaper?: string | null
  thumbnail?: string | null
  keyboardOverlay?: string | null
  noteOverlay?: string | null
}

export function sanitizeThemeCss(css: string): string {
  if (!css || typeof css !== 'string') return ''
  let out = css
  // Strip any closing style tag or script tag attempts
  out = out.replace(/<\/?\s*style[^>]*>/gi, '')
  out = out.replace(/<\/?\s*script[^>]*>/gi, '')
  // Strip @import rules to prevent external network/stylesheet exfiltration
  out = out.replace(/@import\b[^;]*;?/gi, '')
  // Strip legacy IE expression() and javascript: URLs
  out = out.replace(/expression\s*\([^)]*\)/gi, '')
  out = out.replace(/url\s*\(\s*(['"]?)\s*javascript:[^)]*\)/gi, 'none')
  return out
}

export function extractYouTubeVideoId(input: string): string | null {
  const raw = (input ?? '').trim()
  if (!raw) return null
  if (YOUTUBE_ID_RE.test(raw)) return raw

  let parsed: URL
  try {
    parsed = new URL(raw.startsWith('http') ? raw : `https://${raw}`)
  } catch {
    return null
  }

  const host = parsed.hostname.replace(/^www\.|^m\./i, '').toLowerCase()
  if (host === 'youtu.be') {
    const id = parsed.pathname.split('/').filter(Boolean)[0] ?? ''
    return YOUTUBE_ID_RE.test(id) ? id : null
  }
  if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
    const v = parsed.searchParams.get('v')
    if (v && YOUTUBE_ID_RE.test(v)) return v
    const parts = parsed.pathname.split('/').filter(Boolean)
    if (parts.length >= 2 && (parts[0] === 'embed' || parts[0] === 'shorts' || parts[0] === 'live')) {
      return YOUTUBE_ID_RE.test(parts[1]) ? parts[1] : null
    }
  }
  return null
}

export function buildYouTubeEmbedUrl(videoId: string): string {
  const cleanId = YOUTUBE_ID_RE.test(videoId) ? videoId : ''
  if (!cleanId) return ''
  return `https://www.youtube-nocookie.com/embed/${cleanId}?autoplay=1&mute=1&loop=1&playlist=${cleanId}&controls=0&modestbranding=1&playsinline=1&rel=0&disablekb=1&iv_load_policy=3`
}

export function detectWallpaperMediaType(urlOrName: string, mimeType?: string): WallpaperMediaType {
  const lowerMime = (mimeType ?? '').toLowerCase()
  if (lowerMime.startsWith('video/')) return 'video'
  if (lowerMime.startsWith('image/')) return 'image'

  const raw = (urlOrName ?? '').trim()
  if (!raw) return 'image'

  if (/^https?:\/\//i.test(raw)) {
    try {
      const host = new URL(raw).hostname.replace(/^www\.|^m\./i, '').toLowerCase()
      if ((host === 'youtube.com' || host === 'youtu.be' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') && extractYouTubeVideoId(raw)) {
        return 'youtube'
      }
    } catch {
      // fall through to extension check
    }
  }

  const cleanPath = raw.split(/[?#]/)[0].toLowerCase()
  if (/\.(mp4|webm|mov|ogv|m4v)$/.test(cleanPath)) return 'video'
  return 'image'
}

export function clampUnit(value: unknown, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.max(0, Math.min(1, n))
}

function clampRange(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.max(min, Math.min(max, n))
}

function cleanColorString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

export function normalizeImageOverlay(raw: unknown, fallbackOpacity = DEFAULT_IMAGE_OVERLAY.opacity): ThemeImageOverlayConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_IMAGE_OVERLAY, opacity: fallbackOpacity }
  const obj = raw as Partial<ThemeImageOverlayConfig>
  const kind = obj.kind === 'asset' || obj.kind === 'url' ? obj.kind : 'none'
  return {
    kind,
    assetId: typeof obj.assetId === 'string' ? obj.assetId : '',
    url: typeof obj.url === 'string' ? obj.url.trim() : '',
    ...(typeof obj.embeddedDataUrl === 'string' && obj.embeddedDataUrl.startsWith('data:image/')
      ? { embeddedDataUrl: obj.embeddedDataUrl }
      : {}),
    opacity: Math.round(clampUnit(obj.opacity, fallbackOpacity) * 100) / 100,
  }
}

export function normalizeThumbnailConfig(raw: unknown): ThemeThumbnailConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_THUMBNAIL_CONFIG }
  const obj = raw as Partial<ThemeThumbnailConfig>
  const kind = obj.kind === 'builtin' || obj.kind === 'asset' || obj.kind === 'url' ? obj.kind : 'none'
  return {
    kind,
    builtinPath: typeof obj.builtinPath === 'string' ? obj.builtinPath.trim() : '',
    assetId: typeof obj.assetId === 'string' ? obj.assetId : '',
    url: typeof obj.url === 'string' ? obj.url.trim() : '',
    ...(typeof obj.embeddedDataUrl === 'string' && obj.embeddedDataUrl.startsWith('data:image/')
      ? { embeddedDataUrl: obj.embeddedDataUrl }
      : {}),
  }
}

export function normalizeSheetStyle(raw: unknown): ThemeSheetStyle {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SHEET_STYLE }
  const obj = raw as Partial<ThemeSheetStyle>
  const mode: SheetThemeMode = VALID_SHEET_MODES.has(obj.mode as SheetThemeMode)
    ? (obj.mode as SheetThemeMode)
    : 'light'
  const fallback = mode === 'dark' ? SHEET_THEME_PRESETS.dark : SHEET_THEME_PRESETS.light
  return {
    mode,
    backgroundOpacity: clampUnit(obj.backgroundOpacity, 1),
    backgroundColor: cleanColorString(obj.backgroundColor, fallback.backgroundColor),
    inkColor: cleanColorString(obj.inkColor, fallback.inkColor),
    activeNoteColor: cleanColorString(obj.activeNoteColor, fallback.activeNoteColor),
    measureHighlightColor: cleanColorString(obj.measureHighlightColor, fallback.measureHighlightColor),
  }
}

export function resolveSheetColors(sheet: ThemeSheetStyle | undefined | null): Omit<ThemeSheetStyle, 'mode'> {
  const backgroundOpacity = clampUnit(sheet?.backgroundOpacity, 1)
  if (!sheet || sheet.mode === 'light') {
    return { ...SHEET_THEME_PRESETS.light, backgroundOpacity }
  }
  if (sheet.mode === 'dark') {
    return { ...SHEET_THEME_PRESETS.dark, backgroundOpacity }
  }
  return {
    backgroundColor: cleanColorString(sheet.backgroundColor, SHEET_THEME_PRESETS.light.backgroundColor),
    backgroundOpacity,
    inkColor: cleanColorString(sheet.inkColor, SHEET_THEME_PRESETS.light.inkColor),
    activeNoteColor: cleanColorString(sheet.activeNoteColor, SHEET_THEME_PRESETS.light.activeNoteColor),
    measureHighlightColor: cleanColorString(sheet.measureHighlightColor, SHEET_THEME_PRESETS.light.measureHighlightColor),
  }
}

export function normalizeFallingNoteStyle(raw: unknown, fallbackCornerRadius = DEFAULT_FALLING_NOTE_STYLE.cornerRadius): ThemeFallingNoteStyle {
  const base = DEFAULT_FALLING_NOTE_STYLE
  if (!raw || typeof raw !== 'object') {
    return {
      ...base,
      cornerRadius: Math.round(clampRange(fallbackCornerRadius, 0, 12, base.cornerRadius)),
      overlayImage: { ...DEFAULT_IMAGE_OVERLAY },
    }
  }
  const obj = raw as Partial<ThemeFallingNoteStyle>
  const style: FallingNoteStyleKind = VALID_NOTE_STYLES.has(obj.style as FallingNoteStyleKind)
    ? (obj.style as FallingNoteStyleKind)
    : 'classic'
  const pattern: SurfacePatternKind = VALID_PATTERNS.has(obj.pattern as SurfacePatternKind)
    ? (obj.pattern as SurfacePatternKind)
    : 'none'
  return {
    style,
    cornerRadius: Math.round(clampRange(obj.cornerRadius, 0, 12, fallbackCornerRadius)),
    opacity: Math.round(clampRange(obj.opacity, 0.25, 1, base.opacity) * 100) / 100,
    glowIntensity: Math.round(clampRange(obj.glowIntensity, 0, 1.5, base.glowIntensity) * 100) / 100,
    colorTint: cleanColorString(obj.colorTint, base.colorTint),
    tintStrength: Math.round(clampUnit(obj.tintStrength, base.tintStrength) * 100) / 100,
    borderColor: cleanColorString(obj.borderColor, base.borderColor),
    borderWidth: Math.round(clampRange(obj.borderWidth, 0, 3, base.borderWidth) * 10) / 10,
    pattern,
    patternOpacity: Math.round(clampUnit(obj.patternOpacity, base.patternOpacity) * 100) / 100,
    patternColor: cleanColorString(obj.patternColor, base.patternColor),
    overlayImage: normalizeImageOverlay(obj.overlayImage, 0.4),
  }
}

export function normalizeKeyboardStyle(raw: unknown): ThemeKeyboardStyle {
  const base = DEFAULT_KEYBOARD_STYLE
  if (!raw || typeof raw !== 'object') {
    return { ...base, overlayImage: { ...DEFAULT_IMAGE_OVERLAY } }
  }
  const obj = raw as Partial<ThemeKeyboardStyle>
  const pattern: SurfacePatternKind = VALID_PATTERNS.has(obj.pattern as SurfacePatternKind)
    ? (obj.pattern as SurfacePatternKind)
    : 'none'
  return {
    opacity: clampUnit(obj.opacity, 1),
    whiteKeyTopColor: cleanColorString(obj.whiteKeyTopColor, base.whiteKeyTopColor),
    whiteKeyBottomColor: cleanColorString(obj.whiteKeyBottomColor, base.whiteKeyBottomColor),
    whiteKeyBorderColor: cleanColorString(obj.whiteKeyBorderColor, base.whiteKeyBorderColor),
    blackKeyTopColor: cleanColorString(obj.blackKeyTopColor, base.blackKeyTopColor),
    blackKeyBottomColor: cleanColorString(obj.blackKeyBottomColor, base.blackKeyBottomColor),
    useCustomBlackKeyColors: Boolean(obj.useCustomBlackKeyColors),
    whiteLabelColor: cleanColorString(obj.whiteLabelColor, base.whiteLabelColor),
    blackLabelColor: cleanColorString(obj.blackLabelColor, base.blackLabelColor),
    activeKeyGlow: obj.activeKeyGlow !== false,
    pattern,
    patternOpacity: Math.round(clampUnit(obj.patternOpacity, base.patternOpacity) * 100) / 100,
    patternColor: cleanColorString(obj.patternColor, base.patternColor),
    overlayImage: normalizeImageOverlay(obj.overlayImage, 0.35),
  }
}

export function normalizeWallpaperConfig(raw: unknown): ThemeWallpaperConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_WALLPAPER_CONFIG }
  const obj = raw as Partial<ThemeWallpaperConfig>
  const kind: WallpaperSourceKind = VALID_WALLPAPER_KINDS.has(obj.kind as WallpaperSourceKind)
    ? (obj.kind as WallpaperSourceKind)
    : 'none'
  const mediaType: WallpaperMediaType = VALID_MEDIA_TYPES.has(obj.mediaType as WallpaperMediaType)
    ? (obj.mediaType as WallpaperMediaType)
    : (kind === 'youtube' ? 'youtube' : detectWallpaperMediaType(obj.url ?? ''))
  return {
    kind,
    mediaType,
    assetId: typeof obj.assetId === 'string' ? obj.assetId : '',
    url: typeof obj.url === 'string' ? obj.url.trim() : '',
    ...(typeof obj.embeddedDataUrl === 'string' && obj.embeddedDataUrl.startsWith('data:image/')
      ? { embeddedDataUrl: obj.embeddedDataUrl }
      : {}),
    opacity: clampUnit(obj.opacity, DEFAULT_WALLPAPER_CONFIG.opacity),
    blurPx: Math.round(clampRange(obj.blurPx, 0, 24, DEFAULT_WALLPAPER_CONFIG.blurPx)),
    brightness: Math.round(clampRange(obj.brightness, 0.2, 1.5, DEFAULT_WALLPAPER_CONFIG.brightness) * 100) / 100,
    dimOverlay: typeof obj.dimOverlay === 'string' && obj.dimOverlay.trim() ? obj.dimOverlay.trim() : DEFAULT_WALLPAPER_CONFIG.dimOverlay,
    fit: obj.fit === 'contain' ? 'contain' : 'cover',
  }
}

export function normalizeStageStyle(raw: unknown): ThemePlayStageStyle {
  const base = DEFAULT_DARK_STAGE_STYLE
  if (!raw || typeof raw !== 'object') {
    return { ...base, impactColors: [...base.impactColors] as [string, string, string] }
  }
  const obj = raw as Partial<ThemePlayStageStyle>
  const impact = Array.isArray(obj.impactColors) && obj.impactColors.length >= 3
    ? [
        typeof obj.impactColors[0] === 'string' ? obj.impactColors[0] : base.impactColors[0],
        typeof obj.impactColors[1] === 'string' ? obj.impactColors[1] : base.impactColors[1],
        typeof obj.impactColors[2] === 'string' ? obj.impactColors[2] : base.impactColors[2],
      ] as [string, string, string]
    : [...base.impactColors] as [string, string, string]
  const ambient: AmbientParticleKind = VALID_AMBIENT.has(obj.ambientParticles as AmbientParticleKind)
    ? (obj.ambientParticles as AmbientParticleKind)
    : 'none'
  return {
    rollBackground: cleanColorString(obj.rollBackground, base.rollBackground),
    gridOctaveColor: cleanColorString(obj.gridOctaveColor, base.gridOctaveColor),
    gridNoteColor: cleanColorString(obj.gridNoteColor, base.gridNoteColor),
    gridMeasureColor: cleanColorString(obj.gridMeasureColor, base.gridMeasureColor),
    hitLineActiveColor: cleanColorString(obj.hitLineActiveColor, base.hitLineActiveColor),
    hitLineStoppedColor: cleanColorString(obj.hitLineStoppedColor, base.hitLineStoppedColor),
    noteLabelColor: cleanColorString(obj.noteLabelColor, base.noteLabelColor),
    noteLabelStroke: cleanColorString(obj.noteLabelStroke, base.noteLabelStroke),
    noteLabelFontFamily: cleanColorString(obj.noteLabelFontFamily, base.noteLabelFontFamily),
    noteLabelEffect: obj.noteLabelEffect === 'shadow' || obj.noteLabelEffect === 'glow' ? obj.noteLabelEffect : base.noteLabelEffect,
    noteLabelEffectColor: typeof obj.noteLabelEffectColor === 'string' && CLEAN_HEX_COLOR_RE.test(obj.noteLabelEffectColor.trim()) ? obj.noteLabelEffectColor.trim() : base.noteLabelEffectColor,
    noteLabelEffectStrength: Math.round(clampUnit(obj.noteLabelEffectStrength, base.noteLabelEffectStrength) * 100) / 100,
    noteCornerRadius: Math.round(clampRange(obj.noteCornerRadius, 0, 12, base.noteCornerRadius)),
    noteGlowColor: typeof obj.noteGlowColor === 'string' ? obj.noteGlowColor.trim() : '',
    impactColors: impact,
    ambientParticles: ambient,
  }
}

export function generateThemeModId(prefix = 'mod'): string {
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10)
  return `${prefix}:${Date.now().toString(36)}-${rand}`
}

export function normalizeThemeMod(raw: unknown, fallbackId?: string): PianoGameThemeMod {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<PianoGameThemeMod>
  const rawId = typeof obj.id === 'string' ? obj.id.trim() : ''
  const id = rawId || fallbackId || generateThemeModId()
  const cssVariables: Record<string, string> = {}
  if (obj.cssVariables && typeof obj.cssVariables === 'object') {
    for (const [k, v] of Object.entries(obj.cssVariables)) {
      if (CSS_VAR_NAME_RE.test(k) && typeof v === 'string' && v.trim()) {
        cssVariables[k] = v.trim().replace(/[;{}<>]/g, '')
      }
    }
  }
  const stage = normalizeStageStyle(obj.stage)
  return {
    schemaVersion: 1,
    id,
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 80) : 'Custom Theme',
    author: typeof obj.author === 'string' ? obj.author.trim().slice(0, 60) : '',
    version: typeof obj.version === 'string' && obj.version.trim() ? obj.version.trim().slice(0, 20) : '1.0.0',
    description: typeof obj.description === 'string' ? obj.description.trim().slice(0, 240) : '',
    baseMode: obj.baseMode === 'light' ? 'light' : 'dark',
    builtin: Boolean(obj.builtin),
    previewAccent: typeof obj.previewAccent === 'string' && obj.previewAccent.trim() ? obj.previewAccent.trim() : '#38bdf8',
    cssVariables,
    customCss: sanitizeThemeCss(typeof obj.customCss === 'string' ? obj.customCss : ''),
    thumbnail: normalizeThumbnailConfig(obj.thumbnail),
    stage,
    sheet: normalizeSheetStyle(obj.sheet),
    notes: normalizeFallingNoteStyle(obj.notes, stage.noteCornerRadius),
    keyboard: normalizeKeyboardStyle(obj.keyboard),
    wallpaper: normalizeWallpaperConfig(obj.wallpaper),
    updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now(),
  }
}

export function serializeThemeModForExport(
  theme: PianoGameThemeMod,
  embedded?: string | EmbeddedThemeImages | null,
): string {
  const clean = normalizeThemeMod(theme)
  const embeddedMap: EmbeddedThemeImages = typeof embedded === 'string'
    ? { wallpaper: embedded }
    : (embedded ?? {})

  const exportWallpaper: ThemeWallpaperConfig = { ...clean.wallpaper }
  if (embeddedMap.wallpaper && embeddedMap.wallpaper.startsWith('data:image/')) {
    exportWallpaper.embeddedDataUrl = embeddedMap.wallpaper
    exportWallpaper.assetId = ''
  } else {
    delete exportWallpaper.embeddedDataUrl
  }

  const exportThumbnail: ThemeThumbnailConfig = { ...clean.thumbnail }
  if (embeddedMap.thumbnail && embeddedMap.thumbnail.startsWith('data:image/')) {
    exportThumbnail.embeddedDataUrl = embeddedMap.thumbnail
    exportThumbnail.assetId = ''
  } else {
    delete exportThumbnail.embeddedDataUrl
  }

  const exportKeyboardOverlay: ThemeImageOverlayConfig = { ...clean.keyboard.overlayImage }
  if (embeddedMap.keyboardOverlay && embeddedMap.keyboardOverlay.startsWith('data:image/')) {
    exportKeyboardOverlay.embeddedDataUrl = embeddedMap.keyboardOverlay
    exportKeyboardOverlay.assetId = ''
  } else {
    delete exportKeyboardOverlay.embeddedDataUrl
  }

  const exportNoteOverlay: ThemeImageOverlayConfig = { ...clean.notes.overlayImage }
  if (embeddedMap.noteOverlay && embeddedMap.noteOverlay.startsWith('data:image/')) {
    exportNoteOverlay.embeddedDataUrl = embeddedMap.noteOverlay
    exportNoteOverlay.assetId = ''
  } else {
    delete exportNoteOverlay.embeddedDataUrl
  }

  const payload: PianoGameThemeMod = {
    ...clean,
    builtin: false,
    thumbnail: exportThumbnail,
    wallpaper: exportWallpaper,
    keyboard: { ...clean.keyboard, overlayImage: exportKeyboardOverlay },
    notes: { ...clean.notes, overlayImage: exportNoteOverlay },
  }
  return JSON.stringify(payload, null, 2)
}

export function parseImportedThemeFile(content: string, filename = 'theme.pgtheme.json'): PianoGameThemeMod {
  const trimmed = (content ?? '').trim()
  const lowerName = filename.toLowerCase()
  const baseName = filename.replace(/\.(pgtheme\.json|json|css)$/i, '').replace(/[_-]+/g, ' ').trim() || 'Imported Theme'

  if (!trimmed) {
    throw new Error('Empty theme file')
  }

  const looksLikeCss = lowerName.endsWith('.css') || !trimmed.startsWith('{')
  if (looksLikeCss) {
    return normalizeThemeMod({
      id: generateThemeModId('mod'),
      name: baseName,
      description: `Imported from ${filename}`,
      baseMode: 'dark',
      builtin: false,
      customCss: content,
    })
  }

  const parsed = JSON.parse(trimmed) as Partial<PianoGameThemeMod>
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid theme JSON')
  }
  const normalized = normalizeThemeMod({ ...parsed, builtin: false })
  if (normalized.id.startsWith('builtin:')) {
    normalized.id = generateThemeModId('mod')
  }
  if (!parsed.name || !String(parsed.name).trim()) {
    normalized.name = baseName
  }
  return normalized
}

export function resolveEffectiveTheme(
  globalTheme: PianoGameThemeMod,
  allThemes: readonly PianoGameThemeMod[],
  songAssignment?: StoredSongThemeAssignment | null,
): PianoGameThemeMod {
  if (!songAssignment || songAssignment.useSongTheme === false) {
    return globalTheme
  }
  let effective = globalTheme
  if (songAssignment.themeId) {
    const matched = allThemes.find(t => t.id === songAssignment.themeId)
    if (matched) effective = matched
  }
  if (songAssignment.wallpaperOverride && songAssignment.wallpaperOverride.kind !== 'none') {
    effective = cloneThemeMod(effective, {
      wallpaper: normalizeWallpaperConfig(songAssignment.wallpaperOverride),
    })
  }
  return effective
}

function getOrCreateStyleTag(id: string): HTMLStyleElement {
  let el = document.getElementById(id) as HTMLStyleElement | null
  if (!el) {
    el = document.createElement('style')
    el.id = id
    document.head.appendChild(el)
  }
  return el
}

export function applyThemeToDocument(
  theme: PianoGameThemeMod,
  options: { customCssEnabled?: boolean } = {},
): void {
  if (typeof document === 'undefined') return
  const customCssEnabled = options.customCssEnabled !== false
  document.documentElement.dataset.theme = theme.baseMode
  document.documentElement.dataset.themeMod = theme.id

  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) {
    const headerColor = theme.cssVariables['--color-bg-header']
      ?? (theme.baseMode === 'light' ? '#f6f7fb' : '#202020')
    meta.setAttribute('content', headerColor)
  }

  const varsStyle = getOrCreateStyleTag(THEME_VARS_STYLE_ID)
  const varEntries = Object.entries(theme.cssVariables)
    .filter(([k, v]) => CSS_VAR_NAME_RE.test(k) && typeof v === 'string' && v.trim())
    .map(([k, v]) => `  ${k}: ${v.trim()};`)
  varsStyle.textContent = varEntries.length ? `:root {\n${varEntries.join('\n')}\n}` : ''

  const modStyle = getOrCreateStyleTag(THEME_MOD_STYLE_ID)
  modStyle.textContent = customCssEnabled ? sanitizeThemeCss(theme.customCss) : ''
}

export function getFallbackTheme(baseMode: 'dark' | 'light' = 'dark'): PianoGameThemeMod {
  const id = baseMode === 'light' ? 'builtin:crystal-light' : DEFAULT_DARK_THEME_ID
  return BUILTIN_THEMES.find(t => t.id === id) ?? BUILTIN_THEMES[0]
}
