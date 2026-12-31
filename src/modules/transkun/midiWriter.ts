export interface MidiNote {
  pitch: number // MIDI note number
  onsetSample: number
  durationSample: number
  velocity: number // 1..127
}

export interface PedalChange {
  sample: number
  on: boolean
}

const TICKS_PER_QUARTER = 480
const TEMPO_US_PER_QUARTER = 500000 // 120 BPM

function writeVarLen(bytes: number[], value: number): void {
  let buffer = value & 0x7f
  const stack: number[] = [buffer]
  value >>= 7
  while (value > 0) {
    stack.unshift((value & 0x7f) | 0x80)
    value >>= 7
  }
  bytes.push(...stack)
}

function u32be(bytes: number[], value: number): void {
  bytes.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
}

function u16be(bytes: number[], value: number): void {
  bytes.push((value >>> 8) & 0xff, value & 0xff)
}

interface RawEvent {
  tick: number
  order: number // stable tie-break: offs before ons at the same tick
  bytes: number[]
}

/**
 * Build a Standard MIDI File (format 0, single track) from decoded notes + sustain-pedal
 * changes. Sample positions are converted to ticks assuming a fixed 120 BPM / 480 PPQ grid
 * (Transkun emits real performance timing in seconds; this just re-expresses it in MIDI's
 * tick units at a display tempo — the actual note timing is unaffected).
 */
export function writeMidi(notes: MidiNote[], pedal: PedalChange[], sampleRate: number): Uint8Array {
  const secondsToTicks = (sample: number) => {
    const seconds = sample / sampleRate
    return Math.round(seconds * (TICKS_PER_QUARTER / (TEMPO_US_PER_QUARTER / 1e6)))
  }

  const events: RawEvent[] = []
  let order = 0

  for (const n of notes) {
    const onTick = secondsToTicks(n.onsetSample)
    const offTick = secondsToTicks(n.onsetSample + n.durationSample)
    const vel = Math.max(1, Math.min(127, Math.round(n.velocity)))
    events.push({ tick: offTick, order: order++, bytes: [0x80, n.pitch & 0x7f, 0] }) // note off first at ties
    events.push({ tick: onTick, order: order++, bytes: [0x90, n.pitch & 0x7f, vel] })
  }

  for (const p of pedal) {
    const tick = secondsToTicks(p.sample)
    events.push({ tick, order: order++, bytes: [0xb0, 64, p.on ? 127 : 0] })
  }

  events.sort((a, b) => (a.tick !== b.tick ? a.tick - b.tick : a.order - b.order))

  const track: number[] = []
  // Tempo meta event at tick 0.
  writeVarLen(track, 0)
  track.push(0xff, 0x51, 0x03, (TEMPO_US_PER_QUARTER >> 16) & 0xff, (TEMPO_US_PER_QUARTER >> 8) & 0xff, TEMPO_US_PER_QUARTER & 0xff)

  let prevTick = 0
  for (const ev of events) {
    const delta = Math.max(0, ev.tick - prevTick)
    writeVarLen(track, delta)
    track.push(...ev.bytes)
    prevTick = ev.tick
  }
  // End of track.
  writeVarLen(track, 0)
  track.push(0xff, 0x2f, 0x00)

  const bytes: number[] = []
  // MThd
  bytes.push(0x4d, 0x54, 0x68, 0x64)
  u32be(bytes, 6)
  u16be(bytes, 0) // format 0
  u16be(bytes, 1) // 1 track
  u16be(bytes, TICKS_PER_QUARTER)
  // MTrk
  bytes.push(0x4d, 0x54, 0x72, 0x6b)
  u32be(bytes, track.length)
  bytes.push(...track)

  return new Uint8Array(bytes)
}

export interface MultiTrackMidiNote {
  pitch: number
  startTick: number
  endTick: number
  velocity: number
}

export interface MultiTrackMidiControl {
  tick: number
  controller: number
  value: number
}

export interface MultiTrackMidiTrack {
  name: string
  channel: number
  program?: number
  notes: MultiTrackMidiNote[]
  controls?: MultiTrackMidiControl[]
}

export interface MultiTrackMidiKeyChange {
  tick: number
  fifths: number
  mode: 'major' | 'minor'
}

export interface MultiTrackMidiOptions {
  title?: string
  ppq?: number
  bpm: number
  beatsPerBar?: number
  beatUnit?: number
  keyChanges?: MultiTrackMidiKeyChange[]
  tracks: MultiTrackMidiTrack[]
}

function encodeAscii(str: string): number[] {
  const out: number[] = []
  for (let i = 0; i < str.length; i += 1) {
    out.push(str.charCodeAt(i) & 0x7f)
  }
  return out
}

function buildTrackChunk(trackBytes: number[]): number[] {
  const chunk: number[] = [0x4d, 0x54, 0x72, 0x6b] // MTrk
  u32be(chunk, trackBytes.length)
  chunk.push(...trackBytes)
  return chunk
}

/**
 * Write a Standard MIDI File (format 1, multi-track) with tempo, time signature,
 * key-signature changes, track names, program changes, note events, and control changes.
 */
export function writeMultiTrackMidi(options: MultiTrackMidiOptions): Uint8Array {
  const ppq = Math.max(24, Math.round(options.ppq ?? 960))
  const safeBpm = Math.max(10, Math.min(400, Number.isFinite(options.bpm) ? options.bpm : 120))
  const tempoUs = Math.round(60_000_000 / safeBpm)
  const beatsPerBar = Math.max(1, Math.min(16, Math.round(options.beatsPerBar ?? 4)))
  const beatUnit = options.beatUnit ?? 4
  const denomPow = Math.max(0, Math.min(5, Math.round(Math.log2(Math.max(1, beatUnit)))))

  // Track 0: tempo / time / key metadata
  const metaEvents: RawEvent[] = []
  let order = 0
  const tempoName = Array.from(new TextEncoder().encode(options.title?.trim() || 'PianoGame'))
  metaEvents.push({ tick: 0, order: order++, bytes: [0xff, 0x03, tempoName.length, ...tempoName] })
  metaEvents.push({
    tick: 0,
    order: order++,
    bytes: [0xff, 0x51, 0x03, (tempoUs >> 16) & 0xff, (tempoUs >> 8) & 0xff, tempoUs & 0xff],
  })
  metaEvents.push({
    tick: 0,
    order: order++,
    bytes: [0xff, 0x58, 0x04, beatsPerBar & 0xff, denomPow & 0xff, 24, 8],
  })

  const keyChanges = (options.keyChanges ?? [])
    .slice()
    .sort((a, b) => a.tick - b.tick)
  for (const kc of keyChanges) {
    const tick = Math.max(0, Math.round(kc.tick))
    const sf = Math.max(-7, Math.min(7, Math.round(kc.fifths))) & 0xff
    const mi = kc.mode === 'minor' ? 1 : 0
    metaEvents.push({ tick, order: order++, bytes: [0xff, 0x59, 0x02, sf, mi] })
  }
  metaEvents.sort((a, b) => (a.tick !== b.tick ? a.tick - b.tick : a.order - b.order))

  const metaTrack: number[] = []
  let prevTick = 0
  for (const ev of metaEvents) {
    writeVarLen(metaTrack, Math.max(0, ev.tick - prevTick))
    metaTrack.push(...ev.bytes)
    prevTick = ev.tick
  }
  writeVarLen(metaTrack, 0)
  metaTrack.push(0xff, 0x2f, 0x00)

  const trackChunks: number[][] = [buildTrackChunk(metaTrack)]

  for (const tr of options.tracks) {
    const ch = tr.channel & 0x0f
    const program = (tr.program ?? 0) & 0x7f
    const trackBytes: number[] = []
    const nameBytes = encodeAscii(tr.name || `Track ${trackChunks.length}`)
    writeVarLen(trackBytes, 0)
    trackBytes.push(0xff, 0x03, nameBytes.length, ...nameBytes)
    writeVarLen(trackBytes, 0)
    trackBytes.push(0xc0 | ch, program)

    interface TrackEvent {
      tick: number
      priority: number // 0 = noteOff, 1 = CC, 2 = noteOn
      pitch: number
      bytes: number[]
    }
    const events: TrackEvent[] = []
    for (const n of tr.notes) {
      const start = Math.max(0, Math.round(n.startTick))
      const end = Math.max(start + 1, Math.round(n.endTick))
      const pitch = Math.max(0, Math.min(127, Math.round(n.pitch)))
      const vel = Math.max(1, Math.min(127, Math.round(n.velocity)))
      events.push({ tick: end, priority: 0, pitch, bytes: [0x80 | ch, pitch, 0] })
      events.push({ tick: start, priority: 2, pitch, bytes: [0x90 | ch, pitch, vel] })
    }
    for (const c of tr.controls ?? []) {
      const tick = Math.max(0, Math.round(c.tick))
      const ctrl = Math.max(0, Math.min(127, Math.round(c.controller)))
      const val = Math.max(0, Math.min(127, Math.round(c.value)))
      events.push({ tick, priority: 1, pitch: ctrl, bytes: [0xb0 | ch, ctrl, val] })
    }
    events.sort((a, b) => a.tick - b.tick || a.priority - b.priority || a.pitch - b.pitch)

    let last = 0
    for (const ev of events) {
      writeVarLen(trackBytes, Math.max(0, ev.tick - last))
      trackBytes.push(...ev.bytes)
      last = ev.tick
    }
    writeVarLen(trackBytes, 0)
    trackBytes.push(0xff, 0x2f, 0x00)
    trackChunks.push(buildTrackChunk(trackBytes))
  }

  const out: number[] = [0x4d, 0x54, 0x68, 0x64] // MThd
  u32be(out, 6)
  u16be(out, 1) // format 1
  u16be(out, trackChunks.length)
  u16be(out, ppq)
  for (const chunk of trackChunks) out.push(...chunk)
  return new Uint8Array(out)
}
