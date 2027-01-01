/**
 * Pure TypeScript Cooley-Tukey radix-2 FFT / iFFT / STFT / iSTFT helper for HTDemucs
 * (`htdemucs_embedded.onnx`, MIT-licensed via timcsy/demucs-web).
 */

const fftTwiddles = new Map<number, { real: Float32Array; imag: Float32Array }>()
const ifftTwiddles = new Map<number, { real: Float32Array; imag: Float32Array }>()
const bitRevTables = new Map<number, Uint16Array>()
const hannWindows = new Map<number, Float32Array>()

function getTwiddles(n: number, inverse: boolean): { real: Float32Array; imag: Float32Array } {
  const cache = inverse ? ifftTwiddles : fftTwiddles
  const hit = cache.get(n)
  if (hit) return hit
  const half = n >> 1
  const real = new Float32Array(half)
  const imag = new Float32Array(half)
  const sign = inverse ? 2 : -2
  for (let k = 0; k < half; k += 1) {
    const angle = (sign * Math.PI * k) / n
    real[k] = Math.cos(angle)
    imag[k] = Math.sin(angle)
  }
  const tw = { real, imag }
  cache.set(n, tw)
  return tw
}

function getBitRevTable(n: number): Uint16Array {
  const hit = bitRevTables.get(n)
  if (hit) return hit
  const bits = Math.round(Math.log2(n))
  const table = new Uint16Array(n)
  for (let i = 0; i < n; i += 1) {
    let x = i
    let r = 0
    for (let b = 0; b < bits; b += 1) {
      r = (r << 1) | (x & 1)
      x >>= 1
    }
    table[i] = r
  }
  bitRevTables.set(n, table)
  return table
}

export function getHannWindow(size: number): Float32Array {
  const hit = hannWindows.get(size)
  if (hit) return hit
  const win = new Float32Array(size)
  for (let i = 0; i < size; i += 1) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / size))
  }
  hannWindows.set(size, win)
  return win
}

function radix2Transform(
  realOut: Float32Array,
  imagOut: Float32Array,
  realIn: Float32Array,
  imagIn: Float32Array | null,
  n: number,
  inverse: boolean,
): void {
  const tw = getTwiddles(n, inverse)
  const bitRev = getBitRevTable(n)

  for (let i = 0; i < n; i += 1) {
    const j = bitRev[i]
    realOut[i] = realIn[j]
    imagOut[i] = imagIn ? imagIn[j] : 0
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1
    const step = n / size
    for (let i = 0; i < n; i += size) {
      for (let j = 0; j < half; j += 1) {
        const k = j * step
        const tReal = tw.real[k]
        const tImag = tw.imag[k]
        const idx1 = i + j
        const idx2 = idx1 + half
        const eReal = realOut[idx1]
        const eImag = imagOut[idx1]
        const oReal = realOut[idx2] * tReal - imagOut[idx2] * tImag
        const oImag = realOut[idx2] * tImag + imagOut[idx2] * tReal
        realOut[idx1] = eReal + oReal
        imagOut[idx1] = eImag + oImag
        realOut[idx2] = eReal - oReal
        imagOut[idx2] = eImag - oImag
      }
    }
  }

  if (inverse) {
    const invN = 1 / n
    for (let i = 0; i < n; i += 1) {
      realOut[i] *= invN
      imagOut[i] *= invN
    }
  }
}

export function reflectPad(signal: Float32Array, padLeft: number, padRight: number): Float32Array {
  const len = signal.length
  const out = new Float32Array(padLeft + len + padRight)

  for (let i = 0; i < padLeft; i += 1) {
    const srcIdx = Math.min(padLeft - i, len - 1)
    out[i] = signal[srcIdx]
  }

  out.set(signal, padLeft)

  for (let i = 0; i < padRight; i += 1) {
    const srcIdx = Math.max(0, len - 2 - i)
    out[padLeft + len + i] = signal[srcIdx]
  }

  return out
}

export interface StftResult {
  real: Float32Array
  imag: Float32Array
  numFrames: number
  numBins: number
}

export function stft(signal: Float32Array, fftSize: number, hopSize: number): StftResult {
  const numFrames = Math.floor((signal.length - fftSize) / hopSize) + 1
  const numBins = (fftSize >> 1) + 1
  const window = getHannWindow(fftSize)
  const scale = 1 / Math.sqrt(fftSize)

  const specReal = new Float32Array(numFrames * numBins)
  const specImag = new Float32Array(numFrames * numBins)
  const frameReal = new Float32Array(fftSize)
  const frameImag = new Float32Array(fftSize)
  const windowed = new Float32Array(fftSize)

  for (let frame = 0; frame < numFrames; frame += 1) {
    const start = frame * hopSize
    for (let i = 0; i < fftSize; i += 1) {
      windowed[i] = signal[start + i] * window[i]
    }
    radix2Transform(frameReal, frameImag, windowed, null, fftSize, false)
    const outOffset = frame * numBins
    for (let k = 0; k < numBins; k += 1) {
      specReal[outOffset + k] = frameReal[k] * scale
      specImag[outOffset + k] = frameImag[k] * scale
    }
  }

  return { real: specReal, imag: specImag, numFrames, numBins }
}

export function istft(
  specReal: Float32Array,
  specImag: Float32Array,
  numFrames: number,
  numBins: number,
  fftSize: number,
  hopSize: number,
  length?: number,
): Float32Array {
  const outputLength = length ?? (numFrames - 1) * hopSize + fftSize
  const output = new Float32Array(outputLength)
  const windowSum = new Float32Array(outputLength)
  const window = getHannWindow(fftSize)
  const scale = Math.sqrt(fftSize)

  const fullReal = new Float32Array(fftSize)
  const fullImag = new Float32Array(fftSize)
  const outReal = new Float32Array(fftSize)
  const outImag = new Float32Array(fftSize)

  for (let frame = 0; frame < numFrames; frame += 1) {
    fullReal.fill(0)
    fullImag.fill(0)

    const inOffset = frame * numBins
    for (let k = 0; k < numBins; k += 1) {
      fullReal[k] = specReal[inOffset + k]
      fullImag[k] = specImag[inOffset + k]
    }
    for (let k = 1; k < numBins - 1; k += 1) {
      fullReal[fftSize - k] = fullReal[k]
      fullImag[fftSize - k] = -fullImag[k]
    }

    radix2Transform(outReal, outImag, fullReal, fullImag, fftSize, true)

    const start = frame * hopSize
    const limit = Math.min(fftSize, outputLength - start)
    for (let i = 0; i < limit; i += 1) {
      const w = window[i]
      output[start + i] += outReal[i] * w * scale
      windowSum[start + i] += w * w
    }
  }

  for (let i = 0; i < outputLength; i += 1) {
    if (windowSum[i] > 1e-8) {
      output[i] /= windowSum[i]
    }
  }

  return output
}
