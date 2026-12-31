export type WallpaperSourceKind = 'none' | 'asset' | 'url' | 'youtube'
export type WallpaperMediaType = 'image' | 'video' | 'youtube'
export type AmbientParticleKind = 'none' | 'snow' | 'petals' | 'fireflies' | 'leaves' | 'stars'
export type WallpaperFit = 'cover' | 'contain'

export type SheetThemeMode = 'light' | 'dark' | 'custom'

export const FALLING_NOTE_STYLES = [
  'classic',
  'neon',
  'glass',
  'chrome',
  'aurora',
  'crystal',
  'marble',
  'outline',
] as const
export type FallingNoteStyleKind = (typeof FALLING_NOTE_STYLES)[number]

export const SURFACE_PATTERN_KINDS = [
  'none',
  'wood',
  'marble',
  'carbon',
  'sakura',
  'frost',
  'gold-filigree',
  'stripes',
  'dots',
  'grid',
  'diamonds',
  'waves',
  'stars',
] as const
export type SurfacePatternKind = (typeof SURFACE_PATTERN_KINDS)[number]

export interface ThemeImageOverlayConfig {
  kind: 'none' | 'asset' | 'url'
  assetId?: string
  url?: string
  embeddedDataUrl?: string
  opacity: number
}

export interface ThemeThumbnailConfig {
  kind: 'none' | 'builtin' | 'asset' | 'url'
  builtinPath?: string
  assetId?: string
  url?: string
  embeddedDataUrl?: string
}

export interface ThemeSheetStyle {
  mode: SheetThemeMode
  backgroundOpacity: number
  backgroundColor: string
  inkColor: string
  activeNoteColor: string
  measureHighlightColor: string
}

export interface ThemeFallingNoteStyle {
  style: FallingNoteStyleKind
  cornerRadius: number
  opacity: number
  glowIntensity: number
  colorTint: string
  tintStrength: number
  borderColor: string
  borderWidth: number
  pattern: SurfacePatternKind
  patternOpacity: number
  patternColor: string
  overlayImage: ThemeImageOverlayConfig
}

export interface ThemeKeyboardStyle {
  opacity: number
  whiteKeyTopColor: string
  whiteKeyBottomColor: string
  whiteKeyBorderColor: string
  blackKeyTopColor: string
  blackKeyBottomColor: string
  useCustomBlackKeyColors: boolean
  whiteLabelColor: string
  blackLabelColor: string
  activeKeyGlow: boolean
  pattern: SurfacePatternKind
  patternOpacity: number
  patternColor: string
  overlayImage: ThemeImageOverlayConfig
}

export interface ThemeWallpaperConfig {
  kind: WallpaperSourceKind
  mediaType?: WallpaperMediaType
  assetId?: string
  url?: string
  embeddedDataUrl?: string
  opacity: number
  blurPx: number
  brightness: number
  dimOverlay: string
  fit: WallpaperFit
}

export interface ThemePlayStageStyle {
  rollBackground: string
  gridOctaveColor: string
  gridNoteColor: string
  gridMeasureColor: string
  hitLineActiveColor: string
  hitLineStoppedColor: string
  noteLabelColor: string
  noteLabelStroke: string
  noteLabelFontFamily: string
  noteLabelEffect: 'none' | 'shadow' | 'glow'
  noteLabelEffectColor: string
  noteLabelEffectStrength: number
  noteCornerRadius: number
  noteGlowColor: string
  impactColors: [string, string, string]
  ambientParticles: AmbientParticleKind
}

export interface PianoGameThemeMod {
  schemaVersion: 1
  id: string
  name: string
  author: string
  version: string
  description: string
  baseMode: 'dark' | 'light'
  builtin?: boolean
  previewAccent: string
  cssVariables: Record<string, string>
  customCss: string
  thumbnail: ThemeThumbnailConfig
  stage: ThemePlayStageStyle
  sheet: ThemeSheetStyle
  notes: ThemeFallingNoteStyle
  keyboard: ThemeKeyboardStyle
  wallpaper: ThemeWallpaperConfig
  updatedAt: number
}

export interface StoredSongThemeAssignment {
  useSongTheme?: boolean
  themeId?: string | null
  wallpaperOverride?: ThemeWallpaperConfig | null
  updatedAt: number
}

export interface CssVariablePreset {
  key: string
  label: string
  defaultDark: string
  defaultLight: string
}

export const CSS_VARIABLE_PRESETS: readonly CssVariablePreset[] = [
  { key: '--color-bg-primary', label: 'Primary Surface', defaultDark: '#4a4a4a', defaultLight: '#f4f4f4' },
  { key: '--color-bg-secondary', label: 'Secondary Surface', defaultDark: '#3F3F3F', defaultLight: '#ececec' },
  { key: '--color-bg-tertiary', label: 'Play Chrome', defaultDark: '#2b2d31', defaultLight: '#e0e2e6' },
  { key: '--color-bg-header', label: 'Header Bar', defaultDark: '#333333', defaultLight: '#4a8ed4' },
  { key: '--color-bg-card', label: 'Card Surface', defaultDark: '#3d3d3d', defaultLight: '#ffffff' },
  { key: '--color-bg-elevated', label: 'Elevated Panel', defaultDark: '#3F3F3F', defaultLight: '#ffffff' },
  { key: '--color-bg-input', label: 'Input Surface', defaultDark: '#222224', defaultLight: '#ffffff' },
  { key: '--color-bg-page', label: 'Page Background', defaultDark: '#15181d', defaultLight: '#f4f4f4' },
  { key: '--color-text-primary', label: 'Primary Text', defaultDark: '#e3e4e8', defaultLight: '#2c2c2c' },
  { key: '--color-text-secondary', label: 'Secondary Text', defaultDark: '#9ca3af', defaultLight: '#6b7280' },
  { key: '--color-border-default', label: 'Border', defaultDark: 'rgba(255, 255, 255, 0.15)', defaultLight: 'rgba(0, 0, 0, 0.1)' },
  { key: '--color-btn-primary-bg', label: 'Primary Button', defaultDark: '#5a9e5a', defaultLight: '#4a9e4a' },
  { key: '--color-btn-secondary-bg', label: 'Secondary Button', defaultDark: '#5D5D5D', defaultLight: '#d8d8d8' },
  { key: '--color-accent-amber', label: 'Accent Amber', defaultDark: '#fbbf24', defaultLight: '#d97706' },
  { key: '--color-accent-blue', label: 'Accent Blue', defaultDark: '#e5e7eb', defaultLight: '#4a8ed4' },
  { key: '--color-theme-toggle', label: 'Active Toggle', defaultDark: '#69c769', defaultLight: '#4a9e4a' },
  { key: '--color-progress-fill-mid', label: 'Progress Fill', defaultDark: '#14a823', defaultLight: '#2563eb' },
]

export const DEFAULT_WALLPAPER_CONFIG: Readonly<ThemeWallpaperConfig> = {
  kind: 'none',
  mediaType: 'image',
  assetId: '',
  url: '',
  opacity: 0.75,
  blurPx: 0,
  brightness: 0.9,
  dimOverlay: 'rgba(10, 14, 24, 0.35)',
  fit: 'cover',
}

export const DEFAULT_IMAGE_OVERLAY: Readonly<ThemeImageOverlayConfig> = {
  kind: 'none',
  assetId: '',
  url: '',
  opacity: 0.45,
}

export const DEFAULT_THUMBNAIL_CONFIG: Readonly<ThemeThumbnailConfig> = {
  kind: 'none',
  builtinPath: '',
  assetId: '',
  url: '',
}

export const SHEET_THEME_PRESETS: Record<'light' | 'dark', Readonly<Omit<ThemeSheetStyle, 'mode' | 'backgroundOpacity'>>> = {
  light: {
    backgroundColor: '#f8fafc',
    inkColor: '#111827',
    activeNoteColor: '#0b84d8',
    measureHighlightColor: 'rgba(78, 183, 235, 0.22)',
  },
  dark: {
    backgroundColor: '#141821',
    inkColor: '#e5e7eb',
    activeNoteColor: '#38bdf8',
    measureHighlightColor: 'rgba(56, 189, 248, 0.18)',
  },
}

export const DEFAULT_SHEET_STYLE: Readonly<ThemeSheetStyle> = {
  mode: 'light',
  backgroundOpacity: 1,
  ...SHEET_THEME_PRESETS.light,
}

export const DEFAULT_FALLING_NOTE_STYLE: Readonly<ThemeFallingNoteStyle> = {
  style: 'classic',
  cornerRadius: 5,
  opacity: 1,
  glowIntensity: 0.55,
  colorTint: '#ffffff',
  tintStrength: 0,
  borderColor: 'rgba(0,0,0,0.32)',
  borderWidth: 0,
  pattern: 'none',
  patternOpacity: 0.28,
  patternColor: '#ffffff',
  overlayImage: { ...DEFAULT_IMAGE_OVERLAY },
}

export const DEFAULT_KEYBOARD_STYLE: Readonly<ThemeKeyboardStyle> = {
  opacity: 1,
  whiteKeyTopColor: '#f7f7f3',
  whiteKeyBottomColor: '#d7d8d2',
  whiteKeyBorderColor: '#000000',
  blackKeyTopColor: '#303030',
  blackKeyBottomColor: '#050505',
  useCustomBlackKeyColors: false,
  whiteLabelColor: '#111111',
  blackLabelColor: '#f5f5f5',
  activeKeyGlow: true,
  pattern: 'none',
  patternOpacity: 0.22,
  patternColor: '#64748b',
  overlayImage: { ...DEFAULT_IMAGE_OVERLAY },
}

export const DEFAULT_DARK_STAGE_STYLE: Readonly<ThemePlayStageStyle> = {
  rollBackground: '#303030',
  gridOctaveColor: 'rgba(255, 255, 255, 0.14)',
  gridNoteColor: 'rgba(255, 255, 255, 0.06)',
  gridMeasureColor: 'rgba(255, 255, 255, 0.1)',
  hitLineActiveColor: '#707070',
  hitLineStoppedColor: '#8b2020',
  noteLabelColor: '#ffffff',
  noteLabelStroke: 'rgba(0,0,0,0.82)',
  noteLabelFontFamily: 'sans-serif',
  noteLabelEffect: 'none',
  noteLabelEffectColor: '#000000',
  noteLabelEffectStrength: 0.5,
  noteCornerRadius: 4,
  noteGlowColor: '',
  impactColors: ['#fff4bf', '#ffd166', '#ffb703'],
  ambientParticles: 'none',
}

export interface CssModSnippet {
  id: string
  label: string
  css: string
}

export const CSS_MOD_SNIPPETS: readonly CssModSnippet[] = [
  {
    id: 'glass-topbar',
    label: 'Glass Top Bar',
    css: `.play-top-bar {\n  background: rgba(12, 18, 32, 0.72) !important;\n  backdrop-filter: blur(12px);\n  border-bottom-color: rgba(255, 255, 255, 0.14) !important;\n}`,
  },
  {
    id: 'neon-score',
    label: 'Neon Score Glow',
    css: `.score-live {\n  text-shadow: 0 0 12px rgba(125, 211, 252, 0.75);\n  letter-spacing: 0.04em;\n}`,
  },
  {
    id: 'soft-sheet',
    label: 'Warm Paper Sheet',
    css: `.sheet-panel {\n  filter: sepia(0.14) contrast(0.98);\n}`,
  },
  {
    id: 'minimal-apron',
    label: 'Sleek Apron',
    css: `.hand-apron {\n  background: linear-gradient(180deg, #0b1020 0%, #05070e 100%) !important;\n  border-top-color: rgba(125, 211, 252, 0.25) !important;\n}`,
  },
]
