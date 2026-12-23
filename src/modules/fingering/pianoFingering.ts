import type {
  FingeringAssignment,
  FingeringHandSummary,
  FingeringInputNote,
  FingeringOptions,
  FingeringResult,
  FingerNumber,
  HandSizeInfo,
  HandSizePreset,
  OverflowVoiceMode,
} from './fingeringTypes'

const IS_BLACK: readonly boolean[] = [false, true, false, true, false, false, true, false, true, false, true, false]
const WHITE_INDEX_IN_OCTAVE: Record<number, number> = { 0: 0, 2: 1, 4: 2, 5: 3, 7: 4, 9: 5, 11: 6 }
const WHITE_KEY_PITCH = 2.4
const FINGER_REST_X = [-4.4, -2.6, -0.4, 1.8, 4.0] as const
const MAX_PLAYABLE_HAND_SPAN = 14
const DEFAULT_CHORD_TOLERANCE_US = 38_000
const TRILL_FAST_GAP = 0.36
const HAND_SIZE_FACTORS: Record<HandSizePreset, number> = {
  XXS: 0.78,
  XS: 0.86,
  S: 0.97,
  M: 1.09,
  L: 1.14,
  XL: 1.18,
  XXL: 1.22,
}

interface TimedNote {
  id: string
  midi: number
  originalHand: 'left' | 'right'
  tSec: number
  dSec: number
  manualFinger: FingerNumber | 0
}

interface GroupedNote extends TimedNote {
  duplicates: TimedNote[]
}

interface EventNote {
  midi: number
  finger: number
  dBeats: number
  sourceNote: TimedNote
  duplicates: TimedNote[]
  manualFinger: FingerNumber | 0
}

interface HandEvent {
  t: number
  d: number
  hand: 'left' | 'right'
  notes: EventNote[]
  trill?: boolean
  extraKeepNotes?: GroupedNote[]
  cost?: number
}

interface TrillStroke {
  event: HandEvent
  note: EventNote
  other?: EventNote
}

interface TrillPlan {
  fingers: Map<EventNote, number>
  strokes: TrillStroke[]
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function isFingerNumber(value: unknown): value is FingerNumber {
  return Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 5
}

function normalizeManualFinger(note: FingeringInputNote): FingerNumber | 0 {
  if (note.fingerSource !== 'manual') return 0
  return isFingerNumber(note.finger) ? note.finger : 0
}

function whiteKeyX(midi: number): number {
  const octave = Math.floor(midi / 12)
  const pc = ((midi % 12) + 12) % 12
  const whiteIdx = WHITE_INDEX_IN_OCTAVE[pc] ?? 0
  return (octave * 7 + whiteIdx) * WHITE_KEY_PITCH
}

export function keyX(midi: number): number {
  const clamped = clamp(Math.round(midi), 21, 108)
  const pc = ((clamped % 12) + 12) % 12
  if (!IS_BLACK[pc]) return whiteKeyX(clamped)
  const leftX = whiteKeyX(clamped - 1)
  const rightX = whiteKeyX(clamped + 1)
  let offset = 0
  if (pc === 1) offset = -0.14
  else if (pc === 3) offset = 0.14
  else if (pc === 6) offset = -0.16
  else if (pc === 10) offset = 0.16
  return (leftX + rightX) / 2 + offset
}

export function handSizeInfo(size: HandSizePreset): HandSizeInfo {
  const factor = HAND_SIZE_FACTORS[size]
  return { size, factor, relaxedThumbPinkySpanCm: Number((16 * factor).toFixed(1)) }
}

export function normalizeHandSize(size?: string): HandSizePreset {
  return HAND_SIZE_FACTORS[size as HandSizePreset] ? (size as HandSizePreset) : 'M'
}

function extractOverflow(
  notes: TimedNote[],
  side: 'left' | 'right',
  chordToleranceSec: number,
): { kept: TimedNote[]; overflow: TimedNote[] } {
  const sorted = notes.slice().sort((a, b) => a.tSec - b.tSec || a.midi - b.midi)
  const kept: TimedNote[] = []
  const overflow: TimedNote[] = []
  let i = 0
  while (i < sorted.length) {
    let j = i + 1
    while (j < sorted.length && Math.abs(sorted[j].tSec - sorted[i].tSec) < chordToleranceSec) j++
    const slice = sorted.slice(i, j)
    if (slice.length === 1) {
      kept.push(slice[0])
    } else if (side === 'right') {
      let topMidi = -Infinity
      for (const n of slice) if (n.midi > topMidi) topMidi = n.midi
      for (const n of slice) (topMidi - n.midi <= MAX_PLAYABLE_HAND_SPAN ? kept : overflow).push(n)
    } else {
      let bottomMidi = Infinity
      for (const n of slice) if (n.midi < bottomMidi) bottomMidi = n.midi
      for (const n of slice) (n.midi - bottomMidi <= MAX_PLAYABLE_HAND_SPAN ? kept : overflow).push(n)
    }
    i = j
  }
  return { kept, overflow }
}

function canHandAccept(targetNotes: readonly TimedNote[], candidate: TimedNote, chordToleranceSec: number): boolean {
  let minM = candidate.midi
  let maxM = candidate.midi
  const midis = new Set<number>([candidate.midi])
  for (const n of targetNotes) {
    if (n.tSec > candidate.tSec + chordToleranceSec) continue
    if (n.tSec + n.dSec <= candidate.tSec + 0.02) continue
    if (n.midi < minM) minM = n.midi
    if (n.midi > maxM) maxM = n.midi
    midis.add(n.midi)
  }
  return (maxM - minM) <= MAX_PLAYABLE_HAND_SPAN && midis.size <= 5
}

const isClose = (a: HandEvent, b: HandEvent) => b.t - a.t <= TRILL_FAST_GAP

function readTrillRun(events: HandEvent[], start: number, a: number, b: number): TrillStroke[] {
  const run: TrillStroke[] = []
  for (let i = start; i < events.length; i++) {
    const event = events[i]
    if (event.notes.length > 2 || (i > start && !isClose(events[i - 1], event))) break
    const pitch = (i - start) % 2 ? b : a
    const note = event.notes.find(n => n.midi === pitch)
    if (!note) break
    const other = event.notes.find(n => n !== note)
    // A simultaneous strike on both trill pitches is a chord, not alternation.
    if (other && other.midi >= Math.min(a, b) && other.midi <= Math.max(a, b)) break
    run.push({ event, note, other })
  }
  return run
}

function octaveLead(events: HandEvent[], start: number, a: number, b: number): HandEvent | undefined {
  const prev = events[start - 1]
  if (!prev || prev.notes.length !== 1 || !isClose(prev, events[start])) return undefined
  const pitch = prev.notes[0].midi
  const gap = Math.abs(a - pitch)
  if (gap >= 9 && gap <= 12 && Math.abs(b - pitch) <= 14) return prev
  return undefined
}

function isTurn(events: HandEvent[], start: number): boolean {
  if (start < 0 || start + 2 >= events.length) return false
  const [a, b, c] = events.slice(start, start + 3)
  if ([a, b, c].some(e => e.notes.length !== 1) || !isClose(a, b) || !isClose(b, c)) return false
  const x = a.notes[0].midi
  const y = b.notes[0].midi
  return x === c.notes[0].midi && Math.abs(x - y) >= 1 && Math.abs(x - y) <= 2
}

function solveTrill(
  run: TrillStroke[],
  lead: HandEvent | undefined,
  dir: number,
  handSize: number,
  previous?: HandEvent,
): TrillPlan | undefined {
  const a = run[0].note.midi
  const b = run[1].note.midi
  const inner = dir * a < dir * b ? a : b
  const outer = inner === a ? b : a
  const fingers = new Map<EventNote, number>()
  const minPair = run.map(() => 1)
  const maxPair = run.map(() => 4)

  function reserve(note: EventNote, index: number, event: HandEvent) {
    const thumb = (inner - note.midi) * dir > 0
    const near = thumb ? inner : outer
    const span = Math.abs(keyX(note.midi) - keyX(near)) / handSize
    // An octave from the thumb needs the ring finger on the near note
    // and the little finger free for the neighbouring higher note.
    const bound = span >= 10.8 ? 4 : span >= 7 ? 3 : 2
    fingers.set(note, thumb ? 1 : 5)
    const until = event.t + (note.dBeats ?? event.d)
    for (let j = Math.max(0, index - 3); j < run.length; j++) {
      if (j > index + 2 && run[j].event.t >= until - 0.02) break
      if (thumb) minPair[j] = Math.max(minPair[j], bound)
      else maxPair[j] = Math.min(maxPair[j], 5 - bound)
    }
  }

  if (lead) reserve(lead.notes[0], lead.t > run[0].event.t ? run.length - 1 : 0, lead)
  run.forEach(({ event, other }, i) => {
    if (other) reserve(other, i, event)
  })

  const back: Int8Array[] = []
  let costs = [Infinity, 0, 0, 0, 0]
  for (let i = 0; i < run.length; i++) {
    const next = Array<number>(5).fill(Infinity)
    const links = new Int8Array(5)
    const up = run[i].note.midi === outer
    const gap = i ? run[i].event.t - run[i - 1].event.t : 0.14
    const changeCost = Math.min(6, 0.50 / Math.max(0.08, gap))
    for (let pair = minPair[i]; pair <= maxPair[i]; pair++) {
      // Prefer 2–3 when free. Avoid prolonged 4–5 until the accompaniment needs it.
      const effort = [0, 0.42, 0, 0.28, 0.72][pair]
      for (let prev = 1; prev <= 4; prev++) {
        const shift = pair - prev
        if (Math.abs(shift) > 1 || (up ? shift < 0 : shift > 0)) continue
        const collision = i === 0 && previous?.notes.some(n =>
          n.finger === pair + Number(up) && n.midi !== run[0].note.midi)
        const cost = costs[prev] + effort + (shift ? changeCost : 0) + (collision ? 12 : 0)
        if (cost < next[pair]) {
          next[pair] = cost
          links[pair] = prev
        }
      }
    }
    costs = next
    back.push(links)
  }

  const best = Math.min(...costs)
  if (!Number.isFinite(best)) return undefined
  let pair = costs.indexOf(best)
  for (let i = run.length - 1; i >= 0; i--) {
    fingers.set(run[i].note, pair + Number(run[i].note.midi === outer))
    pair = back[i][pair]
  }

  const first = run[0]
  if (first.other && previous && !lead) {
    const finger = fingers.get(first.other)!
    const alternate = finger === 1 ? 2 : 4
    const melody = fingers.get(first.note)!
    if (
      previous.notes.some(n => n.finger === finger && n.midi !== first.other!.midi)
      && Math.abs(keyX(first.other.midi) - keyX(first.note.midi)) <= 4.5 * handSize
      && (finger === 1 ? alternate < melody : alternate > melody)
      && !run.some(s =>
        s.event.t < first.event.t + (first.other!.dBeats ?? first.event.d) - 0.02
        && fingers.get(s.note) === alternate,
      )
    ) {
      fingers.set(first.other, alternate)
    }
  }
  return { fingers, strokes: run }
}

function planTrills(
  events: HandEvent[],
  dir: number,
  handSize: number,
  rolled: ReadonlyMap<number, { first: number; last: number }>,
): Set<number> {
  const fixed = new Set<number>()
  for (let i = 0; i + 2 < events.length; i++) {
    if (events[i].notes.length > 2 || events[i + 1].notes.length > 2) continue
    let best: TrillStroke[] = []
    for (const a of events[i].notes) {
      for (const b of events[i + 1].notes) {
        const gap = Math.abs(a.midi - b.midi)
        if (gap < 1 || gap > 2) continue
        const run = readTrillRun(events, i, a.midi, b.midi)
        if (run.length > best.length) best = run
      }
    }
    if (best.length < 3) continue
    const lead = octaveLead(events, i, best[0].note.midi, best[1].note.midi)
    const end = i + best.length - 1
    const tail = events[end + 1]
    const nextOctave = tail?.notes.length === 1 && isClose(events[end], tail)
      && Math.abs(tail.notes[0].midi - best[best.length - 1].note.midi) === 12
    const repeated = best.length === 3 && isTurn(events, i) && [-4, -3, 3, 4].some(delta =>
      isTurn(events, i + delta) && isClose(events[Math.min(i, i + delta) + 2], events[Math.max(i, i + delta)]))
    const shared = lead && fixed.has(i - 1) && lead.notes[0].finger ===
      ((best[0].note.midi - lead.notes[0].midi) * dir > 0 ? 1 : 5)
    const anchored = lead && (!fixed.has(i - 1) || shared) ? lead : undefined
    if (
      best.length < 6
      && !(anchored && anchored.t + anchored.d > events[i].t + 0.08)
      && !(repeated && (anchored || nextOctave))
    ) continue
    const start = anchored && !shared ? i - 1 : i
    // Never split a rolled chord between the ornament and the normal solver.
    const last = repeated && nextOctave && !anchored && !isTurn(events, end + 1) ? end + 1 : end
    if ((rolled.get(start)?.first ?? start) < start || (rolled.get(last)?.last ?? last) > last) {
      i = end
      continue
    }
    const previous = events[i - 1]
    const entry = previous && isClose(previous, events[i]) && (fixed.has(i - 1) || previous.notes.length > 1)
      ? previous
      : undefined
    const plan = solveTrill(best, anchored ?? (last > end ? tail : undefined), dir, handSize, entry)
    if (!plan) {
      i = end
      continue
    }
    // A closing note can also start the next octave jump. Substitute the
    // thumb on the return instead of leaping an octave with the ring finger.
    if (
      anchored && repeated && isTurn(events, i + 3) && nextOctave
      && (tail.notes[0].midi - best[2].note.midi) * dir === 12
      && anchored.t + anchored.d <= events[end].t + 0.02
      && !rolled.has(end)
    ) {
      plan.fingers.set(best[2].note, 1)
    }
    // Overlapping rolled notes must retain a complete, ordered hand shape.
    let valid = true
    for (let j = start; j <= last; j++) {
      const range = rolled.get(j)
      if (!range) continue
      const notes = events.slice(j, range.last + 1).flatMap(e => e.notes).sort((a, b) => dir * (a.midi - b.midi))
      if (notes.some((n, k) => k > 0 && plan.fingers.get(n)! <= plan.fingers.get(notes[k - 1])!)) valid = false
      j = range.last
    }
    if (!valid) {
      i = end
      continue
    }
    for (const [note, finger] of plan.fingers) note.finger = finger
    for (let j = start; j <= last; j++) fixed.add(j)
    for (const { event } of plan.strokes) event.trill = true
    if (
      best.length >= 6 && nextOctave && !rolled.has(end + 1)
      && (tail.notes[0].midi - best[best.length - 1].note.midi) * dir === -12
      && best[best.length - 1].note.finger >= 4
    ) {
      tail.notes[0].finger = 1
      fixed.add(end + 1)
    }
    i = last
  }
  return fixed
}

function optimizeFingering(
  events: HandEvent[],
  restX: readonly number[],
  handSize: number,
  isFixed?: (eventIndex: number) => boolean,
  unavailable?: (eventIndex: number, finger: number) => boolean,
): void {
  const n = events.length
  if (n === 0) return
  if (n === 1) {
    events[0].cost = 0
    return
  }

  const makeAnchors = (allowUnavailable: boolean): Array<Array<number | null> | null> =>
    events.map((event, eventIndex) => {
      if (event.notes.length !== 1 || isFixed?.(eventIndex)) {
        if (event.notes.length === 1) {
          const note = event.notes[0]
          return Array.from({ length: 5 }, (_, i) => i + 1 === note.finger
            ? keyX(note.midi) - restX[i] * handSize
            : null)
        }
        let sum = 0
        let count = 0
        for (const note of event.notes) {
          const fingerOffset = restX[note.finger - 1]
          if (fingerOffset === undefined) continue
          sum += keyX(note.midi) - fingerOffset * handSize
          count++
        }
        return count ? Array<number | null>(5).fill(sum / count) : null
      }

      const midi = event.notes[0].midi
      return Array.from({ length: 5 }, (_, finger) => {
        if (!allowUnavailable && unavailable?.(eventIndex, finger + 1)) return null
        const fingerOffset = restX[finger]
        return fingerOffset === undefined ? null : keyX(midi) - fingerOffset * handSize
      })
    })

  const anchors = makeAnchors(false)
  const fallbackAnchors = makeAnchors(true)

  const infinity = Number.POSITIVE_INFINITY
  let previousCosts = Array<number>(5).fill(0)
  const backPointers: Int8Array[] = []
  const stepCosts: Float64Array[] = []

  for (let eventIndex = 0; eventIndex < n; eventIndex++) {
    const currentCosts = Array<number>(5).fill(infinity)
    const pointers = new Int8Array(5).fill(-1)
    const currentStepCosts = new Float64Array(5)
    const currentAnchors = anchors[eventIndex]
    const previousAnchors = eventIndex > 0 ? anchors[eventIndex - 1] : null

    const runTransition = (
      currA: Array<number | null> | null,
      prevA: Array<number | null> | null,
      allowSameFinger: boolean,
      penalty: number,
    ) => {
      if (!currA || (eventIndex > 0 && !prevA)) return
      const samePitch = eventIndex > 0
        && events[eventIndex].notes.length === 1
        && events[eventIndex - 1].notes.length === 1
        && events[eventIndex].notes[0].midi === events[eventIndex - 1].notes[0].midi

      for (let finger = 0; finger < 5; finger++) {
        const currentX = currA[finger]
        if (currentX === null) continue
        if (eventIndex === 0) {
          currentCosts[finger] = penalty
          currentStepCosts[finger] = penalty
          continue
        }

        for (let previousFinger = 0; previousFinger < 5; previousFinger++) {
          const previousX = prevA![previousFinger]
          if (previousCosts[previousFinger] === infinity || previousX === null) continue
          if (
            !allowSameFinger
            && !samePitch
            && previousFinger === finger
            && !(isFixed?.(eventIndex) && isFixed?.(eventIndex - 1))
          ) continue

          const delta = Math.abs(currentX - previousX) + 0.22 * Math.abs(finger - previousFinger) + penalty
          const cost = previousCosts[previousFinger] + delta
          if (cost < currentCosts[finger]) {
            currentCosts[finger] = cost
            currentStepCosts[finger] = delta
            pointers[finger] = previousFinger
          }
        }
      }
    }

    runTransition(currentAnchors, previousAnchors, false, 0)

    // Safety fallback ONLY when all 5 states are unreachable so the DP never aborts the whole song.
    if (eventIndex > 0 && currentCosts.every(c => c === infinity)) {
      const effectivePrev = previousAnchors?.some(v => v !== null) ? previousAnchors : fallbackAnchors[eventIndex - 1]
      runTransition(currentAnchors, effectivePrev, true, 1000)
    }
    if (currentCosts.every(c => c === infinity)) {
      const effectivePrev = eventIndex > 0
        ? (previousAnchors?.some(v => v !== null) ? previousAnchors : fallbackAnchors[eventIndex - 1])
        : null
      runTransition(fallbackAnchors[eventIndex], effectivePrev, true, 2000)
    }

    backPointers.push(pointers)
    stepCosts.push(currentStepCosts)
    previousCosts = currentCosts
  }

  let finger = -1
  let bestCost = infinity
  for (let f = 0; f < 5; f++) {
    if (previousCosts[f] < bestCost) {
      bestCost = previousCosts[f]
      finger = f
    }
  }
  if (finger < 0 || !Number.isFinite(bestCost)) return

  const choices = Array<number>(n).fill(-1)
  const chosenStepCosts = Array<number>(n).fill(0)
  for (let eventIndex = n - 1; eventIndex >= 0; eventIndex--) {
    choices[eventIndex] = finger
    chosenStepCosts[eventIndex] = stepCosts[eventIndex][finger]
    if (eventIndex > 0) {
      const previousFinger = backPointers[eventIndex][finger]
      if (previousFinger < 0) return
      finger = previousFinger
    }
  }

  for (let eventIndex = 0; eventIndex < n; eventIndex++) {
    events[eventIndex].cost = chosenStepCosts[eventIndex]
    if (events[eventIndex].notes.length === 1 && !isFixed?.(eventIndex) && choices[eventIndex] >= 0) {
      events[eventIndex].notes[0].finger = choices[eventIndex] + 1
    }
  }
}

function buildHandEvents(
  notes: TimedNote[],
  side: 'left' | 'right',
  handSize: number,
  overflowVoiceMode: OverflowVoiceMode,
  chordToleranceSec: number,
  secToBeat: (sec: number) => number,
  preservedManual: TimedNote[],
): HandEvent[] {
  if (!notes.length) return []
  notes.sort((a, b) => a.tSec - b.tSec || a.midi - b.midi)

  const groups: Array<{ tSec: number; notes: GroupedNote[] }> = []
  for (const note of notes) {
    const last = groups[groups.length - 1]
    if (last && Math.abs(note.tSec - last.tSec) < chordToleranceSec) {
      const existing = last.notes.find(item => item.midi === note.midi)
      if (existing) {
        existing.duplicates.push(note)
        if (!existing.manualFinger && note.manualFinger) existing.manualFinger = note.manualFinger
      } else {
        last.notes.push({ ...note, duplicates: [] })
      }
    } else {
      groups.push({ tSec: note.tSec, notes: [{ ...note, duplicates: [] }] })
    }
  }

  const events: HandEvent[] = []
  let prevMidi = side === 'right' ? 64 : 52
  let prevFinger = side === 'right' ? 2 : 3

  const preserveIfManual = (note: GroupedNote) => {
    if (note.manualFinger) preservedManual.push(note)
    for (const dup of note.duplicates) {
      if (dup.manualFinger) preservedManual.push(dup)
    }
  }

  for (const group of groups) {
    let playableNotes = group.notes
    let extraKeepNotes: GroupedNote[] | undefined

    if (playableNotes.length > 1) {
      if (overflowVoiceMode === 'keep') {
        if (playableNotes.length > 5) {
          extraKeepNotes = playableNotes.slice(5)
          playableNotes = playableNotes.slice(0, 5)
        }
      } else if (side === 'right') {
        let topMidi = -Infinity
        for (const n of playableNotes) if (n.midi > topMidi) topMidi = n.midi
        const kept = playableNotes
          .filter(n => topMidi - n.midi <= MAX_PLAYABLE_HAND_SPAN)
          .sort((a, b) => b.midi - a.midi)
        const keptSet = new Set(kept.slice(0, 5))
        for (const n of playableNotes) {
          if (!keptSet.has(n)) preserveIfManual(n)
        }
        playableNotes = kept.slice(0, 5)
      } else {
        let bottomMidi = Infinity
        for (const n of playableNotes) if (n.midi < bottomMidi) bottomMidi = n.midi
        const kept = playableNotes
          .filter(n => n.midi - bottomMidi <= MAX_PLAYABLE_HAND_SPAN)
          .sort((a, b) => a.midi - b.midi)
        const keptSet = new Set(kept.slice(0, 5))
        for (const n of playableNotes) {
          if (!keptSet.has(n)) preserveIfManual(n)
        }
        playableNotes = kept.slice(0, 5)
      }
    }

    const chord = playableNotes.slice().sort((a, b) => (side === 'right' ? a.midi - b.midi : b.midi - a.midi))
    const maxDurSec = Math.max(...chord.map(note => note.dSec))
    let assigned: EventNote[] = []

    if (chord.length === 1) {
      const midi = chord[0].midi
      const diff = (midi - prevMidi) * (side === 'right' ? 1 : -1)
      let finger = prevFinger
      if (diff > 0) {
        if (diff <= 2) finger = prevFinger + 1
        else if (diff <= 5) finger = prevFinger + 2
        else if (diff <= 8) finger = prevFinger + 3
        else finger = 5
        if (finger > 5) finger = 1
      } else if (diff < 0) {
        const delta = -diff
        if (delta <= 2) finger = prevFinger - 1
        else if (delta <= 5) finger = prevFinger - 2
        else if (delta <= 8) finger = prevFinger - 3
        else finger = 1
        if (finger < 1) finger = delta <= 3 ? 3 : 4
      }
      finger = clamp(finger, 1, 5)
      assigned = [{
        midi,
        finger,
        dBeats: Math.max(0.14, chord[0].dSec * 2),
        sourceNote: chord[0],
        duplicates: chord[0].duplicates,
        manualFinger: chord[0].manualFinger,
      }]
      prevMidi = midi
      prevFinger = finger
    } else {
      const low = chord[0].midi
      const high = chord[chord.length - 1].midi
      const span = Math.max(1, Math.abs(high - low))
      const used = new Set<number>()
      assigned = chord.map((note, index) => {
        let finger = index === 0
          ? 1
          : index === chord.length - 1
            ? (span >= 7 ? 5 : clamp(1 + Math.round(span / 2.2), 2, 5))
            : clamp(Math.round(1 + (Math.abs(note.midi - low) / span) * 4), 2, 4)
        while (used.has(finger) && finger < 5) finger++
        while (used.has(finger) && finger > 1) finger--
        used.add(finger)
        return {
          midi: note.midi,
          finger,
          dBeats: Math.max(0.14, note.dSec * 2),
          sourceNote: note,
          duplicates: note.duplicates,
          manualFinger: note.manualFinger,
        }
      })
      prevMidi = chord[chord.length - 1].midi
      prevFinger = assigned[assigned.length - 1].finger
    }

    events.push({
      t: Math.max(0, secToBeat(group.tSec)),
      d: Math.max(0.12, maxDurSec * 2),
      hand: side,
      notes: assigned,
      extraKeepNotes,
    })
  }

  // Release earlier lingering notes cleanly when a new event on the same hand moves beyond playable 1-hand span (> 14 semitones)
  if (overflowVoiceMode !== 'keep') {
    for (let j = 1; j < events.length; j++) {
      const ev = events[j]
      let evMin = Infinity
      let evMax = -Infinity
      for (const n of ev.notes) {
        if (n.midi < evMin) evMin = n.midi
        if (n.midi > evMax) evMax = n.midi
      }
      for (let i = j - 1; i >= 0; i--) {
        const prev = events[i]
        if (ev.t - prev.t > 16) break
        if (prev.t + prev.d <= ev.t + 0.04) continue
        let trimmed = false
        for (const n of prev.notes) {
          const nDur = n.dBeats ?? prev.d
          if (prev.t + nDur > ev.t + 0.04) {
            const combinedSpan = Math.max(evMax, n.midi) - Math.min(evMin, n.midi)
            if (combinedSpan > MAX_PLAYABLE_HAND_SPAN) {
              n.dBeats = Math.max(0.14, ev.t - prev.t - 0.02)
              trimmed = true
            }
          }
        }
        if (trimmed) {
          let maxNoteDur = 0.12
          for (const n of prev.notes) {
            const d = n.dBeats ?? prev.d
            if (d > maxNoteDur) maxNoteDur = d
          }
          prev.d = maxNoteDur
        }
      }
    }
  }

  // Detect rolled-chord / held-arpeggio clusters (2-5 overlapping notes across >=2 events held simultaneously
  // within one hand span <= 15 semitones) and lock their ergonomic chord fingering.
  const rolled = new Map<number, { first: number; last: number }>()
  for (let i = 0; i < events.length; i++) {
    if (events[i].notes.length === 0 || events[i].notes.length >= 5) continue
    const clusterNotes: Array<{ evIdx: number; noteIdx: number; midi: number }> = []
    const clusterMidis = new Set<number>()
    let minMidi = Infinity
    let maxMidi = -Infinity
    let minEndBeat = Infinity
    for (let k = 0; k < events[i].notes.length; k++) {
      const n = events[i].notes[k]
      clusterNotes.push({ evIdx: i, noteIdx: k, midi: n.midi })
      clusterMidis.add(n.midi)
      if (n.midi < minMidi) minMidi = n.midi
      if (n.midi > maxMidi) maxMidi = n.midi
      const endB = events[i].t + (n.dBeats ?? events[i].d)
      if (endB < minEndBeat) minEndBeat = endB
    }
    if (maxMidi - minMidi > 15) continue

    let lastEvIdx = i
    for (let j = i + 1; j < events.length && clusterNotes.length < 5; j++) {
      const nextEv = events[j]
      if (nextEv.notes.length === 0 || clusterNotes.length + nextEv.notes.length > 5) break
      if (nextEv.t >= minEndBeat - 0.08) break
      let dup = false
      let nextMin = minMidi
      let nextMax = maxMidi
      let nextEnd = minEndBeat
      for (let k = 0; k < nextEv.notes.length; k++) {
        const m = nextEv.notes[k].midi
        if (clusterMidis.has(m)) {
          dup = true
          break
        }
        if (m < nextMin) nextMin = m
        if (m > nextMax) nextMax = m
        const endB = nextEv.t + (nextEv.notes[k].dBeats ?? nextEv.d)
        if (endB < nextEnd) nextEnd = endB
      }
      if (dup || nextMax - nextMin > 15) break
      for (let k = 0; k < nextEv.notes.length; k++) {
        const m = nextEv.notes[k].midi
        clusterNotes.push({ evIdx: j, noteIdx: k, midi: m })
        clusterMidis.add(m)
      }
      minMidi = nextMin
      maxMidi = nextMax
      minEndBeat = nextEnd
      lastEvIdx = j
    }

    if (lastEvIdx > i && clusterNotes.length >= 2) {
      const range = { first: i, last: lastEvIdx }
      for (let k = i; k <= lastEvIdx; k++) rolled.set(k, range)
      const sorted = clusterNotes.slice().sort((a, b) => (side === 'right' ? a.midi - b.midi : b.midi - a.midi))
      const low = sorted[0].midi
      const high = sorted[sorted.length - 1].midi
      const span = Math.max(1, Math.abs(high - low))
      const used = new Set<number>()
      sorted.forEach((item, idx) => {
        const m = item.midi
        let finger = idx === 0
          ? 1
          : idx === sorted.length - 1
            ? (span >= 7 ? 5 : clamp(1 + Math.round(span / 2.2), 2, 5))
            : clamp(Math.round(1 + (Math.abs(m - low) / span) * 4), 2, 4)
        while (used.has(finger) && finger < 5) finger++
        while (used.has(finger) && finger > 1) finger--
        used.add(finger)
        events[item.evIdx].notes[item.noteIdx].finger = finger
      })
      i = lastEvIdx
    }
  }

  const dir = side === 'right' ? 1 : -1
  const fixed = planTrills(events, dir, handSize, rolled)
  for (const index of rolled.keys()) fixed.add(index)

  // Lock manual fingerings (analog of vpiano-3d-vue's writtenFingers)
  events.forEach((event, index) => {
    if (!event.notes.some(n => n.manualFinger > 0)) return
    const fingers = event.notes.map(n => (n.manualFinger > 0 ? n.manualFinger : n.finger))
    if (new Set(fingers).size !== fingers.length) return
    event.notes.forEach((n, i) => { n.finger = fingers[i] })
    fixed.add(index)
  })

  // The accompanying voice may still be down when the trill resolves.
  const blocked = new Uint8Array(events.length)
  events.forEach((ev, i) => {
    if (!ev.trill || ev.notes.length < 2) return
    for (const note of ev.notes) {
      const until = ev.t + (note.dBeats ?? ev.d) - 0.02
      for (let j = i + 1; j < events.length && events[j].t < until; j++) {
        if (events[j].notes.some(n => n.midi === note.midi)) break
        blocked[j] |= 1 << note.finger
      }
    }
  })

  optimizeFingering(
    events,
    FINGER_REST_X.map(x => dir * x),
    handSize,
    idx => fixed.has(idx),
    (i, finger) => !!(blocked[i] & (1 << finger)),
  )

  return events
}

export function generatePianoFingering(notes: FingeringInputNote[], options: FingeringOptions = {}): FingeringResult {
  const handSizePreset = normalizeHandSize(options.handSize)
  const handSizeFactor = HAND_SIZE_FACTORS[handSizePreset]
  const selectedHand = options.hand ?? 'both'
  const overflowVoiceMode: OverflowVoiceMode = options.overflowVoiceMode ?? 'drop'
  const chordToleranceSec = (options.chordToleranceUs ?? DEFAULT_CHORD_TOLERANCE_US) / 1_000_000

  const windowedNotes = notes.filter(note => {
    if (selectedHand !== 'both' && note.hand !== selectedHand) return false
    if (note.hand !== 'left' && note.hand !== 'right') return false
    if (options.startUs !== undefined && note.end < options.startUs) return false
    if (options.endUs !== undefined && note.start > options.endUs) return false
    return true
  })

  const rightNotes: TimedNote[] = []
  const leftNotes: TimedNote[] = []
  let minSec = Infinity

  for (const note of windowedNotes) {
    const tSec = note.start / 1_000_000
    const dSec = Math.max(0.06, (note.end - note.start) / 1_000_000)
    if (tSec < minSec) minSec = tSec
    const hand = note.hand as 'left' | 'right'
    const timed: TimedNote = {
      id: note.id,
      midi: clamp(Math.round(note.noteId), 21, 108),
      originalHand: hand,
      tSec,
      dSec,
      manualFinger: normalizeManualFinger(note),
    }
    if (hand === 'right') rightNotes.push(timed)
    else leftNotes.push(timed)
  }

  const offsetSec = Number.isFinite(minSec) && minSec > 0.35 ? minSec - 0.25 : 0
  const secToBeat = (sec: number) => (sec - offsetSec) * 2
  const preservedManual: TimedNote[] = []

  if (overflowVoiceMode === 'redistribute' && selectedHand === 'both') {
    const lhSplit = extractOverflow(leftNotes, 'left', chordToleranceSec)
    const rhSplit = extractOverflow(rightNotes, 'right', chordToleranceSec)
    rightNotes.length = 0
    leftNotes.length = 0
    rightNotes.push(...rhSplit.kept)
    leftNotes.push(...lhSplit.kept)

    // Try handing LH upper Voice 2 notes to RH (sorted highest first so closest harmony notes attach first)
    for (const ov of lhSplit.overflow.sort((a, b) => a.tSec - b.tSec || b.midi - a.midi)) {
      if (canHandAccept(rightNotes, ov, chordToleranceSec)) rightNotes.push(ov)
      else if (ov.manualFinger) preservedManual.push(ov)
    }
    // Try handing RH lower Voice 2 notes to LH (sorted lowest first)
    for (const ov of rhSplit.overflow.sort((a, b) => a.tSec - b.tSec || a.midi - b.midi)) {
      if (canHandAccept(leftNotes, ov, chordToleranceSec)) leftNotes.push(ov)
      else if (ov.manualFinger) preservedManual.push(ov)
    }
  }

  const assignments: FingeringAssignment[] = []
  const summaries: FingeringHandSummary[] = []
  const emittedIds = new Set<string>()
  const handNoteCounts: Record<'left' | 'right', number> = { right: rightNotes.length, left: leftNotes.length }
  const handAssignmentsMap: Record<'left' | 'right', FingeringAssignment[]> = { right: [], left: [] }

  const pushAssignment = (assignment: FingeringAssignment) => {
    if (emittedIds.has(assignment.noteId)) return
    emittedIds.add(assignment.noteId)
    assignments.push(assignment)
    handAssignmentsMap[assignment.hand].push(assignment)
  }

  for (const hand of ['right', 'left'] as const) {
    if (selectedHand !== 'both' && selectedHand !== hand) continue
    const handNotes = hand === 'right' ? rightNotes : leftNotes
    if (!handNotes.length) continue

    const events = buildHandEvents(handNotes, hand, handSizeFactor, overflowVoiceMode, chordToleranceSec, secToBeat, preservedManual)
    for (const ev of events) {
      const cost = Number.isFinite(ev.cost) && (ev.cost ?? 0) >= 0 ? (ev.cost ?? 0) : 0
      for (const note of ev.notes) {
        const finger = isFingerNumber(note.finger) ? note.finger : 3
        const emitSingle = (target: TimedNote) => {
          const isManual = target.manualFinger > 0
          pushAssignment({
            noteId: target.id,
            hand,
            finger: isManual ? (target.manualFinger as FingerNumber) : finger,
            source: isManual ? 'manual' : 'auto',
            cost: isManual ? 0 : cost,
          })
        }
        emitSingle(note.sourceNote)
        for (const dup of note.duplicates) emitSingle(dup)
      }

      if (ev.extraKeepNotes?.length) {
        const sortedExtra = ev.extraKeepNotes.slice().sort((a, b) => (hand === 'right' ? a.midi - b.midi : b.midi - a.midi))
        sortedExtra.forEach((extra, idx) => {
          const fallbackFinger = clamp(Math.round(1 + (idx / Math.max(1, sortedExtra.length - 1)) * 4), 1, 5) as FingerNumber
          const emitExtra = (target: TimedNote) => {
            const isManual = target.manualFinger > 0
            pushAssignment({
              noteId: target.id,
              hand,
              finger: isManual ? (target.manualFinger as FingerNumber) : fallbackFinger,
              source: isManual ? 'manual' : 'auto',
              cost: 0,
            })
          }
          emitExtra(extra)
          for (const dup of extra.duplicates) emitExtra(dup)
        })
      }
    }
  }

  for (const manualNote of preservedManual) {
    pushAssignment({
      noteId: manualNote.id,
      hand: manualNote.originalHand,
      finger: manualNote.manualFinger as FingerNumber,
      source: 'manual',
      cost: 0,
    })
  }

  for (const hand of ['right', 'left'] as const) {
    if (selectedHand !== 'both' && selectedHand !== hand) continue
    if (!handNoteCounts[hand]) continue
    const list = handAssignmentsMap[hand]
    const costs = list.map(item => item.cost).filter(cost => Number.isFinite(cost) && cost >= 0)
    summaries.push({
      hand,
      noteCount: handNoteCounts[hand],
      assignmentCount: list.length,
      costMin: costs.length ? Math.min(...costs) : null,
      costMax: costs.length ? Math.max(...costs) : null,
    })
  }

  return { assignments, summaries, handSize: handSizePreset }
}
