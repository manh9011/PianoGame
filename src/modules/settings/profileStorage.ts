import type { HandSelection, PlayMode } from '../game/playSession'
import type { AutoPedalMode } from '../game/autoPedal'
import type { ModeScoreEntry, StoredModeSelection, StoredSongAutoPedal, UserProfile } from '../../types/profile'
import type { StoredSongThemeAssignment } from '../theme/themeTypes'
import { normalizeWallpaperConfig } from '../theme/themeEngine'
import { normalizeBookProgressByBookId } from '../books/bookProgress'
import { achievementFromHistory } from '../game/achievementScoring'
import { isBetterModeScore, LEGACY_TRACK_SELECTION_KEY, normalizeTrackSelectionKey, scoreBucketKey, trackSelectionKeyForTracks } from '../game/scoreKeys'
import { get, getAll, put } from '../storage/indexedDb'
import { STORAGE_KEYS } from './storageKeys'

const makeId = () => crypto.randomUUID?.() ?? String(Date.now())

export function createDefaultProfile(name = 'Người chơi'): UserProfile {
  return {
    id: makeId(),
    name,
    createdAt: Date.now(),
    recentSongIds: [],
    bestScoresBySongMode: {},
    scoresByMode: {},
    loopRegionsBySongId: {},
    fingeringsBySongId: {},
    trackSettingsBySongId: {},
    userBookmarksBySongId: {},
    modeSelectionsBySongId: {},
    autoPedalsBySongId: {},
    songThemesBySongId: {},
    bookProgressByBookId: {},
  }
}

const VALID_PLAY_MODES = new Set<PlayMode>(['listen', 'noteMemory', 'practice', 'performance'])
const VALID_HAND_SELECTIONS = new Set<HandSelection>(['left', 'right', 'both'])
const VALID_SAVED_AUTO_PEDAL_MODES = new Set<AutoPedalMode>(['measure', 'left-pinky', 'smart-harmony'])

function normalizeAutoPedalsBySongId(
  map: UserProfile['autoPedalsBySongId'] | undefined,
): Record<string, StoredSongAutoPedal> {
  if (!map || typeof map !== 'object') return {}
  const normalized: Record<string, StoredSongAutoPedal> = {}
  for (const [songId, entry] of Object.entries(map)) {
    if (!entry || !VALID_SAVED_AUTO_PEDAL_MODES.has(entry.mode)) continue
    normalized[songId] = {
      mode: entry.mode,
      updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now(),
    }
  }
  return normalized
}

function normalizeSongThemesBySongId(
  map: UserProfile['songThemesBySongId'] | undefined,
): Record<string, StoredSongThemeAssignment> {
  if (!map || typeof map !== 'object') return {}
  const normalized: Record<string, StoredSongThemeAssignment> = {}
  for (const [songId, entry] of Object.entries(map)) {
    if (!entry || typeof entry !== 'object') continue
    const themeId = typeof entry.themeId === 'string' && entry.themeId.trim() ? entry.themeId.trim() : null
    const wallpaperOverride = entry.wallpaperOverride ? normalizeWallpaperConfig(entry.wallpaperOverride) : null
    const cleanWallpaper = wallpaperOverride && wallpaperOverride.kind !== 'none' ? wallpaperOverride : null
    const useSongTheme = typeof entry.useSongTheme === 'boolean'
      ? entry.useSongTheme
      : Boolean(themeId || cleanWallpaper)
    if (!useSongTheme && !themeId && !cleanWallpaper) continue
    normalized[songId] = {
      useSongTheme,
      themeId,
      wallpaperOverride: cleanWallpaper,
      updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now(),
    }
  }
  return normalized
}

export function normalizeModeSelection(entry: Partial<StoredModeSelection> | undefined): StoredModeSelection | undefined {
  if (!entry || !VALID_PLAY_MODES.has(entry.mode as PlayMode)) return undefined
  const mode = entry.mode as PlayMode
  const handSelection: HandSelection = mode === 'listen'
    ? 'both'
    : VALID_HAND_SELECTIONS.has(entry.handSelection as HandSelection)
      ? (entry.handSelection as HandSelection)
      : 'right'
  return {
    mode,
    handSelection,
    updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now(),
  }
}

function normalizeModeSelectionsBySongId(
  map: UserProfile['modeSelectionsBySongId'] | undefined,
): UserProfile['modeSelectionsBySongId'] {
  if (!map || typeof map !== 'object') return {}
  const normalized: UserProfile['modeSelectionsBySongId'] = {}
  for (const [songId, entry] of Object.entries(map)) {
    const valid = normalizeModeSelection(entry)
    if (valid) normalized[songId] = valid
  }
  return normalized
}

function normalizeUserBookmarksBySongId(
  map: UserProfile['userBookmarksBySongId'] | undefined,
): UserProfile['userBookmarksBySongId'] {
  if (!map || typeof map !== 'object') return {}
  const normalized: UserProfile['userBookmarksBySongId'] = {}
  for (const [songId, entry] of Object.entries(map)) {
    if (!entry || !Array.isArray(entry.bookmarks)) continue
    const bookmarks = entry.bookmarks
      .filter(bookmark =>
        bookmark
        && typeof bookmark.id === 'string'
        && typeof bookmark.timeUs === 'number'
        && Number.isFinite(bookmark.timeUs)
        && typeof bookmark.label === 'string',
      )
      .map(bookmark => ({ id: bookmark.id, timeUs: bookmark.timeUs, label: bookmark.label }))
      .sort((a, b) => a.timeUs - b.timeUs)
    if (bookmarks.length > 0) {
      normalized[songId] = {
        bookmarks,
        updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now(),
      }
    }
  }
  return normalized
}

function normalizeScoresByMode(scoresByMode: Partial<UserProfile['scoresByMode']>, trackSettingsBySongId: UserProfile['trackSettingsBySongId']) {
  const normalized: UserProfile['scoresByMode'] = {}
  for (const [mode, entries] of Object.entries(scoresByMode)) {
    normalized[mode as keyof UserProfile['scoresByMode']] = (entries ?? []).map(entry => ({
      ...entry,
      trackSelectionKey: normalizeTrackSelectionKey(entry.trackSelectionKey ?? trackSelectionKeyForTracks(trackSettingsBySongId[entry.songId]?.tracks)),
    }))
  }
  return normalized
}

function rebuildBestScoresBySongMode(scoresByMode: UserProfile['scoresByMode']) {
  const bestScoresBySongMode: UserProfile['bestScoresBySongMode'] = {}
  for (const entries of Object.values(scoresByMode)) {
    for (const entry of entries ?? []) {
      const sameBucketEntries = entries.filter(item =>
        item.songId === entry.songId
        && item.handSelection === entry.handSelection
        && normalizeTrackSelectionKey(item.trackSelectionKey) === normalizeTrackSelectionKey(entry.trackSelectionKey),
      )
      const achievementBreakdown = achievementFromHistory(sameBucketEntries)
      const achievementEntry: ModeScoreEntry = achievementBreakdown
        ? { ...entry, score: achievementBreakdown.total, achievementBreakdown }
        : entry
      const key = scoreBucketKey(entry.songId, achievementEntry)
      if (isBetterModeScore(achievementEntry, bestScoresBySongMode[key])) {
        bestScoresBySongMode[key] = achievementEntry
      }
    }
  }
  return bestScoresBySongMode
}

export function normalizeProfile(profile: Partial<UserProfile>): UserProfile {
  const trackSettingsBySongId = profile.trackSettingsBySongId ?? {}
  const scoresByMode = normalizeScoresByMode(profile.scoresByMode ?? {}, trackSettingsBySongId)
  const deletedAt = typeof profile.deletedAt === 'number' && Number.isFinite(profile.deletedAt) && profile.deletedAt > 0
    ? profile.deletedAt
    : undefined
  return {
    id: profile.id || makeId(),
    name: profile.name || 'Người chơi',
    createdAt: profile.createdAt || Date.now(),
    ...(deletedAt !== undefined ? { deletedAt } : {}),
    recentSongIds: profile.recentSongIds ?? [],
    bestScoresBySongMode: rebuildBestScoresBySongMode(scoresByMode),
    scoresByMode,
    loopRegionsBySongId: profile.loopRegionsBySongId ?? {},
    fingeringsBySongId: profile.fingeringsBySongId ?? {},
    trackSettingsBySongId,
    userBookmarksBySongId: normalizeUserBookmarksBySongId(profile.userBookmarksBySongId),
    lastModeSelection: normalizeModeSelection(profile.lastModeSelection),
    modeSelectionsBySongId: normalizeModeSelectionsBySongId(profile.modeSelectionsBySongId),
    autoPedalsBySongId: normalizeAutoPedalsBySongId(profile.autoPedalsBySongId),
    songThemesBySongId: normalizeSongThemesBySongId(profile.songThemesBySongId),
    bookProgressByBookId: normalizeBookProgressByBookId(profile.bookProgressByBookId),
  }
}

export function normalizeProfileNameKey(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase()
}

export function partitionProfiles(profiles: UserProfile[]): {
  active: UserProfile[]
  archived: UserProfile[]
  createdDefault: boolean
} {
  const active: UserProfile[] = []
  const archived: UserProfile[] = []
  for (const profile of profiles) {
    if (profile.deletedAt) archived.push(profile)
    else active.push(profile)
  }
  if (active.length === 0) {
    active.push(createDefaultProfile())
    return { active, archived, createdDefault: true }
  }
  return { active, archived, createdDefault: false }
}

export function softDeleteProfile(
  active: UserProfile[],
  archived: UserProfile[],
  id: string,
  now = Date.now(),
): {
  active: UserProfile[]
  archived: UserProfile[]
  deleted: UserProfile | null
} {
  if (active.length <= 1) {
    return { active, archived, deleted: null }
  }
  const target = active.find(profile => profile.id === id)
  if (!target) {
    return { active, archived, deleted: null }
  }
  const deletedProfile: UserProfile = { ...target, deletedAt: now }
  const nextActive = active.filter(profile => profile.id !== id)
  const nextArchived = [...archived.filter(profile => profile.id !== id), deletedProfile]
  return { active: nextActive, archived: nextArchived, deleted: deletedProfile }
}

export function createOrRestoreProfile(
  active: UserProfile[],
  archived: UserProfile[],
  name: string,
  now = Date.now(),
): {
  active: UserProfile[]
  archived: UserProfile[]
  profile: UserProfile | null
  restored: boolean
  existed: boolean
} {
  const trimmed = name.trim()
  if (!trimmed) {
    return { active, archived, profile: null, restored: false, existed: false }
  }
  const key = normalizeProfileNameKey(trimmed)
  const existingActive = active.find(profile => normalizeProfileNameKey(profile.name) === key)
  if (existingActive) {
    return { active, archived, profile: existingActive, restored: false, existed: true }
  }

  const matchingArchived = archived.filter(profile => normalizeProfileNameKey(profile.name) === key)
  if (matchingArchived.length > 0) {
    const candidate = matchingArchived.reduce((latest, current) =>
      (current.deletedAt ?? current.createdAt) >= (latest.deletedAt ?? latest.createdAt) ? current : latest,
    )
    const { deletedAt: _removed, ...rest } = candidate
    const restored: UserProfile = { ...rest, name: trimmed }
    const nextArchived = archived.filter(profile => profile.id !== candidate.id)
    const nextActive = [...active, restored]
    return { active: nextActive, archived: nextArchived, profile: restored, restored: true, existed: false }
  }

  const created: UserProfile = { ...createDefaultProfile(trimmed), createdAt: now }
  return { active: [...active, created], archived, profile: created, restored: false, existed: false }
}

export function migrateLegacyScoresToTrackSelections(profile: UserProfile): boolean {
  let changed = false
  for (const entries of Object.values(profile.scoresByMode)) {
    for (const entry of entries ?? []) {
      if (normalizeTrackSelectionKey(entry.trackSelectionKey) !== LEGACY_TRACK_SELECTION_KEY) continue
      const trackSelectionKey = trackSelectionKeyForTracks(profile.trackSettingsBySongId[entry.songId]?.tracks)
      if (trackSelectionKey === LEGACY_TRACK_SELECTION_KEY) continue
      entry.trackSelectionKey = trackSelectionKey
      changed = true
    }
  }
  if (changed) {
    profile.bestScoresBySongMode = rebuildBestScoresBySongMode(profile.scoresByMode)
  }
  return changed
}

export async function loadProfiles(): Promise<UserProfile[]> {
  try {
    const profiles = await getAll<UserProfile>('profiles')
    return profiles.length ? profiles.map(normalizeProfile) : [createDefaultProfile()]
  } catch (error) {
    console.error('[Profile Storage] Lỗi khi load profiles từ IndexedDB, fallback về localStorage:', error)
    const raw = localStorage.getItem(STORAGE_KEYS.profiles)
    const profiles = raw ? (JSON.parse(raw) as Partial<UserProfile>[]) : []
    return profiles.length ? profiles.map(normalizeProfile) : [createDefaultProfile()]
  }
}

export async function saveProfiles(profiles: UserProfile[]): Promise<void> {
  try {
    for (const profile of profiles) {
      await put('profiles', profile)
    }
  } catch (error) {
    console.error('[Profile Storage] Lỗi khi save profiles:', error)
    throw error
  }
}

export async function loadActiveProfileId(): Promise<string> {
  try {
    const record = await get<{ key: string; value: string }>('app-state', 'activeProfile')
    return record?.value ?? ''
  } catch (error) {
    console.error('[Profile Storage] Lỗi khi load activeProfileId, fallback về localStorage:', error)
    return localStorage.getItem(STORAGE_KEYS.activeProfile) || ''
  }
}

export async function saveActiveProfileId(id: string): Promise<void> {
  try {
    await put('app-state', { key: 'activeProfile', value: id })
  } catch (error) {
    console.error('[Profile Storage] Lỗi khi save activeProfileId:', error)
    throw error
  }
}
