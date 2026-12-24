export type TempoVisualKind = 'metronome' | 'rit' | 'accel' | 'a-tempo'

export interface TempoVisualMark {
  kind: TempoVisualKind
  displayBpm?: number
}

export interface QuantizedTempoDirection {
  unit: number
  bpm: number
  visual?: TempoVisualMark
}

export interface TempoMeasureWindow {
  startUnit: number
  endUnit: number
  durationUnits: number
}

interface TempoPoint {
  unit: number
  bpm: number
}

function normalizeTempoPoints(rawTempos: ReadonlyArray<TempoPoint>): TempoPoint[] {
  const valid = rawTempos
    .filter(t => Number.isFinite(t.unit) && Number.isFinite(t.bpm) && t.bpm > 0)
    .map(t => ({ unit: Math.max(0, Math.round(t.unit)), bpm: t.bpm }))
    .sort((a, b) => a.unit - b.unit)

  if (!valid.length) return [{ unit: 0, bpm: 120 }]

  // Deduplicate identical unit timestamps (keep last value at the same unit)
  const deduped: TempoPoint[] = []
  for (const pt of valid) {
    const prev = deduped[deduped.length - 1]
    if (prev && prev.unit === pt.unit) {
      prev.bpm = pt.bpm
    } else {
      deduped.push({ ...pt })
    }
  }

  if (deduped[0].unit > 0) {
    deduped.unshift({ unit: 0, bpm: deduped[0].bpm })
  }

  // Coalesce ultra-dense micro-jitter points (< 16th note apart and < 0.5 BPM change)
  const compact: TempoPoint[] = [deduped[0]]
  for (let i = 1; i < deduped.length; i += 1) {
    const pt = deduped[i]
    const prev = compact[compact.length - 1]
    if (pt.unit - prev.unit < 6 && Math.abs(pt.bpm - prev.bpm) < 0.5) {
      prev.bpm = pt.bpm
      continue
    }
    compact.push(pt)
  }

  return compact
}

function isNearBpm(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(3, b * 0.04)
}

export function quantizeTempoTimeline(
  rawTempos: ReadonlyArray<{ unit: number; bpm: number }>,
  measures: ReadonlyArray<TempoMeasureWindow>,
  maxEndUnit: number,
): QuantizedTempoDirection[] {
  const events = normalizeTempoPoints(rawTempos)
  const result: QuantizedTempoDirection[] = events.map(ev => ({ unit: ev.unit, bpm: ev.bpm }))
  const fallbackMeasureLen = measures[0]?.durationUnits ?? 96
  const endHorizon = Math.max(
    maxEndUnit,
    measures[measures.length - 1]?.endUnit ?? 0,
    events[events.length - 1]?.unit ?? 0,
  )

  const measureLenAt = (unit: number): number => {
    for (let m = 0; m < measures.length; m += 1) {
      const win = measures[m]
      if (unit >= win.startUnit && unit < win.endUnit) return win.durationUnits
    }
    return fallbackMeasureLen
  }

  const steadySpanAfter = (idx: number): number => {
    const ref = events[idx].bpm
    let k = idx + 1
    while (k < events.length && isNearBpm(events[k].bpm, ref)) {
      k += 1
    }
    const until = k < events.length ? events[k].unit : endHorizon
    return Math.max(0, until - events[idx].unit)
  }

  // Always emit initial metronome mark at unit 0
  result[0].visual = {
    kind: 'metronome',
    displayBpm: Math.round(events[0].bpm),
  }

  let baseSteadyBpm = events[0].bpm
  let lastDisplayedBpm = events[0].bpm
  let inRamp: null | 'rit' | 'accel' = null
  let lastVisualUnit = 0
  let lastVisualKind: TempoVisualKind = 'metronome'

  for (let i = 1; i < events.length; i += 1) {
    const cur = events[i]
    const prev = events[i - 1]
    const localBar = measureLenAt(cur.unit)

    // A. Detect gradual ramp (rit. or accel.) starting at i
    const startRef = prev.bpm
    const firstDelta = cur.bpm - startRef
    if (Math.abs(firstDelta) >= 0.5) {
      const dir = firstDelta < 0 ? -1 : 1
      let rampEnd = i
      let peakBpm = cur.bpm

      for (let j = i + 1; j < events.length; j += 1) {
        const stepPrev = events[j - 1]
        const stepCur = events[j]
        const maxGap = measureLenAt(stepPrev.unit) * 1.5
        if (stepCur.unit - stepPrev.unit > maxGap) break

        const stepDelta = stepCur.bpm - stepPrev.bpm
        const counterTolerance = Math.max(0.5, stepPrev.bpm * 0.015)

        // Stop if direction reverses significantly
        if (dir < 0 && stepDelta > counterTolerance) break
        if (dir > 0 && stepDelta < -counterTolerance) break

        // Stop if it snaps back toward the pre-ramp steady tempo during an opposite move
        if (inRamp === null && Math.abs(stepCur.bpm - baseSteadyBpm) < Math.abs(peakBpm - baseSteadyBpm) * 0.5) {
          break
        }

        // Track monotonic extreme
        if ((dir < 0 && stepCur.bpm < peakBpm) || (dir > 0 && stepCur.bpm > peakBpm)) {
          peakBpm = stepCur.bpm
        }
        rampEnd = j
      }

      const stepCount = rampEnd - i + 1
      const rampMoveSpan = events[rampEnd].unit - cur.unit
      const endBpm = events[rampEnd].bpm
      const pctChange = (endBpm - startRef) / Math.max(1, startRef)
      const absChange = endBpm - startRef

      const isRit = dir < 0 && stepCount >= 2 && rampMoveSpan >= 12 && (pctChange <= -0.08 || -absChange >= 7)
      const isAccel = dir > 0 && stepCount >= 2 && rampMoveSpan >= 12 && (pctChange >= 0.08 || absChange >= 7)

      if (isRit || isAccel) {
        const kind: 'rit' | 'accel' = isRit ? 'rit' : 'accel'
        if (inRamp !== kind && cur.unit - lastVisualUnit >= 24) {
          result[i].visual = { kind }
          lastVisualUnit = cur.unit
          lastVisualKind = kind
        }
        inRamp = kind
        i = rampEnd
        continue
      }
    }

    // B. Return to previous steady tempo (a tempo) when exiting a ramp
    if (inRamp !== null && isNearBpm(cur.bpm, baseSteadyBpm) && steadySpanAfter(i) >= localBar * 0.5) {
      if (cur.unit - lastVisualUnit >= 24 && lastVisualKind !== 'a-tempo') {
        result[i].visual = { kind: 'a-tempo' }
        lastVisualUnit = cur.unit
        lastVisualKind = 'a-tempo'
      }
      inRamp = null
      lastDisplayedBpm = baseSteadyBpm
      continue
    }

    // C. Genuine new steady section tempo (metronome)
    const refBpm = inRamp !== null ? baseSteadyBpm : lastDisplayedBpm
    const minDelta = Math.max(5, refBpm * 0.06)
    const minGap = lastVisualKind === 'rit' || lastVisualKind === 'accel' ? 24 : localBar
    if (
      Math.abs(cur.bpm - refBpm) >= minDelta &&
      steadySpanAfter(i) >= localBar * 1.5 &&
      cur.unit - lastVisualUnit >= minGap
    ) {
      result[i].visual = {
        kind: 'metronome',
        displayBpm: Math.round(cur.bpm),
      }
      baseSteadyBpm = cur.bpm
      lastDisplayedBpm = cur.bpm
      inRamp = null
      lastVisualUnit = cur.unit
      lastVisualKind = 'metronome'
    }

    // D. Everything else stays silent (<sound tempo="..."/> only)
  }

  return result
}
