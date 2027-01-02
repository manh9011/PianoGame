import { acceptHMRUpdate, defineStore } from 'pinia'
import { BUILTIN_THEMES, cloneThemeMod, DEFAULT_DARK_THEME_ID, DEFAULT_LIGHT_THEME_ID } from '../modules/theme/builtinThemes'
import {
  applyThemeToDocument,
  generateThemeModId,
  getFallbackTheme,
  normalizeThemeMod,
  parseImportedThemeFile,
  resolveEffectiveTheme,
  serializeThemeModForExport,
  type EmbeddedThemeImages,
} from '../modules/theme/themeEngine'
import { loadCustomThemeMods, saveCustomThemeMods } from '../modules/theme/themeStorage'
import type { PianoGameThemeMod, StoredSongThemeAssignment, ThemeWallpaperConfig } from '../modules/theme/themeTypes'
import { loadRenderAssetBlob, removeRenderAsset, saveRenderAsset } from '../modules/storage/renderAssetStore'
import { useSettingsStore } from './settingsStore'
import { useProfileStore } from './profileStore'

const MAX_EMBED_IMAGE_BYTES = 4 * 1024 * 1024

function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:([^;,]+)?(?:;base64)?,(.*)$/s.exec(dataUrl)
  if (!match) return null
  const mime = match[1] || 'application/octet-stream'
  const b64 = match[2] || ''
  try {
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
    return new Blob([bytes], { type: mime })
  } catch {
    return null
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read blob'))
    reader.readAsDataURL(blob)
  })
}

function collectThemeAssetIds(theme: PianoGameThemeMod): string[] {
  const ids = new Set<string>()
  if (theme.wallpaper.assetId) ids.add(theme.wallpaper.assetId)
  if (theme.thumbnail.assetId) ids.add(theme.thumbnail.assetId)
  if (theme.keyboard.overlayImage.assetId) ids.add(theme.keyboard.overlayImage.assetId)
  if (theme.notes.overlayImage.assetId) ids.add(theme.notes.overlayImage.assetId)
  return [...ids]
}

async function tryEmbedImageAsset(assetId?: string): Promise<string | null> {
  if (!assetId) return null
  const blob = await loadRenderAssetBlob(assetId)
  if (blob && blob.type.startsWith('image/') && blob.size <= MAX_EMBED_IMAGE_BYTES) {
    return await blobToDataUrl(blob)
  }
  return null
}

export const useThemeStore = defineStore('theme', {
  state: () => ({
    customThemes: [] as PianoGameThemeMod[],
    activeSongId: null as string | null,
    draftOverride: null as PianoGameThemeMod | null,
    hydrated: false,
  }),
  getters: {
    allThemes(state): PianoGameThemeMod[] {
      return [...BUILTIN_THEMES, ...state.customThemes]
    },
    globalTheme(): PianoGameThemeMod {
      const settings = useSettingsStore()
      const targetId = settings.activeThemeId
        || (settings.theme === 'light' ? DEFAULT_LIGHT_THEME_ID : DEFAULT_DARK_THEME_ID)
      return this.allThemes.find(t => t.id === targetId) ?? getFallbackTheme(settings.theme)
    },
    activeSongAssignment(state): StoredSongThemeAssignment | null {
      if (!state.activeSongId) return null
      const profiles = useProfileStore()
      return profiles.getSongThemeAssignment(state.activeSongId)
    },
    effectiveTheme(state): PianoGameThemeMod {
      if (state.draftOverride) return state.draftOverride
      return resolveEffectiveTheme(this.globalTheme, this.allThemes, this.activeSongAssignment)
    },
  },
  actions: {
    async hydrate() {
      if (this.hydrated) return
      const settings = useSettingsStore()
      this.customThemes = await loadCustomThemeMods()
      if (!settings.activeThemeId) {
        const mapped = settings.theme === 'light' ? DEFAULT_LIGHT_THEME_ID : DEFAULT_DARK_THEME_ID
        settings.setActiveThemeId(mapped, settings.theme)
      }
      this.hydrated = true
      this.applyActiveTheme()
    },
    applyActiveTheme() {
      const settings = useSettingsStore()
      applyThemeToDocument(this.effectiveTheme, {
        customCssEnabled: settings.themeCustomCssEnabled,
      })
    },
    setActiveSongId(songId: string | null) {
      this.activeSongId = songId || null
      this.applyActiveTheme()
    },
    setDraftOverride(theme: PianoGameThemeMod | null) {
      this.draftOverride = theme ? normalizeThemeMod(theme) : null
      this.applyActiveTheme()
    },
    setCustomCssEnabled(enabled: boolean) {
      const settings = useSettingsStore()
      settings.setThemeCustomCssEnabled(enabled)
      this.applyActiveTheme()
    },
    getThemeById(id: string | null | undefined): PianoGameThemeMod | undefined {
      if (!id) return undefined
      return this.allThemes.find(t => t.id === id)
    },
    selectGlobalTheme(themeId: string) {
      const found = this.getThemeById(themeId)
      if (!found) return
      const settings = useSettingsStore()
      settings.setActiveThemeId(found.id, found.baseMode)
      this.draftOverride = null
      this.applyActiveTheme()
    },
    getSongAssignment(songId: string | null | undefined): StoredSongThemeAssignment | null {
      if (!songId) return null
      const profiles = useProfileStore()
      return profiles.getSongThemeAssignment(songId)
    },
    setSongScope(songId: string, nextScope: 'global' | 'song') {
      if (!songId) return
      const profiles = useProfileStore()
      const current = profiles.getSongThemeAssignment(songId)
      if (nextScope === 'global') {
        if (current && (current.themeId || current.wallpaperOverride)) {
          profiles.setSongThemeAssignment(songId, {
            useSongTheme: false,
            themeId: current.themeId ?? null,
            wallpaperOverride: current.wallpaperOverride ?? null,
            updatedAt: Date.now(),
          })
        } else {
          profiles.setSongThemeAssignment(songId, null)
        }
      } else {
        profiles.setSongThemeAssignment(songId, {
          useSongTheme: true,
          themeId: current?.themeId ?? this.globalTheme.id,
          wallpaperOverride: current?.wallpaperOverride ?? null,
          updatedAt: Date.now(),
        })
      }
      this.draftOverride = null
      this.applyActiveTheme()
    },
    setSongTheme(songId: string, assignment: StoredSongThemeAssignment | null) {
      if (!songId) return
      const profiles = useProfileStore()
      profiles.setSongThemeAssignment(
        songId,
        assignment ? { ...assignment, useSongTheme: assignment.useSongTheme ?? true } : null,
      )
      this.draftOverride = null
      this.applyActiveTheme()
    },
    setSongWallpaperOverride(songId: string, wallpaper: ThemeWallpaperConfig | null) {
      if (!songId) return
      const profiles = useProfileStore()
      const current = profiles.getSongThemeAssignment(songId)
      profiles.setSongThemeAssignment(songId, {
        useSongTheme: true,
        themeId: current?.themeId ?? null,
        wallpaperOverride: wallpaper && wallpaper.kind !== 'none' ? wallpaper : null,
        updatedAt: Date.now(),
      })
      this.applyActiveTheme()
    },
    async persistCustomThemes() {
      await saveCustomThemeMods(this.customThemes)
    },
    async saveCustomTheme(theme: PianoGameThemeMod, selectGlobal = false): Promise<PianoGameThemeMod> {
      const normalized = normalizeThemeMod({
        ...theme,
        id: theme.id && !theme.id.startsWith('builtin:') ? theme.id : generateThemeModId('mod'),
        builtin: false,
        updatedAt: Date.now(),
      })
      const idx = this.customThemes.findIndex(t => t.id === normalized.id)
      if (idx >= 0) {
        this.customThemes = this.customThemes.map((item, i) => (i === idx ? normalized : item))
      } else {
        this.customThemes = [...this.customThemes, normalized]
      }
      await this.persistCustomThemes()
      if (selectGlobal) {
        const settings = useSettingsStore()
        settings.setActiveThemeId(normalized.id, normalized.baseMode)
      }
      this.applyActiveTheme()
      return normalized
    },
    async duplicateTheme(sourceId: string, newName?: string, selectGlobal = true): Promise<PianoGameThemeMod> {
      const source = this.getThemeById(sourceId) ?? this.globalTheme
      const cloned = cloneThemeMod(source, {
        id: generateThemeModId('mod'),
        name: newName?.trim() || `${source.name} (Mod)`,
        builtin: false,
        updatedAt: Date.now(),
      })
      return await this.saveCustomTheme(cloned, selectGlobal)
    },
    async createBlankMod(name = 'New Theme Mod', baseMode: 'dark' | 'light' = 'dark'): Promise<PianoGameThemeMod> {
      const base = getFallbackTheme(baseMode)
      const mod = cloneThemeMod(base, {
        id: generateThemeModId('mod'),
        name,
        author: '',
        version: '1.0.0',
        description: '',
        baseMode,
        builtin: false,
        cssVariables: {},
        customCss: '',
        updatedAt: Date.now(),
      })
      return await this.saveCustomTheme(mod, true)
    },
    isAssetReferencedElsewhere(assetId: string, excludeThemeId?: string): boolean {
      if (!assetId) return false
      if (this.customThemes.some(t => t.id !== excludeThemeId && collectThemeAssetIds(t).includes(assetId))) {
        return true
      }
      const profiles = useProfileStore()
      for (const p of profiles.allProfiles) {
        for (const assign of Object.values(p.songThemesBySongId ?? {})) {
          if (assign?.wallpaperOverride?.assetId === assetId) return true
        }
      }
      return false
    },
    async deleteCustomTheme(themeId: string) {
      if (themeId.startsWith('builtin:')) return
      const target = this.customThemes.find(t => t.id === themeId)
      if (!target) return
      const assetIds = collectThemeAssetIds(target)
      this.customThemes = this.customThemes.filter(t => t.id !== themeId)
      await this.persistCustomThemes()

      const settings = useSettingsStore()
      if (settings.activeThemeId === themeId) {
        const fallbackId = target.baseMode === 'light' ? DEFAULT_LIGHT_THEME_ID : DEFAULT_DARK_THEME_ID
        settings.setActiveThemeId(fallbackId, target.baseMode)
      }
      if (this.draftOverride?.id === themeId) {
        this.draftOverride = null
      }
      for (const assetId of assetIds) {
        if (!this.isAssetReferencedElsewhere(assetId, themeId)) {
          await removeRenderAsset(assetId).catch(() => {})
        }
      }
      this.applyActiveTheme()
    },
    async uploadWallpaperAsset(file: File): Promise<{ assetId: string; mediaType: 'image' | 'video' }> {
      const record = await saveRenderAsset(file, file.name)
      const mediaType: 'image' | 'video' = file.type.startsWith('video/') || /\.(mp4|webm|mov|ogv|m4v)$/i.test(file.name)
        ? 'video'
        : 'image'
      return { assetId: record.id, mediaType }
    },
    async uploadImageAsset(file: File): Promise<{ assetId: string }> {
      const record = await saveRenderAsset(file, file.name)
      return { assetId: record.id }
    },
    async importThemeFromText(content: string, filename = 'theme.pgtheme.json'): Promise<PianoGameThemeMod> {
      const imported = parseImportedThemeFile(content, filename)
      if (imported.wallpaper.embeddedDataUrl) {
        const blob = dataUrlToBlob(imported.wallpaper.embeddedDataUrl)
        if (blob) {
          const saved = await saveRenderAsset(blob, `${imported.name}-wallpaper`)
          imported.wallpaper = {
            ...imported.wallpaper,
            kind: 'asset',
            mediaType: blob.type.startsWith('video/') ? 'video' : 'image',
            assetId: saved.id,
          }
          delete imported.wallpaper.embeddedDataUrl
        }
      }
      if (imported.thumbnail.embeddedDataUrl) {
        const blob = dataUrlToBlob(imported.thumbnail.embeddedDataUrl)
        if (blob) {
          const saved = await saveRenderAsset(blob, `${imported.name}-cover`)
          imported.thumbnail = {
            kind: 'asset',
            assetId: saved.id,
            builtinPath: '',
            url: '',
          }
        }
      }
      if (imported.keyboard.overlayImage.embeddedDataUrl) {
        const blob = dataUrlToBlob(imported.keyboard.overlayImage.embeddedDataUrl)
        if (blob) {
          const saved = await saveRenderAsset(blob, `${imported.name}-keyboard`)
          imported.keyboard.overlayImage = {
            kind: 'asset',
            assetId: saved.id,
            url: '',
            opacity: imported.keyboard.overlayImage.opacity,
          }
        }
      }
      if (imported.notes.overlayImage.embeddedDataUrl) {
        const blob = dataUrlToBlob(imported.notes.overlayImage.embeddedDataUrl)
        if (blob) {
          const saved = await saveRenderAsset(blob, `${imported.name}-notes`)
          imported.notes.overlayImage = {
            kind: 'asset',
            assetId: saved.id,
            url: '',
            opacity: imported.notes.overlayImage.opacity,
          }
        }
      }
      return await this.saveCustomTheme(imported, true)
    },
    async exportThemeToJson(themeId: string, includeLocalImage = true): Promise<string> {
      const target = this.getThemeById(themeId) ?? this.effectiveTheme
      const embedded: EmbeddedThemeImages = {}
      if (includeLocalImage) {
        if (target.wallpaper.kind === 'asset' && target.wallpaper.mediaType !== 'video') {
          embedded.wallpaper = await tryEmbedImageAsset(target.wallpaper.assetId)
        }
        if (target.thumbnail.kind === 'asset') {
          embedded.thumbnail = await tryEmbedImageAsset(target.thumbnail.assetId)
        }
        if (target.keyboard.overlayImage.kind === 'asset') {
          embedded.keyboardOverlay = await tryEmbedImageAsset(target.keyboard.overlayImage.assetId)
        }
        if (target.notes.overlayImage.kind === 'asset') {
          embedded.noteOverlay = await tryEmbedImageAsset(target.notes.overlayImage.assetId)
        }
      }
      return serializeThemeModForExport(target, embedded)
    },
  },
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useThemeStore, import.meta.hot))
}
