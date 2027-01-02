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
    if (['kind', 'tone', 'diagramId', 'level', 'imagePath'].some(k => at.endsWith(`.${k}`)) || at.endsWith('.ordered')) assert.equal(target, source, `${locale}: structural value ${at}`)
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
    assert.equal(lessons.reduce((n, x) => n + (x.theoryBlocks?.length ?? 0), 0), 112, `${locale}: theory blocks`)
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
        assert.ok(id === 'methode-rose-deliateur' && (lesson.id === 'p4.1-tenues-cinq-doigts' || lesson.id === 'p5.1-legato-loure'))
        assert.deepEqual(lesson.trackRoles?.map(role => role.role), ['right'], `${id}: ${lesson.id} single printed part`)
        assert.equal(scoreParts.length, 1, `${lesson.id}: one source staff`)
        assert.ok(lesson.allowedHands?.includes('left') && lesson.allowedHands.includes('right') && lesson.allowedHands.includes('both'))
      } else if (
        (id === 'methode-rose-deliateur' && [
          'p3.1-tenues-main-droite',
          'p3.2-tenues-main-gauche',
          'p13.8-changements-de-doigts-trille',
          'p70.10-arpeges-4-notes-5-a',
          'p70.10-arpeges-4-notes-5-b',
          'p70.11-arpeges-4-notes-6-a',
          'p70.11-arpeges-4-notes-6-b',
        ].includes(lesson.id)) ||
        (id === 'methode-rose-essor' && [
          'p35.0-notes-graves-elevees-tableau',
          'p35.1-1-notes-graves',
          'p35.2-2-notes-elevees',
          'p51.1-1-notes-graves',
          'p51.2-2-notes-elevees',
          'p56.5-le-rossignol-a',
          'p56.5-le-rossignol-b',
        ].includes(lesson.id))
      ) {
        const hand = lesson.defaultHand
        assert.ok(hand === 'left' || hand === 'right', `${id}: ${lesson.id} single-hand defaultHand`)
        assert.deepEqual(lesson.trackRoles?.map(role => role.role), [hand], `${id}: ${lesson.id} single-hand role`)
        assert.deepEqual(lesson.allowedHands, [hand], `${id}: ${lesson.id} allowedHands`)
        assert.equal(scoreParts.length, 1, `${id}: ${lesson.id} single-hand score has 1 part`)
      } else {
        assert.deepEqual(lesson.trackRoles?.map(role => role.role), ['right', 'left'], `${id}: ${lesson.id} hand roles`)
        assert.equal(scoreParts.length, 2, `${id}: ${lesson.id} two parts`)
      }
      assert.equal(lesson.passScore, 8, `${id}: ${lesson.id} pass threshold`)
    }
  }
  const deliateur = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8')) as BookManifest
  assert.equal(deliateur.lessons.length, 684)
  assert.equal(deliateur.lessons.filter(l => l.musicXmlPath).length, 657)
  assert.equal(deliateur.lessons.filter(l => l.type === 'theory').length, 27)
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



test('Déliateur rhythm-syncopation theory structure remains intact', () => {
  const del = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8')) as BookManifest
  const sync = del.lessons.find(l => l.id === 'rhythm-syncopation')!
  assert.equal(sync.title, 'Tiết tấu và đảo phách')
  assert.ok((sync.theoryBlocks?.length ?? 0) >= 2)
  assert.ok(sync.theoryBlocks?.some(b => b.kind === 'callout'))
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


test('Essor (7) replacement bundle contains all 197 verified MusicXML files, manifest.csv, clean 2-part splits and solo routing', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-essor')
  const scoresDir = path.join(dir, 'scores')
  const csvPath = path.join(dir, 'manifest.csv')
  assert.ok(fs.existsSync(csvPath), 'Essor manifest.csv exists')
  const files = fs.readdirSync(scoresDir).filter(f => f.endsWith('.musicxml')).sort()
  assert.equal(files.length, 197, 'all 197 verified Essor MusicXML files present')
  const csvRows = fs.readFileSync(csvPath, 'utf8').split(/\r?\n/).filter(line => line.trim().length > 0)
  const csvFiles = new Set(csvRows.slice(1).map(line => line.split(',')[0].replace(/^"|"$/g, '')))
  assert.equal(csvFiles.size, 197, 'Essor manifest.csv covers all 197 MusicXML files')
  for (const file of files) {
    assert.ok(csvFiles.has(file), `${file}: present in Essor manifest.csv`)
    assert.match(file, /^p\d+\.\d+-[a-z0-9-]+\.musicxml$/, `${file}: matches p{page}.{idx}-{slug}.musicxml`)
    const xml = fs.readFileSync(path.join(scoresDir, file), 'utf8')
    assert.ok(xml.includes('<score-partwise') && xml.includes('</score-partwise>'), `${file}: valid wrapper`)
    assert.ok(!/<staves>/.test(xml) && !/<staff>[2-9]\d*<\/staff>/.test(xml), `${file}: zero leftover grand-staff tags`)
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  assert.equal(manifest.chapters.length, 13, 'all 13 Essor chapters preserved')
  assert.equal(manifest.lessons.length, 211, 'Essor total = 197 playable + 14 theory')
  assert.equal(manifest.lessons.filter(l => l.musicXmlPath).length, 197, '197 playable Essor lessons')
  assert.equal(manifest.lessons.filter(l => l.type === 'theory').length, 14, '14 Essor theory/handbook guides preserved')
  const soloExpect: Array<[string, 'left' | 'right']> = [
    ['p35.0-notes-graves-elevees-tableau', 'left'],
    ['p35.1-1-notes-graves', 'left'],
    ['p35.2-2-notes-elevees', 'left'],
    ['p51.1-1-notes-graves', 'left'],
    ['p51.2-2-notes-elevees', 'right'],
    ['p56.5-le-rossignol-a', 'right'],
    ['p56.5-le-rossignol-b', 'left'],
  ]
  for (const [id, hand] of soloExpect) {
    const lesson = manifest.lessons.find(l => l.id === id)!
    assert.ok(lesson, `${id}: present in Essor manifest`)
    assert.equal(lesson.defaultHand, hand, `${id}: defaultHand = ${hand}`)
    assert.deepEqual(lesson.allowedHands, [hand], `${id}: allowedHands = [${hand}]`)
    assert.deepEqual(lesson.trackRoles?.map(r => r.role), [hand], `${id}: trackRoles = [${hand}]`)
    const xml = fs.readFileSync(path.join(dir, lesson.musicXmlPath!), 'utf8')
    assert.equal([...xml.matchAll(/<part\s+id="[^"]+">/g)].length, 1, `${id}: 1 part`)
  }
  for (const id of ['p3.1-tonalites-ut-majeur', 'p4.3-6-petit-prelude', 'p51.0-notes-graves-elevees-tableau', 'p56.1-la-gamme-par-tons', 'p56.6-le-zebre']) {
    const lesson = manifest.lessons.find(l => l.id === id)!
    assert.ok(lesson, `${id}: present in Essor manifest`)
    const xml = fs.readFileSync(path.join(dir, lesson.musicXmlPath!), 'utf8')
    assert.equal([...xml.matchAll(/<part\s+id="[^"]+">/g)].length, 2, `${id}: clean 2-part split`)
    assert.deepEqual(lesson.trackRoles?.map(r => r.role), ['right', 'left'], `${id}: right/left roles`)
  }
  for (let i = 1; i <= 7; i++) {
    assert.ok(manifest.lessons.some(l => l.id === `p12.1-7-tonalites-fa-majeur-articulation-${i}`), `p12.1 articulation ${i}`)
  }
  for (const v of ['a', 'b', 'c', 'd', 'e', 'f']) {
    assert.ok(manifest.lessons.some(l => l.id === `p44.2-8-tonalites-ut-mineur-var-${v}`), `p44.2 var ${v}`)
  }
})


test('Déliateur replacement bundle contains all 684 MusicXML files, manifest.csv, and clean p4.2/p4.3 2-part splits', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const scoresDir = path.join(dir, 'scores')
  const csvPath = path.join(dir, 'manifest.csv')
  assert.ok(fs.existsSync(csvPath), 'manifest.csv exists')
  const files = fs.readdirSync(scoresDir).filter(f => f.endsWith('.musicxml')).sort()
  assert.equal(files.length, 684, 'all 684 MusicXML files preserved in scores/')
  const csvRows = fs.readFileSync(csvPath, 'utf8').split(/\r?\n/).filter(line => line.trim().length > 0)
  const csvFiles = new Set(csvRows.slice(1).map(line => line.split(',')[0].replace(/^"|"$/g, '')))
  assert.equal(csvFiles.size, 684, 'manifest.csv covers all 684 MusicXML files')
  for (const file of files) {
    assert.ok(csvFiles.has(file), `${file}: present in manifest.csv`)
    const xml = fs.readFileSync(path.join(scoresDir, file), 'utf8')
    assert.ok(xml.includes('<score-partwise') && xml.includes('</score-partwise>'), `${file}: well-formed wrapper`)
    assert.match(file, /^p\d+\.\d+-[a-z0-9-]+\.musicxml$/, `${file}: matches p{page}.{idx}-{slug}.musicxml`)
    assert.ok(!/<staves>/.test(xml) && !/<staff>[2-9]\d*<\/staff>/.test(xml), `${file}: zero leftover grand-staff tags`)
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

test('Déliateur theory lessons all have content and all figure illustrations exist on disk', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  const theoryLessons = manifest.lessons.filter(l => l.type === 'theory')
  assert.equal(theoryLessons.length, 27, 'all 27 Déliateur theory lessons present')
  for (const lesson of theoryLessons) {
    assert.ok((lesson.theoryBlocks?.length ?? 0) >= 1, `${lesson.id}: has theoryBlocks`)
  }
  const figureRefs: string[] = []
  const byLesson = new Map<string, number>()
  for (const lesson of theoryLessons) {
    for (const block of lesson.theoryBlocks ?? []) {
      if (block.kind === 'figures') {
        assert.ok(block.items.length >= 1, `${lesson.id}: figures block non-empty`)
        for (const item of block.items) {
          assert.ok(item.imagePath.endsWith('.webp'), `${lesson.id}: ${item.imagePath} is webp`)
          const fp = path.join(dir, item.imagePath)
          assert.ok(fs.existsSync(fp), `${lesson.id}: missing image ${item.imagePath}`)
          assert.ok(fs.statSync(fp).size > 1000, `${lesson.id}: non-empty image ${item.imagePath}`)
          figureRefs.push(item.imagePath)
          byLesson.set(lesson.id, (byLesson.get(lesson.id) ?? 0) + 1)
        }
      }
    }
  }
  assert.equal(figureRefs.length, 10, '10 enhanced illustrations referenced across p16/p17/p18')
  assert.equal(byLesson.get('p16-poignet-decontraction-guide'), 3)
  assert.equal(byLesson.get('p17-poignet-rebondissement-guide'), 2)
  assert.equal(byLesson.get('p18-passage-pouce-guide'), 5)
})

test('Méthode Rose p.4 instrument SVGs and Essor 14 handbook guides are complete and valid', () => {
  const mrDir = path.join(ROOT, 'public/books/methode-rose')
  const mr = JSON.parse(fs.readFileSync(path.join(mrDir, 'manifest.json'), 'utf8')) as BookManifest
  const intro = mr.lessons.find(l => l.id === 'intro-history')!
  const mrFigs = intro.theoryBlocks?.find(b => b.kind === 'figures')
  assert.ok(mrFigs && mrFigs.kind === 'figures', 'Méthode Rose intro-history has figures block')
  assert.deepEqual(mrFigs.items.map(i => i.imagePath), [
    'images/p04-epinette.svg',
    'images/p04-clavecin.svg',
    'images/p04-pianoforte.svg',
  ])
  for (const item of mrFigs.items) {
    const svg = fs.readFileSync(path.join(mrDir, item.imagePath), 'utf8')
    assert.ok(svg.includes('<svg') && svg.includes('</svg>'), `${item.imagePath}: valid SVG wrapper`)
    assert.ok(!/<text\b/i.test(svg), `${item.imagePath}: zero baked-in SVG text`)
  }

  const esDir = path.join(ROOT, 'public/books/methode-rose-essor')
  const es = JSON.parse(fs.readFileSync(path.join(esDir, 'manifest.json'), 'utf8')) as BookManifest
  const esTheory = es.lessons.filter(l => l.type === 'theory')
  assert.equal(es.lessons.length, 211, 'Essor total lessons = 211 (197 practice + 14 guides)')
  assert.equal(es.lessons.filter(l => l.musicXmlPath).length, 197, 'Essor practice scores = 197')
  assert.equal(esTheory.length, 14, 'Essor has 14 theory/handbook guides')
  for (const lesson of esTheory) {
    assert.ok((lesson.theoryBlocks?.length ?? 0) >= 2, `${lesson.id}: substantive guide blocks`)
  }
  const rhythm = es.lessons.find(l => l.id === 'rhythm-reading-intro')!
  assert.ok(rhythm.theoryBlocks?.some(b => b.kind === 'diagram' && b.diagramId === 'rhythm-patterns'))
})

test('recordLessonScore detects high-score increases accurately for celebration triggers', () => {
  // Zero score on first play does not celebrate
  const zero = recordLessonScore(undefined, 'right', 0, 1)
  assert.equal(zero.scoreIncreased, false)
  assert.equal(zero.previousHandScore, 0)
  assert.equal(zero.nextHandScore, 0)
  assert.equal(zero.previousBestScore, 0)
  assert.deepEqual(zero.previousByHand, { left: 0, right: 0, both: 0 })

  // First positive score triggers celebration
  const first = recordLessonScore(zero.entry, 'right', 6.5, 2)
  assert.equal(first.scoreIncreased, true)
  assert.equal(first.previousHandScore, 0)
  assert.equal(first.nextHandScore, 6.5)
  assert.equal(first.previousBestScore, 0)
  assert.deepEqual(first.previousByHand, { left: 0, right: 0, both: 0 })
  assert.deepEqual(first.entry.bestByHand, { left: 0, right: 6.5, both: 0 })

  // Equal or lower score does not celebrate
  const equal = recordLessonScore(first.entry, 'right', 6.5, 3)
  assert.equal(equal.scoreIncreased, false)
  assert.equal(equal.previousHandScore, 6.5)
  assert.equal(equal.nextHandScore, 6.5)

  const lower = recordLessonScore(equal.entry, 'right', 4.2, 4)
  assert.equal(lower.scoreIncreased, false)
  assert.equal(lower.previousHandScore, 6.5)
  assert.equal(lower.nextHandScore, 6.5)

  // Higher score on same hand triggers celebration with previous → next
  const higher = recordLessonScore(lower.entry, 'right', 8.3, 5)
  assert.equal(higher.scoreIncreased, true)
  assert.equal(higher.previousHandScore, 6.5)
  assert.equal(higher.nextHandScore, 8.3)
  assert.equal(higher.previousBestScore, 6.5 / 3)

  // Playing both hands upgrades left/right/both and triggers celebration
  const bothPlay = recordLessonScore(higher.entry, 'both', 9.0, 6)
  assert.equal(bothPlay.scoreIncreased, true)
  assert.equal(bothPlay.previousHandScore, 0)
  assert.equal(bothPlay.nextHandScore, 9.0)
  assert.deepEqual(bothPlay.previousByHand, { left: 0, right: 8.3, both: 0 })
  assert.deepEqual(bothPlay.entry.bestByHand, { left: 9.0, right: 9.0, both: 9.0 })

  // Alternating separateHands lessons ignore 'both' and never celebrate for 'both'
  const sepBoth = recordLessonScore(undefined, 'both', 10, 7, undefined, true)
  assert.equal(sepBoth.scoreIncreased, false)
  assert.equal(sepBoth.previousHandScore, 0)
  assert.equal(sepBoth.nextHandScore, 0)
})
