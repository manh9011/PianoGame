import type { TranskunBuffers } from './buffers'
import { TranskunMelFrontEnd } from './melFrontEnd'
import {
  buildAttrMatrix,
  canTransferTypedArray,
  type MelResult,
  type TranskunWorkerRequest,
  type TranskunWorkerResponse,
  type ViterbiAndAttrResult,
} from './transkunWorkerShared'
import { semiCrfDecode } from './viterbi'

export {
  buildAttrMatrix,
  canTransferTypedArray,
  type MelResult,
  type TranskunWorkerRequest,
  type TranskunWorkerResponse,
  type ViterbiAndAttrResult,
}

interface PendingEntry {
  resolve: (value: TranskunWorkerResponse) => void
  reject: (err: Error) => void
}

class ManagedCpuWorker {
  private worker: Worker | null = null
  private nextId = 1
  private pending = new Map<number, PendingEntry>()
  private failed = false

  constructor(private readonly buffers: TranskunBuffers, private readonly initializeMel: boolean) {}

  private ensureWorker(): Worker {
    if (this.failed) {
      throw new Error('Transkun CPU worker is unavailable')
    }
    if (!this.worker) {
      this.worker = new Worker(new URL('../../workers/transkunCpuWorker.ts', import.meta.url), {
        type: 'module',
      })
      this.worker.onmessage = (event: MessageEvent<TranskunWorkerResponse>) => {
        const data = event.data
        const entry = this.pending.get(data.id)
        if (!entry) return
        this.pending.delete(data.id)
        if (!data.ok) {
          entry.reject(new Error(data.error))
        } else {
          entry.resolve(data)
        }
      }
      this.worker.onerror = (event) => {
        this.failed = true
        const err = new Error(event.message || 'Transkun CPU worker crashed')
        for (const entry of this.pending.values()) entry.reject(err)
        this.pending.clear()
        this.dispose()
      }
    }
    return this.worker
  }

  private initPromise: Promise<void> | null = null

  private ensureInit(): Promise<void> {
    if (!this.initializeMel) return Promise.resolve()
    if (!this.initPromise) {
      this.initPromise = this.send({ type: 'init', buffers: this.buffers }, []).then(() => undefined)
    }
    return this.initPromise
  }

  private send(
    payload:
      | { type: 'init'; buffers: TranskunBuffers }
      | { type: 'mel'; segment: Float32Array }
      | {
          type: 'viterbi'
          score: Float32Array
          ctx: Float32Array
          t: number
          nSym: number
          startPos: Int32Array
        },
    transfer: Transferable[]
  ): Promise<TranskunWorkerResponse> {
    const w = this.ensureWorker()
    const id = this.nextId++
    const message = { ...payload, id } as TranskunWorkerRequest
    return new Promise<TranskunWorkerResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      w.postMessage(message, transfer)
    })
  }

  async computeMel(segment: Float32Array): Promise<MelResult> {
    await this.ensureInit()
    const transfer: Transferable[] = canTransferTypedArray(segment) ? [segment.buffer] : []
    const res = await this.send({ type: 'mel', segment }, transfer)
    if (!res.ok || res.type !== 'mel') {
      throw new Error('Unexpected worker response for mel')
    }
    return { features: res.features, nFrame: res.nFrame }
  }

  async decodeViterbiAndAttr(
    score: Float32Array,
    ctx: Float32Array,
    t: number,
    nSym: number,
    startPos: Int32Array
  ): Promise<ViterbiAndAttrResult> {
    const startCopy = startPos.slice()
    const transferSet = new Set<ArrayBufferLike>()
    if (canTransferTypedArray(score)) transferSet.add(score.buffer)
    if (canTransferTypedArray(ctx)) transferSet.add(ctx.buffer)
    if (canTransferTypedArray(startCopy)) transferSet.add(startCopy.buffer)
    const res = await this.send(
      { type: 'viterbi', score, ctx, t, nSym, startPos: startCopy },
      Array.from(transferSet) as Transferable[]
    )
    if (!res.ok || res.type !== 'viterbi') {
      throw new Error('Unexpected worker response for viterbi')
    }
    return { intervals: res.intervals, attr: res.attr, nIntervals: res.nIntervals }
  }

  dispose(): void {
    const w = this.worker
    this.worker = null
    this.initPromise = null
    if (w) {
      w.terminate()
    }
    if (this.pending.size > 0) {
      const err = new Error('Transkun CPU worker disposed')
      for (const entry of this.pending.values()) entry.reject(err)
      this.pending.clear()
    }
  }
}

/**
 * Dual-worker CPU pool enabling 3-way overlap:
 * - melWorker computes mel features for segment k+1
 * - viterbiWorker decodes semi-CRF Viterbi + gathers attr for segment k-1
 * - WebGPU (main thread) runs transformer ONNX for segment k
 *
 * Automatically falls back to inline synchronous execution when Web Workers are unavailable
 * (e.g., Node.js tests) or fail to spawn.
 */
export class TranskunCpuPool {
  private readonly melWorker: ManagedCpuWorker | null
  private readonly viterbiWorker: ManagedCpuWorker | null
  private inlineMel: TranskunMelFrontEnd | null = null
  private useWorkers: boolean

  constructor(private readonly buffers: TranskunBuffers) {
    this.useWorkers = typeof Worker !== 'undefined'
    if (this.useWorkers) {
      this.melWorker = new ManagedCpuWorker(buffers, true)
      this.viterbiWorker = new ManagedCpuWorker(buffers, false)
    } else {
      this.melWorker = null
      this.viterbiWorker = null
    }
  }

  private getInlineMel(): TranskunMelFrontEnd {
    if (!this.inlineMel) this.inlineMel = new TranskunMelFrontEnd(this.buffers)
    return this.inlineMel
  }

  async computeMel(segment: Float32Array): Promise<MelResult> {
    if (this.useWorkers && this.melWorker) {
      try {
        return await this.melWorker.computeMel(segment)
      } catch (err) {
        console.warn('Transkun mel worker failed, falling back to inline CPU:', err)
        this.useWorkers = false
        this.melWorker.dispose()
        this.viterbiWorker?.dispose()
      }
    }
    const result = this.getInlineMel().compute(segment)
    await new Promise((r) => setTimeout(r, 0))
    return result
  }

  async decodeViterbiAndAttr(
    score: Float32Array,
    ctx: Float32Array,
    t: number,
    nSym: number,
    startPos: Int32Array
  ): Promise<ViterbiAndAttrResult> {
    if (this.useWorkers && this.viterbiWorker) {
      try {
        return await this.viterbiWorker.decodeViterbiAndAttr(score, ctx, t, nSym, startPos)
      } catch (err) {
        console.warn('Transkun viterbi worker failed, falling back to inline CPU:', err)
        this.useWorkers = false
        this.melWorker?.dispose()
        this.viterbiWorker.dispose()
      }
    }
    const intervals = semiCrfDecode(score, t, nSym, startPos)
    const { attr, nIntervals } = buildAttrMatrix(intervals, ctx, t, nSym)
    await new Promise((r) => setTimeout(r, 0))
    return { intervals, attr, nIntervals }
  }

  dispose(): void {
    this.melWorker?.dispose()
    this.viterbiWorker?.dispose()
  }
}
