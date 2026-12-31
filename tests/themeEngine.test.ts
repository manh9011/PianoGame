import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildYouTubeEmbedUrl,
  detectWallpaperMediaType,
  extractYouTubeVideoId,
  parseImportedThemeFile,
  resolveEffectiveTheme,
  normalizeStageStyle,
  resolveSheetColors,
  sanitizeThemeCss,
  serializeThemeModForExport,
} from '../src/modules/theme/themeEngine'
import { BUILTIN_THEMES, cloneThemeMod } from '../src/modules/theme/builtinThemes'
import { clampHand3dApronScale } from '../src/modules/hand3d/types'
import { DEFAULT_WALLPAPER_CONFIG } from '../src/modules/theme/themeTypes'
import { normalizeThemeMod } from '../src/modules/theme/themeEngine'

test('sanitizeThemeCss strips unsafe tags, @import, expression(), and javascript:', () => {
  const raw = [
    '@import url("https://evil.example/a.css");',
    '.play-top-bar { color: red; }',
    '</style><script>alert(1)</script><style>',
    '.x { width: expression(alert(1)); background: url(javascript:alert(2)); }',
  ].join('\n')

  const cleaned = sanitizeThemeCss(raw)
  assert.doesNotMatch(cleaned, /@import/i)
  assert.doesNotMatch(cleaned, /<\/style/i)
  assert.doesNotMatch(cleaned, /<script/i)
  assert.doesNotMatch(cleaned, /expression\s*\(/i)
  assert.doesNotMatch(cleaned, /javascript\s*:/i)
  assert.match(cleaned, /\.play-top-bar\s*\{\s*color:\s*red;\s*\}/)
  assert.equal(sanitizeThemeCss('  .x { color: red; }  \n'), '  .x { color: red; }  \n')
})

test('extractYouTubeVideoId parses standard URLs, shorts, embeds, music, and bare IDs', () => {
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=42'), 'dQw4w9WgXcQ')
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(extractYouTubeVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(extractYouTubeVideoId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(extractYouTubeVideoId('https://example.com/video.mp4'), null)
  assert.equal(extractYouTubeVideoId('too-short'), null)

  const embedUrl = buildYouTubeEmbedUrl('dQw4w9WgXcQ')
  assert.match(embedUrl, /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?/)
  assert.match(embedUrl, /loop=1/)
  assert.match(embedUrl, /playlist=dQw4w9WgXcQ/)
  assert.match(embedUrl, /mute=1/)
})

test('detectWallpaperMediaType classifies image, video, and youtube sources', () => {
  assert.equal(detectWallpaperMediaType('https://youtu.be/dQw4w9WgXcQ'), 'youtube')
  assert.equal(detectWallpaperMediaType('https://cdn.example.com/bg.mp4?v=1'), 'video')
  assert.equal(detectWallpaperMediaType('https://cdn.example.com/bg.webm'), 'video')
  assert.equal(detectWallpaperMediaType('', 'video/webm'), 'video')
  assert.equal(detectWallpaperMediaType('https://cdn.example.com/bg.gif'), 'image')
  assert.equal(detectWallpaperMediaType('https://cdn.example.com/bg.png'), 'image')
  assert.equal(detectWallpaperMediaType('', 'image/webp'), 'image')
})

test('serializeThemeModForExport and parseImportedThemeFile round-trip JSON and avoid builtin collisions', () => {
  const builtin = BUILTIN_THEMES.find(t => t.id === 'builtin:winter-frost')!
  const json = serializeThemeModForExport(builtin)
  const imported = parseImportedThemeFile(json, 'winter.pgtheme.json')

  assert.ok(imported)
  assert.equal(imported.builtin, false)
  assert.ok(imported.id.startsWith('mod:'))
  assert.notEqual(imported.id, builtin.id)
  assert.equal(imported.name, builtin.name)
  assert.equal(imported.stage.ambientParticles, 'snow')
})

test('parseImportedThemeFile imports raw CSS as a custom theme mod', () => {
  const css = '  /* Neon mod */\n.play-top-bar { border-bottom-color: #38bdf8; }\n  '
  const imported = parseImportedThemeFile(css, 'NeonGlow.css')
  assert.ok(imported)
  assert.equal(imported.builtin, false)
  assert.equal(imported.name, 'NeonGlow')
  assert.equal(imported.customCss, css)
  const jsonRoundTrip = parseImportedThemeFile(serializeThemeModForExport(imported), 'roundtrip.pgtheme.json')
  assert.equal(jsonRoundTrip.customCss, css)
})

test('resolveEffectiveTheme applies global, song theme, and song wallpaper override precedence', () => {
  const classic = BUILTIN_THEMES[0]
  const autumn = BUILTIN_THEMES.find(t => t.id === 'builtin:autumn-maple')!
  const custom = cloneThemeMod(autumn, { id: 'mod:custom-1', name: 'Custom Autumn', builtin: false })
  const allThemes = [...BUILTIN_THEMES, custom]

  assert.equal(resolveEffectiveTheme(classic, allThemes, null).id, classic.id)

  const withSongTheme = resolveEffectiveTheme(classic, allThemes, {
    themeId: custom.id,
    updatedAt: 1,
  })
  assert.equal(withSongTheme.id, custom.id)

  const overrideWallpaper = {
    ...DEFAULT_WALLPAPER_CONFIG,
    kind: 'url' as const,
    mediaType: 'image' as const,
    url: 'https://example.com/forest.jpg',
    opacity: 0.65,
  }
  const withWallpaperOnly = resolveEffectiveTheme(classic, allThemes, {
    themeId: null,
    wallpaperOverride: overrideWallpaper,
    updatedAt: 2,
  })
  assert.equal(withWallpaperOnly.id, classic.id)
  assert.equal(withWallpaperOnly.wallpaper.url, 'https://example.com/forest.jpg')
  assert.equal(withWallpaperOnly.wallpaper.opacity, 0.65)

  const disabledSongTheme = resolveEffectiveTheme(classic, allThemes, {
    useSongTheme: false,
    themeId: custom.id,
    wallpaperOverride: overrideWallpaper,
    updatedAt: 3,
  })
  assert.equal(disabledSongTheme.id, classic.id)
  assert.notEqual(disabledSongTheme.wallpaper.url, 'https://example.com/forest.jpg')

  const enabledSongTheme = resolveEffectiveTheme(classic, allThemes, {
    useSongTheme: true,
    themeId: custom.id,
    wallpaperOverride: overrideWallpaper,
    updatedAt: 4,
  })
  assert.equal(enabledSongTheme.id, custom.id)
  assert.equal(enabledSongTheme.wallpaper.url, 'https://example.com/forest.jpg')
})

test('clampHand3dApronScale clamps to 0..120 in steps of 5 and defaults invalid values to 100', () => {
  assert.equal(clampHand3dApronScale(-10), 0)
  assert.equal(clampHand3dApronScale(150), 120)
  assert.equal(clampHand3dApronScale(73), 75)
  assert.equal(clampHand3dApronScale(0), 0)
  assert.equal(clampHand3dApronScale(120), 120)
  assert.equal(clampHand3dApronScale(Number.NaN), 100)
})

test('theme surface opacity clamps into range and defaults legacy values', () => {
  const base = BUILTIN_THEMES[0]
  assert.equal(normalizeThemeMod({ ...base, keyboard: { ...base.keyboard, opacity: -1 } }).keyboard.opacity, 0)
  assert.equal(normalizeThemeMod({ ...base, sheet: { ...base.sheet, backgroundOpacity: 2 } }).sheet.backgroundOpacity, 1)
  assert.equal(normalizeThemeMod({ ...base, keyboard: { ...base.keyboard, opacity: Number.NaN }, sheet: { ...base.sheet, backgroundOpacity: Number.NaN } }).keyboard.opacity, 1)
  assert.equal(normalizeThemeMod({ ...base, keyboard: { ...base.keyboard, opacity: Number.NaN }, sheet: { ...base.sheet, backgroundOpacity: Number.NaN } }).sheet.backgroundOpacity, 1)
})

test('resolveSheetColors supports light, dark, and custom modes', () => {
  const light = resolveSheetColors({
    mode: 'light',
    backgroundOpacity: 0.4,
    backgroundColor: '#123456',
    inkColor: '#abcdef',
    activeNoteColor: '#ff0000',
    measureHighlightColor: 'rgba(0,0,0,0.1)',
  })
  assert.equal(light.backgroundOpacity, 0.4)
  assert.equal(light.backgroundColor, '#f8fafc')
  assert.equal(light.inkColor, '#111827')

  const dark = resolveSheetColors({
    mode: 'dark',
    backgroundOpacity: 0.4,
    backgroundColor: '#ffffff',
    inkColor: '#000000',
    activeNoteColor: '#ff0000',
    measureHighlightColor: 'rgba(0,0,0,0.1)',
  })
  assert.equal(dark.backgroundOpacity, 0.4)
  assert.equal(dark.backgroundColor, '#141821')
  assert.equal(dark.inkColor, '#e5e7eb')

  const custom = resolveSheetColors({
    mode: 'custom',
    backgroundOpacity: 0.4,
    backgroundColor: '#fdf7fa',
    inkColor: '#3b1d33',
    activeNoteColor: '#db2777',
    measureHighlightColor: 'rgba(244, 114, 182, 0.2)',
  })
  assert.equal(custom.backgroundOpacity, 0.4)
  assert.equal(custom.backgroundColor, '#fdf7fa')
  assert.equal(custom.inkColor, '#3b1d33')
  assert.equal(custom.activeNoteColor, '#db2777')
})

test('theme export/import preserves sheet, notes, keyboard, thumbnail and embedded images', () => {
  const sakura = BUILTIN_THEMES.find(t => t.id === 'builtin:spring-sakura')!
  const fakeImg = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='
  const json = serializeThemeModForExport(sakura, {
    thumbnail: fakeImg,
    keyboardOverlay: fakeImg,
    noteOverlay: fakeImg,
  })
  const imported = parseImportedThemeFile(json, 'sakura.pgtheme.json')
  assert.equal(imported.sheet.mode, 'custom')
  assert.equal(imported.sheet.backgroundOpacity, 1)
  assert.equal(imported.keyboard.opacity, 1)
  assert.equal(imported.sheet.backgroundColor, '#fdf7fa')
  assert.equal(imported.notes.style, 'glass')
  assert.equal(imported.notes.pattern, 'sakura')
  assert.equal(imported.keyboard.pattern, 'sakura')
  assert.equal(imported.keyboard.useCustomBlackKeyColors, true)
  assert.equal(imported.thumbnail.embeddedDataUrl, fakeImg)
  assert.equal(imported.keyboard.overlayImage.embeddedDataUrl, fakeImg)
  assert.equal(imported.notes.overlayImage.embeddedDataUrl, fakeImg)
})

test('parseImportedThemeFile stays backward-compatible with legacy JSON missing sheet/notes/keyboard/thumbnail', () => {
  const legacyJson = JSON.stringify({
    schemaVersion: 1,
    id: 'mod:legacy',
    name: 'Legacy Theme',
    baseMode: 'dark',
    cssVariables: { '--color-bg-header': '#111111' },
    stage: { noteCornerRadius: 9, ambientParticles: 'snow' },
  })
  const imported = parseImportedThemeFile(legacyJson, 'legacy.pgtheme.json')
  assert.equal(imported.name, 'Legacy Theme')
  assert.equal(imported.sheet.mode, 'light')
  assert.equal(imported.sheet.backgroundOpacity, 1)
  assert.equal(imported.keyboard.opacity, 1)
  assert.equal(imported.notes.style, 'classic')
  assert.equal(imported.notes.cornerRadius, 9)
  assert.equal(imported.keyboard.useCustomBlackKeyColors, false)
  assert.equal(imported.thumbnail.kind, 'none')
})

test('normalizeStageStyle preserves legacy off label effects and validates new glow settings', () => {
  const legacy = normalizeStageStyle({ noteLabelFontFamily: 'Georgia, serif' })
  assert.equal(legacy.noteLabelEffect, 'none')
  assert.equal(legacy.noteLabelEffectColor, '#000000')
  assert.equal(legacy.noteLabelEffectStrength, 0.5)

  const glow = normalizeStageStyle({ noteLabelEffect: 'glow', noteLabelEffectColor: ' #22d3ee ', noteLabelEffectStrength: 4 })
  assert.equal(glow.noteLabelEffect, 'glow')
  assert.equal(glow.noteLabelEffectColor, '#22d3ee')
  assert.equal(glow.noteLabelEffectStrength, 1)

  const invalid = normalizeStageStyle({ noteLabelEffect: 'blur', noteLabelEffectColor: 'url(evil)', noteLabelEffectStrength: -2 })
  assert.equal(invalid.noteLabelEffect, 'none')
  assert.equal(invalid.noteLabelEffectColor, '#000000')
  assert.equal(invalid.noteLabelEffectStrength, 0)

  const classic = BUILTIN_THEMES.find(t => t.id === 'builtin:classic-dark')!
  const sakura = BUILTIN_THEMES.find(t => t.id === 'builtin:spring-sakura')!
  assert.equal(classic.stage.noteLabelEffect, 'none')
  assert.equal(sakura.stage.noteLabelEffect, 'none')
  const exported = serializeThemeModForExport({ ...sakura, stage: { ...sakura.stage, noteLabelEffect: 'shadow', noteLabelEffectColor: '#112233', noteLabelEffectStrength: 0.75 } })
  const imported = parseImportedThemeFile(exported, 'shadow.pgtheme.json')
  assert.equal(imported.stage.noteLabelEffect, 'shadow')
  assert.equal(imported.stage.noteLabelEffectColor, '#112233')
  assert.equal(imported.stage.noteLabelEffectStrength, 0.75)
})

test('builtin liquid-glass preset ships cover thumbnail and frosted glass blur CSS', () => {
  const glass = BUILTIN_THEMES.find(t => t.id === 'builtin:liquid-glass')
  assert.ok(glass)
  assert.deepEqual(glass.thumbnail, { kind: 'builtin', builtinPath: 'themes/liquid-glass.jpg' })
  assert.match(glass.customCss, /backdrop-filter:\s*blur\(18px\)/)
  assert.match(glass.customCss, /-webkit-backdrop-filter:\s*blur\(18px\)/)
  for (const selector of ['.popover-container', '.dialog-container', '.settings-section-body', '.score-card', '.sheet-panel']) {
    assert.ok(glass.customCss.includes(selector), `missing glass selector ${selector}`)
  }
  assert.doesNotMatch(glass.customCss, /\.settings-section,/)
})

test('builtin classic-dark preset keeps classic greens and replaces accent blue with white', () => {
  const classic = BUILTIN_THEMES.find(t => t.id === 'builtin:classic-dark')
  assert.ok(classic)
  assert.equal(classic.previewAccent, '#f3f4f6')
  assert.equal(classic.cssVariables['--color-hero-primary-bg'], '#89edb4')
  assert.equal(classic.cssVariables['--color-hero-primary-hover'], '#a6f4c8')
  assert.equal(classic.cssVariables['--color-hero-primary-text'], '#10281d')
  assert.equal(classic.cssVariables['--color-accent-blue'], '#e5e7eb')
  assert.equal(classic.cssVariables['--color-accent-blue-text'], '#111111')
  assert.equal(classic.cssVariables['--color-btn-primary-bg'], undefined)
  assert.equal(classic.cssVariables['--color-accent-green'], undefined)
})
