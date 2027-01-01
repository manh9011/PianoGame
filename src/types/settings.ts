import type { SupportedLocale } from '../i18n'
import { ShortcutCategory } from '../modules/settings/defaultShortcuts'
import type { SampleAudioConfig } from '../modules/audio/sampleAudioSettings'
import type { SoundFontPresetMode } from '../modules/audio/sf2Synth'
import type {
  Hand3dFingerRing,
  Hand3dQuality,
  Hand3dSkinTone,
  Hand3dVisibleHands,
  Hand3dWristAccessory,
} from '../modules/hand3d/types'

export type {
  Hand3dFingerRing,
  Hand3dQuality,
  Hand3dSkinTone,
  Hand3dVisibleHands,
  Hand3dWristAccessory,
}

export type LabelMode =
  | 'octaves'
  | 'finger-hint'
  | 'virtual-piano'
  | 'english'
  | 'fixed-do'
  | 'movable-do'
  | 'scale-number'
  | 'simple'
  | 'simple-all'

export interface KeyboardRange {
  lowNote: number
  highNote: number
}

export type KeyboardRangeMode =
  | '18-keys'
  | '25-keys'
  | '49-keys'
  | '61-keys'
  | '88-keys'
  | 'my-notes'
  | 'my-keyboard'
  | 'song-only'
  | 'custom'

export type RecordVideoSize = 'sd' | 'hd' | 'fhd' | '2k' | '4k'
export type RecordVideoOrientation = 'landscape' | 'portrait'
export type KeyIndicatorShape = 'circle' | 'square'
export type FingerBadgeShape = 'auto' | 'circle' | 'square'
export type KeyOpacityPreviewMode = 'distance' | 'arpeggio'
export type FloatingControllerLayout = 'grid' | 'horizontal'
export type SheetMusicNoteLabelMode = 'auto' | 'english' | 'solfege' | 'scale-number' | 'finger-hint'
export type FingeringOverflowVoiceMode = 'drop' | 'redistribute' | 'keep'
export type KeyLightsMode = 'off' | 'zeroVolume' | number
export type MidiOutputChannel = 'all' | number

export interface MusicInputDeviceConfig {
  enabled: boolean
  volumeScale: number
  noteRange: KeyboardRange | null
}

export interface MicrophoneInputConfig extends MusicInputDeviceConfig {
  audioDeviceId: string
  sensitivity: number
  a4TuningCents: number
  monitorAudio: boolean
}

export interface MusicOutputDeviceConfig {
  enabled: boolean
  myNotes: boolean
  backgroundInstruments: boolean
  percussion: boolean
  metronome: boolean
  keyLights: KeyLightsMode
  preventLocalNotes: boolean
  volumeScale: number
  midiChannel: MidiOutputChannel
}

export interface UserSettings {
  locale: SupportedLocale
  theme: 'dark' | 'light'
  activeThemeId: string
  themeCustomCssEnabled: boolean
  midiInputId: string
  midiOutputId: string
  musicDevicesAutoConnectInput: boolean
  musicDevicesAutoConnectOutput: boolean
  musicDevicesPreferBuiltInSynth: boolean
  virtualPianoInput: MusicInputDeviceConfig
  microphoneInput: MicrophoneInputConfig
  builtInSynthOutput: MusicOutputDeviceConfig
  musicInputDevices: Record<string, MusicInputDeviceConfig>
  musicOutputDevices: Record<string, MusicOutputDeviceConfig>
  soundFontId: string
  soundFontPresetMode: SoundFontPresetMode
  soundFontPresetKey: string
  soundFontAudio: SampleAudioConfig
  showKeyLabels: boolean
  showNoteLabels: boolean
  showFingerHints: boolean
  showColoredFingerHints: boolean
  directFingerEdit: boolean
  fingeringOverflowVoiceMode: FingeringOverflowVoiceMode
  visibleFingers: number[]
  keyLabelMode: LabelMode
  noteLabelMode: LabelMode
  customNoteNamesText: string
  customNoteNamesEnabled: boolean
  midiPianoShortcutsEnabled: boolean
  midiPianoConflictNoticeEnabled: boolean
  keyLabelSize: number
  noteLabelSize: number
  keyIndicatorOutlineThickness: number
  keyIndicatorShape: KeyIndicatorShape
  keyIndicatorSize: number
  blackKeyIndicatorY: number
  whiteKeyIndicatorY: number
  keyOpacityPreviewEnabled: boolean
  keyOpacityPreviewMode: KeyOpacityPreviewMode
  keyOpacityPreviewLevel: number
  showKeyBadgeLabels: boolean
  showKeyTintLabels: boolean
  fingerBadgeShape: FingerBadgeShape
  fingerBadgeSize: number
  fingerBadgeOffsetY: number
  showGrid: boolean
  showFallingNotes: boolean
  show3dHands: boolean
  hand3dOpacity: number
  hand3dVisibleHands: Hand3dVisibleHands
  hand3dSkinTone: Hand3dSkinTone
  hand3dWristAccessory: Hand3dWristAccessory
  hand3dFingerRing: Hand3dFingerRing
  hand3dScale: number
  hand3dRestCurl: number
  hand3dDynamics: number
  hand3dCameraTilt: number
  hand3dApronScale: number
  hand3dQuality: Hand3dQuality
  showSheetMusic: boolean
  sheetMusicCentered: boolean
  sheetMusicZoomPercent: number
  sheetMusicOnly: boolean
  hideKeyboardInSheetOnly: boolean
  showSheetMusicNoteLabels: boolean
  sheetMusicNoteLabelMode: SheetMusicNoteLabelMode
  showKaraokeSub: boolean
  showMyBookmarks: boolean
  showMetadataBookmarks: boolean
  showKeySignatureBookmarks: boolean
  showMidiMarkers: boolean
  defaultSpeed: number
  leadInDuration: number
  zoomPercent: number
  octaveShift: number
  waitModeRolledChords: boolean
  floatingPlaybackController: boolean
  floatingControllerX: number
  floatingControllerY: number
  floatingControllerCollapsed: boolean
  floatingControllerLayout: FloatingControllerLayout
  floatingControllerScale: number
  libraryAutoPreviewEnabled: boolean
  metronomeVolume: number
  metronomeDoubleSpeed: boolean
  metronomeEmphasizeFirstBeat: boolean
  folders: string[]
  songsRescanOnStartup: boolean
  songsRememberLastFolder: boolean
  lastSelectedFolder?: string
  keyboardRangeMode: KeyboardRangeMode
  customKeyboardRange: KeyboardRange | null
  zoomKeyboardToRange: boolean
  recordVideoSize: RecordVideoSize
  recordVideoOrientation: RecordVideoOrientation
  recordOutputVolume: number
  recordBackgroundAssetId: string
  recordLogoAssetId: string
  shortcutsPlayPauseKey: string
  shortcutsRestartKey: string
  shortcutsMetronomeKey: string
  shortcutsToggleLabelsKey: string
  shortcuts: Record<ShortcutCategory, Record<string, string[]>>
  advancedReduceAnimations: boolean
  advancedEnableDebugOverlay: boolean
  advancedConfirmBeforeDestructiveAction: boolean
  advancedCompactMode: boolean
  advancedMidiInstrumentChange: boolean
  advancedMidiBankSelect: boolean
  advancedMidiSysEx: boolean
  advancedMidiPedal: boolean
  advancedMidiZeroVolumeKeyLights: boolean
  advancedMidiForceUniqueTrackChannels: boolean
  advancedConverterMusicXmlToMidi: 'verovio' | 'webmscore'
}
