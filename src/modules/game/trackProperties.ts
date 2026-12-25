import type { PlayMode } from './playSession'
import { DEFAULT_INSTRUMENT_PROGRAM } from '../audio/gmInstrumentCatalog'

export type TrackMode = 'playedAutomatically' | 'youPlay' | 'playedButHidden' | 'notPlayed'
export type HandAssignment = 'left' | 'right'
export type TrackRole = 'left' | 'right' | 'background'
export const DEFAULT_TRACK_VOLUME = 100

export interface TrackProperties {
  trackId: number
  mode: TrackMode
  muted?: boolean
  volume?: number
  color: string
  hitColor: string
  blackColor: string
  handAssignment?: HandAssignment
  role?: TrackRole
  instrumentProgram: number
  defaultInstrumentProgram?: number
  defaultRole?: TrackRole
  defaultColor?: string
  defaultMode?: TrackMode
  defaultMuted?: boolean
  defaultVolume?: number
}
export interface TrackPropertyDefaults { trackId: number; instrumentProgram?: number; role?: TrackRole; percussion?: boolean }
export const TRACK_MODES: TrackMode[] = ['playedAutomatically', 'youPlay', 'playedButHidden', 'notPlayed']
export const TANGO_COLORS = ['#ef2929', '#f57900', '#fce94f', '#8ae234', '#729fcf', '#ad7fa8', '#e9b96e']
export const TRACK_SETTINGS_PALETTE = ['#729fcf', '#4e9a06', '#f57900', '#fce94f', '#ad7fa8', '#ef2929']
export const TRACK_INVISIBLE_COLOR = 'transparent'

export function isTrackVisible(track: Pick<TrackProperties, 'color' | 'mode'> | null | undefined): boolean {
  if (!track) return true
  return track.color !== TRACK_INVISIBLE_COLOR && track.mode !== 'playedButHidden'
}
export const TRACK_ROLE_COLORS = {
  left: '#729fcf',
  right: '#4e9a06',
} as const
export const MISSED_NOTE_COLOR = '#cc0000'
export const FLAT_GRAY = '#888a85'

function defaultTrackColor(role: TrackRole | undefined, index: number): string {
  if (role === 'left' || role === 'right') return TRACK_ROLE_COLORS[role]
  return TANGO_COLORS[index % TANGO_COLORS.length]
}

export function roleToHandAssignment(role: TrackRole | undefined): HandAssignment | undefined {
  return role === 'left' || role === 'right' ? role : undefined
}

export function roleToTrackMode(role: TrackRole | undefined, playMode: PlayMode): TrackMode {
  if (playMode === 'listen') return 'playedAutomatically'
  return role === 'background' ? 'playedAutomatically' : 'youPlay'
}

export function clampTrackVolume(value: number | undefined | null): number {
  if (!Number.isFinite(value)) return DEFAULT_TRACK_VOLUME
  return Math.max(0, Math.min(100, Math.round(value!)))
}

export function getEffectiveTrackVolume(track?: Pick<TrackProperties, 'mode' | 'muted' | 'volume'> | null): number {
  if (!track || Boolean(track.muted) || track.mode === 'notPlayed') return 0
  return clampTrackVolume(track.volume)
}

export function isTrackMuted(track?: Pick<TrackProperties, 'mode' | 'muted' | 'volume'> | null): boolean {
  return getEffectiveTrackVolume(track) <= 0
}

export function isTrackSounded(trackOrMode: TrackMode | Pick<TrackProperties, 'mode' | 'muted' | 'volume'>): boolean {
  if (typeof trackOrMode === 'string') {
    return trackOrMode === 'playedAutomatically' || trackOrMode === 'youPlay'
  }
  return getEffectiveTrackVolume(trackOrMode) > 0 && (trackOrMode.mode === 'playedAutomatically' || trackOrMode.mode === 'youPlay')
}

export function resolveTrackModeForSession(track: TrackProperties, playMode: PlayMode): TrackMode {
  if (track.mode === 'notPlayed' || track.mode === 'playedButHidden') return track.mode
  return roleToTrackMode(track.role, playMode)
}

export function isTrackRoleComplete(track: TrackProperties): boolean {
  return track.role === 'left' || track.role === 'right' || track.role === 'background'
}

export function isTrackExcludedFromFingering(track: Pick<TrackProperties, 'role'> | null | undefined): boolean {
  return track?.role === 'background'
}

export function getBackgroundTrackIds(tracks: ReadonlyArray<Pick<TrackProperties, 'trackId' | 'role'>>): Set<number> {
  const ids = new Set<number>()
  for (const track of tracks) {
    if (isTrackExcludedFromFingering(track)) ids.add(track.trackId)
  }
  return ids
}

export function getNoteRenderLayerPriority(
  track: Pick<TrackProperties, 'role'> | null | undefined,
  hand?: 'left' | 'right' | 'unknown',
): number {
  if (track?.role === 'background') return 0
  if (track?.role === 'right') return 2
  if (track?.role === 'left') return 1
  if (hand === 'right') return 2
  if (hand === 'left') return 1
  return 0
}

export function sortNotesByRenderLayer<T extends { trackId: number; hand?: 'left' | 'right' | 'unknown' }>(
  notes: readonly T[],
  tracksById: ReadonlyMap<number, Pick<TrackProperties, 'role'>>,
): T[] {
  const background: T[] = []
  const left: T[] = []
  const right: T[] = []
  for (const note of notes) {
    const priority = getNoteRenderLayerPriority(tracksById.get(note.trackId), note.hand)
    if (priority === 2) right.push(note)
    else if (priority === 1) left.push(note)
    else background.push(note)
  }
  return [...background, ...left, ...right]
}

export function pickHighestPriorityCandidate<T>(
  candidates: readonly T[],
  getPriority: (candidate: T) => number,
): T | null {
  let best: T | null = null
  let bestPriority = -1
  for (const candidate of candidates) {
    const priority = getPriority(candidate)
    if (priority > bestPriority) {
      bestPriority = priority
      best = candidate
    }
  }
  return best
}

export function isRoleIncludedInSheet(role: TrackRole | undefined): role is HandAssignment {
  return role === 'left' || role === 'right'
}

type SheetTrackSelectionSource = Array<Pick<TrackProperties, 'trackId' | 'role' | 'color'>>

export function getSheetTrackIds(tracks: SheetTrackSelectionSource): number[] {
  return tracks
    .filter(track => isRoleIncludedInSheet(track.role) && track.color !== TRACK_INVISIBLE_COLOR)
    .map(track => track.trackId)
    .sort((a, b) => a - b)
}

export function getSheetTrackSelectionKey(tracks: SheetTrackSelectionSource): string {
  return tracks
    .filter(track => isRoleIncludedInSheet(track.role) && track.color !== TRACK_INVISIBLE_COLOR)
    .map(track => `${track.trackId}:${track.role}`)
    .sort((a, b) => a.localeCompare(b))
    .join('|')
}

export function createDefaultTrackProperties(trackIdsOrDefaults: Array<number | TrackPropertyDefaults>, percussionTracks = new Set<number>()): TrackProperties[] {
  return trackIdsOrDefaults.map((entry, i) => {
    const defaults = typeof entry === 'number' ? { trackId: entry } : entry
    const percussion = defaults.percussion ?? percussionTracks.has(defaults.trackId)
    const role = defaults.role ?? (percussion ? 'background' : undefined)
    const defaultColor = defaultTrackColor(role, i)
    const defaultMode: TrackMode = percussion ? 'playedButHidden' : roleToTrackMode(role, 'listen')
    const rawProgram = defaults.instrumentProgram
    const defaultProgram = (percussion && (!rawProgram || rawProgram === 0)) ? 118 : (rawProgram ?? DEFAULT_INSTRUMENT_PROGRAM)
    return {
      trackId: defaults.trackId,
      mode: defaultMode,
      muted: false,
      volume: DEFAULT_TRACK_VOLUME,
      color: defaultColor,
      hitColor: '#ffffff',
      blackColor: '#2e3436',
      handAssignment: roleToHandAssignment(role),
      role,
      instrumentProgram: defaultProgram,
      defaultInstrumentProgram: defaultProgram,
      defaultRole: role,
      defaultColor: defaultColor,
      defaultMode: defaultMode,
      defaultMuted: false,
      defaultVolume: DEFAULT_TRACK_VOLUME,
    }
  })
}
