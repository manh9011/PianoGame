import type {
  BookDifficulty,
  BookDifficultyProgress,
  BookLesson,
  BookLessonProgressEntry,
  BookHandScores,
  BookManifest,
  BookProgressState,
  BookStudyMode,
  EvaluatedBookLessonStatus,
} from '../../types/book'
import type { HandSelection, PlayMode } from '../game/playSession'
import { DEFAULT_SCORING_CONFIG } from '../game/scoring'
import type { SongPlayStats } from '../game/songStatistics'

export const BOOK_DIFFICULTIES: BookDifficulty[] = ['easy', 'medium', 'hard']
export const VALID_BOOK_STUDY_MODES: ReadonlySet<BookStudyMode> = new Set<BookStudyMode>([
  'easy',
  'medium',
  'hard',
  'free',
])
export const DEFAULT_BOOK_PASS_SCORE = 8

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

export function difficultyToPlayMode(difficulty: BookDifficulty): PlayMode {
  if (difficulty === 'easy') return 'noteMemory'
  if (difficulty === 'hard') return 'performance'
  return 'practice'
}

export function createEmptyDifficultyProgress(): BookDifficultyProgress {
  return {
    lessons: {},
    updatedAt: 0,
  }
}

export function createEmptyBookProgressState(): BookProgressState {
  return {
    activeMode: 'easy',
    byDifficulty: {
      easy: createEmptyDifficultyProgress(),
      medium: createEmptyDifficultyProgress(),
      hard: createEmptyDifficultyProgress(),
    },
    updatedAt: 0,
  }
}

function handScore(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 10 ? round1(value) : 0
}

export function allowedLessonHands(lesson: BookLesson): HandSelection[] {
  const hands: HandSelection[] = lesson.allowedHands?.length ? lesson.allowedHands : ['right', 'left', 'both']
  return lesson.alternateHandsOnRepeat ? hands.filter(hand => hand !== 'both') : hands
}

function handResults(scores: Partial<BookHandScores>, soloHand?: 'left' | 'right', separateHands = false) {
  const both = soloHand || separateHands ? 0 : handScore(scores.both)
  const left = soloHand === 'right' ? 0 : Math.max(both, handScore(scores.left))
  const right = soloHand === 'left' ? 0 : Math.max(both, handScore(scores.right))
  const bestScore = soloHand ? handScore(scores[soloHand]) : separateHands
    ? (Math.round(left * 10) + Math.round(right * 10)) / 20
    : (Math.round(left * 10) + Math.round(right * 10) + Math.round(both * 10)) / 30
  return { bestByHand: { left, right, both }, bestScore, passed: bestScore >= DEFAULT_BOOK_PASS_SCORE, soloHand }
}

export function soloLessonHand(lesson: BookLesson): 'left' | 'right' | undefined {
  const hand = lesson.allowedHands?.length === 1 ? lesson.allowedHands[0] : undefined
  return hand === 'left' || hand === 'right' ? hand : undefined
}

export function normalizeBookLessonProgressEntry(
  raw: Partial<BookLessonProgressEntry> | undefined,
): BookLessonProgressEntry | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const bestScore =
    typeof raw.bestScore === 'number' && Number.isFinite(raw.bestScore)
      ? clamp(round1(raw.bestScore), 0, 10)
      : 0
  const attempts =
    typeof raw.attempts === 'number' && Number.isFinite(raw.attempts) && raw.attempts >= 0
      ? Math.floor(raw.attempts)
      : 0
  const entry: BookLessonProgressEntry = {
    bestScore,
    passed: Boolean(raw.passed),
    attempts,
  }
  const soloHand = raw.soloHand === 'left' || raw.soloHand === 'right' ? raw.soloHand : undefined
  if (raw.bestByHand && typeof raw.bestByHand === 'object') Object.assign(entry, handResults(raw.bestByHand, soloHand))
  if (typeof raw.lastScore === 'number' && Number.isFinite(raw.lastScore)) {
    entry.lastScore = clamp(round1(raw.lastScore), 0, 10)
  }
  if (typeof raw.lastPlayedAt === 'number' && Number.isFinite(raw.lastPlayedAt)) {
    entry.lastPlayedAt = raw.lastPlayedAt
  }
  if (typeof raw.passedAt === 'number' && Number.isFinite(raw.passedAt)) {
    entry.passedAt = raw.passedAt
  }
  return entry
}

export function normalizeBookProgressState(
  raw: Partial<BookProgressState> | undefined,
): BookProgressState {
  const empty = createEmptyBookProgressState()
  if (!raw || typeof raw !== 'object') return empty
  const activeMode: BookStudyMode = VALID_BOOK_STUDY_MODES.has(raw.activeMode as BookStudyMode)
    ? (raw.activeMode as BookStudyMode)
    : 'easy'
  const byDifficulty = empty.byDifficulty
  const rawByDiff = raw.byDifficulty
  if (rawByDiff && typeof rawByDiff === 'object') {
    for (const diff of BOOK_DIFFICULTIES) {
      const diffRaw = rawByDiff[diff]
      if (!diffRaw || typeof diffRaw !== 'object') continue
      const lessons: Record<string, BookLessonProgressEntry> = {}
      if (diffRaw.lessons && typeof diffRaw.lessons === 'object') {
        for (const [lessonId, entryRaw] of Object.entries(diffRaw.lessons)) {
          const normalized = normalizeBookLessonProgressEntry(entryRaw)
          if (normalized) lessons[lessonId] = normalized
        }
      }
      byDifficulty[diff] = {
        lessons,
        lastLessonId: typeof diffRaw.lastLessonId === 'string' && diffRaw.lastLessonId ? diffRaw.lastLessonId : undefined,
        updatedAt: typeof diffRaw.updatedAt === 'number' && Number.isFinite(diffRaw.updatedAt) ? diffRaw.updatedAt : 0,
      }
    }
  }
  return {
    activeMode,
    byDifficulty,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  }
}

export function normalizeBookProgressByBookId(
  rawMap: Record<string, BookProgressState> | undefined,
): Record<string, BookProgressState> {
  if (!rawMap || typeof rawMap !== 'object') return {}
  const normalized: Record<string, BookProgressState> = {}
  for (const [bookId, state] of Object.entries(rawMap)) {
    if (!bookId || !state || typeof state !== 'object') continue
    normalized[bookId] = normalizeBookProgressState(state)
  }
  return normalized
}

export function recordLessonScore(
  previous: BookLessonProgressEntry | undefined,
  hand: HandSelection,
  score10: number,
  now: number,
  soloHand?: 'left' | 'right',
  separateHands = false,
): {
  entry: BookLessonProgressEntry
  passed: boolean
  newlyPassed: boolean
  previousBestScore: number
  previousByHand: BookHandScores
  previousHandScore: number
  nextHandScore: number
  scoreIncreased: boolean
} {
  const old = normalizeBookLessonProgressEntry(previous)
  const previousResult = old?.bestByHand
    ? handResults(old.bestByHand, soloHand, separateHands)
    : { bestByHand: { left: 0, right: 0, both: 0 }, bestScore: 0, passed: false, soloHand }
  const score = handScore(score10)
  const scores: BookHandScores = { left: 0, right: 0, both: 0, ...old?.bestByHand }
  if (!separateHands || hand !== 'both') scores[hand] = Math.max(scores[hand], score)
  const result = handResults(scores, soloHand, separateHands)
  const wasPassed = Boolean(old?.bestByHand && previousResult.passed)
  const previousHandScore = previousResult.bestByHand[hand]
  const nextHandScore = result.bestByHand[hand]
  const entry: BookLessonProgressEntry = {
    ...result,
    attempts: (old?.attempts ?? 0) + 1,
    lastScore: score,
    lastPlayedAt: now,
    passedAt: wasPassed ? old?.passedAt : result.passed ? now : undefined,
  }
  return {
    entry,
    passed: result.passed,
    newlyPassed: result.passed && !wasPassed,
    previousBestScore: previousResult.bestScore,
    previousByHand: previousResult.bestByHand,
    previousHandScore,
    nextHandScore,
    scoreIncreased: nextHandScore > previousHandScore,
  }
}

export function normalizeBookLessonScore(stats: SongPlayStats, difficulty: BookDifficulty): number {
  if (stats.failed || stats.progressRatio < 0.995) return 0

  if (difficulty === 'easy') {
    const possibleNotes = Math.max(stats.notesUserCouldHavePlayed, stats.notesUserActuallyPlayed)
    const totalNotes = stats.totalPlayableNotes > 0 ? stats.totalPlayableNotes : possibleNotes
    if (totalNotes <= 0) return 0
    const mistakes = stats.strayNotes + stats.wrongNotes + stats.missedNotes
    const notesRatio = clamp((stats.notesUserActuallyPlayed - mistakes) / totalNotes, 0, 1)
    const perfectHoldPoints = stats.notesUserActuallyPlayed * DEFAULT_SCORING_CONFIG.pointScale
    const holdRatio = perfectHoldPoints > 0 ? clamp(stats.rawPoints / perfectHoldPoints, 0, 1) : 1
    const raw = 8.5 * notesRatio + 1.5 * holdRatio * (notesRatio ** 2)
    return clamp(round1(raw), 0, 10)
  }

  const max = stats.achievementBreakdown?.max ?? 0
  if (max <= 0) return 0
  const total = stats.achievementBreakdown?.total ?? 0
  return clamp(round1((total / max) * 10), 0, 10)
}

export function getOrderedLessons(manifest: BookManifest): BookLesson[] {
  const chapterOrder = new Map<string, number>()
  const sortedChapters = [...manifest.chapters].sort((a, b) => a.order - b.order)
  for (const ch of sortedChapters) {
    chapterOrder.set(ch.id, ch.order)
  }

  return [...manifest.lessons].sort((a, b) => {
    const ca = chapterOrder.get(a.chapterId) ?? Number.MAX_SAFE_INTEGER
    const cb = chapterOrder.get(b.chapterId) ?? Number.MAX_SAFE_INTEGER
    if (ca !== cb) return ca - cb
    return a.order - b.order
  })
}

export function evaluateLessonStatuses(
  manifest: BookManifest,
  progress: BookProgressState | undefined,
  studyMode: BookStudyMode,
): Record<string, EvaluatedBookLessonStatus> {
  const ordered = getOrderedLessons(manifest)
  const result: Record<string, EvaluatedBookLessonStatus> = {}

  if (studyMode === 'free') {
    for (const lesson of ordered) {
      result[lesson.id] = {
        status: 'unlocked',
        bestScore: 0,
        attempts: 0,
        passScore: DEFAULT_BOOK_PASS_SCORE,
      }
    }
    return result
  }

  const diffLessons = progress?.byDifficulty?.[studyMode]?.lessons ?? {}
  let previousPassed = true

  for (const lesson of ordered) {
    const entry = diffLessons[lesson.id]
    const scores = lesson.musicXmlPath && entry?.bestByHand ? handResults(entry.bestByHand, soloLessonHand(lesson), Boolean(lesson.alternateHandsOnRepeat)) : undefined
    const passed = lesson.musicXmlPath ? Boolean(scores?.passed) : Boolean(entry?.passed)
    const status = !previousPassed ? 'locked' : passed ? 'passed' : 'unlocked'
    result[lesson.id] = {
      status,
      bestScore: lesson.musicXmlPath ? scores?.bestScore ?? 0 : entry?.bestScore ?? 0,
      bestByHand: scores?.bestByHand,
      attempts: entry?.attempts ?? 0,
      passScore: DEFAULT_BOOK_PASS_SCORE,
    }
    previousPassed = previousPassed && passed
  }

  return result
}

export function computeDifficultySummary(
  manifest: BookManifest,
  progress: BookProgressState | undefined,
  difficulty: BookDifficulty,
): { passedCount: number; totalCount: number; percent: number; nextLessonId: string | null } {
  const ordered = getOrderedLessons(manifest)
  const totalCount = ordered.length
  if (totalCount === 0) {
    return { passedCount: 0, totalCount: 0, percent: 0, nextLessonId: null }
  }

  const statuses = evaluateLessonStatuses(manifest, progress, difficulty)
  let passedCount = 0
  let firstUnlockedId: string | null = null

  for (const lesson of ordered) {
    const st = statuses[lesson.id]?.status
    if (st === 'passed') passedCount += 1
    else if (st === 'unlocked' && !firstUnlockedId) firstUnlockedId = lesson.id
  }

  const lastLessonId = progress?.byDifficulty?.[difficulty]?.lastLessonId
  const lastValid = lastLessonId && ordered.some(l => l.id === lastLessonId) ? lastLessonId : null
  const nextLessonId = firstUnlockedId ?? lastValid ?? ordered[0].id
  const percent = Math.round((passedCount / totalCount) * 100)

  return { passedCount, totalCount, percent, nextLessonId }
}

export function findNextUnlockedLessonId(
  manifest: BookManifest,
  progress: BookProgressState | undefined,
  studyMode: BookStudyMode,
  currentLessonId: string,
): string | null {
  const ordered = getOrderedLessons(manifest)
  const currentIndex = ordered.findIndex(l => l.id === currentLessonId)
  if (currentIndex < 0 || currentIndex >= ordered.length - 1) return null
  const next = ordered[currentIndex + 1]
  if (studyMode === 'free') return next.id
  const statuses = evaluateLessonStatuses(manifest, progress, studyMode)
  return statuses[next.id]?.status !== 'locked' ? next.id : null
}

export function findAdjacentLessonIds(
  manifest: BookManifest,
  currentLessonId: string,
): { prevLessonId: string | null; nextLessonId: string | null } {
  const ordered = getOrderedLessons(manifest)
  const index = ordered.findIndex(l => l.id === currentLessonId)
  if (index < 0) return { prevLessonId: null, nextLessonId: null }
  return {
    prevLessonId: index > 0 ? ordered[index - 1].id : null,
    nextLessonId: index < ordered.length - 1 ? ordered[index + 1].id : null,
  }
}
