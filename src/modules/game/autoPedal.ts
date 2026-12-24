import type { PlaySession, SessionNote } from './playSession'
import { isTrackVisible } from './trackProperties'
import { getTempoPointAtMicroseconds } from '../midi/midiTempo'
import type { TranslatedControlChange } from '../midi/midiTypes'

export type AutoPedalMode = 'original' | 'measure' | 'left-pinky' | 'smart-harmony'

export interface AutoPedalGenerationResult {
  events: TranslatedControlChange[]
  pressCount: number
}

export type AutoPedalSessionSource = Pick<
  PlaySession,
  'notes' | 'tracks' | 'measureGridUs' | 'metronomeBeatGrid' | 'tempoMap' | 'loopState'
>

const FALLBACK_MEASURE_US = 2_000_000
const MEASURE_EDGE_TOLERANCE_US = 15_000
const MEASURE_RELEASE_GAP_US = 35_000
const PINKY_CLUSTER_US = 30_000
const PINKY_DEBOUNCE_US = 120_000
const PINKY_SILENCE_GAP_US = 700_000
const SMART_CLUSTER_US = 45_000
const SMART_RELEASE_GAP_US = 35_000
const SMART_DOWNBEAT_TOLERANCE_US = 60_000
const SMART_MIN_PRESS_HOLD_US = 20_000

interface ChordTemplate {
  name: string
  intervals: readonly number[]
  bonus: number
}

const CHORD_TEMPLATES: readonly ChordTemplate[] = [
  { name: 'maj', intervals: [0, 4, 7], bonus: 0.35 },
  { name: 'min', intervals: [0, 3, 7], bonus: 0.35 },
  { name: 'dom7', intervals: [0, 4, 7, 10], bonus: 0.25 },
  { name: 'maj7', intervals: [0, 4, 7, 11], bonus: 0.22 },
  { name: 'min7', intervals: [0, 3, 7, 10], bonus: 0.25 },
  { name: 'dim', intervals: [0, 3, 6], bonus: 0.1 },
  { name: 'sus4', intervals: [0, 5, 7], bonus: 0.15 },
  { name: 'sus2', intervals: [0, 2, 7], bonus: 0.1 },
]

interface ChordMatch {
  rootPc: number
  name: string
  pitchClasses: Set<number>
  score: number
  runnerUp: number
}

interface OnsetCluster {
  startUs: number
  endUs: number
  notes: SessionNote[]
  bassNote: SessionNote | null
  hasStrongBeat: boolean
  isMeasureDownbeat: boolean
}

function makeCcEvent(id: string, timeUs: number, value: number): TranslatedControlChange {
  return {
    id,
    timeUs: Math.max(0, Math.round(timeUs)),
    trackId: -1,
    channel: 0,
    controllerNumber: 64,
    value: value > 0 ? 127 : 0,
  }
}

function sortSustainEvents(events: TranslatedControlChange[]): TranslatedControlChange[] {
  return events.sort((a, b) => {
    if (a.timeUs !== b.timeUs) return a.timeUs - b.timeUs
    const aOn = a.value > 0 ? 1 : 0
    const bOn = b.value > 0 ? 1 : 0
    return aOn - bOn
  })
}

function collectNonPercussionNotes(session: AutoPedalSessionSource): {
  allNotes: SessionNote[]
  primaryNotes: SessionNote[]
} {
  const allNotes: SessionNote[] = []
  const visibleNotes: SessionNote[] = []
  const trackMap = new Map(session.tracks.map(track => [track.trackId, track]))

  for (const note of session.notes) {
    if (note.channel === 9) continue
    allNotes.push(note)
    const track = trackMap.get(note.trackId)
    if (isTrackVisible(track)) visibleNotes.push(note)
  }

  allNotes.sort((a, b) => a.start - b.start || a.noteId - b.noteId)
  visibleNotes.sort((a, b) => a.start - b.start || a.noteId - b.noteId)

  return {
    allNotes,
    primaryNotes: visibleNotes.length ? visibleNotes : allNotes,
  }
}

function maxNoteEndUs(notes: readonly SessionNote[]): number {
  let maxEnd = 0
  for (const note of notes) {
    if (note.end > maxEnd) maxEnd = note.end
  }
  return maxEnd
}

function buildMeasureSpans(
  session: AutoPedalSessionSource,
  maxEndUs: number,
): Array<{ startUs: number; endUs: number }> {
  const rawBounds = [...session.measureGridUs]
    .filter(us => Number.isFinite(us) && us >= 0)
    .sort((a, b) => a - b)

  const uniqueBounds: number[] = []
  for (const b of rawBounds) {
    if (!uniqueBounds.length || b - uniqueBounds[uniqueBounds.length - 1] > 10_000) {
      uniqueBounds.push(b)
    }
  }

  const endTarget = Math.max(maxEndUs, session.loopState.durationUs || 0)
  const spans: Array<{ startUs: number; endUs: number }> = []

  if (uniqueBounds.length >= 2) {
    if (uniqueBounds[0] > 10_000) {
      spans.push({ startUs: 0, endUs: uniqueBounds[0] })
    }
    for (let i = 0; i < uniqueBounds.length - 1; i += 1) {
      spans.push({ startUs: uniqueBounds[i], endUs: uniqueBounds[i + 1] })
    }
    const lastBound = uniqueBounds[uniqueBounds.length - 1]
    if (lastBound < endTarget - 10_000) {
      const avgBar = Math.max(
        250_000,
        uniqueBounds.length >= 2
          ? uniqueBounds[uniqueBounds.length - 1] - uniqueBounds[uniqueBounds.length - 2]
          : FALLBACK_MEASURE_US,
      )
      for (let t = lastBound; t < endTarget; t += avgBar) {
        spans.push({ startUs: t, endUs: Math.min(endTarget, t + avgBar) })
      }
    }
  } else {
    const start = uniqueBounds[0] ?? 0
    for (let t = start; t < endTarget; t += FALLBACK_MEASURE_US) {
      spans.push({ startUs: t, endUs: Math.min(endTarget, t + FALLBACK_MEASURE_US) })
    }
  }

  return spans.filter(span => span.endUs > span.startUs + 20_000)
}

function generateMeasurePedalEvents(session: AutoPedalSessionSource): AutoPedalGenerationResult {
  const { primaryNotes } = collectNonPercussionNotes(session)
  if (!primaryNotes.length) return { events: [], pressCount: 0 }

  const maxEnd = maxNoteEndUs(primaryNotes)
  const spans = buildMeasureSpans(session, maxEnd)
  if (!spans.length) return { events: [], pressCount: 0 }

  const events: TranslatedControlChange[] = []
  let pressCount = 0
  let noteCursor = 0

  for (let i = 0; i < spans.length; i += 1) {
    const { startUs, endUs } = spans[i]
    while (noteCursor < primaryNotes.length && primaryNotes[noteCursor].end <= startUs + MEASURE_EDGE_TOLERANCE_US) {
      noteCursor += 1
    }

    let hasActiveNote = false
    for (let j = noteCursor; j < primaryNotes.length; j += 1) {
      const note = primaryNotes[j]
      if (note.start >= endUs - MEASURE_EDGE_TOLERANCE_US) break
      if (note.end > startUs + MEASURE_EDGE_TOLERANCE_US) {
        hasActiveNote = true
        break
      }
    }
    if (!hasActiveNote) continue

    const releaseGap = Math.min(MEASURE_RELEASE_GAP_US, Math.round((endUs - startUs) * 0.15))
    const releaseUs = Math.max(startUs + SMART_MIN_PRESS_HOLD_US, endUs - releaseGap)
    events.push(makeCcEvent(`auto-pedal:measure:${i}:on`, startUs, 127))
    events.push(makeCcEvent(`auto-pedal:measure:${i}:off`, releaseUs, 0))
    pressCount += 1
  }

  return { events: sortSustainEvents(events), pressCount }
}

function maxNoteEndInRange(notes: readonly SessionNote[], fromUs: number, toUs: number): number {
  let maxEnd = fromUs
  for (const note of notes) {
    if (note.start >= toUs) break
    if (note.start >= fromUs - 5_000 && note.end > maxEnd) {
      maxEnd = Math.min(toUs, note.end)
    } else if (note.start < fromUs && note.end > fromUs && note.end > maxEnd) {
      maxEnd = Math.min(toUs, note.end)
    }
  }
  return maxEnd
}

function generateLeftPinkyPedalEvents(session: AutoPedalSessionSource): AutoPedalGenerationResult {
  const { primaryNotes } = collectNonPercussionNotes(session)
  const pinkyNotes = primaryNotes.filter(note => note.hand === 'left' && note.finger === 5)
  if (!pinkyNotes.length) return { events: [], pressCount: 0 }

  pinkyNotes.sort((a, b) => a.start - b.start || a.noteId - b.noteId)

  const rawOnsets: number[] = []
  let clusterStart = pinkyNotes[0].start
  rawOnsets.push(clusterStart)
  for (let i = 1; i < pinkyNotes.length; i += 1) {
    const start = pinkyNotes[i].start
    if (start - clusterStart <= PINKY_CLUSTER_US) continue
    clusterStart = start
    rawOnsets.push(start)
  }

  const onsets: number[] = []
  for (const t of rawOnsets) {
    if (!onsets.length || t - onsets[onsets.length - 1] >= PINKY_DEBOUNCE_US) {
      onsets.push(t)
    }
  }

  const events: TranslatedControlChange[] = []
  let pressCount = 0
  let prevPressUs: number | null = null

  for (let i = 0; i < onsets.length; i += 1) {
    const t = onsets[i]
    if (prevPressUs === null) {
      events.push(makeCcEvent(`auto-pedal:pinky:${i}:on`, t, 127))
      pressCount += 1
      prevPressUs = t
      continue
    }

    const lastSoundEnd = maxNoteEndInRange(primaryNotes, prevPressUs, t)
    const silenceGap = t - lastSoundEnd
    const releaseUs = silenceGap >= PINKY_SILENCE_GAP_US
      ? Math.max(prevPressUs + SMART_MIN_PRESS_HOLD_US, lastSoundEnd)
      : Math.max(prevPressUs + SMART_MIN_PRESS_HOLD_US, t - SMART_RELEASE_GAP_US)

    events.push(makeCcEvent(`auto-pedal:pinky:${i}:off`, releaseUs, 0))
    events.push(makeCcEvent(`auto-pedal:pinky:${i}:on`, t, 127))
    pressCount += 1
    prevPressUs = t
  }

  const globalMaxEnd = maxNoteEndUs(primaryNotes)
  if (prevPressUs !== null) {
    const finalOffUs = Math.max(prevPressUs + 100_000, globalMaxEnd)
    events.push(makeCcEvent(`auto-pedal:pinky:end:off`, finalOffUs, 0))
  }

  return { events: sortSustainEvents(events), pressCount }
}

function isNearGridPoint(timeUs: number, sortedGrid: readonly number[], toleranceUs: number): boolean {
  if (!sortedGrid.length) return false
  let lo = 0
  let hi = sortedGrid.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const diff = sortedGrid[mid] - timeUs
    if (Math.abs(diff) <= toleranceUs) return true
    if (diff < 0) lo = mid + 1
    else hi = mid - 1
  }
  return false
}

function detectChordInWindow(
  notes: readonly SessionNote[],
  windowStartUs: number,
  windowEndUs: number,
): ChordMatch | null {
  const chroma = new Array<number>(12).fill(0)
  const bassPcWeight = new Array<number>(12).fill(0)
  let totalWeight = 0
  let lowestMidi = 128

  for (const note of notes) {
    if (note.start >= windowEndUs) break
    if (note.end <= windowStartUs) continue
    const overlapStart = Math.max(windowStartUs, note.start)
    const overlapEnd = Math.min(windowEndUs, note.end)
    const overlapSec = Math.max(0.02, (overlapEnd - overlapStart) / 1_000_000)
    const registerWeight = note.noteId < 55 ? 2.1 : note.noteId < 60 ? 1.55 : note.noteId < 72 ? 1.15 : 0.85
    const attackBonus = note.start >= windowStartUs - 20_000 && note.start <= windowStartUs + 60_000 ? 1.25 : 0.85
    const weight = overlapSec * registerWeight * attackBonus
    const pc = ((note.noteId % 12) + 12) % 12
    chroma[pc] += weight
    totalWeight += weight
    if (note.noteId < lowestMidi) lowestMidi = note.noteId
    if (note.noteId < 60) bassPcWeight[pc] += weight
  }

  if (totalWeight <= 0) return null
  let activePitchClasses = 0
  for (let pc = 0; pc < 12; pc += 1) {
    if (chroma[pc] > totalWeight * 0.08) activePitchClasses += 1
  }
  if (activePitchClasses < 2) return null

  const lowestPc = lowestMidi < 128 ? ((lowestMidi % 12) + 12) % 12 : -1
  let best: ChordMatch | null = null
  let runnerUp = -Infinity

  for (let root = 0; root < 12; root += 1) {
    for (const tpl of CHORD_TEMPLATES) {
      const pcSet = new Set(tpl.intervals.map(interval => (root + interval) % 12))
      let inChord = 0
      let outChord = 0
      let matchedCount = 0
      for (let pc = 0; pc < 12; pc += 1) {
        if (chroma[pc] <= 0) continue
        if (pcSet.has(pc)) {
          inChord += chroma[pc]
          if (chroma[pc] > totalWeight * 0.08) matchedCount += 1
        } else {
          outChord += chroma[pc]
        }
      }
      if (matchedCount < 2) continue
      const rootBoost = bassPcWeight[root] > 0 ? 0.32 * (bassPcWeight[root] / totalWeight) : 0
      const bassRootBonus = lowestPc === root ? 0.25 : 0
      const score = (inChord - outChord * 1.15) / totalWeight + tpl.bonus * (matchedCount / tpl.intervals.length) + rootBoost + bassRootBonus
      if (!best || score > best.score) {
        if (best) runnerUp = Math.max(runnerUp, best.score)
        best = { rootPc: root, name: tpl.name, pitchClasses: pcSet, score, runnerUp: -Infinity }
      } else if (score > runnerUp) {
        runnerUp = score
      }
    }
  }

  if (!best) return null
  best.runnerUp = Number.isFinite(runnerUp) ? runnerUp : 0
  return best
}

function buildSmartClusters(
  primaryNotes: readonly SessionNote[],
  measureGrid: readonly number[],
  beatGrid: readonly number[],
): OnsetCluster[] {
  const clusters: OnsetCluster[] = []
  let i = 0
  while (i < primaryNotes.length) {
    const startUs = primaryNotes[i].start
    const notes: SessionNote[] = [primaryNotes[i]]
    let endUs = primaryNotes[i].end
    i += 1
    while (i < primaryNotes.length && primaryNotes[i].start - startUs <= SMART_CLUSTER_US) {
      notes.push(primaryNotes[i])
      if (primaryNotes[i].end > endUs) endUs = primaryNotes[i].end
      i += 1
    }
    let bassNote: SessionNote | null = null
    for (const note of notes) {
      if (note.noteId < 60 && (!bassNote || note.noteId < bassNote.noteId)) {
        bassNote = note
      }
    }
    const isMeasureDownbeat = isNearGridPoint(startUs, measureGrid, SMART_DOWNBEAT_TOLERANCE_US)
    const hasStrongBeat = isMeasureDownbeat || isNearGridPoint(startUs, beatGrid, SMART_DOWNBEAT_TOLERANCE_US)
    clusters.push({ startUs, endUs, notes, bassNote, hasStrongBeat, isMeasureDownbeat })
  }
  return clusters
}

function detectLowRegisterStepwiseRunIndices(
  clusters: readonly OnsetCluster[],
  getBeatUs: (timeUs: number) => number,
): Set<number> {
  const runIndices = new Set<number>()
  let i = 0
  while (i < clusters.length) {
    const startCluster = clusters[i]
    if (!startCluster.bassNote) {
      i += 1
      continue
    }

    const beatUs = getBeatUs(startCluster.startUs)
    const maxStepGap = beatUs * 0.55
    const seq: Array<{ idx: number; startUs: number; pitch: number }> = [
      { idx: i, startUs: startCluster.startUs, pitch: startCluster.bassNote.noteId },
    ]

    for (let j = i + 1; j < clusters.length; j += 1) {
      const c = clusters[j]
      if (!c.bassNote) continue
      const prev = seq[seq.length - 1]
      if (c.startUs - prev.startUs > maxStepGap) break
      const interval = Math.abs(c.bassNote.noteId - prev.pitch)
      if (c.bassNote.noteId === prev.pitch) continue
      if (interval < 1 || interval > 2) break
      seq.push({ idx: j, startUs: c.startUs, pitch: c.bassNote.noteId })
    }

    if (seq.length >= 3) {
      for (const entry of seq) runIndices.add(entry.idx)
      i = seq[seq.length - 1].idx + 1
    } else {
      i += 1
    }
  }
  return runIndices
}

function generateSmartHarmonyPedalEvents(session: AutoPedalSessionSource): AutoPedalGenerationResult {
  const { allNotes, primaryNotes } = collectNonPercussionNotes(session)
  if (!primaryNotes.length) return { events: [], pressCount: 0 }

  const measureGrid = [...session.measureGridUs].filter(us => Number.isFinite(us)).sort((a, b) => a - b)
  const beatGrid = session.metronomeBeatGrid.map(beat => beat.timeUs).filter(us => Number.isFinite(us)).sort((a, b) => a - b)
  const clusters = buildSmartClusters(primaryNotes, measureGrid, beatGrid)
  if (!clusters.length) return { events: [], pressCount: 0 }

  const getBeatUs = (timeUs: number) => {
    const tempo = getTempoPointAtMicroseconds(Math.max(0, timeUs), session.tempoMap)
    return tempo.microsecondsPerQuarter > 0 ? tempo.microsecondsPerQuarter : 500_000
  }
  const lowRunIndices = detectLowRegisterStepwiseRunIndices(clusters, getBeatUs)

  const events: TranslatedControlChange[] = []
  let pressCount = 0
  let pedalDown = false
  let pedaledAtUs = -Infinity
  let pedaledChord: ChordMatch | null = null
  let pedaledBassPc: number | null = null
  let pedaledMeasureIdx = -1
  let lastSoundEndUs = 0

  const measureIndexAt = (timeUs: number): number => {
    if (!measureGrid.length) return Math.floor(timeUs / FALLBACK_MEASURE_US)
    let lo = 0
    let hi = measureGrid.length - 1
    let idx = 0
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      if (measureGrid[mid] <= timeUs + SMART_DOWNBEAT_TOLERANCE_US) {
        idx = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    return idx
  }

  const press = (timeUs: number, tag: string, chord: ChordMatch | null, bassPc: number | null, mIdx: number) => {
    events.push(makeCcEvent(`auto-pedal:smart:${tag}:on`, timeUs, 127))
    pressCount += 1
    pedalDown = true
    pedaledAtUs = timeUs
    if (chord) pedaledChord = chord
    if (bassPc !== null) pedaledBassPc = bassPc
    pedaledMeasureIdx = mIdx
  }

  const release = (timeUs: number, tag: string) => {
    if (!pedalDown) return
    events.push(makeCcEvent(`auto-pedal:smart:${tag}:off`, Math.max(pedaledAtUs + SMART_MIN_PRESS_HOLD_US, timeUs), 0))
    pedalDown = false
  }

  const repedal = (timeUs: number, tag: string, chord: ChordMatch | null, bassPc: number | null, mIdx: number) => {
    if (pedalDown) {
      release(timeUs - SMART_RELEASE_GAP_US, `${tag}:lift`)
    }
    press(timeUs, tag, chord, bassPc, mIdx)
  }

  for (let i = 0; i < clusters.length; i += 1) {
    const cluster = clusters[i]
    const t = cluster.startUs
    const beatUs = getBeatUs(t)
    const minRepedalUs = Math.max(180_000, Math.min(350_000, Math.round(beatUs * 0.45)))
    const silenceThresholdUs = Math.max(250_000, beatUs * 0.5)
    const mIdx = measureIndexAt(t)

    // Lift pedal across true rests / silences
    if (pedalDown && t - lastSoundEndUs >= silenceThresholdUs) {
      release(lastSoundEndUs, `silence:${i}`)
    }

    const inLowRun = lowRunIndices.has(i)
    const bassPc = cluster.bassNote ? ((cluster.bassNote.noteId % 12) + 12) % 12 : null
    const chord = detectChordInWindow(allNotes, t, t + beatUs)

    if (inLowRun) {
      if (pedalDown) release(t - Math.min(SMART_RELEASE_GAP_US, 20_000), `run:${i}`)
      lastSoundEndUs = Math.max(lastSoundEndUs, cluster.endUs)
      continue
    }

    if (!pedalDown) {
      press(t, `start:${i}`, chord, bassPc, mIdx)
      lastSoundEndUs = Math.max(lastSoundEndUs, cluster.endUs)
      continue
    }

    if (t - pedaledAtUs >= minRepedalUs) {
      const confidentChord = chord && chord.score >= 0.45
      const chordRootChanged = Boolean(
        confidentChord &&
        pedaledChord &&
        chord.rootPc !== pedaledChord.rootPc &&
        (cluster.hasStrongBeat || cluster.notes.length >= 2),
      )
      const bassPcChanged = Boolean(
        bassPc !== null &&
        pedaledBassPc !== null &&
        bassPc !== pedaledBassPc &&
        (
          !pedaledChord ||
          !pedaledChord.pitchClasses.has(bassPc) ||
          cluster.hasStrongBeat
        ),
      )
      const newMeasureRefresh = Boolean(
        cluster.isMeasureDownbeat &&
        mIdx > pedaledMeasureIdx &&
        (
          t - pedaledAtUs >= beatUs * 2 ||
          (confidentChord && pedaledChord && chord.name !== pedaledChord.name)
        ),
      )

      if (chordRootChanged || bassPcChanged || newMeasureRefresh) {
        repedal(t, `change:${i}`, chord, bassPc, mIdx)
      } else {
        // Keep pedal held, e.g. same-root octave jump (C2 -> C3)
        if (confidentChord && !pedaledChord) pedaledChord = chord
        if (bassPc !== null && pedaledBassPc === null) pedaledBassPc = bassPc
      }
    }

    lastSoundEndUs = Math.max(lastSoundEndUs, cluster.endUs)
  }

  if (pedalDown) {
    release(Math.max(lastSoundEndUs, maxNoteEndUs(primaryNotes)), 'end')
  }

  return { events: sortSustainEvents(events), pressCount }
}

export function generateAutoPedalEvents(
  session: AutoPedalSessionSource,
  mode: Exclude<AutoPedalMode, 'original'>,
): AutoPedalGenerationResult {
  if (mode === 'measure') return generateMeasurePedalEvents(session)
  if (mode === 'left-pinky') return generateLeftPinkyPedalEvents(session)
  return generateSmartHarmonyPedalEvents(session)
}

export function mergeTemporarySustainPedal(
  originalControlChanges: readonly TranslatedControlChange[],
  generatedSustain: readonly TranslatedControlChange[],
): TranslatedControlChange[] {
  const nonSustain = originalControlChanges
    .filter(cc => cc.controllerNumber !== 64)
    .map(cc => ({ ...cc }))
  return sortSustainEvents([...nonSustain, ...generatedSustain.map(cc => ({ ...cc }))])
}
