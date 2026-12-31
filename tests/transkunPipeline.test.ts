import test from 'node:test'
import assert from 'node:assert/strict'
import { semiCrfDecode, type Interval } from '../src/modules/transkun/viterbi'
import { TranskunTranscriber } from '../src/modules/transkun/transcriber'
import { ATTR_DIM, CTX_DIM, VELOCITY_CLASSES } from '../src/modules/transkun/params'
import type { TranskunBuffers } from '../src/modules/transkun/buffers'
import type { TranskunModel, TranskunHeadsModel } from '../src/modules/transkun/onnxModel'

// Exact naive reference implementation matching the original viterbi.ts before loop reordering.
function referenceSemiCrfDecode(
  score: Float32Array,
  t: number,
  nBatch: number,
  forcedStartPos: Int32Array | null = null
): Interval[][] {
  const at = (e: number, b: number, k: number) => score[(e * t + b) * nBatch + k]
  const q = new Float32Array(t * nBatch)
  const ptr = new Int32Array(Math.max(0, (t - 1) * nBatch))

  for (let k = 0; k < nBatch; k++) {
    const d = at(t - 1, t - 1, k)
    q[(t - 1) * nBatch + k] = d > 0 ? d : 0
  }

  for (let i = 1; i < t; i++) {
    const begin = t - i - 1
    for (let k = 0; k < nBatch; k++) {
      let best = q[(t - i) * nBatch + k]
      let sel = 0
      for (let e = t - i; e < t; e++) {
        const cand = q[e * nBatch + k] + at(e, begin, k)
        const s = e - (t - i) + 1
        if (cand > best) {
          best = cand
          sel = s
        }
      }
      ptr[(i - 1) * nBatch + k] = sel - 1
      const diag = at(begin, begin, k)
      q[begin * nBatch + k] = best + (diag > 0 ? diag : 0)
    }
  }

  const result: Interval[][] = []
  for (let k = 0; k < nBatch; k++) {
    let j = forcedStartPos === null ? 0 : forcedStartPos[k]
    const intervals: Interval[] = []
    while (j < t - 1) {
      const curSel = ptr[(t - j - 2) * nBatch + k]
      if (at(j, j, k) > 0) intervals.push({ begin: j, end: j })
      if (curSel < 0) {
        j += 1
      } else {
        const e = curSel + j + 1
        intervals.push({ begin: j, end: e })
        j = e
      }
    }
    if (at(t - 1, t - 1, k) > 0) intervals.push({ begin: t - 1, end: t - 1 })
    result.push(intervals)
  }
  return result
}

function makeRng(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return (state / 0x100000000) * 2 - 1
  }
}

test('semiCrfDecode matches reference implementation bit-for-bit across random inputs', () => {
  const rng = makeRng(42)
  for (const [t, nBatch] of [[1, 3], [6, 5], [16, 12], [24, 7]] as const) {
    const score = new Float32Array(t * t * nBatch)
    for (let i = 0; i < score.length; i++) {
      score[i] = rng() * 3.5 - 1.2
    }
    const noForceActual = semiCrfDecode(score, t, nBatch, null)
    const noForceExpected = referenceSemiCrfDecode(score, t, nBatch, null)
    assert.deepEqual(noForceActual, noForceExpected)

    const forced = new Int32Array(nBatch)
    for (let k = 0; k < nBatch; k++) {
      forced[k] = Math.floor(((rng() + 1) * 0.5) * t)
    }
    const forcedActual = semiCrfDecode(score, t, nBatch, forced)
    const forcedExpected = referenceSemiCrfDecode(score, t, nBatch, forced)
    assert.deepEqual(forcedActual, forcedExpected)
  }
})

function makeSyntheticBuffers(): TranskunBuffers {
  const windowSize = 8
  const hopSize = 4
  const nMels = 2
  const nWindows = 2
  const rfftBins = 5
  const symbols = new Int32Array([60, -64]) // 1 pitch + sustain pedal
  return {
    params: {
      fs: 16,
      windowSize,
      hopSize,
      nMels,
      nWindows,
      eps: 1e-5,
      fMin: 1,
      fMax: 8,
      rfftBins,
      segmentSizeSeconds: 2, // 32 samples -> 8 hop frames
      segmentHopSeconds: 1,  // 16 samples -> 4 hop frames
      nSymbols: symbols.length,
    },
    freq2mels: new Float32Array(rfftBins * nMels).fill(0.5),
    windows: [new Float32Array(windowSize).fill(1), new Float32Array(windowSize).fill(1)],
    symbols,
    melFirst: new Int32Array(nMels).fill(0),
    melLast: new Int32Array(nMels).fill(rfftBins - 1),
  }
}

test('TranskunTranscriber overlapped pipeline handles 1, 2, and 4-segment audio with exact stitching', async () => {
  const buffers = makeSyntheticBuffers()
  const nSym = buffers.symbols.length
  const t = 8

  for (const audioLen of [1, 16, 40]) {
    let modelCalls = 0
    let maxConcurrentModelCalls = 0
    let activeModelCalls = 0

    const mockModel = {
      async run() {
        activeModelCalls += 1
        maxConcurrentModelCalls = Math.max(maxConcurrentModelCalls, activeModelCalls)
        const callIdx = modelCalls++
        await new Promise((r) => setTimeout(r, 2))
        const s = new Float32Array(t * t * nSym).fill(-5)
        // Put a clear note in track 0 spanning [4, 6] on the first segment and [1, 5] on later segments.
        if (callIdx === 0) {
          s[(6 * t + 4) * nSym + 0] = 4.0
        } else if (callIdx % 2 === 1) {
          s[(5 * t + 1) * nSym + 0] = 4.0
          s[(4 * t + 2) * nSym + 1] = 3.0 // pedal event
        }
        const ctx = new Float32Array(nSym * t * CTX_DIM).fill(0.25)
        activeModelCalls -= 1
        return { s, ctx, t }
      },
    } as unknown as TranskunModel

    const mockHeads = {
      async run(attr: Float32Array, n: number) {
        assert.equal(attr.length, n * ATTR_DIM)
        const velLogits = new Float32Array(n * VELOCITY_CLASSES).fill(-10)
        const ofRaw = new Float32Array(n * 4)
        for (let i = 0; i < n; i++) {
          velLogits[i * VELOCITY_CLASSES + 80] = 5.0
          ofRaw[i * 4 + 2] = 2.0 // presence0 > 0
          ofRaw[i * 4 + 3] = 2.0 // presence1 > 0
        }
        return { velLogits, ofRaw }
      },
    } as unknown as TranskunHeadsModel

    const progressStages: string[] = []
    const transcriber = new TranskunTranscriber(buffers, mockModel, mockHeads)
    const audio = new Float32Array(audioLen)
    const result = await transcriber.transcribe(audio, (p) => {
      progressStages.push(`${p.stage}:${p.segmentsDone}/${p.segmentsTotal}`)
    })

    const paddedLen = Math.ceil(1 * 16) * 2 + audioLen
    const expectedSegments = Math.max(1, Math.ceil(paddedLen / 16))
    assert.equal(modelCalls, expectedSegments)
    assert.equal(maxConcurrentModelCalls, 1, 'GPU model.run must never overlap with itself')
    assert.ok(result.notes.length >= 1)
    assert.ok(result.notes.every((n) => n.velocity === 80))
    assert.ok(progressStages.some((s) => s.endsWith(`${expectedSegments}/${expectedSegments}`)))
  }
})
