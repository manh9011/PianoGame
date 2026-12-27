import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  computeDifficultySummary,
  createEmptyBookProgressState,
  difficultyToPlayMode,
  evaluateLessonStatuses,
  normalizeBookLessonScore,
  recordLessonScore,
  normalizeBookLessonProgressEntry,
  normalizeBookProgressState,
} from '../src/modules/books/bookProgress'
import {
  applyBookLessonSessionConfig,
  computeDeterministicBookLessonHash,
  extractMusicXmlFingerings,
} from '../src/modules/books/bookLessonPlayer'
import { createPlaySession } from '../src/modules/game/playSession'
import { createDefaultTrackProperties } from '../src/modules/game/trackProperties'
import type { SongPlayStats } from '../src/modules/game/songStatistics'
import type { BookManifest } from '../src/types/book'

const ROOT = path.resolve(import.meta.dirname, '..')
const MANIFEST_PATH = path.join(ROOT, 'public/books/methode-rose/manifest.json')
function compareStructure(source: any, target: any, locale: string, at = 'root') {
  assert.equal(typeof target, typeof source, `${locale}: ${at} type`)
  if (Array.isArray(source)) {
    assert.ok(Array.isArray(target), `${locale}: ${at} must remain array`)
    assert.equal(target.length, source.length, `${locale}: ${at} length`)
    source.forEach((value, i) => compareStructure(value, target[i], locale, `${at}[${i}]`))
  } else if (source && typeof source === 'object') {
    assert.ok(target && typeof target === 'object' && !Array.isArray(target), `${locale}: ${at} must remain object`)
    const sourceKeys = Object.keys(source).sort()
    const targetKeys = Object.keys(target).sort()
    assert.deepEqual(targetKeys, sourceKeys, `${locale}: ${at} keys`)
    for (const key of Object.keys(source)) compareStructure(source[key], target[key], locale, `${at}.${key}`)
  } else if (typeof source === 'string' && source.length) {
    assert.ok(target.trim().length, `${locale}: ${at} unexpectedly empty`)
    assert.ok(!target.includes('||'), `${locale}: joined translation at ${at}`)
    if (['kind', 'tone', 'diagramId', 'level'].some(k => at.endsWith(`.${k}`)) || at.endsWith('.ordered')) assert.equal(target, source, `${locale}: structural value ${at}`)
  } else if (source !== null) assert.equal(target, source, `${locale}: invariant value ${at}`)
}
const LOCALES_DIR = path.join(ROOT, 'src/i18n/locales')
const LOCALES = fs.readdirSync(LOCALES_DIR).filter(f => f.endsWith('.ts')).map(f => path.basename(f, '.ts'))
const loadBookBundle = (locale: string) => JSON.parse(fs.readFileSync(path.join(ROOT, 'books-i18n/methode-rose', `${locale}.json`), 'utf8')) as import('../src/types/book').BookLocaleBundle

function makeStats(overrides: Partial<SongPlayStats> = {}): SongPlayStats {
  return {
    score: 0,
    rawPoints: 1600,
    combo: 16,
    longestCombo: 16,
    notesUserCouldHavePlayed: 16,
    notesUserActuallyPlayed: 16,
    speedIntegral: 1600,
    strayNotes: 0,
    missedNotes: 0,
    wrongNotes: 0,
    noteOutcomes: {},
    errorEvents: [],
    activeHolds: {},
    playedSegments: [],
    speedTracking: { playedSongUs: 10_000_000, playedRealUs: 10_000_000, segments: [] },
    judgementCounts: { barely: 0, ok: 0, good: 0, great: 0, perfect: 16 },
    feedback: null,
    averageSpeed: 100,
    grade: 'S',
    accuracy: 100,
    perfect: true,
    mode: 'practice',
    handSelection: 'right',
    trackSelectionKey: 'default',
    failed: false,
    playedAt: Date.now(),
    gameplayPoints: 1600,
    achievementBreakdown: {
      notes: 4,
      notesMax: 4,
      hold: 2,
      holdMax: 2,
      speed: 4,
      speedMax: 4,
      total: 10,
      max: 10,
    },
    ratingScore: 10,
    ratingMax: 10,
    progressRatio: 1,
    notesHit: 16,
    totalPlayableNotes: 16,
    errors: 0,
    timeSpentUs: 10_000_000,
    ...overrides,
  }
}

function loadManifest(): BookManifest {
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as BookManifest
}

test('difficultyToPlayMode maps easy/medium/hard to expected PlayMode', () => {
  assert.equal(difficultyToPlayMode('easy'), 'noteMemory')
  assert.equal(difficultyToPlayMode('medium'), 'practice')
  assert.equal(difficultyToPlayMode('hard'), 'performance')
})

test('normalizeBookLessonScore normalizes single-hand (10) and both-hands (15) to 0..10', () => {
  // Single-hand medium/hard
  assert.equal(
    normalizeBookLessonScore(
      makeStats({ achievementBreakdown: { notes: 3.2, notesMax: 4, hold: 1.6, holdMax: 2, speed: 3.2, speedMax: 4, total: 8.0, max: 10 } }),
      'medium',
    ),
    8.0,
  )
  // Both-hands hard (12 / 15 = 8.0 / 10)
  assert.equal(
    normalizeBookLessonScore(
      makeStats({
        handSelection: 'both',
        achievementBreakdown: { notes: 4.8, notesMax: 6, hold: 2.4, holdMax: 3, speed: 4.8, speedMax: 6, total: 12.0, max: 15 },
      }),
      'hard',
    ),
    8.0,
  )
  // Failed or incomplete always returns 0
  assert.equal(normalizeBookLessonScore(makeStats({ failed: true }), 'hard'), 0)
  assert.equal(normalizeBookLessonScore(makeStats({ progressRatio: 0.7 }), 'medium'), 0)
})

test('normalizeBookLessonScore for easy mode ignores slow wait pauses but penalizes mistakes', () => {
  // Clean playthrough with very slow averageSpeed (25%) due to pauses retains a high individual score
  const slowClean = makeStats({
    mode: 'noteMemory',
    averageSpeed: 25,
    rawPoints: 1200, // 75% hold ratio
    totalPlayableNotes: 16,
    notesUserActuallyPlayed: 16,
    strayNotes: 0,
    wrongNotes: 0,
    missedNotes: 0,
  })
  const slowCleanScore = normalizeBookLessonScore(slowClean, 'easy')
  assert.ok(slowCleanScore >= 8.0, `Expected slow clean easy score >= 8.0, got ${slowCleanScore}`)

  // Multiple mistakes drop below 8.0
  const sloppy = makeStats({
    mode: 'noteMemory',
    averageSpeed: 100,
    rawPoints: 1300,
    totalPlayableNotes: 16,
    notesUserActuallyPlayed: 16,
    wrongNotes: 3,
  })
  const sloppyScore = normalizeBookLessonScore(sloppy, 'easy')
  assert.ok(sloppyScore < 8.0, `Expected sloppy easy score < 8.0, got ${sloppyScore}`)
})

test('lesson records keep left, right and both-hand bests separate and average all three', () => {
  let entry = recordLessonScore(undefined, 'left', 9, 1).entry
  assert.deepEqual(entry.bestByHand, { left: 9, right: 0, both: 0 })
  assert.equal(entry.bestScore, 3)
  assert.equal(entry.passed, false)
  entry = recordLessonScore(entry, 'right', 6, 2).entry
  assert.deepEqual(entry.bestByHand, { left: 9, right: 6, both: 0 })
  assert.equal(entry.bestScore, 5)
  let result = recordLessonScore(entry, 'both', 8, 3)
  entry = result.entry
  assert.deepEqual(entry.bestByHand, { left: 9, right: 8, both: 8 })
  assert.equal(entry.bestScore, 25 / 3)
  assert.equal(result.passed, true)
  assert.equal(result.entry.passed, true)
  result = recordLessonScore(entry, 'both', 7, 4)
  assert.equal(result.entry.bestScore, 25 / 3)
  result = recordLessonScore(entry, 'left', 10, 5)
  assert.deepEqual(result.entry.bestByHand, { left: 10, right: 8, both: 8 })
  assert.equal(result.entry.bestScore, 26 / 3)
})

test('lesson passes at average 8/10 across hands; best hand records stay monotonic', () => {
  let result = recordLessonScore(undefined, 'both', 7, 1)
  assert.equal(result.passed, false)
  result = recordLessonScore(result.entry, 'left', 9, 2)
  assert.equal(result.passed, false)
  result = recordLessonScore(result.entry, 'right', 8, 3)
  assert.equal(result.passed, true)
  assert.equal(result.newlyPassed, true)
  assert.equal(result.entry.bestScore, 8)
  assert.deepEqual(result.entry.bestByHand, { left: 9, right: 8, both: 7 })
  assert.equal(result.entry.passedAt, 3)

  const exact = recordLessonScore(undefined, 'both', 8, 4)
  assert.equal(exact.passed, true)
  assert.deepEqual(exact.entry.bestByHand, { left: 8, right: 8, both: 8 })
  const threshold = normalizeBookLessonProgressEntry({ bestScore: 0, passed: false, attempts: 1, bestByHand: { left: 10, right: 10, both: 4 } })!
  assert.equal(threshold.bestScore, 8)
  assert.equal(threshold.passed, true)
  const roundedBelow = normalizeBookLessonProgressEntry({ bestScore: 0, passed: true, attempts: 1, bestByHand: { left: 10, right: 10, both: 3.9 } })!
  assert.equal(roundedBelow.bestScore, 239 / 30)
  assert.equal(roundedBelow.passed, false)

  const retry = recordLessonScore(result.entry, 'both', 5, 5)
  assert.equal(retry.passed, true)
  assert.equal(retry.entry.lastScore, 5)
  assert.equal(retry.newlyPassed, false)
  assert.equal(retry.entry.passed, true)
  assert.equal(retry.entry.passedAt, 3)
  assert.equal(retry.entry.bestScore, 8)
})

test('legacy scores never guess hand records and normalized hand scores survive serialization', () => {
  const legacy = normalizeBookLessonProgressEntry({ bestScore: 10, passed: true, attempts: 8, lastScore: 9 })!
  assert.equal(legacy.bestByHand, undefined)
  assert.equal(legacy.passed, true)
  const unscored = recordLessonScore(legacy, 'left', 7, 10).entry
  assert.deepEqual(unscored.bestByHand, { left: 7, right: 0, both: 0 })
  assert.equal(unscored.passed, false)
  assert.equal(unscored.attempts, 9)
  const restored = normalizeBookLessonProgressEntry(JSON.parse(JSON.stringify(recordLessonScore(unscored, 'both', 8, 11).entry)))!
  assert.deepEqual(restored.bestByHand, { left: 8, right: 8, both: 8 })
  assert.equal(restored.bestScore, 8)
  const fractional = normalizeBookLessonProgressEntry({ ...recordLessonScore(undefined, 'left', 9, 1).entry, bestByHand: { left: 9, right: 8, both: 8 } })!
  assert.equal(fractional.bestScore, 25 / 3)
  assert.equal(normalizeBookLessonProgressEntry({ bestByHand: { left: Infinity, right: NaN, both: Infinity }, bestScore: 10, passed: true, attempts: 1 })?.passed, false)
})

test('lesson unlocks require average 8/10 across all prior lessons per difficulty', () => {
  const manifest = loadManifest(), progress = createEmptyBookProgressState()
  const initial = evaluateLessonStatuses(manifest, progress, 'easy')
  assert.equal(initial['intro-history'].status, 'unlocked')
  assert.equal(initial['intro-history'].passScore, 8)
  assert.equal(initial['l1-posture-treble'].status, 'locked')
  const unlockedTheory = manifest.lessons.find(x => x.id === 'l1-posture-treble')!
  progress.byDifficulty.easy.lessons['intro-history'] = { bestScore: 10, passed: true, attempts: 1 }
  const theoryStatus = evaluateLessonStatuses(manifest, progress, 'easy')
  assert.equal(theoryStatus[unlockedTheory.id].status, 'unlocked')
  progress.byDifficulty.easy.lessons[unlockedTheory.id] = { bestScore: 10, passed: true, attempts: 1 }
  const practice = 'l1-5finger-1'
  progress.byDifficulty.easy.lessons[practice] = { bestScore: 10, passed: true, attempts: 2 }
  assert.equal(evaluateLessonStatuses(manifest, progress, 'easy')[practice].status, 'unlocked')
  const legacyNext = 'l1-5finger-2'
  progress.byDifficulty.easy.lessons[legacyNext] = { bestScore: 10, passed: true, attempts: 1 }
  assert.equal(evaluateLessonStatuses(manifest, progress, 'easy')[legacyNext].status, 'locked')
  const failed = recordLessonScore(undefined, 'both', 7.9, 1).entry
  progress.byDifficulty.easy.lessons[practice] = failed
  assert.equal(evaluateLessonStatuses(manifest, progress, 'easy')['l1-5finger-2'].status, 'locked')
  const leftImprovement = recordLessonScore(failed, 'left', 8.2, 2)
  assert.equal(leftImprovement.passed, true)
  progress.byDifficulty.easy.lessons[practice] = { ...leftImprovement.entry, passed: false, bestScore: 0 }
  const averagePass = evaluateLessonStatuses(manifest, progress, 'easy')
  assert.equal(averagePass[practice].bestScore, (82 + 79 + 79) / 30)
  assert.equal(averagePass[practice].status, 'passed')
  assert.equal(averagePass['l1-5finger-2'].status, 'unlocked')
  progress.byDifficulty.medium.lessons[practice] = recordLessonScore(undefined, 'both', 10, 2).entry
  assert.equal(evaluateLessonStatuses(manifest, progress, 'medium')[practice].status, 'locked')
  assert.equal(evaluateLessonStatuses(manifest, progress, 'medium')[legacyNext].status, 'locked')
  progress.byDifficulty.easy.lessons[practice] = recordLessonScore(failed, 'both', 10, 3).entry
  const afterPass = evaluateLessonStatuses(manifest, progress, 'easy')
  assert.equal(afterPass[practice].status, 'passed')
  assert.equal(afterPass[legacyNext].status, 'unlocked')
  const summary = computeDifficultySummary(manifest, progress, 'easy')
  assert.equal(summary.passedCount, 3)
  assert.equal(summary.nextLessonId, legacyNext)
  assert.equal(evaluateLessonStatuses(manifest, progress, 'hard')[practice].status, 'locked')
  assert.equal(normalizeBookProgressState({ activeMode: 'invalid' as never }).activeMode, 'easy')
  const free = evaluateLessonStatuses(manifest, progress, 'free')
  for (const lesson of manifest.lessons) {
    assert.equal(free[lesson.id].status, 'unlocked')
    assert.equal(free[lesson.id].bestScore, 0)
  }
})

test('extractMusicXmlFingerings and applyBookLessonSessionConfig configure duets and textbook fingerings', () => {
  const manifest = loadManifest()
  const duetLesson = manifest.lessons.find(l => l.id === 'l1-duet-les-petits-amis')!
  assert.ok(duetLesson?.musicXmlPath)
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose', duetLesson.musicXmlPath), 'utf8')

  const fingerings = extractMusicXmlFingerings(xml)
  assert.ok(fingerings.length > 0, 'Expected textbook fingerings in Les petits amis')
  assert.ok(fingerings.some(f => f.partIndex === 0 && f.pitch === 72 && f.finger === 1))

  const notes = [
    { id: 'r1', noteId: 72, start: 0, end: 500_000, velocity: 80, trackId: 0, hand: 'right' as const },
    { id: 'l1', noteId: 48, start: 0, end: 500_000, velocity: 80, trackId: 1, hand: 'left' as const },
    { id: 'b1', noteId: 60, start: 0, end: 500_000, velocity: 70, trackId: 2, hand: 'right' as const },
    { id: 'b2', noteId: 48, start: 0, end: 2_000_000, velocity: 70, trackId: 3, hand: 'left' as const },
  ]
  const tracks = createDefaultTrackProperties([0, 1, 2, 3])
  const session = createPlaySession(notes, [], tracks, {
    mode: 'practice',
    handSelection: 'both',
    speed: 100,
    leadInDuration: 3,
    zoomPercent: 100,
    octaveShift: 0,
  })

  applyBookLessonSessionConfig(session, duetLesson, xml)

  assert.equal(session.tracks[0].role, 'right')
  assert.equal(session.tracks[1].role, 'left')
  assert.equal(session.tracks[2].role, 'background')
  assert.equal(session.tracks[3].role, 'background')
  assert.equal(session.tracks[2].mode, 'playedAutomatically')
  assert.equal(session.tracks[3].mode, 'playedAutomatically')

  const rhNote = session.notes.find(n => n.id === 'r1')!
  const lhNote = session.notes.find(n => n.id === 'l1')!
  const bgNote1 = session.notes.find(n => n.id === 'b1')!
  const bgNote2 = session.notes.find(n => n.id === 'b2')!
  assert.equal(rhNote.finger, 1)
  assert.equal(lhNote.finger, 5)
  assert.equal(bgNote1.hand, 'unknown')
  assert.equal(bgNote1.finger, null)
  assert.equal(bgNote2.hand, 'unknown')
  assert.equal(bgNote2.finger, null)

  assert.equal(computeDeterministicBookLessonHash('methode-rose', 'l1-5finger-1'), 'book-methode-rose-l1-5finger-1')
})

test('Méthode Rose full manifest and all 257 MusicXML files have valid measure durations, coverage, and fingerings', () => {
  const manifest = loadManifest()
  assert.equal(manifest.id, 'methode-rose')
  assert.equal(manifest.chapters.length, 15, `Expected 15 chapters, got ${manifest.chapters.length}`)
  assert.ok(manifest.lessons.length >= 280, `Expected >= 280 lessons, got ${manifest.lessons.length}`)

  // Every chapter lesson exists and unique IDs
  const seenIds = new Set<string>()
  for (const lesson of manifest.lessons) {
    assert.ok(!seenIds.has(lesson.id), `Duplicate lesson ID: ${lesson.id}`)
    seenIds.add(lesson.id)
  }
  for (const chapter of manifest.chapters) {
    for (const lessonId of chapter.lessonIds) {
      assert.ok(seenIds.has(lessonId), `Missing lesson ${lessonId} in chapter ${chapter.id}`)
    }
  }

  // Pages 11..65 fully covered (p.6-9 skipped, p.10 blank)
  const coveredPages = new Set<number>()
  for (const lesson of manifest.lessons) {
    const ref = lesson.pageRef ?? ''
    const rangeM = /(\d+)\s*[–-]\s*(\d+)/.exec(ref)
    if (rangeM) {
      const a = Number(rangeM[1])
      const b = Number(rangeM[2])
      if (a <= b && b <= a + 10) {
        for (let p = a; p <= b; p++) coveredPages.add(p)
        continue
      }
    }
    const singleM = /(\d+)/.exec(ref)
    if (singleM) coveredPages.add(Number(singleM[1]))
  }
  for (let p = 11; p <= 65; p++) {
    assert.ok(coveredPages.has(p), `Missing coverage for PDF page ${p}`)
  }

  // All 3 duets map teacher tracks to background
  for (const duetId of ['l1-duet-les-petits-amis', 'l1-duet-la-valse-rose', 'l1-p16-duet-ronde-enfantine']) {
    const duet = manifest.lessons.find(l => l.id === duetId)
    assert.ok(duet, `Missing duet lesson ${duetId}`)
    assert.equal(duet.type, 'duet')
    assert.ok(duet.trackRoles?.some(tr => tr.role === 'background'), `${duetId} missing background teacher track`)
  }

  // All 29 scales present (5 contrary + 12 major + 12 minor)
  const scaleLessons = manifest.lessons.filter(l => l.type === 'scale')
  assert.equal(scaleLessons.length, 29, `Expected 29 scales, got ${scaleLessons.length}`)

  // Validate all MusicXML files
  let scoreCount = 0
  for (const lesson of manifest.lessons) {
    if (!lesson.musicXmlPath) continue
    scoreCount += 1
    const filePath = path.join(ROOT, 'public/books/methode-rose', lesson.musicXmlPath)
    assert.ok(fs.existsSync(filePath), `Missing MusicXML file: ${filePath}`)
    const xml = fs.readFileSync(filePath, 'utf8')
    assert.ok(xml.includes('<score-partwise'), `${lesson.id}: missing <score-partwise>`)

    // Validate measure duration sums per voice against time signature (allowing pickup implicit="yes" / complementary final bar)
    const partRegex = /<part\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/part>/gi
    let partMatch: RegExpExecArray | null
    while ((partMatch = partRegex.exec(xml)) !== null) {
      const partId = partMatch[1]
      const partBody = partMatch[2]
      let divisions = 1
      let beats = 4
      let beatType = 4
      let pickupDur: number | null = null

      const measures = [...partBody.matchAll(/<measure\b([^>]*)>([\s\S]*?)<\/measure>/gi)]
      for (let mi = 0; mi < measures.length; mi++) {
        const mAttrs = measures[mi][1]
        const mBody = measures[mi][2]
        const mNum = /number="(\d+)"/.exec(mAttrs)?.[1] ?? String(mi + 1)
        const isImplicit = /implicit="yes"/i.test(mAttrs)
        const divM = /<divisions>(\d+)<\/divisions>/.exec(mBody)
        if (divM) divisions = Number(divM[1])
        const timeM = /<beats>(\d+)<\/beats>\s*<beat-type>(\d+)<\/beat-type>/.exec(mBody)
        if (timeM) {
          beats = Number(timeM[1])
          beatType = Number(timeM[2])
        }
        const expected = (divisions * beats * 4) / beatType

        const voiceSums = new Map<string, number>()
        const noteRegex = /<note\b[^>]*>([\s\S]*?)<\/note>/gi
        let nMatch: RegExpExecArray | null
        while ((nMatch = noteRegex.exec(mBody)) !== null) {
          const nBody = nMatch[1]
          if (/<chord\b/i.test(nBody)) continue
          const durM = /<duration>(\d+)<\/duration>/.exec(nBody)
          assert.ok(durM, `${lesson.id} ${partId} M${mNum}: note missing duration`)
          const voiceM = /<voice>(\d+)<\/voice>/.exec(nBody)
          const voice = voiceM ? voiceM[1] : '1'
          voiceSums.set(voice, (voiceSums.get(voice) ?? 0) + Number(durM[1]))
        }
        for (const [voice, total] of voiceSums.entries()) {
          const nextMeasureAttrs = measures[mi + 1]?.[1] ?? ''
          const nextIsImplicit = /implicit="yes"/i.test(nextMeasureAttrs)
          if (isImplicit) {
            assert.ok(total > 0 && total <= expected, `${lesson.id} ${partId} M${mNum} (implicit) voice ${voice}: invalid duration ${total} (expected <= ${expected})`)
            if (mi === 0) pickupDur = total
          } else if (nextIsImplicit && total > 0 && total < expected) {
            // Complementary section ending bar before a mid-piece pickup (e.g. FIN 3 beats + 1-beat anacrusis)
            assert.ok(total < expected)
          } else if (mi === measures.length - 1 && pickupDur !== null) {
            assert.ok(
              total === expected || total === expected - pickupDur,
              `${lesson.id} ${partId} M${mNum} (final) voice ${voice}: duration ${total} !== ${expected} or ${expected - pickupDur}`,
            )
          } else {
            assert.equal(total, expected, `${lesson.id} ${partId} M${mNum} voice ${voice}: duration ${total} !== ${expected}`)
          }
        }
      }
    }

    // Playable lessons must carry textbook fingerings
    const fingerings = extractMusicXmlFingerings(xml)
    assert.ok(fingerings.length > 0, `${lesson.id}: expected at least 1 textbook <fingering>`)
  }
  assert.equal(scoreCount, 257, `Expected 257 scores, got ${scoreCount}`)
})

test('all 19 UI locales match every English key, including book labels', async () => {
  const { messages } = await import('../src/i18n/index')
  function keys(value: unknown, prefix = ''): string[] {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [prefix]
    return Object.entries(value).flatMap(([k, v]) => keys(v, `${prefix}.${k}`)).sort()
  }
  const expected = keys(messages.en)
  assert.ok(messages.en.home.books && messages.en.books.helpBrowsingText)
  assert.equal(Object.keys(messages).length, 19)
  for (const [locale, ui] of Object.entries(messages)) assert.deepEqual(keys(ui), expected, locale)
})

test('book locale bundles preserve complete translated structure across all 19 locales', () => {
  const vi = loadBookBundle('vi'), en = loadBookBundle('en')
  for (const locale of LOCALES) {
    const bundle = loadBookBundle(locale)
    compareStructure(vi, bundle, locale)
    assert.equal(bundle.chapters && Object.keys(bundle.chapters).length, 15, `${locale}: chapters`)
    assert.equal(Object.keys(bundle.lessons).length, 281, `${locale}: lessons`)
    assert.equal(Object.keys(bundle.scoreText).length, 74, `${locale}: score labels`)
    const lessons = Object.values(bundle.lessons) as any[]
    assert.equal(lessons.filter(x => x.practiceTips?.length).length, 257, `${locale}: tip-bearing lessons`)
    assert.equal(lessons.reduce((n, x) => n + (x.practiceTips?.length ?? 0), 0), 466, `${locale}: tips`)
    assert.equal(lessons.filter(x => x.theoryBlocks?.length).length, 24, `${locale}: theory lessons`)
    assert.equal(lessons.reduce((n, x) => n + (x.theoryBlocks?.length ?? 0), 0), 110, `${locale}: theory blocks`)
    if (locale !== 'vi' && locale !== 'en') for (const [id, lesson] of Object.entries(bundle.lessons) as [string, any][]) {
      const viLesson = vi.lessons[id], enLesson = en.lessons[id]
      for (const [i, tip] of (lesson.practiceTips ?? []).entries()) {
        assert.notEqual(tip, viLesson.practiceTips?.[i], `${locale}: untranslated VI tip ${id}[${i}]`)
        assert.notEqual(tip, enLesson.practiceTips?.[i], `${locale}: untranslated EN tip ${id}[${i}]`)
      }
    }
  }
  const zh = loadBookBundle('zh')
  assert.match(zh.lessons['intro-history'].title, /钢琴/)
  assert.match(zh.chapters['ch-l1-basics'].title, /高音谱号/)
  assert.match(zh.scoreText['Trò (Tay trái)'], /学生/)
  assert.doesNotMatch(zh.scoreText['Trò (Tay trái)'], /游戏/)
  for (const locale of LOCALES) assert.doesNotMatch(loadBookBundle(locale).lessons['l1-5finger-1'].practiceTips[1], /5–4–3–2–1–2–3–4–5/)
})

test('book cover and ZIP match source files for every locale', async () => {
  const { extractLocaleFromBookI18nZip } = await import('../src/modules/books/bookI18n')
  const dir = path.dirname(MANIFEST_PATH)
  const cover = fs.readFileSync(path.join(dir, 'cover.jpg'))
  assert.equal(cover.readUInt16BE(), 0xffd8)
  const zip = new Uint8Array(fs.readFileSync(path.join(dir, 'i18n.zip'))).buffer
  const manifest = loadManifest()
  for (const file of fs.readdirSync(LOCALES_DIR).filter(f => f.endsWith('.ts'))) {
    const locale = path.basename(file, '.ts')
    const bundle = await extractLocaleFromBookI18nZip(zip, locale, [])
    assert.equal(bundle?.locale, locale)
    const source = path.join(ROOT, 'books-i18n', manifest.id, `${locale}.json`)
    assert.deepEqual(bundle, JSON.parse(fs.readFileSync(source, 'utf8')))
    for (const lesson of manifest.lessons) assert.ok(bundle?.lessons[lesson.id]?.title, `${locale}: ${lesson.id}`)
  }
  assert.equal((await extractLocaleFromBookI18nZip(zip, 'vi-VN'))?.locale, 'vi')
  assert.equal((await extractLocaleFromBookI18nZip(zip, 'xx'))?.locale, 'en')
  assert.equal(await extractLocaleFromBookI18nZip(zip.slice(0, 12), 'vi'), null)
})

test('localization preserves lesson IDs, score paths and original book data', async () => {
  const { applyBookLocalization, applyCatalogLocalization } = await import('../src/modules/books/bookI18n')
  const { BOOK_CATALOG } = await import('../src/modules/books/bookCatalog')
  const manifest = loadManifest()
  const original = structuredClone(BOOK_CATALOG[0])
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'books-i18n', manifest.id, 'en.json'), 'utf8'))
  const entry = applyCatalogLocalization(BOOK_CATALOG[0], en)
  const book = applyBookLocalization(manifest, en)
  assert.equal(entry.description, en.book.description)
  assert.equal(book.chapters[0].title, en.chapters[manifest.chapters[0].id].title)
  assert.deepEqual(book.lessons[0].theoryBlocks, en.lessons['intro-history'].theoryBlocks)
  assert.notEqual(book.lessons[0].title, manifest.lessons[0].title)
  assert.deepEqual(book.lessons.map(l => [l.id, l.musicXmlPath]), manifest.lessons.map(l => [l.id, l.musicXmlPath]))
  assert.deepEqual(manifest, loadManifest())
  assert.deepEqual(BOOK_CATALOG[0], original)
})


test('English book lessons translate every practice tip without changing the Vietnamese source', async () => {
  const { applyBookLocalization } = await import('../src/modules/books/bookI18n')
  const manifest = loadManifest()
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'books-i18n', manifest.id, 'en.json'), 'utf8'))
  const english = applyBookLocalization(manifest, en)
  const original = manifest.lessons.find(l => l.id === 'l1-p12-ex-07')!
  const translated = english.lessons.find(l => l.id === original.id)!
  assert.equal(translated.practiceTips?.length, original.practiceTips?.length)
  assert.ok(translated.practiceTips?.[1].includes('two octaves lower'), translated.practiceTips?.[1])
  assert.notDeepEqual(translated.practiceTips, original.practiceTips)
  assert.doesNotMatch(translated.practiceTips!.join(' '), /[Đđơưăạ-ỹ]/i)
  assert.equal(manifest.lessons.find(l => l.id === original.id)?.practiceTips?.[1], 'Tập tay phải và tay trái riêng trước khi ghép hai tay (tay trái thấp hơn 2 quãng tám).')
  for (const lesson of manifest.lessons.filter(l => l.practiceTips?.length)) {
    const enLesson = english.lessons.find(l => l.id === lesson.id)!
    assert.equal(enLesson.practiceTips?.length, lesson.practiceTips?.length, lesson.id)
    assert.ok(enLesson.practiceTips?.every(tip => tip.trim().length > 0), lesson.id)
  }
})

test('English score text replaces visible Vietnamese only and preserves score structure', async () => {
  const { applyBookLocalization, localizeBookScore } = await import('../src/modules/books/bookI18n')
  const manifest = loadManifest()
  const english = applyBookLocalization(manifest, loadBookBundle('en'))
  const vietnamese = applyBookLocalization(manifest, loadBookBundle('vi'))
  const stripText = (xml: string) => xml.replace(/<(words|part-name|work-title)\b([^>]*)>([^<]*)<\/\1>/g, '<$1$2></$1>')
  let checked = 0
  for (const lesson of english.lessons) {
    if (!lesson.musicXmlPath) continue
    const source = fs.readFileSync(path.join(path.dirname(MANIFEST_PATH), lesson.musicXmlPath), 'utf8')
    const output = localizeBookScore(source, lesson)
    assert.ok(!/<(words|part-name)\b[^>]*>[^<]*[Đđơưăạ-ỹ]/i.test(output), lesson.id)
    assert.equal(stripText(output), stripText(source), lesson.id)
    if (lesson.id === 'l1-p12-ex-07') {
      assert.ok(output.includes(lesson.title))
      assert.ok(output.includes('<part-name>Right Hand</part-name>'))
      assert.ok(output.includes('<part-name>Left Hand</part-name>'))
      const viXml = localizeBookScore(source, vietnamese.lessons.find(l => l.id === lesson.id)!)
      assert.equal(stripText(viXml), stripText(source))
      assert.ok(viXml.includes('<part-name>Tay phải</part-name>'))
      assert.ok(viXml.includes('<part-name>Tay trái</part-name>'))
      assert.equal(localizeBookScore(source, { title: lesson.title }), source)
    }
    if (lesson.id === 'l1-duet-les-petits-amis') {
      assert.ok(output.includes('Student (Left Hand)'))
      assert.ok(output.includes('Student (Right Hand)'))
      assert.ok(output.includes('Teacher (Accompaniment)'))
    }
    checked++
  }
  assert.equal(checked, 257)
  const escaped = localizeBookScore('<score><words>&gt;</words></score>', { title: 'ignored', scoreText: { '>': 'Louder < faster & clear' } })
  assert.equal(escaped, '<score><words>Louder &lt; faster &amp; clear</words></score>')
})
