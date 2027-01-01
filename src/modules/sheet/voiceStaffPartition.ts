import type { SheetGraceNote, SheetNoteEvent, SheetSourceModel, SheetVoiceEvent, SheetVoicePlan } from './sheetTypes'

type BeatGridMode = 'duplet' | 'triplet' | 'sextuplet' | 'thirtySecond'

const DUPLET_GRID = [0, 0.25, 0.5, 0.75, 1] as const
const TRIPLET_GRID = [0, 1 / 3, 2 / 3, 1] as const
const SEXTUPLET_GRID = [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1] as const
const THIRTY_SECOND_GRID = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1] as const
const ODD_THIRTY_SECOND_SLOTS = [0.125, 0.375, 0.625, 0.875] as const

function nearestGridDistance(frac: number, grid: readonly number[]): number {
  let min = Infinity
  for (const g of grid) {
    const d = Math.abs(frac - g)
    if (d < min) min = d
  }
  return min
}

function subdivisionsForMode(mode: BeatGridMode): number {
  if (mode === 'thirtySecond') return 8
  if (mode === 'sextuplet') return 6
  if (mode === 'triplet') return 3
  return 4
}

function classifyBeatGrids(clusters: readonly RawCluster[], ppq: number): Map<number, BeatGridMode> {
  const safePpq = Math.max(1, ppq)
  const interiorByBeat = new Map<number, number[]>()
  const allByBeat = new Map<number, number[]>()

  for (const cluster of clusters) {
    const rawStart = Math.max(0, cluster.startTick)
    const beatIdx = Math.floor(rawStart / safePpq)
    const frac = (rawStart - beatIdx * safePpq) / safePpq
    const allList = allByBeat.get(beatIdx)
    if (allList) allList.push(frac)
    else allByBeat.set(beatIdx, [frac])

    if (frac >= 0.08 && frac <= 0.92) {
      const list = interiorByBeat.get(beatIdx)
      if (list) list.push(frac)
      else interiorByBeat.set(beatIdx, [frac])
    }
  }

  const modes = new Map<number, BeatGridMode>()
  for (const [beatIdx, beatFracsRaw] of allByBeat) {
    const beatFracs = [...beatFracsRaw].sort((a, b) => a - b)
    const interior = interiorByBeat.get(beatIdx) ?? []
    let dupletErr = 0
    let tripletErr = 0
    let sextupletErr = 0
    let thirtySecondErr = 0
    let hasTripletInterior = false
    let hasSextupletInterior = false

    for (const f of interior) {
      dupletErr += nearestGridDistance(f, DUPLET_GRID)
      tripletErr += nearestGridDistance(f, TRIPLET_GRID)
      sextupletErr += nearestGridDistance(f, SEXTUPLET_GRID)
      thirtySecondErr += nearestGridDistance(f, THIRTY_SECOND_GRID)
      if (Math.min(Math.abs(f - 1 / 3), Math.abs(f - 2 / 3)) <= 0.06) {
        hasTripletInterior = true
      }
      if (Math.min(Math.abs(f - 1 / 6), Math.abs(f - 5 / 6)) <= 0.03) {
        hasSextupletInterior = true
      }
    }

    let dupletCollisions = 0
    for (let i = 1; i < beatFracs.length; i += 1) {
      const prev = beatFracs[i - 1]
      const cur = beatFracs[i]
      if (cur - prev <= 0.01) continue
      if (Math.round(prev * 4) === Math.round(cur * 4) && Math.round(prev * 8) !== Math.round(cur * 8)) {
        dupletCollisions += 1
      }
    }

    let odd32Count = 0
    let tightOdd32Count = 0
    for (const f of beatFracs) {
      const d = nearestGridDistance(f, ODD_THIRTY_SECOND_SLOTS)
      if (d <= 0.04) odd32Count += 1
      if (d <= 0.025) tightOdd32Count += 1
    }

    if (
      interior.length >= 3 &&
      hasSextupletInterior &&
      sextupletErr < dupletErr * 0.45 &&
      sextupletErr < tripletErr * 0.45 &&
      sextupletErr < thirtySecondErr * 0.65
    ) {
      modes.set(beatIdx, 'sextuplet')
    } else if (
      interior.length > 0 &&
      hasTripletInterior &&
      dupletCollisions === 0 &&
      tripletErr < dupletErr * 0.65 &&
      (tripletErr / interior.length) <= 0.06 &&
      tripletErr <= thirtySecondErr * 0.75
    ) {
      modes.set(beatIdx, 'triplet')
    } else if (
      (dupletCollisions >= 1 && (interior.length === 0 || thirtySecondErr <= sextupletErr * 1.1)) ||
      (
        interior.length > 0 &&
        odd32Count >= 1 &&
        thirtySecondErr < dupletErr * 0.5 &&
        (thirtySecondErr / interior.length) <= 0.035 &&
        (beatFracs.length >= 3 || tightOdd32Count >= 1)
      )
    ) {
      modes.set(beatIdx, 'thirtySecond')
    } else {
      modes.set(beatIdx, 'duplet')
    }
  }

  return modes
}

function quantizeTickAdaptive(tick: number, beatModes: Map<number, BeatGridMode>, ppq: number): number {
  const safePpq = Math.max(1, ppq)
  const clamped = Math.max(0, tick)
  const beatIdx = Math.floor(clamped / safePpq)
  const mode = beatModes.get(beatIdx) ?? 'duplet'
  const subdiv = subdivisionsForMode(mode)
  const step = safePpq / subdiv
  const slot = Math.round((clamped - beatIdx * safePpq) / step)
  return Math.max(0, Math.round(beatIdx * safePpq + slot * step))
}

function averagePitch(notes: SheetNoteEvent[]) {
  if (!notes.length) return 60
  return notes.reduce((sum, note) => sum + note.pitch, 0) / notes.length
}

const LEFT_NAME_RE = /left|\blh\b|bass/i
const RIGHT_NAME_RE = /right|\brh\b|treble|melody/i

function minPitch(notes: SheetNoteEvent[]) {
  let min = Infinity
  for (const note of notes) {
    if (note.pitch < min) min = note.pitch
  }
  return Number.isFinite(min) ? min : 60
}

function setTrackStaff(notes: SheetNoteEvent[], staff: 1 | 2) {
  for (const note of notes) note.staff = staff
}

function assignStaffs(model: SheetSourceModel) {
  const playableTracks = model.tracks.filter(track => track.notes.length > 0 && !track.isChordTrack)
  const noteTracks = playableTracks.length ? playableTracks : model.tracks.filter(track => track.notes.length > 0)
  if (noteTracks.length === 0) return
  if (noteTracks.length === 1) {
    for (const note of noteTracks[0].notes) note.staff = note.pitch < 60 ? 2 : 1
    return
  }

  const sorted = [...noteTracks].sort(
    (a, b) => averagePitch(b.notes) - averagePitch(a.notes) || a.index - b.index,
  )

  if (sorted.length === 2) {
    const [first, second] = sorted
    const firstLeft = LEFT_NAME_RE.test(first.name)
    const secondLeft = LEFT_NAME_RE.test(second.name)
    if (firstLeft !== secondLeft) {
      setTrackStaff(first.notes, firstLeft ? 2 : 1)
      setTrackStaff(second.notes, secondLeft ? 2 : 1)
      return
    }
    const firstRight = RIGHT_NAME_RE.test(first.name)
    const secondRight = RIGHT_NAME_RE.test(second.name)
    if (firstRight !== secondRight) {
      setTrackStaff(first.notes, firstRight ? 1 : 2)
      setTrackStaff(second.notes, secondRight ? 1 : 2)
      return
    }
    setTrackStaff(first.notes, 1)
    setTrackStaff(second.notes, 2)
    return
  }

  const highestAvg = averagePitch(sorted[0].notes)
  const lastIndex = sorted.length - 1
  sorted.forEach((track, index) => {
    const isLeft = LEFT_NAME_RE.test(track.name)
    const isRight = RIGHT_NAME_RE.test(track.name)
    if (isLeft && !isRight) {
      setTrackStaff(track.notes, 2)
      return
    }
    if (isRight && !isLeft) {
      setTrackStaff(track.notes, 1)
      return
    }
    const avg = averagePitch(track.notes)
    let staff: 1 | 2
    if (index === 0) {
      staff = 1
    } else if (index === lastIndex) {
      staff = avg < 66 || highestAvg - avg >= 8 || minPitch(track.notes) < 60 ? 2 : 1
    } else {
      staff = avg < 60 ? 2 : 1
    }
    setTrackStaff(track.notes, staff)
  })
}

interface PedalInterval {
  startTick: number
  endTick: number
}

interface RawCluster {
  notes: SheetNoteEvent[]
  startTick: number
  endTick: number
  minPitch: number
  maxPitch: number
  rawFirstStart: number
  rawLastStart: number
  arpeggiate?: 'up' | 'down'
  graceNotes?: SheetGraceNote[]
}

function buildPedalIntervals(model: SheetSourceModel): PedalInterval[] {
  const events: Array<{ tick: number; value: number }> = []
  for (const track of model.tracks) {
    for (const control of track.controls) {
      if (control.controller === 64) {
        events.push({ tick: control.tick, value: control.value })
      }
    }
  }
  if (!events.length) return []
  events.sort((a, b) => a.tick - b.tick || a.value - b.value)

  const intervals: PedalInterval[] = []
  let downAt: number | null = null
  for (const ev of events) {
    if (ev.value >= 64) {
      if (downAt == null) downAt = ev.tick
    } else if (downAt != null) {
      intervals.push({ startTick: downAt, endTick: ev.tick })
      downAt = null
    }
  }
  if (downAt != null) {
    intervals.push({ startTick: downAt, endTick: Infinity })
  }
  return intervals
}

function isPedalDownAt(tick: number, intervals: readonly PedalInterval[]): boolean {
  for (const iv of intervals) {
    if (tick >= iv.startTick && tick <= iv.endTick) return true
    if (iv.startTick > tick) break
  }
  return false
}

function clusterSimultaneousNotes(notes: SheetNoteEvent[], ppq: number): RawCluster[] {
  const onsetTolerance = Math.max(1, Math.round(Math.max(1, ppq) / 96))
  const sorted = [...notes].sort((a, b) => a.startTick - b.startTick || b.endTick - a.endTick || a.pitch - b.pitch)
  const groups: SheetNoteEvent[][] = []

  for (const note of sorted) {
    const last = groups[groups.length - 1]
    const lastStart = last?.[0]?.startTick
    if (last && lastStart != null && Math.abs(note.startTick - lastStart) <= onsetTolerance) {
      last.push(note)
    } else {
      groups.push([note])
    }
  }

  return groups.map(group => {
    let minPitch = Infinity
    let maxPitch = -Infinity
    let endTick = -Infinity
    for (const n of group) {
      if (n.pitch < minPitch) minPitch = n.pitch
      if (n.pitch > maxPitch) maxPitch = n.pitch
      if (n.endTick > endTick) endTick = n.endTick
    }
    const rawFirstStart = group[0].startTick
    const rawLastStart = group[group.length - 1].startTick
    return {
      notes: group,
      startTick: rawFirstStart,
      endTick,
      minPitch,
      maxPitch,
      rawFirstStart,
      rawLastStart,
    }
  })
}

function pickArpeggioAnchorTick(firstStart: number, lastStart: number, ppq: number): number {
  const safePpq = Math.max(1, ppq)
  const beatDist = (t: number) => {
    const mod = ((t % safePpq) + safePpq) % safePpq
    return Math.min(mod, safePpq - mod)
  }
  if (beatDist(lastStart) < beatDist(firstStart) && beatDist(lastStart) <= Math.round(safePpq / 16)) {
    return lastStart
  }
  return firstStart
}

function isValidArpeggioChain(
  sub: readonly RawCluster[],
  direction: 'up' | 'down',
  ppq: number,
  pedalIntervals: readonly PedalInterval[],
): boolean {
  const safePpq = Math.max(1, ppq)
  const maxFastStep = Math.round(safePpq / 8)
  const maxSlowStep = Math.round(safePpq * 0.21)
  const maxTwoNoteStep = Math.round(safePpq * 0.16)
  const minOverlapTick = Math.max(1, Math.round(safePpq / 24))
  const strongOverlapTick = Math.round(safePpq / 3)

  const len = sub.length
  if (len < 2) return false
  const firstStart = sub[0].startTick
  const lastStart = sub[len - 1].startTick
  const totalSpan = lastStart - firstStart

  let maxStep = 0
  let hasWidePitchGaps = true
  for (let k = 1; k < len; k += 1) {
    const step = sub[k].startTick - sub[k - 1].startTick
    if (step > maxStep) maxStep = step
    const pitchGap = direction === 'up'
      ? sub[k].minPitch - sub[k - 1].maxPitch
      : sub[k - 1].minPitch - sub[k].maxPitch
    if (pitchGap < 3) hasWidePitchGaps = false
  }

  let chordEnd = -Infinity
  for (const c of sub) {
    if (c.endTick > chordEnd) chordEnd = c.endTick
  }
  const chordBody = chordEnd - firstStart
  const postRollBody = chordEnd - lastStart

  if (len === 2) {
    if (maxStep > maxTwoNoteStep || chordBody < maxStep * 2.5) return false
  } else if (maxStep > maxSlowStep) {
    return false
  }
  if (maxStep > maxFastStep && chordBody < Math.round(safePpq * 0.75)) {
    return false
  }
  if (chordBody < totalSpan * 1.4 || postRollBody <= minOverlapTick) {
    return false
  }

  const minRatio = (len === 2 || maxStep > maxFastStep) ? 0.65 : 0.50
  const allowPedalFallback = len >= 3 && maxStep <= maxFastStep && hasWidePitchGaps && pedalIntervals.length > 0

  for (let k = 0; k < len; k += 1) {
    const nextStart = sub[k + 1]?.startTick ?? lastStart
    for (const n of sub[k].notes) {
      const overlap = n.endTick - lastStart
      const directOk = overlap > minOverlapTick && (overlap >= postRollBody * minRatio || overlap >= strongOverlapTick)
      if (directOk) continue
      const pedalOk = allowPedalFallback && isPedalDownAt(n.endTick, pedalIntervals) && n.endTick >= nextStart
      if (!pedalOk) return false
    }
  }

  return true
}

function collapseArpeggioClusters(
  clusters: RawCluster[],
  ppq: number,
  pedalIntervals: readonly PedalInterval[],
): RawCluster[] {
  const safePpq = Math.max(1, ppq)
  const onsetTolerance = Math.max(1, Math.round(safePpq / 96))
  const maxSlowStep = Math.round(safePpq * 0.21)
  const maxTotalSpan = Math.round(safePpq * 0.65)

  const result: RawCluster[] = []
  let i = 0

  while (i < clusters.length) {
    if (i + 1 >= clusters.length) {
      result.push(clusters[i])
      break
    }

    const firstStep = clusters[i + 1].startTick - clusters[i].startTick
    if (firstStep <= onsetTolerance || firstStep > maxSlowStep) {
      result.push(clusters[i])
      i += 1
      continue
    }

    let direction: 'up' | 'down' | null = null
    if (clusters[i + 1].minPitch > clusters[i].maxPitch) {
      direction = 'up'
    } else if (clusters[i + 1].maxPitch < clusters[i].minPitch) {
      direction = 'down'
    }
    if (!direction) {
      result.push(clusters[i])
      i += 1
      continue
    }

    const chain: RawCluster[] = [clusters[i], clusters[i + 1]]
    for (let j = i + 2; j < clusters.length; j += 1) {
      const prev = chain[chain.length - 1]
      const next = clusters[j]
      const step = next.startTick - prev.startTick
      if (step <= onsetTolerance || step > maxSlowStep) break
      if (next.startTick - clusters[i].startTick > maxTotalSpan) break
      const pitchOk = direction === 'up'
        ? next.minPitch > prev.maxPitch
        : next.maxPitch < prev.minPitch
      if (!pitchOk) break
      chain.push(next)
    }

    let collapsed = false
    for (let len = chain.length; len >= 2; len -= 1) {
      const sub = chain.slice(0, len)
      if (!isValidArpeggioChain(sub, direction, safePpq, pedalIntervals)) continue
      const allNotes = sub.flatMap(c => c.notes)
      let minPitch = Infinity
      let maxPitch = -Infinity
      let chordEnd = -Infinity
      for (const n of allNotes) {
        if (n.pitch < minPitch) minPitch = n.pitch
        if (n.pitch > maxPitch) maxPitch = n.pitch
        if (n.endTick > chordEnd) chordEnd = n.endTick
      }
      const firstStart = sub[0].startTick
      const lastStart = sub[len - 1].startTick
      result.push({
        notes: allNotes,
        startTick: pickArpeggioAnchorTick(firstStart, lastStart, safePpq),
        endTick: chordEnd,
        minPitch,
        maxPitch,
        rawFirstStart: firstStart,
        rawLastStart: lastStart,
        arpeggiate: direction,
      })
      i += len
      collapsed = true
      break
    }

    if (!collapsed) {
      result.push(clusters[i])
      i += 1
    }
  }

  return result
}

function extractGraceNotes(clusters: RawCluster[], ppq: number): RawCluster[] {
  const safePpq = Math.max(1, ppq)
  const maxGraceDuration = Math.max(1, Math.round(safePpq * 0.105))
  const maxGapToNext = Math.max(1, Math.round(safePpq / 24))
  const maxOverlapIntoNext = Math.max(1, Math.round(safePpq / 16))
  const maxConsecutiveGrace = 2
  const minTargetBaseDuration = Math.round(safePpq / 3)
  const beatRestoreTolerance = Math.round(safePpq / 16)

  const beatDist = (t: number) => {
    const mod = ((t % safePpq) + safePpq) % safePpq
    return Math.min(mod, safePpq - mod)
  }

  const isGraceCandidate = (c: RawCluster) =>
    c.notes.length === 1 && !c.arpeggiate && (c.endTick - c.startTick) <= maxGraceDuration

  const connectsTightly = (cur: RawCluster, next: RawCluster) =>
    (next.startTick - cur.endTick) <= maxGapToNext && (cur.endTick - next.startTick) <= maxOverlapIntoNext

  const result: RawCluster[] = []
  let i = 0

  while (i < clusters.length) {
    if (!isGraceCandidate(clusters[i])) {
      result.push(clusters[i])
      i += 1
      continue
    }

    let j = i
    while (j < clusters.length - 1 && isGraceCandidate(clusters[j]) && connectsTightly(clusters[j], clusters[j + 1])) {
      j += 1
    }

    const count = j - i
    const target = clusters[j]
    const totalGraceSpan = target ? Math.max(0, target.startTick - clusters[i].startTick) : 0
    const targetDuration = target ? (target.endTick - target.startTick) : 0

    const firstGraceFrac = ((clusters[i].startTick % safePpq) + safePpq) % safePpq / safePpq
    const looksLikeWritten32nd =
      (count === 2 && totalGraceSpan >= safePpq * 0.22) ||
      (count === 1 && totalGraceSpan >= safePpq * 0.11 && nearestGridDistance(firstGraceFrac, ODD_THIRTY_SECOND_SLOTS) <= 0.02)

    if (count > maxConsecutiveGrace || looksLikeWritten32nd) {
      // Preserve 3+ note rapid melodic runs / scales and rhythmic 32nd-note subdivisions intact
      for (let k = i; k < j; k += 1) result.push(clusters[k])
      i = j
      continue
    }

    if (
      count >= 1 &&
      target &&
      !isGraceCandidate(target) &&
      targetDuration >= Math.max(minTargetBaseDuration, totalGraceSpan * 2) &&
      (clusters[j - 1].minPitch !== target.minPitch || target.notes.length > 1)
    ) {
      const graceSlice = clusters.slice(i, j)
      const graceNotes: SheetGraceNote[] = graceSlice.map(g => ({
        pitch: g.notes[0].pitch,
        slash: count === 1,
      }))
      const firstGraceStart = graceSlice[0].startTick
      const updatedTarget: RawCluster = {
        ...target,
        graceNotes,
      }
      if (beatDist(firstGraceStart) < beatDist(target.startTick) && beatDist(firstGraceStart) <= beatRestoreTolerance) {
        updatedTarget.startTick = firstGraceStart
        updatedTarget.rawFirstStart = firstGraceStart
      }
      result.push(updatedTarget)
      i = j + 1
      continue
    }

    if (count > 0) {
      for (let k = i; k < j; k += 1) result.push(clusters[k])
      i = j
    } else {
      result.push(clusters[i])
      i += 1
    }
  }

  return result
}

function alignCrossStaffArpeggios(rhClusters: RawCluster[], lhClusters: RawCluster[], ppq: number): void {
  const safePpq = Math.max(1, ppq)
  const maxSlowStep = Math.round(safePpq * 0.21)
  const maxCrossSpan = Math.round(safePpq * 0.75)
  const minOverlapTick = Math.max(1, Math.round(safePpq / 24))
  const matchedRh = new Set<RawCluster>()
  const matchedLh = new Set<RawCluster>()

  // Upward continuation: LH -> RH
  for (const lh of lhClusters) {
    if (matchedLh.has(lh)) continue
    if (!(lh.arpeggiate === 'up' || lh.notes.length >= 2)) continue
    for (const rh of rhClusters) {
      if (matchedRh.has(rh)) continue
      if (
        rh.rawFirstStart > lh.rawLastStart &&
        rh.rawFirstStart - lh.rawLastStart <= maxSlowStep &&
        rh.rawLastStart - lh.rawFirstStart <= maxCrossSpan &&
        rh.minPitch > lh.maxPitch &&
        Math.min(lh.endTick, rh.endTick) > rh.rawLastStart + minOverlapTick
      ) {
        rh.startTick = lh.startTick
        lh.arpeggiate = 'up'
        if (rh.notes.length >= 2) rh.arpeggiate = 'up'
        matchedLh.add(lh)
        matchedRh.add(rh)
        break
      }
    }
  }

  // Downward continuation: RH -> LH
  for (const rh of rhClusters) {
    if (matchedRh.has(rh)) continue
    if (!(rh.arpeggiate === 'down' || rh.notes.length >= 2)) continue
    for (const lh of lhClusters) {
      if (matchedLh.has(lh)) continue
      if (
        lh.rawFirstStart > rh.rawLastStart &&
        lh.rawFirstStart - rh.rawLastStart <= maxSlowStep &&
        lh.rawLastStart - rh.rawFirstStart <= maxCrossSpan &&
        lh.maxPitch < rh.minPitch &&
        Math.min(rh.endTick, lh.endTick) > lh.rawLastStart + minOverlapTick
      ) {
        lh.startTick = rh.startTick
        rh.arpeggiate = 'down'
        if (lh.notes.length >= 2) lh.arpeggiate = 'down'
        matchedRh.add(rh)
        matchedLh.add(lh)
        break
      }
    }
  }
}

function computeMedian(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function arePitchSetsEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function quantizeClustersToVoiceEvents(
  clusters: RawCluster[],
  ppq: number,
  pedalIntervals: readonly PedalInterval[],
): SheetVoiceEvent[] {
  const safePpq = Math.max(1, ppq)
  const ordered = [...clusters].sort((a, b) => a.startTick - b.startTick || b.endTick - a.endTick || a.minPitch - b.minPitch)
  const beatModes = classifyBeatGrids(ordered, safePpq)
  const starts = ordered.map(cluster => quantizeTickAdaptive(cluster.startTick, beatModes, safePpq))

  const velocities = ordered.map(cluster => Math.max(...cluster.notes.map(note => note.velocity)))
  const rawDurs = ordered.map(cluster => Math.max(1, cluster.endTick - cluster.startTick))
  const pitchSets = ordered.map(cluster => [...new Set(cluster.notes.map(note => note.pitch))].sort((a, b) => a - b))

  // Compute staff baseline gate ratio (excluding pedaled releases and long rests)
  const gateSamples: number[] = []
  for (let i = 0; i < ordered.length - 1; i += 1) {
    const ioi = ordered[i + 1].startTick - ordered[i].startTick
    if (ioi <= 0 || ioi > safePpq * 2) continue
    if (isPedalDownAt(ordered[i].endTick, pedalIntervals)) continue
    const ratio = Math.max(0.05, Math.min(1.5, rawDurs[i] / ioi))
    gateSamples.push(ratio)
  }
  const baselineGate = gateSamples.length >= 8 ? (computeMedian(gateSamples) ?? 0.92) : 0.92

  const minVel = velocities.length ? Math.min(...velocities) : 0
  const maxVel = velocities.length ? Math.max(...velocities) : 0
  const hasVelocitySpread = maxVel - minVel >= 16

  const events: SheetVoiceEvent[] = ordered.map((cluster, index) => {
    const startTick = starts[index]
    const startBeat = Math.floor(startTick / safePpq)
    const localGrid = Math.max(1, Math.round(safePpq / subdivisionsForMode(beatModes.get(startBeat) ?? 'duplet')))
    const rawEnd = cluster.endTick
    const rawDur = rawDurs[index]
    let endTick = Math.max(startTick + localGrid, quantizeTickAdaptive(rawEnd, beatModes, safePpq))
    const nextStart = starts[index + 1]
    if (nextStart != null && nextStart > startTick) {
      const rawGap = nextStart - rawEnd
      if (rawGap > 0 && rawGap < localGrid) endTick = nextStart
      else endTick = Math.min(endTick, nextStart)
    }
    if (endTick <= startTick) endTick = startTick + localGrid

    const pitches = pitchSets[index]
    const isPedaled = isPedalDownAt(rawEnd, pedalIntervals)
    const quantDur = endTick - startTick
    const ioi = index + 1 < ordered.length ? ordered[index + 1].startTick - ordered[index].startTick : null
    const qIoi = nextStart != null && nextStart > startTick ? nextStart - startTick : null

    // Staccato detection from raw unquantized duration
    let staccato = false
    if (!cluster.arpeggiate && !isPedaled && baselineGate >= 0.72) {
      const caseA =
        quantDur <= safePpq * 1.05 &&
        rawDur <= safePpq * 0.48 &&
        rawDur / quantDur <= 0.60 &&
        rawDur / quantDur <= baselineGate - 0.25

      let caseB = false
      let extendToNext = false
      if (ioi != null && ioi > 0 && qIoi != null && qIoi <= safePpq * 1.05 && qIoi >= safePpq * 0.25) {
        const ioiRatio = rawDur / ioi
        if (rawDur <= safePpq * 0.52 && ioiRatio <= 0.55 && ioiRatio <= baselineGate - 0.30) {
          const isCrispShort = ioiRatio < baselineGate * 0.42
          const isDistinctHalfValue = ioiRatio <= 0.52 && Math.abs((rawDur / (ioi * 0.5)) - baselineGate) > 0.045
          if (isCrispShort || isDistinctHalfValue) {
            caseB = true
            extendToNext = isCrispShort
          }
        }
      }

      if (caseA || caseB) {
        staccato = true
        if (
          extendToNext &&
          nextStart != null &&
          qIoi != null &&
          (qIoi === safePpq || qIoi === Math.round(safePpq / 2) || qIoi === Math.round(safePpq / 4))
        ) {
          endTick = nextStart
        }
      }
    }

    // Accent detection from local velocity peak (with plateau guard)
    let accent = false
    if (hasVelocitySpread) {
      const cur = velocities[index]
      const winStart = Math.max(0, index - 6)
      const winEnd = Math.min(ordered.length, index + 7)
      const neighbors: number[] = []
      for (let j = winStart; j < winEnd; j += 1) {
        if (j !== index) neighbors.push(velocities[j])
      }
      const localMedian = computeMedian(neighbors)
      if (localMedian != null && cur >= 70 && cur - localMedian >= Math.max(14, Math.round(localMedian * 0.18))) {
        const prevStart = Math.max(0, index - 4)
        const prevWindowLen = index - prevStart
        let prevDropCount = 0
        for (let j = prevStart; j < index; j += 1) {
          if (velocities[j] <= cur - 8) prevDropCount += 1
        }
        const nextEnd = Math.min(ordered.length, index + 5)
        const nextWindowLen = nextEnd - (index + 1)
        let nextDropCount = 0
        for (let j = index + 1; j < nextEnd; j += 1) {
          if (velocities[j] <= cur - 8) nextDropCount += 1
        }
        const hasAdjacentDrop =
          (index > 0 && cur - velocities[index - 1] >= 8) ||
          (index + 1 < ordered.length && cur - velocities[index + 1] >= 8)

        if (
          (prevWindowLen === 0 || prevDropCount >= Math.min(2, prevWindowLen)) &&
          (nextWindowLen === 0 || nextDropCount >= Math.min(2, nextWindowLen)) &&
          hasAdjacentDrop
        ) {
          accent = true
        }
      }
    }

    return {
      startTick,
      endTick,
      channel: cluster.notes[0].channel,
      velocity: velocities[index],
      pitches,
      sourceTrackIndexes: [...new Set(cluster.notes.map(note => note.sourceTrackIndex))],
      arpeggiate: pitches.length >= 2 ? cluster.arpeggiate : undefined,
      ...(cluster.graceNotes?.length ? { graceNotes: cluster.graceNotes } : {}),
      ...(staccato ? { staccato: true } : {}),
      ...(accent ? { accent: true } : {}),
    }
  })

  // Second pass: detect legato connections (needs next cluster's staccato state)
  const overlapEps = Math.max(2, Math.round(safePpq / 96))
  for (let i = 0; i < ordered.length - 1; i += 1) {
    if (events[i].staccato || events[i + 1].staccato) continue
    const rawIoi = ordered[i + 1].startTick - ordered[i].startTick
    if (rawIoi <= 0 || rawIoi > safePpq * 2) continue
    const overlap = ordered[i].endTick - ordered[i + 1].startTick
    if (overlap > safePpq * 0.55) continue
    if (Math.abs(ordered[i + 1].maxPitch - ordered[i].maxPitch) > 14) continue
    if (arePitchSetsEqual(pitchSets[i], pitchSets[i + 1])) continue

    const isGenuineOverlap = overlap > overlapEps
    const isFullGateSwitch = gateSamples.length >= 8 && baselineGate < 0.965 && ordered[i].endTick >= ordered[i + 1].startTick - overlapEps
    if (isGenuineOverlap || isFullGateSwitch) {
      events[i].legatoToNext = true
    }
  }

  return events
}

function partitionVoices(events: SheetVoiceEvent[]) {
  const voices: Array<{ availableAt: number; events: SheetVoiceEvent[] }> = []
  for (const event of events) {
    let selected = voices.find(voice => voice.availableAt <= event.startTick)
    if (!selected) {
      selected = { availableAt: 0, events: [] }
      voices.push(selected)
    }
    selected.events.push(event)
    selected.availableAt = event.endTick
  }
  return voices.map(voice => voice.events)
}

export function createVoicePlans(model: SheetSourceModel): SheetVoicePlan[] {
  assignStaffs(model)
  const plans: SheetVoicePlan[] = []
  const playableTracks = model.tracks.filter(track => track.notes.length > 0 && !track.isChordTrack)
  const sourceTracks = playableTracks.length ? playableTracks : model.tracks.filter(track => track.notes.length > 0)
  const allNotes = sourceTracks.flatMap(track => track.notes)
  const pedalIntervals = buildPedalIntervals(model)

  const staffNotesByStaff = new Map<number, SheetNoteEvent[]>()
  const staffClustersByStaff = new Map<number, RawCluster[]>()
  for (const staff of [1, 2]) {
    const staffNotes = allNotes.filter(note => note.staff === staff)
    if (!staffNotes.length) continue
    staffNotesByStaff.set(staff, staffNotes)
    const raw = clusterSimultaneousNotes(staffNotes, model.ppq)
    const rolled = collapseArpeggioClusters(raw, model.ppq, pedalIntervals)
    staffClustersByStaff.set(staff, extractGraceNotes(rolled, model.ppq))
  }

  const rhClusters = staffClustersByStaff.get(1)
  const lhClusters = staffClustersByStaff.get(2)
  if (rhClusters && lhClusters) {
    alignCrossStaffArpeggios(rhClusters, lhClusters, model.ppq)
  }

  const trackByIndex = new Map(model.tracks.map(track => [track.index, track]))

  for (const staff of [1, 2]) {
    const staffNotes = staffNotesByStaff.get(staff)
    const clusters = staffClustersByStaff.get(staff)
    if (!staffNotes?.length || !clusters?.length) continue
    const events = quantizeClustersToVoiceEvents(clusters, model.ppq, pedalIntervals)
    const voices = partitionVoices(events)
    const trackIndexes = [...new Set(staffNotes.map(note => note.sourceTrackIndex))]
    const firstTrack = trackByIndex.get(trackIndexes[0]) ?? model.tracks[0]

    voices.forEach((voiceEvents, index) => {
      plans.push({
        id: index + 1,
        staff,
        clef: staff === 1 ? 'treble' : 'bass',
        name: `${staff === 1 ? 'RH' : 'LH'} Voice ${index + 1}`,
        channel: firstTrack?.channel ?? 0,
        program: firstTrack?.instrument.program ?? 0,
        events: voiceEvents,
        controls: trackIndexes.flatMap(trackIndex => trackByIndex.get(trackIndex)?.controls ?? []),
        programs: trackIndexes.flatMap(trackIndex => trackByIndex.get(trackIndex)?.programs ?? []),
        pitchBends: trackIndexes.flatMap(trackIndex => trackByIndex.get(trackIndex)?.pitchBends ?? []),
      })
    })
  }

  return plans
}
