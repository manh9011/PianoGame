import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  allowedLessonHands,
  computeDifficultySummary,
  createEmptyBookProgressState,
  difficultyToPlayMode,
  evaluateLessonStatuses,
  normalizeBookLessonScore,
  recordLessonScore,
  normalizeBookLessonProgressEntry,
  normalizeBookProgressState,
  soloLessonHand,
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


test('single-hand PDF-3 lessons unlock next lesson at 8/10 on their playable hand only', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8')) as BookManifest
  const right = manifest.lessons.find(item => item.id === 'p3.1-tenues-main-droite')!
  const left = manifest.lessons.find(item => item.id === 'p3.2-tenues-main-gauche')!
  assert.equal(soloLessonHand(right), 'right'); assert.equal(soloLessonHand(left), 'left')
  const ids = manifest.chapters.find(chapter => chapter.id === 'ch-tenues')!.lessonIds
  const progress = createEmptyBookProgressState(); progress.byDifficulty.easy.lessons[ids[0]] = { bestScore: 10, passed: true, attempts: 1 }
  const rhBelow = recordLessonScore(undefined, 'right', 7.9, 1, 'right'); progress.byDifficulty.easy.lessons[right.id] = rhBelow.entry
  assert.equal(evaluateLessonStatuses(manifest,progress,'easy')[left.id].status,'locked')
  const rhPass = recordLessonScore(rhBelow.entry,'right',8,2,'right'); progress.byDifficulty.easy.lessons[right.id]=rhPass.entry
  assert.equal(rhPass.passed,true); assert.equal(rhPass.newlyPassed,true); assert.deepEqual(rhPass.entry.bestByHand,{left:0,right:8,both:0})
  assert.equal(evaluateLessonStatuses(manifest,normalizeBookProgressState(JSON.parse(JSON.stringify(progress))),'easy')[left.id].status,'unlocked')
  assert.equal(evaluateLessonStatuses(manifest,progress,'free')[ids[3]].status,'unlocked')
  const leftBelow = recordLessonScore(undefined,'left',7.9,3,'left'); progress.byDifficulty.easy.lessons[left.id]=leftBelow.entry
  assert.equal(evaluateLessonStatuses(manifest,progress,'easy')[ids[3]].status,'locked')
  const leftPass = recordLessonScore(leftBelow.entry,'left',8,4,'left'); progress.byDifficulty.easy.lessons[left.id]=leftPass.entry
  assert.equal(leftPass.passed,true); assert.equal(leftPass.newlyPassed,true); assert.deepEqual(leftPass.entry.bestByHand,{left:8,right:0,both:0})
  const restored=normalizeBookProgressState(JSON.parse(JSON.stringify(progress)))
  assert.equal(evaluateLessonStatuses(manifest,restored,'easy')[ids[3]].status,'unlocked')
  restored.byDifficulty.easy.lessons[ids[3]]={...leftPass.entry,passed:true}
  assert.equal(evaluateLessonStatuses(manifest,restored,'easy')[ids[3]].status,'unlocked')
  assert.equal(evaluateLessonStatuses(manifest,restored,'easy')[left.id].bestScore,8)
  const retried=recordLessonScore(leftPass.entry,'left',7,5,'left'); assert.equal(retried.passed,true); assert.equal(retried.newlyPassed,false); assert.equal(retried.entry.passedAt,leftPass.entry.passedAt)
  assert.equal(recordLessonScore(undefined,'both',10,6,'left').passed,false)
  assert.equal(recordLessonScore(undefined,'right',10,7,'left').passed,false)
  const priorOtherHand={bestScore:10,bestByHand:{left:10,right:0,both:10},soloHand:'right' as const,passed:true,attempts:1}
  const noCredit=recordLessonScore(priorOtherHand,'right',0,6,'right')
  assert.equal(noCredit.entry.bestScore,0);assert.equal(noCredit.passed,false);assert.equal(noCredit.entry.bestByHand?.left,0);assert.equal(noCredit.entry.bestByHand?.both,0)
  assert.equal(soloLessonHand(manifest.lessons.find(item=>item.id==='p4.2-tenues-deux-mains')!),undefined)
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



test('Essor and Déliateur books expose verified playable lessons and all 19 locale entries', async () => {
  const { extractLocaleFromBookI18nZip } = await import('../src/modules/books/bookI18n')
  const ids = ['methode-rose-essor', 'methode-rose-deliateur']
  for (const id of ids) {
    const dir = path.join(ROOT, 'public/books', id)
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
    assert.equal(manifest.id, id)
    const lessonIds = manifest.lessons.map(lesson => lesson.id)
    assert.equal(new Set(lessonIds).size, lessonIds.length, `${id}: unique lesson IDs`)
    const chapterIds = new Set(manifest.chapters.map(chapter => chapter.id))
    for (const lesson of manifest.lessons) assert.ok(chapterIds.has(lesson.chapterId), `${id}: ${lesson.id} chapter exists`)
    assert.deepEqual(manifest.chapters.flatMap(chapter => chapter.lessonIds).sort(), [...lessonIds].sort(), `${id}: chapters cover all lessons`)
    for (const chapter of manifest.chapters) {
      assert.equal(new Set(chapter.lessonIds).size, chapter.lessonIds.length, `${id}: ${chapter.id} unique membership`)
      for (const lessonId of chapter.lessonIds) {
        const lesson = manifest.lessons.find(item => item.id === lessonId)
        assert.ok(lesson, `${id}: ${lessonId} exists`)
        assert.equal(lesson.chapterId, chapter.id, `${id}: ${lessonId} chapter matches`)
      }
    }
    const localeZip = new Uint8Array(fs.readFileSync(path.join(dir, 'i18n.zip'))).buffer
    const english = JSON.parse(fs.readFileSync(path.join(ROOT, 'books-i18n', id, 'en.json'), 'utf8'))
    for (const locale of LOCALES) {
      const sourcePath = path.join(ROOT, 'books-i18n', id, `${locale}.json`)
      const source = JSON.parse(fs.readFileSync(sourcePath, 'utf8'))
      const packed = await extractLocaleFromBookI18nZip(localeZip, locale, [])
      assert.deepEqual(packed, source, `${id}: ${locale} ZIP matches source`)
      assert.equal(source.locale, locale, `${id}: ${locale} locale tag`)
      assert.deepEqual(Object.keys(source.chapters).sort(), [...chapterIds].sort(), `${id}: ${locale} chapter IDs`)
      assert.deepEqual(Object.keys(source.lessons).sort(), [...lessonIds].sort(), `${id}: ${locale} lesson IDs`)
      compareStructure(english.chapters, source.chapters, `${id}:${locale}`, 'chapters')
      compareStructure(english.lessons, source.lessons, `${id}:${locale}`, 'lessons')
      assert.deepEqual(Object.keys(source.scoreText ?? {}).sort(), Object.keys(english.scoreText ?? {}).sort(), `${id}: ${locale} scoreText keys`)
      for (const lesson of manifest.lessons) {
        assert.ok(source.lessons[lesson.id]?.title, `${id}: ${locale} ${lesson.id} title`)
        if (locale === 'vi') {
          for (const key of ['title', 'subtitle', 'summary', 'theoryBlocks', 'practiceTips'] as const) {
            const value = source.lessons[lesson.id]?.[key]
            if (value != null) assert.deepEqual(value, lesson[key], `${id}: vi ${lesson.id} ${key} matches manifest`)
          }
        }
        if (lesson.practiceTips?.length) {
          assert.equal(source.lessons[lesson.id]?.practiceTips?.length, lesson.practiceTips.length, `${id}: ${locale} ${lesson.id} tips`)
          assert.ok(source.lessons[lesson.id].practiceTips.every((tip: string) => tip.trim().length), `${id}: ${locale} ${lesson.id} nonempty tips`)
        }
      }
    }
    for (const lesson of manifest.lessons.filter(item => item.musicXmlPath)) {
      const score = fs.readFileSync(path.join(dir, lesson.musicXmlPath!), 'utf8')
      assert.match(score, /<score-partwise\b/)
      const scoreParts = [...score.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)]
      if (lesson.alternateHandsOnRepeat) {
        assert.ok((id === 'methode-rose-essor' && lesson.id === 'p26-rythme-imitatif') || (id === 'methode-rose-deliateur' && (lesson.id === 'p4.1-tenues-cinq-doigts' || lesson.id === 'p5.1-legato-loure')))
        assert.deepEqual(lesson.trackRoles?.map(role => role.role), ['right'], `${id}: ${lesson.id} single printed part`)
        assert.equal(scoreParts.length, 1, `${lesson.id}: one source staff`)
        if (lesson.id === 'p26-rythme-imitatif') {
          assert.equal((score.match(/<pitch>/g) ?? []).length, 40)
          assert.match(score, /<sound dacapo="yes"\/>/)
          assert.equal(lesson.passScore, 8)
        }
        assert.ok(lesson.allowedHands?.includes('left') && lesson.allowedHands.includes('right') && lesson.allowedHands.includes('both'))
      } else if (id === 'methode-rose-deliateur' && ['p3.1-tenues-main-droite', 'p3.2-tenues-main-gauche', 'p13.8-changements-de-doigts-trille'].includes(lesson.id)) {
        const hand = lesson.id === 'p3.2-tenues-main-gauche' ? 'left' : 'right'
        assert.deepEqual(lesson.trackRoles?.map(role => role.role), [hand])
        assert.deepEqual(lesson.allowedHands, [hand])
        assert.equal(lesson.defaultHand, hand)
        assert.equal(scoreParts.length, 1, `${lesson.id}: single-hand score has 1 part`)
      } else {
        assert.deepEqual(lesson.trackRoles?.map(role => role.role), ['right', 'left'], `${id}: ${lesson.id} hand roles`)
        assert.equal(scoreParts.length, 2, `${id}: ${lesson.id} two parts`)
      }
      assert.equal(lesson.passScore, 8, `${id}: ${lesson.id} pass threshold`)
    }
  }
  const deliateur = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8')) as BookManifest
  assert.equal(deliateur.lessons.length, 672)
  assert.equal(deliateur.lessons.filter(l => l.musicXmlPath).length, 655)
  assert.equal(deliateur.lessons.filter(l => l.type === 'theory').length, 17)
  const p4 = deliateur.lessons.find(lesson => lesson.id === 'p4.2-tenues-deux-mains')!
  assert.equal(p4.pageRef, 'PDF 4')
  assert.equal(p4.musicXmlPath, 'scores/p4.2-tenues-deux-mains.musicxml')
  assert.equal(p4.targetTempoBpm, 60)
  assert.deepEqual(p4.allowedHands, ['right', 'left', 'both'])
  const p4Xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur', p4.musicXmlPath!), 'utf8')
  const xmlParts = [...p4Xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
  assert.equal(xmlParts.length, 2)
  for (const [index, xmlPart] of xmlParts.entries()) {
    assert.equal([...xmlPart.matchAll(/<measure\b/g)].length, 16, `p4 part ${index}: 16 measures`)
    assert.equal([...xmlPart.matchAll(/<pitch>/g)].length, 122, `p4 part ${index}: 122 played notes`)
    assert.equal([...xmlPart.matchAll(/<rest\b/g)].length, 16, `p4 part ${index}: 16 eighth rests`)
    assert.equal([...xmlPart.matchAll(/<backup>/g)].length, 16, `p4 part ${index}: independent held/repeated voices`)
    assert.equal([...xmlPart.matchAll(/<type>whole<\/type>/g)].length, 16, `p4 part ${index}: 16 held notes`)
  }
  const catalog = await import('../src/modules/books/bookCatalog')
  for (const id of ids) assert.ok(catalog.BOOK_CATALOG.some(entry => entry.id === id), `${id}: catalog entry`)
  const { computeDeterministicBookLessonHash } = await import('../src/modules/books/bookLessonPlayer')
  assert.notEqual(computeDeterministicBookLessonHash(ids[0], p4.id), computeDeterministicBookLessonHash(ids[1], p4.id), 'same lesson ID must remain isolated by book')
  const independentA = createEmptyBookProgressState()
  const independentB = createEmptyBookProgressState()
  independentA.byDifficulty.medium.lessons[p4.id] = recordLessonScore(undefined, 'both', 10, 1).entry
  assert.equal(independentB.byDifficulty.medium.lessons[p4.id], undefined, 'book progress records remain independent')
})



test('Essor p4 sustained-notes score preserves two tied chains and 75 written pitches per hand', () => {
  const bookId = 'methode-rose-essor'
  const dir = path.join(ROOT, 'public/books', bookId)
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  const lesson = manifest.lessons.find(item => item.id === 'ex04-notes-tenues')!
  assert.ok(lesson)
  assert.equal(lesson.musicXmlPath, 'scores/ex04-notes-tenues.musicxml')
  assert.equal(lesson.passScore, 8)
  const xml = fs.readFileSync(path.join(dir, lesson.musicXmlPath!), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
  assert.equal(parts.length, 2)
  for (const [index, part] of parts.entries()) {
    assert.equal([...part.matchAll(/<measure\b/g)].length, 17)
    assert.equal([...part.matchAll(/<pitch>/g)].length, 75)
    assert.equal([...part.matchAll(/<tie\s+type="start"\s*\/>/g)].length, 15)
    assert.equal([...part.matchAll(/<tie\s+type="stop"\s*\/>/g)].length, 15)
    assert.equal([...part.matchAll(/<chord\s*\/>/g)].length, 0)
    assert.ok(!part.includes('<octave>5</octave>'), `part ${index}: pitches must remain source octave`)
  }
  for (const locale of LOCALES) {
    const source = JSON.parse(fs.readFileSync(path.join(ROOT, 'books-i18n', bookId, `${locale}.json`), 'utf8'))
    assert.ok(source.chapters['ch-notes-tenues']?.title, `${locale}: chapter translation`)
    assert.ok(source.lessons[lesson.id]?.title, `${locale}: lesson translation`)
  }
})



test('Essor p3 opening exercises preserve common time and scanned stem directions', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-essor/scores')
  const specs = [
    ['ex01-ut-majeur', [['dddddddd','dddddddd','dddddddd','dddddddd','ddddd'],['dddddddd','dddddddd','dddddddd','dddddddd','ddddu']], [[1,3],[0,2,4]], true],
    ['ex02-la-mineur', [['dddddddd','dddddddd','dddddddd','dddddddd','dddddddd','ddddu'],['uuuuuuuu','dddddddd','uuuuuuuu','dddddddd','uuuuuuuu','uuuuu']], [[0,2,4],[1,3,5]], false],
  ] as const
  for (const [id, expectedStems, cueMeasures, repeated] of specs) {
    const xml=fs.readFileSync(path.join(dir,`${id}.musicxml`),'utf8'), parts=[...xml.matchAll(/<part\s+id=\"[^\"]+\">([\s\S]*?)<\/part>/g)].map(match=>match[1]);assert.equal(parts.length,2)
    for (const [hand,part] of parts.entries()) {
      const measures=[...part.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(match=>match[1]);assert.deepEqual(measures.map(measure=>[...measure.matchAll(/<stem>(up|down)<\/stem>/g)].map(match=>match[1][0]).join('')),expectedStems[hand])
      assert.match(measures[0], /<time symbol="common">\s*<beats>4<\/beats>\s*<beat-type>4<\/beat-type>/)
      assert.deepEqual(measures.flatMap((m, i) => m.includes('size="cue"') ? [i] : []), cueMeasures[hand])
      assert.match(measures[measures.length - 1], /<type(?: size="cue")?>half<\/type>/)
      if (repeated) assert.match(measures[3], /<repeat direction="backward" times="2"\s*\/>/)
      else {
        assert.equal([...measures[4].matchAll(/<step>G<\/step>\s*<alter>1<\/alter>/g)].length, 2)
        assert.equal([...measures[4].matchAll(/<accidental>sharp<\/accidental>/g)].length, 1)
      }
    }
  }
})


test('Essor p3 rhythm applications A–E preserve both source exercises, cues and repeat order', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-essor')
  const book = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  const parts = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8').split('<part id="P').slice(1).map(s => s.split('</part>')[0])
  const notes = (part: string) => part.split('<note>').slice(1).map(n => n.split('</note>')[0])
  const identity = (n: string) => [n.split('<pitch>')[1].split('</pitch>')[0], n.includes('size="cue"'), n.split('<fingering>')[1]?.split('<')[0]]
  const patterns = [
    ['a', '4/4', [2, 2, 2, 2], [0]], ['b', '3/8', [3, 1, 1, 1], [0]],
    ['c', '3/4', [2, 2, 4, 4], [2, 3]], ['d', '3/4', [4, 2, 2, 4], [0]], ['e', '3/4', [4, 4, 2, 2], [0, 1]],
  ] as const
  for (const [v, meter, values, accents] of patterns) {
    for (const parent of ['ex01-ut-majeur', 'ex02-la-mineur']) {
      const id = `${parent}-rythme-${v}`
      const lesson = book.lessons.find(x => x.id === id)!
      assert.equal(lesson.passScore, 8)
      assert.equal(lesson.musicXmlPath, `scores/${id}.musicxml`)
      const base = parts(`scores/${parent}.musicxml`)
      const score = parts(lesson.musicXmlPath!)
      assert.equal(score.length, 2)
      for (const [h, part] of score.entries()) {
        const written = notes(part)
        assert.deepEqual(written.map(identity), notes(base[h]).map(identity), id)
        assert.deepEqual(written.map(n => Number(n.split('<duration>')[1].split('<')[0])), written.map((_, i) => i === written.length - 1 ? 8 : values[i % 4]))
        assert.deepEqual(written.flatMap((n, i) => n.includes('<accent') ? [i] : []), written.flatMap((_, i) => i < written.length - 1 && accents.some(j => j === i % 4) ? [i] : []))
        assert.equal(part.split('<repeat direction="backward"').length, parent.startsWith('ex01') ? 2 : 1)
        if (parent.startsWith('ex01')) assert.equal(notes(part.split('<repeat direction="backward"')[0]).length, 32)
        assert.equal(part.includes('implicit="yes"'), v !== 'a')
        assert.ok(part.includes(`<beats>${meter[0]}</beats>`) && part.includes(`<beat-type>${meter[2]}</beat-type>`))
        if (v === 'b') assert.ok(part.includes('<beats>2</beats>'))
      }
    }
  }
  for (const locale of LOCALES) {
    const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'books-i18n/methode-rose-essor', `${locale}.json`), 'utf8')).lessons
    for (const [v, meter] of patterns) for (const parent of ['ex01-ut-majeur', 'ex02-la-mineur']) {
      const entry = data[`${parent}-rythme-${v}`]
      assert.equal(entry.title, `${data[parent].title} · ${v.toUpperCase()} · ${meter}`)
      assert.ok(entry.summary.includes(v.toUpperCase()))
      if (v === 'b') assert.ok(entry.practiceTips.some((tip: string) => tip.includes('2/4')))
    }
  }
})


test('Essor p3 rhythm exercise plays 63 verified notes in each hand with printed cue sizes and beams', () => {
  const book = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/manifest.json'), 'utf8')) as BookManifest
  const lesson = book.lessons.find(item => item.id === 'ex03-rythme')!
  assert.ok(lesson)
  assert.equal(lesson.targetTempoBpm, 60)
  assert.equal(lesson.pageRef, 'PDF 3')
  assert.equal(book.chapters.find(chapter => chapter.id === 'ch-rythme')?.lessonIds.join(','), 'rhythm-reading-intro,ex01-ut-majeur-rythme-a,ex02-la-mineur-rythme-a,ex01-ut-majeur-rythme-b,ex02-la-mineur-rythme-b,ex01-ut-majeur-rythme-c,ex02-la-mineur-rythme-c,ex01-ut-majeur-rythme-d,ex02-la-mineur-rythme-d,ex01-ut-majeur-rythme-e,ex02-la-mineur-rythme-e,ex03-rythme')
  assert.ok(book.lessons.findIndex(item => item.id === 'ex03-rythme') < book.lessons.findIndex(item => item.id === 'ex04-notes-tenues'))
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor', lesson.musicXmlPath!), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
  assert.equal(parts.length, 2)
  for (const [index, part] of parts.entries()) {
    assert.equal([...part.matchAll(/<measure\b/g)].length, 10)
    assert.equal([...part.matchAll(/<pitch>/g)].length, 63)
    assert.equal([...part.matchAll(/<beam\b/g)].length, 48)
    assert.equal([...part.matchAll(/<cue\s*\//g)].length, 0)
    assert.equal([...part.matchAll(/<type\s+size="cue">/g)].length, index === 0 ? 26 : 37)
    assert.equal([...part.matchAll(/<type(?:\s[^>]*)?>eighth<\/type>/g)].length, 48)
    assert.equal([...part.matchAll(/<type(?:\s[^>]*)?>quarter<\/type>/g)].length, 14)
    assert.equal([...part.matchAll(/<type(?:\s[^>]*)?>half<\/type>/g)].length, 1)
    const bars = [...part.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)]
    const score = [
      'CDEDEF 211211', 'EFGFED 211211', 'CDEDEF 112112', 'EFGFED 112112', 'CDEDCF 211112',
      'DEFEDG 211112', 'EFGFEFE 2111111', 'DEFEDED 2111111', 'CDEGFEDE 11111111', 'CGEGC 11114',
    ]
    assert.doesNotMatch(part, /<alter>/)
    for (const [m, [, bar]] of bars.entries()) {
      const [pitches, durations] = score[m].split(' ')
      const notes = [...bar.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(match => match[1])
      assert.equal(notes.length, pitches.length)
      for (const [i, note] of notes.entries()) {
        assert.ok(note.includes(`<step>${pitches[i]}</step>`))
        assert.ok(note.includes(`<octave>${4 - index}</octave>`))
        assert.ok(note.includes(`<duration>${durations[i]}</duration>`))
        assert.equal(note.includes('<type size="cue">'), [2, 3, 6, 7].includes(m) === (index === 0))
        const up = index === 0 || ((m === 0 || m === 4) && i === 0) || (m === 9 && i === 4)
        assert.ok(note.includes(`<stem>${up ? 'up' : 'down'}</stem>`))
      }
    }
  }
})



test('Essor p4 Coucou preserves seven echo bars, E-flat, D.C. and both staff ranges', () => {
  const id = 'methode-rose-essor'
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books', id, 'manifest.json'), 'utf8')) as BookManifest
  const lesson = manifest.lessons.find(item => item.id === 'ex07-coucou')!
  assert.ok(lesson)
  assert.equal(lesson.type, 'piece')
  assert.equal(lesson.chapterId, 'ch-premieres-pieces')
  assert.equal(lesson.targetTempoBpm, 60)
  const xml = fs.readFileSync(path.join(ROOT, 'public/books', id, lesson.musicXmlPath!), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
  assert.equal(parts.length, 2)
  for (const part of parts) assert.equal([...part.matchAll(/<measure\b/g)].length, 7)
  assert.equal((parts[0].match(/<tie type="start"\s*\/>/g) ?? []).length, 4)
  assert.equal((parts[1].match(/<tie type="start"\s*\/>/g) ?? []).length, 2)
  assert.equal((parts[0].match(/<alter>-1<\/alter>/g) ?? []).length, 2)
  assert.equal((parts[0].match(/<sign>G<\/sign>/g) ?? []).length, 1)
  assert.equal((parts[0].match(/<beats>2<\/beats>/g) ?? []).length, 1)
  assert.equal((parts[0].match(/<beat-type>4<\/beat-type>/g) ?? []).length, 1)
  assert.equal((parts[1].match(/<alter>-1<\/alter>/g) ?? []).length, 2)
  assert.match(xml, /<words>D\.C\.<\/words>/)
  assert.equal((xml.match(/<fermata\b/g) ?? []).length, 2)
  assert.equal(lesson.trackRoles?.[0].role, 'right')
  assert.equal(lesson.trackRoles?.[1].role, 'left')
})



test('Essor p4 Petit prélude uses G clef, short echoes, crossed hand and linked closing chord', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/manifest.json'), 'utf8')) as BookManifest
  const lesson = manifest.lessons.find(item => item.id === 'ex06-petit-prelude')!
  assert.ok(lesson)
  assert.equal(lesson.type, 'piece')
  assert.equal(lesson.pageRef, 'PDF 4')
  assert.equal(lesson.targetTempoBpm, 60)
  assert.equal(lesson.chapterId, 'ch-premieres-pieces')
  assert.deepEqual(manifest.chapters.find(item => item.id === 'ch-premieres-pieces')?.lessonIds, ['ex05-entre-amis', 'ex06-petit-prelude', 'ex07-coucou', 'berceuse', 'il-etait-une-fois', 'carillon'])
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor', lesson.musicXmlPath!), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
  assert.equal(parts.length, 2)
  for (const part of parts) {
    assert.equal([...part.matchAll(/<measure\b/g)].length, 5)
    assert.match(part, /<sign>G<\/sign>/)
    assert.match(part, /<beat-type>4<\/beat-type>/)
  }
  assert.equal([...parts[0].matchAll(/<pitch>/g)].length, 28)
  assert.equal([...parts[1].matchAll(/<pitch>/g)].length, 11)
  assert.equal([...parts[0].matchAll(/<tie\s+type="start"\s*\/>/g)].length, 2)
  assert.equal([...parts[0].matchAll(/<tie\s+type="stop"\s*\/>/g)].length, 2)
  assert.equal([...parts[0].matchAll(/<chord\s*\/>/g)].length, 2)
  assert.equal([...parts[1].matchAll(/<chord\s*\/>/g)].length, 1)
  assert.equal([...xml.matchAll(/<staccato\s*\/>/g)].length, 16)
})




test('Essor p5 Berceuse preserves printed notes, D.C. and exact playable return', () => {
  const lesson = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/manifest.json'), 'utf8')) as BookManifest
  const item = lesson.lessons.find(x => x.id === 'berceuse')!
  const dir = path.join(ROOT, 'public/books/methode-rose-essor')
  const printed = fs.readFileSync(path.join(dir, item.musicXmlPath!), 'utf8')
  const playable = fs.readFileSync(path.join(dir, item.playbackMusicXmlPath!), 'utf8')
  const parts = (xml: string) => [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1])
  const scoreParts = parts(printed); const playParts = parts(playable)
  const measures = (part: string) => [...part.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(m => m[1])
  assert.deepEqual(scoreParts.map(p => measures(p).length), [16, 16])
  assert.deepEqual(scoreParts.map(p => [...p.matchAll(/<pitch>/g)].length), [43, 68])
  assert.deepEqual(playParts.map(p => measures(p).length), [24, 24])
  assert.deepEqual(playParts.map(p => [...p.matchAll(/<pitch>/g)].length), [68, 102])
  assert.equal((printed.match(/<alter>-1<\/alter>/g) ?? []).length, 8)
  assert.equal((printed.match(/<dot\s*\/>/g) ?? []).length, 11)
  assert.equal((printed.match(/<beam number="1">begin<\/beam>/g) ?? []).length, 2)
  assert.equal((printed.match(/<slur type="start"/g) ?? []).length, 9)
  assert.equal((printed.match(/<slur type="stop"/g) ?? []).length, 9)
  assert.match(measures(scoreParts[0])[7], /<words>Fin<\/words>/)
  assert.match(measures(scoreParts[0])[7], /<sound fine="yes"\s*\/>/)
  assert.match(measures(scoreParts[0])[15], /<sound dacapo="yes"\s*\/>/)
  assert.equal((printed.match(/<beam\b/g) ?? []).length, 8)
  assert.equal((printed.match(/<wedge type="stop"/g) ?? []).length, 7)
  const noteShape = (m: string) => m.match(/<note>[\s\S]*?<\/note>/g)
  for (const part of playParts) {
    const bars = measures(part).map(noteShape)
    assert.deepEqual(bars.slice(16), bars.slice(0, 8))
  }
})


test('Essor p4 Entre amis preserves printed polyphonic hands and separate playable ties', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/manifest.json'), 'utf8')) as BookManifest
  const lesson = manifest.lessons.find(item => item.id === 'ex05-entre-amis')!
  assert.ok(lesson)
  assert.equal(lesson.type, 'piece')
  assert.equal(lesson.pageRef, 'PDF 4')
  assert.equal(lesson.order, 1)
  assert.equal(lesson.targetTempoBpm, 60)
  assert.equal(lesson.playbackMusicXmlPath, 'scores/ex05-entre-amis-play.musicxml')
  const base = path.join(ROOT, 'public/books/methode-rose-essor')
  const printed = fs.readFileSync(path.join(base, lesson.musicXmlPath!), 'utf8')
  const playable = fs.readFileSync(path.join(base, lesson.playbackMusicXmlPath!), 'utf8')
  for (const xml of [printed, playable]) {
    const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
    assert.equal(parts.length, 2)
    assert.deepEqual(parts.map(part => [...part.matchAll(/<measure\b/g)].length), [10, 10])
    assert.deepEqual(parts.map(part => [...part.matchAll(/<pitch>/g)].length), xml === printed ? [52, 49] : [49, 49])
    assert.deepEqual(parts.map(part => [...part.matchAll(/<backup>/g)].length), [6, 8])
  }
  assert.match(printed, /<work-title>Entre amis<\/work-title>/)
  assert.match(printed, /P\. Maillard-Verger/)
  assert.equal(manifest.chapters.find(item => item.id === 'ch-premieres-pieces')?.lessonIds.join(','), 'ex05-entre-amis,ex06-petit-prelude,ex07-coucou,berceuse,il-etait-une-fois,carillon')
})



test('Essor p4–7 complete batch and Déliateur rhythm-syncopation theory structure', () => {
  const essDir = path.join(ROOT, 'public/books/methode-rose-essor')
  const ess = JSON.parse(fs.readFileSync(path.join(essDir, 'manifest.json'), 'utf8')) as BookManifest
  assert.deepEqual(ess.chapters.find(c => c.id === 'ch-notes-tenues')?.lessonIds, ['ex04-notes-tenues', 'ex04bis-variantes'])
  assert.deepEqual(ess.chapters.find(c => c.id === 'ch-notes-elevees')?.lessonIds, ['notes-elevees-1-3', 'notes-elevees-2-4', 'serenite', 'accords-2-3-sons'])
  assert.equal(ess.chapters.find(c => c.id === 'ch-notes-elevees')?.title, 'Nốt cao')

  const checks: Array<[string, number, number, number]> = [
    ['ex04bis-variantes', 16, 74, 74],
    ['il-etait-une-fois', 34, 92, 80],
    ['carillon', 10, 34, 31],
    ['notes-elevees-1-3', 16, 22, 22],
    ['notes-elevees-2-4', 16, 29, 29],
    ['serenite', 9, 49, 46],
    ['accords-2-3-sons', 6, 44, 44],
  ]
  for (const [id, bars, rhNotes, lhNotes] of checks) {
    const lesson = ess.lessons.find(l => l.id === id)!
    assert.ok(lesson, `${id}: exists`)
    const xml = fs.readFileSync(path.join(essDir, lesson.musicXmlPath!), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1])
    assert.equal(parts.length, 2, `${id}: 2 parts`)
    assert.deepEqual(parts.map(p => [...p.matchAll(/<measure\b/g)].length), [bars, bars], `${id}: measure count`)
    assert.deepEqual(parts.map(p => [...p.matchAll(/<pitch>/g)].length), [rhNotes, lhNotes], `${id}: pitch count`)
  }
  const carXml = fs.readFileSync(path.join(essDir, 'scores/carillon.musicxml'), 'utf8')
  assert.match(carXml, /<octave-shift type="down" size="8"/)
  assert.match(carXml, /<step>C<\/step>\s*<octave>7<\/octave>/)
  assert.equal((carXml.match(/<fermata\b/g) ?? []).length, 2)

  const n24Xml = fs.readFileSync(path.join(essDir, 'scores/notes-elevees-2-4.musicxml'), 'utf8')
  assert.equal((n24Xml.match(/<type>whole<\/type>/g) ?? []).length, 18) // 16 full-bar rests + 2 final C whole notes

  const del = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8')) as BookManifest
  const sync = del.lessons.find(l => l.id === 'rhythm-syncopation')!
  assert.equal(sync.title, 'Tiết tấu và đảo phách')
  assert.equal(sync.theoryBlocks?.length, 1)
  assert.equal(sync.theoryBlocks?.[0].kind, 'callout')
  assert.deepEqual(del.chapters.find(c => c.id === 'ch-methode')?.lessonIds, ['methode-de-travail', 'p5.1-legato-loure', 'rhythm-syncopation'])
})


test('Essor p3 theory preserves five distinct printed rhythm formulas', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/manifest.json'), 'utf8')) as BookManifest
  const lesson = manifest.lessons.find(item => item.id === 'rhythm-reading-intro')!
  assert.ok(lesson)
  const diagrams = lesson.theoryBlocks?.filter(block => block.kind === 'diagram') ?? []
  assert.deepEqual(diagrams.map(block => block.kind === 'diagram' ? block.diagramId : undefined), ['rhythm-patterns'])
  const source = JSON.parse(fs.readFileSync(path.join(ROOT, 'books-i18n/methode-rose-essor/en.json'), 'utf8'))
  assert.equal(source.lessons[lesson.id].theoryBlocks.filter((block: { kind: string }) => block.kind === 'diagram').length, 1)
})


test('Essor and Déliateur chapter links, score paths and locale keys remain aligned', () => {
  const bundles = ['methode-rose-essor', 'methode-rose-deliateur']
  for (const id of bundles) {
    const dir = path.join(ROOT, 'public/books', id)
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
    const seen = new Set<string>()
    for (const chapter of manifest.chapters) {
      for (const lessonId of chapter.lessonIds) {
        assert.ok(!seen.has(lessonId), `${id}: duplicate lesson link ${lessonId}`)
        seen.add(lessonId)
        const lesson = manifest.lessons.find(item => item.id === lessonId)
        assert.ok(lesson, `${id}: ${chapter.id} references missing ${lessonId}`)
        assert.equal(lesson.chapterId, chapter.id, `${id}: ${lessonId} chapter owner`)
        if (lesson.musicXmlPath) assert.ok(fs.statSync(path.join(dir, lesson.musicXmlPath)).size > 0, `${id}: ${lessonId} score exists`)
      }
    }
    assert.equal(seen.size, manifest.lessons.length, `${id}: every lesson is linked once`)
    for (const locale of LOCALES) {
      const bundle = JSON.parse(fs.readFileSync(path.join(ROOT, `books-i18n/${id}`, `${locale}.json`), 'utf8'))
      for (const chapter of manifest.chapters) assert.ok(bundle.chapters[chapter.id]?.title, `${id}/${locale}: ${chapter.id} title`)
      for (const lesson of manifest.lessons) {
        const translated = bundle.lessons[lesson.id]
        assert.ok(translated?.title, `${id}/${locale}: ${lesson.id} title`)
        if (lesson.summary) assert.ok(translated.summary, `${id}/${locale}: ${lesson.id} summary`)
        if (lesson.musicXmlPath) assert.ok(fs.statSync(path.join(dir, lesson.musicXmlPath)).size > 0, `${id}: ${lesson.musicXmlPath}`)
      }
    }
  }
})


test('Rose book manifests use an 8/10 default', () => {
  for (const id of ['methode-rose', 'methode-rose-essor', 'methode-rose-deliateur']) {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, `public/books/${id}/manifest.json`), 'utf8')) as BookManifest
    assert.equal(manifest.defaultPassScore, 8, `${id}: default pass threshold`)
  }
})



test('Essor p47 exercise 5 measure 5 keeps three beamed eighths then two quarter chords', () => {
  const file = path.join(ROOT, 'public/books/methode-rose-essor/scores/p47-ex05-accords-f.musicxml')
  const xml = fs.readFileSync(file, 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
  const measure = (part: string) => [...part.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)][4][1]
  const parse = (body: string) => {
    const attacks = [...body.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(match => match[1]).filter(note => !/<chord\s*\//.test(note))
    const notePitches = [...body.matchAll(/<pitch>\s*<step>([A-G])<\/step>\s*<octave>(\d+)<\/octave>\s*<\/pitch>/g)].map(match => `${match[1]}${match[2]}`)
    return { attacks, notePitches }
  }
  const right = parse(measure(parts[0]))
  const left = parse(measure(parts[1]))
  assert.ok(/<rest\s*\//.test(right.attacks[0]))
  assert.deepEqual(right.attacks.map(note => [note.match(/<duration>(\d+)<\/duration>/)?.[1], note.match(/<type>([^<]+)<\/type>/)?.[1]]), [
    ['1', 'eighth'], ['1', 'eighth'], ['1', 'eighth'], ['1', 'eighth'], ['2', 'quarter'], ['2', 'quarter'],
  ])
  assert.deepEqual(right.notePitches, ['C5','E5','G5','C5','E5','G5','C5','E5','G5','C5','E5','G5','C5','E5','G5'])
  assert.deepEqual(right.attacks.map(note => note.match(/<beam[^>]*>([^<]+)<\/beam>/)?.[1]), [undefined,'begin','continue','end',undefined,undefined])
  assert.deepEqual(left.attacks.map(note => note.match(/<duration>(\d+)<\/duration>/)?.[1]), ['6','2'])
})


test('Essor p11/p12 scan-confirmed stem directions preserve pitch and rest order', () => {
    const dir = path.join(ROOT, 'public/books/methode-rose-essor/scores')
    const cases = [['p11-bavardage', ['D'.repeat(21), 'D'.repeat(21) + 'U']], ['p12-ex09-passage-pouce-fa', ['U'.repeat(8) + 'D'.repeat(8) + 'U'.repeat(4) + 'D'.repeat(20) + '-', 'D'.repeat(8) + 'U'.repeat(8) + 'D'.repeat(4) + 'U'.repeat(20) + '-']], ['p12-ex10-passage-pouce-re', ['D'.repeat(24) + '-', 'D'.repeat(24) + '-']]] as const
    for (const [id, expected] of cases) {
      const xml = fs.readFileSync(path.join(dir, `${id}.musicxml`), 'utf8')
      const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1]); assert.equal(parts.length, 2)
      for (const [hand, part] of parts.entries()) { const notes = [...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m => m[0]); const pitched = notes.filter(n => n.includes('<pitch>')); assert.equal(pitched.length, expected[hand].length); assert.equal(notes.map(n => n.includes('<rest') ? 'R' : n.includes('<stem>up</stem>') ? 'U' : n.includes('<stem>down</stem>') ? 'D' : '-').filter(x => x !== 'R').join(''), expected[hand]) }
    }
  })


test('Essor p11 Étude de phrasé preserves both scanned staves and final ties', () => {
  const xml=fs.readFileSync(path.join(ROOT,'public/books/methode-rose-essor/scores/p11-etude-de-phrase.musicxml'),'utf8')
  const parts=xml.split('<part id="').slice(1).map(p=>p.split('</part>')[0]); assert.equal(parts.length,2)
  const want=[
    ['A4:1 B4:1 C5:1 D5:1 E5:1 C5:1 B4:1 A4:1','G#4:4 E4:4','A4:1 C5:1 B4:1 A4:1 G4:1 B4:1 A4:1 G4:1','F4:1 A4:1 G4:1 F4:1 E4:4','A4:1 B4:1 C5:1 D5:1 E5:1 C5:1 B4:1 A4:1','F5:4 D5:4','F5:1 E5:1 D5:1 C5:1 E5:1 D5:1 C5:1 B4:1','D5:1 C5:1 B4:1 A4:1 F#4:2 G#4:2','R:1 A4:1 B4:1 C5:1 D5:1 E5:1 F#5:1 G#5:1','C5:8 A5+:8'],
    ['A3:2 E4:2 C4:2 E4:2','D4:2 E4:1 D4:1 C4:1 D4:1 C4:1 B3:1','C4:2 E4:2 B3:2 D4:2','A3:2 C4:2 R:1 B3:1 G#3:1 E3:1','F3:2 A3:2 E3:2 C4:2','D3:2 D4:1 C4:1 B3:1 C4:1 D4:1 B3:1','C4:2 A3:2 F3:2 B3:2','E3:2 C4:2 D4:1 E4:1 C4:1 B3:1','A3:4 A3:4 E4+:4','A3:8 E4+:8']]
  for(const[pi,part]of parts.entries()){
    const bars=part.split('<measure number="').slice(1).map(m=>m.split('</measure>')[0]); assert.equal(bars.length,10)
    for(const[i,bar]of bars.entries()){
      const actual=bar.split('<note>').slice(1).map(n=>{const chord=n.includes('<chord/>'),step=/<step>([A-G])<\/step>/.exec(n)?.[1],alter=/<alter>(-?\d+)<\/alter>/.exec(n)?.[1],oct=/<octave>(\d+)<\/octave>/.exec(n)?.[1],dur=/<duration>(\d+)<\/duration>/.exec(n)?.[1];return `${step?step+(alter==='1'?'#':'')+oct:'R'}${chord?'+':''}:${dur}`})
      assert.deepEqual(actual,want[pi][i].split(' '),`part ${pi+1}, measure ${i+1}`)
    }
  }
  assert.equal((parts[1].match(/<tie type="start"\/>/g)||[]).length,3)
  assert.equal((parts[1].match(/<tie type="stop"\/>/g)||[]).length,3)
})


test('Essor p12 La Caille keeps exact repeated-note durations, hooks and stems', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores/p12-ex11-la-caille.musicxml'), 'utf8')
  const parts = xml.split('<part id="').slice(1).map(part => part.split('</part>')[0]); assert.equal(parts.length, 2)
  const bars = [3,3,3,3,3,3,4,1]
  const directions = ['UUU','UUU','DDD','DDD','UUU','UUU','DDDU','D']
  for (const part of parts) {
    const measures = part.split('<measure number="').slice(1).map(measure => measure.split('</measure>')[0]); assert.equal(measures.length, 8)
    for (const [i, measure] of measures.entries()) {
      const notes = measure.split('<note>').slice(1).filter(note => note.includes('<pitch>'))
      const expected = i < 6 ? [3,1,8] : i === 6 ? [3,1,4,4] : [12]
      assert.equal(notes.length, bars[i]); assert.deepEqual(notes.map(n => Number(n.split('<duration>')[1].split('<')[0])), expected)
      assert.equal(notes.map(n => /<stem>(up|down)<\/stem>/.exec(n)?.[1][0].toUpperCase()).join(''), directions[i])
      if (i < 7) assert.ok(notes[1].includes('<beam number="3">backward hook</beam>'))
      if (i === 7) assert.ok(notes[0].includes('<step>D</step>') && notes[0].includes('<fermata'))
    }
  }
})


test('Essor p8 exercise 8 preserves source thumb-passage pitches in the first two bars', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores/p08-ex08-passage-pouce-ut.musicxml'), 'utf8')
  const part = xml.split('<part id=\"P1\">')[1].split('</part>')[0]
  const measures = [...part.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(match => match[1])
  const pitches = (bar: string) => [...bar.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/g)].map(match => match[1]).filter(note => note.includes('<pitch>')).map(note => /<step>([A-G])<\/step>/.exec(note)![1] + /<octave>(\d+)<\/octave>/.exec(note)![1])
  assert.deepEqual(pitches(measures[0]), ['C5','D5','E5','F5','E5','F5','E5','D5'])
  assert.deepEqual(pitches(measures[1]), ['C5','D5','E5','F5','E5','F5','G5','A5'])
  for (const bar of measures.slice(0, 2)) { const fifth = [...bar.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/g)][4][1]; assert.ok(fifth.includes('<fingering>3</fingering>')); assert.ok(fifth.includes('<duration>1</duration>')); assert.ok(fifth.includes('<type>eighth</type>')) }
})


test('Essor p8 exercise 7 opens with three ascending quarter notes in each hand', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores/p08-ex07-la-mineur.musicxml'), 'utf8')
  const bars = xml.split('<part id="').slice(1).map(part => part.split('</measure>')[0])
  assert.equal(bars.length, 2)
  for (const [i, bar] of bars.entries()) {
    assert.ok(bar.includes('<divisions>2</divisions>'))
    const notes = bar.split('<note>').slice(1)
    assert.deepEqual(notes.map(n => /<step>(.)<\/step>/.exec(n)![1] + /<octave>(.)<\/octave>/.exec(n)![1]), i === 0 ? ['A4', 'B4', 'C5'] : ['A3', 'B3', 'C4'])
    assert.ok(notes.every(n => n.includes('<duration>2</duration>') && n.includes('<type>quarter</type>') && !n.includes('<alter>')))
    assert.ok(notes[0].includes(`<fingering>${i === 0 ? 1 : 5}</fingering>`))
    if (i === 0) assert.ok(notes.every(n => n.includes('<stem>down</stem>')))
  }
})


test('Essor p31 removes false tie and p56 preserves the printed cross-bar slur', () => {
  const dir=path.join(ROOT,'public/books/methode-rose-essor/scores')
  const p31=fs.readFileSync(path.join(dir,'p31-au-loin-dans-la-steppe.musicxml'),'utf8')
  const left=p31.split('<part id="P2">')[1].split('</part>')[0]
  const bars=[...left.matchAll(/<measure number="(\d+)">([\s\S]*?)<\/measure>/g)]
  const m7=bars.find(m=>m[1]==='7')![2],m8=bars.find(m=>m[1]==='8')![2]
  const note=(bar:string,step:string,octave:string)=>[...bar.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/g)].map(m=>m[1]).find(n=>n.includes(`<step>${step}</step>`)&&n.includes(`<octave>${octave}</octave>`))!
  const aSharp=note(m7,'A','3'),aNatural=note(m8,'A','3')
  assert.match(aSharp,/<alter>1<\/alter>/);assert.doesNotMatch(aSharp,/<(?:tie|tied)\b/)
  assert.match(aNatural,/<accidental>natural<\/accidental>/);assert.doesNotMatch(aNatural,/<(?:tie|tied)\b/)
  const p56=fs.readFileSync(path.join(dir,'p56-ex05-le-rossignol.musicxml'),'utf8')
  for(const [id,octave,nextOctave] of [['P1','5','6'],['P2','4','5']]){
    const part=p56.split(`<part id="${id}">`)[1].split('</part>')[0]
    const measures=[...part.matchAll(/<measure number="(\d+)">([\s\S]*?)<\/measure>/g)]
    const first=measures.find(m=>m[1]==='1')![2],second=measures.find(m=>m[1]==='2')![2]
    const lastNote=[...first.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/g)].map(m=>m[1]).filter(n=>n.includes('<pitch>')).at(-1)!
    assert.match(lastNote,new RegExp(`<step>A<\\/step>[\\s\\S]*?<octave>${octave}<\\/octave>`))
    assert.doesNotMatch(lastNote,/<alter>|<(?:tie|tied)\b/);assert.match(lastNote,/<slur type="start" number="1"\/>/)
    const opening=[...second.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/g)].map(m=>m[1]).find(n=>n.includes('<pitch>'))!
    assert.match(opening,new RegExp(`<step>C<\\/step>[\\s\\S]*?<alter>1<\\/alter>[\\s\\S]*?<octave>${nextOctave}<\\/octave>`))
    assert.match(opening,/<duration>8<\/duration>/);assert.match(opening,/<slur type="stop" number="1"\/>/);assert.doesNotMatch(opening,/<(?:tie|tied)\b/)
  }
})


test('Essor p13 Rondo left-hand opening chord pitches match the scanned treble staff', () => {
  const xml=fs.readFileSync(path.join(ROOT,'public/books/methode-rose-essor/scores/p13-rondo-diabelli.musicxml'),'utf8')
  const right=xml.split('<part id="P1">')[1].split('</part>')[0]
  const left=xml.split('<part id="P2">')[1].split('</part>')[0]
  const pitch=(note:string)=>{const s=/<step>([A-G])<\/step>/.exec(note)?.[1],o=Number(/<octave>(\d+)<\/octave>/.exec(note)?.[1]);return `${s}${o}`}
  const bars=left.split('<measure number="').slice(1).map(m=>m.split('</measure>')[0])
  assert.equal(bars.length,16)
  const opening=bars.slice(0,3).map(bar=>[...bar.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(m=>m[1]).filter(note=>note.includes('<pitch>')))
  assert.deepEqual(opening.map(notes=>notes.map(pitch)),[['C4','E4','F4'],['C4','E4','F4'],['C4','E4']])
  assert.deepEqual(opening.map(notes=>notes[0].includes('<chord/>')), [false,false,false])
  assert.deepEqual(opening.map(notes=>notes[1].includes('<chord/>')), [true,true,true])
  assert.deepEqual(opening[0].slice(0,2).map(note=>Number(/<fingering>(\d+)<\/fingering>/.exec(note)![1])),[4,2])
  assert.deepEqual(opening.map(notes=>notes.map(n=>Number(/<duration>(\d+)<\/duration>/.exec(n)![1]))),[[3,3,3],[3,3,3],[6,6]])
  assert.match(right,/<step>C<\/step>[\s\S]*?<octave>5<\/octave>/)
  assert.match(xml,/<work-title>1 — Rondo \(Diabelli\)<\/work-title>/)
})



test('Essor p13 La Tortue opens with alternating left-hand seconds and right-hand single notes', () => {
  const xml=fs.readFileSync(path.join(ROOT,'public/books/methode-rose-essor/scores/p13-la-tortue-en-marche.musicxml'),'utf8')
  const parts=[...xml.matchAll(/<part id="(P[12])">([\s\S]*?)<\/part>/g)]
  assert.deepEqual(parts.map(m=>m[1]),['P1','P2'])
  const measures=(part:string)=>[...part.matchAll(/<measure number="(\d+)">([\s\S]*?)<\/measure>/g)].slice(0,6)
  const events=(measure:string)=>[...measure.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/g)].map(m=>{
    const n=m[1],step=/<step>([A-G])<\/step>/.exec(n)?.[1],octave=/<octave>(\d+)<\/octave>/.exec(n)?.[1],alter=/<alter>(-?\d+)<\/alter>/.exec(n)?.[1],rest=/<rest\s*\/>/.test(n)
    assert.equal(Boolean(step),!rest)
    return {pitch:step?`${/<chord\s*\/>/.test(n)?'+':''}${step}${alter==='-1'?'b':''}${octave}`:'R',duration:Number(/<duration>(\d+)<\/duration>/.exec(n)?.[1]),chord:/<chord\s*\/>/.test(n)}
  })
  const right=measures(parts[0][2]),left=measures(parts[1][2])
  assert.deepEqual(right.map(m=>events(m[2]).map(n=>n.pitch)),[['R','F4','R','B4'],['R','F4','R','B4'],['R','D5','R','F5'],['R','D5','R','F5'],['R','E5','R','C6'],['R','E5','R','C6']])
  assert.deepEqual(left.map(m=>events(m[2]).map(n=>n.pitch)),[['D4','+E4','R','G4','+A4','R'],['D4','+E4','R','G4','+A4','R'],['Ab4','+C5','R','B4','+E5','R'],['Ab4','+C5','R','B4','+E5','R'],['C5','+D5','R','G5','+A5','R'],['C5','+D5','R','G5','+A5','R']])
  assert.ok([...right,...left].every(m=>{
    const notes=events(m[2]),main=notes.filter(n=>!n.chord)
    return notes.every(n=>n.duration===1)&&main.reduce((sum,n)=>sum+n.duration,0)===4
  }))
  for(const bar of [right[0][2],right[1][2],left[0][2],left[1][2]])assert.doesNotMatch(bar,/<alter>/)
  assert.match(left[2][2],/<alter>-1<\/alter>/)
})


test('single-staff alternating lessons require separate hands and ignore both-hand score credit', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8')) as BookManifest
  const alternatingIds = ['p4.1-tenues-cinq-doigts', 'p5.1-legato-loure']
  for (const id of alternatingIds) {
    const lesson = manifest.lessons.find(item => item.id === id)!
    assert.ok(lesson, id)
    assert.equal(lesson.alternateHandsOnRepeat, true, id)
    assert.ok(!allowedLessonHands(lesson).includes('both'), id)
    assert.deepEqual(lesson.trackRoles?.map(role => role.role), ['right'], id)
  }
  const lesson = manifest.lessons.find(item => item.id === 'p4.1-tenues-cinq-doigts')!
  let result = recordLessonScore(undefined, 'both', 10, 1, undefined, Boolean(lesson.alternateHandsOnRepeat))
  assert.deepEqual(result.entry.bestByHand, { left: 0, right: 0, both: 0 })
  assert.equal(result.passed, false)
  result = recordLessonScore(result.entry, 'left', 10, 2, undefined, true)
  assert.equal(result.passed, false)
  result = recordLessonScore(result.entry, 'right', 10, 3, undefined, true)
  assert.equal(result.passed, true)
  assert.equal(result.entry.bestScore, 10)
  assert.deepEqual(result.entry.bestByHand, { left: 10, right: 10, both: 0 })
  const statusProgress = createEmptyBookProgressState()
  statusProgress.byDifficulty.easy.lessons['tenues-introduction'] = { bestScore: 10, passed: true, attempts: 1 }
  statusProgress.byDifficulty.easy.lessons['p3.1-tenues-main-droite'] = recordLessonScore(undefined, 'right', 10, 1, 'right').entry
  statusProgress.byDifficulty.easy.lessons['p3.2-tenues-main-gauche'] = recordLessonScore(undefined, 'left', 10, 2, 'left').entry
  statusProgress.byDifficulty.easy.lessons[lesson.id] = recordLessonScore(undefined, 'both', 10, 4, undefined, true).entry
  assert.equal(evaluateLessonStatuses(manifest, statusProgress, 'easy')[lesson.id].status, 'unlocked')
  assert.equal(allowedLessonHands(manifest.lessons.find(item => item.id === 'p4.2-tenues-deux-mains')!).includes('both'), true)
})


test('Essor p25 La violette double separates scanned A4–G4 slur and corrects G4 endings', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores/p25-la-violette-double.musicxml'), 'utf8')
  const part = xml.split('<part id="P1">')[1].split('</part>')[0]
  const bar = (number: string) => part.split(`<measure number="${number}"`)[1].split('</measure>')[0]
  const notes = (number: string) => [...bar(number).matchAll(/<note>([\s\S]*?)<\/note>/g)].map(m => m[1]).filter(n => n.includes('<pitch>'))
  const pitch = (n: string) => { const [, step, alter, octave] = /<step>([A-G])<\/step>\s*(?:<alter>(-?\d+)<\/alter>\s*)?<octave>(\d+)<\/octave>/.exec(n)!; return `${step}${alter === '-1' ? 'b' : ''}${octave}` }
  const m6 = notes('6')
  assert.deepEqual(m6.map(pitch), ['A4','G4','A4','Bb4'])
  assert.deepEqual(m6.map(n => Number(/<duration>(\d+)<\/duration>/.exec(n)![1])), [2,1,2,1])
  assert.ok(m6[0].includes('<slur type="start" number="1"/>'))
  assert.ok(m6[1].includes('<slur type="stop" number="1"/>'))
  assert.ok(!m6.slice(0,2).some(n => n.includes('<tie')))
  assert.deepEqual(notes('8').slice(-3).map(pitch), ['A4','A4','G4'])
  assert.deepEqual(notes('10').slice(-3).map(pitch), ['A4','A4','G4'])
})


test('Essor p52 variants preserve all written notes and printed articulations', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-essor')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  const ids = ['p52-ex07-la-majeur','p52-ex07-variantes','p52-ex08-fa-diese-mineur','p52-ex08-variantes']
  const chapter = manifest.chapters.find(x => x.id === 'ch-tonalites-la-fad')!
  assert.deepEqual(chapter.lessonIds.slice(0,4), ids)
  const chapterLessons = manifest.lessons.filter(x => x.chapterId === chapter.id).slice(0,4)
  assert.deepEqual(chapterLessons.map(x => x.id), ids)
  assert.deepEqual(chapterLessons.map(x => x.order), [1,2,3,4])
  const tag = (n: string, k: string) => n.split(`<${k}`)[1]?.split('>')[1]?.split('<')[0] ?? ''
  const readNotes = (xml: string, partId: string, measure: number) => {
    const part = xml.split(`<part id="${partId}">`)[1].split('</part>')[0]
    const measures = part.split('<measure number="').slice(1)
    const body = measures.find(m => m.startsWith(`${measure}"`) || m.startsWith(`${measure}" implicit`))!.split('</measure>')[0]
    return body.split('<note>').slice(1).map(x => x.split('</note>')[0]).filter(n => n.includes('<pitch>'))
  }
  const pitch = (n: string) => `${tag(n.split('<pitch>')[1].split('</pitch>')[0], 'step')}${tag(n.split('<pitch>')[1].split('</pitch>')[0], 'alter') === '1' ? '#' : ''}${tag(n.split('<pitch>')[1].split('</pitch>')[0], 'octave')}`
  const dur = (n: string) => Number(tag(n, 'duration'))
  const files = ['p52-ex07-variantes.musicxml','p52-ex08-variantes.musicxml']
  const scores = files.map(f => fs.readFileSync(path.join(dir, 'scores', f), 'utf8'))
  for (const id of ['p52-ex07-variantes','p52-ex08-variantes']) {
    const lesson = manifest.lessons.find(x => x.id === id)!
    assert.equal(lesson.passScore, 8); assert.deepEqual(lesson.allowedHands, ['right','left','both'])
    assert.deepEqual(lesson.trackRoles?.map(x => x.role), ['right','left'])
  }
  const ex07 = scores[0]
  assert.ok(ex07.includes('<beats>6</beats>'))
  const lh = [
    ['A3','G#3','F#3','E3'],['A3','G#3','F#3','E3'],['A3','G#3','A3','B3'],['A3','G#3','F#3','E3'],
    ['B3','A3','G#3','F#3'],['B3','A3','G#3','F#3'],['B3','A3','G#3','F#3'],['E3','F#3','G#3','B3'],
    ['A3','E3','B3','E3'],['C#4','E3','F#3','G#3'],['A3'],
  ]
  const lengths = [[3,1,1,1],[3,1,1,1],[2,1,2,1],[2,1,2,1],[3,1,1,1],[3,1,1,1],[2,1,2,1],[2,1,2,1],[3,1,1,1],[3,1,1,1],[3]]
  for (const [partIndex, partId] of ['P1','P2'].entries()) for (let i=1;i<=11;i++) {
    const notes=readNotes(ex07,partId,i); const octave=partIndex?0:1
    const expected=lh[i-1].map(p => p.replace(/(\d+)$/,x => String(Number(x)+octave)))
    assert.deepEqual(notes.map(pitch),expected,`${partId} m${i}`); assert.deepEqual(notes.map(dur),lengths[i-1],`${partId} m${i} rhythm`)
    assert.equal(notes.filter(n => n.includes('<dot/>')).length,lengths[i-1].filter(x=>x===3).length)
    const expectedBeam=lengths[i-1].join(',')==='3,1,1,1'?[null,'begin','continue','end']:lengths[i-1].join(',')==='2,1,2,1'?[null,null,null,null]:[null]
    assert.deepEqual(notes.map(n=>tag(n,'beam')||null),expectedBeam,`${partId} m${i} beams`)
  }
  assert.equal((ex07.match(/<fingering>/g)||[]).length,2)
  assert.ok(readNotes(ex07,'P1',1)[0].includes('<fingering>4</fingering>'))
  assert.ok(readNotes(ex07,'P2',1)[0].includes('<fingering>2</fingering>'))
  const e7p1=ex07.split('<part id="P1">')[1]
  const m9=e7p1.split('<measure number="9">')[1].split('</measure>')[0]
  const m10=e7p1.split('<measure number="10">')[1].split('</measure>')[0]
  assert.ok(m9.indexOf('<barline location="left">')<m9.indexOf('<note>'))
  assert.ok(m10.indexOf('<note>')<m10.indexOf('direction="backward"'))
  assert.ok(e7p1.split('<measure number="11" implicit="yes">')[1].includes('<barline location="right">'))

  const ex08=scores[1], base=['F#3','G#3','A3','G#3','F#3','G#3','A3','G#3']
  const marks=['()..()..','..()..()','....(--)']
  for (const [partIndex,partId] of ['P1','P2'].entries()) for(let i=1;i<=3;i++) {
    const notes=readNotes(ex08,partId,i), octave=partIndex?0:1
    assert.deepEqual(notes.map(pitch),base.map(p=>p.replace(/(\d+)$/,x=>String(Number(x)+octave))))
    assert.deepEqual(notes.map(dur),[1,1,1,1,1,1,1,1])
    assert.deepEqual(notes.map(n=>n.includes('<staccato/>')?'.':n.includes('<slur type="start"')?'(':n.includes('<slur type="stop"')?')':'-').join(''),marks[i-1],`${partId} m${i} articulation`)
    assert.deepEqual(notes.map(n=>tag(n,'beam')),['begin','continue','continue','end','begin','continue','continue','end'])
  }
  for (const locale of LOCALES) {
    const lessons=JSON.parse(fs.readFileSync(path.join(ROOT,'books-i18n/methode-rose-essor',`${locale}.json`),'utf8')).lessons
    assert.ok(lessons['p52-ex07-variantes']?.title && lessons['p52-ex07-variantes']?.summary,locale)
    assert.ok(lessons['p52-ex08-variantes']?.title && lessons['p52-ex08-variantes']?.summary,locale)
  }
})


test('Essor p28 printed 4/4 and 3/4 variations keep exact pitches, accents and truncated endings', () => {
  const dir=path.join(ROOT,'public/books/methode-rose-essor'),manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8')) as BookManifest
  const ch=manifest.chapters.find(x=>x.id==='ch-tonalites-sib-sol')!
  assert.equal(ch.lessonIds[0],'p28-ex04-sib-majeur');assert.equal(ch.lessonIds[1],'p28-ex04-variantes')
  const lesson=manifest.lessons.find(x=>x.id==='p28-ex04-variantes')!;assert.equal(lesson.order,2);assert.equal(lesson.passScore,8)
  assert.deepEqual(lesson.allowedHands,['right','left','both']);assert.deepEqual(lesson.trackRoles?.map(x=>x.role),['right','left'])
  const xml=fs.readFileSync(path.join(dir,'scores/p28-ex04-variantes.musicxml'),'utf8')
  const pitch=(n:string)=>{const p=n.split('<pitch>')[1].split('</pitch>')[0],tag=(k:string)=>p.split(`<${k}>`)[1]?.split('<')[0]??'';return `${tag('step')}${tag('alter')==='-1'?'b':''}${tag('octave')}`}
  const dur=(n:string)=>Number(n.split('<duration>')[1].split('<')[0])
  const notes=(id:string,m:number)=>{const p=xml.split(`<part id="${id}">`)[1].split('</part>')[0],ms=p.split('<measure number="').slice(1),body=ms.find(x=>x.startsWith(`${m}"`)||x.startsWith(`${m}" implicit`))!.split('</measure>')[0];return body.split('<note>').slice(1).map(x=>x.split('</note>')[0]).filter(x=>x.includes('<pitch>'))}
  const lh=[['Bb3','A3','G3','F3','Bb3','F3','C4','F3'],['D4','F3','Eb4','F3','D4','F3','C4','F3'],['Bb3','A3','G3','F3'],['Bb3','F3','C4','F3'],['D4','F3']]
  const durations=[[2,2,2,2,3,1,3,1],[2,2,2,2,3,1,3,1],[4,4,2,2],[4,4,2,2],[4,4]]
  for(const [pi,id] of ['P1','P2'].entries())for(let m=1;m<=5;m++){
    const ns=notes(id,m),oct=pi?0:1;assert.deepEqual(ns.map(pitch),lh[m-1].map(x=>x.replace(/(\d+)$/,d=>String(Number(d)+oct))),`${id} m${m}`);assert.deepEqual(ns.map(dur),durations[m-1])
    assert.equal(ns.filter(n=>n.includes('<dot/>')).length,durations[m-1].filter(x=>x===3).length)
    const accents=ns.map((n,i)=>n.includes('<accent/>')?i+1:0).filter(Boolean);assert.deepEqual(accents,m<=2?[1,2,3,4,5,7]:m<=4?[1,2,3,4]:[])
    if(m<=2)assert.deepEqual(ns.map(n=>n.split('<beam number="1">')[1]?.split('<')[0]??null),['begin','continue','continue','end','begin','continue','continue','end'])
    if(m===3||m===4)assert.deepEqual(ns.map(n=>n.split('<beam number="1">')[1]?.split('<')[0]??null),[null,null,'begin','end'])
  }
  assert.equal((xml.match(/<fingering>/g)||[]).length,4);assert.ok(notes('P1',1)[0].includes('<fingering>4</fingering>'));assert.ok(notes('P2',1)[0].includes('<fingering>2</fingering>'))
  assert.ok(xml.includes('<beats>3</beats>') && xml.includes('<beat-type>4</beat-type>'));assert.ok(xml.includes('number="5" implicit="yes"'));assert.equal(notes('P1',5).length,2)
  assert.ok(xml.includes('<words>…</words>'))
  for(const locale of LOCALES){const l=JSON.parse(fs.readFileSync(path.join(ROOT,'books-i18n/methode-rose-essor',`${locale}.json`),'utf8')).lessons;assert.ok(l['p28-ex04-variantes']?.title&&l['p28-ex04-variantes']?.summary,locale)}
})


test('Essor p14 À Paris keeps both bass chords on F3 in measure 8', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores/p14-a-paris.musicxml'), 'utf8')
  const bar = xml.split('<part id="P2">')[1].split('<measure number="8">')[1].split('</measure>')[0]
  const notes = [...bar.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(m => m[1])
  assert.deepEqual(notes.map(n => {
    if (n.includes('<rest')) return 'R'
    const [, step, alter, octave] = /<step>([A-G])<\/step>\s*(?:<alter>(-?\d+)<\/alter>\s*)?<octave>(\d+)<\/octave>/.exec(n)!
    return `${n.includes('<chord') ? '+' : ''}${step}${alter === '-1' ? 'b' : ''}${octave}`
  }), ['F3', '+A3', '+C4', 'R', 'F3', '+Bb3', '+C4', 'R'])
  assert.ok(notes.every(n => n.includes('<duration>2</duration>')))
})


test('Essor p20 À cloche-pied final bass chord contains only printed G2 and D3', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores/p20-a-cloche-pied.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part id="(P[12])">([\s\S]*?)<\/part>/g)]
  const ending = (id: string) => {
    const part = parts.find(m => m[1] === id)![2]
    const bar = part.split('<measure number="13">')[1].split('</measure>')[0]
    return [...bar.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(m => m[1])
  }
  const pitch = (n: string) => {
    if (n.includes('<rest')) return 'R'
    const [,step,octave] = /<step>([A-G])<\/step>[\s\S]*?<octave>(\d+)<\/octave>/.exec(n)!
    return `${n.includes('<chord')?'+':''}${step}${octave}`
  }
  assert.deepEqual(ending('P1').map(pitch), ['D4','+G4','+B4'])
  assert.deepEqual(ending('P2').map(pitch), ['G2','+D3'])
  assert.ok([...ending('P1'),...ending('P2')].every(n => n.includes('<duration>4</duration>') && n.includes('<type>whole</type>')))
})


test('Essor p30 Meunier measure 8 changes to bass-clef B-flat 2 after the clef mark', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores/p30-meunier-tu-dors.musicxml'), 'utf8')
  const bar = xml.split('<part id="P1">')[1].split('<measure number="8"')[1].split('</measure>')[0]
  const notes = [...bar.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(m => m[1])
  assert.match(bar, /<sign>F<\/sign>\s*<line>4<\/line>/)
  assert.deepEqual(notes.map(n => n.includes('<rest') ? 'R' : `${/<step>([A-G])<\/step>/.exec(n)![1]}${n.includes('<alter>-1</alter>')?'b':''}${/<octave>(\d+)<\/octave>/.exec(n)![1]}`), ['Bb4','R','Bb2','R'])
  assert.ok(notes.every(n => n.includes('<duration>2</duration>') && n.includes('<type>eighth</type>')))
})


test('Essor p31 main gauche measure 25 repeats scanned A3 at half and quarter durations', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores/p31-au-loin-dans-la-steppe.musicxml'), 'utf8')
  const bar = xml.split('<part id="P2">')[1].split('<measure number="25">')[1].split('</measure>')[0]
  const notes = [...bar.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(m => m[1])
  assert.deepEqual(notes.map(n => `${/<step>([A-G])<\/step>/.exec(n)![1]}${/<octave>(\d+)<\/octave>/.exec(n)![1]}`), ['A3','A3'])
  assert.deepEqual(notes.map(n => Number(/<duration>(\d+)<\/duration>/.exec(n)![1])), [2,1])
  assert.deepEqual(notes.map(n => Number(/<fingering>(\d+)<\/fingering>/.exec(n)![1])), [3,5])
})



test('Essor p44 E-flat variation preserves nine printed 4/4 octave bars', () => {
  const dir=path.join(ROOT,'public/books/methode-rose-essor'),manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8')) as BookManifest
  const chapter=manifest.chapters.find(c=>c.id==='ch-tonalites-mib-do')!
  const lesson=manifest.lessons.find(l=>l.id==='p44-ex07-variante')!
  assert.equal(chapter.lessonIds[chapter.lessonIds.indexOf(lesson.id)-1],'p44-ex07-mib-majeur')
  assert.equal(lesson.order,chapter.lessonIds.indexOf(lesson.id)+1)
  assert.equal(lesson.passScore,8);assert.deepEqual(lesson.allowedHands,['right','left','both'])
  assert.deepEqual(lesson.trackRoles?.map(x=>x.role),['right','left'])
  const root=fs.readFileSync(path.join(dir,'scores/p44-ex07-variante.musicxml'),'utf8')
  const measures=(part:string)=>root.split(`<part id="${part}">`)[1].split('</part>')[0].split('<measure number="').slice(1)
  const expected=['EDEDED','EFGFGF','EDEDED','EFGEGE','FGFGFG','FEDEDE','FGFGFG','FEDFDF','EGCDCD']
  const pitch=(note:string)=>{const p=note.split('<pitch>')[1].split('</pitch>')[0],get=(t:string)=>p.split(`<${t}>`)[1]?.split('<')[0]??'';return [get('step'),get('alter'),get('octave')]}
  for(const [i,part] of ['P1','P2'].entries()){
    const bars=measures(part);assert.equal(bars.length,9)
    for(let b=0;b<9;b++){
      const body=bars[b].split('</measure>')[0],notes=[...body.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(m=>m[1])
      assert.equal(notes.length,6,`${part} measure ${b+1}`)
      assert.deepEqual(notes.map(n=>pitch(n)),[...expected[b]].map(c=>[c,c==='E'?'-1':'',String(5-i)]))
      assert.deepEqual(notes.map(n=>Number(n.match(/<duration>(\d+)<\/duration>/)?.[1])),[2,2,1,1,1,1])
      assert.deepEqual(notes.map(n=>n.match(/<beam number="1">(.*?)<\/beam>/)?.[1]??null),[null,null,'begin','continue','continue','end'])
    }
  }
  assert.match(root,/<fifths>-3<\/fifths>/);assert.match(root,/<words>…<\/words>/)
})



test('Essor p44 C-minor variations A–F preserve printed slurs, staccato and accents', () => {
  const dir=path.join(ROOT,'public/books/methode-rose-essor'),manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8')) as BookManifest
  const chapter=manifest.chapters.find(c=>c.id==='ch-tonalites-mib-do')!,lesson=manifest.lessons.find(l=>l.id==='p44-ex08-variantes')!
  assert.equal(chapter.lessonIds[chapter.lessonIds.indexOf(lesson.id)-1],'p44-ex08-ut-mineur');assert.equal(lesson.order,chapter.lessonIds.indexOf(lesson.id)+1)
  assert.equal(lesson.passScore,8);assert.deepEqual(lesson.allowedHands,['right','left','both'])
  const root=fs.readFileSync(path.join(dir,'scores/p44-ex08-variantes.musicxml'),'utf8'),patterns=['CEDECEDE','CEDECEDE','CEDECEDE','GEFEGEFE','CEDE','CEDE','CEDE']
  const durations=[[1,1,1,1,1,1,1,1],[1,1,1,1,1,1,1,1],[1,1,1,1,1,1,1,1],[1,1,1,1,1,1,1,1],[1,1,2,2],[2,1,1,2],[2,2,1,1]]
  const slurs=[[1,2,5,6],[1,4],[1,8],[],[],[],[]],stacc=[[2,3,4,6,7,8],[6,7,8],[],[2,3,4,6,7,8],[],[],[]],accents=[[],[],[],[],[3,4],[1],[1,2]]
  const pitch=(n:string)=>{const p=n.split('<pitch>')[1].split('</pitch>')[0],g=(t:string)=>p.split(`<${t}>`)[1]?.split('<')[0]??'';return [g('step'),g('alter'),g('octave')]}
  for(const [pi,id] of ['P1','P2'].entries()){
    const part=root.split(`<part id="${id}">`)[1].split('</part>')[0],bars=part.split('<measure number="').slice(1);assert.equal(bars.length,7)
    for(let b=0;b<7;b++){
      const body=bars[b].split('</measure>')[0],notes=[...body.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(m=>m[1])
      assert.equal(notes.length,patterns[b].length,`${id} m${b+1}`)
      assert.deepEqual(notes.map(n=>pitch(n)),[...patterns[b]].map(c=>[c,c==='E'?'-1':'',String(5-pi)]))
      assert.deepEqual(notes.map(n=>Number(n.match(/<duration>(\d+)<\/duration>/)?.[1])),durations[b])
      assert.deepEqual(notes.map((n,i)=>n.includes('<slur type="start"')?i+1:n.includes('<slur type="stop"')?i+1:0).filter(Boolean),slurs[b])
      assert.deepEqual(notes.map((n,i)=>n.includes('<staccato/>')?i+1:0).filter(Boolean),stacc[b])
      assert.deepEqual(notes.map((n,i)=>n.includes('<accent/>')?i+1:0).filter(Boolean),accents[b])
    }
  }
  assert.match(root,/<fifths>-3<\/fifths>/);assert.equal((root.match(/<words>[ABC]<\/words>/g)||[]).length,3)
})



test('Essor p23 Farandole m26 uses the printed whole-bar rest without changing the bass cadence', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores/p23-farandole.musicxml'), 'utf8')
  const lastBars = [...xml.matchAll(/<measure number="26">([\s\S]*?)<\/measure>/g)].map(match => match[1])
  assert.equal(lastBars.length, 2)
  assert.match(lastBars[0], /<note>\s*<rest measure="yes"\s*\/>\s*<duration>6<\/duration>\s*<voice>1<\/voice>\s*<\/note>/)
  const bass = [...lastBars[1].matchAll(/<note>([\s\S]*?)<\/note>/g)].map(match => match[1])
  assert.deepEqual(bass.map(note => note.match(/<duration>(\d+)<\/duration>/)?.[1]), ['3', '2', '1'])
  assert.match(bass[0], /<step>G<\/step>\s*<octave>2<\/octave>[\s\S]*?<tie type="start"/)
  assert.match(bass[1], /<step>G<\/step>\s*<octave>2<\/octave>[\s\S]*?<tie type="stop"/)
  assert.match(bass[2], /<rest\s*\/>/)
})



test('Essor p29 Toujours ensemble shows the printed F-sharps in measures 14, 17–18 and 26', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores/p29-toujours-ensemble.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part id="P[12]">([\s\S]*?)<\/part>/g)]
  assert.equal(parts.length, 2)
  parts.forEach((part, hand) => {
    for (const [number, octave, note = 1] of (hand === 0 ? [[14, 5, 2], [17, 3], [18, 4]] : [[14, 4, 2], [17, 2], [18, 3], [26, 5]])) {
      const measure = part[1].match(new RegExp(`<measure number="${number}">([\\s\\S]*?)<\\/measure>`))
      assert.ok(measure)
      const notes = [...measure[1].matchAll(/<note>([\s\S]*?)<\/note>/g)]
      assert.equal(notes.length, 6)
      assert.match(notes[note][1], new RegExp(`<step>F</step>\\s*<alter>1</alter>\\s*<octave>${octave}</octave>`))
      assert.match(notes[note][1], /<type>eighth<\/type>\s*<accidental>sharp<\/accidental>/)
    }
  })
})



test('Essor p25 Choral matches the printed pitches and durations in corrected measures', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores/p25-choral-mehul.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part id="P[12]">([\s\S]*?)<\/part>/g)]
  assert.equal(parts.length, 2)
  const expected = [
    { 13: 'C4:4 F4+:4 C4:2 F4+:2 C4:2 F4+:2', 14: 'C4:6 E4+:6 R:2', 16: 'E4:4 C4:4', 17: 'A3:4 C4+:4 D4+:4 B3:4 D4+:4' },
    { 13: 'C3:4 A3+:4 C3:2 A3+:2 C3:2 A3+:2', 14: 'C3:6 G3+:6 R:2', 16: 'E3:4 G#3+:4 E3:4 A3+:4', 17: 'F3:4 G3:4' },
  ]
  parts.forEach((part, hand) => {
    const bars = new Map([...part[1].matchAll(/<measure number="(\d+)">([\s\S]*?)<\/measure>/g)].map(m => [m[1], m[2]]))
    for (const [number, sequence] of Object.entries(expected[hand])) {
      const bar = bars.get(number)
      assert.ok(bar)
      const notes = [...bar.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(([, note]) => {
        const pitch = /<step>([A-G])<\/step>\s*(<alter>1<\/alter>)?\s*<octave>(\d+)<\/octave>/.exec(note)
        return `${pitch ? pitch[1] + (pitch[2] ? '#' : '') + pitch[3] : 'R'}${note.includes('<chord/>') ? '+' : ''}:${/<duration>(\d+)<\/duration>/.exec(note)?.[1]}`
      })
      assert.deepEqual(notes, sequence.split(' '), `part ${hand + 1}, measure ${number}`)
      if (hand === 1 && number === '16') assert.match(bar, /<accidental>sharp<\/accidental>/)
    }
  })
})



test('Essor p25–28 keeps scanned rests, corrected pitches, and sustained voices', () => {
  const score = (id: string) => fs.readFileSync(path.join(ROOT, `public/books/methode-rose-essor/scores/${id}.musicxml`), 'utf8')
  const part = (xml: string, hand: number) => xml.split(`<part id="P${hand}">`)[1]?.split('</part>')[0]
  const bar = (xml: string, hand: number, number: number) => {
    const section = part(xml, hand)?.match(new RegExp(`<measure number="${number}"[^>]*>([\\s\\S]*?)<\\/measure>`))?.[1]
    assert.ok(section, `part ${hand}, measure ${number}`)
    return section
  }
  const notes = (xml: string) => [...xml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/g)].map(m => m[1])
  const value = (xml: string, tag: string) => xml.match(new RegExp(`<${tag}>([^<]*)<\\/${tag}>`))?.[1]
  const name = (n: string) => n.includes('<pitch>') ? `${value(n, 'step')}${({ '1': '#', '-1': 'b' }[value(n, 'alter') ?? ''] ?? '')}${value(n, 'octave')}` : 'R'
  const pitches = (xml: string) => notes(xml).map(name)

  const violet = score('p25-la-violette-double')
  assert.deepEqual(notes(bar(violet, 2, 0)).map(n => [name(n), value(n, 'duration'), value(n, 'type')]), [['R', '2', 'quarter'], ['R', '1', 'eighth']])
  const invention = score('p26-invention-a-deux-voix')
  for (const n of [1, 2]) assert.match(bar(invention, 2, n), /<rest measure="yes"\/>\s*<duration>8<\/duration>/)
  assert.equal((invention.match(/<beam number="2">backward hook<\/beam>/g) ?? []).length, 4)
  assert.doesNotMatch(invention, /<metronome>/)
  assert.deepEqual(notes(bar(invention, 2, 7)).map(n => /<fingering placement="below">(\d)<\/fingering>/.exec(n)?.[1] ?? '-'), ['-', '-', '-', '1', '-'])
  const poule = score('p26-la-poule')
  assert.deepEqual(pitches(bar(poule, 2, 2)), ['D2', 'D3', 'C#4', 'D4', 'R'])
  assert.deepEqual(pitches(bar(poule, 2, 10)), ['C3', 'D3', 'C4'])
  assert.equal((poule.match(/<beam number="2">backward hook<\/beam>/g) ?? []).length, 2)

  const rhythm = score('p26-rythme-imitatif')
  assert.equal(part(rhythm, 2), undefined)
  for (const n of [2, 4]) {
    const events = notes(bar(rhythm, 1, n)).map(note => [name(note), value(note, 'duration')])
    assert.deepEqual(events, [['C5', '2'], ['R', '2'], ['C5', '2'], ['R', '1'], ['C5', '1'], ['D5', '8']])
  }
  assert.match(bar(rhythm, 1, 1), /<fingering placement="above">2<\/fingering>\s*<fingering placement="below">3<\/fingering>/)
  const alternate = score('p27-ex01-mains-alternees')
  assert.deepEqual(pitches(bar(alternate, 2, 14)), ['C3', 'D3', 'E3', 'F3', 'R'])
  assert.match(bar(alternate, 1, 14), /<fingering>2<\/fingering>/)
  assert.match(bar(score('p27-ex02-croisements'), 1, 13), /<note print-object="no" print-spacing="yes">\s*<rest\/>/)
  assert.deepEqual(pitches(bar(score('p27-ex03-croisements-accords'), 2, 8)), ['G2', 'R', 'G5', 'R', 'C3', 'E3', 'G3'])

  const sib = score('p28-ex04-sib-majeur')
  assert.deepEqual([1, 2].map(hand => notes(part(sib, hand)!).length), [18, 16])
  for (const [hand, number] of [[1, 3], [2, 2], [2, 4]]) {
    const empty = bar(sib, hand, number)
    assert.equal(notes(empty).length, 0)
    assert.match(empty, /<forward>\s*<duration>8<\/duration>/)
  }
  const repeatedSharp = notes(bar(score('p28-ex05-sol-mineur'), 2, 2))[7]
  assert.equal(name(repeatedSharp), 'F#3')
  assert.doesNotMatch(repeatedSharp, /<accidental>/)
  const passage = score('p28-ex06-passage-pouce-sib')
  assert.deepEqual(pitches(bar(passage, 1, 5)), ['Bb4', 'R', 'D4', 'G4', 'Bb4', 'R'])
  assert.deepEqual(pitches(bar(passage, 2, 5)), ['Bb3', 'R', 'G3', 'R'])
  assert.equal(pitches(bar(score('p28-ex07-passage-pouce-sol'), 2, 7)).at(-1), 'C4')
  const cadences = score('p28-ex08-cadences-accords')
  for (const [number, pitch] of [[1, 'Bb4'], [6, 'G5']] as const) {
    const start = bar(cadences, 1, number)
    const [held] = notes(start)
    const [end] = notes(bar(cadences, 1, number + 1))
    assert.deepEqual([name(held), value(held, 'duration'), name(end), value(end, 'duration')], [pitch, '4', pitch, '2'])
    assert.match(held, /<tie type="start"\/>/)
    assert.match(end, /<tie type="stop"\/>/)
    assert.match(start, /<backup>\s*<duration>4<\/duration>/)
  }
})


test('Essor 30–34 preserves corrected pitches, split voices, repeat pickups and page joins', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-essor')
  const score = (id: string) => fs.readFileSync(path.join(dir, 'scores', `${id}.musicxml`), 'utf8')
  const bar = (id: string, part: number, m: number) => {
    const body = score(id).split(`<part id="P${part}">`)[1].split('</part>')[0]
    const measure = body.match(new RegExp(`<measure number="${m}"[^>]*>([\\s\\S]*?)<\\/measure>`))?.[1]
    assert.ok(measure, `${id} P${part} m${m}`)
    return measure
  }
  const events = (id: string, part: number, m: number) =>
    [...bar(id, part, m).matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/g)].map(([, note]) => {
      const value = (tag: string) => new RegExp(`<${tag}>([^<]+)</${tag}>`).exec(note)?.[1]
      const sign = value('alter') === '-1' ? 'b' : value('alter') === '1' ? '#' : ''
      const pitch = note.includes('<rest') ? 'R' : `${value('step')}${sign}${value('octave')}`
      return `${note.includes('<chord/>') ? '+' : ''}${pitch}:${value('duration')}`
    }).join(' ')
  const merle = 'p30-le-merle', theme = 'p30-theme-en-sol-mineur', miller = 'p30-meunier-tu-dors'
  assert.equal(events(merle, 1, 3), 'F5:1 Bb5:1 D6:1 C6:2 F5:1')
  assert.equal(events(merle, 2, 3), 'F4:1 Bb4:1 D5:1 C5:2 F4:1')
  assert.equal(events(merle, 2, 4), 'Bb4:3 Bb4:1 R:1 R:1')
  assert.equal(events(miller, 1, 7), 'C5:4 C5:4 D5:2 C5:2 A4:4 A4:8')
  assert.doesNotMatch(score(miller), /<repeat direction="forward"/)
  assert.equal(events(theme, 2, 3), 'Bb3:2 D4:2 Eb4:4')
  assert.doesNotMatch(score(theme), /<tie\b/)
  assert.match(bar(theme, 1, 8), /<sound fine="yes"/)
  assert.match(bar(theme, 1, 13), /<words>D\.C\.<\/words>[\s\S]*<sound dacapo="yes"/)
  assert.equal(events('p31-au-loin-dans-la-steppe', 2, 35), 'C4:2 C4:1')
  assert.equal(events('p32-la-caravane', 1, 12), 'R:4 C5:4 G4:8')
  for (const m of [1, 2]) assert.match(bar('p32-prelude-bref', 1, m), /<rest measure="yes"\/>/)
  const adventure = 'p33-la-bonne-aventure'
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  assert.equal(manifest.lessons.find(l => l.id === adventure)?.pageRef, 'PDF 33–34')
  for (const m of [2, 6]) assert.equal(events(adventure, 2, m), 'Bb3:4 +D4:4 R:4')
  assert.equal(events(adventure, 1, 6), 'F4:2 R:2 Bb4:3 C5:1 G4:4')
  assert.match(bar(adventure, 1, 16), /<repeat direction="backward"/)
  assert.equal((bar('p33-sur-le-pont-du-nord', 2, 10).match(/<accent\/>/g) ?? []).length, 3)
  const michel = 'p34-la-mere-michel'
  assert.equal(events(michel, 1, 11), 'D5:3 D5:1 C5:2 Bb4:2')
  assert.equal(events(michel, 1, 12), 'A4:4 R:2 A4:2')
  assert.equal(events(michel, 1, 13), 'C5:3 C5:1 Bb4:2 A4:2')
  assert.equal(events(michel, 2, 12), 'D4:4 +F#4:4 D4:2 +F#4:2 R:2')
  assert.equal(events(michel, 2, 13), 'D4:3 +F#4:3 D4:1 E4:2 F#4:2')
  assert.equal((score('p34-le-cheval-au-galop').match(/<fingering alternate="yes">/g) ?? []).length, 38)
})


test('Essor p39 Poignet 01 keeps printed m7 dotted half and cross-bar triad ties', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores/p39-poignet-01.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part id="P[12]">([\s\S]*?)<\/part>/g)]
  assert.equal(parts.length, 2)
  const bar = (part: number, m: number) => {
    const body = parts[part][1].split(`<measure number="${m}">`)[1].split('</measure>')[0]
    assert.ok(body, `m${m}`)
    return body
  }
  const p1m7 = bar(0, 7)
  assert.match(p1m7, /<step>C<\/step>\s*<octave>6<\/octave>/)
  assert.match(p1m7, /<duration>6<\/duration>[\s\S]*?<type>half<\/type>\s*<dot\/>/)
  assert.doesNotMatch(p1m7, /<rest/)
  for (let m = 8; m <= 13; m++) {
    const kind = m % 2 === 0 ? 'start' : 'stop'
    const notes = [...bar(1, m).matchAll(/<note>([\s\S]*?)<\/note>/g)].map(x => x[1])
    const tones = notes.map(n => /<step>([A-G])<\/step>\s*<octave>(\d)<\/octave>/.exec(n)?.slice(1).join(''))
    assert.deepEqual(tones, ['C3', 'E3', 'G3'], `m${m} triad`)
    for (const n of notes) {
      assert.match(n, /<duration>6<\/duration>/)
      assert.equal((n.match(new RegExp(`<tie type="${kind}"/>`, 'g')) ?? []).length, 1, `m${m} tie`)
      assert.equal((n.match(new RegExp(`<tied type="${kind}"/>`, 'g')) ?? []).length, 1, `m${m} tied`)
    }
  }
  const p2m21 = bar(1, 21)
  const p2m21Notes = [...p2m21.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(x => x[1])
  assert.equal(p2m21Notes.length, 1)
  assert.match(p2m21Notes[0], /<step>C<\/step>\s*<octave>5<\/octave>/)
  assert.match(p2m21Notes[0], /<duration>6<\/duration>[\s\S]*?<type>half<\/type>\s*<dot\/>/)
  assert.doesNotMatch(p2m21Notes[0], /<rest/)
  assert.match(p2m21Notes[0], /<fingering>1<\/fingering>/)
})

test('Essor p36 Ex06 Var m3/m7, Ex07 thumb passage and Ex08 bass corrections', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-essor/scores')
  const varXml = fs.readFileSync(path.join(dir, 'p36-ex06-var.musicxml'), 'utf8')
  const varParts = [...varXml.matchAll(/<part id="P[12]">([\s\S]*?)<\/part>/g)]
  assert.equal(varParts.length, 2)
  for (const part of varParts) {
    const m7 = part[1].split('<measure number="7">')[1].split('</measure>')[0]
    const notes = [...m7.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(x => x[1])
    const third = notes[2]
    assert.match(third, /<step>F<\/step>\s*<alter>1<\/alter>\s*<octave>4<\/octave>/)
    assert.match(third, /<duration>1<\/duration>[\s\S]*?<type>eighth<\/type>/)
    const m3 = part[1].split('<measure number="3">')[1].split('</measure>')[0]
    const m3Notes = [...m3.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(x => x[1])
    assert.match(m3Notes[2], /<step>G<\/step>\s*<octave>4<\/octave>/)
    assert.match(m3Notes[2], /<duration>1<\/duration>[\s\S]*?<type>eighth<\/type>/)
  }
  const ex7 = fs.readFileSync(path.join(dir, 'p36-ex07-passage-pouce-re.musicxml'), 'utf8')
  const ex7Parts = [...ex7.matchAll(/<part id="P[12]">([\s\S]*?)<\/part>/g)]
  assert.equal(ex7Parts.length, 2)
  const ex7Bar = (part: number, n: number) => ex7Parts[part][1].split(`<measure number="${n}">`)[1].split('</measure>')[0]
  for (const n of [5, 7]) {
    const p1Notes = [...ex7Bar(0, n).matchAll(/<note>([\s\S]*?)<\/note>/g)].map(x => x[1])
    assert.equal(p1Notes.length, 8)
    const pitches = p1Notes.map(body => {
      const m = /<step>([A-G])<\/step>(?:\s*<alter>(-?\d)<\/alter>)?\s*<octave>(\d)<\/octave>/.exec(body)!
      return m[1] + (m[2] === '1' ? '#' : '') + m[3]
    })
    assert.deepEqual(pitches.slice(0, 4), ['D5', 'C#5', 'D5', 'E5'])
    assert.deepEqual(pitches.slice(4), ['F#5', 'G5', 'A5', 'B5'])
    assert.ok(p1Notes.every(body => body.includes('<duration>1</duration>') && body.includes('<type>eighth</type>')))
    assert.ok(!p1Notes[1].includes('<accidental>'), 'C#5 stays key-signature only')
  }
  for (const n of [5, 7]) {
    const p2Notes = [...ex7Bar(1, n).matchAll(/<note>([\s\S]*?)<\/note>/g)].map(x => x[1])
    const pitches = p2Notes.map(body => {
      const m = /<step>([A-G])<\/step>(?:\s*<alter>(-?\d)<\/alter>)?\s*<octave>(\d)<\/octave>/.exec(body)!
      return m[1] + (m[2] === '1' ? '#' : '') + m[3]
    })
    assert.deepEqual(pitches, ['D4', 'E4', 'D4', 'C#4', 'B3', 'A3', 'G3', 'F#3'])
  }
  assert.match(ex7Bar(0, 4), /<repeat direction="backward" times="2"\/>/)
  assert.equal((ex7Bar(0, 9).match(/<rest\/>/g) ?? []).length, 1)
  assert.equal((ex7Bar(1, 9).match(/<rest\/>/g) ?? []).length, 1)
  const ex8 = fs.readFileSync(path.join(dir, 'p36-ex08-si-mineur.musicxml'), 'utf8')
  const ex8Parts = [...ex8.matchAll(/<part id="P[12]">([\s\S]*?)<\/part>/g)]
  assert.equal(ex8Parts.length, 2)
  const m = (part: number, n: number) => ex8Parts[part][1].split(`<measure number="${n}">`)[1].split('</measure>')[0]
  const bass = (n: number) => [...m(1, n).matchAll(/<note>([\s\S]*?)<\/note>/g)].map(x => {
    const body = x[1]
    const match = /<step>([A-G])<\/step>(?:\s*<alter>(-?\d)<\/alter>)?\s*<octave>(\d)<\/octave>/.exec(body)
    const pitch = match ? match[1] + (match[2] === '1' ? '#' : match[2] === '-1' ? 'b' : '') + match[3] : 'rest'
    return {
      pitch,
      natural: body.includes('<accidental>natural</accidental>'),
    }
  })
  assert.deepEqual(bass(1), [{ pitch: 'B3', natural: false }, { pitch: 'A#3', natural: false }, { pitch: 'G3', natural: true }, { pitch: 'F#3', natural: false }])
  assert.deepEqual(bass(2)[0], { pitch: 'G3', natural: false })
  assert.deepEqual(bass(3).slice(2), [{ pitch: 'G3', natural: true }, { pitch: 'F#3', natural: false }])
  for (const part of ex8Parts) {
    assert.match(part[1].split('<measure number="2">')[1].split('</measure>')[0], /<barline location="right">\s*<bar-style>light-heavy<\/bar-style>\s*<repeat direction="backward" times="2"\/>/)
    assert.match(part[1].split('<measure number="3">')[1].split('</measure>')[0], /<barline location="left">\s*<bar-style>heavy-light<\/bar-style>\s*<repeat direction="forward"\/>/)
    assert.match(part[1].split('<measure number="6">')[1].split('</measure>')[0], /<barline location="right">\s*<bar-style>light-heavy<\/bar-style>\s*<repeat direction="backward" times="2"\/>/)
    assert.match(part[1].split('<measure number="8">')[1].split('</measure>')[0], /<barline location="right">\s*<bar-style>light-heavy<\/bar-style>/)
  }
})



test('Essor p37 On danse continuation matches scanned pitch and removes false bass tie', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores/p37-on-danse-a-la-cour.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part id="P[12]">([\s\S]*?)<\/part>/g)]
  assert.equal(parts.length, 2)
  const bar = (part: number, n: number) => {
    const body = parts[part][1].split(`<measure number="${n}">`)[1]?.split('</measure>')[0]
    assert.ok(body, `m${n}`)
    return body
  }
  const notes = (body: string) => [...body.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(x => {
    const b = x[1]
    const pm = /<step>([A-G])<\/step>(?:\s*<alter>(-?\d)<\/alter>)?\s*<octave>(\d)<\/octave>/.exec(b)
    return {
      pitch: pm ? `${pm[1]}${pm[2] === '1' ? '#' : pm[2] === '-1' ? 'b' : ''}${pm[3]}` : 'R',
      dur: Number(/<duration>(\d+)<\/duration>/.exec(b)?.[1]),
      ties: [...b.matchAll(/<tie type="(start|stop)"\/>/g)].map(x => x[1]),
      tied: [...b.matchAll(/<tied type="(start|stop)"\/>/g)].map(x => x[1]),
      alter: pm?.[2],
      accidental: /<accidental>([^<]+)<\/accidental>/.exec(b)?.[1],
      fingering: /<fingering>(\d+)<\/fingering>/.exec(b)?.[1],
    }
  })
  const p1 = (n: number) => notes(bar(0, n)).map(x => [x.pitch, x.dur])
  assert.deepEqual(p1(29), [['E5', 1], ['D5', 1], ['C5', 2], ['B4', 2]])
  assert.deepEqual(p1(30), [['D5', 1], ['C5', 1], ['B4', 2], ['A4', 2]])
  assert.deepEqual(p1(31), [['C5', 2], ['B4', 1], ['A4', 1], ['G4', 1], ['F#4', 1]])
  assert.deepEqual(p1(32), [['F#4', 2], ['G4', 4]])
  const p1m32n1 = notes(bar(0, 32))[0]
  assert.equal(p1m32n1.alter, '1')
  assert.equal(p1m32n1.accidental, undefined)
  assert.deepEqual(notes(bar(0, 22)).at(-1)?.ties, ['start'])
  assert.deepEqual(notes(bar(0, 23))[0].ties, ['stop'])
  assert.deepEqual(notes(bar(1, 22)), [{ pitch: 'E4', dur: 6, ties: [], tied: [], alter: undefined, accidental: undefined, fingering: undefined }])
  const p2 = (n: number) => notes(bar(1, n)).map(x => [x.pitch, x.dur])
  assert.deepEqual(p2(23), [['D4', 1], ['B3', 1], ['C4', 1], ['A3', 1], ['D4', 2]])
  assert.equal(notes(bar(1, 23))[0].fingering, '2')
  assert.deepEqual(notes(bar(1, 23))[0].ties, [])
  assert.deepEqual(notes(bar(1, 23))[0].tied, [])
  assert.deepEqual(p2(29), [['C4', 3], ['E4', 1], ['D4', 1], ['C4', 1]])
  assert.deepEqual(p2(30), [['B3', 3], ['D4', 1], ['C4', 1], ['B3', 1]])
  assert.deepEqual(p2(31), [['A3', 1], ['G3', 1], ['D4', 2], ['D3', 2]])
  assert.deepEqual(p2(32), [['G3', 6]])
})



test('Essor p39 Poignet 02 and p38 Mon père hide only unprinted trailing rests while preserving silent timing', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-essor/scores')
  for (const [file, measure, duration] of [['p39-poignet-02.musicxml', 4, '2'], ['p38-mon-pere-ma-donne-un-mari.musicxml', 8, '1']] as const) {
    const xml = fs.readFileSync(path.join(dir, file), 'utf8')
    const parts = [...xml.matchAll(/<part id="P[12]">([\s\S]*?)<\/part>/g)].map(m => m[1])
    assert.equal(parts.length, 2)
    assert.equal((xml.match(/<note print-object="no">/g) ?? []).length, 1)
    const body = parts[1].split(`<measure number="${measure}">`)[1].split('</measure>')[0]
    assert.match(body, new RegExp(`<note print-object="no">\\s*<rest\\s*/>\\s*<duration>${duration}</duration>`))
    assert.match(body, /<note print-object="no">\s*<rest\/>/)
    if (file === 'p39-poignet-02.musicxml') {
      const m2 = parts[1].split('<measure number="2">')[1].split('</measure>')[0]
      assert.match(m2, /<note>\s*<rest\s*\/>\s*<duration>2<\/duration>/)
      assert.match(body, /<repeat direction="backward" times="2"\s*\/>/)
    }
  }
})


test('Essor p35 Patrie lointaine matches scanned right-hand pitches, m12 voice split and left-hand rhythm', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores/p35-patrie-lointaine.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part id="P[12]">([\s\S]*?)<\/part>/g)].map(m => m[1])
  assert.equal(parts.length, 2)
  const bar = (part: number, n: number) => {
    const body = parts[part].split(`<measure number="${n}">`)[1]?.split('</measure>')[0]
    assert.ok(body, `m${n}`)
    return body
  }
  const notes = (body: string) => [...body.matchAll(/<note\b([^>]*)>([\s\S]*?)<\/note>/g)].map(x => {
    const b = x[2]
    const pm = /<step>([A-G])<\/step>(?:\s*<alter>(-?\d)<\/alter>)?\s*<octave>(\d)<\/octave>/.exec(b)
    return {
      pitch: pm ? `${pm[1]}${pm[2] === '1' ? '#' : pm[2] === '-1' ? 'b' : ''}${pm[3]}` : 'R',
      dur: Number(/<duration>(\d+)<\/duration>/.exec(b)?.[1]),
      voice: /<voice>(\d+)<\/voice>/.exec(b)?.[1],
      type: /<type>([^<]+)<\/type>/.exec(b)?.[1],
      chord: /<chord\s*\/>/.test(b),
      hidden: /print-object="no"/.test(x[1]),
      alter: pm?.[2],
      accidental: /<accidental>([^<]+)<\/accidental>/.exec(b)?.[1],
      fingering: /<fingering>(\d+)<\/fingering>/.exec(b)?.[1],
    }
  })
  const p1 = (n: number) => notes(bar(0, n))
  assert.deepEqual(p1(6).map(n => [n.pitch, n.dur]), [['D5', 3], ['G5', 1], ['E5', 2], ['C5', 6], ['B4', 6], ['A4', 6]])
  assert.deepEqual(p1(9).map(n => n.pitch), ['B4', 'A4', 'G4', 'E4'])
  assert.equal(p1(9).at(-1)?.alter, undefined)
  assert.deepEqual(p1(10).map(n => n.pitch), ['B4', 'C5', 'B4', 'A4', 'G4', 'E4'])
  assert.equal(p1(10).at(-1)?.alter, undefined)
  assert.deepEqual(p1(11).map(n => n.pitch), ['B4', 'E5', 'C5', 'B4', 'A4', 'G4', 'G4', 'R'])
  assert.equal(p1(11).at(-1)?.hidden, true)
  assert.equal(p1(11).at(-1)?.dur, 6)
  const m12 = p1(12)
  assert.deepEqual(m12.map(n => [n.voice, n.chord, n.pitch, n.dur, n.hidden]), [
    ['1', false, 'A4', 3, false], ['1', false, 'B4', 1, false], ['1', false, 'A4', 2, false],
    ['1', false, 'G4', 4, false], ['1', false, 'F#4', 2, false],
    ['2', false, 'F#4', 6, false], ['2', false, 'E4', 4, false], ['2', false, 'R', 2, true],
  ])
  assert.equal(m12[4].alter, '1')
  assert.equal(m12[4].accidental, undefined)
  assert.deepEqual(m12.map(n => n.fingering), ['4', undefined, undefined, '3', undefined, '2', '1', undefined])
  const p2 = (n: number) => notes(bar(1, n))
  assert.deepEqual(p2(14).map(n => [n.pitch, n.dur, n.type, n.fingering, n.accidental]), [
    ['E3', 4, 'quarter', '5', undefined], ['B3', 2, 'eighth', '1', undefined],
    ['C4', 4, 'quarter', '3', undefined], ['C#4', 2, 'eighth', '2', 'sharp'],
  ])
  assert.equal((bar(1, 14).match(/<beam\b/g) ?? []).length, 0)
  assert.deepEqual(p2(15).map(n => [n.voice, n.pitch, n.dur]), [['1', 'R', 4], ['1', 'R', 2], ['1', 'F#4', 4], ['1', 'R', 2], ['2', 'E4', 12]])
  assert.equal(p2(15)[2].alter, '1')
  assert.equal(p2(15)[2].accidental, undefined)
  assert.equal(p2(15)[2].fingering, '4')
  assert.equal((xml.match(/print-object="no"/g) ?? []).length, 2)
})


test('Patrie polyphonic fingering occurrences follow attack order and collapsed MIDI unisons', () => {
  const lessons = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/manifest.json'), 'utf8')) as BookManifest
  const lesson = lessons.lessons.find(l => l.id === 'p35-patrie-lointaine')!
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor', lesson.musicXmlPath!), 'utf8')
  const p1Only = xml.slice(0, xml.indexOf('  <part id="P2">')) + '</score-partwise>'
  const g4 = [0, 3, 6, 8, 21, 24, 27, 30, 32.5, 34.5, 43]
  const fsharp4 = [22.5, 33, 35.5]
  for (const collapse of [false, true]) {
    const midis = [
      ...g4.map(beat => [beat, 67]),
      ...(collapse ? [[8, 67]] : []),
      ...fsharp4.map(beat => [beat, 66]),
    ]
    const notes = midis.map(([beat, midi], i) => ({
      id: `n${i}`, noteId: midi, start: beat * 1_000_000, end: beat * 1_000_000 + 100_000,
      velocity: 80, trackId: 0, hand: 'right' as const,
    }))
    const session = createPlaySession(notes, [], createDefaultTrackProperties([0]), {
      mode: 'practice', handSelection: 'right', speed: 100, leadInDuration: 3, zoomPercent: 100, octaveShift: 0,
    })
    applyBookLessonSessionConfig(session, lesson, p1Only)
    const manual = (pitch: number) => session.notes.filter(n => n.noteId === pitch)
      .sort((a, b) => a.start - b.start)
      .map(n => n.fingerSource === 'manual' ? n.finger : null)
    assert.deepEqual(manual(67), [2, 2, 1, null, ...(collapse ? [null] : []), 3, 3, 2, 1, 3, 3, 1])
    assert.deepEqual(manual(66), [null, 2, null])
  }
})


test('Essor p39 Poignet 03 preserves printed alternate left-hand fingerings without changing primary routing', () => {
  const base = path.join(ROOT, 'public/books/methode-rose-essor/scores')
  const xml = fs.readFileSync(path.join(base, 'p39-poignet-03.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part id="P[12]">([\s\S]*?)<\/part>/g)].map(m => m[1])
  assert.equal(parts.length, 2)
  assert.equal([...parts[0].matchAll(/<fingering\b/g)].length, 0)
  assert.equal([...parts[0].matchAll(/<fingering alternate="yes">/g)].length, 0)
  const primary = [...parts[1].matchAll(/<fingering(?: placement="below")?>([1-5])<\/fingering>/g)].map(m => Number(m[1]))
  assert.equal(primary.length, 21)
  const altNotes = [...parts[1].matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m => m[0])
  const mapped = altNotes.map((note, index) => ({ index, primary: /<fingering(?: placement="below")?>([1-5])<\/fingering>/.exec(note)?.[1], alt: /<fingering alternate="yes"(?: placement="below")?>([1-5])<\/fingering>/.exec(note)?.[1] })).filter(x => x.alt !== undefined)
  assert.deepEqual(mapped, [
    { index: 9, primary: '3', alt: '2' }, { index: 10, primary: '2', alt: '1' }, { index: 11, primary: '1', alt: '2' },
    { index: 12, primary: '2', alt: '1' }, { index: 13, primary: '3', alt: '2' }, { index: 21, primary: '4', alt: '2' },
    { index: 24, primary: '3', alt: '1' }, { index: 25, primary: '4', alt: '2' }, { index: 26, primary: '1', alt: '1' },
  ])
  const primaryHints = extractMusicXmlFingerings(xml)
  assert.equal(primaryHints.length, 21)
  assert.deepEqual(primaryHints.map(h => h.finger), primary)
  const p2 = fs.readFileSync(path.join(base, 'p39-poignet-02.musicxml'), 'utf8')
  assert.equal((p2.match(/<fingering\b/g) ?? []).length, 17)
})


test('Essor p40-44 scanned fixes preserve six-bar etude octave, p41 slurs/beams and p44 bass/chords', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/manifest.json'), 'utf8')) as BookManifest
  const p40to44 = manifest.lessons.filter(l => l.musicXmlPath && /^p4[0-4]-/.test(l.id))
  assert.equal(p40to44.length, 19)
  assert.ok(p40to44.every(l => l.passScore === 8))
  const base = path.join(ROOT, 'public/books/methode-rose-essor/scores')
  const read = (name: string) => fs.readFileSync(path.join(base, name), 'utf8')
  const partText = (xml: string, id: 'P1' | 'P2') => new RegExp(`<part id="${id}">([\\s\\S]*?)<\\/part>`).exec(xml)?.[1] ?? ''
  const measureText = (part: string, n: number) => new RegExp(`<measure number="${n}">([\\s\\S]*?)<\\/measure>`).exec(part)?.[1] ?? ''
  const pitches = (xml: string) => [...xml.matchAll(/<step>([A-G])<\/step>(?:\s*<alter>(-?\d+)<\/alter>)?\s*<octave>(\d+)<\/octave>/g)]
    .map(m => `${m[1]}${m[2] === '-1' ? 'b' : m[2] === '1' ? '#' : ''}${m[3]}`)
  const notePitches = (m: string) => [...m.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(x => pitches(x[0])[0] ?? 'R')

  const e40 = read('p40-etude-main-gauche.musicxml')
  const e40Parts = [partText(e40, 'P1'), partText(e40, 'P2')]
  for (const part of e40Parts) assert.equal([...part.matchAll(/<measure number=/g)].length, 6)
  assert.deepEqual(notePitches(measureText(e40Parts[1], 1)), ['D3', 'E3', 'F#3', 'G3', 'A3', 'C#3', 'A3', 'G3'])
  assert.deepEqual(notePitches(measureText(e40Parts[0], 5)), ['A4', 'D5', 'A4', 'C#5', 'G5'])
  assert.deepEqual(notePitches(measureText(e40Parts[0], 6)), ['A4', 'D5', 'F#5', 'R', 'A4', 'D5', 'F#5', 'R', 'A4', 'D5', 'F#5'])
  assert.deepEqual(notePitches(measureText(e40Parts[1], 5)), ['F#3', 'A3', 'G3', 'F#3', 'E3', 'G3', 'C#3', 'F#3'])
  const attacks = measureText(e40Parts[0], 6).split('<note>').slice(1).filter(n => !n.includes('<chord'))
  assert.deepEqual(attacks.map(n => /<beam number="1">(\w+)/.exec(n)?.[1]), ['begin', 'continue', 'end', undefined, undefined])
  assert.deepEqual(notePitches(measureText(e40Parts[1], 6)), ['D3', 'R', 'D4', 'F#4', 'R', 'F#6', 'D6'])
  assert.deepEqual([...measureText(e40Parts[1], 6).matchAll(/<fingering>(\d)<\/fingering>/g)].map(m => Number(m[1])), [4, 2, 2, 4])
  assert.match(measureText(e40Parts[1], 6), /<octave-shift type="down" size="8"\/>[\s\S]*<octave-shift type="stop" size="8"\/>/)

  const e41 = read('p41-andantino-en-fa.musicxml')
  const e41P1 = partText(e41, 'P1'), e41P2 = partText(e41, 'P2')
  assert.equal([...e41P1.matchAll(/<measure number=/g)].length, 53)
  assert.equal([...e41P2.matchAll(/<measure number=/g)].length, 53)
  assert.deepEqual(notePitches(measureText(e41P1, 31)), ['C5', 'E5', 'F5'])
  assert.deepEqual(notePitches(measureText(e41P1, 32)), ['G5', 'A5', 'C6'])
  assert.deepEqual(notePitches(measureText(e41P1, 40)), ['D5', 'C5', 'Bb4', 'A4', 'G4', 'F4'])
  const m40Beams = [...measureText(e41P1, 40).matchAll(/<note>([\s\S]*?)<\/note>/g)].map(n => [...n[1].matchAll(/<beam number="2">(\w+)<\/beam>/g)].map(b => b[1]))
  const digits = measureText(e41P1, 40).split('<note>').slice(1).map(n => /<fingering>(\d)/.exec(n)?.[1] ?? '-')
  assert.equal(digits.join(''), '5---13')
  assert.deepEqual(m40Beams, ['begin', 'continue', 'continue', 'continue', 'continue', 'end'].map(state => [state]))
  for (const n of [31, 32, 33, 34]) {
    const m = measureText(e41P1, n)
    const wedge = n === 31 ? 'crescendo' : n === 32 ? 'stop' : n === 33 ? 'diminuendo' : 'stop'
    assert.match(m, new RegExp(`<wedge type="${wedge}"/>`))
  }
  assert.equal((e41P1.match(/<wedge type="stop"\/>/g) ?? []).length, (e41P1.match(/<wedge type="(?:crescendo|diminuendo)"/g) ?? []).length)
  const m45D5 = measureText(e41P1, 45).match(/<note\b[^>]*>[\s\S]*?<\/note>/)?.[0] ?? ''
  assert.match(m45D5, /<step>D<\/step>[\s\S]*<slur type="stop" number="1"\/>[\s\S]*<fingering>2<\/fingering>/)
  assert.equal((measureText(e41P1, 45).match(/<slur type="start"/g) ?? []).length, 1)
  assert.deepEqual(notePitches(measureText(e41P2, 15)), ['F3', 'A3', 'C4'])
  assert.equal((measureText(e41P2, 15).match(/<slur /g) ?? []).length, 1)
  assert.match(measureText(e41P2, 16), /<slur type="stop" number="1"\/>/)
  for (const part of [e41P1, e41P2]) assert.equal((part.match(/<slur type="start"/g) ?? []).length, (part.match(/<slur type="stop"/g) ?? []).length)

  const ex07 = read('p44-ex07-mib-majeur.musicxml')
  assert.deepEqual(notePitches(measureText(partText(ex07, 'P2'), 2)), ['Eb4', 'D4', 'Eb4', 'D4', 'Eb4', 'F4', 'G4', 'Eb4'])
  assert.deepEqual(notePitches(measureText(partText(ex07, 'P2'), 4)), ['F4', 'G4', 'F4', 'G4', 'F4', 'Eb4', 'D4', 'F4'])
  const ex09 = read('p44-ex09-passage-pouce-mib.musicxml')
  const ex09m9 = measureText(partText(ex09, 'P1'), 9)
  assert.doesNotMatch(ex09m9, /<f\/>/)
  assert.deepEqual(notePitches(ex09m9), ['Eb5', 'R', 'B4', 'G5', 'R'])
  const ex10 = read('p44-ex10-passage-pouce-ut.musicxml')
  const ex10P1 = partText(ex10, 'P1'), ex10P2 = partText(ex10, 'P2')
  assert.deepEqual(notePitches(measureText(ex10P2, 5)).slice(0, 4), ['D3', 'C3', 'D3', 'Eb3'])
  assert.deepEqual(notePitches(measureText(ex10P1, 7)), ['C5', 'R', 'F4', 'Ab4', 'D5'])
  assert.deepEqual(notePitches(measureText(ex10P2, 7)), ['C4', 'R', 'F3'])
  assert.deepEqual(notePitches(measureText(ex10P1, 8)), ['Eb4', 'G4', 'C5', 'F4', 'G4', 'B4'])
})

const read = (id: string) => fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/scores', `${id}.musicxml`), 'utf8')
const bar = (xml: string, hand: number, n: number) => xml.split(`<part id="P${hand}">`)[1].split(`<measure number="${n}">`)[1].split('</measure>')[0]
const fingers = (m: string) => m.split('<note>').slice(1).map(n => /<fingering>(\d)/.exec(n)?.[1] ?? '-').join('')
const pitches = (m: string) => [...m.matchAll(/<step>(.)<\/step>\s*(?:<alter>(-?\d+)<\/alter>\s*)?<octave>(\d)<\/octave>/g)]
    .map(([, step, alter, octave]) => step + (alter === '-1' ? 'b' : alter === '1' ? '#' : '') + octave).join(' ')


test('Essor 45-49 preserves printed voices, bass changes and endings', () => {
  const rose = read('p45-rose-de-mai')
  assert.equal(pitches(bar(rose, 1, 2)), 'G4')
  assert.equal(pitches(bar(rose, 2, 4)), 'G3')
  assert.equal(pitches(bar(rose, 2, 5)), 'G3 D4 G3')
  assert.match(bar(rose, 1, 5), /<backup>[\s\S]*<step>E<\/step>\s*<octave>4<\/octave>[\s\S]*<duration>2<\/duration>\s*<voice>2<\/voice>/)
  assert.equal(pitches(bar(read('p45-la-surprise'), 2, 12)), 'G2 B2 G2 B2 G2 B2')
  const cigognes = read('p46-les-cigognes')
  for (const n of [9, 10, 11, 12]) assert.equal(pitches(bar(cigognes, 2, n)).split(' ')[2], 'G5')
  assert.deepEqual([13, 19, 20, 21, 23, 24, 25].map(n => pitches(bar(cigognes, 2, n))),
    ['E3 C4 F3 C3', 'C3 C4 Bb3', 'A3 C4 F3', 'E3 G3 C4', 'C3 C4 Bb3', 'A3 C4 F3', 'E3 G3 C4 Bb3'])
  assert.doesNotMatch(read('p48-ronde-de-nuit'), /<repeat\b/)
  const etude = read('p48-etude-en-ut-mineur')
  for (const hand of [1, 2]) assert.match(bar(etude, hand, 8), /<bar-style>light-light<\/bar-style>/)
  for (const [n, mark] of [[4, 'fine'], [12, 'dacapo']] as const) {
    const m = bar(etude, 1, n)
    assert.ok(m.indexOf(`<sound ${mark}="yes"`) > m.lastIndexOf('</note>'))
  }
  const bass = bar(read('p49-capriccio-tarentelle'), 2, 18)
  assert.equal(pitches(bass), 'A3')
  assert.match(bass, /<duration>6<\/duration>[\s\S]*<type>half<\/type>\s*<dot\s*\/>/)
  assert.doesNotMatch(bass, /<rest\b/)
})


test('Essor 50-56 preserves printed pitches, rests, ties and repeats', () => {
  assert.equal(pitches(bar(read('p49-trois-petits-bonshommes'), 2, 11)), 'G4 B4 E4 G4')
  assert.equal(pitches(bar(read('p49-trois-petits-bonshommes'), 1, 13)), 'D4 G4 B3')
  const tambourin = read('p50-le-tambourin')
  for (const n of [3, 7, 11, 15]) assert.equal(pitches(bar(tambourin, 1, n)), 'D5 A5 D5 C#5 A5 C#5')
  const shortBars = [...read('p51-notes-graves-elevees').matchAll(/<measure number="6" implicit="yes">([\s\S]*?)<\/measure>/g)].map(m => m[1])
  assert.deepEqual(shortBars.map(m => [...m.matchAll(/<duration>(\d+)<\/duration>/g)].map(d => +d[1])), [[5], [1, 1, 1, 2]])
  assert.equal(pitches(shortBars[1]), 'E2 D2 E2 C2')
  assert.doesNotMatch(shortBars[1], /<rest\b/)
  const passage = read('p52-ex09-passage-pouce-la')
  assert.ok(pitches(bar(passage, 1, 9)).endsWith('D5 E5 G#5'))
  for (const hand of [1, 2]) {
    assert.match(bar(passage, hand, 6), /<repeat direction="backward"/)
    assert.doesNotMatch(bar(passage, hand, 7), /<repeat /)
  }
  const thumb = read('p52-ex10-passage-pouce-fad')
  assert.deepEqual([3, 4, 5].map(n => pitches(bar(thumb, 1, n))), ['F#5 E#5 D5 C#5', 'B4 C#5 D5 E#5', 'F#5 B4 D5 F#5'])
  const canon = read('p53-canon-orlando-de-lassus')
  for (const n of [3, 5]) assert.match(bar(canon, 1, n).split('<note>').at(-1)!, /<slur type="stop"/)
  const furet = read('p53-le-furet-du-bois-joli')
  const marks = (n: number) => bar(furet, 2, n).split('<note>').slice(1).map(note =>
    [...note.matchAll(/<(tie|slur) type="(start|stop)"/g)].map(([, mark, type]) => `${mark}:${type}`).join(' '))
  for (const n of [10, 14]) {
    assert.deepEqual(marks(n), ['tie:start', 'slur:start'])
    assert.deepEqual(marks(n + 1), ['tie:stop', 'slur:stop slur:start', 'slur:stop', ''])
  }
  assert.deepEqual(marks(13), ['', 'slur:start', 'slur:stop', ''])
  for (const n of [12, 16]) {
    const [upper, lower] = bar(furet, 2, n).split(/<backup>\s*<duration>4<\/duration>\s*<\/backup>/)
    assert.equal(pitches(upper), 'D5 C#5 D5 E5')
    assert.deepEqual([...upper.matchAll(/<beam number="1">(\w+)/g)].map(m => m[1]), ['begin', 'continue', 'continue', 'end'])
    assert.equal(pitches(lower), 'A4 A4')
    assert.match(lower, /<tie type="start"[\s\S]*<tie type="stop"[\s\S]*<rest/)
  }
  assert.match(bar(furet, 2, 12), /<fingering>2<\/fingering>/)
  assert.equal(pitches(bar(read('p54-divertissement-en-la'), 2, 13)), 'D4 C#4 B3 A3 G#3 F#3')
  const tartine = read('p55-la-tartine-de-beurre')
  const playback = read('p55-la-tartine-de-beurre-play')
  for (const hand of [1, 2]) {
    for (let n = 1; n <= 36; n++) {
      const original = bar(tartine, hand, n)
      const first = bar(playback, hand, n > 28 ? n + 8 : n)
      assert.equal(pitches(first), pitches(original))
      if (n < 21 || n > 28) continue
      const second = bar(playback, hand, n + 8)
      assert.equal(pitches(second), pitches(original).replace(/\d/g, octave => String(Number(octave) + 1)))
      assert.match(first, /<note dynamics="100">/)
      assert.match(second, /<note dynamics="38">/)
      assert.doesNotMatch(first + second, /<repeat /)
    }
    for (const n of [9, 12]) assert.match(bar(playback, hand, n), /<repeat /)
  }
  for (const xml of [tartine, playback]) {
    for (const n of [15, 19]) assert.equal(bar(xml, 1, n).match(/<grace slash="yes"\s*\/>/g)?.length, 3)
  }
  const beamedGraces = [...tartine.matchAll(/<note>\s*<grace\s*\/>([\s\S]*?)<\/note>/g)].filter(m => m[1].includes('<beam '))
  assert.equal(beamedGraces.length, 94)
  for (const [, note] of beamedGraces) {
    assert.match(note, /<type\b[^>]*>16th<\/type>/)
    assert.deepEqual([...note.matchAll(/<beam number="(\d+)"/g)].map(m => m[1]), ['1', '2'])
  }
  for (const n of [4, 32]) assert.equal(pitches(bar(tartine, 1, n)), 'F6 E6 D6 C6 B5 A5 G5 F5 E5 D5')
  for (const n of [6, 34]) assert.equal(pitches(bar(tartine, 1, n)), 'D5 E5 F5 G5 A5 B5 C6 D6')
  assert.equal(pitches(bar(tartine, 2, 36)), 'C4 E4 G4 C5 G5 C6')
  const crossing = read('p56-ex03-croisement')
  for (const n of [3, 4]) assert.equal(pitches(bar(crossing, 1, n)), 'A#4 C#5 F#5')
  assert.equal(pitches(bar(crossing, 2, 5)), 'C5 E5 G5')
  const rossignol = read('p56-ex05-le-rossignol')
  for (const hand of [1, 2]) {
    const repeats = Array.from({ length: 36 }, (_, i) => i + 1).filter(n => bar(tartine, hand, n).includes('<repeat '))
    assert.deepEqual(repeats, [9, 12, 21, 28])
    assert.match(bar(rossignol, hand, 5).split('</note>')[0], /<slur type="stop"/)
  }
  const zebra = read('p56-ex06-le-zebre')
  for (const n of [3, 4, 5, 6]) {
    assert.equal(pitches(bar(zebra, 1, n)), n < 5 ? 'D5 A5 D5 A5 D5 G5 D5 G5' : 'A4 D5 A4 D5 A4 C5 A4 C5')
    assert.equal(pitches(bar(zebra, 2, n)), (n < 5 ? 'C5 E5 ' : 'E4 G4 ').repeat(4).trim())
  }
})


test('Essor 4-7 keeps hand cues, page join, changed bass registers and slur ends', () => {
  const prelude = read('ex06-petit-prelude')
  for (const n of [1, 5]) assert.match(bar(prelude, 1, n), />m\.d\.<\/words>/)
  assert.match(bar(prelude, 2, 1), />m\.g\.<\/words>/)
  assert.match(bar(read('ex07-coucou'), 1, 2), />Echo<\/words>/)
  const lullaby = read('berceuse')
  for (const n of [7, 16]) assert.match(bar(lullaby, 1, n), />poco ritenuto<\/words>/)
  assert.deepEqual([...bar(lullaby, 2, 1).matchAll(/<fingering placement="above">(\d)/g)].map(m => m[1]), ['1', '3', '5'])
  assert.match(bar(lullaby, 2, 16), /<slur type="start"[\s\S]*<slur type="stop"/)
  const story = read('il-etait-une-fois')
  assert.deepEqual([13, 14].map(n => pitches(bar(story, 1, n))), ['A4 B4 C5 D5', 'E5'])
  assert.deepEqual([13, 14, 15, 18, 20, 22, 23].map(n => pitches(bar(story, 2, n))),
    ['A3', 'A3 B3 C4 D4', 'E4 D4 E4', 'A3 B3 C4 E4', 'A3 B3 C4 E4', 'A2 B2 C3 D3', 'E3 G#3'])
  for (const n of [8, 25]) for (const hand of [1, 2]) assert.match(bar(story, hand, n), /<bar-style>light-light<\/bar-style>/)
  for (const n of [23, 30, 31, 32]) assert.match(bar(story, 1, n), /<slur type="start"[\s\S]*<slur type="stop"/)
  const bells = read('carillon')
  assert.match(bar(bells, 1, 9), /<wedge type="diminuendo"[\s\S]*<step>C<\/step>[\s\S]*<wedge type="stop"[\s\S]*<rest/)
  const playback = read('berceuse-play')
  for (const hand of [1, 2]) {
    for (let n = 1; n <= 24; n++) assert.equal(fingers(bar(playback, hand, n)), fingers(bar(lullaby, hand, (n - 1) % 16 + 1)))
  }
  assert.equal(pitches(bar(bells, 1, 8)), 'G5 C6 A5 D6 G5 C6 C5')
  assert.equal(pitches(bar(bells, 2, 8)), 'E5 D5 E5 C4')
  assert.equal(pitches(bar(bells, 2, 9)), 'C3')
  const serenite = read('serenite')
  assert.match(bar(serenite, 2, 1), /<slur type="start"/)
  assert.match(bar(serenite, 1, 4), /<tie type="stop"[\s\S]*<slur type="stop"/)
})


test('Essor 8 Dissonances swells twice, then fades in bar 5', () => {
  const xml = read('p08-ex10-dissonances')
  for (const n of [1, 2]) assert.match(bar(xml, 1, n), /<wedge type="crescendo"/)
  assert.match(bar(xml, 1, 5), /<wedge type="diminuendo"/)
  for (const hand of [1, 2]) assert.match(bar(xml, hand, 8), /<repeat direction="backward" times="3"/)
})


test('Essor 9-12 keeps printed beams, repeats, pitches and finger positions', () => {
  const bourree = read('p09-bourree-dauvergne')
  const andantino = read('p10-andantino-clementi')
  const choux = read('p10-savez-vous-planter-les-choux')
  const treble = read('p11-legato-staccato-1-2')
  const bass = read('p11-legato-staccato-3-4')
  for (const hand of [1, 2]) {
    assert.equal(bar(bourree, hand, 2).match(/<beam number="2">/g)?.length, 6)
    assert.match(bar(andantino, hand, 8), /<repeat direction="backward"/)
    for (const n of [9, 24]) assert.doesNotMatch(bar(andantino, hand, n), /<repeat /)
    for (const n of [3, 4]) assert.equal(pitches(bar(treble, hand, n)), 'C4 E4 D4 F4 E4 G4 F4 D4')
    for (const n of [5, 11]) assert.equal(pitches(bar(bass, hand, n)).split(' ')[3], 'A3')
    for (const n of [6, 7, 8, 9]) {
      const notes = bar(treble, hand, n).split('<note>').slice(1)
      for (const i of [1, 5]) assert.match(notes[i], /<staccato/)
    }
  }
  assert.equal(pitches(bar(andantino, 2, 16)), 'C3')
  for (const n of [2, 6]) assert.equal(pitches(bar(choux, 2, n)), 'C3 E3 A3')
  assert.equal(pitches(bar(choux, 2, 8)), 'C3 E3 G3 C5')
  const bavardage = read('p11-bavardage')
  for (const n of [2, 4, 6, 8]) assert.equal(fingers(bar(bavardage, 2, n)), '31--')
  const parallel = read('p12-ex07-fa-majeur')
  assert.equal(pitches(bar(parallel, 1, 5)), 'F4 A4 C5 A4 G4 A4 Bb4 C5')
  assert.equal(pitches(bar(parallel, 2, 5)), 'F3 A3 C4 A3 G3 A3 Bb3 C4')
  const thumb = read('p12-ex09-passage-pouce-fa')
  assert.equal(fingers(bar(thumb, 1, 5)), '31--14--')
  assert.equal(fingers(bar(thumb, 2, 3)), '121--1--')
})


test('Essor 14-17 preserves the three passes, phrase ends and printed rests', () => {
  const id = 'p14-la-tour-prends-garde'
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-essor/manifest.json'), 'utf8')) as BookManifest
  assert.equal(manifest.lessons.find(l => l.id === id)?.playbackMusicXmlPath, `scores/${id}-play.musicxml`)
  const display = read(id)
  const play = read(`${id}-play`)
  assert.match(display, /D\.C\. — 3 fois/)
  assert.equal(play.match(/<repeat direction="backward" times="3"/g)?.length, 2)
  assert.equal(play.replace(/ +<repeat direction="backward" times="3"\/>\r?\n/g, ''), display.replace(/ +<sound dacapo="yes"\/>\r?\n/, ''))
  const jeux = read('p15-jeux-de-lumiere')
  for (const n of [2, 10, 12, 13, 14]) {
    const notes = bar(jeux, 1, n).split('<note>').slice(1)
    assert.match(notes[1], /<slur type="stop"/)
    assert.doesNotMatch(notes[2], /<slur/)
  }
  for (const xml of [jeux, read('p16-maree-montante')]) assert.match(bar(xml, 2, 1), /<rest measure="yes"\s*\/>/)
  for (const hand of [1, 2]) {
    for (const n of [2, 6]) assert.match(bar(read('p15-ex03-notes-pointees-sol'), hand, n), /<bar-style>light-light<\/bar-style>/)
    const scale = read('p16-etude-en-forme-de-gamme')
    for (const n of [6, 7, 8, 9]) assert.match(bar(scale, hand, n), /<note print-object="no">\s*<rest/)
  }
  assert.equal(pitches(bar(read('p17-allegro-moderato-clementi'), 1, 23)), 'C6 E5 C6 E5 C6')
})


test('Book fingering follows the MIDI repeat count without changing printed hints', () => {
  const paris = read('p14-a-paris')
  const rightA = (attacks?: number) => extractMusicXmlFingerings(paris, attacks === undefined ? undefined : () => attacks)
    .filter(h => h.partIndex === 0 && h.pitch === 69).map(h => [h.occurrence, h.finger])
  assert.deepEqual(rightA(), [[7, 1]])
  assert.deepEqual(rightA(10), [[7, 1]])
  assert.deepEqual(rightA(18), [[15, 1]])
  const tour = extractMusicXmlFingerings(read('p14-la-tour-prends-garde-play'), () => 21)
  const opening = tour.filter(h => h.partIndex === 0 && h.pitch === 69 && h.finger === 3)
  assert.deepEqual(opening.map(h => h.occurrence), [0, 7, 14])
})


test('Essor 18–22 matches anacrusis, bass chords, ottava and repeat boundaries', () => {
  const maman = read('p18-ah-vous-dirai-je-maman')
  assert.equal(maman.match(/<measure number="1" implicit="yes">/g)?.length, 2)
  assert.equal(pitches(bar(maman, 1, 14)), 'C5 G5 C6')
  assert.equal(fingers(bar(maman, 1, 14)), '-2-')
  const marjolaine = read('p18-la-marjolaine')
  assert.equal(pitches(bar(marjolaine, 2, 6)), 'D4 E4 Bb3')
  for (const hand of [1, 2]) assert.doesNotMatch(bar(marjolaine, hand, 12), /<duration>3</)
  const cadences = read('p19-ex05-cadences-accords')
  assert.equal(cadences.match(/<fermata type="inverted"/g)?.length, 2)
  assert.equal(cadences.match(/<tied /g)?.length, 4)
  assert.doesNotMatch(cadences, /<slur /)
  assert.match(bar(read('p20-petit-canon'), 1, 1), /<rest measure="yes"/)
  const minuet = read('p21-minuetto-rameau')
  assert.match(bar(minuet, 2, 8), /<rest[\s\S]*<wedge type="crescendo"/)
  assert.equal(pitches(bar(minuet, 2, 15)), 'C3 G3 G2')
  assert.match(bar(minuet, 1, 24), /<slur type="stop"/)
  const bells = read('p22-clochettes-alpes-suisses')
  assert.equal(pitches(bar(bells, 2, 2)), 'G5 B5')
  assert.equal(pitches(bar(bells, 2, 3)), 'G3 B3 D4 F#3 C4 D4')
  assert.equal(pitches(bar(bells, 2, 19)), 'G3 B3 D4 G4 B4 D5')
  assert.equal(pitches(bar(bells, 1, 10)), 'G5 B6 A6 G6 D5')
  assert.match(bar(bells, 1, 10), /<repeat direction="forward"[\s\S]*<rest[\s\S]*<octave-shift type="down"/)
  assert.match(bar(bells, 1, 17), /<repeat direction="backward"/)
  for (const n of [13, 14]) {
    assert.deepEqual([...bar(bells, 1, n).matchAll(/<wedge type="(\w+)"/g)].map(m => m[1]), ['crescendo', 'stop', 'diminuendo', 'stop'])
  }
  const daisy = read('p22-la-marguerite')
  assert.equal(pitches(bar(daisy, 1, 7)), 'E5 D5 A4 B4')
  assert.equal(pitches(bar(daisy, 2, 7)), 'G3 D4 F4')
})


test('Essor 24–26 preserves the last bass turn, six eighths and printed system break', () => {
  assert.equal(pitches(bar(read('p24-chacun-son-tour'), 2, 6)), 'B3 D4 G3')
  const phrase = bar(read('p24-conversation'), 1, 2)
  assert.equal(pitches(phrase), 'G5 F#5 E5 F#5 G5 A5')
  assert.equal(phrase.match(/<duration>1<\/duration>/g)?.length, 6)
  assert.equal(fingers(phrase), '3--2--')
  assert.match(bar(read('p26-invention-a-deux-voix'), 1, 7), /<print new-system="yes"/)
})


test('Essor 45–47 keeps printed directions without changing notes', () => {
  const surprise = bar(read('p45-la-surprise'), 1, 12)
  assert.equal(surprise.split('<wedge type="crescendo"')[0].match(/<note>/g)?.length, 2)
  const ending = read('p46-les-cigognes').split('<part id="P1">')[1]
    .split('<measure number="26" implicit="yes">')[1].split('</measure>')[0]
  assert.match(ending, /<\/note>\s*<direction[\s\S]*<words>D\.C\.<\/words>[\s\S]*<sound dacapo="yes"/)
  const molto = bar(read('p47-ex04-molto-sostenuto'), 1, 1)
  assert.match(molto, /<words>Molto sostenuto<\/words>[\s\S]*<sound tempo="66"/)
  assert.doesNotMatch(molto, /<metronome/)
})


test('Déliateur replacement bundle contains all 682 MusicXML files, manifest.csv, and clean p4.2/p4.3 2-part splits', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const scoresDir = path.join(dir, 'scores')
  const csvPath = path.join(dir, 'manifest.csv')
  assert.ok(fs.existsSync(csvPath), 'manifest.csv exists')
  const files = fs.readdirSync(scoresDir).filter(f => f.endsWith('.musicxml')).sort()
  assert.equal(files.length, 682, 'all 682 MusicXML files preserved in scores/')
  const csvRows = fs.readFileSync(csvPath, 'utf8').split(/\r?\n/).filter(line => line.trim().length > 0)
  const csvFiles = new Set(csvRows.slice(1).map(line => line.split(',')[0].replace(/^"|"$/g, '')))
  assert.equal(csvFiles.size, 682, 'manifest.csv covers all 682 MusicXML files')
  for (const file of files) {
    assert.ok(csvFiles.has(file), `${file}: present in manifest.csv`)
    const xml = fs.readFileSync(path.join(scoresDir, file), 'utf8')
    assert.ok(xml.includes('<score-partwise') && xml.includes('</score-partwise>'), `${file}: well-formed wrapper`)
    assert.match(file, /^p\d+\.\d+-[a-z0-9-]+\.musicxml$/, `${file}: matches p{page}.{idx}-{slug}.musicxml`)
  }
  for (const file of ['p4.2-tenues-deux-mains.musicxml', 'p4.3-tenues-grandes-mains.musicxml']) {
    const xml = fs.readFileSync(path.join(scoresDir, file), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1])
    assert.equal(parts.length, 2, `${file}: split into 2 parts`)
    assert.ok(!xml.includes('<staff>') && !xml.includes('<staves>'), `${file}: no leftover grand-staff tags`)
    for (const part of parts) {
      assert.equal((part.match(/<measure\b/g) ?? []).length, 16)
      assert.equal((part.match(/<pitch>/g) ?? []).length, 122)
      assert.equal((part.match(/<type>whole<\/type>/g) ?? []).length, 16)
      assert.equal((part.match(/<fingering\b/g) ?? []).length, 164)
    }
  }
})

test('Déliateur single-pass alternating lessons route RH above and LH below fingerings cleanly', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  const stepMap: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
  for (const id of ['p4.1-tenues-cinq-doigts', 'p5.1-legato-loure']) {
    const lesson = manifest.lessons.find(item => item.id === id)!
    const xml = fs.readFileSync(path.join(dir, lesson.musicXmlPath!), 'utf8')
    const pitched = [...xml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
      .map(m => m[1])
      .filter(n => /<pitch>/.test(n) && !/<tie\b[^>]*type="stop"/i.test(n))
    const toMidi = (n: string) => {
      const step = /<step>([A-G])<\/step>/.exec(n)![1]
      const oct = Number(/<octave>(\d+)<\/octave>/.exec(n)![1])
      const alter = Number(/<alter>(-?\d+)<\/alter>/.exec(n)?.[1] ?? 0)
      return (oct + 1) * 12 + stepMap[step] + alter
    }
    const baseNotes = pitched.map((n, i) => ({
      id: `${id}-${i}`,
      noteId: toMidi(n),
      start: i * 1000,
      end: i * 1000 + 500,
      velocity: 80,
      trackId: 0,
      hand: 'right' as const,
    }))
    for (const [hand, placement] of [['right', 'above'], ['left', 'below']] as const) {
      const session = createPlaySession(baseNotes.map(n => ({ ...n })), [], createDefaultTrackProperties([0]), {
        mode: 'practice',
        handSelection: hand,
        speed: 100,
        leadInDuration: 0,
        zoomPercent: 100,
        octaveShift: 0,
      })
      applyBookLessonSessionConfig(session, lesson, xml)
      assert.ok(session.notes.every(n => n.hand === hand), `${id} ${hand}: hand routed`)
      const expectedFingers = pitched.map(n => {
        const m = new RegExp(`<fingering\\b[^>]*placement="${placement}"[^>]*>\\s*([1-5])`, 'i').exec(n)
        return m ? Number(m[1]) : null
      })
      assert.ok(expectedFingers.some(f => f !== null), `${id} ${hand}: has printed fingerings`)
      assert.deepEqual(session.notes.map(n => n.finger), expectedFingers, `${id} ${hand}: exact finger routing`)
    }
  }
})

test('Déliateur expanded variants and late-book scores preserve full 2-part notation and fingerings', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  for (const id of [
    'p25.5-gamme-sol-majeur-a-la-6e-variante-doigte-2',
    'p78.2-extension-6-variante-a',
    'p102.1-exercice-alterations-42',
    'p104.2-exercices-memoire-1',
    'p105.11-memoire-20',
  ]) {
    const lesson = manifest.lessons.find(item => item.id === id)!
    assert.ok(lesson, `${id} present in manifest`)
    const xml = fs.readFileSync(path.join(dir, lesson.musicXmlPath!), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1])
    assert.equal(parts.length, 2, `${id}: 2 parts`)
    assert.ok((xml.match(/<fingering\b/g) ?? []).length > 0, `${id}: has fingerings`)
    assert.ok(!/<words>\s*etc\.?\s*<\/words>/i.test(xml), `${id}: expanded without truncated etc.`)
  }
})
