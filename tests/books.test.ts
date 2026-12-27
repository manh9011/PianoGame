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

test('Déliateur p102 scores preserve scanned measures, pitch counts, accidentals, and final durations', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur/scores')
  const parse = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')
  const score42 = parse('p102-alterations-42.musicxml')
  const score43 = parse('p102-alterations-43.musicxml')
  for (const [xml, measures, notes, time] of [[score42, 16, 92, '3/8'], [score43, 15, 130, '9/8']] as const) {
    assert.equal((xml.match(/<measure number=/g) ?? []).length, measures * 2)
    assert.equal((xml.match(/<pitch>/g) ?? []).length, notes * 2)
    assert.ok(xml.includes(`<beats>${time.split('/')[0]}</beats>`))
    assert.ok(xml.includes(`<beat-type>${time.split('/')[1]}</beat-type>`))
  }
  assert.equal((score42.match(/<accidental>sharp<\/accidental>/g) ?? []).length, 22)
  assert.equal((score43.match(/<accidental>sharp<\/accidental>/g) ?? []).length, 20)
  assert.equal((score43.match(/<accidental>natural<\/accidental>/g) ?? []).length, 12)
  const ending42 = score42.split('<measure number="16">')[1].split('</measure>')[0]
  assert.equal((ending42.match(/<duration>6<\/duration>/g) ?? []).length, 2)
  assert.equal((ending42.match(/<chord\s*\/>/g) ?? []).length, 1)
  const ending43 = score43.split('<measure number="15">')[1].split('</measure>')[0]
  assert.deepEqual([...ending43.matchAll(/<duration>(\d+)<\/duration>/g)].map(match => Number(match[1])), [2, 2, 2, 12])
  for (const locale of LOCALES) {
    const bundle = JSON.parse(fs.readFileSync(path.join(ROOT, 'books-i18n/methode-rose-deliateur', `${locale}.json`), 'utf8'))
    for (const id of ['p102-alterations-42', 'p102-alterations-43']) assert.ok(bundle.lessons[id]?.title && bundle.lessons[id]?.summary, `${locale}: ${id}`)
  }
})

test('Déliateur p101 excerpts preserve printed notes, etc. cues and dyad endings', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur/scores')
  for (const [id, written, total] of [['p101-doigts-faibles-40', 7, 56], ['p101-doigts-faibles-41', 6, 48]] as const) {
    const xml = fs.readFileSync(path.join(dir, `${id}.musicxml`), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1])
    assert.equal(parts.length, 2)
    for (const part of parts) {
      const measures = [...part.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(m => m[0])
      assert.equal(measures.length, written + 2)
      assert.equal(measures.reduce((n, m) => n + (m.match(/<pitch>/g) ?? []).length, 0), total)
      assert.deepEqual(measures.flatMap((m, i) => m.includes('implicit="yes"') ? [i + 1] : []), [3, 7])
      const final = measures.at(-1) ?? ''
      assert.ok(final.includes('<bar-style>light-heavy</bar-style>'))
      assert.equal((final.match(/<chord\s*\/>/g) ?? []).length, 1)
      assert.equal((final.match(/<duration>8<\/duration>/g) ?? []).length, 2)
    }
  }
})

test('Déliateur p104 model excerpt preserves 14 scanned bars and quarter-note closes', () => {
  const file = path.join(ROOT, 'public/books/methode-rose-deliateur/scores/p104-exercice-type.musicxml')
  const xml = fs.readFileSync(file, 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1])
  assert.equal(parts.length, 2)
  for (const [i, part] of parts.entries()) {
    const measures = [...part.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(m => m[1])
    assert.equal(measures.length, 14)
    assert.deepEqual(measures.map(m => (m.match(/<pitch>/g) ?? []).length), [...Array(6).fill(16), 13, ...Array(6).fill(16), 13])
    const expectedOctave = i === 0 ? '4' : '3'
    const first = measures[0].split('</pitch>')[0]
    assert.ok(first.includes('<step>C</step>') && first.includes(`<octave>${expectedOctave}</octave>`))
    assert.ok(measures[6].includes('<type>quarter</type>'))
    assert.ok(measures[13].includes('<type>quarter</type>'))
    assert.ok(measures[13].includes('<bar-style>light-heavy</bar-style>'))
  }
  assert.ok(xml.includes('<time print-object="no">'))
})

test('Déliateur p104 memory excerpt keeps both etc. cues and only printed notes', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/scores/p104-memoire-r01.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1])
  assert.equal(parts.length, 2)
  for (const part of parts) {
    const measures = part.split('<measure ').slice(1)
    assert.deepEqual(measures.map(m => m.split('<pitch>').length - 1), [16, 2, 13, 16, 2, 13])
    assert.deepEqual(measures.flatMap((m, i) => m.includes('implicit="yes"') ? [i + 1] : []), [2, 5])
    for (const i of [2, 5]) assert.equal(measures[i].split('<duration>4</duration>').length - 1, 1)
    assert.ok(measures[2].includes('<bar-style>light-light</bar-style>'))
    assert.ok(measures[5].includes('<bar-style>light-heavy</bar-style>'))
  }
  assert.equal(parts[0].split('<words>etc.</words>').length - 1, 2)
})

test('Déliateur p104–105 memory excerpts preserve printed notes and endings', () => {
  const expected = [
    { id: 'p104-memoire-r02', counts: [16, 2, 16, 16, 2, 16, 1], ending: 'whole' },
    { id: 'p104-memoire-r03', counts: [16, 2, 16, 16, 2, 13], ending: 'quarter' },
    { id: 'p104-memoire-r04', counts: [16, 2, 9, 16, 2, 16, 1], ending: 'whole' },
    { id: 'p104-memoire-r05', counts: [16, 2, 13, 16, 2, 13], ending: 'quarter' },
    { id: 'p105-memoire-r01', counts: [16, 2, 13, 16, 2, 13], ending: 'quarter' },
    { id: 'p105-memoire-r02', counts: [16, 2, 16, 16, 2, 13], ending: 'quarter' },
    { id: 'p105-memoire-r03', counts: [16, 2, 13, 16, 2, 16, 1], ending: 'whole' },
    { id: 'p105-memoire-r04', counts: [16, 2, 13, 16, 2, 13], ending: 'quarter' },
    { id: 'p105-memoire-r05', counts: [16, 2, 16, 16, 2, 16, 1], ending: 'whole' },
    { id: 'p105-memoire-r06', counts: [16, 2, 13, 16, 2, 13], ending: 'quarter' },
    { id: 'p105-memoire-r07', counts: [12, 3, 12, 12, 3, 7], ending: 'half' },
    { id: 'p105-memoire-r08', counts: [12, 3, 12, 12, 3, 7], ending: 'half' },
    { id: 'p105-memoire-r09', counts: [12, 3, 10, 12, 3, 7], ending: 'half' },
    { id: 'p105-memoire-r10', counts: [12, 3, 12, 12, 3, 7], ending: 'half' },
    { id: 'p105-memoire-r11', counts: [12, 3, 12, 12, 3, 12, 1], ending: 'whole' },
    { id: 'p104-memoire-r06', counts: [12, 3, 12, 12, 3, 12, 1], ending: 'whole' },
    { id: 'p104-memoire-r07', counts: [12, 3, 12, 12, 3, 12, 1], ending: 'whole' },
    { id: 'p104-memoire-r08', counts: [12, 3, 12, 12, 3, 12, 1], ending: 'whole' },
  ]
  for (const row of expected) {
    const xml = fs.readFileSync(path.join(ROOT, `public/books/methode-rose-deliateur/scores/${row.id}.musicxml`), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1])
    assert.equal(parts.length, 2)
    for (const part of parts) {
      const measures = part.split('<measure ').slice(1)
      assert.deepEqual(measures.map(m => m.split('<pitch>').length - 1), row.counts)
      assert.deepEqual(measures.flatMap((m, i) => m.includes('implicit="yes"') ? [i + 1] : []), [2, 5])
      const triplets = row.counts[1] === 3
      for (const i of [1, 4]) {
        const cue = measures[i].split('<note>').slice(1)
        const beams = triplets ? ['begin', 'continue', 'end'] : ['begin', 'end']
        cue.forEach((note, index) => {
          assert.ok(note.includes(triplets ? '<duration>2</duration>' : '<duration>1</duration>'))
          assert.ok(note.includes(triplets ? '<type>eighth</type>' : '<type>16th</type>'))
          assert.ok(note.includes(`<beam number="1">${beams[index]}</beam>`))
          assert.equal(note.includes('<time-modification>'), triplets)
        })
      }
      if (triplets) {
        const groups = row.id === 'p105-memoire-r09' ? 15 : row.ending === 'half' ? 16 : 18
        assert.equal(part.split('<time-modification>').length - 1, groups * 3)
        assert.equal(part.split('<tuplet type="start"').length - 1, groups)
        assert.equal(part.split('<tuplet type="stop"').length - 1, groups)
      }
      if (row.id === 'p105-memoire-r09') assert.ok(measures[2].includes('<type>quarter</type>'))
      assert.ok(measures[2].includes('<bar-style>light-light</bar-style>'))
      for (const measure of measures) {
        const sixteenths = measure.split('<type>16th</type>').length - 1
        const eighths = measure.split('<type>eighth</type>').length - 1
        assert.equal(measure.split('<beam number="1">').length - 1, sixteenths + eighths)
        assert.equal(measure.split('<beam number="2">').length - 1, sixteenths)
      }
      if (row.id === 'p104-memoire-r04') assert.ok(measures[2].includes('<type>half</type>'))
      assert.ok(measures[measures.length - 1].includes(`<type>${row.ending}</type>`))
      assert.ok(measures[measures.length - 1].includes('<bar-style>light-heavy</bar-style>'))
    }
    assert.equal(parts[0].split('<words>etc.</words>').length - 1, 2)
    const [, page, index] = /^p(\d+)-memoire-r(\d+)$/.exec(row.id)!
    for (const file of fs.readdirSync(path.join(ROOT, 'books-i18n/methode-rose-deliateur')).filter(x => x.endsWith('.json'))) {
      const locale = JSON.parse(fs.readFileSync(path.join(ROOT, 'books-i18n/methode-rose-deliateur', file), 'utf8'))
      const title = locale.lessons['p104-memoire-r01'].title
      const expectedTitle = page === '105'
        ? title.replace(' · PDF 104/1', ` ${Number(index) + 9}`)
        : title.replace('PDF 104/1', `PDF ${page}/${Number(index)}`)
      assert.equal(locale.lessons[row.id].title, expectedTitle)
      if (page === '105' && file === 'fr.json') assert.ok(xml.includes(`<work-title>${expectedTitle}</work-title>`))
    }
  }
})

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

test('single-hand lesson uses its playable hand score for 8/10 unlocks', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8')) as BookManifest
  const lesson = manifest.lessons.find(item => item.id === 'p03-tenues-main-droite')!
  assert.ok(lesson); assert.equal(soloLessonHand(lesson), 'right')
  const progress = createEmptyBookProgressState(), ids = manifest.chapters.find(chapter => chapter.id === 'ch-tenues')!.lessonIds
  const next = ids[2]; progress.byDifficulty.easy.lessons[ids[0]] = { bestScore: 10, passed: true, attempts: 1 }
  const below = recordLessonScore(undefined, 'right', 7.9, 1, soloLessonHand(lesson));progress.byDifficulty.easy.lessons[lesson.id] = below.entry
  assert.equal(below.passed,false);assert.equal(evaluateLessonStatuses(manifest,progress,'easy')[next].status,'locked')
  const passed=recordLessonScore(below.entry,'right',8,2,soloLessonHand(lesson));progress.byDifficulty.easy.lessons[lesson.id]=passed.entry
  assert.equal(passed.passed,true);assert.equal(passed.newlyPassed,true);assert.deepEqual(passed.entry.bestByHand,{left:0,right:8,both:0});assert.equal(passed.entry.bestScore,8)
  const restored=normalizeBookProgressState(JSON.parse(JSON.stringify(progress)))
  assert.equal(evaluateLessonStatuses(manifest,restored,'easy')[next].status,'unlocked')
  assert.equal(evaluateLessonStatuses(manifest,restored,'easy')[lesson.id].bestScore,8)
  assert.equal(recordLessonScore(passed.entry,'right',7,3,'right').newlyPassed,false)
  assert.equal(recordLessonScore(undefined,'left',8,4,'left').passed,true)
  assert.equal(recordLessonScore(undefined,'both',10,5,'right').passed,false)
  assert.equal(soloLessonHand(manifest.lessons.find(item=>item.id==='tenues-deux-mains')!),undefined)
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

test('Déliateur p72 preserves exact source fingering in first and octave positions', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/scores/p72-extension-1.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)]
  assert.equal(parts.length, 2)
  const expected = [[[1,2,3,4,5,4,3,2],[5,4,3,2,1,2,3,4]],[[5,4,3,2,1,2,3,4],[1,2,3,4,5,4,3,2]]]
  for (const [index,part] of parts.entries()) {
    const measures=[...part[1].matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(m=>m[1])
    assert.equal(measures.length,15)
    assert.equal((part[1].match(/<pitch>/g)??[]).length,113)
    for (const [j, measureIndex] of [0,7].entries()) {
      const notes=[...measures[measureIndex].matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/g)].map(m=>m[1])
      assert.deepEqual(notes.map(note=>Number(/<fingering[^>]*>([1-5])<\/fingering>/.exec(note)?.[1]??0)),expected[index][j])
    }
  }
  assert.equal((xml.match(/<fingering/g)??[]).length,32)
  const pitch = (body: string) => {
    const step = /<step>([A-G])<\/step>/.exec(body)![1]
    const octave = Number(/<octave>(-?\d+)<\/octave>/.exec(body)![1])
    const alter = Number(/<alter>(-?\d+)<\/alter>/.exec(body)?.[1] ?? 0)
    return (octave + 1) * 12 + ({ C:0,D:2,E:4,F:5,G:7,A:9,B:11 } as Record<string,number>)[step] + alter
  }
  const notes = parts.flatMap((part, trackId) => [...part[1].matchAll(/<pitch>([\s\S]*?)<\/pitch>/g)].map((m,index) => ({id:`p72-${trackId}-${index}`,noteId:pitch(m[1]),start:index*1000,end:index*1000+500,velocity:80,trackId,hand:(trackId===0?'right':'left') as 'right'|'left'})))
  const lesson = (JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest).lessons.find(item=>item.id==='p72-extension-1')!
  const session = createPlaySession(notes,[],createDefaultTrackProperties([0,1]),{mode:'practice',handSelection:'both',speed:100,leadInDuration:0,zoomPercent:100,octaveShift:0})
  applyBookLessonSessionConfig(session,lesson,xml)
  for(const [index,hand] of ['right','left'].entries()) {
    const routed=session.notes.filter(note=>note.trackId===index).sort((a,b)=>a.start-b.start)
    assert.equal(routed.length,113)
    assert.ok(routed.every(note=>note.hand===hand))
    assert.deepEqual(routed.map(note=>note.finger??0),[...expected[index][0],...Array(48).fill(0),...expected[index][1],...Array(49).fill(0)])
  }
})

test('Déliateur p78 variants preserve source notes, fingering and printed articulations', () => {
  const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest
  const chapter=manifest.chapters.find(x=>x.id==='ch-extensions')!
  assert.deepEqual(chapter.lessonIds.slice(chapter.lessonIds.indexOf('p78-extension'),chapter.lessonIds.indexOf('p78-extension')+4),['p78-extension','p78-variation-a','p78-variation-b','p78-variation-c'])
  const pitches=[64,67,62,65,64,60,64,67],rhythms={a:[2,2,4,4,2,2,4,4],b:Array(8).fill(2),c:[3,1,3,1,3,1,3,1]}
  const midi=(body:string)=>{const step=/<step>([A-G])<\/step>/.exec(body)![1],oct=Number(/<octave>(\d+)<\/octave>/.exec(body)![1]);return (oct+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11} as Record<string,number>)[step]}
  for(const key of ['a','b','c'] as const){
    const id=`p78-variation-${key}`,item=manifest.lessons.find(x=>x.id===id)!,xml=fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur',item.musicXmlPath!),'utf8')
    const notes=[...xml.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0])
    assert.equal(item.passScore,8);assert.deepEqual(notes.map(midi),pitches);assert.deepEqual(notes.map(n=>Number(/<duration>(\d+)<\/duration>/.exec(n)![1])),rhythms[key])
    assert.deepEqual([...xml.matchAll(/<fingering[^>]*>([1-5])<\/fingering>/g)].map(m=>Number(m[1])),key==='c'?[3,3]:[3,3,1,5,2,4])
    const playback=fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur',item.playbackMusicXmlPath!),'utf8')
    assert.deepEqual([...playback.matchAll(/<pitch>([\s\S]*?)<\/pitch>/g)].map(m=>midi(m[1])),[...pitches,...pitches])
    if(key==='a')assert.equal([...xml.matchAll(/<tenuto\s*\/>/g)].length,4)
    if(key==='b'){assert.equal([...xml.matchAll(/<staccato\s*\/>/g)].length,4);assert.equal([...xml.matchAll(/<slur\b[^>]*type="start"/g)].length,1)}
    if(key==='c')assert.equal([...xml.matchAll(/<beam\s+number="2">backward hook<\/beam>/g)].length,4)
  }
})

test('Déliateur p79 variants preserve source pitch, rhythm, fingering, articulation and repeated playback', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  const pitches = [48, 50, 52, 48, 52, 55, 57, 53]
  const rhythms = { a: [4, 2, 2, 4, 4, 2, 2, 4], b: Array(8).fill(2), c: [2, 2, 3, 1, 2, 2, 3, 1] }
  const midi = (body: string) => {
    const step = /<step>([A-G])<\/step>/.exec(body)![1]
    const octave = Number(/<octave>(\d+)<\/octave>/.exec(body)![1])
    return (octave + 1) * 12 + ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as Record<string, number>)[step]
  }
  for (const variant of ['a', 'b', 'c'] as const) {
    const id = `p79-variation-${variant}`
    const lesson = manifest.lessons.find(item => item.id === id)!
    const xml = fs.readFileSync(path.join(dir, lesson.musicXmlPath!), 'utf8')
    const play = fs.readFileSync(path.join(dir, lesson.playbackMusicXmlPath!), 'utf8')
    const notes = [...xml.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(match => match[0])
    const played = [...play.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(match => match[0])
    assert.deepEqual(notes.map(note => midi(note)), pitches)
    assert.deepEqual(notes.map(note => Number(/<duration>(\d+)<\/duration>/.exec(note)![1])), rhythms[variant])
    assert.deepEqual([...xml.matchAll(/<fingering[^>]*>([1-5])<\/fingering>/g)].map(m => [m[1], /placement="(above|below)"/.exec(m[0])![1]]), [['1', 'above'], ['5', 'below'], ['2', 'above'], ['4', 'below']])
    assert.deepEqual(played.map(note => midi(note)), [...pitches, ...pitches])
    assert.deepEqual(played.map(note => Number(/<duration>(\d+)<\/duration>/.exec(note)![1])), [...rhythms[variant], ...rhythms[variant]])
    assert.match(xml, /<words>etc\.<\/words>/)
    if (variant === 'a') assert.deepEqual([...xml.matchAll(/<beam number="1">(begin|end)<\/beam>/g)].map(m => m[1]), ['begin', 'end', 'begin', 'end'])
    if (variant === 'b') {
      assert.equal([...xml.matchAll(/<staccato\b/g)].length, 6)
      assert.equal([...xml.matchAll(/<tenuto\b/g)].length, 2)
      assert.equal([...xml.matchAll(/<slur\b/g)].length, 4)
    }
    if (variant === 'c') {
      assert.equal([...xml.matchAll(/<accent\b/g)].length, 3)
      assert.equal([...xml.matchAll(/<beam number="2">backward hook<\/beam>/g)].length, 2)
    }
  }
})

test('Déliateur p81 extension 9 variants preserve simultaneous octave hands', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  const pitches = { a: [60, 65, 64, 65, 67, 69, 65, 64], b: [60, 65, 64, 65, 67, 69, 65, 64, 62, 67], c: [60, 65, 64, 65, 67, 69, 65, 64] }
  const durations = { a: [4, 4, 2, 2, 4, 4, 2, 2], b: Array(10).fill(2), c: [2, 2, 3, 1, 2, 2, 3, 1] }
  for (const variant of ['a', 'b', 'c'] as const) {
    const id = `p81-extension-9-variation-${variant}`, lesson = manifest.lessons.find(item => item.id === id)!
    assert.deepEqual(lesson.trackRoles?.map(role => role.role), ['right', 'left'])
    assert.deepEqual(lesson.allowedHands, ['right', 'left', 'both']); assert.equal(lesson.passScore, 8)
    assert.equal(lesson.alternateHandsOnRepeat, undefined); assert.equal(lesson.playbackMusicXmlPath, undefined)
    const xml = fs.readFileSync(path.join(dir, lesson.musicXmlPath!), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1]); assert.equal(parts.length, 2)
    for (const [hand, part] of parts.entries()) {
      const notes = [...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m => m[0])
      const actual = notes.map(note => { const step = /<step>([A-G])<\/step>/.exec(note)![1], octave = Number(/<octave>(\d+)<\/octave>/.exec(note)![1]); return (octave + 1) * 12 + ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as Record<string, number>)[step] })
      assert.deepEqual(actual, pitches[variant].map(note => note - (hand ? 12 : 0)))
      assert.deepEqual(notes.map(note => Number(/<duration>(\d+)<\/duration>/.exec(note)![1])), durations[variant])
      const digitMap = Object.fromEntries(notes.flatMap((note, i) => { const digit = /<fingering>([1-5])<\/fingering>/.exec(note)?.[1]; return digit ? [[i, Number(digit)]] : [] }))
      assert.deepEqual(digitMap, variant === 'b' ? { 0: hand ? 5 : 1, 1: 3, 8: hand ? 5 : 1, 9: 3 } : { 0: hand ? 5 : 1, 1: 3 })
      if (variant === 'b') {
        assert.ok(part.includes('<time symbol="common">'))
        assert.ok(part.includes('<measure number="2" implicit="yes">'))
      }
      if (variant === 'b') { assert.equal([...part.matchAll(/<staccato\b/g)].length, 8); assert.equal([...part.matchAll(/<slur\b/g)].length, 4) }
      if (variant === 'c') { assert.equal([...part.matchAll(/<tenuto\b/g)].length, 2); assert.equal([...part.matchAll(/<beam number="2">backward hook<\/beam>/g)].length, 2) }
      assert.match(part, /<bar-style>light-light<\/bar-style>/)
    }
  }
})

test('Déliateur p81 extension 10 variants preserve scanned motifs, meter, rhythm and octave hands', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  const expected = [60, 65, 64, 67, 65, 69, 67, 65, 64]
  const durations = { a: [1, 1, 2, 1, 1, 2, 1, 1, 2], b: [3, 1, 2, 3, 1, 2, 2, 2, 2], c: Array(9).fill(2) }
  for (const variant of ['a', 'b', 'c'] as const) {
    const id = `p81-extension-10-variation-${variant}`, lesson = manifest.lessons.find(item => item.id === id)!
    assert.deepEqual(lesson.trackRoles?.map(role => role.role), ['right', 'left'])
    assert.deepEqual(lesson.allowedHands, ['right', 'left', 'both']); assert.equal(lesson.passScore, 8)
    assert.equal(lesson.alternateHandsOnRepeat, undefined); assert.equal(lesson.playbackMusicXmlPath, undefined)
    const xml = fs.readFileSync(path.join(dir, lesson.musicXmlPath!), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1]); assert.equal(parts.length, 2)
    for (const [hand, part] of parts.entries()) {
      const notes = [...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m => m[0])
      const pitches = notes.map(note => { const step = /<step>([A-G])<\/step>/.exec(note)![1], octave = Number(/<octave>(\d+)<\/octave>/.exec(note)![1]); return (octave + 1) * 12 + ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as Record<string, number>)[step] })
      assert.deepEqual(pitches, expected.map(note => note - (hand ? 12 : 0)))
      assert.deepEqual(notes.map(note => Number(/<duration>(\d+)<\/duration>/.exec(note)![1])), durations[variant])
      const digits = Object.fromEntries(notes.flatMap((note, i) => { const digit = /<fingering>([1-5])<\/fingering>/.exec(note)?.[1]; return digit ? [[i, Number(digit)]] : [] }))
      assert.deepEqual(digits, variant === 'c' ? {} : { 0: hand ? 5 : 1, 1: 3 })
      if (variant === 'a') {
        assert.match(part, /<beats>3<\/beats>[\s\S]*?<beat-type>4<\/beat-type>/)
        assert.equal([...part.matchAll(/<beam number="2">(?:begin|end)<\/beam>/g)].length, 6)
      } else {
        assert.match(part, /<beats>9<\/beats>[\s\S]*?<beat-type>8<\/beat-type>/)
        assert.deepEqual(notes.flatMap((n, i) => n.includes('<beam number="2">backward hook</beam>') ? [i] : []), variant === 'b' ? [1, 4] : [])
      }
      if (variant === 'b') { assert.deepEqual(notes.map((n, i) => /<dot\s*\/>/.test(n) ? i : -1).filter(i => i >= 0), [0, 3]); assert.deepEqual(notes.map((n, i) => /<tenuto\b/.test(n) ? i : -1).filter(i => i >= 0), [0, 3, 6, 7, 8]) }
      if (variant === 'c') { assert.equal([...part.matchAll(/<slur\b[^>]*type="(?:start|stop)"/g)].length, 4); assert.deepEqual(notes.map((n, i) => /<staccato\b/.test(n) ? i : -1).filter(i => i >= 0), [1, 2, 4, 5, 6, 7, 8]) }
    }
  }
})

test('Déliateur p81 main source fingerings and endings', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur/scores')
  for (const [page, count, up, down] of [[9, 113, [0, 8, 16, 24], [56, 64, 72, 80]], [10, 128, [0, 9, 18], [63, 72, 81]]] as const) {
    const xml = fs.readFileSync(path.join(dir, `p81-extension-${page}.musicxml`), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="([^"]+)">([\s\S]*?)<\/part>/g)].map(m => m[2]); assert.equal(parts.length, 2)
    for (const [hand, part] of parts.entries()) {
      const measures = [...part.matchAll(/<measure\b[^>]*>[\s\S]*?<\/measure>/g)].map(m => m[0])
      assert.equal(measures.length, 15)
      const notes = [...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m => m[0]).filter(n => /<pitch>/.test(n)); assert.equal(notes.length, count)
      const digits = Object.fromEntries(notes.flatMap((n, i) => { const f = /<fingering>([1-5])<\/fingering>/.exec(n)?.[1]; return f ? [[i, Number(f)]] : [] }))
      const expected = Object.fromEntries([...up.flatMap(i => [[i, hand ? 5 : 1], [i + 1, 3]]), ...down.flatMap(i => [[i, hand ? 1 : 5], [i + 1, 3]])])
      assert.deepEqual(digits, expected)
      assert.match(measures.at(-1)!, /<bar-style>light-light<\/bar-style>/)
      if (page === 10) assert.equal([...part.matchAll(/<tie\b/g)].length, 2)
    }
  }
})

test('Déliateur p82 extension 11 variants preserve scanned motif, rhythm, fingering and marks', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const expected = [60, 67, 65, 67, 69, 67, 65, 64]
  const durations = { a: [2, 2, 4, 4, 2, 2, 4, 4], b: Array(8).fill(2), c: [2, 2, 2, 2, 3, 1, 3, 1] }
  for (const variant of ['a', 'b', 'c'] as const) {
    const id = `p82-extension-variation-${variant}`, lesson = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8')).lessons.find((item: { id: string }) => item.id === id)!
    assert.equal(lesson.passScore, 8); assert.deepEqual(lesson.allowedHands, ['right', 'left', 'both'])
    assert.equal(lesson.alternateHandsOnRepeat, undefined); assert.equal(lesson.playbackMusicXmlPath, undefined)
    const xml = fs.readFileSync(path.join(dir, lesson.musicXmlPath!), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1]); assert.equal(parts.length, 2)
    for (const [hand, part] of parts.entries()) {
      const notes = [...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m => m[0]); assert.equal(notes.length, 8)
      const actual = notes.map(note => { const step = /<step>([A-G])<\/step>/.exec(note)![1], octave = Number(/<octave>(\d+)<\/octave>/.exec(note)![1]); return (octave + 1) * 12 + ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as Record<string, number>)[step] })
      assert.deepEqual(actual, expected.map(p => p - (hand ? 12 : 0)))
      assert.deepEqual(notes.map(note => Number(/<duration>(\d+)<\/duration>/.exec(note)![1])), durations[variant])
      const fingers = Object.fromEntries(notes.flatMap((note, i) => { const d = /<fingering>([1-5])<\/fingering>/.exec(note)?.[1]; return d ? [[i, Number(d)]] : [] }))
      assert.deepEqual(fingers, variant === 'c' ? { 1: hand ? 2 : 4 } : { 0: hand ? 5 : 1, 1: hand ? 2 : 4 })
      assert.match(part, /<bar-style>light-light<\/bar-style>/)
      if (variant === 'a') assert.deepEqual([...part.matchAll(/<time\b[^>]*>[\s\S]*?<\/time>/g)].map(m => [/<beats>(\d+)<\/beats>/.exec(m[0])?.[1], /<beat-type>(\d+)<\/beat-type>/.exec(m[0])?.[1]]), [['3','4']])
      if (variant === 'b') { assert.match(part, /<time symbol="common">/); assert.equal([...part.matchAll(/<slur\b/g)].length, 4); assert.equal([...part.matchAll(/<staccato\b/g)].length, 6) }
      if (variant === 'c') { assert.match(part, /<time symbol="common">/); assert.deepEqual(notes.flatMap((n, i) => n.includes('<beam number="2">backward hook</beam>') ? [i] : []), [5, 7]); assert.deepEqual(notes.flatMap((n, i) => /<staccato\b/.test(n) ? [i] : []), [0,1,2,3]); assert.deepEqual(notes.flatMap((n,i) => /<tenuto\b/.test(n) ? [i] : []), [4,6]) }
    }
  }
})

test('Déliateur p80 extension keeps its printed note positions and fingerings', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/scores/p80-extension.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1])
  assert.equal(parts.length, 2)
  for (const [hand, body] of parts.entries()) {
    const notes = [...body.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m => m[0])
    assert.equal(notes.length, 85)
    const digits = Object.fromEntries(notes.flatMap((note, i) => { const d = /<fingering>([1-5])<\/fingering>/.exec(note)?.[1]; return d ? [[i, Number(d)]] : [] }))
    const expected = Object.fromEntries([...Array.from({ length: 14 }, (_, m) => [m * 6 + 1, 3] as const), ...[0, 1, 2, 3, 7, 8, 9, 10].map(m => [m * 6, (m < 7) === (hand === 0) ? 1 : 5] as const)])
    assert.deepEqual(digits, expected)
    const measures = [...body.matchAll(/<measure\b[^>]*>[\s\S]*?<\/measure>/g)].map(m => m[0])
    for (const index of [6, 14]) assert.match(measures[index], /<bar-style>light-light<\/bar-style>/)
  }
})

test('Déliateur p80 variants preserve printed notes, meter, rhythm, marks and playback', () => {
  const root = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')) as BookManifest
  const pitch = [60, 65, 67, 69, 65, 64]
  const expected = { a: { pitch: [...pitch, 62, 67, 69], durations: [2, 2, 4, 2, 2, 4, 2, 2, 4], meter: '4/4', digits: 8 }, b: { pitch, durations: [3, 1, 3, 1, 3, 1], meter: '3/4', digits: 4 }, c: { pitch, durations: Array(6).fill(2), meter: '6/8', digits: 4 } }
  const noteData = (xml: string) => [...xml.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m => ({ body: m[0], pitch: (() => { const body = m[0], step = /<step>([A-G])<\/step>/.exec(body)![1], octave = Number(/<octave>(\d+)<\/octave>/.exec(body)![1]); return (octave + 1) * 12 + ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as Record<string, number>)[step] })(), dur: Number(/<duration>(\d+)<\/duration>/.exec(m[0])![1]) }))
  for (const variant of ['a', 'b', 'c'] as const) {
    const id = `p80-variation-${variant}`, lesson = manifest.lessons.find(item => item.id === id)!
    const xml = fs.readFileSync(path.join(root, lesson.musicXmlPath!), 'utf8'), playback = fs.readFileSync(path.join(root, lesson.playbackMusicXmlPath!), 'utf8')
    const notes = noteData(xml), played = noteData(playback)
    assert.deepEqual(notes.map(n => n.pitch), expected[variant].pitch)
    assert.deepEqual(notes.map(n => n.dur), expected[variant].durations)
    assert.deepEqual(played.map(n => n.pitch), [...expected[variant].pitch, ...expected[variant].pitch])
    assert.deepEqual(played.map(n => n.dur), [...expected[variant].durations, ...expected[variant].durations])
    assert.match(xml, new RegExp(`<beats>${expected[variant].meter.split('/')[0]}</beats>`))
    assert.match(xml, new RegExp(`<beat-type>${expected[variant].meter.split('/')[1]}</beat-type>`))
    assert.equal([...xml.matchAll(/<fingering\b/g)].length, expected[variant].digits)
    assert.match(xml, /<words>etc\.<\/words>/); assert.match(xml, /<bar-style>light-light<\/bar-style>/)
    if (variant === 'a') assert.equal([...xml.matchAll(/<tenuto\b/g)].length, 3)
    if (variant === 'b') { assert.equal([...xml.matchAll(/<tenuto\b/g)].length, 3); assert.equal([...xml.matchAll(/<beam number="2">backward hook<\/beam>/g)].length, 3) }
    if (variant === 'c') { assert.equal([...xml.matchAll(/<staccato\b/g)].length, 3); assert.equal([...xml.matchAll(/<slur\b/g)].length, 2) }
  }
})

test('Déliateur p78–79 main scores retain scanned fingerings and final double bars', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur/scores')
  const expected: Record<number, { counts: number[]; fingers: [Record<number, number>, Record<number, number>] }> = {
    78: { counts: [122, 122], fingers: [
      { 0: 3, 4: 3, 61: 3, 5: 1, 6: 2, 13: 1, 14: 2, 21: 1, 22: 2, 29: 1, 30: 2, 66: 5, 67: 4, 74: 5, 75: 4, 82: 5, 83: 4 },
      { 0: 3, 4: 3, 61: 3, 5: 5, 6: 4, 13: 5, 14: 4, 21: 5, 22: 4, 29: 5, 30: 4, 66: 1, 67: 2, 74: 1, 75: 2, 82: 1, 83: 2 },
    ] },
    79: { counts: [117, 117], fingers: [
      { 0: 1, 3: 1, 4: 2, 11: 1, 12: 2, 19: 1, 20: 2, 27: 1, 28: 2, 43: 1, 44: 2, 56: 5, 59: 5, 60: 4, 67: 5, 68: 4, 75: 5, 76: 4, 83: 5, 84: 4, 107: 5, 108: 4 },
      { 0: 5, 3: 5, 4: 4, 11: 5, 12: 4, 19: 5, 20: 4, 27: 5, 28: 4, 43: 5, 44: 4, 59: 1, 60: 2, 67: 1, 68: 2, 75: 1, 76: 2, 83: 1, 84: 2, 107: 1, 108: 2 },
    ] },
  }
  for (const page of [78, 79]) {
    const xml = fs.readFileSync(path.join(dir, `p${page}-extension.musicxml`), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1])
    assert.equal(parts.length, 2)
    for (const [hand, body] of parts.entries()) {
      const notes = [...body.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m => m[0])
      assert.equal(notes.length, expected[page].counts[hand])
      const digits = Object.fromEntries(notes.flatMap((note, index) => {
        const digit = /<fingering>([1-5])<\/fingering>/.exec(note)?.[1]
        return digit ? [[index, Number(digit)]] : []
      }))
      assert.deepEqual(digits, expected[page].fingers[hand])
      const measures = [...body.matchAll(/<measure\b[^>]*>[\s\S]*?<\/measure>/g)]
      assert.match(measures.at(-1)![0], /<bar-style>light-light<\/bar-style>/)
    }
  }
})

test('Déliateur p77 main preserves every scanned source fingering pair', () => {
  const xml=fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/scores/p77-extension.musicxml'),'utf8')
  const parts=[...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(x=>x[1]);assert.equal(parts.length,2)
  for(const [hand,part] of parts.entries()){
    const notes=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(x=>x[0]);assert.equal(notes.length,113)
    const expected=new Map<number,string>()
    for(const i of [0,8,16,48]){expected.set(i,hand===0?'1':'5');expected.set(i+1,hand===0?'2':'4')}
    for(const i of [56,64,72]){expected.set(i,hand===0?'5':'1');expected.set(i+1,hand===0?'4':'2')}
    expected.set(89,hand===0?'4':'2')
    const actual=new Map<number,string>()
    for(const [i,n] of notes.entries()){const f=/<fingering[^>]*>([1-5])<\/fingering>/.exec(n);if(f)actual.set(i,f[1])}
    assert.deepEqual([...actual],[...expected])
  }
})

test('Déliateur p77 variants preserve source pitches, fingering, rhythm and marks', () => {
  const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest
  const chapter=manifest.chapters.find(x=>x.id==='ch-extensions')!
  assert.deepEqual(chapter.lessonIds.slice(chapter.lessonIds.indexOf('p77-extension'),chapter.lessonIds.indexOf('p77-extension')+4),['p77-extension','p77-variation-a','p77-variation-b','p77-variation-c'])
  const expected=[48,52,55,53,57,55,52,53]
  const durations={a:[2,2,4,4,2,2,4,4],b:Array(8).fill(2),c:[3,1,2,2,3,1,2,2]}
  const midi=(body:string)=>{const step=/<step>([A-G])<\/step>/.exec(body)![1],oct=Number(/<octave>(\d+)<\/octave>/.exec(body)![1]);return (oct+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11} as Record<string,number>)[step]}
  for(const key of ['a','b','c'] as const){
    const id=`p77-variation-${key}`,item=manifest.lessons.find(x=>x.id===id)!,xml=fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur',item.musicXmlPath!),'utf8')
    assert.equal(item.passScore,8);assert.equal(item.alternateHandsOnRepeat,true);assert.equal(item.order,chapter.lessonIds.indexOf(id)+1)
    const notes=[...xml.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0])
    assert.deepEqual(notes.map(midi),expected);assert.deepEqual(notes.map(n=>Number(/<duration>(\d+)<\/duration>/.exec(n)![1])),durations[key])
    assert.match(xml,/<sign>F<\/sign>[\s\S]*?<line>4<\/line>/)
    assert.deepEqual([...xml.matchAll(/<fingering[^>]*>([1-5])<\/fingering>/g)].map(m=>Number(m[1])),[1,5,2,4])
    const playback=fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur',item.playbackMusicXmlPath!),'utf8')
    assert.deepEqual([...playback.matchAll(/<pitch>([\s\S]*?)<\/pitch>/g)].map(m=>midi(m[1])),[...expected,...expected])
    if(key==='a'){assert.match(xml,/<beats>3<\/beats>[\s\S]*?<beat-type>4<\/beat-type>/);assert.equal([...xml.matchAll(/<tenuto\s*\/>/g)].length,2)}
    if(key==='b'){assert.match(xml,/<beats>4<\/beats>[\s\S]*?<beat-type>4<\/beat-type>/);assert.equal([...xml.matchAll(/<staccato\s*\/>/g)].length,4);assert.equal([...xml.matchAll(/<slur\b[^>]*type="start"/g)].length,1)}
    if(key==='c'){assert.match(xml,/<accent\s*\/>/);assert.equal([...xml.matchAll(/<beam\s+number="2">backward hook<\/beam>/g)].length,2)}
  }
})

test('Déliateur p76 variants preserve source pitch, meter, rhythm, articulation and repeated playback', () => {
  const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest
  const chapter=manifest.chapters.find(x=>x.id==='ch-extensions')!
  assert.deepEqual(chapter.lessonIds.slice(0,4),['p76-extension-6-8','p76-variation-a','p76-variation-b','p76-variation-c'])
  const pitches={'a':[60,64,65,67,69,65,62,65,67,69],'b':[60,64,65,67,69,65,62,65,67],'c':[60,64,65,67,69,65,62,65,67]}
  const durations={'a':[4,2,2,4,2,2,4,2,2,4],'b':Array(9).fill(2),'c':[1,2,1,1,2,1,1,2,1]}
  const midi=(body:string)=>{const step=/\<step\>([A-G])\<\/step\>/.exec(body)![1],oct=Number(/\<octave\>(\d+)\<\/octave\>/.exec(body)![1]);return (oct+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11} as Record<string,number>)[step]}
  for(const key of ['a','b','c'] as const){
    const id=`p76-variation-${key}`,lesson=manifest.lessons.find(x=>x.id===id)!
    assert.equal(lesson.passScore,8);assert.equal(lesson.alternateHandsOnRepeat,true);assert.equal(lesson.order,chapter.lessonIds.indexOf(id)+1)
    const xml=fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur',lesson.musicXmlPath!),'utf8')
    const noteXml=[...xml.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(x=>x[0])
    assert.deepEqual(noteXml.map(midi),pitches[key],`${id} pitch`)
    assert.deepEqual(noteXml.map(n=>Number(/<duration>(\d+)<\/duration>/.exec(n)![1])),durations[key],`${id} duration`)
    assert.match(xml,/<sign>G<\/sign>[\s\S]*?<line>2<\/line>/)
    assert.match(xml,new RegExp(`<beats>${key==='a'?'4':key==='b'?'6':'2'}</beats>[\\s\\S]*?<beat-type>${key==='b'?'8':'4'}</beat-type>`))
    const playback=fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur',lesson.playbackMusicXmlPath!),'utf8')
    assert.deepEqual([...playback.matchAll(/<pitch>([\s\S]*?)<\/pitch>/g)].map(x=>midi(x[1])),[...pitches[key],...pitches[key]],`${id} practice passes`)
    if(key==='b'){assert.equal([...xml.matchAll(/<staccato\s*\/>/g)].length,6);assert.equal([...xml.matchAll(/<slur\b[^>]*type="start"/g)].length,3);assert.equal([...xml.matchAll(/<slur\b[^>]*type="stop"/g)].length,3)}
    if(key==='c'){assert.equal([...xml.matchAll(/<beam\s+number="2">forward hook<\/beam>/g)].length,3);assert.equal([...xml.matchAll(/<beam\s+number="2">backward hook<\/beam>/g)].length,3)}
  }
})

test('Déliateur p76 main keeps source fingering positions and p75-B beam levels', () => {
  const dir=path.join(ROOT,'public/books/methode-rose-deliateur/scores'),xml=fs.readFileSync(path.join(dir,'p76-extension-6-8.musicxml'),'utf8')
  const parts=[...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(x=>x[1]);assert.equal(parts.length,2)
  const expected=(hand:number)=>{const e=new Map<number,string>();for(const measure of [1,2,3,4,7,8,9,10,11]){const pair=measure<=7?(hand===0?'12':'54'):(hand===0?'54':'12');for(let n=0;n<2;n++)e.set((measure-1)*6+n,pair[n])}return e}
  for(const [hand,part] of parts.entries()){
    const notes=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0]);assert.equal(notes.length,85)
    const found=new Map<number,string>();for(const [i,n] of notes.entries()){const f=/<fingering[^>]*>([1-5])<\/fingering>/.exec(n);if(f)found.set(i,f[1])}assert.deepEqual([...found],[...expected(hand)])
  }
  for(const file of ['p75-variation-b.musicxml','p75-variation-b-play.musicxml']){
    const body=fs.readFileSync(path.join(dir,file),'utf8'),notes=[...body.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0])
    assert.equal(notes.length%12,0)
    for(const [i,n] of notes.entries()){
      const j=i%12,beams=[...n.matchAll(/<beam\s+number="(\d+)">([^<]+)<\/beam>/g)].map(x=>[Number(x[1]),x[2]])
      const expected=j<4||j>=8?[[1,['begin','continue','continue','end'][j%4]],[2,['begin','continue','continue','end'][j%4]]]:j<8&&j%2===0?[[1,'begin']]:j<8?[[1,'end']]:[]
      assert.deepEqual(beams,expected,`${file} note ${i}`)
    }
  }
})

test('Déliateur p73 variations preserve printed pitch, rhythm, fingering and both practice passes', () => {
  const dir=path.join(ROOT,'public/books/methode-rose-deliateur/scores')
  const pitches=[60,64,65,67,69,67,65,64,62,65,67,69]
  for(const key of ['a','b','c']) {
    const id=`p73-variation-${key}`,xml=fs.readFileSync(path.join(dir,`${id}.musicxml`),'utf8')
    const written=key==='a'?pitches.slice(0,10):pitches
    const durations=key==='a'?[4,4,4,4,4,4,4,4,4,4]:key==='b'?[3,1,3,1,3,1,3,1,3,1,3,1]:[1,1,1,1,2,2,2,2,1,1,1,1]
    const part=/<part\s+id="[^"]+">([\s\S]*?)<\/part>/.exec(xml)![1]
    const noteXml=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0])
    const midi=(body:string)=>{const step=/<step>([A-G])<\/step>/.exec(body)![1],oct=Number(/<octave>(\d+)<\/octave>/.exec(body)![1]);return (oct+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11} as Record<string,number>)[step]}
    assert.deepEqual(noteXml.map(n=>midi(n)),written,`${id}: pitches`)
    assert.deepEqual(noteXml.map(n=>Number(/<duration>(\d+)<\/duration>/.exec(n)![1])),durations,`${id}: durations`)
    const fingers=[...xml.matchAll(/<fingering\b[^>]*>([1-5])<\/fingering>/g)].map(m=>Number(m[1]))
    assert.deepEqual(fingers,key==='b'?[1,5,2,4]:[1,5,2,4,1,5,2,4],`${id}: source fingerings`)
    assert.match(xml,/\bimplicit="yes"/)
    const playback=fs.readFileSync(path.join(dir,`${id}-play.musicxml`),'utf8'),played=[...playback.matchAll(/<pitch>([\s\S]*?)<\/pitch>/g)].map(m=>midi(m[1]))
    assert.deepEqual(played,[...written,...written],`${id}: two passes without continuation`)
    const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest
    const lesson=manifest.lessons.find(x=>x.id===id)!
    assert.equal(lesson.passScore,8);assert.equal(lesson.alternateHandsOnRepeat,true)
    const session=createPlaySession(played.map((noteId,index)=>({id:`${id}-${index}`,noteId,start:index*1000,end:index*1000+500,velocity:80,trackId:0,hand:'right' as const})),[],createDefaultTrackProperties([0]),{mode:'practice',handSelection:'both',speed:100,leadInDuration:0,zoomPercent:100,octaveShift:0})
    const right = Array<number>(written.length).fill(0)
    const left = Array<number>(written.length).fill(0)
    right.splice(0, 2, 1, 2)
    left.splice(0, 2, 5, 4)
    if (key !== 'b') {
      right.splice(8, 2, 1, 2)
      left.splice(8, 2, 5, 4)
    }
    for (const selection of ['right', 'left', 'both'] as const) {
      session.handSelection = selection
      applyBookLessonSessionConfig(session, lesson, xml)
      const firstHand = selection === 'left' ? 'left' : 'right'
      const secondHand = selection === 'right' ? 'right' : 'left'
      assert.deepEqual(session.notes.map(n => n.hand), [
        ...Array(written.length).fill(firstHand), ...Array(written.length).fill(secondHand),
      ], `${id}: ${selection} hand order`)
      assert.deepEqual(session.notes.map(n => n.finger ?? 0), [
        ...(firstHand === 'left' ? left : right), ...(secondHand === 'right' ? right : left),
      ], `${id}: ${selection} fingerings`)
    }
  }
})

test('Déliateur p71 keeps fourteen printed legatissimo slurs only on the right-hand phrase groups', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/scores/p71-staccato-legatissimo.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)]
  assert.equal(parts.length, 2)
  const measures = parts.map(part => [...part[1].matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(match => match[1]))
  assert.deepEqual(measures.map(part => part.length), [44,44])
  for (let number = 30; number <= 43; number += 1) {
    const notes = [...measures[0][number - 1].matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/g)].map(match => match[1])
    assert.equal(notes.filter(note => /<pitch>/.test(note)).length, 8, `P1 m${number}: eight written notes`)
    assert.equal((notes[0].match(/<slur\b[^>]*type="start"/g) ?? []).length, 1, `P1 m${number}: start`)
    assert.equal((notes[7].match(/<slur\b[^>]*type="stop"/g) ?? []).length, 1, `P1 m${number}: end`)
    assert.equal(/placement="above"/.test(notes[0]), number >= 35 && number <= 39, `P1 m${number}: source slur direction`)
  }
  assert.equal((parts[0][1].match(/<slur\b/g) ?? []).length, 28)
  assert.equal((parts[1][1].match(/<slur\b/g) ?? []).length, 0)
  assert.equal((measures[0][43].match(/<slur\b/g) ?? []).length, 0, 'P1 final whole note is un-slurred')
  assert.equal((parts[1][1].match(/<staccato\s*\/>/g) ?? []).length, 112)
})

test('Déliateur p70 single-line arpeggios stay in one source part and route each practice pass to one selected hand', () => {
  const bookPath = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(bookPath, 'manifest.json'), 'utf8')) as BookManifest
  for (const id of ['p70-arpeges-mains-separees-05', 'p70-arpeges-mains-separees-06']) {
    const lesson = manifest.lessons.find(item => item.id === id)!
    assert.equal(lesson.alternateHandsOnRepeat, true)
    const display = fs.readFileSync(path.join(bookPath, lesson.musicXmlPath!), 'utf8')
    const pitch = (letter: string, octave: number, alter: number) => (octave + 1) * 12 + ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as Record<string, number>)[letter] + alter
    const first = id.endsWith('05')
      ? [53,57,60,64,65,69,72,76,77,81,84,88,89,86,82,79,77,74,70,67,65,62,58,55]
      : [95,91,88,85,83,79,76,73,71,67,64,61,59,62,66,67,71,74,78,79,83,86,90,91]
    const all = [...first, ...first, first[0]]
    const written = [...display.matchAll(/<pitch>([\s\S]*?)<\/pitch>/g)].map(m => pitch(/<step>([A-G])<\/step>/.exec(m[1])![1], Number(/<octave>(\d+)<\/octave>/.exec(m[1])![1]), Number(/<alter>(-?\d+)<\/alter>/.exec(m[1])?.[1] ?? 0)))
    assert.deepEqual(written, [...first, first[0]])
    const session = createPlaySession(all.map((noteId,index)=>({id:`${id}-${index}`,noteId,start:index*1000,end:index*1000+500,velocity:80,trackId:0,hand:'right' as const})),[],createDefaultTrackProperties([0]),{mode:'practice',handSelection:'both',speed:100,leadInDuration:0,zoomPercent:100,octaveShift:0})
    for (const selection of ['right','left','both','right'] as const) {
      session.handSelection = selection
      applyBookLessonSessionConfig(session,lesson,display)
      const counts=['right','left'].map(hand=>session.notes.filter(note=>note.hand===hand).length)
      assert.deepEqual(counts,selection==='right'?[49,0]:selection==='left'?[0,49]:[24,25],`${id}: ${selection}`)
      if(id.endsWith('05')) {
        assert.equal(session.notes[0].finger,selection==='left'?5:1)
        assert.equal(session.notes[48].finger,selection==='right'?1:5)
      }
    }
  }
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
      if (lesson.alternateHandsOnRepeat) {
        assert.ok(id === 'methode-rose-deliateur' && (lesson.id === 'p05-legato-loure' || /^p70-arpeges-mains-separees-0[56]$/.test(lesson.id) || /^p73-variation-[abc]$/.test(lesson.id) || /^(?:p7[45]-variation-[ab]|p(?:7[6-9]|80)-variation-[abc])$/.test(lesson.id)))
        assert.deepEqual(lesson.trackRoles?.map(role => role.role), ['right'], `${id}: ${lesson.id} single printed part`)
        const scoreParts = [...score.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)]
        assert.equal(scoreParts.length, 1, `${lesson.id}: one source staff`)
        if (lesson.id === 'p05-legato-loure') {
          assert.equal([...scoreParts[0][1].matchAll(/<pitch>/g)].length, 113)
          assert.equal([...fs.readFileSync(path.join(dir, lesson.playbackMusicXmlPath!), 'utf8').matchAll(/<pitch>/g)].length, 226)
        } else if (/^(?:p7[45]-variation-[ab]|p(?:7[6-9]|80)-variation-[abc])$/.test(lesson.id)) {
          const expected = {'p74-variation-a':[12,8],'p74-variation-b':[10,4],'p75-variation-a':[9,8],'p75-variation-b':[12,5],'p76-variation-a':[10,8],'p76-variation-b':[9,0],'p76-variation-c':[9,0],'p77-variation-a':[8,4],'p77-variation-b':[8,4],'p77-variation-c':[8,4],'p78-variation-a':[8,6],'p78-variation-b':[8,6],'p78-variation-c':[8,2],'p79-variation-a':[8,4],'p79-variation-b':[8,4],'p79-variation-c':[8,4],'p80-variation-a':[9,8],'p80-variation-b':[6,4],'p80-variation-c':[6,4]}[lesson.id]!
          assert.equal([...scoreParts[0][1].matchAll(/<pitch>/g)].length,expected[0])
          assert.equal([...score.matchAll(/<fingering\b/g)].length,expected[1])
          assert.equal([...fs.readFileSync(path.join(dir,lesson.playbackMusicXmlPath!), 'utf8').matchAll(/<pitch>/g)].length,expected[0]*2)
          assert.match(score,/<words>etc\.<\/words>/)
        } else if (/^p73-variation-[abc]$/.test(lesson.id)) {
          const expectedHeads = lesson.id.endsWith('-a') ? 10 : 12
          assert.equal([...scoreParts[0][1].matchAll(/<pitch>/g)].length, expectedHeads, `${lesson.id}: printed pitches`)
          assert.equal([...score.matchAll(/<fingering\b/g)].length, lesson.id.endsWith('-b') ? 4 : 8, `${lesson.id}: printed fingerings`)
          assert.ok(lesson.playbackMusicXmlPath, `${lesson.id}: practice playback copy`)
          assert.equal([...fs.readFileSync(path.join(dir, lesson.playbackMusicXmlPath!), 'utf8').matchAll(/<pitch>/g)].length, expectedHeads * 2)
        } else {
          assert.equal([...scoreParts[0][1].matchAll(/<pitch>/g)].length, 25, `${lesson.id}: 25 printed noteheads`)
          assert.equal([...score.matchAll(/<fingering\b/g)].length, lesson.id.endsWith('05') ? 15 : 4, `${lesson.id}: confirmed fingering digits`)
          const playback = lesson.playbackMusicXmlPath
          assert.equal(Boolean(playback), lesson.id.endsWith('06'), `${lesson.id}: octave-safe playback sibling`)
          const playbackXml = playback ? fs.readFileSync(path.join(dir, playback), 'utf8') : score
          assert.equal((playbackXml.match(/<octave-shift/g) ?? []).length, 0, `${lesson.id}: sounding pitches not octave-shifted twice`)
        }
        assert.ok(lesson.allowedHands?.includes('left') && lesson.allowedHands.includes('right') && lesson.allowedHands.includes('both'))
      } else if (id === 'methode-rose-deliateur' && lesson.id === 'p03-tenues-main-droite') {
        assert.deepEqual(lesson.trackRoles?.map(role => role.role), ['right'])
        assert.deepEqual(lesson.allowedHands, ['right'])
      } else {
        assert.deepEqual(lesson.trackRoles?.map(role => role.role), ['right', 'left'], `${id}: ${lesson.id} hand roles`)
      }
      assert.equal(lesson.passScore, 8, `${id}: ${lesson.id} pass threshold`)
    }
  }
  const deliateur = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8')) as BookManifest
  const p4 = deliateur.lessons.find(lesson => lesson.id === 'tenues-deux-mains')!
  assert.equal(p4.pageRef, 'PDF 4')
  assert.equal(p4.musicXmlPath, 'scores/tenues-deux-mains.musicxml')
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
  assert.equal((printed.match(/<slur type="start"/g) ?? []).length, 8)
  assert.equal((printed.match(/<slur type="stop"/g) ?? []).length, 8)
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


test('Déliateur p3 right-hand sustained exercise preserves source, repeated playback and alternate fingerings', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  const lesson = manifest.lessons.find(item => item.id === 'p03-tenues-main-droite')!
  assert.ok(lesson); assert.equal(lesson.passScore, 8); assert.equal(lesson.order, 2)
  assert.equal(lesson.defaultHand, 'right'); assert.deepEqual(lesson.allowedHands, ['right'])
  const printed = fs.readFileSync(path.join(dir, lesson.musicXmlPath!), 'utf8')
  const playback = fs.readFileSync(path.join(dir, lesson.playbackMusicXmlPath!), 'utf8')
  const parts = (xml: string) => [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1])
  const pitch = (n: string) => {const s=/<step>([A-G])<\/step>/.exec(n)![1],o=Number(/<octave>(\d+)<\/octave>/.exec(n)![1]),a=Number(/<alter>(-?\d+)<\/alter>/.exec(n)?.[1]??0);return(o+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11} as Record<string,number>)[s]+a}
  const one=parts(printed),two=parts(playback);assert.equal(one.length,1);assert.equal(two.length,1)
  assert.equal([...one[0].matchAll(/<pitch>/g)].length,58);assert.equal([...two[0].matchAll(/<pitch>/g)].length,113)
  const ms=[...one[0].matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(m=>m[1]);assert.equal(ms.length,13)
  assert.equal((one[0].match(/<repeat direction="forward"/g)??[]).length,11);assert.equal((one[0].match(/<repeat direction="backward"/g)??[]).length,11)
  assert.equal((one[0].match(/<backup>/g)??[]).length,11)
  const patterns=[[61,62],[61,63],[62,63],[62,64],[63,64],[63,65],[64,65],[64,66],[65,66],[65,67],[66,67]]
  for(let i=0;i<11;i++){const notes=[...ms[i+1].matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/g)].map(m=>m[1]).filter(n=>/<voice>1<\/voice>/.test(n)&&n.includes('<pitch>'));assert.deepEqual(notes.map(pitch),[...patterns[i],...patterns[i]])}
  const end=[...ms.at(-1)!.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/g)].map(m=>m[1]).filter(n=>n.includes('<pitch>'));assert.deepEqual(end.map(pitch),[60,64]);assert.ok(end.every(n=>/<duration>4<\/duration>/.test(n)))
  const playable=extractMusicXmlFingerings(playback);assert.equal(playable.length,46);assert.ok(playable.some(f=>f.finger===2&&f.partIndex===0));assert.equal(extractMusicXmlFingerings(printed).length,24)
  const locales=['ar','ca','de','en','es','fr','hi','it','ja','ko','nl','pl','pt','ru','sl','th','tr','vi','zh']
  for(const locale of locales){const data=JSON.parse(fs.readFileSync(path.join(ROOT,`books-i18n/methode-rose-deliateur/${locale}.json`),'utf8'));assert.ok(data.lessons['p03-tenues-main-droite'].title,locale)}
  assert.deepEqual(manifest.chapters.find(item=>item.id==='ch-tenues')?.lessonIds,['tenues-introduction','p03-tenues-main-droite','tenues-deux-mains','tenues-grandes-mains'])
})

test('Déliateur p4 large-hand lesson preserves six printed measures, clef changes and both etc. marks', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8')) as BookManifest
  const lesson = manifest.lessons.find(item => item.id === 'tenues-grandes-mains')!
  assert.ok(lesson)
  assert.equal(lesson.pageRef, 'PDF 4')
  assert.equal(lesson.type, 'exercise')
  assert.equal(lesson.order, 4)
  assert.equal(lesson.title, 'Nốt ngân dài — Chỉ dành cho bàn tay lớn')
  assert.deepEqual(manifest.chapters.find(item => item.id === 'ch-tenues')?.lessonIds, ['tenues-introduction', 'p03-tenues-main-droite', 'tenues-deux-mains', 'tenues-grandes-mains'])
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur', lesson.musicXmlPath!), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
  assert.equal(parts.length, 2)
  assert.deepEqual(parts.map(part => [...part.matchAll(/<measure\b/g)].length), [6, 6])
  assert.deepEqual(parts.map(part => [...part.matchAll(/<pitch>/g)].length), [42, 42])
  assert.equal((xml.match(/<words>etc\.<\/words>/g) ?? []).length, 2)
  assert.match(parts[1], /<sign>G<\/sign>/)
  assert.equal((xml.match(/<backup>/g) ?? []).length, 12)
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
  assert.deepEqual(del.chapters.find(c => c.id === 'ch-methode')?.lessonIds, ['methode-de-travail', 'p05-legato-loure', 'rhythm-syncopation'])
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

test('Déliateur p83 extension 12 variants preserve scan-derived notes', () => {
  const file = path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json')
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as BookManifest
  const pitches = [60, 62, 64, 60, 67, 69, 65, 64]
  const durations = { a: [4,2,2,4,4,2,2,4], b: Array(8).fill(2), c: [3,1,3,1,3,1,3,1] }
  for (const variant of ['a', 'b', 'c'] as const) {
    const id = `p83-extension-12-variation-${variant}`, lesson = manifest.lessons.find(item => item.id === id)!
    assert.equal(lesson.passScore, 8); assert.deepEqual(lesson.allowedHands, ['right', 'left', 'both'])
    const xml = fs.readFileSync(path.join(ROOT, `public/books/methode-rose-deliateur/${lesson.musicXmlPath}`), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1]); assert.equal(parts.length, 2)
    for (const [hand, part] of parts.entries()) {
      const notes = [...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m => m[0]); assert.equal(notes.length, 8)
      const actual = notes.map(note => { const step = /<step>([A-G])<\/step>/.exec(note)![1], octave = Number(/<octave>(\d+)<\/octave>/.exec(note)![1]); return (octave+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11} as Record<string,number>)[step] })
      assert.deepEqual(actual, pitches.map(p => p-(hand?12:0)))
      assert.deepEqual(notes.map(note => Number(/<duration>(\d+)<\/duration>/.exec(note)![1])), durations[variant])
      const fingers = Object.fromEntries(notes.flatMap((n,i) => { const f=/<fingering>([1-5])<\/fingering>/.exec(n)?.[1]; return f?[[i,Number(f)]]:[] }))
      assert.deepEqual(fingers, variant==='a' ? {3:hand?5:1,4:hand?2:4} : {4:hand?2:4})
      assert.match(part, /<bar-style>light-light<\/bar-style>/)
      if (variant==='b') { assert.match(part, /<time symbol="common">/); assert.equal([...part.matchAll(/<slur\b/g)].length,4); assert.equal([...part.matchAll(/<staccato\b/g)].length,4) }
      if (variant==='c') { assert.deepEqual(notes.flatMap((n,i)=>n.includes('<beam number="2">backward hook</beam>')?[i]:[]),[1,3,5,7]); assert.deepEqual(notes.flatMap((n,i)=>/<dot\s*\/>/.test(n)?[i]:[]),[0,2,4,6]) }
    }
  }
})

test('Déliateur p83 extension 12 variation A preserves printed stem directions', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/scores/p83-extension-12-variation-a.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id=\"[^\"]+\">([\s\S]*?)<\/part>/g)].map(match => match[1])
  assert.equal(parts.length, 2)
  for (const part of parts) {
    const measures = [...part.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(match => match[1])
    assert.deepEqual(measures.map(measure => [...measure.matchAll(/<stem>(up|down)<\/stem>/g)].map(match => match[1])), [['up','down','down','up'], ['down','down','down','down']])
  }
})

test('Déliateur p83 extension 13 variants preserve scan-derived notes and marks', () => {
  const file = path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json')
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as BookManifest
  const pitches = [64,62,64,60,67,69]
  const specs = { a: { durations:[2,2,4,2,2,4], meter:'4/4' }, b: { durations:[4,6,2,4,4,4], meter:'3/4' }, c: { durations:[2,2,2,2,2,2], meter:'6/8' } }
  for (const variant of ['a','b','c'] as const) {
    const id = `p83-extension-13-variation-${variant}`, lesson = manifest.lessons.find(item => item.id === id)!
    assert.equal(lesson.passScore, 8); assert.deepEqual(lesson.allowedHands, ['right','left','both'])
    assert.match(lesson.title, new RegExp(` · ${specs[variant].meter} · .+${variant.toUpperCase()}$`))
    const xml = fs.readFileSync(path.join(ROOT, `public/books/methode-rose-deliateur/${lesson.musicXmlPath}`), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id=\"[^\"]+\">([\s\S]*?)<\/part>/g)].map(match => match[1]); assert.equal(parts.length, 2)
    for (const [hand, part] of parts.entries()) {
      const notes = [...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(match => match[0]); assert.equal(notes.length, 6)
      const actual = notes.map(note => { const step = /<step>([A-G])<\/step>/.exec(note)![1], octave = Number(/<octave>(\d+)<\/octave>/.exec(note)![1]); return (octave+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11} as Record<string,number>)[step] })
      assert.deepEqual(actual, pitches.map(pitch => pitch-(hand?12:0)))
      assert.deepEqual(notes.map(note => Number(/<duration>(\d+)<\/duration>/.exec(note)![1])), specs[variant].durations)
      const fingers = Object.fromEntries(notes.flatMap((note,index) => { const digit=/<fingering>([1-5])<\/fingering>/.exec(note)?.[1]; return digit?[[index,Number(digit)]]:[] }))
      assert.deepEqual(fingers, variant==='a' ? {0:3,3:hand?5:1,4:hand?2:4} : {})
      assert.match(part, /<bar-style>light-light<\/bar-style>/)
      const positions = (pattern: RegExp) => notes.flatMap((note, i) => pattern.test(note) ? [i] : [])
      assert.deepEqual(positions(/<tenuto\b/), variant === 'a' ? [2] : variant === 'b' ? [1,4,5] : [])
      assert.deepEqual(positions(/<staccato\b/), variant === 'c' ? [3,4,5] : [])
      assert.deepEqual(positions(/<slur\b[^>]*type="start"/), variant === 'c' ? [0] : [])
      assert.deepEqual(positions(/<slur\b[^>]*type="stop"/), variant === 'c' ? [3] : [])
      assert.equal([...part.matchAll(/<measure\b/g)].length, variant === 'b' ? 2 : 1)
      assert.equal([/<beats>(\d+)<\/beats>/.exec(part)![1], /<beat-type>(\d+)<\/beat-type>/.exec(part)![1]].join('/'), specs[variant].meter)
      assert.doesNotMatch(lesson.title, /\(6\/8\)/)
      assert.match(parts[0], /<words>etc\.<\/words>/)
      if (variant === 'c') assert.deepEqual(positions(/<beam number="1">begin<\/beam>/), [0,3])
    }
  }
})

test('Déliateur p84 extension 14 variants preserve printed notes and signs', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8')) as BookManifest
  const expected = [60,69,67,65,64,65,64,65], specs = { a:{meter:[3,4],dur:[2,2,4,4,2,2,4,4]}, b:{meter:[4,4],dur:Array(8).fill(2)}, c:{meter:[4,4],dur:[3,1,3,1,2,2,2,2]} }
  for (const variant of ['a','b','c'] as const) {
    const id=`p84-extension-variation-${variant}`, lesson=manifest.lessons.find(item=>item.id===id)!
    assert.equal(lesson.passScore,8); assert.deepEqual(lesson.allowedHands,['right','left','both']); assert.match(lesson.title,new RegExp(` · ${specs[variant].meter[0]}/${specs[variant].meter[1]} · .+${variant.toUpperCase()}$`))
    const xml=fs.readFileSync(path.join(ROOT,`public/books/methode-rose-deliateur/${lesson.musicXmlPath}`),'utf8'),parts=[...xml.matchAll(/<part\s+id=\"[^\"]+\">([\s\S]*?)<\/part>/g)].map(m=>m[1]);assert.equal(parts.length,2)
    for(const [hand,part] of parts.entries()){
      const notes=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0]);assert.equal(notes.length,8)
      assert.deepEqual([Number(/<beats>(\d+)<\/beats>/.exec(part)![1]),Number(/<beat-type>(\d+)<\/beat-type>/.exec(part)![1])],specs[variant].meter)
      const pitch=notes.map(note=>{const step=/<step>([A-G])<\/step>/.exec(note)![1],oct=Number(/<octave>(\d+)<\/octave>/.exec(note)![1]);return (oct+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11} as Record<string,number>)[step]})
      assert.deepEqual(pitch,expected.map(n=>n-hand*12));assert.deepEqual(notes.map(note=>Number(/<duration>(\d+)<\/duration>/.exec(note)![1])),specs[variant].dur)
      const fingers=Object.fromEntries(notes.flatMap((note,i)=>{const digit=/<fingering>([1-5])<\/fingering>/.exec(note)?.[1];return digit?[[i,Number(digit)]]:[]}));assert.deepEqual(fingers,variant==='a'?{0:hand?5:1,1:hand?1:5}:{})
      if(variant==='a')assert.equal([...part.matchAll(/<measure\b/g)].length,2)
      if(variant==='b'){assert.match(part,/<time symbol=\"common\"/);assert.deepEqual(notes.map(note=>/<tenuto\b/.test(note)),[true,false,false,false,true,false,false,false]);assert.deepEqual(notes.map(note=>(note.match(/<slur\b/g)??[]).length),[1,1,0,0,1,1,0,0]);assert.deepEqual(notes.map(note=>/<staccato\b/.test(note)),[false,true,true,true,false,true,true,true])}
      if(variant==='c'){assert.deepEqual(notes.map(note=>note.match(/<dot\s*\/>/g)?.length??0),[1,0,1,0,0,0,0,0]);assert.deepEqual(notes.map(note=>/<tenuto\b/.test(note)),[true,false,true,false,false,true,true,true]);assert.deepEqual(notes.flatMap((note,i)=>note.includes('<beam number=\"2\">backward hook</beam>')?[i]:[]),[1,3])}
      assert.match(part,/<bar-style>light-light<\/bar-style>/)
    }
  }
})

test('Déliateur p85 extension 15 and 16 variants preserve source notes and marks', () => {
  const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest
  const cases=[
    ['15','a',[60,69,64,65,67,69,65,64],[4,2,2,4,4,2,2,4],[3,4],{0:1,1:5,2:2,3:3},{0:5,1:1,2:4,3:3}],
    ['15','b',[60,69,64,65,67,69,65,64],Array(8).fill(2),[4,4],{0:1,1:5,2:2},{0:5,1:1,2:4}],
    ['15','c',[60,69,64,65,67,69,65,64],[2,2,3,1,2,2,3,1],[4,4],{0:1,1:5,2:2},{0:5,1:1,2:4}],
    ['16','a',[67,65,64,62,64,60],[4,2,2,4,2,2],[4,4],{0:5,5:1},{0:1}],
    ['16','b',[67,65,64,62,64,60],Array(6).fill(2),[6,8],{5:1},{}],
    ['16','c',[67,65,64,62,64,60],[3,1,4,3,1,4],[4,4],{4:1},{}],
  ] as const
  for(const [exercise,variant,pitches,durations,meter,fingerR,fingerL]of cases){
    const id=`p85-extension-${exercise}-variation-${variant}`,lesson=manifest.lessons.find(item=>item.id===id)!;assert.ok(lesson.title.includes(' · '+meter.join('/')+' · '));assert.equal(lesson.passScore,8);assert.deepEqual(lesson.allowedHands,['right','left','both'])
    const xml=fs.readFileSync(path.join(ROOT,`public/books/methode-rose-deliateur/${lesson.musicXmlPath}`),'utf8'),parts=[...xml.matchAll(/<part\s+id=\"[^\"]+\">([\s\S]*?)<\/part>/g)].map(m=>m[1]);assert.equal(parts.length,2)
    for(const [hand,part]of parts.entries()){
      const notes=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0]);assert.equal(notes.length,pitches.length)
      if(variant==='c')for(const n of notes.filter(n=>n.includes('backward hook')))assert.ok(n.includes('<beam number="1">end</beam>'))
      assert.deepEqual([Number(/<beats>(\d+)<\/beats>/.exec(part)![1]),Number(/<beat-type>(\d+)<\/beat-type>/.exec(part)![1])],meter)
      const actual=notes.map(n=>{const st=/<step>([A-G])<\/step>/.exec(n)![1],oct=Number(/<octave>(\d+)<\/octave>/.exec(n)![1]);return(oct+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11}as Record<string,number>)[st]});assert.deepEqual(actual,pitches.map(n=>n-hand*12));assert.deepEqual(notes.map(n=>Number(/<duration>(\d+)<\/duration>/.exec(n)![1])),durations)
      const digits=Object.fromEntries(notes.flatMap((n,i)=>{const f=/<fingering>([1-5])<\/fingering>/.exec(n)?.[1];return f?[[i,Number(f)]]:[]}));assert.deepEqual(digits,hand?fingerL:fingerR)
      assert.match(part,/<bar-style>light-light<\/bar-style>/)
      if(exercise==='15'&&variant==='a'){assert.equal([...part.matchAll(/<measure\b/g)].length,2);assert.deepEqual(notes.map(n=>/<tenuto\b/.test(n)),[true,false,false,false,true,false,false,false])}
      if(exercise==='15'&&variant==='b'){assert.match(part,/<time symbol=\"common\"/);assert.equal([...part.matchAll(/<staccato\b/g)].length,4);assert.deepEqual(notes.map(n=>/<slur\b/.test(n)),[false,false,false,false,true,false,false,true])}
      if(exercise==='15'&&variant==='c'){assert.deepEqual(notes.map(n=>/<tenuto\b/.test(n)),[false,false,true,false,false,false,true,false]);assert.deepEqual(notes.flatMap((n,i)=>n.includes('<beam number=\"2\">backward hook</beam>')?[i]:[]),[3,7]);assert.deepEqual(notes.map(n=>n.match(/<dot\s*\/>/g)?.length??0),[0,0,1,0,0,0,1,0])}
      if(exercise==='16'&&variant==='a')assert.deepEqual(notes.map(n=>/<tenuto\b/.test(n)),[true,false,false,true,false,false])
      if(exercise==='16'&&variant==='b'){assert.equal([...part.matchAll(/<slur\b/g)].length,4);assert.equal([...part.matchAll(/<staccato\b/g)].length,3)}
      if(exercise==='16'&&variant==='c'){assert.deepEqual(notes.flatMap((n,i)=>n.includes('<beam number=\"2\">backward hook</beam>')?[i]:[]),[1,4]);assert.deepEqual(notes.map(n=>/<tenuto\b/.test(n)),[true,false,false,true,false,false])}
    }
  }
})

test('Déliateur p83 #13 preserves both staff lines and dotted-quarter close', () => {
  const file = path.join(ROOT, 'public/books/methode-rose-deliateur/scores/p83-extension-13.musicxml')
  const xml = fs.readFileSync(file, 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
  assert.equal(parts.length, 2)
  for (const part of parts) {
    const measures = [...part.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(match => match[1])
    assert.equal(measures.length, 16)
    assert.deepEqual(measures.map(measure => [...measure.matchAll(/<pitch>/g)].length), [...Array(7).fill(6), 4, ...Array(7).fill(6), 4])
    assert.match(measures[7], /<step>C<\/step>[\s\S]*?<duration>6<\/duration>[\s\S]*?<dot\s*\/>/)
    assert.match(measures[15], /<step>G<\/step>[\s\S]*?<duration>6<\/duration>[\s\S]*?<dot\s*\/>/)
    assert.match(measures[15], /<bar-style>light-heavy<\/bar-style>/)
  }
})

test('Déliateur p100 #39 preserves pickup, written measures and final half note', () => {
  const file = path.join(ROOT, 'public/books/methode-rose-deliateur/scores/p100-doigts-faibles-39.musicxml')
  const xml = fs.readFileSync(file, 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
  assert.equal(parts.length, 2)
  for (const part of parts) {
    const measures = [...part.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(match => match[1])
    assert.equal(measures.length, 17)
    assert.match(part, /<measure number="0" implicit="yes">[\s\S]*?<duration>2<\/duration>/)
    assert.deepEqual(measures.map(measure => [...measure.matchAll(/<pitch>/g)].length), [1, 8, 8, 8, 8, 8, 8, 8, 6, 8, 8, 8, 8, 8, 8, 8, 5])
    assert.match(measures[8], /<step>E<\/step>[\s\S]*?<duration>6<\/duration>[\s\S]*?<type>quarter<\/type>[\s\S]*?<dot\s*\/>/)
    assert.match(measures[16], /<step>E<\/step>[\s\S]*?<duration>8<\/duration>[\s\S]*?<type>half<\/type>/)
    assert.match(measures[16], /<bar-style>light-heavy<\/bar-style>/)
  }
})

test('Déliateur p103 exercises 44 and 45 stay in printed order', () => {
  const file = path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json')
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as BookManifest
  const chapter = manifest.chapters.find(item => item.id === 'ch-extensions-avancees')!
  const fortyFour = manifest.lessons.findIndex(item => item.id === 'p103-alterations-44')
  const fortyFive = manifest.lessons.findIndex(item => item.id === 'p103-alterations-45')
  assert.ok(fortyFour >= 0 && fortyFive >= 0)
  assert.deepEqual(chapter.lessonIds.filter(id => id === 'p103-alterations-44' || id === 'p103-alterations-45'), ['p103-alterations-44', 'p103-alterations-45'])
  assert.deepEqual(manifest.lessons.filter(item => item.id === 'p103-alterations-44' || item.id === 'p103-alterations-45').map(item => item.id), ['p103-alterations-44', 'p103-alterations-45'])
  assert.ok(fortyFour < fortyFive)
})

test('Déliateur p84 and p97 preserve both printed closing whole notes', () => {
  for (const id of ['p84-extension', 'p97-extension-34']) {
    const file = path.join(ROOT, 'public/books/methode-rose-deliateur/scores', `${id}.musicxml`)
    const xml = fs.readFileSync(file, 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
    assert.equal(parts.length, 2)
    assert.deepEqual(parts.map(part => [...part.matchAll(/<measure\b/g)].length), [15, 15])
    assert.deepEqual(parts.map(part => [...part.matchAll(/<pitch>/g)].length), [113, 113])
    for (const [index, pitch] of [[0, 'G4'], [1, 'G3']] as const) {
      const finalMeasure = [...parts[index].matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].at(-1)?.[1] ?? ''
      assert.match(finalMeasure, new RegExp(`<step>G<\\/step>[\\s\\S]*<octave>${pitch[1]}<\\/octave>`))
      assert.match(finalMeasure, /<duration>16<\/duration>[\s\S]*?<type>whole<\/type>/)
      assert.match(finalMeasure, /<bar-style>light-heavy<\/bar-style>/)
    }
  }
})


test('Rose book manifests use an 8/10 default and Déliateur p69 preserves octave triplets', () => {
  for (const id of ['methode-rose', 'methode-rose-essor', 'methode-rose-deliateur']) {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, `public/books/${id}/manifest.json`), 'utf8')) as BookManifest
    assert.equal(manifest.defaultPassScore, 8, `${id}: default pass threshold`)
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8')) as BookManifest
  const lesson = manifest.lessons.find(item => item.id === 'p69-deplacements-octaves')!
  assert.equal(lesson.passScore, 8)
  assert.equal(lesson.pageRef, 'PDF 69')
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur', lesson.musicXmlPath!), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
  assert.equal(parts.length, 2)
  for (const part of parts) {
    const measures = [...part.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(match => match[1])
    assert.equal(measures.length, 6)
    assert.equal([...part.matchAll(/<pitch>/g)].length, 60)
    assert.equal([...part.matchAll(/<time-modification>/g)].length, 48)
    assert.deepEqual(measures.map(measure => [...measure.matchAll(/<note\b(?:(?!<chord\s*\/>)[\s\S])*?<pitch>/g)].length), [6, 6, 2, 6, 6, 2])
  }
  assert.match(parts[0], /<sign>F<\/sign>[\s\S]*?<line>4<\/line>/)
  assert.match(parts[0], /<step>C<\/step>[\s\S]*?<octave>6<\/octave>/)
  assert.match(parts[1], /<step>C<\/step>[\s\S]*?<octave>2<\/octave>/)
  assert.match(parts[0], /<bar-style>light-heavy<\/bar-style>/)
})


test('Déliateur p69 octave score places final bass-clef change after its opening octave', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/scores/p69-deplacements-octaves.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
  const measures = [...parts[0].matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(match => match[1])
  const final = measures[5]
  const firstPitch = final.indexOf('<step>C</step>')
  const clef = final.indexOf('<sign>F</sign>')
  const lastChord = final.lastIndexOf('<step>C</step>')
  assert.ok(firstPitch >= 0 && firstPitch < clef && clef < lastChord)
  assert.match(final, /<sign>F<\/sign>[\s\S]*?<line>4<\/line>/)
})

test('Déliateur p69 accord score preserves octaves, pedal and dotted close', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/scores/p69-deplacements-accords.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
  assert.equal(parts.length, 2)
  for (const part of parts) {
    assert.equal([...part.matchAll(/<measure\b/g)].length, 5)
    assert.equal([...part.matchAll(/<pitch>/g)].length, 103)
  }
  assert.match(parts[0], /<step>G<\/step>[\s\S]*?<octave>6<\/octave>/)
  assert.match(parts[0], /<step>C<\/step>[\s\S]*?<octave>7<\/octave>/)
  assert.match(parts[1], /<pedal type="start"/)
  assert.match(parts[1], /<pedal type="stop"/)
  assert.match(parts[0], /<duration>6<\/duration>[\s\S]*?<type>half<\/type>[\s\S]*?<dot\s*\/>/)
  assert.match(parts[0], /<bar-style>light-heavy<\/bar-style>/)
})


test('Déliateur p69 chord shifts keep both hands two octaves apart', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/scores/p69-deplacements-accords.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
  const pitches = parts.map(part => [...part.matchAll(/<pitch>\s*<step>([A-G])<\/step>\s*(?:<alter>-?\d+<\/alter>\s*)?<octave>(\d+)<\/octave>\s*<\/pitch>/g)].map(match => `${match[1]}${match[2]}`))
  assert.deepEqual(pitches[0].map(pitch => pitch[0]), pitches[1].map(pitch => pitch[0]))
  assert.deepEqual(pitches[0].map((pitch, index) => Number(pitch.slice(1)) - Number(pitches[1][index].slice(1))), Array(103).fill(2))
  assert.equal((parts[0].match(/<pedal\b/g) ?? []).length, 0)
  assert.equal((parts[1].match(/<pedal\b/g) ?? []).length, 2)
})

test('Déliateur p70 large-hand and small-hand chords preserve source octave variants', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur/scores')
  const parse = (id: string) => [...fs.readFileSync(path.join(dir, `${id}.musicxml`), 'utf8').matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => [...match[1].matchAll(/<pitch>\s*<step>([A-G])<\/step>\s*(?:<alter>-?\d+<\/alter>\s*)?<octave>(\d+)<\/octave>\s*<\/pitch>/g)].map(p => `${p[1]}${p[2]}`))
  const large = parse('p70-accords-grandes-mains')
  const small = parse('p70-accords-petites-mains')
  assert.deepEqual(large.map(part => part.length), [80, 80])
  assert.deepEqual(small.map(part => part.length), [60, 60])
  assert.deepEqual(large[0].filter((_, index) => index % 4 !== 0), small[0])
  const book = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8')) as BookManifest
  const chapter = book.chapters.find(item => item.id === 'ch-deplacements-accords')!
  assert.ok(chapter.lessonIds.indexOf('p69-deplacements-accords') < chapter.lessonIds.indexOf('p69-deplacements-octaves'))
  const vi = JSON.parse(fs.readFileSync(path.join(ROOT, 'books-i18n/methode-rose-deliateur/vi.json'), 'utf8'))
  assert.match(vi.lessons['p70-accords-grandes-mains'].summary, /quãng tám/)
  assert.doesNotMatch(vi.lessons['p70-accords-grandes-mains'].summary, /เริ่ม/)
  for (let i = 0; i < large[0].length; i++) assert.equal(Number(large[0][i].slice(1)) - Number(large[1][i].slice(1)), 2)
  for (let i = 0; i < small[0].length; i++) assert.equal(Number(small[0][i].slice(1)) - Number(small[1][i].slice(1)), 1)
  assert.match(fs.readFileSync(path.join(dir, 'p70-accords-grandes-mains.musicxml'), 'utf8'), /<words>etc\.<\/words>/)
  for (const id of ['p70-accords-grandes-mains', 'p70-accords-petites-mains']) {
    const score = fs.readFileSync(path.join(dir, `${id}.musicxml`), 'utf8')
    assert.equal([...score.matchAll(/<words>etc\.<\/words>/g)].length, 1)
    assert.equal([...score.matchAll(/<wedge type="diminuendo"/g)].length, 1)
    assert.equal([...score.matchAll(/<wedge type="stop"/g)].length, 1)
  }
})


test('Déliateur p70 diminished-seventh arpeggio preserves clefs, accidentals, repeat and close', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/scores/p70-arpege-septieme-diminuee.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
  assert.equal(parts.length, 2)
  for (const part of parts) {
    assert.equal([...part.matchAll(/<pitch>/g)].length, 19)
    assert.equal([...part.matchAll(/<beam\b/g)].length, 18)
    assert.match(part, /<repeat direction="backward"\s*\/>/)
    assert.match(part, /<duration>4<\/duration>[\s\S]*?<type>half<\/type>/)
  }
  assert.match(parts[0], /<step>E<\/step>[\s\S]*?<alter>-1<\/alter>/)
  assert.match(parts[0], /<step>G<\/step>[\s\S]*?<alter>-1<\/alter>/)
  assert.match(parts[1], /<sign>G<\/sign>[\s\S]*?<line>2<\/line>[\s\S]*?<sign>F<\/sign>/)
  const decode = (part: string) => [...part.matchAll(/<pitch>\s*<step>([A-G])<\/step>\s*(?:<alter>(-?\d+)<\/alter>\s*)?<octave>(\d+)<\/octave>\s*<\/pitch>/g)].map(p => `${p[1]}${Number(p[2] ?? 0) === 1 ? '#' : Number(p[2] ?? 0) === -1 ? 'b' : ''}${p[3]}`)
  assert.deepEqual(parts.map(decode), [
    ['C4','Eb4','Gb4','A4','C5','Eb5','Gb5','A5','C6','A5','C6','A5','Gb5','Eb5','C5','A4','Gb4','Eb4','C4'],
    ['A2','C3','Eb3','Gb3','A3','C4','Eb4','Gb4','A4','Gb4','A4','Gb4','Eb4','C4','A3','Gb3','Eb3','C3','A2'],
  ])
  assert.match(parts[0], /<bar-style>light-heavy<\/bar-style>[\s\S]*?<repeat direction="backward"\s*\/>/)
})


test('Déliateur p70 diminished arpeggio variants preserve their printed pitch lines', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur/scores')
  const checks = [
    ['p70-arpege-septieme-diminuee-02', ['C#4', 'E4', 'G4', 'A#4', 'C#5', 'E5', 'G5', 'A#5', 'C#6', 'A#5', 'C#6', 'A#5', 'G5']],
    ['p70-arpege-septieme-diminuee-03', ['D4', 'F4', 'Ab4', 'B4', 'D5', 'F5', 'Ab5', 'B5', 'D6', 'B5', 'D6', 'B5', 'Ab5']],
    ['p70-arpege-septieme-diminuee-04', ['Eb4', 'Gb4', 'A4', 'C5']],
  ] as const
  for (const [id, expected] of checks) {
    const xml = fs.readFileSync(path.join(dir, `${id}.musicxml`), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(match => match[1])
    assert.equal(parts.length, 2)
    const left = id.endsWith('-04') ? ['C3','Eb3','Gb3','A3'] : id.endsWith('-02') ? ['A#2','C#3','E3','G3','A#3','C#4','E4','G4','A#4','G4','A#4','G4','E4'] : ['B2','D3','F3','Ab3','B3','D4','F4','Ab4','B4','Ab4','B4','Ab4','F4']
    const decode = (part: string) => [...part.matchAll(/<pitch>\s*<step>([A-G])<\/step>\s*(?:<alter>(-?\d+)<\/alter>\s*)?<octave>(\d+)<\/octave>/g)].map(p => `${p[1]}${Number(p[2] ?? 0) === 1 ? '#' : Number(p[2] ?? 0) === -1 ? 'b' : ''}${p[3]}`)
    assert.deepEqual(parts.map(decode), [expected, left])
    if (id.endsWith('-04')) {
      assert.deepEqual([...parts[0].matchAll(/<fingering>(\d+)<\/fingering>/g)].map(m => Number(m[1])), [3,1,2])
      assert.deepEqual([...parts[1].matchAll(/<fingering>(\d+)<\/fingering>/g)].map(m => Number(m[1])), [5,4,3,2])
      assert.equal([...parts[0].matchAll(/<accidental>natural<\/accidental>/g)].length, 1)
      assert.equal([...parts[1].matchAll(/<accidental>flat<\/accidental>/g)].length, 2)
    }
    assert.match(parts[0], /<words>etc\.<\/words>/)
    for (const part of parts) {
      assert.equal([...part.matchAll(/<pitch>/g)].length, expected.length)
      const measure = part.match(/<measure\b[^>]*>([\s\S]*?)<\/measure>/)?.[1] ?? ''
      const forward = measure.indexOf('<repeat direction="forward"')
      const firstNote = measure.indexOf('<note>')
      assert.ok(forward >= 0 && firstNote > forward, `${id} forward repeat must precede first note`)
      assert.match(part, /<bar-style>light-heavy<\/bar-style>[\s\S]*?<repeat direction="backward"\s*\/>/)
    }
  }
})

test('Déliateur p70 separate-hands arpeggio preserves 18-note repeat, split clefs and final note', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/scores/p70-arpeges-mains-separees-01.musicxml'), 'utf8')
  const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1])
  assert.equal(parts.length, 2)
  for (const part of parts) {
    assert.equal([...part.matchAll(/<pitch>/g)].length, 19)
    assert.equal([...part.matchAll(/<type>eighth<\/type>/g)].length, 18)
    assert.match(part, /<repeat direction="backward"\s*\/>[\s\S]*?<type>half<\/type>/)
  }
  const clefs = parts[1].split('<sign>')
  assert.deepEqual(clefs.slice(1).map(chunk => chunk[0]), ['F', 'G', 'F'])
  assert.deepEqual(clefs.slice(1).map(chunk => chunk.split('<pitch>').length - 1), [6, 6, 7])
  assert.ok(!xml.includes('etc.'))
})

test('Déliateur p70 separate-hand variants preserve printed pitches, clefs and repeats', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur/scores')
  const checks = [
    ['p70-arpeges-mains-separees-02', ['B5','C#6','B5','G#5','E5','C#5','B4','G#4','E4','C#4','E4','G#4','B4'], ['E3','C#3','E3','G#3','B3','C#4','E4','G#4','B4','C#5','B4','G#4','E4'], 6],
    ['p70-arpeges-mains-separees-03', ['C#6','E6','C#6','B5','G#5','E5','C#5'], ['G#2','E2','G#2','B2','C#3','E3','G#3'], -1],
    ['p70-arpeges-mains-separees-04', ['E6','G#6','E6','C#6','B5','G#5','E5'], ['B2','G#2','B2','C#3','E3','G#3','B3'], -1],
  ] as const
  const decode = (part: string) => [...part.matchAll(/<pitch>\s*<step>([A-G])<\/step>\s*(?:<alter>(-?\d+)<\/alter>\s*)?<octave>(\d+)<\/octave>/g)].map(m => `${m[1]}${Number(m[2] ?? 0) === 1 ? '#' : ''}${m[3]}`)
  for (const [id, right, left, clefAt] of checks) {
    const xml = fs.readFileSync(path.join(dir, `${id}.musicxml`), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1])
    assert.deepEqual(parts.map(decode), [right, left])
    for (const part of parts) {
      assert.equal([...part.matchAll(/<type>eighth<\/type>/g)].length, right.length)
      assert.match(part, /<repeat direction="forward"\s*\/>[\s\S]*?<repeat direction="backward"\s*\/>/)
    }
    assert.match(parts[0], /<words>etc\.<\/words>/)
    if (clefAt >= 0) {
      const clefs = [...parts[1].matchAll(/<clef>[\s\S]*?<sign>([GF])<\/sign>/g)].map(m => m[1])
      assert.deepEqual(clefs, ['F','G'])
      assert.equal(parts[1].split('<sign>G</sign>')[0].split('<pitch>').length - 1, clefAt)
    }
  }
})

test('Déliateur p86 extensions 17/18 variants preserve source notes and articulation', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur/scores')
  const cases = [
    ['17','a',[60,65,64,67,65,69,67,64],[4,2,2,4,4,2,2,4],[3,4],{0:1,1:3},{0:5,1:3},[0,4],[],[],[]],
    ['17','b',[60,65,64,67,65,69,67,64],Array(8).fill(2),[4,4],{},{},[],[0,1,2,3],[4,7],[]],
    ['17','c',[60,65,64,67,65,69,67,64],[1,3,1,3,1,3,1,3],[4,4],{},{},[1,3,5,7],[],[],[0,2,4,6]],
    ['18','a',[60,67,69,67,65,67,64,65],[4,4,2,2,4,4,2,2],[3,4],{0:1,1:4},{0:5,1:2},[2,3,6,7],[],[],[]],
    ['18','b',[60,67,69,67,65,67,64,65],Array(8).fill(2),[4,4],{0:1,1:4},{0:5,1:2},[],[4,5,6,7],[0,4],[]],
    ['18','c',[60,67,69,67,65,67,64,65],[3,1,2,2,3,1,2,2],[4,4],{1:4},{1:2},[0,4],[],[],[]],
  ] as const
  for (const [exercise,variant,pitches,durations,meter,fingerR,fingerL,tenutos,staccatos,slur,forward] of cases) {
    const id=`p86-extension-${exercise}-variation-${variant}`,lesson=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')).lessons.find((item: {id:string})=>item.id===id)!
    assert.ok(lesson.title.includes(' · '+meter.join('/')+' · '));assert.equal(lesson.passScore,8);assert.deepEqual(lesson.allowedHands,['right','left','both'])
    const xml=fs.readFileSync(path.join(dir,`${id}.musicxml`),'utf8'),parts=[...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m=>m[1]);assert.equal(parts.length,2)
    for(const [hand,part] of parts.entries()){
      const notes=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0]);assert.equal(notes.length,pitches.length)
      const actual=notes.map(n=>{const st=/<step>([A-G])<\/step>/.exec(n)![1],oct=Number(/<octave>(\d+)<\/octave>/.exec(n)![1]);return(oct+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11}as Record<string,number>)[st]});assert.deepEqual(actual,pitches.map(n=>n-hand*12))
      assert.deepEqual(notes.map(n=>Number(/<duration>(\d+)<\/duration>/.exec(n)![1])),durations)
      assert.deepEqual([Number(/<beats>(\d+)<\/beats>/.exec(part)![1]),Number(/<beat-type>(\d+)<\/beat-type>/.exec(part)![1])],meter)
      const digits=Object.fromEntries(notes.flatMap((n,i)=>{const f=/<fingering>([1-5])<\/fingering>/.exec(n)?.[1];return f?[[i,Number(f)]]:[]}));assert.deepEqual(digits,hand?fingerL:fingerR)
      assert.deepEqual(notes.flatMap((n,i)=>/<tenuto/.test(n)?[i]:[]),tenutos);assert.deepEqual(notes.flatMap((n,i)=>/<staccato/.test(n)?[i]:[]),staccatos)
      assert.deepEqual(notes.flatMap((n,i)=>/<slur\s+type="start"/.test(n)?[i]:[]),slur.length?[slur[0]]:[]);assert.deepEqual(notes.flatMap((n,i)=>/<slur\s+type="stop"/.test(n)?[i]:[]),slur.length?[slur[1]]:[])
      assert.match(part,/<bar-style>light-light<\/bar-style>/)
      if(variant==='a'){assert.equal([...part.matchAll(/<measure\b/g)].length,2);assert.deepEqual(notes.map(n=>/<stem>up<\/stem>/.test(n)),[true,false,false,false,false,false,false,false])}
      else{assert.equal([...part.matchAll(/<measure\b/g)].length,1);assert.match(part,/<time symbol="common">/)}
      assert.deepEqual(notes.flatMap((n,i)=>n.includes('backward hook')?[i]:[]),exercise==='18'&&variant==='c'?[1,5]:[])
      assert.deepEqual(notes.flatMap((n,i)=>n.includes('forward hook')?[i]:[]),forward)
      if(variant==='c')assert.deepEqual(notes.map(n=>n.match(/<dot\s*\/>/g)?.length??0),durations.map(d=>d===3?1:0))
    }
    assert.equal([...xml.matchAll(/<words>etc\.<\/words>/g)].length,1)
  }
})

test('Déliateur p87 extension 19 variants and advice preserve print', () => {
  const dir=path.join(ROOT,'public/books/methode-rose-deliateur/scores')
  const cases=[
    ['a',[60,64,62,60,69,67,65,64,65],[2,2,1,1,2,2,1,1,6],[9,8],{0:1,1:3,3:1,4:5},{0:5,1:3,3:5,4:1},[]],
    ['b',[60,64,62,60,69,67,65,64,65],Array(9).fill(2),[9,8],{}, {},[4,5,6,7,8]],
    ['c',[60,64,62,60,69,67,65,64,65],[2,3,1,2,3,1,2,2,2],[3,8],{}, {},[]],
  ] as const
  for(const [variant,pitches,durations,meter,right,left,staccato]of cases){
    const id=`p87-extension-19-variation-${variant}`,manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest,lesson=manifest.lessons.find(x=>x.id===id)!;assert.ok(lesson.title.includes(' · '+meter.join('/')+' · '));assert.equal(lesson.passScore,8)
    const xml=fs.readFileSync(path.join(dir,`${id}.musicxml`),'utf8'),parts=[...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m=>m[1]);assert.equal(parts.length,2)
    for(const [hand,part]of parts.entries()){
      const notes=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0]);assert.equal(notes.length,9)
      const actual=notes.map(n=>{const st=/<step>([A-G])<\/step>/.exec(n)![1],oct=Number(/<octave>(\d+)<\/octave>/.exec(n)![1]);return(oct+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11}as Record<string,number>)[st]});assert.deepEqual(actual,pitches.map(n=>n-hand*12));assert.deepEqual(notes.map(n=>Number(/<duration>(\d+)<\/duration>/.exec(n)![1])),durations)
      const digits=Object.fromEntries(notes.flatMap((n,i)=>{const f=/<fingering>([1-5])<\/fingering>/.exec(n)?.[1];return f?[[i,Number(f)]]:[]}));assert.deepEqual(digits,hand?left:right)
      assert.deepEqual(notes.flatMap((n,i)=>/<staccato/.test(n)?[i]:[]),staccato);assert.match(part,/<bar-style>light-light<\/bar-style>/)


      const primary = notes.map(n => /<beam number="1">([^<]+)</.exec(n)?.[1] ?? '')
      const secondary = notes.map(n => /<beam number="2">([^<]+)</.exec(n)?.[1] ?? '')
      const triple = ['begin', 'continue', 'end']
      assert.deepEqual(primary, variant === 'a' ? ['begin','continue','continue','end','begin','continue','continue','end',''] : [...triple,...triple,...triple])
      assert.deepEqual(secondary, variant === 'a' ? ['','','begin','end','','','begin','end',''] : variant === 'c' ? ['','','backward hook','','','backward hook','','',''] : Array(9).fill(''))
      assert.deepEqual([Number(/<beats>(\d+)/.exec(part)![1]), Number(/<beat-type>(\d+)/.exec(part)![1])], meter)
      assert.deepEqual(notes.flatMap((n,i) => n.includes('<tenuto') ? [i] : []), variant === 'c' ? [1,4,6,7,8] : [])
      assert.deepEqual(notes.map(n => /<slur type="([^"]+)"/.exec(n)?.[1] ?? ''), variant === 'b' ? ['start','','stop','start','stop','','','',''] : Array(9).fill(''))
      assert.deepEqual(notes.map(n => (n.match(/<dot\s*\/>/g) ?? []).length), durations.map(d => d === 3 || d === 6 ? 1 : 0))
      if(variant==='c')assert.equal([...part.matchAll(/<measure\b/g)].length,3);else assert.equal([...part.matchAll(/<measure\b/g)].length,1)
    }
    assert.equal([...xml.matchAll(/<words>etc\.<\/words>/g)].length,1)
  }
  for(const locale of ['ar','ca','de','en','es','fr','hi','it','ja','ko','nl','pl','pt','ru','sl','th','tr','vi','zh']){
    const data=JSON.parse(fs.readFileSync(path.join(ROOT,`books-i18n/methode-rose-deliateur/${locale}.json`),'utf8'));assert.equal(data.lessons['p87-advice-legato'].theoryBlocks.filter((b:{kind:string})=>b.kind==='paragraph').length,2,locale)
  }
  const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest;assert.equal(manifest.lessons.find(x=>x.id==='p87-advice-legato')?.theoryBlocks?.length,2)
})

test('Déliateur p88 variants preserve source pitches, rhythms and notation', () => {
  const dir=path.join(ROOT,'public/books/methode-rose-deliateur/scores')
  const cases=[
    ['20','a',[60,67,65,64,62,64],[1,1,2,1,1,2],[2,4],{0:1,1:5,5:3},{0:5,1:1,5:3},[],[],[]],
    ['20','b',[60,67,65,64,62,64],Array(6).fill(2),[6,8],{5:3},{5:3},[3,4,5],[],[0,3]],
    ['20','c',[60,67,65,64,62,64],[3,1,2,3,1,2],[6,8],{}, {},[],[0,3],[]],
    ['21','a',[60,64,67,64,65,64,62,64],[2,2,4,4,2,2,4,4],[3,4],{7:3},{7:3},[6],[4,5],[5,6]],
    ['21','b',[60,64,67,64,65,64,62,64],Array(8).fill(2),[4,4],{}, {},[0,1,4,5],[2,6],[2,3,6,7]],
    ['21','c',[60,64,67,64,65,64,62,64],[3,1,1,1,3,1,1,1],[3,8],{}, {},[],[0,4],[]],
  ] as const
  for(const [exercise,variant,pitches,durations,meter,right,left,staccato,tenuto,slurs] of cases){
    const id=`p88-rapprochement-${exercise}-variation-${variant}`,manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest,lesson=manifest.lessons.find(x=>x.id===id)!;assert.ok(lesson.title.includes(' · '+meter.join('/')+' · '));assert.equal(lesson.passScore,8)
    const xml=fs.readFileSync(path.join(dir,`${id}.musicxml`),'utf8'),parts=[...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m=>m[1]);assert.equal(parts.length,2)
    for(const [hand,part]of parts.entries()){
      const notes=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0]);assert.equal(notes.length,pitches.length)
      const actual=notes.map(n=>{const st=/<step>([A-G])<\/step>/.exec(n)![1],oct=Number(/<octave>(\d+)<\/octave>/.exec(n)![1]);return(oct+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11}as Record<string,number>)[st]});assert.deepEqual(actual,pitches.map(n=>n-hand*12));assert.deepEqual(notes.map(n=>Number(/<duration>(\d+)<\/duration>/.exec(n)![1])),durations)
      const digits=Object.fromEntries(notes.flatMap((n,i)=>{const f=/<fingering>([1-5])<\/fingering>/.exec(n)?.[1];return f?[[i,Number(f)]]:[]}));assert.deepEqual(digits,hand?left:right)
      assert.deepEqual(notes.flatMap((n,i)=>/<staccato/.test(n)?[i]:[]),staccato);assert.deepEqual(notes.flatMap((n,i)=>/<tenuto/.test(n)?[i]:[]),tenuto)
      assert.deepEqual(notes.flatMap((n,i)=>/<slur\s+type="start"/.test(n)?[i]:[]),slurs.filter((_,i)=>i%2===0));assert.deepEqual(notes.flatMap((n,i)=>/<slur\s+type="stop"/.test(n)?[i]:[]),slurs.filter((_,i)=>i%2===1))
      const primary = notes.map(n => /<beam number="1">([^<]+)</.exec(n)?.[1] ?? '')
      const secondary = notes.map(n => /<beam number="2">([^<]+)</.exec(n)?.[1] ?? '')
      const group = exercise === '20' ? ['begin','continue','end'] : variant === 'a' ? ['begin','end','',''] : ['begin','continue','continue','end']
      assert.deepEqual(primary, [...group,...group])
      const second = exercise === '20' && variant === 'a' ? ['begin','end',''] : exercise === '20' && variant === 'c' ? ['','backward hook',''] : exercise === '21' && variant === 'c' ? ['','begin','continue','end'] : Array(group.length).fill('')
      assert.deepEqual(secondary, [...second,...second])
      assert.deepEqual(notes.map(n => (n.match(/<dot\s*\/>/g) ?? []).length), durations.map(d => d === 3 ? 1 : 0))
      for (const mark of part.matchAll(/<(?:slur|tenuto|staccato)\b[^>]+>/g)) assert.ok(mark[0].includes(exercise === '20' ? 'placement="below"' : 'placement="above"'))
      assert.deepEqual([Number(/<beats>(\d+)/.exec(part)![1]),Number(/<beat-type>(\d+)/.exec(part)![1])],meter)
      assert.equal([...part.matchAll(/<measure\b/g)].length,exercise==='21'&&variant!=='b'?2:1);assert.match(part,/<bar-style>light-light<\/bar-style>/)
    }
    assert.equal([...xml.matchAll(/<words>etc\.<\/words>/g)].length,1)
  }
})

test('Déliateur p89 #22 variants preserve source notes and notation', () => {
  const dir=path.join(ROOT,'public/books/methode-rose-deliateur/scores')
  const cases=[
    ['a',[3,1,3,1,3,1,3,1],[4,4]],
    ['b',Array(8).fill(2),[4,4]],
    ['c',[2,2,2,6,2,2,2,6],[2,4]],
  ] as const
  const pitches=[60,64,62,64,67,64,65,64]
  const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest
  for(const [variant,durations,meter] of cases){
    const id=`p89-rapprochement-22-variation-${variant}`
    const lesson=manifest.lessons.find(x=>x.id===id)!
    assert.ok(lesson);assert.equal(lesson.passScore,8);assert.ok(lesson.title.includes(' · '+meter.join('/')+' · '))
    const xml=fs.readFileSync(path.join(dir,`${id}.musicxml`),'utf8')
    const parts=[...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m=>m[1]);assert.equal(parts.length,2)
    for(const [hand,part] of parts.entries()){
      const notes=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0]);assert.equal(notes.length,8)
      const actual=notes.map(n=>{const st=/<step>([A-G])<\/step>/.exec(n)![1],oct=Number(/<octave>(\d+)<\/octave>/.exec(n)![1]);return(oct+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11}as Record<string,number>)[st]})
      assert.deepEqual(actual,pitches.map(n=>n-hand*12))
      assert.deepEqual(notes.map(n=>Number(/<duration>(\d+)<\/duration>/.exec(n)![1])),durations)
      assert.deepEqual(notes.flatMap((n,i)=>/<fingering>3<\/fingering>/.test(n)?[i]:[]),variant==='c'?[]:[7])
      const primary=notes.map(n=>/<beam number="1">([^<]+)<\//.exec(n)?.[1]??'')
      const secondaryBeam=notes.map(n=>/<beam number="2">([^<]+)<\//.exec(n)?.[1]??'')
      assert.deepEqual(primary,['begin','continue','continue','end','begin','continue','continue','end'])
      const group=variant==='a'?['','backward hook','','backward hook']:variant==='c'?['begin','continue','end','']:['','','','']
      assert.deepEqual(secondaryBeam,[...group,...group])
      assert.equal((part.match(/<time-modification>/g)??[]).length,variant==='c'?6:0)
      assert.equal((part.match(/<tuplet type="start"/g)??[]).length,variant==='c'?2:0)
      assert.equal((part.match(/<tuplet type="stop"/g)??[]).length,variant==='c'?2:0)
      assert.deepEqual(notes.flatMap((n,i)=>/<slur type="start"/.test(n)?[i]:[]),variant==='b'?[1,5]:[])
      assert.deepEqual(notes.flatMap((n,i)=>/<slur type="stop"/.test(n)?[i]:[]),variant==='b'?[4,7]:[])
      assert.deepEqual(notes.flatMap((n,i)=>/<tenuto/.test(n)?[i]:[]),variant==='a'?[0,2,4,6]:[])
      assert.deepEqual(notes.flatMap((n,i)=>/<staccato/.test(n)?[i]:[]),variant==='b'?[0,4]:[])
      assert.deepEqual([Number(/<beats>(\d+)/.exec(part)![1]),Number(/<beat-type>(\d+)/.exec(part)![1])],meter)
      assert.equal([...part.matchAll(/<measure\b/g)].length,1);assert.match(part,/<bar-style>light-light<\/bar-style>/)
    }
    assert.equal((xml.match(/<words>etc\.<\/words>/g)??[]).length,1)
  }
  for(const locale of ['ar','ca','de','en','es','fr','hi','it','ja','ko','nl','pl','pt','ru','sl','th','tr','vi','zh']){
    const data=JSON.parse(fs.readFileSync(path.join(ROOT,`books-i18n/methode-rose-deliateur/${locale}.json`),'utf8'))
    for(const variant of ['a','b','c'])assert.ok(data.lessons[`p89-rapprochement-22-variation-${variant}`],`${locale} ${variant}`)
    assert.match(data.lessons['p89-advice-finger-pads'].theoryBlocks[0].text,/Philipp/)
  }
})

test('Déliateur p90 variants preserve scan pitches, rhythm and hand assignments', () => {
  const dir=path.join(ROOT,'public/books/methode-rose-deliateur/scores')
  const cases=[
    ['23','a',[60,62,64,65,67,65],[2,2,2,3,1,2],[6,8],1,{5:4},{5:2},[4],[],[],[3]],
    ['23','b',[60,62,64,65,67,65],Array(6).fill(2),[3,4],1,{5:4},{5:2},[],[0,1,2,3,5],[4,5],[4]],
    ['23','c',[60,62,64,65,67,65],[1,3,1,3,1,3],[3,4],1,{5:4},{5:2},[0,2,4],[],[],[]],
    ['24','a',[60,62,64,65,67,65,64,65],[4,4,2,2,4,4,2,2],[3,4],2,{7:4},{7:2},[],[],[],[]],
    ['24','b',[60,62,64,65,67,65,64,65],Array(8).fill(2),[4,4],1,{}, {},[],[0,1,2,3],[4,7],[]],
    ['24','c',[60,62,64,65,67,65,64,65],[3,1,3,1,2,2,2,2],[4,4],1,{}, {},[1,3],[],[],[5,6,7]],
  ] as const
  for(const [exercise,variant,pitches,durations,meter,measureCount,right,left,hooks,staccato,slurs,tenuto] of cases){
    const id=`p90-rapprochement-${exercise}-variation-${variant}`
    const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest
    const lesson=manifest.lessons.find(x=>x.id===id)!;assert.ok(lesson);assert.equal(lesson.passScore,8);assert.ok(lesson.title.includes(' · '+meter.join('/')))
    const xml=fs.readFileSync(path.join(dir,`${id}.musicxml`),'utf8'),parts=[...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m=>m[1]);assert.equal(parts.length,2)
    for(const [hand,part] of parts.entries()){
      const notes=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0]);assert.equal(notes.length,pitches.length)
      const actual=notes.map(n=>{const st=/<step>([A-G])<\/step>/.exec(n)![1],oct=Number(/<octave>(\d+)<\/octave>/.exec(n)![1]);return(oct+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11}as Record<string,number>)[st]})
      assert.deepEqual(actual,pitches.map(n=>n-hand*12));assert.deepEqual(notes.map(n=>Number(/<duration>(\d+)<\/duration>/.exec(n)![1])),durations)
      assert.deepEqual(Object.fromEntries(notes.flatMap((n,i)=>{const f=/<fingering>([1-5])/.exec(n)?.[1];return f?[[i,Number(f)]]:[]})),hand?left:right)
      assert.deepEqual(notes.map(n=>/<beam number="2">([^<]+)/.exec(n)?.[1]??""),notes.map((_,i)=>(hooks as readonly number[]).includes(i)?(exercise==='23'&&variant==='c'?'forward hook':'backward hook'):''))
      assert.deepEqual(notes.flatMap((n,i)=>/<staccato/.test(n)?[i]:[]),staccato)
      assert.deepEqual(notes.flatMap((n,i)=>/<slur type="start"/.test(n)?[i]:[]),slurs.length?[slurs[0]]:[])
      assert.deepEqual(notes.flatMap((n,i)=>/<slur type="stop"/.test(n)?[i]:[]),slurs.length?[slurs[1]]:[])
      assert.deepEqual(notes.flatMap((n,i)=>/<tenuto/.test(n)?[i]:[]),tenuto)
      assert.deepEqual([Number(/<beats>(\d+)/.exec(part)![1]),Number(/<beat-type>(\d+)/.exec(part)![1])],meter);assert.equal([...part.matchAll(/<measure\b/g)].length,measureCount)
    }
    assert.equal((xml.match(/<words>etc\.<\/words>/g)??[]).length,1)
  }
  for(const locale of ['ar','ca','de','en','es','fr','hi','it','ja','ko','nl','pl','pt','ru','sl','th','tr','vi','zh']){
    const data=JSON.parse(fs.readFileSync(path.join(ROOT,`books-i18n/methode-rose-deliateur/${locale}.json`),'utf8'))
    for(const exercise of ['23','24'])for(const variant of ['a','b','c'])assert.ok(data.lessons[`p90-rapprochement-${exercise}-variation-${variant}`],`${locale} ${exercise}${variant}`)
  }
})

test('Déliateur p91 #25 variants preserve both printed 12/8 excerpts', () => {
  const dir=path.join(ROOT,'public/books/methode-rose-deliateur/scores')
  const cases=[
    ['a',[3,1,2,2,2,2,3,1,2,2,2,2],[1,7],[0,3,4,5,6,9,10,11],[],[],{11:4},{11:2}],
    ['b',Array(12).fill(2),[],[3,9],[0,1,2,6,7,8],[3,5,9,11],{11:4},{11:2}],
  ] as const
  const pitches=[60,62,64,62,64,65,64,65,67,65,64,65]
  const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest
  for(const [variant,durations,hooks,tenuto,staccato,slurs,right,left] of cases){
    const id=`p91-rapprochement-25-variation-${variant}`,lesson=manifest.lessons.find(x=>x.id===id)!
    assert.ok(lesson);assert.equal(lesson.passScore,8);assert.ok(lesson.title.includes(' · 12/8 · '))
    const xml=fs.readFileSync(path.join(dir,`${id}.musicxml`),'utf8'),parts=[...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m=>m[1]);assert.equal(parts.length,2)
    for(const [hand,part]of parts.entries()){
      const notes=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0]);assert.equal(notes.length,12)
      const actual=notes.map(n=>{const st=/<step>([A-G])<\/step>/.exec(n)![1],oct=Number(/<octave>(\d+)<\/octave>/.exec(n)![1]);return(oct+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11}as Record<string,number>)[st]})
      assert.deepEqual(actual,pitches.map(n=>n-hand*12));assert.deepEqual(notes.map(n=>Number(/<duration>(\d+)<\/duration>/.exec(n)![1])),durations)
      assert.deepEqual(Object.fromEntries(notes.flatMap((n,i)=>{const f=/<fingering>([1-5])/.exec(n)?.[1];return f?[[i,Number(f)]]:[]})),hand?left:right)
      const primary=notes.map(n => /<beam number="1">([^<]+)/.exec(n)?.[1]??'')
      assert.deepEqual(primary,['begin','continue','end','begin','continue','end','begin','continue','end','begin','continue','end'])
      const secondary=notes.flatMap((n,i)=>/<beam number="2">backward hook/.test(n)?[i]:[]);assert.deepEqual(secondary,hooks)
      assert.deepEqual(notes.flatMap((n,i)=>/<tenuto/.test(n)?[i]:[]),tenuto);assert.deepEqual(notes.flatMap((n,i)=>/<staccato/.test(n)?[i]:[]),staccato)
      assert.deepEqual(notes.flatMap((n,i)=>/<slur type="start"/.test(n)?[i]:[]),slurs.filter((_,i)=>i%2===0));assert.deepEqual(notes.flatMap((n,i)=>/<slur type="stop"/.test(n)?[i]:[]),slurs.filter((_,i)=>i%2===1))
      assert.deepEqual([Number(/<beats>(\d+)/.exec(part)![1]),Number(/<beat-type>(\d+)/.exec(part)![1])],[12,8]);assert.equal([...part.matchAll(/<measure\b/g)].length,1)
    }
    assert.equal((xml.match(/<words>etc\.<\/words>/g)??[]).length,1)
  }
  for(const locale of ['ar','ca','de','en','es','fr','hi','it','ja','ko','nl','pl','pt','ru','sl','th','tr','vi','zh']){
    const data=JSON.parse(fs.readFileSync(path.join(ROOT,`books-i18n/methode-rose-deliateur/${locale}.json`),'utf8'))
    assert.match(data.lessons['p91-advice-attentive-study'].theoryBlocks[0].text,/Marmontel/)
    for(const variant of ['a','b'])assert.ok(data.lessons[`p91-rapprochement-25-variation-${variant}`],`${locale} ${variant}`)
  }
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

  test('Déliateur printed main rows preserve scanned stem directions', () => {
  for (const [page, num, partId, expected] of [
    [76, 'extension-6-8', 'P2', 'D'.repeat(85)],
    [78, 'extension', 'P1', 'U'.repeat(32) + 'D'.repeat(61) + 'U'.repeat(29)],
    [76, 'extension-6-8', 'P1', 'U'.repeat(21) + 'D'.repeat(3) + 'U'.repeat(3) + 'D'.repeat(30) + 'U'.repeat(3) + 'D'.repeat(3) + 'U'.repeat(22)],
    [78, 'extension', 'P2', 'D'.repeat(121) + 'U'],
    [82, 'extension', 'P1', 'U'.repeat(28) + 'D'.repeat(56) + 'U'.repeat(28) + '-'],
    [82, 'extension', 'P2', 'D'.repeat(112) + '-'],
    [86, 'extension-17', 'P2', 'D'.repeat(112) + '-'],
    [86, 'extension-18', 'P2', 'D'.repeat(112) + '-'],
    [89, 22, 'P1', 'U'.repeat(36) + 'D'.repeat(56) + 'U'.repeat(33)],
    [88, 21, 'P2', 'D'.repeat(120) + '-'],
    [90, 24, 'P2', 'D'.repeat(124) + 'U'],
    [91, 25, 'P2', 'D'.repeat(192) + '-'],
    [92, 26, 'P1', 'U'.repeat(27) + 'D'.repeat(42) + 'U'.repeat(28)],
    [92, 27, 'P2', 'D'.repeat(125) + '-'],
    [95, 31, 'P2', 'D'.repeat(121) + 'U'],

    [96, 32, 'P1', 'U'.repeat(28) + 'D'.repeat(52) + 'U'.repeat(29)],
    [96, 33, 'P2', 'D'.repeat(117)],
    [97, 34, 'P1', 'U'.repeat(28) + 'D'.repeat(52) + 'U'.repeat(32) + '-'],
    [98, 35, 'P2', 'D'.repeat(112) + '-'],
    [98, 36, 'P1', 'U'.repeat(28) + 'D'.repeat(60) + 'U'.repeat(29)],
    [99, 37, 'P2', 'D'.repeat(122)],
    [100, 38, 'P1', 'U'.repeat(48) + 'D'.repeat(29) + 'U'.repeat(45)],
    [100, 39, 'P2', 'U' + 'D'.repeat(123)],
    [93, 28, 'P1', 'U'.repeat(32) + 'D'.repeat(65) + 'U'.repeat(28) + '-'],
    [94, 29, 'P2', 'D'.repeat(126) + '-'],
    [94, 30, 'P1', 'U'.repeat(40) + 'D'.repeat(53) + 'U'.repeat(24) + '-'],
  ] as const) {
    const id = typeof num === 'string' ? `p${page}-${num}` : `p${page}-${page <= 95 ? 'rapprochement' : page === 100 ? 'doigts-faibles' : 'extension'}-${num}`
    const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/scores', `${id}.musicxml`), 'utf8')
    const part = xml.split(`<part id="${partId}">`)[1].split('</part>')[0]
    const notes = [...part.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(match => match[1])
    assert.equal(notes.length, expected.length)
    assert.equal(notes.map(note => note.includes('<stem>up</stem>') ? 'U' : note.includes('<stem>down</stem>') ? 'D' : note.includes('<type>whole</type>') && !note.includes('<stem>') ? '-' : '?').join(''), expected)
  }
})

test('Déliateur pages 96, 97, 99 and 100 preserve directly verified main-score fingerings', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur/scores')
  const cases = [
    ['p96-extension-32', [0, 3, 4], '145', '521'],
    ['p96-extension-33', [0], '3', '3'],
    ['p97-extension-34', [0, 1, 2, 3, 4, 5, 6], '1235453', '5431213'],
    ['p99-extension-37', [0, 6, 7, 8], '5245', '1421'],
    ['p100-doigts-faibles-38', [0, 1, 2, 3], '3545', '5343'],
    ['p100-doigts-faibles-39', [0, 1, 4, 5, 7, 8], '125441', '541225'],
  ] as const
  for (const [id, indices, ...digits] of cases) {
    const xml = fs.readFileSync(path.join(dir, `${id}.musicxml`), 'utf8')
    const parts = xml.split('<part id="').slice(1).map(part => part.split('</part>')[0])
    assert.equal(parts.length, 2)
    for (const [hand, part] of parts.entries()) {
      const notes = part.split('<note>').slice(1)
      assert.equal(indices.map(i => notes[i].split('<fingering>')[1]?.split('<')[0]).join(''), digits[hand], `${id} hand ${hand}`)
    }
  }
})

test('Déliateur p98 exercises 35 and 36 preserve only source-confirmed fingering positions', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur/scores')
  const specs = [
    { id: 'p98-extension-35', marks: [
      [[0, 1], [1, 2], [2, 3], [50, 3], [56, 5], [57, 4], [58, 3]],
      [[0, 5], [1, 4], [2, 3], [50, 3], [56, 1], [57, 2], [58, 3]],
    ] },
    { id: 'p98-extension-36', marks: [
      [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [56, 1], [62, 3], [63, 2], [110, 3], [111, 2]],
      [[0, 5], [1, 4], [2, 3], [3, 2], [4, 1], [56, 5], [62, 3], [63, 4], [110, 3], [111, 4]],
    ] },
  ]
  for (const spec of specs) {
    const xml = fs.readFileSync(path.join(dir, `${spec.id}.musicxml`), 'utf8')
    const parts = [...xml.matchAll(/<part\s+id="P\d+">([\s\S]*?)<\/part>/g)].map(match => match[1])
    assert.equal(parts.length, 2)
    for (const [hand, part] of parts.entries()) {
      const notes = [...part.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(match => match[1])
      assert.deepEqual(notes.flatMap((note, i) => {
        const digit = note.match(/<fingering>(\d)<\/fingering>/)?.[1]
        return digit ? [[i, Number(digit)]] : []
      }), spec.marks[hand])
    }
  }
})

test('Déliateur p100 #39 Variantes A/B preserve pickup, notes, rhythm, fingering and marks', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8'))
  const chapter = manifest.chapters.find((x: { id: string }) => x.id === 'ch-extensions-avancees')
  const expected = [
    { id: 'p100-doigts-faibles-39-variation-a', seq: 'CDCDGFGFDEDEAGAGE', duration: [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2], fingers: [[1, 2, 0, 0, 0, 0, 0, 4, 1, 0, 0, 0, 0, 0, 0, 0, 0], [5, 4, 0, 0, 0, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0]], staccato: [4, 5, 6, 7, 12, 13, 14, 15], slur: [0, 3, 8, 11], hooks: [] },
    { id: 'p100-doigts-faibles-39-variation-b', seq: 'CDCDGFGFDEDEA', duration: [2, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1], fingers: [[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]], staccato: [], slur: [], hooks: [2, 4, 6, 8, 10, 12] },
  ]
  for (const item of expected) {
    const lesson = manifest.lessons.find((x: { id: string }) => x.id === item.id)
    assert.equal(lesson.pageRef, 'PDF 100')
    assert.equal(lesson.passScore, 8)
    const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur', lesson.musicXmlPath), 'utf8')
    assert.equal((xml.match(/<words>etc\.<\/words>/g) ?? []).length, 1)
    const parts = [...xml.matchAll(/<part\s+id="P\d+">([\s\S]*?)<\/part>/g)].map(match => match[1])
    assert.equal(parts.length, 2)
    for (const [partIndex, octave] of [[0, '4'], [1, '3']] as const) {
      const measures = [...parts[partIndex].matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(match => match[1])
      assert.deepEqual(measures.map(m => [...m.matchAll(/<note>([\s\S]*?)<\/note>/g)].length), item.id.endsWith('-a') ? [1, 8, 8] : [1, 8, 4])
      const notes = measures.flatMap(m => [...m.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(match => match[1]))
      assert.deepEqual(notes.map(note => `${note.match(/<step>([A-G])<\/step>/)?.[1]}${note.match(/<octave>(\d)<\/octave>/)?.[1]}`), [...item.seq].map(letter => `${letter}${octave}`))
      assert.deepEqual(notes.map(note => Number(note.match(/<duration>(\d+)<\/duration>/)?.[1])), item.duration)
      assert.deepEqual(notes.map(note => Number(note.match(/<fingering>(\d)<\/fingering>/)?.[1] ?? 0)), item.fingers[partIndex])
      assert.deepEqual(notes.flatMap((note, i) => note.includes('<staccato') ? [i] : []), item.staccato)
      assert.deepEqual(notes.flatMap((note, i) => note.includes('<slur type="start"') ? [i] : note.includes('<slur type="stop"') ? [i] : []), item.slur)
      assert.deepEqual(notes.flatMap((note, i) => note.includes('<beam number="2">') ? [i] : []), item.hooks)
    }
  }
  const i = chapter.lessonIds.indexOf('p100-doigts-faibles-39')
  assert.deepEqual(chapter.lessonIds.slice(i + 1, i + 3), expected.map(x => x.id))
})

test('Déliateur p100 #38 Variantes A–C preserve printed rhythm, fingerings, slurs and articulation', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8'))
  const chapter = manifest.chapters.find((x: { id: string }) => x.id === 'ch-extensions-avancees')
  const expected = [
    { id: 'p100-doigts-faibles-38-variation-a', durations: [2, 2, 2, 2, 2, 2, 2, 2], fingers: [[3, 5, 0, 0, 0, 0, 0, 0], [5, 3, 0, 0, 0, 0, 0, 0]], slur: [0, 3], staccato: [4, 5, 6, 7], hooks: [] },
    { id: 'p100-doigts-faibles-38-variation-b', durations: [2, 2, 2, 2, 2, 2, 2, 2], fingers: [[3, 0, 0, 0, 0, 0, 0, 0], [5, 0, 0, 0, 0, 0, 0, 0]], slur: [4, 7], staccato: [0, 1, 2, 3], hooks: [] },
    { id: 'p100-doigts-faibles-38-variation-c', durations: [3, 1, 2, 2, 3, 1, 2, 2], fingers: [[3, 0, 0, 0, 0, 0, 0, 0], [5, 0, 0, 0, 0, 0, 0, 0]], slur: [], staccato: [], hooks: [1, 5] },
  ]
  for (const item of expected) {
    const lesson = manifest.lessons.find((x: { id: string }) => x.id === item.id)
    assert.equal(lesson.pageRef, 'PDF 100')
    assert.equal(lesson.passScore, 8)
    const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur', lesson.musicXmlPath), 'utf8')
    assert.equal((xml.match(/<words>etc\.<\/words>/g) ?? []).length, 0)
    for (const [partIndex, octave] of [[0, '4'], [1, '3']] as const) {
      const part = xml.split(`<part id="P${partIndex + 1}">`)[1].split('</part>')[0]
      const notes = [...part.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(match => match[1])
      assert.deepEqual(notes.map(note => `${note.match(/<step>([A-G])<\/step>/)?.[1]}${note.match(/<octave>(\d)<\/octave>/)?.[1]}`), [...'CEDECEDE'].map(letter => `${letter}${octave}`))
      assert.deepEqual(notes.map(note => Number(note.match(/<duration>(\d+)<\/duration>/)?.[1])), item.durations)
      assert.deepEqual(notes.map(note => Number(note.match(/<fingering>(\d)<\/fingering>/)?.[1] ?? 0)), item.fingers[partIndex])
      assert.deepEqual(notes.flatMap((note, i) => note.includes('<slur type="start"') ? [i] : []), item.slur.length ? [item.slur[0]] : [])
      assert.deepEqual(notes.flatMap((note, i) => note.includes('<slur type="stop"') ? [i] : []), item.slur.length ? [item.slur[1]] : [])
      assert.deepEqual(notes.flatMap((note, i) => note.includes('<staccato') ? [i] : []), item.staccato)
      assert.deepEqual(notes.flatMap((note, i) => note.includes('<beam number="2">') ? [i] : []), item.hooks)
      assert.deepEqual(notes.flatMap((note, i) => note.includes('<dot/') ? [i] : []), item.id.endsWith('-c') ? [0, 4] : [])
      assert.ok(item.hooks.every(i => notes[i].includes('<beam number="2">backward hook</beam>')))
    }
  }
  const i = chapter.lessonIds.indexOf('p100-doigts-faibles-38')
  assert.deepEqual(chapter.lessonIds.slice(i + 1, i + 4), expected.map(x => x.id))
})

test('Déliateur p99 Variantes #35–37 preserve printed pitches, rhythm, fingering and cues', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur/manifest.json'), 'utf8'));
  const chapter = manifest.chapters.find((x: { id: string }) => x.id === 'ch-extensions-avancees');
  const expected = [
    { id: 'p99-extension-35-variation', pitch: 'CDFGAGFE', durations: [2, 2, 1, 1, 2, 2, 1, 1], fingers: [[1, 2, 3, 0, 0, 0, 0, 0], [5, 4, 3, 0, 0, 0, 0, 0]], beam2: [2, 3, 6, 7], stem: 'down' },
    { id: 'p99-extension-36-variation', pitch: 'CDEGAGFE', durations: [1, 1, 2, 2, 1, 1, 2, 2], fingers: [[0, 0, 3, 4, 0, 0, 0, 0], [0, 0, 3, 2, 0, 0, 0, 0]], beam2: [0, 1, 4, 5], stem: 'up' },
    { id: 'p99-extension-37-variation', pitch: 'GFEDECDG', durations: [2, 1, 1, 2, 2, 1, 1, 2], fingers: [[5, 0, 0, 0, 0, 0, 2, 4], [1, 0, 0, 0, 0, 0, 4, 2]], beam2: [1, 2, 5, 6], stem: 'down' },
  ];
  for (const item of expected) {
    const lesson = manifest.lessons.find((x: { id: string }) => x.id === item.id);
    assert.equal(lesson.pageRef, 'PDF 99');
    assert.equal(lesson.passScore, 8);
    assert.equal(lesson.musicXmlPath, `scores/${item.id}.musicxml`);
    assert.ok(chapter.lessonIds.includes(item.id));
    const xml = fs.readFileSync(path.join(ROOT, 'public/books/methode-rose-deliateur', lesson.musicXmlPath), 'utf8');
    assert.match(xml, /<beats>6<\/beats>\s*<beat-type>8<\/beat-type>/);
    assert.equal((xml.match(/<words>etc\.<\/words>/g) || []).length, 1);
    assert.equal((xml.match(/<note>/g) || []).length, 16);
    for (const [partIndex, octave] of [[0, '4'], [1, '3']] as const) {
      const part = xml.split(`<part id="P${partIndex + 1}">`)[1].split('</part>')[0];
      const notes = [...part.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(match => match[1]);
      const pitches = notes.map(note => `${note.match(/<step>([A-G])<\/step>/)?.[1]}${note.match(/<octave>(\d)<\/octave>/)?.[1]}`);
      assert.deepEqual(pitches, [...item.pitch].map(note => `${note}${octave}`));
      assert.deepEqual(notes.map(note => Number(note.match(/<duration>(\d+)<\/duration>/)?.[1])), item.durations);
      assert.deepEqual(notes.map(note => Number(note.match(/<fingering>(\d)<\/fingering>/)?.[1] ?? 0)), item.fingers[partIndex]);
      assert.ok(notes.every(note => note.includes(`<stem>${item.stem}</stem>`)));
      assert.deepEqual(notes.flatMap((note, i) => note.includes('<beam number="2">') ? [i] : []), item.beam2);
      assert.deepEqual(item.beam2.map(i => notes[i].split('<beam number="2">')[1].split('<')[0]), ['begin', 'end', 'begin', 'end'])
      assert.ok(notes.every(note => !note.includes('<alter>')));
    }
  }
  const ids = chapter.lessonIds;
  const i = ids.indexOf('p99-extension-37');
  assert.deepEqual(ids.slice(i + 1, i + 4), expected.map(x => x.id));
})

test('Déliateur p97 #34 variants preserve scan rhythm, marks and cue cutoff', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  const pitch = 'CDEAGAFE'
  const cases = [
    { id: 'p97-extension-34-variation-a', duration: [3, 1, 3, 1, 3, 1, 3, 1], meter: [4, 4], second: [1, 3, 5, 7], tenuto: [0, 2, 4, 6], staccato: [] },
    { id: 'p97-extension-34-variation-b', duration: [2, 2, 1, 1, 1, 1, 2, 2], meter: [3, 4], second: [2, 3, 4, 5], tenuto: [6, 7], staccato: [0, 1] },
    { id: 'p97-extension-34-variation-c', duration: [1, 1, 1, 1, 2, 2, 2, 2], meter: [3, 4], second: [0, 1, 2, 3], tenuto: [4, 5, 6, 7], staccato: [] },
  ]
  for (const c of cases) {
    const lesson = manifest.lessons.find(item => item.id === c.id)!
    assert.ok(lesson)
    assert.equal(lesson.passScore, 8)
    const xml = fs.readFileSync(path.join(dir, `scores/${c.id}.musicxml`), 'utf8')
    const parts = xml.split('<part id=').slice(1)
    assert.equal(parts.length, 2)
    assert.equal(xml.split('<words>etc.</words>').length - 1, 1)
    for (const [hand, part] of parts.entries()) {
      assert.ok(part.includes(`<beats>${c.meter[0]}</beats>`) && part.includes(`<beat-type>${c.meter[1]}</beat-type>`))
      const notes = part.split('<note>').slice(1).map(chunk => chunk.split('</note>')[0])
      assert.equal(notes.length, 8)
      const secondary = notes.flatMap(note => note.includes('<beam number="2">') ? [note.split('<beam number="2">')[1].split('</beam>')[0]] : [])
      assert.deepEqual(secondary, c.id.endsWith('-a') ? Array(4).fill('backward hook') : ['begin', 'continue', 'continue', 'end'])
      const marked = (tag: string) => notes.flatMap((note, i) => note.includes(tag) ? [i] : [])
      assert.deepEqual(marked('<dot'), c.id.endsWith('-a') ? [0, 2, 4, 6] : [])
      assert.deepEqual(marked('<slur type="start"'), c.id.endsWith('-c') ? [0] : [])
      assert.deepEqual(marked('<slur type="stop"'), c.id.endsWith('-c') ? [3] : [])
      for (const [i, note] of notes.entries()) {
        assert.ok(note.includes(`<step>${pitch[i]}</step>`) && note.includes(`<octave>${hand ? 3 : 4}</octave>`))
        assert.equal(Number(note.split('<duration>')[1]?.split('</duration>')[0]), c.duration[i])
        assert.equal(note.includes('<beam number="2">'), c.second.includes(i))
        assert.equal(note.includes('<tenuto'), c.tenuto.includes(i))
        assert.equal(note.includes('<staccato'), c.staccato.includes(i))
      }
    }
  }
})

test('Déliateur p96 variations A preserve three printed groups and 8+4 excerpts', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  for (const [id, pitch, rhythm] of [
    ['p96-extension-32-variation-a', 'CDEFAGFEDEFG', [2, 1, 1, 2]],
    ['p96-extension-33-variation-a', 'EGFGECDEFAGA', [1, 1, 2, 2]],
  ] as const) {
    const lesson = manifest.lessons.find(item => item.id === id)!
    assert.ok(lesson)
    assert.equal(lesson.passScore, 8)
    const xml = fs.readFileSync(path.join(dir, `scores/${id}.musicxml`), 'utf8')
    const parts = xml.split('<part id=').slice(1)
    assert.equal(parts.length, 2)
    assert.equal(xml.split('<words>etc.</words>').length - 1, 1)
    for (const [hand, part] of parts.entries()) {
      const measures = part.split('<measure ').slice(1)
      assert.equal(measures.length, 2)
      assert.ok(measures[1].startsWith('number="2" implicit="yes"'))
      assert.deepEqual(measures.map(m => m.split('<note>').length - 1), [8, 4])
      assert.ok(part.includes('<beats>6</beats>') && part.includes('<beat-type>8</beat-type>'))
      const notes = measures.flatMap(m => m.split('<note>').slice(1).map(chunk => chunk.split('</note>')[0]))
      assert.equal(notes.length, 12)
      for (const [i, note] of notes.entries()) {
        assert.ok(note.includes(`<step>${pitch[i]}</step>`) && note.includes(`<octave>${hand ? 3 : 4}</octave>`))
        assert.equal(Number(note.split('<duration>')[1]?.split('</duration>')[0]), rhythm[i % 4])
      }
    }
  }
})

test('Déliateur p96 variation C preserves source meter, tuplets and fingering', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  for (const [id, pitch, duration, meter, hand3] of [
    ['p96-extension-32-variation-c', 'CDEFAGFE', [2, 2, 2, 1, 1, 2, 2, 4], [4, 4], false],
    ['p96-extension-33-variation-c', 'EGFGECDE', [6, 2, 2, 2, 6, 2, 2, 2], [2, 4], true],
  ] as const) {
    const lesson = manifest.lessons.find(item => item.id === id)!
    assert.ok(lesson)
    assert.equal(lesson.passScore, 8)
    const xml = fs.readFileSync(path.join(dir, `scores/${id}.musicxml`), 'utf8')
    const parts = xml.split('<part id=').slice(1)
    assert.equal(parts.length, 2)
    assert.equal(xml.split('<words>etc.</words>').length - 1, 1)
    for (const [hand, part] of parts.entries()) {
      const notes = part.split('<note>').slice(1).map(chunk => chunk.split('</note>')[0])
      assert.equal(notes.length, 8)
      assert.ok(part.includes(`<beats>${meter[0]}</beats>`) && part.includes(`<beat-type>${meter[1]}</beat-type>`))
      for (const [i, note] of notes.entries()) {
        assert.ok(note.includes(`<step>${pitch[i]}</step>`) && note.includes(`<octave>${hand ? 3 : 4}</octave>`))
        assert.ok(note.includes(`<duration>${duration[i]}</duration>`))
        assert.equal(note.includes('<time-modification>'), hand3 && i % 4 !== 0)
        if (!hand3) {
          assert.equal(note.includes('<beam number="2">begin</beam>'), i === 3)
          assert.equal(note.includes('<beam number="2">end</beam>'), i === 4)
          assert.equal(note.includes('<staccato'), i === 5 || i === 6)
          assert.equal(note.includes('<tenuto'), i === 7)
        }
        assert.equal(note.includes('<fingering>3</fingering>'), hand3 && hand === 1 && i === 0)
      }
    }
  }
  for (const locale of ['ar', 'ca', 'de', 'en', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'ru', 'sl', 'th', 'tr', 'vi', 'zh']) {
    const data = JSON.parse(fs.readFileSync(path.join(ROOT, `books-i18n/methode-rose-deliateur/${locale}.json`), 'utf8')).lessons
    assert.equal(data['p96-extension-32-variation-b'].summary, data['p96-extension-33-variation-b'].summary)
  }
})

test('Déliateur p96 #33 variation B preserves dotted rhythm and printed fingering', () => {
  const id = 'p96-extension-33-variation-b'
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  const lesson = manifest.lessons.find(item => item.id === id)!
  assert.equal(lesson.passScore, 8)
  const xml = fs.readFileSync(path.join(dir, `scores/${id}.musicxml`), 'utf8')
  const parts = xml.split('<part id=').slice(1)
  assert.equal(parts.length, 2)
  assert.equal(xml.split('<words>etc.</words>').length - 1, 1)
  for (const [hand, part] of parts.entries()) {
    assert.ok(part.includes('<divisions>4</divisions>') && part.includes('<time symbol="common">'))
    const notes = part.split('<note>').slice(1).map(chunk => chunk.split('</note>')[0])
    assert.equal(notes.length, 8)
    for (const [i, note] of notes.entries()) {
      assert.ok(note.includes(`<step>${'EGFGECDE'[i]}</step>`) && note.includes(`<octave>${hand ? 3 : 4}</octave>`))
      assert.ok(note.includes(`<duration>${[2, 2, 2, 2, 3, 1, 3, 1][i]}</duration>`))
      assert.ok(note.includes(`<beam number="1">${['begin', 'continue', 'continue', 'end'][i % 4]}</beam>`))
      assert.equal(note.includes('<beam number="2">backward hook</beam>'), i === 5 || i === 7)
      assert.equal(note.includes('<fingering>3</fingering>'), hand === 1 && i === 0)
    }
    assert.deepEqual(notes.flatMap((note, i) => note.includes('<dot') ? [i] : []), [4, 6])
  }
})

test('Déliateur p96 #32 variation B preserves printed notes and articulation', () => {
  const id = 'p96-extension-32-variation-b'
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  const lesson = manifest.lessons.find(item => item.id === id)!
  assert.equal(lesson.passScore, 8)
  assert.equal(lesson.defaultHand, 'both')
  assert.equal(lesson.musicXmlPath, `scores/${id}.musicxml`)
  const xml = fs.readFileSync(path.join(dir, `scores/${id}.musicxml`), 'utf8')
  const parts = xml.split('<part id=').slice(1)
  assert.equal(parts.length, 2)
  assert.equal(xml.split('<words>etc.</words>').length - 1, 1)
  for (const [hand, part] of parts.entries()) {
    assert.ok(part.includes('<divisions>4</divisions>') && part.includes('<time symbol="common">'))
    assert.ok(part.includes('<beats>4</beats>') && part.includes('<beat-type>4</beat-type>'))
    const notes = part.split('<note>').slice(1).map(chunk => chunk.split('</note>')[0])
    assert.equal(notes.length, 8)
    for (const [i, note] of notes.entries()) {
      assert.ok(note.includes(`<step>${'CDEFAGFE'[i]}</step>`) && note.includes(`<octave>${hand ? 3 : 4}</octave>`))
      assert.ok(note.includes('<duration>2</duration>') && note.includes('<stem>up</stem>'))
      assert.ok(note.includes(`<beam number="1">${['begin', 'continue', 'continue', 'end'][i % 4]}</beam>`))
      assert.ok(!note.includes('<fingering') && !note.includes('<beam number="2">'))
    }
    const indices = (tag: string) => notes.flatMap((note, i) => note.includes(tag) ? [i] : [])
    assert.deepEqual(indices('<tenuto'), [0, 4])
    assert.deepEqual(indices('<staccato'), [1, 2, 3, 5, 6, 7])
    assert.deepEqual(indices('<slur type="start"'), [0, 4])
    assert.deepEqual(indices('<slur type="stop"'), [1, 5])
  }
})

test('Déliateur p95 #31 variants preserve scan rhythm, accents and source instructions', () => {
  const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest,dir=path.join(ROOT,'public/books/methode-rose-deliateur/scores'),cases=[
    {id:'p95-rapprochement-31-variation-a',duration:[2,2,1,1,2,2,1,1],meter:[6,8],secondary:['','','begin','end','','','begin','end'],tenuto:[0,4],slurs:[],staccato:[],tuplets:[]},
    {id:'p95-rapprochement-31-variation-b',duration:Array(8).fill(2),meter:[4,4],secondary:[],tenuto:[],slurs:[[0,1],[4,5]],staccato:[1,2,3,5,6,7],tuplets:[]},
    {id:'p95-rapprochement-31-variation-c',duration:[6,2,2,2,6,2,2,2],meter:[2,4],secondary:['','begin','continue','end','','begin','continue','end'],tenuto:[],slurs:[],staccato:[],tuplets:[1,2,3,5,6,7]},
  ] as const,pitch='CDECFEDG',primary=['begin','continue','continue','end','begin','continue','continue','end']
  for(const c of cases){const lesson=manifest.lessons.find(x=>x.id===c.id)!;assert.ok(lesson);assert.equal(lesson.passScore,8);assert.equal(lesson.musicXmlPath,`scores/${c.id}.musicxml`)
    const xml=fs.readFileSync(path.join(dir,`${c.id}.musicxml`),'utf8'),parts=[...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m=>m[1]);assert.equal(parts.length,2)
    for(const [hand,part]of parts.entries()){const notes=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0]);assert.equal(notes.length,8);assert.equal(Number(/<divisions>(\d+)<\/divisions>/.exec(part)![1]),c.id.endsWith('-c')?12:4);assert.deepEqual(notes.map(n=>({s:/<step>([A-G])<\/step>/.exec(n)![1],o:Number(/<octave>(\d+)<\/octave>/.exec(n)![1])})),[...pitch].map(s=>({s,o:hand?3:4})));assert.deepEqual(notes.map(n=>Number(/<duration>(\d+)/.exec(n)![1])),c.duration);assert.ok(notes.every(n=>/<stem>down<\/stem>/.test(n)));assert.deepEqual(notes.map(n=>/<beam number="1">([^<]+)/.exec(n)?.[1]??''),primary);assert.deepEqual(notes.map(n=>/<beam number="2">([^<]+)/.exec(n)?.[1]??''),c.secondary.length?c.secondary:Array(8).fill(''))
      assert.deepEqual(notes.flatMap((n,i)=>/<tenuto/.test(n)?[i]:[]),c.tenuto);assert.deepEqual(notes.flatMap((n,i)=>/<staccato/.test(n)?[i]:[]),c.staccato);assert.deepEqual(notes.flatMap((n,i)=>/<slur type="start"/.test(n)?[i]:[]),c.slurs.map(x=>x[0]));assert.deepEqual(notes.flatMap((n,i)=>/<slur type="stop"/.test(n)?[i]:[]),c.slurs.map(x=>x[1]));assert.ok(notes.every(n=>!/<fingering>/.test(n)))
      assert.deepEqual(notes.flatMap((n,i)=>/<time-modification>/.test(n)?[i]:[]),c.tuplets);if(c.id.endsWith('-c'))for(const n of notes.filter(n=>n.includes('<time-modification>'))){assert.equal(Number(/<actual-notes>(\d+)<\/actual-notes>/.exec(n)![1]),3);assert.equal(Number(/<normal-notes>(\d+)<\/normal-notes>/.exec(n)![1]),2)}assert.deepEqual([Number(/<beats>(\d+)/.exec(part)![1]),Number(/<beat-type>(\d+)/.exec(part)![1])],c.meter)
      if(c.id.endsWith('-c'))assert.equal((part.match(/<tuplet type=/g)??[]).length,4)
    }
    assert.equal((xml.match(/<words>etc\.<\/words>/g)??[]).length,1)
  }
  for(const locale of ['ar','ca','de','en','es','fr','hi','it','ja','ko','nl','pl','pt','ru','sl','th','tr','vi','zh']){const l=JSON.parse(fs.readFileSync(path.join(ROOT,`books-i18n/methode-rose-deliateur/${locale}.json`),'utf8')).lessons;assert.match(l['p95-advice-weak-fingers'].theoryBlocks[0].text,/Paul Loyonnet/i);for(const v of 'abc')assert.ok(l[`p95-rapprochement-31-variation-${v}`])}
})

test('Déliateur page 94 #29/#30 variation excerpts preserve scan notation', () => {
  const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest,dir=path.join(ROOT,'public/books/methode-rose-deliateur/scores')
  const cases=[
    {id:'p94-rapprochement-29-variation-a',pitch:'CDEFGEFGE',oct:[4,3],duration:[2,1,1,2,1,1,2,1,1],meter:[3,4],stem:'down',primary:['begin','continue','end','begin','continue','end','begin','continue','end'],secondary:['','begin','end','','begin','end','','begin','end'],fingers:[{0:1},{0:5}],slurs:[],staccato:[],tenuto:[],dots:[]},
    {id:'p94-rapprochement-29-variation-b',pitch:'CDEFGEFGE',oct:[4,3],duration:Array(9).fill(2),meter:[9,8],stem:'down',primary:['begin','continue','end','begin','continue','end','begin','continue','end'],secondary:[],fingers:[{},{}],slurs:[[3,4],[6,7]],staccato:[0,1,2,4,5,7,8],tenuto:[],dots:[]},
    {id:'p94-rapprochement-29-variation-c',pitch:'CDEFGEFGE',oct:[4,3],duration:[3,1,2,3,1,2,2,2,2],meter:[9,8],stem:'down',primary:['begin','continue','end','begin','continue','end','begin','continue','end'],secondary:['','backward hook','','','backward hook','','','',''],fingers:[{},{}],slurs:[],staccato:[],tenuto:[0,3,6,7,8],dots:[0,3]},
    {id:'p94-rapprochement-30-variation-a',pitch:'CEGFEDEF',oct:[4,3],duration:[2,2,1,1,2,2,1,1],meter:[6,8],stem:'up',primary:['begin','continue','continue','end','begin','continue','continue','end'],secondary:['','','begin','end','','','begin','end'],fingers:[{0:1,1:3,2:5},{0:5,1:3,2:1}],slurs:[],staccato:[],tenuto:[],dots:[]},
    {id:'p94-rapprochement-30-variation-b',pitch:'CEGFEDEF',oct:[4,3],duration:Array(8).fill(2),meter:[4,4],stem:'up',primary:['begin','continue','continue','end','begin','continue','continue','end'],secondary:[],fingers:[{7:4},{7:2}],slurs:[[0,3]],staccato:[4,5,6,7],tenuto:[],dots:[]},
    {id:'p94-rapprochement-30-variation-c',pitch:'CEGFEDEF',oct:[4,3],duration:[1,3,1,3,1,3,1,3],meter:[4,4],stem:'up',primary:['begin','end','begin','end','begin','end','begin','end'],secondary:['forward hook','','forward hook','','forward hook','','forward hook',''],fingers:[{},{}],slurs:[],staccato:[],tenuto:[],dots:[1,3,5,7],downAccents:[1,3,5,7]},
  ] as const
  for(const c of cases){
    const lesson=manifest.lessons.find(x=>x.id===c.id)!;assert.ok(lesson);assert.equal(lesson.passScore,8);assert.equal(lesson.musicXmlPath,`scores/${c.id}.musicxml`)
    const xml=fs.readFileSync(path.join(dir,`${c.id}.musicxml`),'utf8'),parts=[...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(x=>x[1]);assert.equal(parts.length,2)
    for(const [hand,part] of parts.entries()){
      const notes=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(x=>x[0]);assert.equal(notes.length,c.pitch.length)
      assert.deepEqual(notes.map(n=>({pitch:/<step>([A-G])<\/step>/.exec(n)![1],oct:Number(/<octave>(\d+)<\/octave>/.exec(n)![1])})),[...c.pitch].map(pitch=>({pitch,oct:c.oct[hand]})))
      assert.deepEqual(notes.map(n=>Number(/<duration>(\d+)/.exec(n)![1])),c.duration);assert.ok(notes.every(n=>/<stem>/.test(n)===true&&new RegExp(`<stem>${c.stem}</stem>`).test(n)))
      const beam=(level:number)=>notes.map(n=>new RegExp(`<beam number="${level}">([^<]+)`).exec(n)?.[1]??'');assert.deepEqual(beam(1),c.primary);assert.deepEqual(beam(2),c.secondary?.length?c.secondary:Array(notes.length).fill(''))
      const fingering=Object.fromEntries(notes.flatMap((n,i)=>{const f=/<fingering>([1-5])/.exec(n)?.[1];return f?[[i,Number(f)]]:[]}));assert.deepEqual(fingering,c.fingers[hand])
      assert.deepEqual(notes.flatMap((n,i)=>(n.match(/<dot\s*\/>/g)??[]).length?[i]:[]),c.dots)
      assert.deepEqual(notes.flatMap((n,i)=>/<staccato/.test(n)?[i]:[]),c.staccato);assert.deepEqual(notes.flatMap((n,i)=>/<tenuto/.test(n)?[i]:[]),c.tenuto)
      assert.deepEqual(notes.flatMap((n,i)=>/<slur type="start"/.test(n)?[i]:[]),(c.slurs??[]).map(x=>x[0]));assert.deepEqual(notes.flatMap((n,i)=>/<slur type="stop"/.test(n)?[i]:[]),(c.slurs??[]).map(x=>x[1]))
      assert.deepEqual(notes.flatMap((n,i)=>/<strong-accent type="down"/.test(n)?[i]:[]),c.downAccents??[])
      assert.deepEqual([Number(/<beats>(\d+)/.exec(part)![1]),Number(/<beat-type>(\d+)/.exec(part)![1])],c.meter)
      assert.equal((xml.match(/<words>etc\.<\/words>/g)??[]).length,1)
    }
  }
})

test('Déliateur pages 92 #26/#27 variants match scan', () => {
  const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest
  const scores=path.join(ROOT,'public/books/methode-rose-deliateur/scores')
  const cases=[
    {id:'p92-rapprochement-26-variation-a',seq:'CDEFEG',oct:[4,3],duration:[3,1,4,3,1,4],div:8,meter:[2,4],stem:'up',primary:['begin','continue','end','begin','continue','end'],secondary:['begin','end','','begin','end',''],tertiary:['','backward hook','','','backward hook',''] ,fingers:[{5:5},{5:1}]},
    {id:'p92-rapprochement-26-variation-b',seq:'CDEFEG',oct:[4,3],duration:[2,2,2,2,2,2],div:4,meter:[6,8],stem:'up',primary:['begin','continue','end','begin','continue','end'],secondary:[],tertiary:[],fingers:[{},{}],staccato:[0,1,2],slurs:[[3,5]]},
    {id:'p92-rapprochement-26-variation-c',seq:'CDEFEG',oct:[4,3],duration:[2,3,1,2,2,2],div:4,meter:[6,8],stem:'up',primary:['begin','continue','end','begin','continue','end'],secondary:['','','backward hook','','',''],tertiary:[],fingers:[{},{}],staccato:[3,4,5],tenuto:[1]},
    {id:'p92-rapprochement-27-variation-a',seq:'CEDECEFG',oct:[4,3],duration:[1,1,2,2,1,1,2,2],div:4,meter:[6,8],stem:'down',primary:['begin','continue','continue','end','begin','continue','continue','end'],secondary:['begin','end','','','begin','end','',''],fingers:[{7:5},{7:1}]},
    {id:'p92-rapprochement-27-variation-b',seq:'CEDECEFG',oct:[4,3],duration:[2,2,2,2,2,2,2,2],div:4,meter:[4,4],stem:'down',primary:['begin','continue','continue','end','begin','continue','continue','end'],secondary:[],fingers:[{},{}],staccato:[0,4],slurs:[[1,3],[5,7]]},
    {id:'p92-rapprochement-27-variation-c',seq:'CEDECEFG',oct:[4,3],duration:[2,2,2,2,1,1,1,1],div:4,meter:[3,4],stem:'down',primary:['begin','continue','continue','end','begin','continue','continue','end'],secondary:['','','','','begin','continue','continue','end'],fingers:[{},{}],tenuto:[0,1,2,3],slurs:[[4,7]]},
    {id:'p92-rapprochement-27-variation-d',seq:'CEDECEFG',oct:[4,3],duration:[1,1,1,1,2,2,2,2],div:4,meter:[3,4],stem:'down',primary:['begin','continue','continue','end','begin','continue','continue','end'],secondary:['begin','continue','continue','end','','','',''],fingers:[{},{}],tenuto:[5,6,7],slurs:[[0,4]]},
  ] as const
  for(const c of cases){
    const lesson=manifest.lessons.find(x=>x.id===c.id)!;assert.ok(lesson);assert.equal(lesson.passScore,8);assert.equal(lesson.musicXmlPath,`scores/${c.id}.musicxml`);assert.ok(lesson.title.includes(c.id.includes('-26-')?' · 26 · ':' · 27 · '))
    const xml=fs.readFileSync(path.join(scores,`${c.id}.musicxml`),'utf8'),parts=[...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m=>m[1]);assert.equal(parts.length,2)
    for(const [hand,part] of parts.entries()){
      const notes=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0]);assert.equal(notes.length,c.seq.length)
      assert.deepEqual(notes.map(n=>({step:/<step>([A-G])<\/step>/.exec(n)![1],oct:Number(/<octave>(\d+)<\/octave>/.exec(n)![1])})),[...c.seq].map(step=>({step,oct:c.oct[hand]})))
      assert.deepEqual(notes.map(n=>Number(/<duration>(\d+)<\/duration>/.exec(n)![1])),c.duration);assert.deepEqual(notes.map(n=>/<stem>(up|down)<\/stem>/.exec(n)?.[1]),Array(notes.length).fill(c.stem))
      const beam=(num:number)=>notes.map(n=>new RegExp(`<beam number="${num}">([^<]+)`).exec(n)?.[1]??'')
      assert.deepEqual(beam(1),c.primary);assert.deepEqual(beam(2),c.secondary?.length?c.secondary:Array(notes.length).fill(''));assert.deepEqual(beam(3),c.tertiary?.length?c.tertiary:Array(notes.length).fill(''))
      assert.deepEqual(Object.fromEntries(notes.flatMap((n,i)=>{const f=/<fingering>([1-5])/.exec(n)?.[1];return f?[[i,Number(f)]]:[]})),c.fingers[hand])
      for(const [tag,key]of [['staccato','staccato'],['tenuto','tenuto']] as const)assert.deepEqual(notes.flatMap((n,i)=>new RegExp(`<${tag}(?:\\s|/|>)`).test(n)?[i]:[]),c[key]??[])
      const starts=notes.flatMap((n,i)=>/<slur type="start"/.test(n)?[i]:[]),ends=notes.flatMap((n,i)=>/<slur type="stop"/.test(n)?[i]:[]);assert.deepEqual(starts,(c.slurs??[]).map(x=>x[0]));assert.deepEqual(ends,(c.slurs??[]).map(x=>x[1]))
      assert.deepEqual([Number(/<beats>(\d+)/.exec(part)![1]),Number(/<beat-type>(\d+)/.exec(part)![1])],c.meter);assert.equal((xml.match(/<words>etc\.<\/words>/g)??[]).length,1)
    }
  }
  for(const locale of ['ar','ca','de','en','es','fr','hi','it','ja','ko','nl','pl','pt','ru','sl','th','tr','vi','zh']){
    const l=JSON.parse(fs.readFileSync(path.join(ROOT,`books-i18n/methode-rose-deliateur/${locale}.json`),'utf8')).lessons
    for(const id of ['p92-rapprochement-26','p92-rapprochement-27'])for(const v of id.endsWith('26')?['a','b','c']:['a','b','c','d']){const title=l[`${id}-variation-${v}`].title;assert.ok(title.startsWith(l[id].title.replace(/ \([^)]*\)$/,'')+' · '),`${locale} ${id} ${v}`);assert.equal((title.match(id.endsWith('26')?' · 26 · 26 ·':' · 27 · 27 ·')??[]).length,0)}
  }
})

test('Déliateur p93 #28 variants match scan-derived notes, rhythms and marks', () => {
  const dir=path.join(ROOT,'public/books/methode-rose-deliateur/scores')
  const cases=[
    ['a',[2,2,1,1,2,2,1,1],[6,8],[],[],[],['','','begin','end','','','begin','end']],
    ['b',Array(8).fill(2),[4,4],[],[0,2,4,6],[1,2,3,4,5,6],Array(8).fill('')],
    ['c',[3,1,3,1,3,1,2,2],[4,4],[0,2,4,6,7],[],[],['','backward hook','','backward hook','','backward hook','','']],
  ] as const
  const pitches=[60,67,62,67,64,67,65,67],manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'public/books/methode-rose-deliateur/manifest.json'),'utf8')) as BookManifest
  for(const [variant,durations,meter,tenuto,staccato,slurs,secondary] of cases){
    const id=`p93-rapprochement-28-variation-${variant}`,lesson=manifest.lessons.find(x=>x.id===id)!
    assert.ok(lesson);assert.equal(lesson.passScore,8);assert.equal(lesson.musicXmlPath,`scores/${id}.musicxml`);assert.ok(lesson.title.includes(` · 28 · ${meter.join('/')} · `));assert.equal(lesson.defaultHand,'both')
    const xml=fs.readFileSync(path.join(dir,`${id}.musicxml`),'utf8'),parts=[...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m=>m[1]);assert.equal(parts.length,2)
    for(const [hand,part] of parts.entries()){
      const notes=[...part.matchAll(/<note\b[^>]*>[\s\S]*?<\/note>/g)].map(m=>m[0]);assert.equal(notes.length,8)
      const actual=notes.map(n=>{const st=/<step>([A-G])<\/step>/.exec(n)![1],oct=Number(/<octave>(\d+)<\/octave>/.exec(n)![1]);return(oct+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11}as Record<string,number>)[st]})
      assert.deepEqual(actual,pitches.map(n=>n-hand*12));assert.deepEqual(notes.map(n=>Number(/<duration>(\d+)<\/duration>/.exec(n)![1])),durations)
      assert.ok(notes.every(n=>/<stem>up<\/stem>/.test(n)));assert.ok(notes.every(n=>!/<fingering>/.test(n)))
      assert.deepEqual(notes.map(n=>/<beam number="1">([^<]+)/.exec(n)?.[1]??''),['begin','continue','continue','end','begin','continue','continue','end'])
      assert.deepEqual(notes.map(n=>/<beam number="2">([^<]+)/.exec(n)?.[1]??''),secondary)
      assert.deepEqual(notes.flatMap((n,i)=>/<tenuto/.test(n)?[i]:[]),tenuto);assert.deepEqual(notes.flatMap((n,i)=>/<staccato/.test(n)?[i]:[]),staccato)
      assert.deepEqual(notes.flatMap((n,i)=>/<slur type="start"/.test(n)?[i]:[]),slurs.filter((_,i)=>i%2===0));assert.deepEqual(notes.flatMap((n,i)=>/<slur type="stop"/.test(n)?[i]:[]),slurs.filter((_,i)=>i%2===1))
      assert.deepEqual([Number(/<beats>(\d+)/.exec(part)![1]),Number(/<beat-type>(\d+)/.exec(part)![1])],meter);assert.equal([...part.matchAll(/<measure\b/g)].length,1)
    }
    assert.equal((xml.match(/<words>etc\.<\/words>/g)??[]).length,1)
  }
  for(const locale of ['ar','ca','de','en','es','fr','hi','it','ja','ko','nl','pl','pt','ru','sl','th','tr','vi','zh']){
    const data=JSON.parse(fs.readFileSync(path.join(ROOT,`books-i18n/methode-rose-deliateur/${locale}.json`),'utf8'))
    for(const variant of ['a','b','c'])assert.ok(data.lessons[`p93-rapprochement-28-variation-${variant}`].title.startsWith(data.lessons['p93-rapprochement-28'].title+' · '),`${locale} ${variant}`)
  }
})


test('Déliateur p5 Legato-louré keeps printed phrase and two complete practice passes', () => {
  const dir = path.join(ROOT, 'public/books/methode-rose-deliateur')
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BookManifest
  const lesson = manifest.lessons.find(item => item.id === 'p05-legato-loure')!
  assert.ok(lesson); assert.equal(lesson.passScore, 8); assert.equal(lesson.alternateHandsOnRepeat, true)
  const score = fs.readFileSync(path.join(dir, lesson.musicXmlPath!), 'utf8')
  const playback = fs.readFileSync(path.join(dir, lesson.playbackMusicXmlPath!), 'utf8')
  const parts = (xml: string) => [...xml.matchAll(/<part\s+id="[^"]+">([\s\S]*?)<\/part>/g)].map(m => m[1])
  const measures = (p: string) => [...p.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/g)].map(m => m[1])
  const noteBlocks = (p: string) => [...p.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(m => m[1]).filter(n => n.includes('<pitch>'))
  const one = parts(score); assert.equal(one.length, 1)
  assert.equal(measures(one[0]).length, 29)
  const notes = noteBlocks(one[0]); assert.equal(notes.length, 113)
  assert.equal(notes.filter(n => n.includes('<type>quarter</type>')).length, 112)
  assert.match(notes.at(-1)!, /<step>G<\/step>[\s\S]*?<octave>4<\/octave>[\s\S]*?<type>whole<\/type>/)
  const phrase = notes.slice(0, 112).map(n => `${/<step>([A-G])<\/step>/.exec(n)![1]}${/<octave>(\d+)<\/octave>/.exec(n)![1]}`)
  assert.deepEqual(phrase, ['C4', 'E4', 'F4', 'G4', 'A4', 'G4', 'F4', 'E4', 'D4', 'F4', 'G4', 'A4', 'B4', 'A4', 'G4', 'F4', 'E4', 'G4', 'A4', 'B4', 'C5', 'B4', 'A4', 'G4', 'F4', 'A4', 'B4', 'C5', 'D5', 'C5', 'B4', 'A4', 'G4', 'B4', 'C5', 'D5', 'E5', 'D5', 'C5', 'B4', 'A4', 'C5', 'D5', 'E5', 'F5', 'E5', 'D5', 'C5', 'B4', 'D5', 'E5', 'F5', 'G5', 'F5', 'E5', 'D5', 'G5', 'E5', 'D5', 'C5', 'B4', 'C5', 'D5', 'E5', 'F5', 'D5', 'C5', 'B4', 'A4', 'B4', 'C5', 'D5', 'E5', 'C5', 'B4', 'A4', 'G4', 'A4', 'B4', 'C5', 'D5', 'B4', 'A4', 'G4', 'F4', 'G4', 'A4', 'B4', 'C5', 'A4', 'G4', 'F4', 'E4', 'F4', 'G4', 'A4', 'B4', 'G4', 'F4', 'E4', 'D4', 'E4', 'F4', 'G4', 'A4', 'F4', 'E4', 'D4', 'C4', 'D4', 'E4', 'F4'])
  assert.equal(notes.filter(n => n.includes('<stem>up</stem>')).length, 72)
  assert.equal(notes.filter(n => n.includes('<stem>down</stem>')).length, 40)
  assert.equal((score.match(/<slur type="start"/g) ?? []).length, 14)
  assert.equal((score.match(/<slur type="stop"/g) ?? []).length, 14)
  const two = parts(playback); assert.equal(two.length, 1)
  const played = noteBlocks(two[0]); assert.equal(played.length, 226)
  assert.equal(measures(two[0]).length, 58)
  assert.match(measures(two[0])[0], /<divisions>4<\/divisions>/)
  assert.deepEqual(played, [...notes, ...notes])
  assert.ok(notes.slice(0, 34).every(n => /<tenuto\b[^>]*placement="above"/.test(n)), 'first 34 printed notes carry source-confirmed tenuto')
  for (const index of [0, 8, 16, 24, 32, 56, 64, 72, 80]) {
    const pair = notes.slice(index, index + 2)
    const descending = index >= 56
    assert.deepEqual(pair.map(n => /<fingering placement="above">([1-5])/.exec(n)?.[1]), descending ? ['5', '4'] : ['1', '2'])
    assert.deepEqual(pair.map(n => /<fingering placement="below">([1-5])/.exec(n)?.[1]), descending ? ['1', '2'] : ['5', '4'])
  }
  const playMeasures = measures(two[0])
  assert.equal(playMeasures.filter(m => m.includes('<bar-style>light-heavy</bar-style>')).length, 1)
  assert.ok(playMeasures.at(-1)!.includes('<bar-style>light-heavy</bar-style>'))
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
