import { acceptHMRUpdate, defineStore } from 'pinia'
import type { SupportedLocale } from '../i18n'
import { setI18nLocale } from '../i18n'
import { parseCustomNoteNames } from '../modules/render/pianoLabels'
import type { FingerBadgeShape, FingeringOverflowVoiceMode, FloatingControllerLayout, Hand3dFingerRing, Hand3dQuality, Hand3dSkinTone, Hand3dVisibleHands, Hand3dWristAccessory, KeyIndicatorShape, KeyOpacityPreviewMode, LabelMode, KeyboardRange, KeyboardRangeMode, MicrophoneInputConfig, MusicInputDeviceConfig, MusicOutputDeviceConfig, RecordVideoOrientation, RecordVideoSize, SheetMusicNoteLabelMode, UserSettings } from '../types/settings'
import { loadSettings, saveSettings, defaultSettings } from '../modules/settings/userSettings'
import {
  createDefaultBuiltInSynthOutputConfig,
  createDefaultMicrophoneInputConfig,
  createDefaultMidiInputDeviceConfig,
  createDefaultMidiOutputDeviceConfig,
  createDefaultVirtualPianoInputConfig,
  normalizeInputDeviceConfig,
  normalizeMicrophoneInputConfig,
  normalizeOutputDeviceConfig,
} from '../modules/settings/musicDevices'
import { clampLeadInDuration, clampOctaveShift, clampZoomPercent, clampSpeed } from '../modules/game/playSession'
import { persistQueue } from '../modules/storage/indexedDb'

import { DEFAULT_SHORTCUTS, type ShortcutCategory, type ShortcutsConfig } from '../modules/settings/defaultShortcuts'
import {
  clampKeyIndicatorOutlineThickness,
  clampKeyIndicatorSizeOffset,
  clampKeyIndicatorYOffset,
} from '../modules/render/keyIndicatorRenderer'
import {
  clampFingerBadgeOffsetY,
  clampFingerBadgeSizeOffset,
} from '../modules/render/pianoRollLayout'
import { clampKeyOpacityPreviewLevel } from '../modules/render/upcomingKeyPreview'
import { clampFloatingRatio, clampFloatingScale } from '../modules/render/floatingControllerPosition'
import { cloneSampleAudioConfig, createDefaultSampleAudioConfig, type SampleAudioConfig } from '../modules/audio/sampleAudioSettings'
import type { SoundFontPresetMode } from '../modules/audio/sf2Synth'
import { BUILTIN_SOUNDFONT_ID } from '../modules/audio/soundfontSource'
import {
  clampHand3dApronScale,
  clampHand3dCameraTilt,
  clampHand3dDynamics,
  clampHand3dOpacity,
  clampHand3dRestCurl,
  clampHand3dScale,
  HAND3D_DEFAULTS,
  normalizeHand3dFingerRing,
  normalizeHand3dQuality,
  normalizeHand3dSkinTone,
  normalizeHand3dVisibleHands,
  normalizeHand3dWristAccessory,
} from '../modules/hand3d/types'

function updateThemeMetaColor(theme: 'dark' | 'light') {
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', theme === 'light' ? '#f6f7fb' : '#202020')
}

function updateViewportMeta(compact: boolean) {
  const meta = document.querySelector('meta[name="viewport"]')
  if (!meta) return

  const targetWidth = compact ? 1920 : 1600
  meta.setAttribute('content', `width=${targetWidth}, viewport-fit=cover, user-scalable=no`)
}

export const useSettingsStore = defineStore('settings', {
  state: () => ({
    ...defaultSettings,
    loading: false,
    initialized: false,
  }),
  getters: {
    customNoteNames: (state) => state.customNoteNamesEnabled ? parseCustomNoteNames(state.customNoteNamesText) ?? undefined : undefined,
    enabledMidiInputIds: (state): string[] =>
      Object.entries(state.musicInputDevices)
        .filter(([, cfg]) => cfg.enabled)
        .map(([id]) => id),
    enabledMidiOutputIds: (state): string[] =>
      Object.entries(state.musicOutputDevices)
        .filter(([, cfg]) => cfg.enabled)
        .map(([id]) => id),
    musicOutputRuntimeConfig: (state) => ({
      builtInSynth: state.builtInSynthOutput,
      midiOutputs: Object.entries(state.musicOutputDevices)
        .filter(([, cfg]) => cfg.enabled)
        .map(([id, config]) => ({ id, config })),
    }),
    musicInputRuntimeConfig: (state) => ({
      virtualPiano: state.virtualPianoInput,
      microphone: state.microphoneInput,
      midiInputs: Object.entries(state.musicInputDevices)
        .filter(([, cfg]) => cfg.enabled)
        .map(([id, config]) => ({ id, config })),
    }),
  },
  actions: {
    async hydrate() {
      if (this.initialized) return
      this.loading = true
      try {
        const settings = await loadSettings()
        Object.assign(this.$state, settings, { initialized: true, loading: false })
        document.documentElement.dataset.theme = this.theme
        updateThemeMetaColor(this.theme)
        updateViewportMeta(this.advancedCompactMode)
        setI18nLocale(this.locale)
      } catch (error) {
        console.error('[Settings Store] Lỗi khi hydrate:', error)
        this.loading = false
      }
    },
    persist() {
      const { loading, initialized, ...settings } = this.$state
      const plainSettings = JSON.parse(JSON.stringify(settings))
      persistQueue.enqueue(() => saveSettings(plainSettings))
    },
    patchSettings(settings: Partial<UserSettings>) {
      const prevMidiInputId = this.midiInputId
      const prevMidiOutputId = this.midiOutputId
      Object.assign(this.$state, settings)
      if (settings.midiInputId !== undefined && settings.musicInputDevices === undefined) {
        const nextInputs = { ...this.musicInputDevices }
        const trimmed = settings.midiInputId.trim()
        if (!trimmed && prevMidiInputId && nextInputs[prevMidiInputId]) {
          nextInputs[prevMidiInputId] = { ...nextInputs[prevMidiInputId], enabled: false }
        } else if (trimmed) {
          const base = nextInputs[trimmed] ?? createDefaultMidiInputDeviceConfig(true)
          nextInputs[trimmed] = { ...base, enabled: true }
        }
        this.musicInputDevices = nextInputs
      }
      if (settings.midiOutputId !== undefined && settings.musicOutputDevices === undefined) {
        const nextOutputs = { ...this.musicOutputDevices }
        const trimmed = settings.midiOutputId.trim()
        if (!trimmed && prevMidiOutputId && nextOutputs[prevMidiOutputId]) {
          nextOutputs[prevMidiOutputId] = { ...nextOutputs[prevMidiOutputId], enabled: false }
        } else if (trimmed) {
          const base = nextOutputs[trimmed] ?? createDefaultMidiOutputDeviceConfig(true)
          nextOutputs[trimmed] = { ...base, enabled: true }
        }
        this.musicOutputDevices = nextOutputs
      }
      if (settings.octaveShift !== undefined) this.octaveShift = clampOctaveShift(settings.octaveShift)
      if (settings.showSheetMusic === false) this.sheetMusicOnly = false
      if (settings.locale) setI18nLocale(settings.locale)
      if (settings.advancedCompactMode !== undefined) updateViewportMeta(settings.advancedCompactMode)
      this.persist()
    },
    getMidiInputConfig(deviceId: string): MusicInputDeviceConfig {
      return this.musicInputDevices[deviceId] ?? createDefaultMidiInputDeviceConfig(false)
    },
    getMidiOutputConfig(deviceId: string): MusicOutputDeviceConfig {
      return this.musicOutputDevices[deviceId] ?? createDefaultMidiOutputDeviceConfig(false)
    },
    updateVirtualPianoInput(patch: Partial<MusicInputDeviceConfig>) {
      const current = this.virtualPianoInput ?? createDefaultVirtualPianoInputConfig()
      this.virtualPianoInput = normalizeInputDeviceConfig({ ...current, ...patch }, current)
      this.persist()
    },
    updateMicrophoneInput(patch: Partial<MicrophoneInputConfig>) {
      const current = this.microphoneInput ?? createDefaultMicrophoneInputConfig()
      this.microphoneInput = normalizeMicrophoneInputConfig({ ...current, ...patch }, current)
      this.persist()
    },
    updateMidiInputDevice(deviceId: string, patch: Partial<MusicInputDeviceConfig>) {
      const trimmed = deviceId.trim()
      if (!trimmed) return
      const current = this.musicInputDevices[trimmed] ?? createDefaultMidiInputDeviceConfig(false)
      const next = normalizeInputDeviceConfig({ ...current, ...patch }, current)
      this.musicInputDevices = {
        ...this.musicInputDevices,
        [trimmed]: next,
      }
      this.midiInputId = this.enabledMidiInputIds[0] ?? ''
      this.persist()
    },
    updateBuiltInSynthOutput(patch: Partial<MusicOutputDeviceConfig>) {
      const current = this.builtInSynthOutput ?? createDefaultBuiltInSynthOutputConfig()
      this.builtInSynthOutput = normalizeOutputDeviceConfig({ ...current, ...patch }, current)
      this.musicDevicesPreferBuiltInSynth = this.builtInSynthOutput.enabled
      this.persist()
    },
    updateMidiOutputDevice(deviceId: string, patch: Partial<MusicOutputDeviceConfig>) {
      const trimmed = deviceId.trim()
      if (!trimmed) return
      const current = this.musicOutputDevices[trimmed] ?? createDefaultMidiOutputDeviceConfig(false)
      const next = normalizeOutputDeviceConfig({ ...current, ...patch }, current)
      this.musicOutputDevices = {
        ...this.musicOutputDevices,
        [trimmed]: next,
      }
      this.midiOutputId = this.enabledMidiOutputIds[0] ?? ''
      this.persist()
    },
    setSpeed(v: number) { this.defaultSpeed = clampSpeed(v); this.persist() },
    setLeadInDuration(v: number) { this.leadInDuration = clampLeadInDuration(v); this.persist() },
    setZoomPercent(v: number) { this.zoomPercent = clampZoomPercent(v); this.persist() },
    setOctaveShift(v: number) { this.octaveShift = clampOctaveShift(v); this.persist() },
    setMetronomeVolume(v: number) { this.metronomeVolume = Math.max(0, Math.min(100, Math.round(v / 5) * 5)); this.persist() },
    setMetronomeDoubleSpeed(v: boolean) { this.metronomeDoubleSpeed = v; this.persist() },
    setMetronomeEmphasizeFirstBeat(v: boolean) { this.metronomeEmphasizeFirstBeat = v; this.persist() },
    setTheme(v: 'dark' | 'light') {
      this.theme = v
      this.activeThemeId = v === 'light' ? 'builtin:crystal-light' : 'builtin:classic-dark'
      document.documentElement.dataset.theme = v
      updateThemeMetaColor(v)
      this.persist()
    },
    setActiveThemeId(id: string, baseMode?: 'dark' | 'light') {
      this.activeThemeId = id
      if (baseMode) {
        this.theme = baseMode
        document.documentElement.dataset.theme = baseMode
        updateThemeMetaColor(baseMode)
      }
      this.persist()
    },
    setThemeCustomCssEnabled(enabled: boolean) {
      this.themeCustomCssEnabled = enabled
      this.persist()
    },
    setLocale(locale: SupportedLocale) { this.locale = locale; setI18nLocale(locale); this.persist() },
    setShowKeyLabels(show: boolean) { this.showKeyLabels = show; this.persist() },
    setShowNoteLabels(show: boolean) { this.showNoteLabels = show; this.persist() },
    setShowFingerHints(show: boolean) { this.showFingerHints = show; this.persist() },
    setShowColoredFingerHints(show: boolean) { this.showColoredFingerHints = show; this.persist() },
    setDirectFingerEdit(enabled: boolean) { this.directFingerEdit = enabled; this.persist() },
    setFingeringOverflowVoiceMode(mode: FingeringOverflowVoiceMode) {
      this.fingeringOverflowVoiceMode = mode === 'redistribute' || mode === 'keep' ? mode : 'drop'
      this.persist()
    },
    setShowMyBookmarks(show: boolean) { this.showMyBookmarks = show; this.persist() },
    setShowMetadataBookmarks(show: boolean) { this.showMetadataBookmarks = show; this.persist() },
    setShowKeySignatureBookmarks(show: boolean) { this.showKeySignatureBookmarks = show; this.persist() },
    setShowMidiMarkers(show: boolean) { this.showMidiMarkers = show; this.persist() },
    setKeyLabelMode(mode: LabelMode) { this.keyLabelMode = mode; this.showKeyLabels = true; this.persist() },
    setNoteLabelMode(mode: LabelMode) { this.noteLabelMode = mode; this.showNoteLabels = true; this.persist() },
    setCustomNoteNamesText(value: string) {
      this.customNoteNamesText = value
      this.persist()
    },
    setCustomNoteNamesEnabled(enabled: boolean) {
      this.customNoteNamesEnabled = enabled
      this.persist()
    },
    setKeyLabelSize(size: number) { this.keyLabelSize = Math.max(-10, Math.min(25, size)); this.persist() },
    setNoteLabelSize(size: number) { this.noteLabelSize = Math.max(-10, Math.min(25, size)); this.persist() },
    setKeyIndicatorOutlineThickness(thickness: number) {
      this.keyIndicatorOutlineThickness = clampKeyIndicatorOutlineThickness(thickness)
      this.persist()
    },
    setKeyIndicatorShape(shape: KeyIndicatorShape) {
      this.keyIndicatorShape = shape === 'square' ? 'square' : 'circle'
      this.persist()
    },
    setKeyIndicatorSize(size: number) {
      this.keyIndicatorSize = clampKeyIndicatorSizeOffset(size)
      this.persist()
    },
    setBlackKeyIndicatorY(offset: number) {
      this.blackKeyIndicatorY = clampKeyIndicatorYOffset(offset)
      this.persist()
    },
    setWhiteKeyIndicatorY(offset: number) {
      this.whiteKeyIndicatorY = clampKeyIndicatorYOffset(offset)
      this.persist()
    },
    setKeyOpacityPreviewEnabled(enabled: boolean) {
      this.keyOpacityPreviewEnabled = enabled
      this.persist()
    },
    setKeyOpacityPreviewMode(mode: KeyOpacityPreviewMode) {
      this.keyOpacityPreviewMode = mode === 'arpeggio' ? 'arpeggio' : 'distance'
      this.persist()
    },
    setKeyOpacityPreviewLevel(level: number) {
      this.keyOpacityPreviewLevel = clampKeyOpacityPreviewLevel(level)
      this.persist()
    },
    setShowKeyBadgeLabels(enabled: boolean) {
      this.showKeyBadgeLabels = enabled
      this.persist()
    },
    setShowKeyTintLabels(enabled: boolean) {
      this.showKeyTintLabels = enabled
      this.persist()
    },
    setFingerBadgeShape(shape: FingerBadgeShape) {
      this.fingerBadgeShape = shape === 'circle' || shape === 'square' ? shape : 'auto'
      this.persist()
    },
    setFingerBadgeSize(size: number) {
      this.fingerBadgeSize = clampFingerBadgeSizeOffset(size)
      this.persist()
    },
    setFingerBadgeOffsetY(offsetY: number) {
      this.fingerBadgeOffsetY = clampFingerBadgeOffsetY(offsetY)
      this.persist()
    },
    resetKeyLabelAppearance() {
      this.keyIndicatorOutlineThickness = defaultSettings.keyIndicatorOutlineThickness
      this.keyIndicatorShape = defaultSettings.keyIndicatorShape
      this.keyIndicatorSize = defaultSettings.keyIndicatorSize
      this.blackKeyIndicatorY = defaultSettings.blackKeyIndicatorY
      this.whiteKeyIndicatorY = defaultSettings.whiteKeyIndicatorY
      this.keyLabelSize = defaultSettings.keyLabelSize
      this.persist()
    },
    resetNoteLabelAppearance() {
      this.fingerBadgeShape = defaultSettings.fingerBadgeShape
      this.fingerBadgeSize = defaultSettings.fingerBadgeSize
      this.fingerBadgeOffsetY = defaultSettings.fingerBadgeOffsetY
      this.noteLabelSize = defaultSettings.noteLabelSize
      this.persist()
    },
    setKeyboardRangeMode(mode: KeyboardRangeMode) { this.keyboardRangeMode = mode; this.persist() },
    setCustomKeyboardRange(range: KeyboardRange) {
      const lowNote = Math.max(21, Math.min(108, Math.round(Math.min(range.lowNote, range.highNote))))
      const highNote = Math.max(lowNote, Math.min(108, Math.round(Math.max(range.lowNote, range.highNote))))
      this.customKeyboardRange = { lowNote, highNote }
      this.keyboardRangeMode = 'custom'
      this.persist()
    },
    setZoomKeyboardToRange(v: boolean) { this.zoomKeyboardToRange = v; this.persist() },
    setSheetMusicZoomPercent(v: number) { this.sheetMusicZoomPercent = Math.max(70, Math.min(220, Math.round(v))); this.persist() },
    setSheetMusicOnly(v: boolean) {
      this.sheetMusicOnly = v
      if (v) this.showSheetMusic = true
      this.persist()
    },
    setHideKeyboardInSheetOnly(v: boolean) { this.hideKeyboardInSheetOnly = v; this.persist() },
    setShowSheetMusicNoteLabels(v: boolean) { this.showSheetMusicNoteLabels = v; this.persist() },
    setSheetMusicNoteLabelMode(mode: SheetMusicNoteLabelMode) { this.sheetMusicNoteLabelMode = mode; this.persist() },
    setWaitModeRolledChords(v: boolean) { this.waitModeRolledChords = v; this.persist() },
    setFloatingPlaybackController(enabled: boolean) {
      this.floatingPlaybackController = enabled
      this.persist()
    },
    setFloatingControllerPosition(xRatio: number, yRatio: number) {
      this.floatingControllerX = clampFloatingRatio(xRatio, defaultSettings.floatingControllerX)
      this.floatingControllerY = clampFloatingRatio(yRatio, defaultSettings.floatingControllerY)
      this.persist()
    },
    setFloatingControllerCollapsed(collapsed: boolean) {
      this.floatingControllerCollapsed = collapsed
      this.persist()
    },
    setFloatingControllerLayout(layout: FloatingControllerLayout) {
      this.floatingControllerLayout = layout
      this.persist()
    },
    setFloatingControllerScale(scale: number) {
      this.floatingControllerScale = clampFloatingScale(scale)
      this.persist()
    },
    setLibraryAutoPreviewEnabled(v: boolean) { this.libraryAutoPreviewEnabled = v; this.persist() },
    setRecordVideoSize(size: RecordVideoSize) { this.recordVideoSize = size; this.persist() },
    setRecordVideoOrientation(orientation: RecordVideoOrientation) { this.recordVideoOrientation = orientation; this.persist() },
    setRecordOutputVolume(volume: number) { this.recordOutputVolume = Math.max(0, Math.min(200, Math.round(volume))); this.persist() },
    setRecordBackgroundAssetId(assetId: string) { this.recordBackgroundAssetId = assetId; this.persist() },
    setRecordLogoAssetId(assetId: string) { this.recordLogoAssetId = assetId; this.persist() },
    setSoundFontSelection(fontId: string, presetMode: SoundFontPresetMode, presetKey: string) {
      this.soundFontId = fontId || BUILTIN_SOUNDFONT_ID
      this.soundFontPresetMode = presetMode === 'fixed' ? 'fixed' : 'auto-gm'
      this.soundFontPresetKey = presetKey || '0:0'
      this.persist()
    },
    patchSoundFontAudio(patch: Partial<SampleAudioConfig>) {
      const cur = this.soundFontAudio
      this.soundFontAudio = cloneSampleAudioConfig({
        ...cur,
        ...patch,
        velocityCurve: patch.velocityCurve ? patch.velocityCurve.map(p => ({ ...p })) : cur.velocityCurve,
        eqBands: patch.eqBands ? patch.eqBands.map(b => ({ ...b })) : cur.eqBands,
      })
      this.persist()
    },
    resetSoundFontAudio() {
      this.soundFontAudio = createDefaultSampleAudioConfig()
      this.persist()
    },
    setShow3dHands(enabled: boolean) {
      this.show3dHands = enabled
      this.persist()
    },
    setHand3dOpacity(value: number) {
      this.hand3dOpacity = clampHand3dOpacity(value)
      this.persist()
    },
    setHand3dVisibleHands(mode: Hand3dVisibleHands) {
      this.hand3dVisibleHands = normalizeHand3dVisibleHands(mode)
      this.persist()
    },
    setHand3dSkinTone(tone: Hand3dSkinTone) {
      this.hand3dSkinTone = normalizeHand3dSkinTone(tone)
      this.persist()
    },
    setHand3dWristAccessory(acc: Hand3dWristAccessory) {
      this.hand3dWristAccessory = normalizeHand3dWristAccessory(acc)
      this.persist()
    },
    setHand3dFingerRing(ring: Hand3dFingerRing) {
      this.hand3dFingerRing = normalizeHand3dFingerRing(ring)
      this.persist()
    },
    setHand3dScale(scale: number) {
      this.hand3dScale = clampHand3dScale(scale)
      this.persist()
    },
    setHand3dRestCurl(curl: number) {
      this.hand3dRestCurl = clampHand3dRestCurl(curl)
      this.persist()
    },
    setHand3dDynamics(dynamics: number) {
      this.hand3dDynamics = clampHand3dDynamics(dynamics)
      this.persist()
    },
    setHand3dCameraTilt(deg: number) {
      this.hand3dCameraTilt = clampHand3dCameraTilt(deg)
      this.persist()
    },
    setHand3dApronScale(scale: number) {
      this.hand3dApronScale = clampHand3dApronScale(scale)
      this.persist()
    },
    setHand3dQuality(quality: Hand3dQuality) {
      this.hand3dQuality = normalizeHand3dQuality(quality)
      this.persist()
    },
    resetHand3dSettings() {
      const enabled = this.show3dHands
      Object.assign(this.$state, HAND3D_DEFAULTS, { show3dHands: enabled })
      this.persist()
    },
    setShortcutAction(category: ShortcutCategory, actionName: string, keys: string[]) {
      if (!this.shortcuts[category]) {
        this.shortcuts[category] = {}
      }
      this.shortcuts[category][actionName] = [...keys]
      this.persist()
    },
    resetActionShortcut(category: ShortcutCategory, actionName: string) {
      const defaultKeys = DEFAULT_SHORTCUTS[category]?.[actionName] ?? []
      if (!this.shortcuts[category]) {
        this.shortcuts[category] = {}
      }
      this.shortcuts[category][actionName] = [...defaultKeys]
      this.persist()
    },
    resetAllShortcuts() {
      this.shortcuts = JSON.parse(JSON.stringify(DEFAULT_SHORTCUTS))
      this.persist()
    },
    resetAdvancedSettings() {
      for (const key of Object.keys(defaultSettings) as (keyof typeof defaultSettings)[]) {
        if (key.startsWith('advanced')) {
          (this as any)[key] = defaultSettings[key]
        }
      }
      updateViewportMeta(this.advancedCompactMode)
      this.persist()
    },
  },
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useSettingsStore, import.meta.hot))
}
