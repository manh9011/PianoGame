import type { FingerBadgeShape, KeyIndicatorShape, LabelMode, RecordVideoOrientation, RecordVideoSize } from '../../../types/settings'
import type { Hand, PlaySession, SessionKeySignature } from '../../game/playSession'
import type { TrackMode, TrackRole } from '../../game/trackProperties'
import { getBackgroundTrackIds, TRACK_INVISIBLE_COLOR } from '../../game/trackProperties'
import type { TranslatedNote } from '../../midi/midiTypes'
import type { KeyboardRange } from '../keyboardRange'

export interface RecordRenderableNote {
  id: string
  startUs: number
  endUs: number
  noteId: number
  trackId: number
  velocity: number
  hand: Hand
  finger?: number | null
  fingerSource?: 'manual' | 'auto'
}

export interface RecordRenderableTrack {
  trackId: number
  mode: TrackMode
  muted?: boolean
  volume?: number
  color: string
  hitColor: string
  blackColor: string
  role?: TrackRole
  instrumentProgram: number
}

export interface RecordRenderScene {
  notes: RecordRenderableNote[]
  tracks: RecordRenderableTrack[]
  measureGridUs: number[]
  keySignatures: SessionKeySignature[]
  durationUs: number
  keyboardRange: KeyboardRange
  zoomPercent: number
  speed: number
  title: string
}

export type RecordLayoutNote = RecordRenderableNote & TranslatedNote

const layoutNotesCache = new WeakMap<RecordRenderableNote[], RecordLayoutNote[]>()

export function getRecordLayoutNotes(scene: RecordRenderScene) {
  const cached = layoutNotesCache.get(scene.notes)
  if (cached) return cached

  const notes: RecordLayoutNote[] = scene.notes.map(note => ({
    ...note,
    start: note.startUs,
    end: note.endUs,
    channel: 0,
    state: 'waiting',
  }))
  layoutNotesCache.set(scene.notes, notes)
  return notes
}

export function isRecordTrackVisible(trackId: number, scene: RecordRenderScene) {
  const track = scene.tracks.find(item => item.trackId === trackId)
  return track?.color !== TRACK_INVISIBLE_COLOR && track?.mode !== 'playedButHidden'
}

export interface RecordRenderVisualOptions {
  showGrid: boolean
  showFallingNotes: boolean
  showKeyboard: boolean
  showKeyLabels: boolean
  showNoteLabels: boolean
  showFingerHints: boolean
  showColoredFingerHints: boolean
  visibleFingers: number[]
  customNoteNames?: string[]
  keyLabelMode: LabelMode | 'none'
  noteLabelMode: LabelMode | 'none'
  keyLabelSize: number
  noteLabelSize: number
  keyIndicatorOutlineThickness?: number
  keyIndicatorShape?: KeyIndicatorShape
  keyIndicatorSize?: number
  blackKeyIndicatorY?: number
  whiteKeyIndicatorY?: number
  fingerBadgeShape?: FingerBadgeShape
  fingerBadgeSize?: number
  fingerBadgeOffsetY?: number
  orientation: RecordVideoOrientation
  videoSize: RecordVideoSize
  backgroundOpacity: number
  logoEnabled: boolean
}

export interface RecordRenderImages {
  background: ImageBitmap | null
  logo: ImageBitmap | null
  blackKeyRaised: ImageBitmap | null
  blackKeyPressed: ImageBitmap | null
}

export interface RecordVideoDimensions {
  width: number
  height: number
}

export const RECORD_VIDEO_SIZE_MAP: Record<RecordVideoSize, RecordVideoDimensions> = {
  sd: { width: 854, height: 480 },
  hd: { width: 1280, height: 720 },
  fhd: { width: 1920, height: 1080 },
  '2k': { width: 2560, height: 1440 },
  '4k': { width: 3840, height: 2160 },
}

export function resolveRecordVideoDimensions(videoSize: RecordVideoSize, orientation: RecordVideoOrientation): RecordVideoDimensions {
  const base = RECORD_VIDEO_SIZE_MAP[videoSize]
  if (orientation === 'portrait') {
    return { width: base.height, height: base.width }
  }
  return { ...base }
}

export function createRecordRenderScene(session: PlaySession, title: string): RecordRenderScene {
  const backgroundTrackIds = getBackgroundTrackIds(session.tracks)
  return {
    notes: session.notes.map(note => {
      const excluded = backgroundTrackIds.has(note.trackId)
      return {
        id: note.id,
        startUs: note.start,
        endUs: note.end,
        noteId: note.noteId,
        trackId: note.trackId,
        velocity: note.velocity,
        hand: note.hand,
        finger: excluded ? null : note.finger,
        fingerSource: excluded ? undefined : note.fingerSource,
      }
    }),
    tracks: session.tracks.map(track => ({
      trackId: track.trackId,
      mode: track.mode,
      muted: Boolean(track.muted),
      volume: track.volume,
      color: track.color,
      hitColor: track.hitColor,
      blackColor: track.blackColor,
      role: track.role,
      instrumentProgram: track.instrumentProgram,
    })),
    measureGridUs: [...session.measureGridUs],
    keySignatures: session.keySignatures.map(signature => ({ ...signature })),
    durationUs: session.loopState.durationUs,
    keyboardRange: session.keyboardRange ?? { lowNote: 21, highNote: 108 },
    zoomPercent: session.zoomPercent,
    speed: session.speed,
    title,
  }
}
