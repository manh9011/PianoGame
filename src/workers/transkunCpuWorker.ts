import { TranskunMelFrontEnd } from '../modules/transkun/melFrontEnd'
import {
  buildAttrMatrix,
  canTransferTypedArray,
  type TranskunWorkerRequest,
  type TranskunWorkerResponse,
} from '../modules/transkun/transkunWorkerShared'
import { semiCrfDecode } from '../modules/transkun/viterbi'

let melFrontEnd: TranskunMelFrontEnd | null = null

self.onmessage = (event: MessageEvent<TranskunWorkerRequest>) => {
  const msg = event.data
  try {
    if (msg.type === 'init') {
      melFrontEnd = new TranskunMelFrontEnd(msg.buffers)
      const res: TranskunWorkerResponse = { id: msg.id, ok: true, type: 'init' }
      self.postMessage(res)
      return
    }

    if (msg.type === 'mel') {
      if (!melFrontEnd) {
        throw new Error('Transkun mel front-end was not initialized before mel request')
      }
      const { features, nFrame } = melFrontEnd.compute(msg.segment)
      const res: TranskunWorkerResponse = { id: msg.id, ok: true, type: 'mel', features, nFrame }
      const transfer: Transferable[] = canTransferTypedArray(features) ? [features.buffer] : []
      ;(self as unknown as Worker).postMessage(res, transfer)
      return
    }

    if (msg.type === 'viterbi') {
      const intervals = semiCrfDecode(msg.score, msg.t, msg.nSym, msg.startPos)
      const { attr, nIntervals } = buildAttrMatrix(intervals, msg.ctx, msg.t, msg.nSym)
      const res: TranskunWorkerResponse = {
        id: msg.id,
        ok: true,
        type: 'viterbi',
        intervals,
        attr,
        nIntervals,
      }
      const transfer: Transferable[] = canTransferTypedArray(attr) ? [attr.buffer] : []
      ;(self as unknown as Worker).postMessage(res, transfer)
      return
    }
  } catch (err) {
    const res: TranskunWorkerResponse = {
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
    self.postMessage(res)
  }
}
