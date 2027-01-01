import * as ort from 'onnxruntime-web'
import { ensureOrtWasmEnv } from '../transkun/onnxModel'
import {
  decodeYourMt3Rows,
  type YourMt3Note,
  type YourMt3Vocab,
} from './yourmt3Decoder'
import {
  packSpectrogramBatch,
  sliceYourMt3Segments,
  YOURMT3_ENC_FRAMES,
  YOURMT3_SPEC_BINS,
} from './yourmt3Spec'

export const YOURMT3_CACHE_NAME = 'pianogame-yourmt3-v1'
export const YOURMT3_WEB_BASE_URL = 'https://pianogame.vercel.app/models/yourmt3/'
export const YOURMT3_HF_BASE_URL =
  'https://huggingface.co/ONLY4DarkKnight/YourMT3-plus-onnx/resolve/main/'

const L_LAYERS = 8
const H = 6
const DK = 64
const T_ENC = YOURMT3_ENC_FRAMES // 110
const CH = 13
const MAX_LEN = 256
const EOS = 1

export type YourMt3LoadSource = 'local' | 'cache' | 'network'

export type YourMt3LoadProgress = (
  loadedBytes: number,
  totalBytes: number,
  source: YourMt3LoadSource,
) => void

export interface YourMt3TranscribeProgress {
  segmentsDone: number
  segmentsTotal: number
  stage: 'encoding' | 'decoding'
  fallbackMessage?: string
}

const WEBGPU_RECOVERABLE_ERROR_RE = /zero-sized tensor|ScatterND|\[WebGPU\]\s*Kernel/i
const MAX_CONSECUTIVE_WEBGPU_FALLBACKS = 4

export function isWebGpuRecoverableKernelError(err: unknown): boolean {
  if ((err as { name?: string })?.name === 'AbortError') return false
  const message = err instanceof Error ? err.message : String(err)
  return WEBGPU_RECOVERABLE_ERROR_RE.test(message)
}

interface ModelPartEntry {
  file: string
  bytes: number
}

interface YourMt3Manifest {
  vocabFile: string
  totalBytes: number
  encoder: {
    totalBytes: number
    parts: ModelPartEntry[]
  }
  decoder: {
    totalBytes: number
    parts: ModelPartEntry[]
  }
}

const DEFAULT_MANIFEST: YourMt3Manifest = {
  vocabFile: 'vocab.json',
  totalBytes: 190_204_152,
  encoder: {
    totalBytes: 97_415_964,
    parts: [
      { file: 'encoder.onnx.part0', bytes: 35_000_000 },
      { file: 'encoder.onnx.part1', bytes: 35_000_000 },
      { file: 'encoder.onnx.part2', bytes: 27_415_964 },
    ],
  },
  decoder: {
    totalBytes: 92_788_188,
    parts: [
      { file: 'decoder_step.onnx.part0', bytes: 35_000_000 },
      { file: 'decoder_step.onnx.part1', bytes: 35_000_000 },
      { file: 'decoder_step.onnx.part2', bytes: 22_788_188 },
    ],
  },
}

function disposeTensor(t: unknown): void {
  if (t && typeof (t as { dispose?: () => void }).dispose === 'function') {
    try {
      ;(t as { dispose: () => void }).dispose()
    } catch {
      // ignore double-dispose across backends
    }
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Transcription cancelled.', 'AbortError')
  }
}

function isHtmlResponse(res: Response): boolean {
  return (res.headers.get('content-type') || '').toLowerCase().includes('text/html')
}

async function readStreamInto(
  res: Response,
  target: Uint8Array,
  targetOffset: number,
  baseProgressBytes: number,
  totalBytes: number,
  source: YourMt3LoadSource,
  onProgress?: YourMt3LoadProgress,
  signal?: AbortSignal,
): Promise<number> {
  throwIfAborted(signal)
  if (!res.body) {
    const chunk = new Uint8Array(await res.arrayBuffer())
    throwIfAborted(signal)
    if (targetOffset + chunk.byteLength > target.byteLength) {
      throw new Error('YourMT3+ model chunk exceeded declared manifest size.')
    }
    target.set(chunk, targetOffset)
    onProgress?.(baseProgressBytes + chunk.byteLength, totalBytes, source)
    return chunk.byteLength
  }

  const reader = res.body.getReader()
  let written = 0
  try {
    for (;;) {
      throwIfAborted(signal)
      const { done, value } = await reader.read()
      throwIfAborted(signal)
      if (done) break
      if (value && value.byteLength > 0) {
        if (targetOffset + written + value.byteLength > target.byteLength) {
          throw new Error('YourMT3+ model chunk exceeded declared manifest size.')
        }
        target.set(value, targetOffset + written)
        written += value.byteLength
        onProgress?.(baseProgressBytes + written, totalBytes, source)
      }
    }
  } catch (err) {
    if (signal?.aborted) {
      void reader.cancel().catch(() => {})
    }
    throw err
  }
  return written
}

async function tryOpenCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined') return null
  try {
    return await caches.open(YOURMT3_CACHE_NAME)
  } catch {
    return null
  }
}

async function loadSplitOrRemoteBinary(
  baseUrl: string,
  parts: readonly ModelPartEntry[],
  expectedBytes: number,
  remoteFilename: string,
  progressOffset: number,
  totalBytes: number,
  onProgress?: YourMt3LoadProgress,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  throwIfAborted(signal)
  // 1. Try local chunked bundle first (zero network latency / web & offline PWA).
  const target = new Uint8Array(expectedBytes)
  let localOk = true
  let offset = 0
  for (const part of parts) {
    throwIfAborted(signal)
    const url = `${baseUrl}${part.file}`
    try {
      const res = await fetch(url, { signal })
      if (!res.ok || isHtmlResponse(res)) {
        localOk = false
        break
      }
      const written = await readStreamInto(
        res,
        target,
        offset,
        progressOffset + offset,
        totalBytes,
        'local',
        onProgress,
        signal,
      )
      offset += written
    } catch (err) {
      if (signal?.aborted || (err as { name?: string })?.name === 'AbortError') {
        throw err
      }
      localOk = false
      break
    }
  }
  if (localOk && offset === expectedBytes) {
    return target
  }

  throwIfAborted(signal)
  const cache = await tryOpenCache()

  // 2. Primary remote host: pianogame.vercel.app chunked bundle (with Cache API).
  let webOk = true
  let webOffset = 0
  for (const part of parts) {
    throwIfAborted(signal)
    const partUrl = `${YOURMT3_WEB_BASE_URL}${part.file}`
    try {
      if (cache) {
        const cachedPart = await cache.match(partUrl)
        if (cachedPart && cachedPart.ok && !isHtmlResponse(cachedPart)) {
          const written = await readStreamInto(
            cachedPart,
            target,
            webOffset,
            progressOffset + webOffset,
            totalBytes,
            'cache',
            onProgress,
            signal,
          )
          webOffset += written
          continue
        }
      }
      const netRes = await fetch(partUrl, { signal })
      if (!netRes.ok || isHtmlResponse(netRes)) {
        webOk = false
        break
      }
      const partStart = webOffset
      const written = await readStreamInto(
        netRes,
        target,
        partStart,
        progressOffset + partStart,
        totalBytes,
        'network',
        onProgress,
        signal,
      )
      webOffset += written
      if (cache && written > 0) {
        try {
          const partSlice = target.slice(partStart, partStart + written)
          await cache.put(
            partUrl,
            new Response(partSlice.buffer, {
              headers: {
                'Content-Type': 'application/octet-stream',
                'Content-Length': String(partSlice.byteLength),
              },
            }),
          )
        } catch {
          // Quota errors must not fail download.
        }
      }
    } catch (err) {
      if (signal?.aborted || (err as { name?: string })?.name === 'AbortError') {
        throw err
      }
      webOk = false
      break
    }
  }
  if (webOk && webOffset === expectedBytes) {
    return target
  }

  throwIfAborted(signal)
  // 3. Secondary fallback: Cache API / HuggingFace full file download.
  const remoteUrl = `${YOURMT3_HF_BASE_URL}${remoteFilename}`
  if (cache) {
    const cached = await cache.match(remoteUrl)
    if (cached && cached.ok && !isHtmlResponse(cached)) {
      const buf = new Uint8Array(expectedBytes)
      const written = await readStreamInto(
        cached,
        buf,
        0,
        progressOffset,
        totalBytes,
        'cache',
        onProgress,
        signal,
      )
      if (written === expectedBytes) return buf
    }
  }

  const netRes = await fetch(remoteUrl, { signal })
  if (!netRes.ok) {
    throw new Error(`Failed to fetch YourMT3+ ${remoteFilename} (${netRes.status})`)
  }
  const netBuf = new Uint8Array(expectedBytes)
  const written = await readStreamInto(
    netRes,
    netBuf,
    0,
    progressOffset,
    totalBytes,
    'network',
    onProgress,
    signal,
  )
  if (written !== expectedBytes) {
    throw new Error(`Incomplete download for ${remoteFilename}: ${written}/${expectedBytes} bytes.`)
  }
  if (cache) {
    try {
      const copy = netBuf.slice()
      await cache.put(
        remoteUrl,
        new Response(copy.buffer, {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(copy.byteLength),
          },
        }),
      )
    } catch {
      // Quota errors must not fail download.
    }
  }
  return netBuf
}

async function loadVocab(baseUrl: string, vocabFile: string, signal?: AbortSignal): Promise<YourMt3Vocab> {
  throwIfAborted(signal)
  try {
    const res = await fetch(`${baseUrl}${vocabFile}`, { signal })
    if (res.ok && !isHtmlResponse(res)) return (await res.json()) as YourMt3Vocab
  } catch (err) {
    if (signal?.aborted || (err as { name?: string })?.name === 'AbortError') {
      throw err
    }
    // fall through to web host fallback
  }

  const cache = await tryOpenCache()
  const webUrl = `${YOURMT3_WEB_BASE_URL}${vocabFile}`
  try {
    if (cache) {
      const cached = await cache.match(webUrl)
      if (cached && cached.ok && !isHtmlResponse(cached)) {
        return (await cached.json()) as YourMt3Vocab
      }
    }
    const webRes = await fetch(webUrl, { signal })
    if (webRes.ok && !isHtmlResponse(webRes)) {
      const text = await webRes.text()
      const parsed = JSON.parse(text) as YourMt3Vocab
      if (cache) {
        try {
          await cache.put(
            webUrl,
            new Response(text, { headers: { 'Content-Type': 'application/json' } }),
          )
        } catch {
          // ignore cache quota errors
        }
      }
      return parsed
    }
  } catch (err) {
    if (signal?.aborted || (err as { name?: string })?.name === 'AbortError') {
      throw err
    }
    // fall through to HF fallback
  }

  const remoteUrl = `${YOURMT3_HF_BASE_URL}${vocabFile}`
  if (cache) {
    const cached = await cache.match(remoteUrl)
    if (cached && cached.ok && !isHtmlResponse(cached)) {
      return (await cached.json()) as YourMt3Vocab
    }
  }
  const remoteRes = await fetch(remoteUrl, { signal })
  if (!remoteRes.ok) {
    throw new Error(`Failed to load YourMT3+ vocab.json (${remoteRes.status})`)
  }
  const text = await remoteRes.text()
  const parsed = JSON.parse(text) as YourMt3Vocab
  if (cache) {
    try {
      await cache.put(
        remoteUrl,
        new Response(text, { headers: { 'Content-Type': 'application/json' } }),
      )
    } catch {
      // ignore cache quota errors
    }
  }
  return parsed
}

async function loadManifest(baseUrl: string, signal?: AbortSignal): Promise<YourMt3Manifest> {
  throwIfAborted(signal)
  try {
    const res = await fetch(`${baseUrl}manifest.json`, { signal })
    if (res.ok && !isHtmlResponse(res)) {
      const json = (await res.json()) as YourMt3Manifest
      if (json?.encoder?.parts?.length && json?.decoder?.parts?.length) {
        return json
      }
    }
  } catch (err) {
    if (signal?.aborted || (err as { name?: string })?.name === 'AbortError') {
      throw err
    }
    // fall through to web host fallback
  }

  const cache = await tryOpenCache()
  const webUrl = `${YOURMT3_WEB_BASE_URL}manifest.json`
  try {
    if (cache) {
      const cached = await cache.match(webUrl)
      if (cached && cached.ok && !isHtmlResponse(cached)) {
        const json = (await cached.json()) as YourMt3Manifest
        if (json?.encoder?.parts?.length && json?.decoder?.parts?.length) {
          return json
        }
      }
    }
    const webRes = await fetch(webUrl, { signal })
    if (webRes.ok && !isHtmlResponse(webRes)) {
      const text = await webRes.text()
      const json = JSON.parse(text) as YourMt3Manifest
      if (json?.encoder?.parts?.length && json?.decoder?.parts?.length) {
        if (cache) {
          try {
            await cache.put(
              webUrl,
              new Response(text, { headers: { 'Content-Type': 'application/json' } }),
            )
          } catch {
            // ignore cache quota errors
          }
        }
        return json
      }
    }
  } catch (err) {
    if (signal?.aborted || (err as { name?: string })?.name === 'AbortError') {
      throw err
    }
    // fall back to built-in default manifest
  }
  return DEFAULT_MANIFEST
}

export class YourMt3Model {
  private encoderSession: ort.InferenceSession | null = null
  private wasmEncoderFallbackSession: ort.InferenceSession | null = null
  private decoderSession: ort.InferenceSession | null = null
  private normalizedBase = ''
  private manifest: YourMt3Manifest | null = null
  public encoderProvider: 'webgpu' | 'wasm' = 'wasm'
  public readonly decoderProvider = 'wasm' as const
  public vocab: YourMt3Vocab | null = null

  constructor(private readonly baseUrl: string) {}

  async load(onProgress?: YourMt3LoadProgress, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal)
    await ensureOrtWasmEnv()
    const normalizedBase = this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`
    const manifest = await loadManifest(normalizedBase, signal)
    const vocab = await loadVocab(normalizedBase, manifest.vocabFile || 'vocab.json', signal)
    this.normalizedBase = normalizedBase
    this.manifest = manifest
    this.vocab = vocab

    const totalBytes = manifest.totalBytes || (manifest.encoder.totalBytes + manifest.decoder.totalBytes)

    let encoderBytes: Uint8Array | null = await loadSplitOrRemoteBinary(
      normalizedBase,
      manifest.encoder.parts,
      manifest.encoder.totalBytes,
      'encoder.onnx',
      0,
      totalBytes,
      onProgress,
      signal,
    )

    let decoderBytes: Uint8Array | null = await loadSplitOrRemoteBinary(
      normalizedBase,
      manifest.decoder.parts,
      manifest.decoder.totalBytes,
      'decoder_step.onnx',
      manifest.encoder.totalBytes,
      totalBytes,
      onProgress,
      signal,
    )

    throwIfAborted(signal)

    // Encoder: WebGPU ('all') is ~4x faster than WASM; fallback cleanly to WASM.
    let encSess: ort.InferenceSession | null = null
    if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
      try {
        encSess = await ort.InferenceSession.create(encoderBytes, {
          executionProviders: ['webgpu'],
          graphOptimizationLevel: 'all',
        })
        this.encoderProvider = 'webgpu'
      } catch (err) {
        console.warn('[YourMT3+] WebGPU encoder init failed, falling back to WASM:', err)
      }
    }
    if (!encSess) {
      try {
        encSess = await ort.InferenceSession.create(encoderBytes, {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all',
        })
      } catch {
        encSess = await ort.InferenceSession.create(encoderBytes, {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'basic',
        })
      }
      this.encoderProvider = 'wasm'
    }
    // Release raw encoder bytes (~97 MB) immediately after session creation.
    encoderBytes = null

    // Decoder: ALWAYS pin to WASM (6.7x faster than WebGPU for tiny autoregressive steps).
    let decSess: ort.InferenceSession
    try {
      decSess = await ort.InferenceSession.create(decoderBytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      })
    } catch {
      decSess = await ort.InferenceSession.create(decoderBytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'basic',
      })
    }
    decoderBytes = null

    this.encoderSession = encSess
    this.decoderSession = decSess
  }

  private async ensureWasmEncoderFallback(signal?: AbortSignal): Promise<ort.InferenceSession> {
    throwIfAborted(signal)
    if (this.wasmEncoderFallbackSession) return this.wasmEncoderFallbackSession

    await ensureOrtWasmEnv()
    const normalizedBase = this.normalizedBase || (this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`)
    const manifest = this.manifest ?? await loadManifest(normalizedBase, signal)
    this.normalizedBase = normalizedBase
    this.manifest = manifest

    let encoderBytes: Uint8Array | null = await loadSplitOrRemoteBinary(
      normalizedBase,
      manifest.encoder.parts,
      manifest.encoder.totalBytes,
      'encoder.onnx',
      0,
      manifest.encoder.totalBytes,
      undefined,
      signal,
    )
    throwIfAborted(signal)

    let sess: ort.InferenceSession
    try {
      sess = await ort.InferenceSession.create(encoderBytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      })
    } catch {
      sess = await ort.InferenceSession.create(encoderBytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'basic',
      })
    }
    encoderBytes = null
    this.wasmEncoderFallbackSession = sess
    return sess
  }

  private async decodeBatch(
    stepSess: ort.InferenceSession,
    ckInit: Float32Array[],
    cvInit: Float32Array[],
    totalRowsInit: number,
    signal?: AbortSignal,
  ): Promise<number[][]> {
    const out: number[][] = Array.from({ length: totalRowsInit }, () => [])
    let alive = Array.from({ length: totalRowsInit }, (_, i) => i)
    let ck = ckInit
    let cv = cvInit
    let S = 64
    let pk: Float32Array[] = Array.from({ length: L_LAYERS }, () => new Float32Array(totalRowsInit * H * DK * S))
    let pv: Float32Array[] = Array.from({ length: L_LAYERS }, () => new Float32Array(totalRowsInit * H * S * DK))
    let ids = new BigInt64Array(totalRowsInit) // initialized to BOS = 0

    for (let pos = 0; pos < MAX_LEN; pos += 1) {
      throwIfAborted(signal)
      const curN = alive.length
      if (pos >= S) {
        const S2 = S * 2
        const rowsK = curN * H * DK
        const rowsV = curN * H
        for (let i = 0; i < L_LAYERS; i += 1) {
          const npk = new Float32Array(curN * H * DK * S2)
          const npv = new Float32Array(curN * H * S2 * DK)
          const oldK = pk[i]
          const oldV = pv[i]
          for (let r = 0; r < rowsK; r += 1) {
            npk.set(oldK.subarray(r * S, r * S + S), r * S2)
          }
          for (let r = 0; r < rowsV; r += 1) {
            npv.set(oldV.subarray(r * S * DK, (r + 1) * S * DK), r * S2 * DK)
          }
          pk[i] = npk
          pv[i] = npv
        }
        S = S2
      }

      const feeds: Record<string, ort.Tensor> = {
        ids: new ort.Tensor('int64', ids, [curN]),
        pos: new ort.Tensor('int64', BigInt64Array.from([BigInt(pos)]), [1]),
      }
      for (let i = 0; i < L_LAYERS; i += 1) {
        feeds[`pk_${i}`] = new ort.Tensor('float32', pk[i], [curN, H, DK, S])
        feeds[`pv_${i}`] = new ort.Tensor('float32', pv[i], [curN, H, S, DK])
        feeds[`ck_${i}`] = new ort.Tensor('float32', ck[i], [curN, H, DK, T_ENC])
        feeds[`cv_${i}`] = new ort.Tensor('float32', cv[i], [curN, H, T_ENC, DK])
      }

      const res = await stepSess.run(feeds)
      const nxtTensor = res['next_id']
      const nxt = nxtTensor.data as BigInt64Array

      for (let i = 0; i < L_LAYERS; i += 1) {
        const nk = res[`nk_${i}`].data as Float32Array
        const nv = res[`nv_${i}`].data as Float32Array
        const pki = pk[i]
        const pvi = pv[i]
        for (let b = 0; b < curN; b += 1) {
          for (let h = 0; h < H; h += 1) {
            const srcBase = (b * H + h) * DK
            const dstKBase = (b * H + h) * DK * S + pos
            const dstVBase = ((b * H + h) * S + pos) * DK
            for (let d = 0; d < DK; d += 1) {
              pki[dstKBase + d * S] = nk[srcBase + d]
              pvi[dstVBase + d] = nv[srcBase + d]
            }
          }
        }
      }

      const keepIdx: number[] = []
      const nextToks: bigint[] = []
      for (let j = 0; j < curN; j += 1) {
        const tokBig = nxt[j]
        const tok = Number(tokBig)
        out[alive[j]].push(tok)
        // Rule from ort_infer.py: do NOT treat EOS at pos === 0 as done.
        if (!(pos >= 1 && tok === EOS)) {
          keepIdx.push(j)
          nextToks.push(tokBig)
        }
      }

      for (const tensor of Object.values(res)) {
        disposeTensor(tensor)
      }
      throwIfAborted(signal)

      if (keepIdx.length === 0) break

      ids = BigInt64Array.from(nextToks)
      if (keepIdx.length < curN) {
        const newN = keepIdx.length
        const newAlive = keepIdx.map(j => alive[j])
        const ckRow = H * DK * T_ENC
        const cvRow = H * T_ENC * DK
        const pkRow = H * DK * S
        const pvRow = H * S * DK
        for (let i = 0; i < L_LAYERS; i += 1) {
          const nck = new Float32Array(newN * ckRow)
          const ncv = new Float32Array(newN * cvRow)
          const npk = new Float32Array(newN * pkRow)
          const npv = new Float32Array(newN * pvRow)
          const oldCk = ck[i]
          const oldCv = cv[i]
          const oldPk = pk[i]
          const oldPv = pv[i]
          for (let k = 0; k < newN; k += 1) {
            const j = keepIdx[k]
            nck.set(oldCk.subarray(j * ckRow, (j + 1) * ckRow), k * ckRow)
            ncv.set(oldCv.subarray(j * cvRow, (j + 1) * cvRow), k * cvRow)
            npk.set(oldPk.subarray(j * pkRow, (j + 1) * pkRow), k * pkRow)
            npv.set(oldPv.subarray(j * pvRow, (j + 1) * pvRow), k * pvRow)
          }
          ck[i] = nck
          cv[i] = ncv
          pk[i] = npk
          pv[i] = npv
        }
        alive = newAlive
      }
    }

    return out
  }

  async transcribeAudio(
    audio16k: Float32Array,
    onProgress?: (p: YourMt3TranscribeProgress) => void,
    signal?: AbortSignal,
  ): Promise<YourMt3Note[]> {
    throwIfAborted(signal)
    if (!this.encoderSession || !this.decoderSession || !this.vocab) {
      throw new Error('YourMT3+ model is not loaded.')
    }

    const segments = sliceYourMt3Segments(audio16k)
    const nSeg = segments.length
    const allRows: number[][][] = []
    let useWasmForRemainder = false
    let consecutiveWebGpuFallbacks = 0

    for (let i = 0; i < nSeg; ) {
      throwIfAborted(signal)
      const curBatchSize = (this.encoderProvider === 'webgpu' && !useWasmForRemainder) ? 2 : 1
      const batchSegs = segments.slice(i, Math.min(i + curBatchSize, nSeg))
      const curB = batchSegs.length
      const specData = packSpectrogramBatch(batchSegs)

      onProgress?.({ segmentsDone: i, segmentsTotal: nSeg, stage: 'encoding' })
      let encOut: ort.InferenceSession.OnnxValueMapType
      if (this.encoderProvider === 'webgpu' && !useWasmForRemainder) {
        const specTensor = new ort.Tensor('float32', specData, [curB, YOURMT3_ENC_FRAMES, YOURMT3_SPEC_BINS])
        let encTensorDisposed = false
        try {
          encOut = await this.encoderSession.run({ spec: specTensor })
          consecutiveWebGpuFallbacks = 0
        } catch (err) {
          disposeTensor(specTensor)
          encTensorDisposed = true
          if (!signal?.aborted && isWebGpuRecoverableKernelError(err)) {
            consecutiveWebGpuFallbacks += 1
            const switchRemainder = consecutiveWebGpuFallbacks >= MAX_CONSECUTIVE_WEBGPU_FALLBACKS
            if (switchRemainder) {
              useWasmForRemainder = true
            }
            const msg = switchRemainder
              ? `WebGPU ScatterND empty-expert error on segment ${i + 1}/${nSeg} — retrying on WASM and switching remaining segments to WASM ...`
              : `WebGPU ScatterND empty-expert error on segment ${i + 1}/${nSeg} — retrying batch on WASM ...`
            console.warn('[YourMT3+]', msg, err)
            onProgress?.({
              segmentsDone: i,
              segmentsTotal: nSeg,
              stage: 'encoding',
              fallbackMessage: msg,
            })
            const wasmEnc = await this.ensureWasmEncoderFallback(signal)
            const fallbackSpecTensor = new ort.Tensor('float32', specData, [curB, YOURMT3_ENC_FRAMES, YOURMT3_SPEC_BINS])
            try {
              encOut = await wasmEnc.run({ spec: fallbackSpecTensor })
            } finally {
              disposeTensor(fallbackSpecTensor)
            }
          } else {
            throw err
          }
        } finally {
          if (!encTensorDisposed) {
            disposeTensor(specTensor)
          }
        }
      } else if (useWasmForRemainder) {
        const wasmEnc = await this.ensureWasmEncoderFallback(signal)
        const specTensor = new ort.Tensor('float32', specData, [curB, YOURMT3_ENC_FRAMES, YOURMT3_SPEC_BINS])
        try {
          encOut = await wasmEnc.run({ spec: specTensor })
        } finally {
          disposeTensor(specTensor)
        }
      } else {
        const specTensor = new ort.Tensor('float32', specData, [curB, YOURMT3_ENC_FRAMES, YOURMT3_SPEC_BINS])
        try {
          encOut = await this.encoderSession.run({ spec: specTensor })
        } finally {
          disposeTensor(specTensor)
        }
      }

      const ck: Float32Array[] = []
      const cv: Float32Array[] = []
      for (let l = 0; l < L_LAYERS; l += 1) {
        ck.push(new Float32Array(encOut[`ck_${l}`].data as Float32Array))
        cv.push(new Float32Array(encOut[`cv_${l}`].data as Float32Array))
      }
      for (const tensor of Object.values(encOut)) {
        disposeTensor(tensor)
      }
      throwIfAborted(signal)

      onProgress?.({ segmentsDone: i, segmentsTotal: nSeg, stage: 'decoding' })
      const rows = await this.decodeBatch(this.decoderSession, ck, cv, curB * CH, signal)
      throwIfAborted(signal)
      for (let b = 0; b < curB; b += 1) {
        allRows.push(rows.slice(b * CH, (b + 1) * CH))
      }

      i += curB
      onProgress?.({
        segmentsDone: Math.min(nSeg, i),
        segmentsTotal: nSeg,
        stage: 'decoding',
      })
      await new Promise(resolve => setTimeout(resolve, 0))
    }

    return decodeYourMt3Rows(allRows, this.vocab)
  }

  async dispose(): Promise<void> {
    if (this.encoderSession) {
      await this.encoderSession.release().catch(() => {})
      this.encoderSession = null
    }
    if (this.wasmEncoderFallbackSession) {
      await this.wasmEncoderFallbackSession.release().catch(() => {})
      this.wasmEncoderFallbackSession = null
    }
    if (this.decoderSession) {
      await this.decoderSession.release().catch(() => {})
      this.decoderSession = null
    }
  }
}
