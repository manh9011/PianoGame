import { defineStore } from 'pinia'
import type { BookCatalogEntry, BookDifficulty, BookHandScores, BookLesson, BookLocaleBundle, BookManifest, BookStudyMode } from '../types/book'
import type { SongMetadata } from '../types/song'
import type { HandSelection, PlayMode, PlaySession } from '../modules/game/playSession'
import type { SongPlayStats } from '../modules/game/songStatistics'
import { BOOK_CATALOG } from '../modules/books/bookCatalog'
import { loadBookLessonMusicXml, loadBookManifest } from '../modules/books/bookLoader'
import { applyBookLessonSessionConfig, buildBookLessonSong } from '../modules/books/bookLessonPlayer'
import { applyBookLocalization, applyCatalogLocalization, loadBookLocaleBundle, localizeBookScore } from '../modules/books/bookI18n'
import {
  soloLessonHand,
  difficultyToPlayMode,
  findNextUnlockedLessonId,
  normalizeBookLessonScore,
} from '../modules/books/bookProgress'
import { useProfileStore } from './profileStore'

export interface ActiveBookPlayContext {
  bookId: string
  lessonId: string
  lessonTitle: string
  studyMode: BookStudyMode
  handSelection: HandSelection
  isListenOnly: boolean
  song: SongMetadata
  musicXml: string
  lesson: BookLesson
  expectedHash: string
}

export interface BookAttemptResult {
  bookId: string
  lessonId: string
  studyMode: BookStudyMode
  handSelection: HandSelection
  score10: number
  passed: boolean
  newlyPassed: boolean
  unlockedNextLessonId: string | null
  accuracy: number
  grade: string
  failed: boolean
  timestamp: number
}

export interface BookScoreCelebration {
  bookId: string
  lessonId: string
  studyMode: BookDifficulty
  handSelection: HandSelection
  from: number
  to: number
  previousBestScore: number
  nextBestScore: number
  previousByHand: BookHandScores
  nextByHand: BookHandScores
  playedAt: number
}

export const useBookStore = defineStore('books', {
  state: () => ({
    catalog: BOOK_CATALOG as BookCatalogEntry[],
    manifests: {} as Record<string, BookManifest>,
    localeBundles: {} as Record<string, BookLocaleBundle | null>,
    loadingManifest: false,
    manifestError: null as string | null,
    activePlayContext: null as ActiveBookPlayContext | null,
    lastAttemptResult: null as BookAttemptResult | null,
    pendingScoreCelebration: null as BookScoreCelebration | null,
  }),
  getters: {
    manifestFor: state => (bookId: string): BookManifest | undefined => state.manifests[bookId],
    localizedManifestFor: state => (bookId: string, locale: string): BookManifest | undefined => {
      const base = state.manifests[bookId]
      if (!base) return undefined
      const bundle = state.localeBundles[`${bookId}::${locale}`]
      return applyBookLocalization(base, bundle)
    },
    localizedCatalogEntryFor: state => (entry: BookCatalogEntry, locale: string): BookCatalogEntry => {
      const bundle = state.localeBundles[`${entry.id}::${locale}`]
      return applyCatalogLocalization(entry, bundle)
    },
  },
  actions: {
    async ensureBookLocale(bookId: string, locale: string): Promise<BookLocaleBundle | null> {
      const key = `${bookId}::${locale}`
      if (key in this.localeBundles) return this.localeBundles[key]
      const bundle = await loadBookLocaleBundle(bookId, locale)
      if (bundle) this.localeBundles[key] = bundle
      return bundle
    },
    async ensureManifest(bookId: string): Promise<BookManifest> {
      const existing = this.manifests[bookId]
      if (existing) return existing
      this.loadingManifest = true
      this.manifestError = null
      try {
        const manifest = await loadBookManifest(bookId)
        this.manifests[bookId] = manifest
        return manifest
      } catch (error) {
        this.manifestError = error instanceof Error ? error.message : String(error)
        throw error
      } finally {
        this.loadingManifest = false
      }
    },
    async prepareLessonPlayback(params: {
      bookId: string
      lesson: BookLesson
      studyMode: BookStudyMode
      handSelection: HandSelection
      listenOnly?: boolean
      freePlayMode?: PlayMode
    }): Promise<{ hash: string; modeId: string }> {
      if (!params.lesson.musicXmlPath) {
        throw new Error('Lesson does not have a MusicXML score')
      }
      const musicXml = localizeBookScore(
        await loadBookLessonMusicXml(params.bookId, params.lesson.musicXmlPath),
        params.lesson,
      )
      const playbackXml = params.lesson.playbackMusicXmlPath
        ? await loadBookLessonMusicXml(params.bookId, params.lesson.playbackMusicXmlPath)
        : undefined
      const midiBuffer = playbackXml
        ? await (await import('../modules/musicxml/musicXmlPlaybackCache')).createMidiCacheFromMusicXml(playbackXml)
        : undefined
      const song = await buildBookLessonSong(params.bookId, params.lesson, musicXml, midiBuffer)
      const hash = song.playbackHash ?? song.hash ?? ''
      const isListenOnly = Boolean(params.listenOnly)
      const playMode: PlayMode = isListenOnly
        ? 'listen'
        : params.studyMode === 'free'
          ? (params.freePlayMode ?? 'practice')
          : difficultyToPlayMode(params.studyMode)
      const effectiveHand: HandSelection = isListenOnly ? 'both' : params.handSelection
      const modeId = isListenOnly ? 'listen' : `${playMode}-${effectiveHand}`

      this.activePlayContext = {
        bookId: params.bookId,
        lessonId: params.lesson.id,
        lessonTitle: params.lesson.title,
        studyMode: params.studyMode,
        handSelection: effectiveHand,
        isListenOnly,
        song,
        musicXml: playbackXml && !params.lesson.alternateHandsOnRepeat ? playbackXml : musicXml,
        lesson: params.lesson,
        expectedHash: hash,
      }

      if (params.studyMode !== 'free') {
        useProfileStore().setBookLastLesson(params.bookId, params.studyMode, params.lesson.id)
      }

      return { hash, modeId }
    },
    applyActiveLessonConfig(session: PlaySession) {
      const ctx = this.activePlayContext
      if (!ctx) return
      applyBookLessonSessionConfig(session, ctx.lesson, ctx.musicXml)
    },
    recordCompletedPlayStats(stats: SongPlayStats): string | null {
      const ctx = this.activePlayContext
      if (!ctx) return null
      const returnPath = `/books/${ctx.bookId}/${ctx.lessonId}`

      // Free mode and Listen mode never record scores or affect unlocks.
      if (ctx.isListenOnly || ctx.studyMode === 'free' || stats.mode === 'listen') {
        this.lastAttemptResult = null
        this.pendingScoreCelebration = null
        return returnPath
      }

      const manifest = this.manifests[ctx.bookId]
      const score10 = normalizeBookLessonScore(stats, ctx.studyMode)
      const profiles = useProfileStore()
      const outcome = profiles.recordBookLessonAttempt(
        ctx.bookId,
        ctx.studyMode,
        ctx.lessonId,
        score10,
        stats.handSelection,
        soloLessonHand(ctx.lesson),
        Boolean(ctx.lesson.alternateHandsOnRepeat),
      )
      const nextProgress = profiles.bookProgressFor(ctx.bookId)
      const unlockedNextLessonId = manifest
        ? findNextUnlockedLessonId(manifest, nextProgress, ctx.studyMode, ctx.lessonId)
        : null
      const playedAt = Date.now()

      this.pendingScoreCelebration = outcome.scoreIncreased
        ? {
            bookId: ctx.bookId,
            lessonId: ctx.lessonId,
            studyMode: ctx.studyMode,
            handSelection: stats.handSelection,
            from: outcome.previousHandScore,
            to: outcome.nextHandScore,
            previousBestScore: outcome.previousBestScore,
            nextBestScore: outcome.bestScore,
            previousByHand: outcome.previousByHand,
            nextByHand: outcome.bestByHand,
            playedAt,
          }
        : null

      this.lastAttemptResult = {
        bookId: ctx.bookId,
        lessonId: ctx.lessonId,
        studyMode: ctx.studyMode,
        handSelection: stats.handSelection,
        score10,
        passed: outcome.passed,
        newlyPassed: outcome.newlyPassed,
        unlockedNextLessonId,
        accuracy: stats.accuracy,
        grade: stats.grade,
        failed: stats.failed,
        timestamp: playedAt,
      }
      return returnPath
    },
    consumeScoreCelebration(bookId: string, studyMode: BookStudyMode, lessonId: string): BookScoreCelebration | null {
      const pending = this.pendingScoreCelebration
      if (!pending || studyMode === 'free') return null
      if (pending.bookId !== bookId || pending.studyMode !== studyMode || pending.lessonId !== lessonId) {
        return null
      }
      this.pendingScoreCelebration = null
      return pending
    },
    clearPlayContext() {
      this.activePlayContext = null
    },
    clearLastAttemptResult() {
      this.lastAttemptResult = null
      this.pendingScoreCelebration = null
    },
  },
})
