import type { FingerBadgeShape, FingeringOverflowVoiceMode, FloatingControllerLayout, KeyIndicatorShape, KeyOpacityPreviewMode, SheetMusicNoteLabelMode, UserSettings } from '../../types/settings'
import { detectLocaleFromNavigator, isSupportedLocale } from '../../i18n'
import { STORAGE_KEYS } from './storageKeys'
import { get, put } from '../storage/indexedDb'
import { DEFAULT_SHORTCUTS } from './defaultShortcuts'
import { clampOctaveShift } from '../game/playSession'
import {
  clampKeyIndicatorOutlineThickness,
  clampKeyIndicatorSizeOffset,
  clampKeyIndicatorYOffset,
} from '../render/keyIndicatorRenderer'
import {
  clampFingerBadgeOffsetY,
  clampFingerBadgeSizeOffset,
} from '../render/pianoRollLayout'
import { clampKeyOpacityPreviewLevel } from '../render/upcomingKeyPreview'
import { parseCustomNoteNames } from '../render/pianoLabels'
import {
  clampFloatingRatio,
  clampFloatingScale,
  FLOATING_CONTROLLER_DEFAULT_SCALE,
} from '../render/floatingControllerPosition'
import { BUILTIN_SOUNDFONT_ID } from '../audio/soundfontSource'
import { createDefaultSampleAudioConfig, validateSampleAudioConfig } from '../audio/sampleAudioSettings'
import type { SoundFontPresetMode } from '../audio/sf2Synth'
import {
  createDefaultBuiltInSynthOutputConfig,
  createDefaultMicrophoneInputConfig,
  createDefaultVirtualPianoInputConfig,
  migrateMusicDeviceSettings,
} from './musicDevices'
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
} from '../hand3d/types'

export const defaultSettings: UserSettings = {
  locale: 'en',
  theme: 'dark',
  activeThemeId: 'builtin:classic-dark',
  themeCustomCssEnabled: true,
  midiInputId: '',
  midiOutputId: '',
  musicDevicesAutoConnectInput: true,
  musicDevicesAutoConnectOutput: true,
  musicDevicesPreferBuiltInSynth: true,
  virtualPianoInput: createDefaultVirtualPianoInputConfig(),
  microphoneInput: createDefaultMicrophoneInputConfig(),
  builtInSynthOutput: createDefaultBuiltInSynthOutputConfig(),
  musicInputDevices: {},
  musicOutputDevices: {},
  soundFontId: BUILTIN_SOUNDFONT_ID,
  soundFontPresetMode: 'auto-gm',
  soundFontPresetKey: '0:0',
  soundFontAudio: createDefaultSampleAudioConfig(),
  showKeyLabels: true,
  showNoteLabels: false,
  showFingerHints: true,
  showColoredFingerHints: true,
  directFingerEdit: true,
  fingeringOverflowVoiceMode: 'drop',
  visibleFingers: [1, 2, 3, 4, 5],
  keyLabelMode: 'octaves',
  noteLabelMode: 'octaves',
  customNoteNamesText: 'C,D,E,F,G,A,B',
  customNoteNamesEnabled: false,
  midiPianoShortcutsEnabled: true,
  midiPianoConflictNoticeEnabled: true,
  keyLabelSize: 0,
  noteLabelSize: 0,
  keyIndicatorOutlineThickness: 0,
  keyIndicatorShape: 'circle',
  keyIndicatorSize: 0,
  blackKeyIndicatorY: 0,
  whiteKeyIndicatorY: 0,
  keyOpacityPreviewEnabled: false,
  keyOpacityPreviewMode: 'distance',
  keyOpacityPreviewLevel: 60,
  showKeyBadgeLabels: true,
  showKeyTintLabels: false,
  fingerBadgeShape: 'auto',
  fingerBadgeSize: 0,
  fingerBadgeOffsetY: 0,
  showGrid: true,
  showFallingNotes: true,
  ...HAND3D_DEFAULTS,
  showSheetMusic: false,
  sheetMusicCentered: false,
  sheetMusicZoomPercent: 100,
  sheetMusicOnly: false,
  hideKeyboardInSheetOnly: false,
  showSheetMusicNoteLabels: false,
  sheetMusicNoteLabelMode: 'auto',
  showKaraokeSub: true,
  showMyBookmarks: true,
  showMetadataBookmarks: true,
  showKeySignatureBookmarks: true,
  showMidiMarkers: true,
  defaultSpeed: 100,
  leadInDuration: 3,
  zoomPercent: 100,
  octaveShift: 0,
  waitModeRolledChords: false,
  floatingPlaybackController: false,
  floatingControllerX: 0.02,
  floatingControllerY: 0.62,
  floatingControllerCollapsed: false,
  floatingControllerLayout: 'grid',
  floatingControllerScale: FLOATING_CONTROLLER_DEFAULT_SCALE,
  libraryAutoPreviewEnabled: false,
  metronomeVolume: 0,
  metronomeDoubleSpeed: false,
  metronomeEmphasizeFirstBeat: true,
  folders: [],
  songsRescanOnStartup: false,
  songsRememberLastFolder: true,
  lastSelectedFolder: 'all',
  keyboardRangeMode: 'song-only',
  customKeyboardRange: null,
  zoomKeyboardToRange: true,
  recordVideoSize: 'fhd',
  recordVideoOrientation: 'landscape',
  recordOutputVolume: 72,
  recordBackgroundAssetId: '',
  recordLogoAssetId: '',
  shortcutsPlayPauseKey: 'Space',
  shortcutsRestartKey: 'Backspace',
  shortcutsMetronomeKey: 'M',
  shortcutsToggleLabelsKey: 'L',
  shortcuts: DEFAULT_SHORTCUTS,
  advancedReduceAnimations: false,
  advancedEnableDebugOverlay: false,
  advancedConfirmBeforeDestructiveAction: true,
  advancedCompactMode: false,
  advancedMidiInstrumentChange: true,
  advancedMidiBankSelect: true,
  advancedMidiSysEx: true,
  advancedMidiPedal: true,
  advancedMidiZeroVolumeKeyLights: true,
  advancedMidiForceUniqueTrackChannels: true,
  advancedConverterMusicXmlToMidi: 'webmscore',
}

function normalizeShortcuts(userShortcuts?: Record<string, Record<string, string[]>>): Record<string, Record<string, string[]>> {
  const merged: Record<string, Record<string, string[]>> = {}
  for (const [category, actions] of Object.entries(DEFAULT_SHORTCUTS)) {
    merged[category] = {}
    for (const [action, defaultKeys] of Object.entries(actions)) {
      const userKeys = userShortcuts?.[category]?.[action]
      merged[category][action] = Array.isArray(userKeys) ? userKeys : [...defaultKeys]
    }
  }
  return merged
}

function normalizeKeyIndicatorShape(value: unknown): KeyIndicatorShape {
  return value === 'square' ? 'square' : 'circle'
}

function normalizeFingerBadgeShape(value: unknown): FingerBadgeShape {
  return value === 'circle' || value === 'square' ? value : 'auto'
}

function normalizeKeyOpacityPreviewMode(value: unknown): KeyOpacityPreviewMode {
  return value === 'arpeggio' ? 'arpeggio' : 'distance'
}

function normalizeFloatingControllerLayout(value: unknown): FloatingControllerLayout {
  return value === 'horizontal' ? 'horizontal' : 'grid'
}

function normalizeSheetMusicNoteLabelMode(value: unknown): SheetMusicNoteLabelMode {
  return value === 'english' || value === 'solfege' || value === 'scale-number' || value === 'finger-hint' ? value : 'auto'
}

function normalizeFingeringOverflowVoiceMode(value: unknown): FingeringOverflowVoiceMode {
  return value === 'redistribute' || value === 'keep' ? value : 'drop'
}

function normalizeSoundFontPresetMode(value: unknown): SoundFontPresetMode {
  return value === 'fixed' ? 'fixed' : 'auto-gm'
}

export function normalizeSettings(value?: Partial<UserSettings> | null): UserSettings {
  const locale = isSupportedLocale(value?.locale) ? value.locale : detectLocaleFromNavigator()
  const shortcuts = normalizeShortcuts(value?.shortcuts)
  const rawMode = value?.keyboardRangeMode
  const keyboardRangeMode = rawMode === 'my-notes' || rawMode === 'my-keyboard' ? 'song-only' : (rawMode ?? defaultSettings.keyboardRangeMode)
  const rawCustom = value?.customKeyboardRange
  const customKeyboardRange = rawCustom && Number.isFinite(rawCustom.lowNote) && Number.isFinite(rawCustom.highNote)
    ? {
        lowNote: Math.max(21, Math.min(108, Math.round(rawCustom.lowNote))),
        highNote: Math.max(21, Math.min(108, Math.round(rawCustom.highNote))),
      }
    : null
  if (customKeyboardRange && customKeyboardRange.lowNote > customKeyboardRange.highNote) {
    const tmp = customKeyboardRange.lowNote
    customKeyboardRange.lowNote = customKeyboardRange.highNote
    customKeyboardRange.highNote = tmp
  }
  const migratedDevices = migrateMusicDeviceSettings(value)
  const firstEnabledInputId = Object.entries(migratedDevices.musicInputDevices).find(([, cfg]) => cfg.enabled)?.[0] ?? ''
  const firstEnabledOutputId = Object.entries(migratedDevices.musicOutputDevices).find(([, cfg]) => cfg.enabled)?.[0] ?? ''
  const { advancedConverterMidiToMusicXml: _legacyMidiConverter, ...cleanValue } = (value ?? {}) as Partial<UserSettings> & {
    advancedConverterMidiToMusicXml?: unknown
  }
  const baseTheme = value?.theme === 'light' ? 'light' : 'dark'
  const activeThemeId = typeof value?.activeThemeId === 'string' && value.activeThemeId.trim()
    ? value.activeThemeId.trim()
    : (baseTheme === 'light' ? 'builtin:crystal-light' : 'builtin:classic-dark')
  return {
    ...defaultSettings,
    ...cleanValue,
    locale,
    theme: baseTheme,
    activeThemeId,
    themeCustomCssEnabled: value?.themeCustomCssEnabled !== false,
    midiInputId: firstEnabledInputId,
    midiOutputId: firstEnabledOutputId,
    midiPianoShortcutsEnabled: value?.midiPianoShortcutsEnabled !== false,
    midiPianoConflictNoticeEnabled: value?.midiPianoConflictNoticeEnabled !== false,
    musicDevicesPreferBuiltInSynth: migratedDevices.builtInSynthOutput.enabled,
    virtualPianoInput: migratedDevices.virtualPianoInput,
    microphoneInput: migratedDevices.microphoneInput,
    builtInSynthOutput: migratedDevices.builtInSynthOutput,
    musicInputDevices: migratedDevices.musicInputDevices,
    musicOutputDevices: migratedDevices.musicOutputDevices,
    soundFontId: typeof value?.soundFontId === 'string' && value.soundFontId.trim() ? value.soundFontId.trim() : BUILTIN_SOUNDFONT_ID,
    soundFontPresetMode: normalizeSoundFontPresetMode(value?.soundFontPresetMode),
    soundFontPresetKey: typeof value?.soundFontPresetKey === 'string' && value.soundFontPresetKey.trim() ? value.soundFontPresetKey.trim() : '0:0',
    soundFontAudio: validateSampleAudioConfig(value?.soundFontAudio),
    shortcuts,
    customNoteNamesText: typeof value?.customNoteNamesText === 'string' && parseCustomNoteNames(value.customNoteNamesText) ? value.customNoteNamesText : defaultSettings.customNoteNamesText,
    customNoteNamesEnabled: typeof value?.customNoteNamesEnabled === 'boolean' && parseCustomNoteNames(typeof value?.customNoteNamesText === 'string' ? value.customNoteNamesText : '') ? value.customNoteNamesEnabled : defaultSettings.customNoteNamesEnabled,
    keyboardRangeMode,
    customKeyboardRange,
    octaveShift: clampOctaveShift(value?.octaveShift),
    keyIndicatorOutlineThickness: clampKeyIndicatorOutlineThickness(value?.keyIndicatorOutlineThickness),
    keyIndicatorShape: normalizeKeyIndicatorShape(value?.keyIndicatorShape),
    keyIndicatorSize: clampKeyIndicatorSizeOffset(value?.keyIndicatorSize),
    blackKeyIndicatorY: clampKeyIndicatorYOffset(value?.blackKeyIndicatorY),
    whiteKeyIndicatorY: clampKeyIndicatorYOffset(value?.whiteKeyIndicatorY),
    keyOpacityPreviewEnabled: Boolean(value?.keyOpacityPreviewEnabled),
    keyOpacityPreviewMode: normalizeKeyOpacityPreviewMode(value?.keyOpacityPreviewMode),
    keyOpacityPreviewLevel: clampKeyOpacityPreviewLevel(value?.keyOpacityPreviewLevel),
    showKeyBadgeLabels: value?.showKeyBadgeLabels ?? defaultSettings.showKeyBadgeLabels,
    showKeyTintLabels: Boolean(value?.showKeyTintLabels),
    directFingerEdit: value?.directFingerEdit ?? defaultSettings.directFingerEdit,
    fingeringOverflowVoiceMode: normalizeFingeringOverflowVoiceMode(value?.fingeringOverflowVoiceMode),
    showSheetMusicNoteLabels: Boolean(value?.showSheetMusicNoteLabels),
    sheetMusicNoteLabelMode: normalizeSheetMusicNoteLabelMode(value?.sheetMusicNoteLabelMode),
    floatingPlaybackController: Boolean(value?.floatingPlaybackController),
    floatingControllerX: clampFloatingRatio(value?.floatingControllerX, defaultSettings.floatingControllerX),
    floatingControllerY: clampFloatingRatio(value?.floatingControllerY, defaultSettings.floatingControllerY),
    floatingControllerCollapsed: Boolean(value?.floatingControllerCollapsed),
    floatingControllerLayout: normalizeFloatingControllerLayout(value?.floatingControllerLayout),
    floatingControllerScale: clampFloatingScale(value?.floatingControllerScale, defaultSettings.floatingControllerScale),
    fingerBadgeShape: normalizeFingerBadgeShape(value?.fingerBadgeShape),
    fingerBadgeSize: clampFingerBadgeSizeOffset(value?.fingerBadgeSize),
    fingerBadgeOffsetY: clampFingerBadgeOffsetY(value?.fingerBadgeOffsetY),
    show3dHands: Boolean(value?.show3dHands),
    hand3dOpacity: clampHand3dOpacity(value?.hand3dOpacity),
    hand3dVisibleHands: normalizeHand3dVisibleHands(value?.hand3dVisibleHands),
    hand3dSkinTone: normalizeHand3dSkinTone(value?.hand3dSkinTone),
    hand3dWristAccessory: normalizeHand3dWristAccessory(value?.hand3dWristAccessory),
    hand3dFingerRing: normalizeHand3dFingerRing(value?.hand3dFingerRing),
    hand3dScale: clampHand3dScale(value?.hand3dScale),
    hand3dRestCurl: clampHand3dRestCurl(value?.hand3dRestCurl),
    hand3dDynamics: clampHand3dDynamics(value?.hand3dDynamics),
    hand3dCameraTilt: clampHand3dCameraTilt(value?.hand3dCameraTilt),
    hand3dApronScale: clampHand3dApronScale(value?.hand3dApronScale),
    hand3dQuality: normalizeHand3dQuality(value?.hand3dQuality),
  }
}

export async function loadSettings(): Promise<UserSettings> {
  try {
    const record = await get<{ key: string; value: UserSettings }>('settings', 'user-settings')
    return normalizeSettings(record?.value)
  } catch (error) {
    console.error('[Settings] Lỗi khi load từ IndexedDB, fallback về localStorage:', error)
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEYS.settings) : null
    return raw ? normalizeSettings(JSON.parse(raw)) : normalizeSettings()
  }
}

export async function saveSettings(settings: UserSettings): Promise<void> {
  try {
    await put('settings', { key: 'user-settings', value: settings })
  } catch (error) {
    console.error('[Settings] Lỗi khi save vào IndexedDB:', error)
    throw error
  }
}
