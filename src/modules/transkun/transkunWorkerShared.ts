import type { TranskunBuffers } from './buffers'
import { ATTR_DIM, CTX_DIM } from './params'
import type { Interval } from './viterbi'

export interface MelResult {
  features: Float32Array
  nFrame: number
}

export interface ViterbiAndAttrResult {
  intervals: Interval[][]
  attr: Float32Array
  nIntervals: number
}

export type TranskunWorkerRequest =
  | { id: number; type: 'init'; buffers: TranskunBuffers }
  | { id: number; type: 'mel'; segment: Float32Array }
  | {
      id: number
      type: 'viterbi'
      score: Float32Array
      ctx: Float32Array
      t: number
      nSym: number
      startPos: Int32Array
    }

export type TranskunWorkerResponse =
  | { id: number; ok: true; type: 'init' }
  | { id: number; ok: true; type: 'mel'; features: Float32Array; nFrame: number }
  | {
      id: number
      ok: true
      type: 'viterbi'
      intervals: Interval[][]
      attr: Float32Array
      nIntervals: number
    }
  | { id: number; ok: false; error: string }

/**
 * Pure helper to gather [nIntervals, ATTR_DIM] features from the ONNX context tensor
 * for every decoded semi-CRF interval. Shared between worker and inline fallback.
 */
export function buildAttrMatrix(
  intervals: Interval[][],
  ctx: Float32Array,
  t: number,
  nSym: number
): { attr: Float32Array; nIntervals: number } {
  let nIntervals = 0
  for (let track = 0; track < nSym; track++) nIntervals += intervals[track].length

  const attr = new Float32Array(nIntervals * ATTR_DIM)
  let row = 0
  for (let track = 0; track < nSym; track++) {
    for (const iv of intervals[track]) {
      const baseA = (track * t + iv.begin) * CTX_DIM
      const baseB = (track * t + iv.end) * CTX_DIM
      const o = row * ATTR_DIM
      for (let d = 0; d < CTX_DIM; d++) {
        const a = ctx[baseA + d]
        const b = ctx[baseB + d]
        attr[o + d] = a
        attr[o + CTX_DIM + d] = b
        attr[o + 2 * CTX_DIM + d] = a * b
      }
      row++
    }
  }

  return { attr, nIntervals }
}

/**
 * Only transfer standalone ArrayBuffers. Never transfer views into Emscripten WASM heap
 * or SharedArrayBuffers (which would fail or neuter shared memory).
 */
export function canTransferTypedArray(view: ArrayBufferView): boolean {
  if (typeof SharedArrayBuffer !== 'undefined' && view.buffer instanceof SharedArrayBuffer) {
    return false
  }
  return view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
}
