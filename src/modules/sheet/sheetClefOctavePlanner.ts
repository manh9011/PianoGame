export type StaffClef = 'treble' | 'bass'
export type OctaveShift = -1 | 0 | 1 // +1 = 8va (type="down", above), -1 = 8ba (type="up", below)

export interface PlannerMeasureInfo {
  index: number
  startUnit: number
  endUnit: number
  fifths: number
}

export interface PlannerVoiceEvent {
  startUnit: number
  endUnit: number
  pitches: readonly number[]
}

export interface MeasureOctaveShiftPlan {
  /** For multi-voice measures: shift opened at start of measure (before Voice 1) */
  measureOpenShift: OctaveShift
  /** For multi-voice measures: whether to close active shift after all voices in measure */
  measureCloseShift: boolean
  /** For single-voice measures: map from event startUnit -> shift to open before its first chord slice */
  eventOpenShift: Map<number, OctaveShift>
  /** For single-voice measures: set of event startUnits after whose last chord slice to emit stop */
  eventCloseShift: Set<number>
}

export interface StaffClefOctavePlan {
  measureClefs: StaffClef[]
  measureShifts: MeasureOctaveShiftPlan[]
}

export type SpellPitchFn = (midi: number, fifths: number) => { step: string; octave: number }

const DIATONIC_STEP_INDEX: Record<string, number> = {
  C: 0,
  D: 1,
  E: 2,
  F: 3,
  G: 4,
  A: 5,
  B: 6,
}

// Staff line bounds in diatonic steps (octave * 7 + stepIndex)
const TREBLE_BOTTOM_LINE = 4 * 7 + 2 // E4 = 30
const TREBLE_TOP_LINE = 5 * 7 + 3 // F5 = 38
const BASS_BOTTOM_LINE = 2 * 7 + 4 // G2 = 18
const BASS_TOP_LINE = 3 * 7 + 5 // A3 = 26

const INITIAL_OTHER_CLEF_PENALTY = 28
const CLEF_SWITCH_PENALTY = 28
const CLEF_SWITCH_AT_REST_PENALTY = 20
const TIE_BREAK_PENALTY = 100
const MIN_NON_HOME_RUN_NOTES = 6
const MIN_INTERIOR_CLEF_RUN_MEASURES = 2

const SHIFT_START_PENALTY = 9.0
const SHIFT_STOP_PENALTY = 2.0
const SHIFT_ONGOING_BASE_COST = 0.4
const NON_CANONICAL_SHIFT_PENALTY = 2.0
const SHIFT_REST_BREAK_UNITS = 96

function countLedgerLines(
  midi: number,
  fifths: number,
  clef: StaffClef,
  shift: OctaveShift,
  spellPitchFn: SpellPitchFn,
): number {
  const spelled = spellPitchFn(midi, fifths)
  const stepIdx = DIATONIC_STEP_INDEX[spelled.step] ?? 0
  const diatonic = spelled.octave * 7 + stepIdx
  const writtenDiatonic = diatonic - shift * 7
  const bottom = clef === 'bass' ? BASS_BOTTOM_LINE : TREBLE_BOTTOM_LINE
  const top = clef === 'bass' ? BASS_TOP_LINE : TREBLE_TOP_LINE
  const above = writtenDiatonic > top ? Math.floor((writtenDiatonic - top) / 2) : 0
  const below = writtenDiatonic < bottom ? Math.floor((bottom - writtenDiatonic) / 2) : 0
  return Math.max(above, below)
}

function ledgerPenalty(ledgers: number): number {
  if (ledgers <= 1) return 0
  if (ledgers === 2) return 0.35
  if (ledgers === 3) return 3.0
  if (ledgers === 4) return 8.0
  return 8.0 + (ledgers - 4) * 7.0
}

interface MeasureStats {
  pitches: number[]
  eventCount: number
  isEmpty: boolean
  hasTieFromPrev: boolean
  startsWithRest: boolean
  activeVoiceIndices: number[]
}

function collectMeasureStats(
  measures: readonly PlannerMeasureInfo[],
  voices: readonly (readonly PlannerVoiceEvent[])[],
): MeasureStats[] {
  const stats: MeasureStats[] = measures.map(() => ({
    pitches: [],
    eventCount: 0,
    isEmpty: true,
    hasTieFromPrev: false,
    startsWithRest: true,
    activeVoiceIndices: [],
  }))

  for (let v = 0; v < voices.length; v += 1) {
    const events = voices[v]
    let mStart = 0
    for (const ev of events) {
      if (!ev.pitches.length) continue
      while (mStart < measures.length && measures[mStart].endUnit <= ev.startUnit) {
        mStart += 1
      }
      for (let m = mStart; m < measures.length; m += 1) {
        const measure = measures[m]
        if (ev.startUnit >= measure.endUnit) continue
        if (ev.endUnit <= measure.startUnit) break
        const bucket = stats[m]
        bucket.isEmpty = false
        bucket.eventCount += 1
        for (const p of ev.pitches) bucket.pitches.push(p)
        if (ev.startUnit < measure.startUnit && ev.endUnit > measure.startUnit) {
          bucket.hasTieFromPrev = true
          bucket.startsWithRest = false
        } else if (ev.startUnit === measure.startUnit) {
          bucket.startsWithRest = false
        }
        if (bucket.activeVoiceIndices[bucket.activeVoiceIndices.length - 1] !== v) {
          bucket.activeVoiceIndices.push(v)
        }
      }
    }
  }

  for (const bucket of stats) {
    if (bucket.isEmpty) bucket.startsWithRest = false
  }

  return stats
}

function measureClefCost(
  measure: PlannerMeasureInfo,
  bucket: MeasureStats,
  clef: StaffClef,
  homeClef: StaffClef,
  spellPitchFn: SpellPitchFn,
): number {
  if (bucket.isEmpty) {
    return clef === homeClef ? 0 : 0.1
  }
  let rawSum = 0
  let shiftedSum = 0
  const canonicalShift: OctaveShift = clef === 'treble' ? 1 : -1
  for (const midi of bucket.pitches) {
    rawSum += ledgerPenalty(countLedgerLines(midi, measure.fifths, clef, 0, spellPitchFn))
    shiftedSum += ledgerPenalty(countLedgerLines(midi, measure.fifths, clef, canonicalShift, spellPitchFn))
  }
  const densityScale = bucket.pitches.length > 8 ? 8 / bucket.pitches.length : 1
  const rawCost = rawSum * densityScale
  const shiftedCost = shiftedSum * densityScale + 1.5
  const effectiveCost = Math.min(rawCost, shiftedCost)
  return effectiveCost + (clef === homeClef ? 0 : 0.5)
}

function planMeasureClefs(
  measures: readonly PlannerMeasureInfo[],
  stats: readonly MeasureStats[],
  homeClef: StaffClef,
  spellPitchFn: SpellPitchFn,
): StaffClef[] {
  const M = measures.length
  if (M === 0) return []

  const clefs: readonly StaffClef[] = ['treble', 'bass']
  const homeIdx = homeClef === 'treble' ? 0 : 1
  const otherIdx = 1 - homeIdx

  const dp0 = new Float64Array(M)
  const dp1 = new Float64Array(M)
  const back0 = new Uint8Array(M)
  const back1 = new Uint8Array(M)

  for (let c = 0; c < 2; c += 1) {
    const cost = measureClefCost(measures[0], stats[0], clefs[c], homeClef, spellPitchFn)
      + (c === otherIdx ? INITIAL_OTHER_CLEF_PENALTY : 0)
    if (c === 0) dp0[0] = cost
    else dp1[0] = cost
  }

  for (let m = 1; m < M; m += 1) {
    const measure = measures[m]
    const bucket = stats[m]
    const baseSwitch = (stats[m - 1].isEmpty || bucket.startsWithRest)
      ? CLEF_SWITCH_AT_REST_PENALTY
      : CLEF_SWITCH_PENALTY
    const switchCost = baseSwitch + (bucket.hasTieFromPrev ? TIE_BREAK_PENALTY : 0)

    const emission0 = measureClefCost(measure, bucket, 'treble', homeClef, spellPitchFn)
    const emission1 = measureClefCost(measure, bucket, 'bass', homeClef, spellPitchFn)

    const stay0 = dp0[m - 1]
    const from1to0 = dp1[m - 1] + switchCost
    if (stay0 <= from1to0) {
      dp0[m] = stay0 + emission0
      back0[m] = 0
    } else {
      dp0[m] = from1to0 + emission0
      back0[m] = 1
    }

    const stay1 = dp1[m - 1]
    const from0to1 = dp0[m - 1] + switchCost
    if (stay1 <= from0to1) {
      dp1[m] = stay1 + emission1
      back1[m] = 1
    } else {
      dp1[m] = from0to1 + emission1
      back1[m] = 0
    }
  }

  const chosen = new Array<StaffClef>(M)
  let state = dp0[M - 1] <= dp1[M - 1] ? 0 : 1
  for (let m = M - 1; m >= 0; m -= 1) {
    chosen[m] = clefs[state]
    state = state === 0 ? back0[m] : back1[m]
  }

  // Post-pass 1: revert short non-home clef runs and interior 1-measure clef islands
  for (let pass = 0; pass < 3; pass += 1) {
    let changed = false
    let runStart = 0
    while (runStart < M) {
      const runClef = chosen[runStart]
      let runEnd = runStart + 1
      while (runEnd < M && chosen[runEnd] === runClef) runEnd += 1
      const isWholePiece = runStart === 0 && runEnd === M
      if (!isWholePiece) {
        let runNotes = 0
        let runActiveMeasures = 0
        for (let m = runStart; m < runEnd; m += 1) {
          runNotes += stats[m].eventCount
          if (!stats[m].isEmpty) runActiveMeasures += 1
        }
        const isShortNonHome = runClef !== homeClef && runNotes < MIN_NON_HOME_RUN_NOTES
        const isInteriorIsland = runStart > 0
          && runEnd < M
          && runActiveMeasures < MIN_INTERIOR_CLEF_RUN_MEASURES
          && chosen[runStart - 1] === chosen[runEnd]
        if (isShortNonHome || isInteriorIsland) {
          const replacement = isInteriorIsland ? chosen[runStart - 1] : homeClef
          for (let m = runStart; m < runEnd; m += 1) {
            chosen[m] = replacement
          }
          changed = true
        }
      }
      runStart = runEnd
    }
    if (!changed) break
  }

  // Post-pass 2: defer clef changes past leading empty (whole-rest) measures
  for (let m = 1; m < M; m += 1) {
    if (chosen[m] !== chosen[m - 1] && stats[m].isEmpty) {
      chosen[m] = chosen[m - 1]
    }
  }

  return chosen
}

interface ShiftUnit {
  kind: 'event' | 'measure'
  measureIdx: number
  eventStartUnit: number
  startUnit: number
  endUnit: number
  pitches: number[]
  fifths: number
  clef: StaffClef
  tiedFromPrev: boolean
  mustBreak: boolean
}

const SHIFT_STATES: readonly OctaveShift[] = [0, 1, -1]

function planMeasureOctaveShifts(
  measures: readonly PlannerMeasureInfo[],
  voices: readonly (readonly PlannerVoiceEvent[])[],
  stats: readonly MeasureStats[],
  measureClefs: readonly StaffClef[],
  spellPitchFn: SpellPitchFn,
): MeasureOctaveShiftPlan[] {
  const measureShifts: MeasureOctaveShiftPlan[] = measures.map(() => ({
    measureOpenShift: 0,
    measureCloseShift: false,
    eventOpenShift: new Map<number, OctaveShift>(),
    eventCloseShift: new Set<number>(),
  }))

  const units: ShiftUnit[] = []
  let hadEmptySincePrev = false

  for (let m = 0; m < measures.length; m += 1) {
    const measure = measures[m]
    const bucket = stats[m]
    if (bucket.isEmpty) {
      if (units.length > 0) hadEmptySincePrev = true
      continue
    }

    const clef = measureClefs[m]

    if (bucket.activeVoiceIndices.length === 1) {
      const voiceEvents = voices[bucket.activeVoiceIndices[0]]
      const inMeasure: Array<{ ev: PlannerVoiceEvent; sliceStart: number; sliceEnd: number }> = []
      for (const ev of voiceEvents) {
        if (!ev.pitches.length) continue
        if (ev.startUnit >= measure.endUnit) break
        if (ev.endUnit <= measure.startUnit) continue
        inMeasure.push({
          ev,
          sliceStart: Math.max(measure.startUnit, ev.startUnit),
          sliceEnd: Math.min(measure.endUnit, ev.endUnit),
        })
      }
      inMeasure.sort((a, b) => a.sliceStart - b.sliceStart)

      for (const item of inMeasure) {
        const prev = units[units.length - 1]
        const mustBreak = prev !== undefined && (
          prev.clef !== clef
          || hadEmptySincePrev
          || (item.sliceStart - prev.endUnit) >= SHIFT_REST_BREAK_UNITS
        )
        const tiedFromPrev = item.ev.startUnit < measure.startUnit
        units.push({
          kind: 'event',
          measureIdx: m,
          eventStartUnit: item.ev.startUnit,
          startUnit: item.sliceStart,
          endUnit: item.sliceEnd,
          pitches: [...item.ev.pitches],
          fifths: measure.fifths,
          clef,
          tiedFromPrev,
          mustBreak,
        })
        hadEmptySincePrev = false
      }
    } else {
      const prev = units[units.length - 1]
      const mustBreak = prev !== undefined && (
        prev.clef !== clef
        || hadEmptySincePrev
        || (measure.startUnit - prev.endUnit) >= SHIFT_REST_BREAK_UNITS
      )
      units.push({
        kind: 'measure',
        measureIdx: m,
        eventStartUnit: measure.startUnit,
        startUnit: measure.startUnit,
        endUnit: measure.endUnit,
        pitches: bucket.pitches,
        fifths: measure.fifths,
        clef,
        tiedFromPrev: bucket.hasTieFromPrev,
        mustBreak,
      })
      hadEmptySincePrev = false
    }
  }

  const U = units.length
  if (U === 0) return measureShifts

  const dp = [new Float64Array(U), new Float64Array(U), new Float64Array(U)]
  const back = [new Uint8Array(U), new Uint8Array(U), new Uint8Array(U)]

  const unitCost = (u: ShiftUnit, shift: OctaveShift): number => {
    let ledgerSum = 0
    for (const midi of u.pitches) {
      ledgerSum += ledgerPenalty(countLedgerLines(midi, u.fifths, u.clef, shift, spellPitchFn))
    }
    if (shift === 0) return ledgerSum
    const ongoingScale = u.kind === 'measure'
      ? Math.max(1, Math.round(u.pitches.length / 4))
      : 1
    const ongoingBias = SHIFT_ONGOING_BASE_COST * ongoingScale
    const nonCanonicalBias = (
      (u.clef === 'treble' && shift === -1)
      || (u.clef === 'bass' && shift === 1)
    )
      ? NON_CANONICAL_SHIFT_PENALTY
      : 0
    return ledgerSum + ongoingBias + nonCanonicalBias
  }

  // Initial step
  for (let sIdx = 0; sIdx < 3; sIdx += 1) {
    const s = SHIFT_STATES[sIdx]
    dp[sIdx][0] = unitCost(units[0], s) + (s !== 0 ? SHIFT_START_PENALTY : 0)
  }

  // Forward pass
  for (let uIdx = 1; uIdx < U; uIdx += 1) {
    const u = units[uIdx]
    for (let curIdx = 0; curIdx < 3; curIdx += 1) {
      const curS = SHIFT_STATES[curIdx]
      const emit = unitCost(u, curS)
      let bestCost = Infinity
      let bestPrev = 0
      for (let prevIdx = 0; prevIdx < 3; prevIdx += 1) {
        const prevS = SHIFT_STATES[prevIdx]
        let trans = 0
        if (u.mustBreak) {
          trans = (prevS !== 0 ? SHIFT_STOP_PENALTY : 0) + (curS !== 0 ? SHIFT_START_PENALTY : 0)
        } else if (prevS !== curS) {
          trans = (prevS !== 0 ? SHIFT_STOP_PENALTY : 0) + (curS !== 0 ? SHIFT_START_PENALTY : 0)
          if (u.tiedFromPrev) trans += TIE_BREAK_PENALTY
        }
        const total = dp[prevIdx][uIdx - 1] + trans
        if (total < bestCost) {
          bestCost = total
          bestPrev = prevIdx
        }
      }
      dp[curIdx][uIdx] = bestCost + emit
      back[curIdx][uIdx] = bestPrev
    }
  }

  // Final stop cost so round-trip is always SHIFT_START_PENALTY + SHIFT_STOP_PENALTY
  let bestFinalIdx = 0
  let bestFinalCost = Infinity
  for (let sIdx = 0; sIdx < 3; sIdx += 1) {
    const s = SHIFT_STATES[sIdx]
    const total = dp[sIdx][U - 1] + (s !== 0 ? SHIFT_STOP_PENALTY : 0)
    if (total < bestFinalCost) {
      bestFinalCost = total
      bestFinalIdx = sIdx
    }
  }

  // Backtrack
  const shifts = new Array<OctaveShift>(U)
  let stateIdx = bestFinalIdx
  for (let uIdx = U - 1; uIdx >= 0; uIdx -= 1) {
    shifts[uIdx] = SHIFT_STATES[stateIdx]
    stateIdx = back[stateIdx][uIdx]
  }

  // Map back to per-measure plans
  for (let uIdx = 0; uIdx < U; uIdx += 1) {
    const s = shifts[uIdx]
    if (s === 0) continue
    const u = units[uIdx]
    const isContinuedFromPrev = uIdx > 0 && !u.mustBreak && shifts[uIdx - 1] === s
    const continuesToNext = uIdx < U - 1 && !units[uIdx + 1].mustBreak && shifts[uIdx + 1] === s
    const plan = measureShifts[u.measureIdx]

    if (!isContinuedFromPrev) {
      if (u.kind === 'measure') {
        plan.measureOpenShift = s
      } else {
        plan.eventOpenShift.set(u.eventStartUnit, s)
      }
    }
    if (!continuesToNext) {
      if (u.kind === 'measure') {
        plan.measureCloseShift = true
      } else {
        plan.eventCloseShift.add(u.eventStartUnit)
      }
    }
  }

  return measureShifts
}

export function planStaffClefsAndOctaveShifts(
  measures: readonly PlannerMeasureInfo[],
  voices: readonly (readonly PlannerVoiceEvent[])[],
  homeClef: StaffClef,
  spellPitchFn: SpellPitchFn,
): StaffClefOctavePlan {
  const stats = collectMeasureStats(measures, voices)
  const measureClefs = planMeasureClefs(measures, stats, homeClef, spellPitchFn)
  const measureShifts = planMeasureOctaveShifts(measures, voices, stats, measureClefs, spellPitchFn)
  return { measureClefs, measureShifts }
}
