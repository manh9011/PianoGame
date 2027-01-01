import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

import { DEMUCS_WEB_BASE_URL, DemucsModel } from '../src/modules/stemCover/demucsModel'
import type { TranskunBuffers } from '../src/modules/transkun/buffers'
import type { TranskunHeadsModel, TranskunModel } from '../src/modules/transkun/onnxModel'
import { postProcessTranscription } from '../src/modules/transkun/postProcess'
import { TranskunTranscriber } from '../src/modules/transkun/transcriber'
import {
  canonicalYourMt3Tokens,
  countYourMt3NotesByGroup,
  decodeYourMt3Rows,
  event2NoteEvent,
  mapProgramToGroup,
  mergeZippedNoteEventsAndTiesToNotes,
  type YourMt3Note,
  type YourMt3Vocab,
} from '../src/modules/yourmt3/yourmt3Decoder'
import {
  isWebGpuRecoverableKernelError,
  YOURMT3_WEB_BASE_URL,
  YourMt3Model,
} from '../src/modules/yourmt3/yourmt3Model'
import {
  DEFAULT_YOURMT3_SELECTION,
  reduceYourMt3ToPianoCover,
} from '../src/modules/yourmt3/yourmt3PianoReducer'
import {
  computeYourMt3Spectrogram,
  packSpectrogramBatch,
  sliceYourMt3Segments,
  YOURMT3_ENC_FRAMES,
  YOURMT3_SAMPLE_RATE,
  YOURMT3_SEGMENT_SAMPLES,
  YOURMT3_SPEC_BINS,
} from '../src/modules/yourmt3/yourmt3Spec'

function loadVocab(): YourMt3Vocab {
  const p = resolve('public/models/yourmt3/vocab.json')
  return JSON.parse(readFileSync(p, 'utf8')) as YourMt3Vocab
}

function findEventToken(vocab: YourMt3Vocab, type: string, value: number): number {
  const idx = vocab.events.findIndex(([t, v]) => t === type && v === value)
  assert.ok(idx >= 0, `Missing event token ${type}:${value}`)
  return idx
}

test('sliceYourMt3Segments zero-pads final segment and handles empty input', () => {
  const empty = sliceYourMt3Segments(new Float32Array(0))
  assert.equal(empty.length, 1)
  assert.equal(empty[0].length, YOURMT3_SEGMENT_SAMPLES)

  const input = new Float32Array(YOURMT3_SEGMENT_SAMPLES + 500)
  input.fill(0.25)
  const segs = sliceYourMt3Segments(input)
  assert.equal(segs.length, 2)
  assert.equal(segs[0][YOURMT3_SEGMENT_SAMPLES - 1], 0.25)
  assert.equal(segs[1][499], 0.25)
  assert.equal(segs[1][500], 0)
})

test('computeYourMt3Spectrogram produces [110, 1024] normalized in [0, 1] with 440 Hz peak', () => {
  const seg = new Float32Array(YOURMT3_SEGMENT_SAMPLES)
  for (let i = 0; i < seg.length; i += 1) {
    seg[i] = Math.sin((2 * Math.PI * 440 * i) / YOURMT3_SAMPLE_RATE)
  }
  const spec = computeYourMt3Spectrogram(seg)
  assert.equal(spec.length, YOURMT3_ENC_FRAMES * YOURMT3_SPEC_BINS)

  let mn = Infinity
  let mx = -Infinity
  for (let i = 0; i < spec.length; i += 1) {
    assert.ok(Number.isFinite(spec[i]), `Non-finite spec value at ${i}`)
    if (spec[i] < mn) mn = spec[i]
    if (spec[i] > mx) mx = spec[i]
  }
  assert.ok(mn >= 0 && mn < 1e-4, `Expected min near 0, got ${mn}`)
  assert.ok(mx > 0.99 && mx <= 1.0, `Expected max near 1, got ${mx}`)

  // DC bin was dropped, so bin k=1..1024 maps to index k-1.
  // 440 Hz * 2048 / 16000 = 56.32 -> bin index ~55.
  const midFrame = 55 * YOURMT3_SPEC_BINS
  let peakIdx = 0
  let peakVal = -Infinity
  for (let b = 0; b < YOURMT3_SPEC_BINS; b += 1) {
    if (spec[midFrame + b] > peakVal) {
      peakVal = spec[midFrame + b]
      peakIdx = b
    }
  }
  assert.ok(peakIdx >= 54 && peakIdx <= 56, `Expected 440 Hz peak near bin 55, got ${peakIdx}`)

  const batch = packSpectrogramBatch([seg, seg])
  assert.equal(batch.length, 2 * YOURMT3_ENC_FRAMES * YOURMT3_SPEC_BINS)
})

test('canonicalYourMt3Tokens keeps EOS at pos>=1 and strips trailing PAD', () => {
  assert.deepEqual(canonicalYourMt3Tokens([1, 5, 6, 1, 0, 0]), [1, 5, 6, 1])
  assert.deepEqual(canonicalYourMt3Tokens([10, 1, 99, 0]), [10, 1])
  assert.deepEqual(canonicalYourMt3Tokens([10, 20, 0, 0]), [10, 20])
})

test('event2NoteEvent uses absolute segment-relative shifts and stitches ties across segments', () => {
  const seg0Events = [
    { type: 'tie', value: 0 },
    { type: 'shift', value: 50 },
    { type: 'program', value: 0 },
    { type: 'velocity', value: 1 },
    { type: 'pitch', value: 60 },
    // Absolute shift 120 (1.20s from seg start, NOT 0.50 + 1.20 = 1.70s!)
    { type: 'shift', value: 120 },
    { type: 'pitch', value: 64 },
    { type: 'shift', value: 150 },
    { type: 'velocity', value: 0 },
    { type: 'pitch', value: 64 },
    { type: 'EOS', value: 0 },
  ]
  const p0 = event2NoteEvent(seg0Events, 0.0, 100)
  assert.equal(p0.noteEvents.length, 3)
  assert.equal(p0.noteEvents[0].time, 0.5)
  assert.equal(p0.noteEvents[1].time, 1.2)
  assert.equal(p0.noteEvents[2].time, 1.5)
  assert.deepEqual(p0.lastActivity, [[0, 60]])

  // Segment 1 starts at 2.04s and carries C4 (program 0, pitch 60) via tie, ending at +0.60s = 2.64s.
  const seg1Events = [
    { type: 'program', value: 0 },
    { type: 'pitch', value: 60 },
    { type: 'tie', value: 0 },
    { type: 'shift', value: 60 },
    { type: 'velocity', value: 0 },
    { type: 'pitch', value: 60 },
    { type: 'EOS', value: 0 },
  ]
  const seg1Start = 2.04
  const p1 = event2NoteEvent(seg1Events, seg1Start, 100)
  assert.equal(p1.tieNoteEvents.length, 1)

  const stitched = mergeZippedNoteEventsAndTiesToNotes([
    { ...p0, startTime: 0.0 },
    { ...p1, startTime: seg1Start },
  ])
  const c4 = stitched.find(n => n.pitch === 60)
  assert.ok(c4, 'Expected stitched C4 across segment boundary')
  assert.ok(Math.abs(c4.onset - 0.5) < 1e-6)
  assert.ok(Math.abs(c4.offset - 2.64) < 1e-6)

  // Missing-tie forced note-off at segment boundary.
  const seg1MissingTie = event2NoteEvent([{ type: 'tie', value: 0 }, { type: 'EOS', value: 0 }], seg1Start, 100)
  const forced = mergeZippedNoteEventsAndTiesToNotes([
    { ...p0, startTime: 0.0 },
    { ...seg1MissingTie, startTime: seg1Start },
  ])
  const c4Forced = forced.find(n => n.pitch === 60)
  assert.ok(c4Forced && Math.abs(c4Forced.offset - seg1Start) < 1e-6)
})

test('decodeYourMt3Rows decodes multi-channel Piano, Vocals, Bass, and Drums tokens', () => {
  const vocab = loadVocab()
  const tok = (t: string, v: number) => findEventToken(vocab, t, v)

  const emptyRow = [tok('tie', 0), tok('EOS', 0)]
  const seg0: number[][] = Array.from({ length: vocab.channels }, () => emptyRow.slice())

  // ch 0: Acoustic Piano (prog 0) C4 0.1s..0.8s
  seg0[0] = [
    tok('tie', 0),
    tok('shift', 10),
    tok('program', 0),
    tok('velocity', 1),
    tok('pitch', 60),
    tok('shift', 80),
    tok('velocity', 0),
    tok('pitch', 60),
    tok('EOS', 0),
  ]
  // ch 1: Singing Voice (prog 100) G4 0.2s..0.9s
  seg0[1] = [
    tok('tie', 0),
    tok('shift', 20),
    tok('program', 100),
    tok('velocity', 1),
    tok('pitch', 67),
    tok('shift', 90),
    tok('velocity', 0),
    tok('pitch', 67),
    tok('EOS', 0),
  ]
  // ch 2: Bass (prog 33) C2 0.1s..1.0s
  seg0[2] = [
    tok('tie', 0),
    tok('shift', 10),
    tok('program', 33),
    tok('velocity', 1),
    tok('pitch', 36),
    tok('shift', 100),
    tok('velocity', 0),
    tok('pitch', 36),
    tok('EOS', 0),
  ]
  // ch 3: Drums kick (36) at 0.5s
  seg0[3] = [
    tok('tie', 0),
    tok('shift', 50),
    tok('drum', 36),
    tok('EOS', 0),
  ]

  const notes = decodeYourMt3Rows([seg0], vocab)
  assert.equal(notes.length, 4)

  const counts = countYourMt3NotesByGroup(notes)
  assert.deepEqual(counts, {
    vocals: 1,
    piano: 1,
    guitar: 0,
    bass: 1,
    ensemble: 0,
    drums: 1,
  })
  assert.equal(mapProgramToGroup(48, false), 'ensemble')
  assert.equal(mapProgramToGroup(24, false), 'guitar')
})

test('reduceYourMt3ToPianoCover handles filtering, faithful melody protection, pattern mode, and MusicXML engraving', () => {
  const mk = (
    onset: number,
    offset: number,
    pitch: number,
    program: number,
    group: YourMt3Note['group'],
    isDrum = false,
  ): YourMt3Note => ({
    onset,
    offset,
    pitch,
    program,
    group,
    isDrum,
    velocity: 1,
    instrumentName: group,
  })

  const raw: YourMt3Note[] = [
    // Lead vocal melody
    mk(0.0, 0.5, 72, 100, 'vocals'),
    mk(0.5, 1.0, 74, 100, 'vocals'),
    mk(1.0, 1.5, 76, 100, 'vocals'),
    mk(1.5, 2.0, 79, 100, 'vocals'),
    // Unison dup + minor-2nd clash with vocal C5
    mk(0.01, 0.45, 72, 0, 'piano'),
    mk(0.05, 0.45, 73, 48, 'ensemble'),
    // Dense chord at t=0 (total > 7 simultaneous notes to trigger polyphony cap)
    mk(0.0, 1.0, 36, 33, 'bass'),
    mk(0.0, 1.0, 48, 0, 'piano'),
    mk(0.0, 1.0, 52, 0, 'piano'),
    mk(0.0, 1.0, 55, 0, 'piano'),
    mk(0.0, 1.0, 60, 24, 'guitar'),
    mk(0.0, 1.0, 64, 24, 'guitar'),
    mk(0.0, 1.0, 67, 48, 'ensemble'),
    mk(0.0, 1.0, 76, 48, 'ensemble'),
    mk(0.0, 1.0, 79, 48, 'ensemble'),
    // Bar 2 bass/chord
    mk(1.0, 2.0, 43, 33, 'bass'),
    mk(1.0, 2.0, 55, 0, 'piano'),
    mk(1.0, 2.0, 59, 0, 'piano'),
    mk(1.0, 2.0, 62, 0, 'piano'),
    // Drum hit (excluded by default)
    mk(0.5, 0.51, 36, 128, 'drums', true),
  ]

  const faithful = reduceYourMt3ToPianoCover(raw, {
    style: 'faithful',
    selection: { ...DEFAULT_YOURMT3_SELECTION },
    sampleRate: 44100,
    bpm: 120,
    beatsPerBar: 4,
    beatUnit: 4,
    key: 'C',
  })

  assert.equal(faithful.resolvedStyle, 'faithful')
  assert.ok(!faithful.includedGroups.includes('drums'))

  const at0 = faithful.notes.filter(n => n.onsetSample < Math.round(0.1 * 44100))
  assert.ok(at0.length <= 7, `Expected polyphony cap <= 7, got ${at0.length}`)
  assert.ok(at0.some(n => n.pitch === 72 && n.velocity === 102), 'Vocal C5 lead must be preserved with high velocity')
  assert.ok(at0.some(n => n.pitch === 36), 'Lowest bass note must be preserved')
  assert.ok(!at0.some(n => n.pitch === 73), 'Minor-second clash C#5 against C5 must be removed')
  assert.equal(at0.filter(n => n.pitch === 72).length, 1, 'Unison C5 must be deduplicated')

  // Exclude vocals & bass explicitly
  const noVocalsNoBass = reduceYourMt3ToPianoCover(raw, {
    style: 'faithful',
    selection: { ...DEFAULT_YOURMT3_SELECTION, vocals: false, bass: false },
    sampleRate: 44100,
  })
  assert.ok(!noVocalsNoBass.notes.some(n => n.pitch === 36))

  // Pattern mode via pianoArranger
  const arranged = reduceYourMt3ToPianoCover(raw, {
    style: 'balladArpeggio',
    selection: { ...DEFAULT_YOURMT3_SELECTION },
    sampleRate: 44100,
    bpm: 120,
    beatsPerBar: 4,
    beatUnit: 4,
    key: 'C',
  })
  assert.equal(arranged.resolvedStyle, 'balladArpeggio')
  assert.ok(arranged.chordCount > 0)
  assert.ok(arranged.notes.length > 0)

  const pp = postProcessTranscription(faithful.notes, faithful.pedal, 44100, {
    title: 'YourMT3 Cover Test',
    bpm: 120,
    beatsPerBar: 4,
    beatUnit: 4,
    key: 'C',
  })
  assert.ok(pp.quantizedMidi.length > 0)
  assert.match(pp.musicXml, /<score-partwise/)
  assert.match(pp.musicXml, /<note\b/)
})

test('pre-aborted AbortSignal rejects YourMt3Model, DemucsModel, and TranskunTranscriber with AbortError', async () => {
  const controller = new AbortController()
  controller.abort()

  const ymt3 = new YourMt3Model('/models/yourmt3/')
  await assert.rejects(
    () => ymt3.transcribeAudio(new Float32Array(1600), undefined, controller.signal),
    (err: unknown) => (err as { name?: string })?.name === 'AbortError',
  )

  const demucs = new DemucsModel('/models/demucs/')
  await assert.rejects(
    () => demucs.separate(new Float32Array(4410), new Float32Array(4410), undefined, controller.signal),
    (err: unknown) => (err as { name?: string })?.name === 'AbortError',
  )

  const fakeBuffers = {
    params: {
      fs: 44100,
      hopSize: 1024,
      nMels: 229,
      nWindows: 6,
      segmentSizeSeconds: 16,
      segmentHopSeconds: 8,
    },
    symbols: [60],
  } as unknown as TranskunBuffers
  const transkun = new TranskunTranscriber(
    fakeBuffers,
    {} as TranskunModel,
    {} as TranskunHeadsModel,
  )
  await assert.rejects(
    () => transkun.transcribe(new Float32Array(4410), undefined, controller.signal),
    (err: unknown) => (err as { name?: string })?.name === 'AbortError',
  )
})

test('isWebGpuRecoverableKernelError matches WebGPU ScatterND zero-sized tensor errors and ignores AbortError', () => {
  assert.equal(
    isWebGpuRecoverableKernelError(
      new Error(
        '[WebGPU] Kernel "[ScatterND] /encoder/blocks.2/local_transformer.1/mlp/ScatterND_7" failed. Error: Program ScatterND has zero-sized tensor(s) in inputs or outputs. This is not supported now.',
      ),
    ),
    true,
  )
  assert.equal(isWebGpuRecoverableKernelError(new Error('[WebGPU] Kernel "[MatMul] foo" failed.')), true)
  assert.equal(isWebGpuRecoverableKernelError(new DOMException('Transcription cancelled.', 'AbortError')), false)
  assert.equal(isWebGpuRecoverableKernelError(new Error('Network offline')), false)
})

test('YourMt3Model.transcribeAudio falls back per-batch to WASM encoder on WebGPU ScatterND error and releases fallback session', async () => {
  const makeEncOut = (batchSize: number) => {
    const out: Record<string, { data: Float32Array }> = {}
    const ckLen = batchSize * 13 * 6 * 64 * YOURMT3_ENC_FRAMES
    for (let l = 0; l < 8; l += 1) {
      out[`ck_${l}`] = { data: new Float32Array(ckLen) }
      out[`cv_${l}`] = { data: new Float32Array(ckLen) }
    }
    return out
  }

  let webGpuCalls = 0
  let wasmFallbackCalls = 0
  let webGpuReleased = false
  let wasmReleased = false
  let decReleased = false

  const ymt3 = new YourMt3Model('/models/yourmt3/')
  ymt3.encoderProvider = 'webgpu'
  ymt3.vocab = loadVocab()

  const internals = ymt3 as unknown as {
    encoderSession: { run: (feeds: { spec: { dims: readonly number[] } }) => Promise<Record<string, { data: Float32Array }>>; release: () => Promise<void> }
    wasmEncoderFallbackSession: { run: (feeds: { spec: { dims: readonly number[] } }) => Promise<Record<string, { data: Float32Array }>>; release: () => Promise<void> }
    decoderSession: { run: (feeds: { ids: { data: BigInt64Array } }) => Promise<Record<string, { data: Float32Array | BigInt64Array }>>; release: () => Promise<void> }
  }

  internals.encoderSession = {
    async run(feeds) {
      webGpuCalls += 1
      if (webGpuCalls === 1) {
        throw new Error(
          '[WebGPU] Kernel "[ScatterND] /encoder/blocks.2/local_transformer.1/mlp/ScatterND_7" failed. Error: Program ScatterND has zero-sized tensor(s) in inputs or outputs. This is not supported now.',
        )
      }
      return makeEncOut(feeds.spec.dims[0])
    },
    async release() {
      webGpuReleased = true
    },
  }

  internals.wasmEncoderFallbackSession = {
    async run(feeds) {
      wasmFallbackCalls += 1
      return makeEncOut(feeds.spec.dims[0])
    },
    async release() {
      wasmReleased = true
    },
  }

  internals.decoderSession = {
    async run(feeds) {
      const curN = feeds.ids.data.length
      const out: Record<string, { data: Float32Array | BigInt64Array }> = {
        next_id: { data: BigInt64Array.from({ length: curN }, () => 1n) },
      }
      for (let l = 0; l < 8; l += 1) {
        out[`nk_${l}`] = { data: new Float32Array(curN * 6 * 64) }
        out[`nv_${l}`] = { data: new Float32Array(curN * 6 * 64) }
      }
      return out
    },
    async release() {
      decReleased = true
    },
  }

  const fallbackMessages: string[] = []
  const notes = await ymt3.transcribeAudio(
    new Float32Array(YOURMT3_SEGMENT_SAMPLES * 3),
    p => {
      if (p.fallbackMessage) fallbackMessages.push(p.fallbackMessage)
    },
  )

  assert.equal(Array.isArray(notes), true)
  assert.equal(webGpuCalls, 2)
  assert.equal(wasmFallbackCalls, 1)
  assert.equal(fallbackMessages.length, 1)
  assert.match(fallbackMessages[0], /WASM/)

  await ymt3.dispose()
  assert.equal(webGpuReleased, true)
  assert.equal(wasmReleased, true)
  assert.equal(decReleased, true)
})

test('remote model base URLs point to pianogame.vercel.app for native app downloads', () => {
  assert.equal(YOURMT3_WEB_BASE_URL, 'https://pianogame.vercel.app/models/yourmt3/')
  assert.equal(DEMUCS_WEB_BASE_URL, 'https://pianogame.vercel.app/models/demucs/')
})
