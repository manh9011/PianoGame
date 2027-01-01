import type { HandSelection, PlayMode } from './playSession'
import { DEFAULT_INSTRUMENT_PROGRAM } from '../audio/gmInstrumentCatalog'

export type TrackMode = 'playedAutomatically' | 'youPlay' | 'playedButHidden' | 'notPlayed'
export type HandAssignment = 'left' | 'right'
export type NoteCustomRole = 'left' | 'right' | 'background'
export type TrackRole = 'left' | 'right' | 'background' | 'custom'
export const DEFAULT_TRACK_VOLUME = 100
export const CUSTOM_NOTE_ROLE_COLORS: Record<NoteCustomRole, string> = {
  left: '#729fcf',
  right: '#4e9a06',
  background: '#888a85',
}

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
  customNoteHands?: Record<string, NoteCustomRole>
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

export function hashCustomNoteHands(map?: Record<string, NoteCustomRole> | null): string {
  if (!map) return 'default'
  const entries = Object.entries(map)
    .filter((entry): entry is [string, NoteCustomRole] =>
      entry[1] === 'left' || entry[1] === 'right' || entry[1] === 'background',
    )
    .sort((a, b) => a[0].localeCompare(b[0]))
  if (!entries.length) return 'default'
  let hash = 0x811c9dc5
  for (const [noteId, role] of entries) {
    const token = `${noteId}:${role};`
    for (let i = 0; i < token.length; i += 1) {
      hash ^= token.charCodeAt(i)
      hash = Math.imul(hash, 0x01000193)
    }
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function isTrackRoleComplete(track: TrackProperties): boolean {
  return track.role === 'left' || track.role === 'right' || track.role === 'background' || track.role === 'custom'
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

export function isRoleIncludedInSheet(role: TrackRole | undefined): role is HandAssignment | 'custom' {
  return role === 'left' || role === 'right' || role === 'custom'
}

export interface HandAvailability {
  hasLeft: boolean
  hasRight: boolean
}

export function getSessionHandAvailability(
  tracks: ReadonlyArray<Pick<TrackProperties, 'trackId' | 'role' | 'mode' | 'color'>>,
  notes?: ReadonlyArray<{ trackId: number; hand?: string }>,
): HandAvailability {
  let hasLeft = false
  let hasRight = false

  const noteHandsByTrack = notes
    ? new Map<number, { count: number; hasLeft: boolean; hasRight: boolean }>()
    : null

  if (notes && noteHandsByTrack) {
    for (const note of notes) {
      let info = noteHandsByTrack.get(note.trackId)
      if (!info) {
        info = { count: 0, hasLeft: false, hasRight: false }
        noteHandsByTrack.set(note.trackId, info)
      }
      info.count += 1
      if (note.hand === 'left') info.hasLeft = true
      else if (note.hand === 'right') info.hasRight = true
    }
  }

  for (const track of tracks) {
    if (
      !track.role
      || track.role === 'background'
      || track.mode === 'notPlayed'
      || track.mode === 'playedButHidden'
      || track.color === TRACK_INVISIBLE_COLOR
    ) {
      continue
    }
    const info = noteHandsByTrack?.get(track.trackId)
    if (track.role === 'left') {
      if (!noteHandsByTrack || (info && info.count > 0)) hasLeft = true
    } else if (track.role === 'right') {
      if (!noteHandsByTrack || (info && info.count > 0)) hasRight = true
    } else if (track.role === 'custom' && info) {
      if (info.hasLeft) hasLeft = true
      if (info.hasRight) hasRight = true
    }
    if (hasLeft && hasRight) break
  }

  return { hasLeft, hasRight }
}

export function isHandSelectionAvailable(hand: HandSelection, availability: HandAvailability): boolean {
  if (hand === 'left') return availability.hasLeft
  if (hand === 'right') return availability.hasRight
  return availability.hasLeft && availability.hasRight
}

type SheetTrackSelectionSource = Array<
  Pick<TrackProperties, 'trackId' | 'role' | 'color' | 'customNoteHands'> & { mode?: TrackMode }
>

function resolveSheetTracks(tracks: SheetTrackSelectionSource): SheetTrackSelectionSource {
  const primary = tracks.filter(track => isRoleIncludedInSheet(track.role) && track.color !== TRACK_INVISIBLE_COLOR)
  if (primary.length > 0) return primary
  return tracks.filter(track => track.color !== TRACK_INVISIBLE_COLOR && track.mode !== 'playedButHidden')
}

export function getSheetTrackIds(tracks: SheetTrackSelectionSource): number[] {
  return resolveSheetTracks(tracks)
    .map(track => track.trackId)
    .sort((a, b) => a - b)
}

export function getSheetTrackSelectionKey(tracks: SheetTrackSelectionSource): string {
  return resolveSheetTracks(tracks)
    .map(track => track.role === 'custom'
      ? `${track.trackId}:custom:${hashCustomNoteHands(track.customNoteHands)}`
      : `${track.trackId}:${track.role ?? 'default'}`)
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
