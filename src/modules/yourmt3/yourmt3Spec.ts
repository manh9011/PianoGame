export const YOURMT3_SAMPLE_RATE = 16000
export const YOURMT3_SEGMENT_SAMPLES = 32767
export const YOURMT3_N_FFT = 2048
export const YOURMT3_HOP = 300
export const YOURMT3_ENC_FRAMES = 110
export const YOURMT3_SPEC_BINS = 1024

const PAD = YOURMT3_N_FFT >> 1 // 1024
const PADDED_LEN = YOURMT3_SEGMENT_SAMPLES + 2 * PAD // 34815
const LOG_EPS = 1e-5
const NORM_EPS = 0.008

// Precompute periodic Hann window in Float64 (matches torchaudio / ort_infer.py).
const HANN_WINDOW = new Float64Array(YOURMT3_N_FFT)
for (let i = 0; i < YOURMT3_N_FFT; i += 1) {
  HANN_WINDOW[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / YOURMT3_N_FFT)
}

// Precompute bit-reversal indices and stage twiddle tables for 2048-point radix-2 FFT.
const BIT_REV = new Int32Array(YOURMT3_N_FFT)
for (let i = 1, j = 0; i < YOURMT3_N_FFT; i += 1) {
  let bit = YOURMT3_N_FFT >> 1
  for (; j & bit; bit >>= 1) j ^= bit
  j ^= bit
  BIT_REV[i] = j
}

interface TwiddleStage {
  len: number
  half: number
  cos: Float64Array
  sin: Float64Array
}

const TWIDDLE_STAGES: TwiddleStage[] = []
for (let len = 2; len <= YOURMT3_N_FFT; len <<= 1) {
  const half = len >> 1
  const cos = new Float64Array(half)
  const sin = new Float64Array(half)
  const step = (-2 * Math.PI) / len
  for (let j = 0; j < half; j += 1) {
    const ang = step * j
    cos[j] = Math.cos(ang)
    sin[j] = Math.sin(ang)
  }
  TWIDDLE_STAGES.push({ len, half, cos, sin })
}

// Scratch buffers reused per spectrogram frame (single-threaded JS).
const SCRATCH_PADDED = new Float64Array(PADDED_LEN)
const SCRATCH_RE = new Float64Array(YOURMT3_N_FFT)
const SCRATCH_IM = new Float64Array(YOURMT3_N_FFT)
const SCRATCH_LOG = new Float64Array(YOURMT3_ENC_FRAMES * YOURMT3_SPEC_BINS)

function fft2048InPlace(re: Float64Array, im: Float64Array): void {
  for (let i = 0; i < YOURMT3_N_FFT; i += 1) {
    const j = BIT_REV[i]
    if (i < j) {
      const tr = re[i]
      re[i] = re[j]
      re[j] = tr
      const ti = im[i]
      im[i] = im[j]
      im[j] = ti
    }
  }
  for (let s = 0; s < TWIDDLE_STAGES.length; s += 1) {
    const { len, half, cos, sin } = TWIDDLE_STAGES[s]
    for (let i = 0; i < YOURMT3_N_FFT; i += len) {
      for (let j = 0; j < half; j += 1) {
        const a = i + j
        const b = a + half
        const wr = cos[j]
        const wi = sin[j]
        const vr = re[b] * wr - im[b] * wi
        const vi = re[b] * wi + im[b] * wr
        re[b] = re[a] - vr
        im[b] = im[a] - vi
        re[a] += vr
        im[a] += vi
      }
    }
  }
}

/**
 * Slices mono 16 kHz audio into non-overlapping 32767-sample segments,
 * zero-padding the final segment (matches `slice_padded_array(audio, 32767, 32767)`).
 */
export function sliceYourMt3Segments(audio16k: Float32Array): Float32Array[] {
  const nSeg = audio16k.length > 0 ? Math.ceil(audio16k.length / YOURMT3_SEGMENT_SAMPLES) : 1
  const out: Float32Array[] = new Array(nSeg)
  for (let i = 0; i < nSeg; i += 1) {
    const seg = new Float32Array(YOURMT3_SEGMENT_SAMPLES)
    const start = i * YOURMT3_SEGMENT_SAMPLES
    if (start < audio16k.length) {
      const end = Math.min(start + YOURMT3_SEGMENT_SAMPLES, audio16k.length)
      seg.set(audio16k.subarray(start, end), 0)
    }
    out[i] = seg
  }
  return out
}

/**
 * Computes exact Float64 log-magnitude spectrogram matching `ort_infer.py::spectrogram_np`:
 * reflect pad (1024, 1024) -> periodic Hann 2048-pt FFT, hop 300 -> drop DC bin ->
 * log(|X| + 1e-5) -> per-segment min-max normalize with eps=0.008 -> Float32 [110, 1024].
 */
export function computeYourMt3Spectrogram(segment: Float32Array): Float32Array {
  const L = YOURMT3_SEGMENT_SAMPLES
  const padded = SCRATCH_PADDED
  const segLen = segment.length

  if (segLen >= L) {
    for (let i = 0; i < L; i += 1) padded[PAD + i] = segment[i]
  } else {
    for (let i = 0; i < segLen; i += 1) padded[PAD + i] = segment[i]
    for (let i = segLen; i < L; i += 1) padded[PAD + i] = 0
  }

  for (let i = 0; i < PAD; i += 1) {
    padded[PAD - 1 - i] = padded[PAD + 1 + i]
    padded[PAD + L + i] = padded[PAD + L - 2 - i]
  }

  const re = SCRATCH_RE
  const im = SCRATCH_IM
  const lg = SCRATCH_LOG
  let mx = -Infinity
  let mn = Infinity

  for (let t = 0; t < YOURMT3_ENC_FRAMES; t += 1) {
    const off = t * YOURMT3_HOP
    for (let i = 0; i < YOURMT3_N_FFT; i += 1) {
      re[i] = padded[off + i] * HANN_WINDOW[i]
      im[i] = 0
    }
    fft2048InPlace(re, im)
    const base = t * YOURMT3_SPEC_BINS
    for (let k = 1; k <= YOURMT3_SPEC_BINS; k += 1) {
      const mag = Math.hypot(re[k], im[k])
      const v = Math.log(mag + LOG_EPS)
      lg[base + k - 1] = v
      if (v > mx) mx = v
      if (v < mn) mn = v
    }
  }

  const out = new Float32Array(YOURMT3_ENC_FRAMES * YOURMT3_SPEC_BINS)
  const invRange = 1 / (mx - mn + NORM_EPS)
  for (let i = 0; i < out.length; i += 1) {
    out[i] = (lg[i] - mn) * invRange
  }
  return out
}

/**
 * Packs B audio segments into a single contiguous Float32Array shaped [B, 110, 1024].
 */
export function packSpectrogramBatch(segments: readonly Float32Array[]): Float32Array {
  const frameSize = YOURMT3_ENC_FRAMES * YOURMT3_SPEC_BINS
  const batch = new Float32Array(segments.length * frameSize)
  for (let b = 0; b < segments.length; b += 1) {
    batch.set(computeYourMt3Spectrogram(segments[b]), b * frameSize)
  }
  return batch
}
