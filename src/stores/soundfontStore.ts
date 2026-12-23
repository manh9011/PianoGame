import { defineStore } from 'pinia'
import {
  BUILTIN_SOUNDFONT_FILE,
  BUILTIN_SOUNDFONT_ID,
  BUILTIN_SOUNDFONT_NAME,
} from '../modules/audio/soundfontSource'
import {
  deleteStoredSoundFont,
  getBuiltInSoundFontSummaryCached,
  importAndCacheSoundFont,
  listStoredSoundFonts,
  loadBuiltInSoundFont,
  type StoredSoundFontSummary,
} from '../modules/audio/sf2Store'
import { pickDefaultPresetKey } from '../modules/audio/sf2Parser'
import { sharedSoundFontEngine } from '../modules/audio/soundfontEngine'
import type { SF2EngineStatus, SoundFontPresetMode } from '../modules/audio/sf2Synth'
import type { SampleAudioConfig } from '../modules/audio/sampleAudioSettings'
import { useSettingsStore } from './settingsStore'

const PLACEHOLDER_BUILTIN_SUMMARY: StoredSoundFontSummary = {
  id: BUILTIN_SOUNDFONT_ID,
  name: BUILTIN_SOUNDFONT_NAME,
  fileName: BUILTIN_SOUNDFONT_FILE,
  fileSize: 51_278_610,
  smplLength: 0,
  addedAt: 0,
  presets: [],
  isBuiltIn: true,
}

let statusUnsub: (() => void) | null = null

export const useSoundfontStore = defineStore('soundfont', {
  state: () => ({
    builtInSummary: null as StoredSoundFontSummary | null,
    customFonts: [] as StoredSoundFontSummary[],
    status: sharedSoundFontEngine.getStatus() as SF2EngineStatus,
    uploading: false,
    uploadMessage: '',
    libraryLoaded: false,
    builtInMetadataLoading: false,
    hydrated: false,
  }),
  getters: {
    allFonts(state): StoredSoundFontSummary[] {
      const builtIn = state.builtInSummary ?? getBuiltInSoundFontSummaryCached() ?? PLACEHOLDER_BUILTIN_SUMMARY
      return [builtIn, ...state.customFonts]
    },
    activeFont(): StoredSoundFontSummary {
      const settings = useSettingsStore()
      return this.allFonts.find(font => font.id === settings.soundFontId) ?? this.allFonts[0]
    },
    activePresets(): StoredSoundFontSummary['presets'] {
      return this.activeFont?.presets ?? []
    },
    isBuiltInActive(): boolean {
      const settings = useSettingsStore()
      return !settings.soundFontId || settings.soundFontId === BUILTIN_SOUNDFONT_ID
    },
  },
  actions: {
    async hydrate() {
      const settings = useSettingsStore()
      if (!statusUnsub) {
        statusUnsub = sharedSoundFontEngine.onStatusChange((next) => {
          this.status = next
        })
      }
      sharedSoundFontEngine.setSampleAudioConfig(settings.soundFontAudio)
      void sharedSoundFontEngine.setSelection(
        settings.soundFontId || BUILTIN_SOUNDFONT_ID,
        settings.soundFontPresetMode,
        settings.soundFontPresetKey || '0:0',
      )

      if (!this.libraryLoaded) {
        try {
          this.customFonts = await listStoredSoundFonts()
        } catch {
          this.customFonts = []
        } finally {
          this.libraryLoaded = true
        }
      }

      const cached = getBuiltInSoundFontSummaryCached()
      if (cached) this.builtInSummary = cached

      // If saved custom font was removed from IndexedDB, fall back cleanly to built-in MS Basic
      if (
        settings.soundFontId &&
        settings.soundFontId !== BUILTIN_SOUNDFONT_ID &&
        !this.customFonts.some(font => font.id === settings.soundFontId)
      ) {
        settings.setSoundFontSelection(BUILTIN_SOUNDFONT_ID, 'auto-gm', '0:0')
        void sharedSoundFontEngine.setSelection(BUILTIN_SOUNDFONT_ID, 'auto-gm', '0:0')
      }

      this.hydrated = true
    },

    async ensureBuiltInMetadata() {
      if (this.builtInSummary?.presets.length || this.builtInMetadataLoading) return
      const cached = getBuiltInSoundFontSummaryCached()
      if (cached) {
        this.builtInSummary = cached
        return
      }
      this.builtInMetadataLoading = true
      try {
        const data = await loadBuiltInSoundFont((msg) => {
          if (this.status.phase !== 'ready') {
            this.status = { phase: 'loading', message: msg, fontId: BUILTIN_SOUNDFONT_ID }
          }
        })
        this.builtInSummary = {
          id: data.record.id,
          name: data.record.name,
          fileName: data.record.fileName,
          fileSize: data.record.fileSize,
          smplLength: data.record.smplLength,
          addedAt: data.record.addedAt,
          presets: data.record.presets,
          has24BitSamples: data.record.has24BitSamples,
          parserVersion: data.record.parserVersion,
          isBuiltIn: true,
        }
      } catch (err) {
        this.status = {
          phase: 'error',
          message: err instanceof Error ? err.message : String(err),
          fontId: BUILTIN_SOUNDFONT_ID,
        }
      } finally {
        this.builtInMetadataLoading = false
      }
    },

    async selectFont(fontId: string) {
      const settings = useSettingsStore()
      const target = this.allFonts.find(font => font.id === fontId) ?? this.allFonts[0]
      if (!target) return

      const bank0Count = target.presets.filter(p => p.bank === 0).length
      const nextMode: SoundFontPresetMode = target.isBuiltIn || bank0Count >= 64
        ? settings.soundFontPresetMode
        : 'fixed'
      const nextKey = target.presets.length > 0
        ? pickDefaultPresetKey(target.presets, settings.soundFontPresetKey)
        : '0:0'

      settings.setSoundFontSelection(target.id, nextMode, nextKey)
      await sharedSoundFontEngine.setSelection(target.id, nextMode, nextKey)
    },

    async setPresetMode(mode: SoundFontPresetMode) {
      const settings = useSettingsStore()
      const safeMode: SoundFontPresetMode = mode === 'fixed' ? 'fixed' : 'auto-gm'
      const nextKey = this.activePresets.length > 0
        ? pickDefaultPresetKey(this.activePresets, settings.soundFontPresetKey)
        : (settings.soundFontPresetKey || '0:0')
      settings.setSoundFontSelection(settings.soundFontId || BUILTIN_SOUNDFONT_ID, safeMode, nextKey)
      await sharedSoundFontEngine.setSelection(settings.soundFontId || BUILTIN_SOUNDFONT_ID, safeMode, nextKey)
    },

    async selectPreset(presetKey: string) {
      const settings = useSettingsStore()
      if (!presetKey) return
      settings.setSoundFontSelection(settings.soundFontId || BUILTIN_SOUNDFONT_ID, 'fixed', presetKey)
      await sharedSoundFontEngine.setSelection(settings.soundFontId || BUILTIN_SOUNDFONT_ID, 'fixed', presetKey)
    },

    async stepPreset(delta: -1 | 1) {
      const presets = this.activePresets
      if (!presets.length) return
      const settings = useSettingsStore()
      const curIdx = presets.findIndex(p => p.key === settings.soundFontPresetKey)
      const nextIdx = curIdx < 0
        ? 0
        : (curIdx + delta + presets.length) % presets.length
      await this.selectPreset(presets[nextIdx].key)
    },

    async uploadFile(file: File): Promise<{ warning?: string }> {
      if (this.uploading) return {}
      this.uploading = true
      this.uploadMessage = file.name
      try {
        const result = await importAndCacheSoundFont(file, (msg) => {
          this.uploadMessage = msg
        })
        this.customFonts = [result.summary, ...this.customFonts.filter(f => f.id !== result.summary.id)]
        const bank0Count = result.summary.presets.filter(p => p.bank === 0).length
        const nextMode: SoundFontPresetMode = bank0Count >= 64 ? 'auto-gm' : 'fixed'
        const nextKey = pickDefaultPresetKey(result.summary.presets)
        const settings = useSettingsStore()
        settings.setSoundFontSelection(result.summary.id, nextMode, nextKey)
        await sharedSoundFontEngine.setSelection(result.summary.id, nextMode, nextKey)
        return { warning: result.warning }
      } finally {
        this.uploading = false
        this.uploadMessage = ''
      }
    },

    async deleteFont(fontId: string) {
      if (!fontId || fontId === BUILTIN_SOUNDFONT_ID) return
      await deleteStoredSoundFont(fontId)
      this.customFonts = this.customFonts.filter(f => f.id !== fontId)
      const settings = useSettingsStore()
      if (settings.soundFontId === fontId) {
        settings.setSoundFontSelection(BUILTIN_SOUNDFONT_ID, 'auto-gm', '0:0')
        await sharedSoundFontEngine.setSelection(BUILTIN_SOUNDFONT_ID, 'auto-gm', '0:0')
      }
    },

    patchAudio(patch: Partial<SampleAudioConfig>) {
      const settings = useSettingsStore()
      settings.patchSoundFontAudio(patch)
      sharedSoundFontEngine.setSampleAudioConfig(settings.soundFontAudio)
    },

    resetAudio() {
      const settings = useSettingsStore()
      settings.resetSoundFontAudio()
      sharedSoundFontEngine.setSampleAudioConfig(settings.soundFontAudio)
    },

    async previewSound() {
      await sharedSoundFontEngine.playPreviewChord()
    },
  },
})
