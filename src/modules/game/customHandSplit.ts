import type { NoteCustomRole } from './trackProperties'
import { generatePianoFingering, handSizeInfo, keyX } from '../fingering/pianoFingering'
import type { HandSizePreset } from '../fingering/fingeringTypes'

export interface CustomHandSplitInputNote {
  id: string
  noteId: number
  start: number
  end: number
  velocity: number
}

export interface CustomHandSplitControlChange {
  controllerNumber: number
  timeUs: number
  value: number
}

export interface CustomHandSplitOptions {
  handSize?: HandSizePreset
  chordToleranceMs?: number
  maxSpanSemitones?: number
  mode?: 'overflow' | 'balanced' | 'light'
}

export interface CustomHandSplitResult {
  assignments: Record<string, NoteCustomRole>
  counts: { left: number; right: number; background: number }
}

interface InternalNote {
  id: string
  p: number
  a: number
  b: number
  soundEnd: number
  v: number
  x: number
  weight: number
  layer: boolean
  h: 0 | 1 | 2
  f: number
  pg: number
}

const NAMES: readonly NoteCustomRole[] = ['left', 'right', 'background']
const DEFAULT_TOL_MS = 38
const DEFAULT_SPAN = 12
const C4_MIDI = 60
const FINGER_REACH: readonly (readonly number[])[] = [
  [0, 0.72, 0.85, 0.96, 1],
  [0, 0, 0.37, 0.57, 0.77],
  [0, 0, 0, 0.31, 0.53],
  [0, 0, 0, 0, 0.35],
]

function bisectRight(arr: readonly number[], value: number): number {
  let lo = 0
  let hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (arr[mid] <= value) lo = mid + 1
    else hi = mid
  }
  return lo
}

function buildResult(notes: readonly InternalNote[]): CustomHandSplitResult {
  const assignments: Record<string, NoteCustomRole> = {}
  const counts = { left: 0, right: 0, background: 0 }
  for (const n of notes) {
    const role = NAMES[n.h]
    assignments[n.id] = role
    counts[role] += 1
  }
  return { assignments, counts }
}

/**
 * Port of Transkun-PianoGame-Sustain.ipynb `split.py` finger-occupation preprocessing.
 * Caps `fingerEndUs` when a note overlaps a subsequent onset by <= 95ms or while sustain pedal (CC64) is down.
 * Never mutates the original audio note end times.
 */
export function computeFingerEndUs(
  sortedNotes: readonly CustomHandSplitInputNote[],
  controlChanges: readonly CustomHandSplitControlChange[],
  tolUs: number,
): number[] {
  const pedals = controlChanges
    .filter(c => c.controllerNumber === 64)
    .map(c => ({ time: c.timeUs, down: c.value >= 64 }))
    .sort((a, b) => a.time - b.time)
  const pedalTimes = pedals.map(p => p.time)
  const onsets = sortedNotes.map(n => n.start)
  const minGapUs = Math.max(tolUs, 72_000)

  return sortedNotes.map(note => {
    let fingerEnd = note.end
    let k = bisectRight(onsets, note.start + minGapUs)
    while (k < onsets.length && onsets[k] < fingerEnd) {
      const t = onsets[k]
      const j = bisectRight(pedalTimes, t - 8_000) - 1
      if (fingerEnd - t <= 95_000 || (j >= 0 && pedals[j].down)) {
        fingerEnd = t
        break
      }
      k += 1
    }
    return fingerEnd
  })
}

function prepareNotes(
  notes: readonly CustomHandSplitInputNote[],
  controlChanges: readonly CustomHandSplitControlChange[],
  tolUs: number,
): InternalNote[] {
  const sorted = [...notes].sort((a, b) => a.start - b.start || a.noteId - b.noteId)
  const fingerEnds = computeFingerEndUs(sorted, controlChanges, tolUs)
  return sorted.map((n, i) => ({
    id: n.id,
    p: n.noteId,
    a: n.start / 1_000_000,
    b: fingerEnds[i] / 1_000_000,
    soundEnd: n.end / 1_000_000,
    v: n.velocity,
    x: keyX(n.noteId),
    weight: 0,
    layer: false,
    h: 2,
    f: 0,
    pg: 0,
  }))
}

function groupClusters(notes: InternalNote[], tolSec: number): InternalNote[][] {
  const groups: InternalNote[][] = []
  for (const n of notes) {
    if (!groups.length || n.a - groups[groups.length - 1][0].a > tolSec) {
      groups.push([])
    }
    groups[groups.length - 1].push(n)
  }
  return groups
}

function canHoldChord(active: readonly InternalNote[], span: number, width: number): boolean {
  if (!active.length) return true
  if (active.length > 5) return false
  let minP = active[0].p
  let maxP = active[0].p
  let minX = active[0].x
  let maxX = active[0].x
  const seen = new Set<number>()
  for (const n of active) {
    if (seen.has(n.p)) return false
    seen.add(n.p)
    if (n.p < minP) minP = n.p
    if (n.p > maxP) maxP = n.p
    if (n.x < minX) minX = n.x
    if (n.x > maxX) maxX = n.x
  }
  return maxP - minP <= span && maxX - minX <= width
}

function meanX(active: readonly InternalNote[]): number {
  let sum = 0
  for (const n of active) sum += n.x
  return sum / active.length
}

/**
 * Splits notes strictly at C4 (MIDI 60): < C4 -> left, >= C4 -> right.
 * Automatically filters unplayable/overflow or soft inner chord notes to background.
 */
export function splitHandsByC4(
  notes: readonly CustomHandSplitInputNote[],
  controlChanges: readonly CustomHandSplitControlChange[] = [],
  options: CustomHandSplitOptions = {},
): CustomHandSplitResult {
  if (!notes.length) return { assignments: {}, counts: { left: 0, right: 0, background: 0 } }
  const handSize = options.handSize ?? 'M'
  const tolUs = Math.max(10_000, Math.round((options.chordToleranceMs ?? DEFAULT_TOL_MS) * 1000))
  const tolSec = tolUs / 1_000_000
  const span = Math.min(options.maxSpanSemitones ?? DEFAULT_SPAN, 14)
  const width = handSizeInfo(handSize).relaxedThumbPinkySpanCm * 1.07
  const mode = options.mode ?? 'overflow'

  const prepared = prepareNotes(notes, controlChanges, tolUs)
  const groups = groupClusters(prepared, tolSec)
  let live: [InternalNote[], InternalNote[]] = [[], []]

  for (const g of groups) {
    const t = Math.min(...g.map(n => n.a))
    live = [
      live[0].filter(n => n.b > t + 0.00001),
      live[1].filter(n => n.b > t + 0.00001),
    ]

    const byHand: [InternalNote[], InternalNote[]] = [[], []]
    for (const n of g) {
      byHand[n.p < C4_MIDI ? 0 : 1].push(n)
    }

    for (let h = 0; h < 2; h += 1) {
      const handNotes = byHand[h]
      if (!handNotes.length) continue
      handNotes.sort((a, b) => a.p - b.p)
      const peak = Math.max(...handNotes.map(n => n.v))
      for (let i = 0; i < handNotes.length; i += 1) {
        const n = handNotes[i]
        const outer = i === 0 || i === handNotes.length - 1
        n.weight = 4 + n.v / 20 + Math.min(2, (n.b - n.a) * 4) + (outer ? 9 : 0)
        n.layer = !outer && mode !== 'overflow' && handNotes.length >= 3 && (
          n.v < peak * (mode === 'light' ? 0.87 : 0.63) || (mode === 'light' && handNotes.length >= 5 && n.v < peak)
        )
      }

      const prioritized = [...handNotes].sort((a, b) => b.weight - a.weight)
      for (const n of prioritized) {
        if (n.layer || !canHoldChord([...live[h], n], span, width)) {
          n.h = 2
        } else {
          n.h = h as 0 | 1
          live[h].push(n)
        }
      }
    }
  }

  return buildResult(prepared)
}

interface BeamState {
  cost: number
  live: [InternalNote[], InternalNote[]]
  pos: [number, number]
  last: [number, number]
  prev: BeamState | null
  pick: Map<InternalNote, 0 | 1 | 2> | null
}

/**
 * Port of Transkun-PianoGame-Sustain.ipynb `hands.ts`.
 * Beam search for non-crossing hand partitions with reach/velocity/register costs,
 * followed by PianoGame fingering + held-finger feasibility pruning to background.
 */
export function splitHandsSmart(
  notes: readonly CustomHandSplitInputNote[],
  controlChanges: readonly CustomHandSplitControlChange[] = [],
  options: CustomHandSplitOptions = {},
): CustomHandSplitResult {
  if (!notes.length) return { assignments: {}, counts: { left: 0, right: 0, background: 0 } }
  const handSize = options.handSize ?? 'M'
  const tolUs = Math.max(10_000, Math.round((options.chordToleranceMs ?? DEFAULT_TOL_MS) * 1000))
  const tolSec = tolUs / 1_000_000
  const span = Math.min(options.maxSpanSemitones ?? DEFAULT_SPAN, 14)
  const width = handSizeInfo(handSize).relaxedThumbPinkySpanCm * 1.07
  const mode = options.mode ?? 'overflow'

  const prepared = prepareNotes(notes, controlChanges, tolUs)
  const groups = groupClusters(prepared, tolSec)

  let states: BeamState[] = [{
    cost: 0,
    live: [[], []],
    pos: [keyX(48), keyX(69)],
    last: [-1, -1],
    prev: null,
    pick: null,
  }]

  for (const g of groups) {
    g.sort((a, b) => a.p - b.p)
    const t = Math.min(...g.map(n => n.a))
    const peak = Math.max(...g.map(n => n.v))
    const indexByNote = new Map<InternalNote, number>()
    for (let i = 0; i < g.length; i += 1) {
      const n = g[i]
      indexByNote.set(n, i)
      const outer = i === 0 || i === g.length - 1
      n.weight = 4 + n.v / 20 + Math.min(2, (n.b - n.a) * 4) + (outer ? 9 : 0)
      n.layer = !outer && mode !== 'overflow' && g.length >= 3 && (
        n.v < peak * (mode === 'light' ? 0.87 : 0.63) || (mode === 'light' && g.length >= 5 && n.v < peak)
      )
    }
    const ordered = [...g].sort((a, b) => b.weight - a.weight)

    const candidates: BeamState[] = []
    for (const s of states) {
      const locked: [InternalNote[], InternalNote[]] = [
        s.live[0].filter(n => n.b > t + 0.00001),
        s.live[1].filter(n => n.b > t + 0.00001),
      ]

      for (let cut = 0; cut <= g.length; cut += 1) {
        const live: [InternalNote[], InternalNote[]] = [locked[0].slice(), locked[1].slice()]
        const pos: [number, number] = [s.pos[0], s.pos[1]]
        const last: [number, number] = [s.last[0], s.last[1]]
        const pick = new Map<InternalNote, 0 | 1 | 2>()
        let cost = s.cost

        for (const n of ordered) {
          const h: 0 | 1 = (indexByNote.get(n) ?? 0) < cut ? 0 : 1
          const other = h === 0 ? 1 : 0
          const crosses = live[other].some(q => (h === 1 ? q.p >= n.p : q.p <= n.p))
          if (n.layer || crosses || !canHoldChord([...live[h], n], span, width)) {
            pick.set(n, 2)
            cost += n.layer ? 0 : n.weight
          } else {
            live[h].push(n)
            pick.set(n, h)
          }
        }

        for (let h = 0; h < 2; h += 1) {
          const fresh = g.filter(n => pick.get(n) === h)
          if (!fresh.length) continue
          const center = meanX(live[h])
          const dt = Math.max(0.05, t - last[h])
          cost += Math.abs(center - pos[h]) / (3 + dt * 18) + 0.17 * (live[h].length - 1) ** 2
          cost += fresh.reduce((sum, n) => sum + Math.max(0, h === 1 ? 56 - n.p : n.p - 64) * 0.21, 0)
          let minX = live[h][0].x
          let maxX = live[h][0].x
          for (const n of live[h]) {
            if (n.x < minX) minX = n.x
            if (n.x > maxX) maxX = n.x
          }
          cost += 2 * (((maxX - minX) / Math.max(width, 0.001)) ** 4)
          pos[h] = center
          last[h] = t
        }

        candidates.push({ cost, live, pos, last, prev: s, pick })
      }
    }

    candidates.sort((a, b) => a.cost - b.cost)
    const seen = new Set<string>()
    states = []
    for (const c of candidates) {
      const k = `${c.live[0].map(n => n.id).join(',')}/${c.live[1].map(n => n.id).join(',')}|${Math.round(c.pos[0])},${Math.round(c.pos[1])}`
      if (!seen.has(k)) {
        seen.add(k)
        states.push(c)
      }
      if (states.length === 12) break
    }
  }

  for (let s: BeamState | null = states[0]; s && s.pick; s = s.prev) {
    for (const [n, h] of s.pick.entries()) {
      n.h = h
    }
  }

  // Use PianoGame's whole-sequence fingering hints, then verify held-finger feasibility per chord.
  const fingeringInput = prepared
    .filter(n => n.h < 2)
    .map(n => ({
      id: n.id,
      start: Math.round(n.a * 1_000_000),
      end: Math.round(n.b * 1_000_000),
      noteId: n.p,
      hand: NAMES[n.h] as 'left' | 'right',
    }))

  const suggestions = new Map<string, number>()
  if (fingeringInput.length > 0) {
    const rec = generatePianoFingering(fingeringInput, {
      handSize,
      overflowVoiceMode: 'keep',
      chordToleranceUs: tolUs,
    })
    for (const a of rec.assignments) suggestions.set(a.noteId, a.finger)
  }

  interface HeldFinger extends InternalNote { f: number }
  let held: [HeldFinger[], HeldFinger[]] = [[], []]

  for (const g of groups) {
    const t = Math.min(...g.map(n => n.a))
    held = [
      held[0].filter(n => n.b > t + 0.00001),
      held[1].filter(n => n.b > t + 0.00001),
    ]

    for (let h = 0; h < 2; h += 1) {
      const fresh = g.filter(n => n.h === h).sort((a, b) => b.weight - a.weight)
      if (!fresh.length) continue
      let best = Number.POSITIVE_INFINITY
      let choice: number[] = []
      const handSign = h === 1 ? 1 : -1

      const search = (i: number, active: HeldFinger[], score: number, seq: number[]) => {
        if (score >= best) return
        if (i === fresh.length) {
          best = score
          choice = seq
          return
        }
        const n = fresh[i]
        const pref = suggestions.get(n.id)
        for (let f = 1; f <= 5; f += 1) {
          const conflicts = active.some(q => {
            if (f === q.f) return true
            if ((f - q.f) * (n.p - q.p) * handSign <= 0) return true
            const lo = Math.min(f, q.f)
            const hi = Math.max(f, q.f)
            return Math.abs(n.x - q.x) > width * FINGER_REACH[lo - 1][hi - 1]
          })
          if (conflicts) continue
          const penalty = pref ? Math.abs(pref - f) * 0.45 : Math.abs(f - 3) * 0.1
          search(i + 1, [...active, { ...n, f }], score + penalty, [...seq, f])
        }
        search(i + 1, active, score + n.weight, [...seq, 0])
      }

      search(0, held[h], 0, [])
      for (let i = 0; i < fresh.length; i += 1) {
        const n = fresh[i]
        const f = choice[i] ?? 0
        n.pg = suggestions.get(n.id) ?? 0
        n.f = f
        if (!f) {
          n.h = 2
        } else {
          held[h].push({ ...n, f })
        }
      }
    }
  }

  return buildResult(prepared)
}
