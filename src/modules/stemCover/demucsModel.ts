import * as ort from 'onnxruntime-web'
import { ensureOrtWasmEnv } from '../transkun/onnxModel'
import { istft, reflectPad, stft } from './demucsFft'

export const DEMUCS_STEM_NAMES = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as const
export type DemucsStemName = (typeof DEMUCS_STEM_NAMES)[number]

export const DEMUCS_SAMPLE_RATE = 44100
export const DEMUCS_SEGMENT_SAMPLES = 343980 // 7.8s @ 44.1 kHz
export const DEMUCS_OVERLAP = Math.floor(DEMUCS_SEGMENT_SAMPLES / 4) // 85995
export const DEMUCS_STRIDE = DEMUCS_SEGMENT_SAMPLES - DEMUCS_OVERLAP // 257985
export const DEMUCS_FFT_SIZE = 4096
export const DEMUCS_HOP_SIZE = 1024
export const DEMUCS_SPEC_BINS = 2048
export const DEMUCS_SPEC_FRAMES = 336

export const DEMUCS_MODEL_FILENAME = 'htdemucs_6s.onnx'
export const DEMUCS_MANIFEST_FILENAME = 'manifest.json'
export const DEMUCS_EXTERNAL_DATA_PATH = 'htdemucs_6s.onnx.data'
export const DEMUCS_CACHE_NAME = 'pianogame-demucs-6s-v1'
export const DEMUCS_WEB_BASE_URL = 'https://pianogame.vercel.app/models/demucs/'
export const DEMUCS_HF_BASE_URL =
  'https://huggingface.co/mixandmasterengineers/htdemucs-6s-onnx/resolve/main/'

const DEFAULT_PARTS: ReadonlyArray<{ file: string; bytes: number }> = [
  { file: 'htdemucs_6s.onnx.data.part0', bytes: 30_000_000 },
  { file: 'htdemucs_6s.onnx.data.part1', bytes: 30_000_000 },
  { file: 'htdemucs_6s.onnx.data.part2', bytes: 30_000_000 },
  { file: 'htdemucs_6s.onnx.data.part3', bytes: 23_010_688 },
]
const DEFAULT_WEIGHTS_BYTES = 113_010_688
const DEFAULT_TOTAL_BYTES = 115_505_243

const SPEC_CENTER_PAD = DEMUCS_FFT_SIZE >> 1 // 2048
const SPEC_PAD_LEFT = Math.floor(DEMUCS_HOP_SIZE / 2) * 3 // 1536
const SPEC_FRAME_OFFSET = 2
const PADDED_SPEC_BINS = DEMUCS_SPEC_BINS + 1 // 2049
const PADDED_SPEC_FRAMES = DEMUCS_SPEC_FRAMES + 4 // 340
const ISTFT_TOTAL_OFFSET = SPEC_CENTER_PAD + SPEC_PAD_LEFT // 3584
const ISTFT_LENGTH = (PADDED_SPEC_FRAMES - 1) * DEMUCS_HOP_SIZE + DEMUCS_FFT_SIZE

export interface DemucsManifest {
  graphFile: string
  externalDataPath: string
  totalBytes: number
  weightsBytes: number
  parts: Array<{ file: string; bytes: number }>
}

interface DemucsBundle {
  graphBytes: Uint8Array
  externalDataPath: string
  weightsBytes: Uint8Array
}

export type DemucsLoadSource = 'local' | 'cache' | 'network'

export type DemucsDownloadProgress = (
  loadedBytes: number,
  totalBytes: number,
  source: DemucsLoadSource,
) => void

function buildOverlapWindow(length: number, overlap: number): Float32Array {
  const window = new Float32Array(length)
  window.fill(1)
  if (overlap > 1) {
    const denom = overlap - 1
    for (let i = 0; i < overlap; i += 1) {
      const fade = i / denom
      window[i] = fade
      window[length - 1 - i] = fade
    }
  }
  return window
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Transcription cancelled.', 'AbortError')
  }
}

async function readResponseInto(
  res: Response,
  target: Uint8Array | null,
  startOffset: number,
  totalBytes: number,
  source: DemucsLoadSource,
  onProgress?: DemucsDownloadProgress,
  signal?: AbortSignal,
): Promise<{ bytes: Uint8Array; written: number }> {
  throwIfAborted(signal)
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer())
    throwIfAborted(signal)
    if (target) {
      if (startOffset + buf.byteLength > target.byteLength) {
        throw new Error('HTDemucs external data exceeded declared manifest size.')
      }
      target.set(buf, startOffset)
    }
    onProgress?.(startOffset + buf.byteLength, Math.max(totalBytes, startOffset + buf.byteLength), source)
    return { bytes: buf, written: buf.byteLength }
  }

  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let written = 0
  try {
    for (;;) {
      throwIfAborted(signal)
      const { done, value } = await reader.read()
      throwIfAborted(signal)
      if (done) break
      if (value && value.byteLength > 0) {
        if (target) {
          if (startOffset + written + value.byteLength > target.byteLength) {
            throw new Error('HTDemucs external data exceeded declared manifest size.')
          }
          target.set(value, startOffset + written)
        } else {
          chunks.push(value)
        }
        written += value.byteLength
        onProgress?.(startOffset + written, Math.max(totalBytes, startOffset + written), source)
      }
    }
  } catch (err) {
    if (signal?.aborted) {
      void reader.cancel().catch(() => {})
    }
    throw err
  }

  if (target) {
    return { bytes: target, written }
  }
  const combined = new Uint8Array(written)
  let off = 0
  for (const ch of chunks) {
    combined.set(ch, off)
    off += ch.byteLength
  }
  return { bytes: combined, written }
}

function prepareChunkInputs(
  segLeft: Float32Array,
  segRight: Float32Array,
): { waveform: Float32Array; magSpec: Float32Array } {
  const le = Math.ceil(DEMUCS_SEGMENT_SAMPLES / DEMUCS_HOP_SIZE)
  const padRight = SPEC_PAD_LEFT + le * DEMUCS_HOP_SIZE - DEMUCS_SEGMENT_SAMPLES

  const stftLeft = stft(
    reflectPad(reflectPad(segLeft, SPEC_PAD_LEFT, padRight), SPEC_CENTER_PAD, SPEC_CENTER_PAD),
    DEMUCS_FFT_SIZE,
    DEMUCS_HOP_SIZE,
  )
  const stftRight = stft(
    reflectPad(reflectPad(segRight, SPEC_PAD_LEFT, padRight), SPEC_CENTER_PAD, SPEC_CENTER_PAD),
    DEMUCS_FFT_SIZE,
    DEMUCS_HOP_SIZE,
  )

  const planeSize = DEMUCS_SPEC_BINS * DEMUCS_SPEC_FRAMES
  const magSpec = new Float32Array(4 * planeSize)
  const srcBins = stftLeft.numBins

  for (let f = 0; f < DEMUCS_SPEC_FRAMES; f += 1) {
    const srcFrameOffset = (f + SPEC_FRAME_OFFSET) * srcBins
    for (let b = 0; b < DEMUCS_SPEC_BINS; b += 1) {
      const srcIdx = srcFrameOffset + b
      const dstIdx = b * DEMUCS_SPEC_FRAMES + f
      magSpec[dstIdx] = stftLeft.real[srcIdx]
      magSpec[planeSize + dstIdx] = stftLeft.imag[srcIdx]
      magSpec[2 * planeSize + dstIdx] = stftRight.real[srcIdx]
      magSpec[3 * planeSize + dstIdx] = stftRight.imag[srcIdx]
    }
  }

  const waveform = new Float32Array(2 * DEMUCS_SEGMENT_SAMPLES)
  waveform.set(segLeft, 0)
  waveform.set(segRight, DEMUCS_SEGMENT_SAMPLES)
  return { waveform, magSpec }
}

/**
 * Runs MIT-licensed `mixandmasterengineers/htdemucs-6s-onnx` (6 separate stems:
 * drums / bass / other / vocals / guitar / piano) in the browser via onnxruntime-web.
 *
 * Because STFT/iSTFT run in pure TypeScript outside the ONNX graph, WebGPU runs
 * cleanly and accurately (~6.8s per 7.8s chunk, bit-matched to WASM reconRMSE ~0.0238).
 */
export class DemucsModel {
  private session: ort.InferenceSession | null = null
  private fallbackBundle: DemucsBundle | null = null
  private readonly localBaseUrl: string
  public activeProvider: 'webgpu' | 'wasm' = 'wasm'

  constructor(localBaseUrl: string) {
    this.localBaseUrl = localBaseUrl.endsWith('/') ? localBaseUrl : `${localBaseUrl}/`
  }

  private sessionOptions(provider: 'webgpu' | 'wasm', bundle: DemucsBundle): ort.InferenceSession.SessionOptions {
    return {
      executionProviders: [provider],
      graphOptimizationLevel: provider === 'webgpu' ? 'all' : 'basic',
      externalData: [
        {
          path: bundle.externalDataPath,
          data: bundle.weightsBytes,
        },
      ],
    }
  }

  private async loadLocalBundle(
    onProgress?: DemucsDownloadProgress,
    signal?: AbortSignal,
  ): Promise<DemucsBundle | null> {
    throwIfAborted(signal)
    try {
      const res = await fetch(`${this.localBaseUrl}${DEMUCS_MANIFEST_FILENAME}`, { signal })
      if (!res.ok) return null
      const contentType = (res.headers.get('content-type') || '').toLowerCase()
      if (contentType.includes('text/html')) return null

      const manifest = (await res.json()) as Partial<DemucsManifest>
      if (
        !manifest.graphFile ||
        !manifest.externalDataPath ||
        !Array.isArray(manifest.parts) ||
        manifest.parts.length === 0 ||
        typeof manifest.weightsBytes !== 'number' ||
        !Number.isFinite(manifest.weightsBytes) ||
        manifest.weightsBytes <= 50_000_000
      ) {
        return null
      }

      const totalBytes =
        typeof manifest.totalBytes === 'number' && Number.isFinite(manifest.totalBytes)
          ? manifest.totalBytes
          : manifest.weightsBytes

      const graphRes = await fetch(`${this.localBaseUrl}${manifest.graphFile}`, { signal })
      if (!graphRes.ok || (graphRes.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
        return null
      }
      const graphData = await readResponseInto(graphRes, null, 0, totalBytes, 'local', onProgress, signal)

      const weightsBytes = new Uint8Array(manifest.weightsBytes)
      let offset = 0
      for (const part of manifest.parts) {
        throwIfAborted(signal)
        const partRes = await fetch(`${this.localBaseUrl}${part.file}`, { signal })
        if (!partRes.ok || (partRes.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
          return null
        }
        const { written } = await readResponseInto(
          partRes,
          weightsBytes,
          offset,
          totalBytes,
          'local',
          onProgress,
          signal,
        )
        offset += written
      }

      if (offset !== manifest.weightsBytes) return null
      return {
        graphBytes: graphData.bytes,
        externalDataPath: manifest.externalDataPath,
        weightsBytes,
      }
    } catch (err) {
      if (signal?.aborted || (err as { name?: string })?.name === 'AbortError') {
        throw err
      }
      return null
    }
  }

  private async fetchCachedOrRemote(
    file: string,
    target: Uint8Array | null,
    startOffset: number,
    totalBytes: number,
    onProgress?: DemucsDownloadProgress,
    signal?: AbortSignal,
  ): Promise<{ bytes: Uint8Array; written: number }> {
    throwIfAborted(signal)
    const webUrl = `${DEMUCS_WEB_BASE_URL}${file}`
    const hfUrl = `${DEMUCS_HF_BASE_URL}${file}`
    const hasCacheApi = typeof caches !== 'undefined'
    const isHtml = (res: Response) =>
      (res.headers.get('content-type') || '').toLowerCase().includes('text/html')

    if (hasCacheApi) {
      try {
        const cache = await caches.open(DEMUCS_CACHE_NAME)
        for (const cachedUrl of [webUrl, hfUrl]) {
          const hit = await cache.match(cachedUrl)
          if (hit && hit.ok && !isHtml(hit)) {
            return await readResponseInto(hit, target, startOffset, totalBytes, 'cache', onProgress, signal)
          }
        }
      } catch (err) {
        if (signal?.aborted || (err as { name?: string })?.name === 'AbortError') {
          throw err
        }
        // Ignore cache read error and fetch from network.
      }
    }

    let netRes: Response | null = null
    let sourceUrl = webUrl
    try {
      const webRes = await fetch(webUrl, { signal })
      if (webRes.ok && !isHtml(webRes)) {
        netRes = webRes
      }
    } catch (err) {
      if (signal?.aborted || (err as { name?: string })?.name === 'AbortError') {
        throw err
      }
      // Fall through to HuggingFace secondary fallback.
    }

    if (!netRes) {
      sourceUrl = hfUrl
      const hfRes = await fetch(hfUrl, { signal })
      if (!hfRes.ok) {
        throw new Error(`Failed to download HTDemucs file ${file} (HTTP ${hfRes.status}).`)
      }
      netRes = hfRes
    }

    const result = await readResponseInto(netRes, target, startOffset, totalBytes, 'network', onProgress, signal)

    if (hasCacheApi) {
      try {
        const cache = await caches.open(DEMUCS_CACHE_NAME)
        const copy = target
          ? target.slice(startOffset, startOffset + result.written)
          : result.bytes.slice()
        await cache.put(
          sourceUrl,
          new Response(copy.buffer, {
            headers: {
              'Content-Type': 'application/octet-stream',
              'Content-Length': String(copy.byteLength),
            },
          }),
        )
      } catch {
        // Quota errors must not fail separation.
      }
    }

    return result
  }

  private async loadBundle(
    onProgress?: DemucsDownloadProgress,
    signal?: AbortSignal,
  ): Promise<DemucsBundle> {
    throwIfAborted(signal)
    // 1. Local bundle served from public/models/demucs/
    const local = await this.loadLocalBundle(onProgress, signal)
    if (local) return local

    // 2. Fallback: Cache Storage or HuggingFace CDN
    const graphData = await this.fetchCachedOrRemote(
      DEMUCS_MODEL_FILENAME,
      null,
      0,
      DEFAULT_TOTAL_BYTES,
      onProgress,
      signal,
    )
    const weightsBytes = new Uint8Array(DEFAULT_WEIGHTS_BYTES)
    let offset = graphData.written
    let weightOffset = 0
    for (const part of DEFAULT_PARTS) {
      throwIfAborted(signal)
      const { written } = await this.fetchCachedOrRemote(
        part.file,
        weightsBytes,
        weightOffset,
        DEFAULT_TOTAL_BYTES,
        onProgress,
        signal,
      )
      weightOffset += written
      offset += written
    }
    if (weightOffset !== DEFAULT_WEIGHTS_BYTES) {
      throw new Error(`HTDemucs weights size mismatch (got ${weightOffset}, expected ${DEFAULT_WEIGHTS_BYTES}).`)
    }
    return {
      graphBytes: graphData.bytes,
      externalDataPath: DEMUCS_EXTERNAL_DATA_PATH,
      weightsBytes,
    }
  }

  async load(onDownloadProgress?: DemucsDownloadProgress, signal?: AbortSignal): Promise<void> {
    if (this.session) return
    throwIfAborted(signal)
    ensureOrtWasmEnv()
    const bundle = await this.loadBundle(onDownloadProgress, signal)
    throwIfAborted(signal)

    const canTryWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator
    if (canTryWebGpu) {
      try {
        this.session = await ort.InferenceSession.create(
          bundle.graphBytes,
          this.sessionOptions('webgpu', bundle),
        )
        this.activeProvider = 'webgpu'
        // Keep bundle until chunk 0 succeeds so we can fall back cleanly to WASM if WebGPU fails at runtime.
        this.fallbackBundle = bundle
        return
      } catch (err) {
        console.warn('HTDemucs 6-stem WebGPU init failed, falling back to WASM:', err)
      }
    }

    this.session = await ort.InferenceSession.create(
      bundle.graphBytes,
      this.sessionOptions('wasm', bundle),
    )
    this.activeProvider = 'wasm'
    this.fallbackBundle = null
  }

  async separate(
    left: Float32Array,
    right: Float32Array,
    onProgress?: (done: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<Record<DemucsStemName, Float32Array>> {
    throwIfAborted(signal)
    if (!this.session) {
      throw new Error('DemucsModel has not been loaded yet. Call load() first.')
    }

    const totalSamples = Math.min(left.length, right.length)
    const numChunks = Math.max(1, Math.ceil(totalSamples / DEMUCS_STRIDE))
    const window = buildOverlapWindow(DEMUCS_SEGMENT_SAMPLES, DEMUCS_OVERLAP)

    const accum: Float32Array[] = DEMUCS_STEM_NAMES.map(() => new Float32Array(totalSamples))
    const weight = new Float32Array(totalSamples)
    const segLeft = new Float32Array(DEMUCS_SEGMENT_SAMPLES)
    const segRight = new Float32Array(DEMUCS_SEGMENT_SAMPLES)

    // Reusable padded mono spectrogram buffers for the 2x faster linear mono iSTFT.
    const monoReal = new Float32Array(PADDED_SPEC_FRAMES * PADDED_SPEC_BINS)
    const monoImag = new Float32Array(PADDED_SPEC_FRAMES * PADDED_SPEC_BINS)
    const planeSize = DEMUCS_SPEC_BINS * DEMUCS_SPEC_FRAMES

    for (let c = 0; c < numChunks; c += 1) {
      throwIfAborted(signal)
      const start = c * DEMUCS_STRIDE
      const end = Math.min(start + DEMUCS_SEGMENT_SAMPLES, totalSamples)
      const chunkLen = end - start

      segLeft.fill(0)
      segRight.fill(0)
      segLeft.set(left.subarray(start, end))
      segRight.set(right.subarray(start, end))

      const { waveform, magSpec } = prepareChunkInputs(segLeft, segRight)

      const runChunk = async () => {
        const sess = this.session!
        const waveTensor = new ort.Tensor('float32', waveform, [1, 2, DEMUCS_SEGMENT_SAMPLES])
        const specTensor = new ort.Tensor('float32', magSpec, [
          1,
          4,
          DEMUCS_SPEC_BINS,
          DEMUCS_SPEC_FRAMES,
        ])
        const feeds: Record<string, ort.Tensor> = {}
        for (const name of sess.inputNames) {
          const lower = name.toLowerCase()
          if (lower.includes('mag') || lower.includes('spec') || name === 'x') {
            feeds[name] = specTensor
          } else {
            feeds[name] = waveTensor
          }
        }
        try {
          return await sess.run(feeds)
        } finally {
          waveTensor.dispose()
          specTensor.dispose()
        }
      }

      let inferResults: ort.InferenceSession.OnnxValueMapType
      try {
        inferResults = await runChunk()
        if (c === 0) {
          this.fallbackBundle = null
        }
      } catch (err) {
        if (c === 0 && this.activeProvider === 'webgpu' && this.fallbackBundle) {
          console.warn('HTDemucs 6-stem WebGPU inference failed on chunk 0, falling back to WASM:', err)
          const old = this.session
          const bundle = this.fallbackBundle
          this.fallbackBundle = null
          try {
            await old?.release()
          } catch {
            // ignore release error
          }
          this.session = await ort.InferenceSession.create(
            bundle.graphBytes,
            this.sessionOptions('wasm', bundle),
          )
          this.activeProvider = 'wasm'
          inferResults = await runChunk()
        } else {
          throw err
        }
      }

      try {
        throwIfAborted(signal)
        let timeData: Float32Array | null = null
        let freqData: Float32Array | null = null
        for (const name of this.session.outputNames) {
          const tensor = inferResults[name] as ort.Tensor | undefined
          if (!tensor) continue
          if (tensor.dims.length === 4 && tensor.dims[2] === 2) {
            timeData = tensor.data as Float32Array
          } else if (tensor.dims.length === 5 && tensor.dims[2] === 4) {
            freqData = tensor.data as Float32Array
          }
        }
        if (!timeData) {
          throw new Error('HTDemucs 6-stem model did not return a time-domain output tensor.')
        }

        const timeStemStride = 2 * DEMUCS_SEGMENT_SAMPLES
        const freqStemStride = 4 * planeSize

        for (let s = 0; s < DEMUCS_STEM_NAMES.length; s += 1) {
          const dst = accum[s]
          const baseL = s * timeStemStride
          const baseR = baseL + DEMUCS_SEGMENT_SAMPLES

          let freqMono: Float32Array | null = null
          if (freqData) {
            monoReal.fill(0)
            monoImag.fill(0)
            const fBase = s * freqStemStride
            const fBaseLi = fBase + planeSize
            const fBaseRr = fBase + 2 * planeSize
            const fBaseRi = fBase + 3 * planeSize

            // Linearity of iSTFT: iSTFT(0.5*(L + R)) === 0.5*(iSTFT(L) + iSTFT(R)), 2x faster.
            for (let f = 0; f < DEMUCS_SPEC_FRAMES; f += 1) {
              const dstRow = (f + SPEC_FRAME_OFFSET) * PADDED_SPEC_BINS
              for (let b = 0; b < DEMUCS_SPEC_BINS; b += 1) {
                const srcIdx = b * DEMUCS_SPEC_FRAMES + f
                monoReal[dstRow + b] = 0.5 * (freqData[fBase + srcIdx] + freqData[fBaseRr + srcIdx])
                monoImag[dstRow + b] = 0.5 * (freqData[fBaseLi + srcIdx] + freqData[fBaseRi + srcIdx])
              }
            }
            freqMono = istft(
              monoReal,
              monoImag,
              PADDED_SPEC_FRAMES,
              PADDED_SPEC_BINS,
              DEMUCS_FFT_SIZE,
              DEMUCS_HOP_SIZE,
              ISTFT_LENGTH,
            )
          }

          if (freqMono) {
            for (let i = 0; i < chunkLen; i += 1) {
              const val = 0.5 * (timeData[baseL + i] + timeData[baseR + i]) + freqMono[ISTFT_TOTAL_OFFSET + i]
              dst[start + i] += val * window[i]
            }
          } else {
            for (let i = 0; i < chunkLen; i += 1) {
              dst[start + i] += 0.5 * (timeData[baseL + i] + timeData[baseR + i]) * window[i]
            }
          }
        }

        for (let i = 0; i < chunkLen; i += 1) {
          weight[start + i] += window[i]
        }
      } finally {
        for (const tensor of Object.values(inferResults)) {
          try {
            ;(tensor as ort.Tensor).dispose()
          } catch {
            // ignore already-disposed
          }
        }
      }

      onProgress?.(c + 1, numChunks)
      await new Promise(resolve => setTimeout(resolve, 0))
    }

    for (let s = 0; s < DEMUCS_STEM_NAMES.length; s += 1) {
      const dst = accum[s]
      for (let i = 0; i < totalSamples; i += 1) {
        const w = weight[i]
        dst[i] /= w > 1e-8 ? w : 1e-8
      }
    }

    return {
      drums: accum[0],
      bass: accum[1],
      other: accum[2],
      vocals: accum[3],
      guitar: accum[4],
      piano: accum[5],
    }
  }

  async dispose(): Promise<void> {
    this.fallbackBundle = null
    if (this.session) {
      try {
        await this.session.release()
      } catch {
        // ignore release error
      }
      this.session = null
    }
  }
}
