export type SheetGenerationStage = 'idle' | 'building-model' | 'converting' | 'rendering' | 'ready' | 'error'

export type SheetMessageValues = Record<string, string | number>

export type SheetProgressCode =
  | 'preparing'
  | 'preparingData'
  | 'loadingMidiData'
  | 'loadingMusicXmlData'
  | 'convertingMusicXmlToMidi'
  | 'analyzingMidi'
  | 'generatingMusicXml'
  | 'renderingVerovio'
  | 'cacheReady'
  | 'ready'

export type SheetErrorCode =
  | 'missingMidiData'
  | 'invalidMusicXml'
  | 'musicXmlToMidiFailed'
  | 'missingGeneratedMidi'
  | 'generationFailed'
  | 'noVoices'
  | 'verovioLoadFailed'
  | 'verovioInitTimeout'
  | 'verovioUnavailable'

export interface SheetGenerationProgress {
  stage: SheetGenerationStage
  message: string
  code?: SheetProgressCode
  values?: SheetMessageValues
}

export class SheetMusicError extends Error {
  constructor(
    message: string,
    readonly code: SheetErrorCode,
    readonly values: SheetMessageValues = {},
  ) {
    super(message)
    this.name = 'SheetMusicError'
  }
}

export function toSheetMusicError(error: unknown, fallbackCode: SheetErrorCode = 'generationFailed') {
  if (error instanceof SheetMusicError) return error
  if (error instanceof Error) return new SheetMusicError(error.message, fallbackCode)
  return new SheetMusicError(String(error), fallbackCode)
}

export interface SheetMusicArtifact {
  cacheKey: string
  musicXml: string
  compressedMusicXmlData?: string
  warnings: string[]
  stats: {
    staffCount: number
    voiceCount: number
    noteCount: number
  }
}

export interface SheetTempoEvent {
  tick: number
  bpm: number
  microsecondsPerQuarter: number
}

export interface SheetTimeSignatureEvent {
  tick: number
  numerator: number
  denominator: number
}

export interface SheetKeySignatureEvent {
  tick: number
  key: string | number
  scale?: string
}

export interface SheetControlEvent {
  tick: number
  controller: number
  value: number
  channel: number
}

export interface SheetProgramEvent {
  tick: number
  program: number
  channel: number
}

export interface SheetPitchBendEvent {
  tick: number
  value: number
  channel: number
}

export interface SheetNoteEvent {
  sourceTrackIndex: number
  sourceNoteIndex: number
  channel: number
  pitch: number
  velocity: number
  startTick: number
  endTick: number
  notationStartTick: number
  notationEndTick: number
  staff: number
}

export interface SheetLyricEvent {
  tick: number
  text: string
  trackIndex: number
}

export interface SheetHarmonyEvent {
  tick: number
  symbol: string
  rootStep: string
  rootAlter: number
  kind: string
  kindText: string
  bassStep?: string
  bassAlter?: number
}

export interface SheetGraceNote {
  pitch: number
  slash: boolean
}

export interface SheetSourceTrack {
  index: number
  isChordTrack?: boolean
  name: string
  channel: number
  instrument: {
    program: number
    name: string
    family: string
  }
  notes: SheetNoteEvent[]
  controls: SheetControlEvent[]
  programs: SheetProgramEvent[]
  pitchBends: SheetPitchBendEvent[]
}

export interface SheetSourceModel {
  ppq: number
  name: string
  durationTick: number
  tempos: SheetTempoEvent[]
  timeSignatures: SheetTimeSignatureEvent[]
  keySignatures: SheetKeySignatureEvent[]
  tracks: SheetSourceTrack[]
  lyrics?: SheetLyricEvent[]
  harmonies?: SheetHarmonyEvent[]
}

export interface SheetVoiceEvent {
  startTick: number
  endTick: number
  channel: number
  velocity: number
  pitches: number[]
  sourceTrackIndexes: number[]
  arpeggiate?: 'up' | 'down'
  graceNotes?: SheetGraceNote[]
  staccato?: boolean
  accent?: boolean
  legatoToNext?: boolean
}

export interface SheetVoicePlan {
  id: number
  staff: number
  clef: 'treble' | 'bass'
  name: string
  channel: number
  program: number
  events: SheetVoiceEvent[]
  controls: SheetControlEvent[]
  programs: SheetProgramEvent[]
  pitchBends: SheetPitchBendEvent[]
}
