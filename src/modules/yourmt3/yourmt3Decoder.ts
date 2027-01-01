export interface YourMt3Vocab {
  sample_rate: number
  segment: number
  channels: number
  max_tokens: number
  layers: number
  heads: number
  d_kv: number
  enc_frames: number
  vocab_size: number
  eos: number
  pad: number
  tps: number
  events: Array<[string, number]>
  programs: Record<string, [number, string]>
}

export const YOURMT3_INSTRUMENT_GROUPS = [
  'vocals',
  'piano',
  'guitar',
  'bass',
  'ensemble',
  'drums',
] as const

export type YourMt3InstrumentGroup = (typeof YOURMT3_INSTRUMENT_GROUPS)[number]

export interface YourMt3Event {
  type: string
  value: number
}

export interface YourMt3NoteEvent {
  isDrum: boolean
  program: number
  time: number | null
  velocity: number
  pitch: number
}

export interface YourMt3RawNote {
  isDrum: boolean
  program: number
  onset: number
  offset: number
  pitch: number
  velocity: number
}

export interface YourMt3Note extends YourMt3RawNote {
  group: YourMt3InstrumentGroup
  instrumentName: string
}

export type YourMt3ProgramPitch = [number, number]

export interface YourMt3SegmentDecoded {
  noteEvents: YourMt3NoteEvent[]
  tieNoteEvents: YourMt3NoteEvent[]
  lastActivity: YourMt3ProgramPitch[]
  startTime: number
}

const MINIMUM_OFFSET_SEC = 0.01
const MAX_NOTE_DURATION_SEC = 10
const DRUM_PROGRAM = 128

export function mapProgramToGroup(program: number, isDrum: boolean): YourMt3InstrumentGroup {
  if (isDrum || program === DRUM_PROGRAM) return 'drums'
  if (program === 100 || program === 101) return 'vocals'
  if (program >= 0 && program <= 23) return 'piano'
  if (program >= 24 && program <= 31) return 'guitar'
  if (program >= 32 && program <= 39) return 'bass'
  return 'ensemble'
}

export function getInstrumentName(
  program: number,
  isDrum: boolean,
  vocab?: Pick<YourMt3Vocab, 'programs'>,
): string {
  if (isDrum || program === DRUM_PROGRAM) return 'Drums'
  const hit = vocab?.programs?.[String(program)]
  if (hit && hit[1]) return hit[1]
  return `Program ${program}`
}

/**
 * Truncates a token sequence at the first EOS at index >= 1 (inclusive),
 * then strips trailing PAD tokens (matches `ort_infer.py::canonical`).
 */
export function canonicalYourMt3Tokens(
  tokens: readonly number[],
  eos = 1,
  pad = 0,
): number[] {
  const res: number[] = []
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i] | 0
    res.push(t)
    if (i >= 1 && t === eos) break
  }
  while (res.length > 0 && res[res.length - 1] === pad) {
    res.pop()
  }
  return res
}

function compareNoteEvents(a: YourMt3NoteEvent, b: YourMt3NoteEvent): number {
  const ta = a.time ?? 0
  const tb = b.time ?? 0
  if (ta !== tb) return ta - tb
  if (a.isDrum !== b.isDrum) return a.isDrum ? 1 : -1
  if (a.pitch !== b.pitch) return a.pitch - b.pitch
  if (a.velocity !== b.velocity) return a.velocity - b.velocity
  return a.program - b.program
}

function compareNoteEventsEventOrder(a: YourMt3NoteEvent, b: YourMt3NoteEvent): number {
  const ta = a.time ?? 0
  const tb = b.time ?? 0
  if (ta !== tb) return ta - tb
  if (a.isDrum !== b.isDrum) return a.isDrum ? 1 : -1
  if (a.program !== b.program) return a.program - b.program
  if (a.velocity !== b.velocity) return a.velocity - b.velocity
  return a.pitch - b.pitch
}

function compareRawNotes(a: YourMt3RawNote, b: YourMt3RawNote): number {
  if (a.onset !== b.onset) return a.onset - b.onset
  if (a.isDrum !== b.isDrum) return a.isDrum ? 1 : -1
  if (a.program !== b.program) return a.program - b.program
  if (a.velocity !== b.velocity) return a.velocity - b.velocity
  if (a.pitch !== b.pitch) return a.pitch - b.pitch
  return a.offset - b.offset
}

/**
 * Exact TypeScript port of YourMT3+ `utils/event2note.py::event2note_event`.
 * IMPORTANT: `shift` events are ABSOLUTE offsets from `startTick`:
 * `tickState = startTick + e.value` (NOT cumulative `+=`).
 */
export function event2NoteEvent(
  events: readonly YourMt3Event[],
  startTime = 0,
  tps = 100,
): {
  noteEvents: YourMt3NoteEvent[]
  tieNoteEvents: YourMt3NoteEvent[]
  lastActivity: YourMt3ProgramPitch[]
} {
  let tieIndex: number | null = null
  let programState: number | null = null
  const tieNoteEvents: YourMt3NoteEvent[] = []
  const lastActivity: YourMt3ProgramPitch[] = []

  for (let i = 0; i < events.length; i += 1) {
    const e = events[i]
    if (e.type === 'tie') {
      tieIndex = i
      break
    }
    if (e.type === 'shift') {
      break
    }
    if (e.type === 'program') {
      programState = e.value
    } else if (e.type === 'pitch') {
      if (programState === null) continue
      tieNoteEvents.push({
        isDrum: false,
        program: programState,
        time: null,
        velocity: 1,
        pitch: e.value,
      })
      lastActivity.push([programState, e.value])
    }
  }

  if (tieIndex === null) {
    return { noteEvents: [], tieNoteEvents: [], lastActivity: [] }
  }

  const mainEvents = events.slice(tieIndex + 1)
  const noteEvents: YourMt3NoteEvent[] = []
  let velocityState: number | null = null
  const startTick = Math.round(startTime * tps)
  let tickState = startTick

  for (let i = 0; i < mainEvents.length; i += 1) {
    const e = mainEvents[i]
    if (e.type === 'shift') {
      if (e.value <= 0 || e.value > 1000) continue
      tickState = startTick + e.value
    } else if (e.type === 'drum') {
      noteEvents.push({
        isDrum: true,
        program: DRUM_PROGRAM,
        time: tickState / tps,
        velocity: 1,
        pitch: e.value,
      })
    } else if (e.type === 'program') {
      programState = e.value
    } else if (e.type === 'velocity') {
      velocityState = e.value
    } else if (e.type === 'pitch') {
      if (programState === null || velocityState === null) continue
      if (velocityState > 0) {
        lastActivity.push([programState, e.value])
      } else if (velocityState === 0) {
        const matchIdx = lastActivity.findIndex(
          ([prog, pitch]) => prog === programState && pitch === e.value,
        )
        if (matchIdx === -1) continue
        lastActivity.splice(matchIdx, 1)
      }
      noteEvents.push({
        isDrum: false,
        program: programState,
        time: tickState / tps,
        velocity: velocityState,
        pitch: e.value,
      })
    } else if (e.type === 'EOS') {
      break
    }
  }

  noteEvents.sort(compareNoteEventsEventOrder)
  tieNoteEvents.sort((a, b) => {
    if (a.isDrum !== b.isDrum) return a.isDrum ? 1 : -1
    if (a.program !== b.program) return a.program - b.program
    return a.pitch - b.pitch
  })

  return { noteEvents, tieNoteEvents, lastActivity }
}

function validateRawNotes(notes: YourMt3RawNote[]): YourMt3RawNote[] {
  const valid: YourMt3RawNote[] = []
  for (const n of notes) {
    if (!Number.isFinite(n.onset)) continue
    let offset = Number.isFinite(n.offset) ? n.offset : n.onset + MINIMUM_OFFSET_SEC
    if (n.onset > offset) {
      offset = Math.max(offset, n.onset + MINIMUM_OFFSET_SEC)
    } else if (!n.isDrum && offset - n.onset < MINIMUM_OFFSET_SEC) {
      offset = n.onset + MINIMUM_OFFSET_SEC
    }
    valid.push({ ...n, offset })
  }
  return valid
}

function trimOverlappingRawNotes(notes: YourMt3RawNote[], sort = true): YourMt3RawNote[] {
  if (notes.length <= 1) return notes.slice()
  const groups = new Map<string, YourMt3RawNote[]>()
  for (const n of notes) {
    const key = `${n.pitch}:${n.program}:${n.isDrum ? 1 : 0}`
    let list = groups.get(key)
    if (!list) {
      list = []
      groups.set(key, list)
    }
    list.push({ ...n })
  }

  const trimmed: YourMt3RawNote[] = []
  for (const list of groups.values()) {
    list.sort((a, b) => a.onset - b.onset)
    for (let i = 1; i < list.length; i += 1) {
      if (list[i - 1].offset > list[i].onset) {
        list[i - 1].offset = list[i].onset
      }
    }
    for (const n of list) {
      if (n.onset < n.offset) trimmed.push(n)
    }
  }

  if (sort) trimmed.sort(compareRawNotes)
  return trimmed
}

/**
 * Exact TypeScript port of YourMT3+ `utils/event2note.py::note_event2note`.
 */
export function noteEvent2Note(
  noteEvents: readonly YourMt3NoteEvent[],
  tieNoteEvents?: readonly YourMt3NoteEvent[],
): YourMt3RawNote[] {
  let notes: YourMt3RawNote[] = []
  const active = new Map<string, YourMt3NoteEvent>()

  if (tieNoteEvents) {
    for (const ne of tieNoteEvents) {
      active.set(`${ne.pitch}:${ne.program}`, ne)
    }
  }

  const sortedEvents = noteEvents.slice().sort(compareNoteEvents)

  for (const ne of sortedEvents) {
    if (ne.time === null) continue
    if (ne.isDrum) {
      if (ne.velocity === 1) {
        notes.push({
          isDrum: true,
          program: DRUM_PROGRAM,
          onset: ne.time,
          offset: ne.time + MINIMUM_OFFSET_SEC,
          pitch: ne.pitch,
          velocity: 1,
        })
      }
      continue
    }

    const key = `${ne.pitch}:${ne.program}`
    if (ne.velocity === 1) {
      const prev = active.get(key)
      if (prev && prev.time !== null) {
        active.delete(key)
        notes.push({
          isDrum: false,
          program: prev.program,
          onset: prev.time,
          offset: ne.time,
          pitch: prev.pitch,
          velocity: prev.velocity,
        })
      }
      active.set(key, ne)
    } else if (ne.velocity === 0) {
      const prev = active.get(key)
      if (prev) {
        active.delete(key)
        if (prev.time !== null) {
          notes.push({
            isDrum: false,
            program: prev.program,
            onset: prev.time,
            offset: ne.time,
            pitch: prev.pitch,
            velocity: prev.velocity,
          })
        }
      }
    }
  }

  for (const ne of active.values()) {
    if (ne.velocity === 1 && ne.time !== null) {
      notes.push({
        isDrum: false,
        program: ne.program,
        onset: ne.time,
        offset: ne.time + MINIMUM_OFFSET_SEC,
        pitch: ne.pitch,
        velocity: 1,
      })
    }
  }

  for (const n of notes) {
    if (n.offset - n.onset > MAX_NOTE_DURATION_SEC) {
      n.offset = n.onset + MINIMUM_OFFSET_SEC
    }
  }

  notes.sort(compareRawNotes)
  notes = validateRawNotes(notes)
  notes = trimOverlappingRawNotes(notes, true)
  return notes
}

/**
 * Exact TypeScript port of YourMT3+ `utils/event2note.py::merge_zipped_note_events_and_ties_to_notes`.
 */
export function mergeZippedNoteEventsAndTiesToNotes(
  zipped: readonly YourMt3SegmentDecoded[],
  forceNoteOffMissingTie = true,
): YourMt3RawNote[] {
  const merged: YourMt3NoteEvent[] = []
  let prevLastActivity: YourMt3ProgramPitch[] | null = null

  for (const seg of zipped) {
    if (prevLastActivity !== null && forceNoteOffMissingTie) {
      const tieSet = new Set<string>()
      for (const ne of seg.tieNoteEvents) {
        tieSet.add(`${ne.program}:${ne.pitch}`)
      }
      for (const [prog, pitch] of prevLastActivity) {
        if (!tieSet.has(`${prog}:${pitch}`)) {
          merged.push({
            isDrum: false,
            program: prog,
            time: seg.startTime,
            velocity: 0,
            pitch,
          })
        }
      }
    }
    for (const ne of seg.noteEvents) merged.push(ne)
    prevLastActivity = seg.lastActivity
  }

  return noteEvent2Note(merged, undefined)
}

function mixRawNotes(perChannel: readonly (readonly YourMt3RawNote[])[]): YourMt3RawNote[] {
  let mixed: YourMt3RawNote[] = []
  for (const list of perChannel) {
    for (const n of list) mixed.push({ ...n })
  }
  mixed.sort(compareRawNotes)
  mixed = trimOverlappingRawNotes(mixed, true)
  mixed = validateRawNotes(mixed)
  return mixed
}

/**
 * Converts token sequences shaped [numSegments][13][seqLen] into mixed, stitched
 * multi-instrument YourMt3Note[].
 */
export function decodeYourMt3Rows(
  rowsBySeg: readonly (readonly (readonly number[])[])[],
  vocab: YourMt3Vocab,
): YourMt3Note[] {
  const nSeg = rowsBySeg.length
  const nCh = vocab.channels
  const tps = vocab.tps
  const perChannel: YourMt3RawNote[][] = []

  for (let ch = 0; ch < nCh; ch += 1) {
    const zipped: YourMt3SegmentDecoded[] = new Array(nSeg)
    for (let s = 0; s < nSeg; s += 1) {
      const startTime = (vocab.segment * s) / vocab.sample_rate
      const rawTokens = rowsBySeg[s]?.[ch] ?? []
      const tokens = canonicalYourMt3Tokens(rawTokens, vocab.eos, vocab.pad)
      const events: YourMt3Event[] = []
      for (let k = 0; k < tokens.length; k += 1) {
        const pair = vocab.events[tokens[k]]
        if (pair) events.push({ type: pair[0], value: pair[1] })
      }
      const parsed = event2NoteEvent(events, startTime, tps)
      zipped[s] = { ...parsed, startTime }
    }
    perChannel.push(mergeZippedNoteEventsAndTiesToNotes(zipped, true))
  }

  const mixed = mixRawNotes(perChannel)
  return mixed.map(n => ({
    ...n,
    group: mapProgramToGroup(n.program, n.isDrum),
    instrumentName: getInstrumentName(n.program, n.isDrum, vocab),
  }))
}

export function countYourMt3NotesByGroup(
  notes: readonly YourMt3Note[],
): Record<YourMt3InstrumentGroup, number> {
  const counts: Record<YourMt3InstrumentGroup, number> = {
    vocals: 0,
    piano: 0,
    guitar: 0,
    bass: 0,
    ensemble: 0,
    drums: 0,
  }
  for (const n of notes) {
    counts[n.group] += 1
  }
  return counts
}
