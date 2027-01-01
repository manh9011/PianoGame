import { Midi } from '@tonejs/midi'

export interface VerovioTimemapEntry {
  tstamp: number
  on?: string[]
  off?: string[]
  measureOn?: string
}

export interface ActiveTimemapNote {
  id: string
  baseId: string
  onset: number
}

export interface SheetOnsetFrame {
  ms: number
  pitches: number[]
}

export interface SheetTimeAnchor {
  sessionMs: number
  sheetMs: number
}

export interface SheetOnsetNoteInput {
  startMs: number
  pitch: number
}

export function stripRepeatSuffix(id: string): string {
  return id.replace(/-rend\d+$/, '')
}

function toStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0) out.push(item)
  }
  return out.length > 0 ? out : undefined
}

export function normalizeVerovioTimemap(raw: unknown): VerovioTimemapEntry[] {
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!Array.isArray(parsed)) return []

  const indexed: Array<{ entry: VerovioTimemapEntry; order: number }> = []
  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i] as Record<string, unknown> | null | undefined
    if (!item || typeof item !== 'object') continue
    const tstamp = Number(item.tstamp)
    if (!Number.isFinite(tstamp)) continue
    const on = toStringArray(item.on)
    const off = toStringArray(item.off)
    const measureOn = typeof item.measureOn === 'string' && item.measureOn.length > 0 ? item.measureOn : undefined
    if (!on && !off && !measureOn) continue
    const entry: VerovioTimemapEntry = { tstamp }
    if (on) entry.on = on
    if (off) entry.off = off
    if (measureOn) entry.measureOn = measureOn
    indexed.push({ entry, order: i })
  }

  indexed.sort((a, b) => (a.entry.tstamp - b.entry.tstamp) || (a.order - b.order))
  return indexed.map(item => item.entry)
}

export function groupOnsetFrames(
  notes: readonly SheetOnsetNoteInput[],
  chordWindowMs = 35,
): SheetOnsetFrame[] {
  if (!notes.length) return []
  const sorted = notes
    .filter(note => Number.isFinite(note.startMs) && Number.isFinite(note.pitch))
    .slice()
    .sort((a, b) => (a.startMs - b.startMs) || (a.pitch - b.pitch))
  if (!sorted.length) return []

  const frames: SheetOnsetFrame[] = []
  let clusterStart = sorted[0].startMs
  let pitches = [Math.round(sorted[0].pitch)]

  for (let i = 1; i < sorted.length; i += 1) {
    const note = sorted[i]
    const pitch = Math.round(note.pitch)
    if (note.startMs - clusterStart <= chordWindowMs) {
      if (pitches[pitches.length - 1] !== pitch && !pitches.includes(pitch)) {
        pitches.push(pitch)
      }
    } else {
      pitches.sort((a, b) => a - b)
      frames.push({ ms: clusterStart, pitches })
      clusterStart = note.startMs
      pitches = [pitch]
    }
  }

  pitches.sort((a, b) => a - b)
  frames.push({ ms: clusterStart, pitches })
  return frames
}

export function decodeBase64ToBytes(base64: string): Uint8Array | null {
  const cleaned = base64.trim()
  if (!cleaned) return null
  try {
    if (typeof atob === 'function') {
      const binary = atob(cleaned)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      return bytes
    }
    const bufferCtor = (globalThis as { Buffer?: { from: (s: string, enc: string) => Uint8Array } }).Buffer
    if (bufferCtor) return new Uint8Array(bufferCtor.from(cleaned, 'base64'))
  } catch {
    return null
  }
  return null
}

export function extractVerovioMidiOnsets(verovioMidiBase64: unknown, chordWindowMs = 35): SheetOnsetFrame[] {
  if (typeof verovioMidiBase64 !== 'string' || !verovioMidiBase64.trim()) return []
  const bytes = decodeBase64ToBytes(verovioMidiBase64)
  if (!bytes || bytes.length < 14) return []
  try {
    const midi = new Midi(bytes)
    const notes: SheetOnsetNoteInput[] = []
    for (const track of midi.tracks) {
      if (track.instrument?.percussion || track.channel === 9) continue
      for (const note of track.notes) {
        notes.push({ startMs: note.time * 1000, pitch: note.midi })
      }
    }
    return groupOnsetFrames(notes, chordWindowMs)
  } catch {
    return []
  }
}

function pitchJaccard(a: readonly number[], b: readonly number[]): number {
  let i = 0
  let j = 0
  let intersection = 0
  while (i < a.length && j < b.length) {
    const diff = a[i] - b[j]
    if (diff === 0) {
      intersection += 1
      i += 1
      j += 1
    } else if (diff < 0) {
      i += 1
    } else {
      j += 1
    }
  }
  if (intersection === 0) return 0
  const union = a.length + b.length - intersection
  return union > 0 ? intersection / union : 0
}

function median(values: number[]): number {
  if (!values.length) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

export class SheetTimeAligner {
  readonly anchors: readonly SheetTimeAnchor[]
  readonly maxAbsDriftMs: number

  constructor(anchors: readonly SheetTimeAnchor[], maxAbsDriftMs: number) {
    this.anchors = anchors
    this.maxAbsDriftMs = maxAbsDriftMs
  }

  get isIdentity(): boolean {
    return this.anchors.length < 2 || this.maxAbsDriftMs <= 15
  }

  toSheetMs(sessionMs: number): number {
    if (!Number.isFinite(sessionMs)) return 0
    if (this.isIdentity) return Math.max(0, sessionMs)

    const anchors = this.anchors
    const first = anchors[0]
    if (sessionMs <= first.sessionMs) {
      return Math.max(0, first.sheetMs + (sessionMs - first.sessionMs))
    }

    const last = anchors[anchors.length - 1]
    if (sessionMs >= last.sessionMs) {
      return Math.max(0, last.sheetMs + (sessionMs - last.sessionMs))
    }

    let lo = 0
    let hi = anchors.length - 1
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if (anchors[mid].sessionMs <= sessionMs) lo = mid
      else hi = mid
    }

    const a = anchors[lo]
    const b = anchors[hi]
    const span = b.sessionMs - a.sessionMs
    if (span <= 0) return Math.max(0, a.sheetMs)
    const ratio = (sessionMs - a.sessionMs) / span
    return Math.max(0, a.sheetMs + ratio * (b.sheetMs - a.sheetMs))
  }
}

/**
 * Aligns playback-session chord onsets against Verovio's own MIDI onsets using
 * banded monotonic dynamic programming. This eliminates time drift caused by
 * fermatas, ritardandi, breath marks, leading silence, or MusicXML/MIDI
 * conversion differences between the playback MIDI and Verovio's timemap.
 */
export function buildSheetTimeAligner(
  sessionFrames: readonly SheetOnsetFrame[],
  sheetFrames: readonly SheetOnsetFrame[],
): SheetTimeAligner | null {
  const n = sessionFrames.length
  const m = sheetFrames.length
  if (n < 2 || m < 2) return null

  const maxLen = Math.max(n, m)
  const bandHalfWidth = Math.min(
    maxLen,
    Math.min(320, Math.max(80, Math.abs(n - m) + 64, Math.ceil(maxLen * 0.12))),
  )
  const stride = bandHalfWidth * 2 + 1
  const NEG_INF = -1e9
  const GAP_PENALTY = -0.45
  const MISMATCH_PENALTY = -2.0

  // DP rows over i = 0..n (1-indexed into sessionFrames), j = 0..m (1-indexed into sheetFrames).
  // For row i, valid j range is [center(i) - bandHalfWidth, center(i) + bandHalfWidth] intersected with [0, m].
  const jMin = new Int32Array(n + 1)
  const jMax = new Int32Array(n + 1)
  const ratio = m / n
  for (let i = 0; i <= n; i += 1) {
    const center = Math.round(i * ratio)
    jMin[i] = Math.max(0, center - bandHalfWidth)
    jMax[i] = Math.min(m, center + bandHalfWidth)
  }

  let prevScores = new Float32Array(stride).fill(NEG_INF)
  let currScores = new Float32Array(stride).fill(NEG_INF)
  // Backtrace codes: 0 = stop, 1 = diag (match), 2 = up (skip session), 3 = left (skip sheet)
  const trace = new Uint8Array((n + 1) * stride)

  // Initialize row 0: free-ish leading gap penalty for skipping leading sheet frames
  for (let j = jMin[0]; j <= jMax[0]; j += 1) {
    const col = j - jMin[0]
    prevScores[col] = j * GAP_PENALTY
    trace[col] = j > 0 ? 3 : 0
  }

  for (let i = 1; i <= n; i += 1) {
    currScores.fill(NEG_INF)
    const curMin = jMin[i]
    const curMax = jMax[i]
    const prevMin = jMin[i - 1]
    const prevMax = jMax[i - 1]
    const center = Math.round(i * ratio)
    const rowOffset = i * stride
    const sFrame = sessionFrames[i - 1]

    for (let j = curMin; j <= curMax; j += 1) {
      const col = j - curMin
      let best = NEG_INF
      let move = 0

      // Up: skip session frame i
      if (j >= prevMin && j <= prevMax) {
        const upScore = prevScores[j - prevMin] + GAP_PENALTY
        if (upScore > best) {
          best = upScore
          move = 2
        }
      }

      // Left: skip sheet frame j
      if (j > curMin) {
        const leftScore = currScores[col - 1] + GAP_PENALTY
        if (leftScore > best) {
          best = leftScore
          move = 3
        }
      }

      // Diagonal: align session frame i with sheet frame j
      if (j > 0 && j - 1 >= prevMin && j - 1 <= prevMax) {
        const prevDiag = prevScores[j - 1 - prevMin]
        if (prevDiag > NEG_INF * 0.5) {
          const jaccard = pitchJaccard(sFrame.pitches, sheetFrames[j - 1].pitches)
          const matchScore = jaccard > 0 ? (1.0 + 3.0 * jaccard) : MISMATCH_PENALTY
          const tieBreaker = -0.0002 * Math.abs(j - center)
          const diagScore = prevDiag + matchScore + tieBreaker
          if (diagScore >= best) {
            best = diagScore
            move = 1
          }
        }
      }

      currScores[col] = best
      trace[rowOffset + col] = move
    }

    const tmp = prevScores
    prevScores = currScores
    currScores = tmp
  }

  // Pick best cell in the last row (allows trailing unmatched notes cleanly)
  const lastMin = jMin[n]
  const lastMax = jMax[n]
  let bestEndJ = Math.min(lastMax, m)
  let bestEndScore = NEG_INF
  for (let j = lastMin; j <= lastMax; j += 1) {
    const score = prevScores[j - lastMin]
    if (score > bestEndScore) {
      bestEndScore = score
      bestEndJ = j
    }
  }

  // Backtrack aligned pairs
  const rawMatches: Array<{ sessionMs: number; sheetMs: number; jaccard: number }> = []
  let i = n
  let j = bestEndJ
  while (i > 0 && j > 0) {
    const col = j - jMin[i]
    if (col < 0 || col >= stride) break
    const move = trace[i * stride + col]
    if (move === 1) {
      const sFrame = sessionFrames[i - 1]
      const vFrame = sheetFrames[j - 1]
      const jaccard = pitchJaccard(sFrame.pitches, vFrame.pitches)
      if (jaccard >= 0.4) {
        rawMatches.push({ sessionMs: sFrame.ms, sheetMs: vFrame.ms, jaccard })
      }
      i -= 1
      j -= 1
    } else if (move === 2) {
      i -= 1
    } else if (move === 3) {
      j -= 1
    } else {
      break
    }
  }

  if (rawMatches.length < 2) return null
  rawMatches.reverse()

  // Reject isolated outlier matches whose drift jumps wildly vs local neighbors
  const filtered: Array<{ sessionMs: number; sheetMs: number; jaccard: number }> = []
  for (let idx = 0; idx < rawMatches.length; idx += 1) {
    const cur = rawMatches[idx]
    const curDrift = cur.sheetMs - cur.sessionMs
    const neighborDrifts: number[] = []
    for (let k = Math.max(0, idx - 3); k <= Math.min(rawMatches.length - 1, idx + 3); k += 1) {
      if (k === idx) continue
      neighborDrifts.push(rawMatches[k].sheetMs - rawMatches[k].sessionMs)
    }
    if (neighborDrifts.length >= 2) {
      const localMed = median(neighborDrifts)
      if (Math.abs(curDrift - localMed) > 600 && cur.jaccard < 0.85) continue
    }
    filtered.push(cur)
  }

  if (filtered.length < 2) return null

  // Enforce strictly increasing sessionMs and non-decreasing sheetMs
  const anchors: SheetTimeAnchor[] = []
  let maxAbsDriftMs = 0
  for (const item of filtered) {
    const prev = anchors[anchors.length - 1]
    if (prev) {
      if (item.sessionMs <= prev.sessionMs) continue
      if (item.sheetMs < prev.sheetMs) continue
    }
    anchors.push({ sessionMs: item.sessionMs, sheetMs: item.sheetMs })
    const drift = Math.abs(item.sheetMs - item.sessionMs)
    if (drift > maxAbsDriftMs) maxAbsDriftMs = drift
  }

  if (anchors.length < 2) return null
  return new SheetTimeAligner(anchors, maxAbsDriftMs)
}

export interface TimedSheetNoteSample {
  left: number
  right: number
  measureIndex: number
  onset: number
  isRepeatInstance: boolean
}

export interface SheetPlayheadStepInput {
  timedNotes: readonly TimedSheetNoteSample[]
  currentPlayheadX: number
  lastAnchorOnsetMs: number
  currentMeasureIndex: number | null
  onsetToleranceMs: number
  scoreHasRepeats: boolean
}

export interface SheetPlayheadStepResult {
  playheadX: number
  lastAnchorOnsetMs: number
  measureIndex: number | null
  jumpedBackward: boolean
}

export function resolveSheetPlayheadStep(input: SheetPlayheadStepInput): SheetPlayheadStepResult {
  const {
    timedNotes,
    currentPlayheadX,
    lastAnchorOnsetMs,
    currentMeasureIndex,
    onsetToleranceMs,
    scoreHasRepeats,
  } = input

  if (!timedNotes.length) {
    return {
      playheadX: currentPlayheadX,
      lastAnchorOnsetMs,
      measureIndex: currentMeasureIndex,
      jumpedBackward: false,
    }
  }

  let latestOnset = -Infinity
  for (const item of timedNotes) {
    if (item.onset > latestOnset) latestOnset = item.onset
  }

  let left = Infinity
  let right = -Infinity
  let anchorMeasureIndex: number | null = null
  let hasRepeatInstance = false
  for (const item of timedNotes) {
    if (item.onset >= 0 && Math.abs(item.onset - latestOnset) <= onsetToleranceMs) {
      if (item.left < left) left = item.left
      if (item.right > right) right = item.right
      if (anchorMeasureIndex === null || item.measureIndex > anchorMeasureIndex) {
        anchorMeasureIndex = item.measureIndex
      }
      if (item.isRepeatInstance) hasRepeatInstance = true
    }
  }
  if (!Number.isFinite(left) || !Number.isFinite(right)) {
    return {
      playheadX: currentPlayheadX,
      lastAnchorOnsetMs,
      measureIndex: currentMeasureIndex,
      jumpedBackward: false,
    }
  }

  const candidateX = (left + right) / 2

  // First real note anchor after load / seek / loop-restart corrects provisional proportional position
  if (!Number.isFinite(lastAnchorOnsetMs)) {
    return {
      playheadX: candidateX,
      lastAnchorOnsetMs: latestOnset,
      measureIndex: anchorMeasureIndex,
      jumpedBackward: false,
    }
  }

  // Older sustained/tied note remaining active after a shorter newer note ends must never pull backward
  if (latestOnset < lastAnchorOnsetMs - onsetToleranceMs) {
    return {
      playheadX: currentPlayheadX,
      lastAnchorOnsetMs,
      measureIndex: currentMeasureIndex,
      jumpedBackward: false,
    }
  }

  const isNewOnset = latestOnset > lastAnchorOnsetMs + onsetToleranceMs
  const isRepeatJump = scoreHasRepeats
    && isNewOnset
    && candidateX < currentPlayheadX - 50
    && (
      hasRepeatInstance
      || (anchorMeasureIndex !== null && currentMeasureIndex !== null && anchorMeasureIndex < currentMeasureIndex)
    )

  if (isRepeatJump) {
    return {
      playheadX: candidateX,
      lastAnchorOnsetMs: latestOnset,
      measureIndex: anchorMeasureIndex,
      jumpedBackward: true,
    }
  }

  const nextMeasureIndex = anchorMeasureIndex !== null
    && (currentMeasureIndex === null || anchorMeasureIndex >= currentMeasureIndex)
    ? anchorMeasureIndex
    : currentMeasureIndex

  return {
    playheadX: Math.max(currentPlayheadX, candidateX),
    lastAnchorOnsetMs: isNewOnset ? latestOnset : lastAnchorOnsetMs,
    measureIndex: nextMeasureIndex,
    jumpedBackward: false,
  }
}

export interface SheetRepeatJump {
  /** Verovio timemap timestamp (ms) when playback jumps back */
  triggerMs: number
  /** Last measure index played before jumping back */
  fromMeasureIndex: number
  /** First measure index jumped back to */
  toMeasureIndex: number
  /** Score CSS X of the right barline of fromMeasure */
  loopEndCss: number
  /** Score CSS X where the repeated passage begins (left edge of toMeasure, >= firstHeaderEndCss for m0) */
  loopStartCss: number
}

export function extractRepeatJumps(
  entries: readonly VerovioTimemapEntry[],
  noteLocations: ReadonlyMap<string, { leftCss: number; measureIndex: number }>,
  measures: readonly { leftCss: number; widthCss: number }[],
  firstHeaderEndCss: number,
  onsetToleranceMs = 3,
): SheetRepeatJump[] {
  if (!entries.length || !measures.length || !noteLocations.size) return []
  const jumps: SheetRepeatJump[] = []
  let lastMeasureIndex = -1
  let lastLeftCss = -Infinity
  let lastOnsetMs = -Infinity

  for (const entry of entries) {
    if (!entry.on?.length) continue
    let minMeasure = Infinity
    let maxMeasure = -1
    let minLeftCss = Infinity
    let hasRepeatId = false
    let resolvedAny = false

    for (const id of entry.on) {
      const baseId = stripRepeatSuffix(id)
      const loc = noteLocations.get(baseId)
      if (!loc) continue
      resolvedAny = true
      if (loc.measureIndex < minMeasure) minMeasure = loc.measureIndex
      if (loc.measureIndex > maxMeasure) maxMeasure = loc.measureIndex
      if (loc.leftCss < minLeftCss) minLeftCss = loc.leftCss
      if (id !== baseId) hasRepeatId = true
    }

    if (!resolvedAny) continue

    const isBackwardJump = lastMeasureIndex >= 0
      && entry.tstamp > lastOnsetMs + onsetToleranceMs
      && minLeftCss < lastLeftCss - 50
      && (minMeasure < lastMeasureIndex || (hasRepeatId && minMeasure <= lastMeasureIndex))

    if (isBackwardJump) {
      const fromM = measures[lastMeasureIndex]
      const toM = measures[minMeasure]
      if (fromM && toM) {
        const loopEndCss = fromM.leftCss + fromM.widthCss
        const loopStartCss = minMeasure === 0 ? Math.max(toM.leftCss, firstHeaderEndCss) : toM.leftCss
        if (loopEndCss > loopStartCss + 20) {
          jumps.push({
            triggerMs: entry.tstamp,
            fromMeasureIndex: lastMeasureIndex,
            toMeasureIndex: minMeasure,
            loopEndCss,
            loopStartCss,
          })
        }
      }
      lastMeasureIndex = maxMeasure
      lastLeftCss = minLeftCss
      lastOnsetMs = entry.tstamp
    } else {
      if (maxMeasure > lastMeasureIndex) lastMeasureIndex = maxMeasure
      if (minLeftCss > lastLeftCss) lastLeftCss = minLeftCss
      if (entry.tstamp > lastOnsetMs) lastOnsetMs = entry.tstamp
    }
  }

  return jumps
}

export function findUpcomingRepeatJump(
  jumps: readonly SheetRepeatJump[],
  sheetMs: number,
  onsetToleranceMs = 3,
): SheetRepeatJump | null {
  for (const jump of jumps) {
    if (jump.triggerMs > sheetMs + onsetToleranceMs) return jump
  }
  return null
}

export class SheetTimemapCursor {
  readonly entries: readonly VerovioTimemapEntry[]
  readonly hasRepeats: boolean
  private cursor = 0
  private lastMs = Number.NEGATIVE_INFINITY
  private currentMeasureId: string | null = null
  private readonly active = new Map<string, ActiveTimemapNote>()

  constructor(entries: VerovioTimemapEntry[]) {
    this.entries = entries
    this.hasRepeats = entries.some(entry => entry.on?.some(id => id !== stripRepeatSuffix(id)) ?? false)
  }

  get size(): number {
    return this.entries.length
  }

  reset(): void {
    this.cursor = 0
    this.lastMs = Number.NEGATIVE_INFINITY
    this.currentMeasureId = null
    this.active.clear()
  }

  advanceTo(
    currentMs: number,
    toleranceMs = 3,
  ): { changed: boolean; active: ReadonlyMap<string, ActiveTimemapNote>; measureId: string | null } {
    let changed = false
    if (currentMs < this.lastMs) {
      if (this.cursor > 0 || this.active.size > 0 || this.currentMeasureId !== null) changed = true
      this.cursor = 0
      this.currentMeasureId = null
      this.active.clear()
    }

    while (
      this.cursor < this.entries.length &&
      this.entries[this.cursor].tstamp <= currentMs + toleranceMs
    ) {
      const entry = this.entries[this.cursor++]
      if (entry.measureOn) {
        const nextMeasureId = stripRepeatSuffix(entry.measureOn)
        if (nextMeasureId !== this.currentMeasureId) {
          this.currentMeasureId = nextMeasureId
          changed = true
        }
      }
      if (entry.off) {
        for (const id of entry.off) {
          if (this.active.delete(id)) changed = true
        }
      }
      if (entry.on) {
        for (const id of entry.on) {
          this.active.set(id, { id, baseId: stripRepeatSuffix(id), onset: entry.tstamp })
          changed = true
        }
      }
    }

    this.lastMs = currentMs
    return { changed, active: this.active, measureId: this.currentMeasureId }
  }
}
