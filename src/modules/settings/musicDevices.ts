import type {
  KeyboardRange,
  KeyLightsMode,
  MicrophoneInputConfig,
  MidiOutputChannel,
  MusicInputDeviceConfig,
  MusicOutputDeviceConfig,
  UserSettings,
} from '../../types/settings'

export const BUILTIN_SYNTH_DEVICE_ID = '__builtin_synth__'
export const VIRTUAL_PIANO_DEVICE_ID = '__virtual_piano__'
export const MICROPHONE_DEVICE_ID = '__microphone__'
export const VIRTUAL_PIANO_DEFAULT_RANGE: KeyboardRange = { lowNote: 60, highNote: 77 }
export const MICROPHONE_DEFAULT_RANGE: KeyboardRange = { lowNote: 21, highNote: 108 }

const MIN_MIDI_NOTE = 21
const MAX_MIDI_NOTE = 108
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const

export function isHiddenMidiOutputDevice(name: string): boolean {
  return /microsoft\s+gs\s+wavetable\s+synth/i.test(name.trim())
}

export function clampDeviceVolumeScale(value: unknown, fallback = 100): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(0, Math.min(200, Math.round(num)))
}

export function clampMicrophoneSensitivity(value: unknown, fallback = 55): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(0, Math.min(100, Math.round(num)))
}

export function clampA4TuningCents(value: unknown, fallback = 0): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(-60, Math.min(60, Math.round(num)))
}

export function normalizeDeviceNoteRange(range: unknown): KeyboardRange | null {
  if (!range || typeof range !== 'object') return null
  const r = range as Partial<KeyboardRange>
  const rawLow = typeof r.lowNote === 'number' ? r.lowNote : Number(r.lowNote)
  const rawHigh = typeof r.highNote === 'number' ? r.highNote : Number(r.highNote)
  if (!Number.isFinite(rawLow) || !Number.isFinite(rawHigh)) return null
  let lowNote = Math.max(MIN_MIDI_NOTE, Math.min(MAX_MIDI_NOTE, Math.round(rawLow)))
  let highNote = Math.max(MIN_MIDI_NOTE, Math.min(MAX_MIDI_NOTE, Math.round(rawHigh)))
  if (lowNote > highNote) {
    const tmp = lowNote
    lowNote = highNote
    highNote = tmp
  }
  return { lowNote, highNote }
}

export function normalizeMidiOutputChannel(value: unknown): MidiOutputChannel {
  if (value === 'all') return 'all'
  const num = typeof value === 'number' ? value : Number(value)
  if (Number.isFinite(num) && Number.isInteger(num) && num >= 0 && num <= 15) {
    return num
  }
  return 'all'
}

export function normalizeKeyLightsMode(value: unknown): KeyLightsMode {
  if (value === 'zeroVolume') return 'zeroVolume'
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 15) return value
  return 'off'
}

export function createDefaultVirtualPianoInputConfig(): MusicInputDeviceConfig {
  return {
    enabled: true,
    volumeScale: 100,
    noteRange: { ...VIRTUAL_PIANO_DEFAULT_RANGE },
  }
}

export function createDefaultMicrophoneInputConfig(): MicrophoneInputConfig {
  return {
    enabled: false,
    volumeScale: 100,
    noteRange: { ...MICROPHONE_DEFAULT_RANGE },
    audioDeviceId: '',
    sensitivity: 55,
    a4TuningCents: 0,
    monitorAudio: false,
  }
}

export function createDefaultMidiInputDeviceConfig(enabled = false): MusicInputDeviceConfig {
  return {
    enabled,
    volumeScale: 100,
    noteRange: null,
  }
}

export function createDefaultBuiltInSynthOutputConfig(): MusicOutputDeviceConfig {
  return {
    enabled: true,
    myNotes: true,
    backgroundInstruments: true,
    percussion: true,
    metronome: true,
    keyLights: 'off',
    preventLocalNotes: false,
    volumeScale: 100,
    midiChannel: 'all',
  }
}

export function createDefaultMidiOutputDeviceConfig(
  enabled = false,
  keyLights: KeyLightsMode = 'off',
): MusicOutputDeviceConfig {
  return {
    enabled,
    myNotes: true,
    backgroundInstruments: true,
    percussion: true,
    metronome: false,
    keyLights,
    preventLocalNotes: false,
    volumeScale: 100,
    midiChannel: 'all',
  }
}

export function normalizeInputDeviceConfig(
  raw: unknown,
  fallback: MusicInputDeviceConfig,
): MusicInputDeviceConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      enabled: fallback.enabled,
      volumeScale: fallback.volumeScale,
      noteRange: fallback.noteRange ? { ...fallback.noteRange } : null,
    }
  }
  const obj = raw as Partial<MusicInputDeviceConfig>
  const hasNoteRange = Object.prototype.hasOwnProperty.call(obj, 'noteRange')
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : fallback.enabled,
    volumeScale: clampDeviceVolumeScale(obj.volumeScale, fallback.volumeScale),
    noteRange: hasNoteRange
      ? normalizeDeviceNoteRange(obj.noteRange)
      : fallback.noteRange ? { ...fallback.noteRange } : null,
  }
}

export function normalizeOutputDeviceConfig(
  raw: unknown,
  fallback: MusicOutputDeviceConfig,
): MusicOutputDeviceConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...fallback }
  }
  const obj = raw as Partial<MusicOutputDeviceConfig>
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : fallback.enabled,
    myNotes: typeof obj.myNotes === 'boolean' ? obj.myNotes : fallback.myNotes,
    backgroundInstruments: typeof obj.backgroundInstruments === 'boolean' ? obj.backgroundInstruments : fallback.backgroundInstruments,
    percussion: typeof obj.percussion === 'boolean' ? obj.percussion : fallback.percussion,
    metronome: typeof obj.metronome === 'boolean' ? obj.metronome : fallback.metronome,
    keyLights: obj.keyLights !== undefined ? normalizeKeyLightsMode(obj.keyLights) : fallback.keyLights,
    preventLocalNotes: typeof obj.preventLocalNotes === 'boolean' ? obj.preventLocalNotes : fallback.preventLocalNotes,
    volumeScale: clampDeviceVolumeScale(obj.volumeScale, fallback.volumeScale),
    midiChannel: obj.midiChannel !== undefined ? normalizeMidiOutputChannel(obj.midiChannel) : fallback.midiChannel,
  }
}

export function normalizeMicrophoneInputConfig(
  raw: unknown,
  fallback: MicrophoneInputConfig,
): MicrophoneInputConfig {
  const base = normalizeInputDeviceConfig(raw, fallback)
  if (!raw || typeof raw !== 'object') {
    return {
      ...base,
      audioDeviceId: fallback.audioDeviceId,
      sensitivity: fallback.sensitivity,
      a4TuningCents: fallback.a4TuningCents,
      monitorAudio: fallback.monitorAudio,
    }
  }
  const obj = raw as Partial<MicrophoneInputConfig>
  return {
    ...base,
    audioDeviceId: typeof obj.audioDeviceId === 'string' ? obj.audioDeviceId.trim() : fallback.audioDeviceId,
    sensitivity: clampMicrophoneSensitivity(obj.sensitivity, fallback.sensitivity),
    a4TuningCents: clampA4TuningCents(obj.a4TuningCents, fallback.a4TuningCents),
    monitorAudio: typeof obj.monitorAudio === 'boolean' ? obj.monitorAudio : fallback.monitorAudio,
  }
}

export function migrateMusicDeviceSettings(raw?: Partial<UserSettings> | null): {
  virtualPianoInput: MusicInputDeviceConfig
  microphoneInput: MicrophoneInputConfig
  builtInSynthOutput: MusicOutputDeviceConfig
  musicInputDevices: Record<string, MusicInputDeviceConfig>
  musicOutputDevices: Record<string, MusicOutputDeviceConfig>
} {
  const virtualPianoInput = raw?.virtualPianoInput
    ? normalizeInputDeviceConfig(raw.virtualPianoInput, createDefaultVirtualPianoInputConfig())
    : createDefaultVirtualPianoInputConfig()

  const microphoneInput = raw?.microphoneInput
    ? normalizeMicrophoneInputConfig(raw.microphoneInput, createDefaultMicrophoneInputConfig())
    : createDefaultMicrophoneInputConfig()

  const musicInputDevices: Record<string, MusicInputDeviceConfig> = {}
  if (raw?.musicInputDevices && typeof raw.musicInputDevices === 'object') {
    for (const [id, cfg] of Object.entries(raw.musicInputDevices)) {
      const trimmed = id.trim()
      if (!trimmed) continue
      musicInputDevices[trimmed] = normalizeInputDeviceConfig(cfg, createDefaultMidiInputDeviceConfig(false))
    }
  } else if (typeof raw?.midiInputId === 'string' && raw.midiInputId.trim()) {
    musicInputDevices[raw.midiInputId.trim()] = createDefaultMidiInputDeviceConfig(true)
  }

  const musicOutputDevices: Record<string, MusicOutputDeviceConfig> = {}
  const legacyOutputId = typeof raw?.midiOutputId === 'string' ? raw.midiOutputId.trim() : ''
  if (raw?.musicOutputDevices && typeof raw.musicOutputDevices === 'object') {
    for (const [id, cfg] of Object.entries(raw.musicOutputDevices)) {
      const trimmed = id.trim()
      if (!trimmed) continue
      musicOutputDevices[trimmed] = normalizeOutputDeviceConfig(cfg, createDefaultMidiOutputDeviceConfig(false))
    }
  } else if (legacyOutputId) {
    const keyLights: KeyLightsMode = raw?.advancedMidiZeroVolumeKeyLights === false ? 'off' : 'zeroVolume'
    musicOutputDevices[legacyOutputId] = createDefaultMidiOutputDeviceConfig(true, keyLights)
  }

  let builtInSynthOutput: MusicOutputDeviceConfig
  if (raw?.builtInSynthOutput) {
    builtInSynthOutput = normalizeOutputDeviceConfig(
      raw.builtInSynthOutput,
      createDefaultBuiltInSynthOutputConfig(),
    )
  } else {
    builtInSynthOutput = createDefaultBuiltInSynthOutputConfig()
    if (legacyOutputId) {
      builtInSynthOutput.enabled = raw?.musicDevicesPreferBuiltInSynth ?? true
    } else {
      builtInSynthOutput.enabled = true
    }
  }

  return {
    virtualPianoInput,
    microphoneInput,
    builtInSynthOutput,
    musicInputDevices,
    musicOutputDevices,
  }
}

export function scaleVelocity(velocity: number, volumeScalePercent: number): number {
  const scale = clampDeviceVolumeScale(volumeScalePercent, 100)
  if (scale <= 0) return 0
  const base = velocity || 80
  return Math.max(1, Math.min(127, Math.round(base * (scale / 100))))
}

export function formatMidiNoteLabel(noteId: number): string {
  const clamped = Math.max(0, Math.min(127, Math.round(noteId)))
  const name = NOTE_NAMES[((clamped % 12) + 12) % 12]
  const octave = Math.floor(clamped / 12) - 1
  return `${name}${octave}`
}

export function countKeysInRange(range: KeyboardRange): number {
  return Math.max(1, range.highNote - range.lowNote + 1)
}

export type OutputFeatureKey = 'myNotes' | 'backgroundInstruments' | 'percussion' | 'metronome' | 'keyLights'

export function summarizeOutputConfig(
  config: MusicOutputDeviceConfig,
  isExternal: boolean,
): { kind: 'off' | 'everything' | 'custom'; enabledKeys: OutputFeatureKey[] } {
  if (!config.enabled) return { kind: 'off', enabledKeys: [] }
  const enabledKeys: OutputFeatureKey[] = []
  if (config.myNotes) enabledKeys.push('myNotes')
  if (config.backgroundInstruments) enabledKeys.push('backgroundInstruments')
  if (config.percussion) enabledKeys.push('percussion')
  if (config.metronome) enabledKeys.push('metronome')
  if (isExternal && config.keyLights !== 'off') enabledKeys.push('keyLights')

  if (config.myNotes && config.backgroundInstruments && config.percussion && config.metronome) {
    return { kind: 'everything', enabledKeys }
  }
  if (enabledKeys.length === 0) {
    return { kind: 'off', enabledKeys: [] }
  }
  return { kind: 'custom', enabledKeys }
}
