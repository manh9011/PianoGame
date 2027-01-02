import { defineStore } from 'pinia'
import type { HandSelection, PlayMode } from '../modules/game/playSession'
import type { AutoPedalMode } from '../modules/game/autoPedal'
import type { ModeScoreEntry, StoredFingeringAssignment, StoredTrackProperties, StoredUserBookmark, UserProfile } from '../types/profile'
import type { StoredSongThemeAssignment } from '../modules/theme/themeTypes'
import type { BookDifficulty, BookProgressState, BookStudyMode } from '../types/book'
import { createEmptyBookProgressState, normalizeBookProgressState, recordLessonScore } from '../modules/books/bookProgress'
import { normalizeWallpaperConfig } from '../modules/theme/themeEngine'
import { achievementFromHistory } from '../modules/game/achievementScoring'
import { isBetterModeScore, isSameScoreBucket, LEGACY_TRACK_SELECTION_KEY, normalizeTrackSelectionKey, scoreBucketKey, trackSelectionKeyForTracks } from '../modules/game/scoreKeys'
import type { SongPlayStats } from '../modules/game/songStatistics'
import { createDefaultProfile, createOrRestoreProfile, loadProfiles, saveProfiles, loadActiveProfileId, saveActiveProfileId, migrateLegacyScoresToTrackSelections, normalizeModeSelection, partitionProfiles, softDeleteProfile } from '../modules/settings/profileStorage'
import { persistQueue } from '../modules/storage/indexedDb'

const SCORE_HISTORY_LIMIT = 300

function modeScoreEntryFromStats(songId: string, stats: SongPlayStats): ModeScoreEntry {
  return modeScoreEntryWithMode(songId, stats, stats.mode)
}

function modeScoreEntryWithMode(songId: string, stats: SongPlayStats, mode: ModeScoreEntry['mode']): ModeScoreEntry {
  const trackSelectionKey = normalizeTrackSelectionKey(stats.trackSelectionKey)
  return {
    songId,
    mode,
    handSelection: stats.handSelection,
    trackSelectionKey,
    score: stats.achievementBreakdown.total,
    gameplayPoints: stats.gameplayPoints,
    achievementBreakdown: stats.achievementBreakdown,
    grade: stats.grade,
    accuracy: stats.accuracy,
    perfect: stats.perfect,
    averageSpeed: stats.averageSpeed,
    rawPoints: stats.rawPoints,
    notesUserCouldHavePlayed: stats.notesUserCouldHavePlayed,
    notesUserActuallyPlayed: stats.notesUserActuallyPlayed,
    totalPlayableNotes: stats.totalPlayableNotes,
    strayNotes: stats.strayNotes,
    missedNotes: stats.missedNotes,
    wrongNotes: stats.wrongNotes,
    notesHit: stats.notesHit,
    errors: stats.errors,
    timeSpentUs: stats.timeSpentUs,
    playedAt: stats.playedAt,
    failed: stats.failed,
    failureReason: stats.failureReason,
  }
}

function modeScoreEntriesFromStats(songId: string, stats: SongPlayStats): ModeScoreEntry[] {
  const entry = modeScoreEntryFromStats(songId, stats)
  return stats.mode === 'performance'
    ? [entry, modeScoreEntryWithMode(songId, stats, 'practice')]
    : [entry]
}

function rebuildBestScoresBySongMode(scoresByMode: UserProfile['scoresByMode']) {
  const bestScoresBySongMode: UserProfile['bestScoresBySongMode'] = {}
  for (const entries of Object.values(scoresByMode)) {
    for (const entry of entries ?? []) {
      const sameBucketEntries = entries.filter(item => isSameScoreBucket(item, entry.songId, entry))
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

export interface AchievementCelebration {
  songId: string
  mode: ModeScoreEntry['mode']
  handSelection: ModeScoreEntry['handSelection']
  trackSelectionKey?: string
  from: number
  to: number
  playedAt: number
}


export const useProfileStore = defineStore('profiles', {
  state: () => ({
    profiles: [createDefaultProfile()],
    archivedProfiles: [] as UserProfile[],
    activeProfileId: '',
    loading: false,
    initialized: false,
    lastAchievementCelebration: null as AchievementCelebration | null,
  }),
  getters: {
    activeProfile(state): UserProfile { return state.profiles.find(p => p.id === state.activeProfileId) || state.profiles[0] },
    allProfiles(state): UserProfile[] { return [...state.profiles, ...state.archivedProfiles] },
  },
  actions: {
    async hydrate() {
      if (this.initialized) return
      this.loading = true
      try {
        const loadedProfiles = await loadProfiles()
        const { active, archived, createdDefault } = partitionProfiles(loadedProfiles)
        const loadedActiveProfileId = await loadActiveProfileId()
        let migratedScores = false
        for (const profile of [...active, ...archived]) {
          migratedScores = migrateLegacyScoresToTrackSelections(profile) || migratedScores
        }
        if (migratedScores || createdDefault) {
          await saveProfiles([...active, ...archived])
        }
        const activeProfileId = active.some(p => p.id === loadedActiveProfileId)
          ? loadedActiveProfileId
          : active[0].id
        Object.assign(this.$state, {
          profiles: active,
          archivedProfiles: archived,
          activeProfileId,
          initialized: true,
          loading: false,
        })
      } catch (error) {
        console.error('[Profile Store] Lỗi khi hydrate:', error)
        this.loading = false
      }
    },
    persist() {
      const profiles = JSON.parse(JSON.stringify([...this.profiles, ...this.archivedProfiles]))
      const activeId = this.activeProfile.id
      persistQueue.enqueue(async () => {
        await saveProfiles(profiles)
        await saveActiveProfileId(activeId)
      })
    },
    createProfile(name: string) {
      const result = createOrRestoreProfile(this.profiles, this.archivedProfiles, name)
      if (!result.profile) return null
      this.profiles = result.active
      this.archivedProfiles = result.archived
      this.activeProfileId = result.profile.id
      this.persist()
      return { profile: result.profile, restored: result.restored, existed: result.existed }
    },
    selectProfile(id: string) {
      if (!this.profiles.some(p => p.id === id)) return
      this.activeProfileId = id
      this.persist()
    },
    deleteProfile(id: string) {
      const result = softDeleteProfile(this.profiles, this.archivedProfiles, id)
      if (!result.deleted) return
      this.profiles = result.active
      this.archivedProfiles = result.archived
      if (this.activeProfileId === id) this.activeProfileId = this.profiles[0].id
      this.persist()
    },
    markRecent(songId: string) { const p = this.activeProfile; p.recentSongIds = [songId, ...p.recentSongIds.filter(id => id !== songId)].slice(0, 8); this.persist() },
    loopRegionFor(songId: string) {
      return this.activeProfile.loopRegionsBySongId?.[songId]
    },
    saveLoopRegion(songId: string, startUs: number, endUs: number) {
      const p = this.activeProfile
      p.loopRegionsBySongId ??= {}
      p.loopRegionsBySongId[songId] = { startUs, endUs, updatedAt: Date.now() }
      this.persist()
    },
    fingeringFor(songId: string) {
      return this.activeProfile.fingeringsBySongId?.[songId]
    },
    saveFingering(songId: string, assignments: StoredFingeringAssignment[], handSize?: string) {
      const p = this.activeProfile
      p.fingeringsBySongId ??= {}
      p.fingeringsBySongId[songId] = { assignments, handSize, updatedAt: Date.now() }
      this.persist()
    },
    trackSettingsFor(songId: string) {
      return this.activeProfile.trackSettingsBySongId?.[songId]
    },
    userBookmarksFor(songId: string) {
      return this.activeProfile.userBookmarksBySongId?.[songId]
    },
    autoPedalFor(songId: string): AutoPedalMode {
      return this.activeProfile.autoPedalsBySongId?.[songId]?.mode ?? 'original'
    },
    saveAutoPedal(songId: string, mode: AutoPedalMode) {
      const p = this.activeProfile
      p.autoPedalsBySongId ??= {}
      if (mode === 'original') {
        if (p.autoPedalsBySongId[songId]) {
          delete p.autoPedalsBySongId[songId]
          this.persist()
        }
        return
      }
      if (p.autoPedalsBySongId[songId]?.mode === mode) return
      p.autoPedalsBySongId[songId] = { mode, updatedAt: Date.now() }
      this.persist()
    },
    saveUserBookmarks(songId: string, bookmarks: StoredUserBookmark[]) {
      const p = this.activeProfile
      p.userBookmarksBySongId ??= {}
      if (bookmarks.length === 0) {
        if (p.userBookmarksBySongId[songId]) {
          delete p.userBookmarksBySongId[songId]
          this.persist()
        }
        return
      }
      p.userBookmarksBySongId[songId] = {
        bookmarks: bookmarks
          .map(bookmark => ({ id: bookmark.id, timeUs: bookmark.timeUs, label: bookmark.label }))
          .sort((a, b) => a.timeUs - b.timeUs),
        updatedAt: Date.now(),
      }
      this.persist()
    },
    modeSelectionFor(songId?: string): { mode: PlayMode; handSelection: HandSelection } {
      const p = this.activeProfile
      const saved = (songId ? p.modeSelectionsBySongId?.[songId] : undefined) ?? p.lastModeSelection
      return saved
        ? { mode: saved.mode, handSelection: saved.handSelection }
        : { mode: 'noteMemory', handSelection: 'right' }
    },
    saveModeSelection(songId: string | undefined, mode: PlayMode, handSelection: HandSelection) {
      const normalized = normalizeModeSelection({ mode, handSelection, updatedAt: Date.now() })
      if (!normalized) return
      const p = this.activeProfile
      p.modeSelectionsBySongId ??= {}
      const songChanged = Boolean(
        songId
        && (
          p.modeSelectionsBySongId[songId]?.mode !== normalized.mode
          || p.modeSelectionsBySongId[songId]?.handSelection !== normalized.handSelection
        ),
      )
      const lastChanged =
        p.lastModeSelection?.mode !== normalized.mode
        || p.lastModeSelection?.handSelection !== normalized.handSelection
      if (!songChanged && !lastChanged) return
      if (songId) p.modeSelectionsBySongId[songId] = normalized
      p.lastModeSelection = normalized
      this.persist()
    },
    assignLegacyScoresToTrackSelection(songId: string, tracks: StoredTrackProperties[]) {
      const p = this.activeProfile
      const trackSelectionKey = trackSelectionKeyForTracks(tracks)
      let changed = false
      p.scoresByMode ??= {}
      for (const entries of Object.values(p.scoresByMode)) {
        for (const entry of entries ?? []) {
          if (entry.songId !== songId) continue
          if (normalizeTrackSelectionKey(entry.trackSelectionKey) !== LEGACY_TRACK_SELECTION_KEY) continue
          entry.trackSelectionKey = trackSelectionKey
          changed = true
        }
      }
      if (changed) {
        p.bestScoresBySongMode = rebuildBestScoresBySongMode(p.scoresByMode)
      }
      return changed
    },
    saveTrackSettings(songId: string, tracks: StoredTrackProperties[]) {
      const p = this.activeProfile
      const previousTrackSelectionKey = trackSelectionKeyForTracks(p.trackSettingsBySongId?.[songId]?.tracks)
      const nextTrackSelectionKey = trackSelectionKeyForTracks(tracks)
      this.assignLegacyScoresToTrackSelection(songId, p.trackSettingsBySongId?.[songId]?.tracks ?? tracks)
      p.trackSettingsBySongId ??= {}
      p.trackSettingsBySongId[songId] = { tracks, updatedAt: Date.now() }
      if (previousTrackSelectionKey !== nextTrackSelectionKey) {
        p.bestScoresBySongMode = rebuildBestScoresBySongMode(p.scoresByMode)
      }
      this.persist()
    },
    clearTrackSettings(songId: string) {
      const p = this.activeProfile
      if (p.trackSettingsBySongId && p.trackSettingsBySongId[songId]) {
        delete p.trackSettingsBySongId[songId]
        this.persist()
      }
    },
    getSongThemeAssignment(songId: string): StoredSongThemeAssignment | null {
      return this.activeProfile.songThemesBySongId?.[songId] ?? null
    },
    setSongThemeAssignment(songId: string, assignment: StoredSongThemeAssignment | null) {
      if (!songId) return
      const p = this.activeProfile
      p.songThemesBySongId ??= {}
      if (!assignment) {
        if (!p.songThemesBySongId[songId]) return
        delete p.songThemesBySongId[songId]
        this.persist()
        return
      }
      const themeId = typeof assignment.themeId === 'string' && assignment.themeId.trim()
        ? assignment.themeId.trim()
        : null
      const wallpaperOverride = assignment.wallpaperOverride
        ? normalizeWallpaperConfig(assignment.wallpaperOverride)
        : null
      const cleanWallpaper = wallpaperOverride && wallpaperOverride.kind !== 'none' ? wallpaperOverride : null
      const useSongTheme = typeof assignment.useSongTheme === 'boolean'
        ? assignment.useSongTheme
        : Boolean(themeId || cleanWallpaper)
      if (!useSongTheme && !themeId && !cleanWallpaper) {
        delete p.songThemesBySongId[songId]
      } else {
        p.songThemesBySongId[songId] = {
          useSongTheme,
          themeId,
          wallpaperOverride: cleanWallpaper,
          updatedAt: Date.now(),
        }
      }
      this.persist()
    },
    currentTrackSelectionKey(songId: string) {
      return trackSelectionKeyForTracks(this.trackSettingsFor(songId)?.tracks)
    },
    scoreEntriesFor(songId: string, mode: ModeScoreEntry['mode'], handSelection: ModeScoreEntry['handSelection'], trackSelectionKey?: string) {
      const exactTrackSelectionKey = normalizeTrackSelectionKey(trackSelectionKey ?? this.currentTrackSelectionKey(songId))
      const entries = this.activeProfile.scoresByMode[mode] ?? []
      return entries.filter(entry => isSameScoreBucket(entry, songId, { mode, handSelection, trackSelectionKey: exactTrackSelectionKey }))
    },
    recordScore(songId: string, stats: SongPlayStats) {
      this.recordScores(songId, [stats])
    },
    recordScores(songId: string, statsBatch: SongPlayStats[]) {
      const p = this.activeProfile
      p.recentSongIds = [songId, ...p.recentSongIds.filter(id => id !== songId)].slice(0, 8)
      p.bestScoresBySongMode ??= {}
      p.scoresByMode ??= {}
      const entries = statsBatch
        .filter(stats => stats.mode !== 'listen')
        .flatMap(stats => modeScoreEntriesFromStats(songId, stats))
      const primaryEntry = entries[0]

      for (const entry of entries) {
        const key = scoreBucketKey(songId, entry)
        const previousBest = p.bestScoresBySongMode[key]
        const list = p.scoresByMode[entry.mode] ?? []
        const nextList = [entry, ...list].slice(0, SCORE_HISTORY_LIMIT)
        p.scoresByMode[entry.mode] = nextList
        const achievementBreakdown = achievementFromHistory(nextList.filter(item => isSameScoreBucket(item, songId, entry)))
        const achievementEntry = achievementBreakdown
          ? { ...entry, score: achievementBreakdown.total, achievementBreakdown }
          : entry
        if (isBetterModeScore(achievementEntry, previousBest)) {
          p.bestScoresBySongMode[key] = achievementEntry
          const previousScore = previousBest?.score ?? 0
          if (achievementEntry.score > previousScore && (!primaryEntry || isSameScoreBucket(entry, songId, primaryEntry))) {
            this.lastAchievementCelebration = {
              songId,
              mode: achievementEntry.mode,
              handSelection: achievementEntry.handSelection,
              trackSelectionKey: achievementEntry.trackSelectionKey,
              from: previousScore,
              to: achievementEntry.score,
              playedAt: achievementEntry.playedAt,
            }
          }
        }
      }
      this.persist()
    },
    bestScoreFor(songId: string, mode: ModeScoreEntry['mode'], handSelection: ModeScoreEntry['handSelection'], trackSelectionKey?: string) {
      const exactTrackSelectionKey = normalizeTrackSelectionKey(trackSelectionKey ?? this.currentTrackSelectionKey(songId))
      return this.activeProfile.bestScoresBySongMode[scoreBucketKey(songId, { mode, handSelection, trackSelectionKey: exactTrackSelectionKey })]
    },
    consumeAchievementCelebration(songId: string, mode: ModeScoreEntry['mode'], handSelection: ModeScoreEntry['handSelection'], trackSelectionKey?: string) {
      const celebration = this.lastAchievementCelebration
      const expectedTrackSelectionKey = normalizeTrackSelectionKey(trackSelectionKey ?? this.currentTrackSelectionKey(songId))
      if (!celebration
        || celebration.songId !== songId
        || celebration.mode !== mode
        || celebration.handSelection !== handSelection
        || normalizeTrackSelectionKey(celebration.trackSelectionKey) !== expectedTrackSelectionKey
      ) return null
      this.lastAchievementCelebration = null
      return celebration
    },
    migrateSongIds(idMap: Map<string, string>) {
      let changed = false
      for (const p of [...this.profiles, ...this.archivedProfiles]) {
        const newRecent = p.recentSongIds.map(id => idMap.get(id) || id)
        const dedupedRecent = [...new Set(newRecent)]
        if (p.recentSongIds.join() !== dedupedRecent.join()) {
          p.recentSongIds = dedupedRecent
          changed = true
        }

        const migrateMap = (obj: Record<string, any> | undefined) => {
          if (!obj) return
          for (const [oldId, newId] of idMap.entries()) {
            if (obj[oldId] !== undefined) {
              obj[newId] = obj[oldId]
              delete obj[oldId]
              changed = true
            }
          }
        }
        migrateMap(p.loopRegionsBySongId)
        migrateMap(p.fingeringsBySongId)
        migrateMap(p.trackSettingsBySongId)
        migrateMap(p.userBookmarksBySongId)
        migrateMap(p.modeSelectionsBySongId)
        migrateMap(p.autoPedalsBySongId)
        migrateMap(p.songThemesBySongId)

        if (p.scoresByMode) {
          let scoresChanged = false
          for (const mode of Object.keys(p.scoresByMode)) {
            const list = p.scoresByMode[mode as keyof UserProfile['scoresByMode']]
            if (!list) continue
            for (const entry of list) {
              const newId = idMap.get(entry.songId)
              if (newId) {
                entry.songId = newId
                scoresChanged = true
              }
            }
          }
          if (scoresChanged) {
            p.bestScoresBySongMode = rebuildBestScoresBySongMode(p.scoresByMode)
            changed = true
          }
        }
      }
      if (changed) this.persist()
    },
    bookProgressFor(bookId: string): BookProgressState {
      return normalizeBookProgressState(this.activeProfile.bookProgressByBookId?.[bookId])
    },
    setBookActiveMode(bookId: string, mode: BookStudyMode) {
      if (!bookId) return
      const p = this.activeProfile
      p.bookProgressByBookId ??= {}
      const state = normalizeBookProgressState(p.bookProgressByBookId[bookId])
      if (state.activeMode === mode && p.bookProgressByBookId[bookId]) return
      state.activeMode = mode
      state.updatedAt = Date.now()
      p.bookProgressByBookId[bookId] = state
      this.persist()
    },
    setBookLastLesson(bookId: string, difficulty: BookDifficulty, lessonId: string) {
      if (!bookId || !lessonId) return
      const p = this.activeProfile
      p.bookProgressByBookId ??= {}
      const state = normalizeBookProgressState(p.bookProgressByBookId[bookId])
      if (state.byDifficulty[difficulty].lastLessonId === lessonId && p.bookProgressByBookId[bookId]) return
      const now = Date.now()
      state.byDifficulty[difficulty].lastLessonId = lessonId
      state.byDifficulty[difficulty].updatedAt = now
      state.updatedAt = now
      p.bookProgressByBookId[bookId] = state
      this.persist()
    },
    recordBookLessonAttempt(
      bookId: string,
      difficulty: BookDifficulty,
      lessonId: string,
      score10: number,
      handSelection: HandSelection,
      soloHand?: 'left' | 'right',
      separateHands = false,
    ): {
      passed: boolean
      newlyPassed: boolean
      bestScore: number
      previousBestScore: number
      previousByHand: { left: number; right: number; both: number }
      bestByHand: { left: number; right: number; both: number }
      previousHandScore: number
      nextHandScore: number
      scoreIncreased: boolean
    } {
      const now = Date.now()
      const p = this.activeProfile
      p.bookProgressByBookId ??= {}
      const state = normalizeBookProgressState(p.bookProgressByBookId[bookId])
      const diffState = state.byDifficulty[difficulty]
      const outcome = recordLessonScore(diffState.lessons[lessonId], handSelection, score10, now, soloHand, separateHands)
      diffState.lessons[lessonId] = outcome.entry
      diffState.lastLessonId = lessonId
      diffState.updatedAt = now
      state.updatedAt = now
      p.bookProgressByBookId[bookId] = state
      this.persist()
      return {
        passed: outcome.passed,
        newlyPassed: outcome.newlyPassed,
        bestScore: outcome.entry.bestScore,
        previousBestScore: outcome.previousBestScore,
        previousByHand: outcome.previousByHand,
        bestByHand: outcome.entry.bestByHand ?? { left: 0, right: 0, both: 0 },
        previousHandScore: outcome.previousHandScore,
        nextHandScore: outcome.nextHandScore,
        scoreIncreased: outcome.scoreIncreased,
      }
    },
    markBookTheoryCompleted(
      bookId: string,
      difficulty: BookDifficulty,
      lessonId: string,
    ): { newlyPassed: boolean } {
      const now = Date.now()
      const p = this.activeProfile
      p.bookProgressByBookId ??= {}
      const state = normalizeBookProgressState(p.bookProgressByBookId[bookId])
      const diffState = state.byDifficulty[difficulty]
      const prev = diffState.lessons[lessonId]
      const wasPassed = Boolean(prev?.passed)
      const newlyPassed = !wasPassed

      diffState.lessons[lessonId] = {
        bestScore: Math.max(prev?.bestScore ?? 0, 10),
        passed: true,
        attempts: Math.max(1, prev?.attempts ?? 0),
        lastScore: 10,
        lastPlayedAt: now,
        passedAt: wasPassed ? prev?.passedAt : now,
      }
      diffState.lastLessonId = lessonId
      diffState.updatedAt = now
      state.updatedAt = now
      p.bookProgressByBookId[bookId] = state
      this.persist()
      return { newlyPassed }
    },
    resetBookDifficultyProgress(bookId: string, difficulty: BookDifficulty) {
      const p = this.activeProfile
      if (!p.bookProgressByBookId?.[bookId]) return
      const state = normalizeBookProgressState(p.bookProgressByBookId[bookId])
      state.byDifficulty[difficulty] = createEmptyBookProgressState().byDifficulty[difficulty]
      state.updatedAt = Date.now()
      p.bookProgressByBookId[bookId] = state
      this.persist()
    },
  },
})
