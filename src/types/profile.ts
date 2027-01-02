import type { TrackMode, TrackRole, HandAssignment, NoteCustomRole } from '../modules/game/trackProperties'
import type { FailureReason, HandSelection, PlayMode } from '../modules/game/playSession'
import type { AutoPedalMode } from '../modules/game/autoPedal'
import type { StoredSongThemeAssignment } from '../modules/theme/themeTypes'
import type { BookProgressState } from './book'

export interface AchievementBreakdownScore {
  notes: number
  notesMax: number
  hold: number
  holdMax: number
  speed: number
  speedMax: number
  total: number
  max: number
}

export interface ModeScoreEntry {
  songId: string
  mode: PlayMode
  handSelection: HandSelection
  trackSelectionKey?: string
  score: number
  gameplayPoints?: number
  achievementBreakdown?: AchievementBreakdownScore
  grade: string
  accuracy: number
  perfect: boolean
  averageSpeed: number
  rawPoints?: number
  notesUserCouldHavePlayed?: number
  notesUserActuallyPlayed?: number
  totalPlayableNotes?: number
  strayNotes?: number
  missedNotes?: number
  wrongNotes?: number
  notesHit?: number
  errors?: number
  timeSpentUs?: number
  playedAt: number
  failed: boolean
  failureReason?: FailureReason
}

export interface StoredLoopRegion {
  startUs: number
  endUs: number
  updatedAt: number
}

export interface StoredFingeringAssignment {
  noteId: string
  hand: 'left' | 'right'
  finger?: number | null
  source: 'manual' | 'auto'
  cost?: number
  handOverride?: boolean
}

export interface StoredSongFingering {
  assignments: StoredFingeringAssignment[]
  handSize?: string
  updatedAt: number
}

export interface StoredTrackProperties {
  trackId: number
  mode: TrackMode
  muted?: boolean
  volume?: number
  color: string
  hitColor?: string
  blackColor?: string
  handAssignment?: HandAssignment
  role?: TrackRole
  customNoteHands?: Record<string, NoteCustomRole>
  instrumentProgram: number
}

export interface StoredSongTrackSettings {
  tracks: StoredTrackProperties[]
  updatedAt: number
}

export interface StoredUserBookmark {
  id: string
  timeUs: number
  label: string
}

export interface StoredSongUserBookmarks {
  bookmarks: StoredUserBookmark[]
  updatedAt: number
}

export interface StoredModeSelection {
  mode: PlayMode
  handSelection: HandSelection
  updatedAt: number
}

export interface StoredSongAutoPedal {
  mode: AutoPedalMode
  updatedAt: number
}

export interface UserProfile {
  id: string
  name: string
  createdAt: number
  deletedAt?: number
  recentSongIds: string[]
  bestScoresBySongMode: Record<string, ModeScoreEntry>
  scoresByMode: Partial<Record<PlayMode, ModeScoreEntry[]>>
  loopRegionsBySongId: Record<string, StoredLoopRegion>
  fingeringsBySongId: Record<string, StoredSongFingering>
  trackSettingsBySongId: Record<string, StoredSongTrackSettings>
  userBookmarksBySongId: Record<string, StoredSongUserBookmarks>
  lastModeSelection?: StoredModeSelection
  modeSelectionsBySongId: Record<string, StoredModeSelection>
  autoPedalsBySongId?: Record<string, StoredSongAutoPedal>
  songThemesBySongId?: Record<string, StoredSongThemeAssignment>
  bookProgressByBookId?: Record<string, BookProgressState>
}
