/**
 * Pure TypeScript Apple Lossless (ALAC-in-MP4) decoder fallback.
 *
 * Chromium-based browsers (Chrome, Edge, Electron, WebView2) do not support ALAC
 * inside `AudioContext.decodeAudioData()`, even though `.m4a` containers are accepted
 * for AAC. This decoder handles standard mono/stereo 16-, 20-, 24-, and 32-bit ALAC
 * streams (covering `ID_SCE`, `ID_CPE`, `ID_DSE`, `ID_FIL`, `ID_END`, escape PCM,
 * `bytesShifted` extra bits, adaptive Golomb-Rice entropy coding, and LPC prediction).
 */

export interface AlacDecodeResult {
  channels: Float32Array[]
  sampleRate: number
  bitDepth: number
  length: number
}

interface AlacMagicCookie {
  frameLength: number
  compatibleVersion: number
  bitDepth: number
  pb: number
  mb: number
  kb: number
  numChannels: number
  maxRun: number
  maxFrameBytes: number
  avgBitRate: number
  sampleRate: number
}

interface AlacTrackInfo {
  config: AlacMagicCookie
  sampleSizes: Uint32Array | number
  sampleCount: number
  stscFirstChunk: Uint32Array
  stscSamplesPerChunk: Uint32Array
  chunkOffsets: Float64Array
}

interface Mp4Box {
  type: string
  start: number
  dataStart: number
  end: number
}

const ID_SCE = 0 // Single Channel Element (mono)
const ID_CPE = 1 // Channel Pair Element (stereo)
const ID_DSE = 4 // Data Stream Element
const ID_FIL = 6 // Fill Element
const ID_END = 7 // End of frame

const QBSHIFT = 9
const QB = 1 << QBSHIFT
const MMULSHIFT = 2
const MDENSHIFT = QBSHIFT - MMULSHIFT - 1
const MOFF = 1 << (MDENSHIFT - 2)
const BITOFF = 24
const MAX_PREFIX = 9
const N_MAX_MEAN_CLAMP = 0xffff
const N_MEAN_CLAMP_VAL = 0xffff

function readFourCC(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  )
}

function readBox(view: DataView, offset: number, end: number): Mp4Box | null {
  if (offset + 8 > end) return null
  let size = view.getUint32(offset, false)
  const type = readFourCC(view, offset + 4)
  let headerSize = 8
  if (size === 1) {
    if (offset + 16 > end) return null
    const hi = view.getUint32(offset + 8, false)
    const lo = view.getUint32(offset + 12, false)
    size = hi * 0x100000000 + lo
    headerSize = 16
  } else if (size === 0) {
    size = end - offset
  }
  if (size < headerSize || offset + size > end) return null
  return { type, start: offset, dataStart: offset + headerSize, end: offset + size }
}

function findChildBox(view: DataView, start: number, end: number, target: string): Mp4Box | null {
  let offset = start
  while (offset < end) {
    const box = readBox(view, offset, end)
    if (!box) break
    if (box.type === target) return box
    offset = box.end
  }
  return null
}

function parseAlacMagicCookie(view: DataView, stsdBox: Mp4Box): AlacMagicCookie | null {
  if (stsdBox.dataStart + 8 > stsdBox.end) return null
  const entryCount = view.getUint32(stsdBox.dataStart + 4, false)
  let offset = stsdBox.dataStart + 8
  for (let i = 0; i < entryCount; i++) {
    const entry = readBox(view, offset, stsdBox.end)
    if (!entry) break
    if (entry.type === 'alac') {
      // AudioSampleEntry: version is uint16 at dataStart + 8
      if (entry.dataStart + 28 > entry.end) return null
      const entryVersion = view.getUint16(entry.dataStart + 8, false)
      let childStart = entry.dataStart + 28
      if (entryVersion === 1) childStart += 16
      else if (entryVersion === 2) childStart += 36
      const alacBox = findChildBox(view, childStart, entry.end, 'alac')
      if (!alacBox) return null
      const payloadLen = alacBox.end - alacBox.dataStart
      // FullBox header (4 bytes version/flags) precedes the 24-byte ALACSpecificConfig.
      const cfgOff = payloadLen >= 28 ? alacBox.dataStart + 4 : alacBox.dataStart
      if (cfgOff + 24 > alacBox.end) return null
      return {
        frameLength: view.getUint32(cfgOff, false),
        compatibleVersion: view.getUint8(cfgOff + 4),
        bitDepth: view.getUint8(cfgOff + 5),
        pb: view.getUint8(cfgOff + 6),
        mb: view.getUint8(cfgOff + 7),
        kb: view.getUint8(cfgOff + 8),
        numChannels: view.getUint8(cfgOff + 9),
        maxRun: view.getUint16(cfgOff + 10, false),
        maxFrameBytes: view.getUint32(cfgOff + 12, false),
        avgBitRate: view.getUint32(cfgOff + 16, false),
        sampleRate: view.getUint32(cfgOff + 20, false),
      }
    }
    offset = entry.end
  }
  return null
}

function findAlacTrack(view: DataView): AlacTrackInfo | null {
  const len = view.byteLength
  if (len < 16) return null
  const moov = findChildBox(view, 0, len, 'moov')
  if (!moov) return null

  let trakOffset = moov.dataStart
  while (trakOffset < moov.end) {
    const trak = readBox(view, trakOffset, moov.end)
    if (!trak) break
    if (trak.type === 'trak') {
      const mdia = findChildBox(view, trak.dataStart, trak.end, 'mdia')
      const minf = mdia ? findChildBox(view, mdia.dataStart, mdia.end, 'minf') : null
      const stbl = minf ? findChildBox(view, minf.dataStart, minf.end, 'stbl') : null
      const stsd = stbl ? findChildBox(view, stbl.dataStart, stbl.end, 'stsd') : null
      if (stbl && stsd) {
        const config = parseAlacMagicCookie(view, stsd)
        if (config) {
          const stsz = findChildBox(view, stbl.dataStart, stbl.end, 'stsz')
          const stsc = findChildBox(view, stbl.dataStart, stbl.end, 'stsc')
          const stco = findChildBox(view, stbl.dataStart, stbl.end, 'stco')
          const co64 = !stco ? findChildBox(view, stbl.dataStart, stbl.end, 'co64') : null
          if (!stsz || !stsc || (!stco && !co64)) return null

          // stsz
          if (stsz.dataStart + 12 > stsz.end) return null
          const fixedSize = view.getUint32(stsz.dataStart + 4, false)
          const sampleCount = view.getUint32(stsz.dataStart + 8, false)
          let sampleSizes: Uint32Array | number = fixedSize
          if (fixedSize === 0) {
            if (stsz.dataStart + 12 + sampleCount * 4 > stsz.end) return null
            const arr = new Uint32Array(sampleCount)
            let p = stsz.dataStart + 12
            for (let i = 0; i < sampleCount; i++) {
              arr[i] = view.getUint32(p, false)
              p += 4
            }
            sampleSizes = arr
          }

          // stsc
          if (stsc.dataStart + 8 > stsc.end) return null
          const stscCount = view.getUint32(stsc.dataStart + 4, false)
          if (stsc.dataStart + 8 + stscCount * 12 > stsc.end) return null
          const stscFirstChunk = new Uint32Array(stscCount)
          const stscSamplesPerChunk = new Uint32Array(stscCount)
          let p = stsc.dataStart + 8
          for (let i = 0; i < stscCount; i++) {
            stscFirstChunk[i] = view.getUint32(p, false)
            stscSamplesPerChunk[i] = view.getUint32(p + 4, false)
            p += 12
          }

          // stco / co64
          let chunkOffsets: Float64Array
          if (stco) {
            if (stco.dataStart + 8 > stco.end) return null
            const count = view.getUint32(stco.dataStart + 4, false)
            if (stco.dataStart + 8 + count * 4 > stco.end) return null
            chunkOffsets = new Float64Array(count)
            let cp = stco.dataStart + 8
            for (let i = 0; i < count; i++) {
              chunkOffsets[i] = view.getUint32(cp, false)
              cp += 4
            }
          } else {
            if (co64!.dataStart + 8 > co64!.end) return null
            const count = view.getUint32(co64!.dataStart + 4, false)
            if (co64!.dataStart + 8 + count * 8 > co64!.end) return null
            chunkOffsets = new Float64Array(count)
            let cp = co64!.dataStart + 8
            for (let i = 0; i < count; i++) {
              const hi = view.getUint32(cp, false)
              const lo = view.getUint32(cp + 4, false)
              chunkOffsets[i] = hi * 0x100000000 + lo
              cp += 8
            }
          }

          return {
            config,
            sampleSizes,
            sampleCount,
            stscFirstChunk,
            stscSamplesPerChunk,
            chunkOffsets,
          }
        }
      }
    }
    trakOffset = trak.end
  }
  return null
}

/**
 * Fast, non-throwing check to detect whether a buffer is an MP4/M4A container
 * holding an Apple Lossless (ALAC) audio track.
 */
export function isMp4AlacBuffer(buffer: ArrayBuffer): boolean {
  try {
    if (buffer.byteLength < 16) return false
    const view = new DataView(buffer)
    const ftyp = findChildBox(view, 0, Math.min(view.byteLength, 256), 'ftyp')
    if (!ftyp) return false
    const moov = findChildBox(view, 0, view.byteLength, 'moov')
    if (!moov) return false
    let trakOffset = moov.dataStart
    while (trakOffset < moov.end) {
      const trak = readBox(view, trakOffset, moov.end)
      if (!trak) break
      if (trak.type === 'trak') {
        const mdia = findChildBox(view, trak.dataStart, trak.end, 'mdia')
        const minf = mdia ? findChildBox(view, mdia.dataStart, mdia.end, 'minf') : null
        const stbl = minf ? findChildBox(view, minf.dataStart, minf.end, 'stbl') : null
        const stsd = stbl ? findChildBox(view, stbl.dataStart, stbl.end, 'stsd') : null
        if (stsd && parseAlacMagicCookie(view, stsd)) return true
      }
      trakOffset = trak.end
    }
    return false
  } catch {
    return false
  }
}

class BitReader {
  private readonly bytes: Uint8Array
  private bitPos: number
  private readonly endBitPos: number

  constructor(bytes: Uint8Array, byteOffset: number, byteLength: number) {
    this.bytes = bytes
    this.bitPos = byteOffset * 8
    this.endBitPos = (byteOffset + byteLength) * 8
  }

  peek(numBits: number): number {
    if (numBits <= 0) return 0
    let byteIdx = this.bitPos >> 3
    const bitInByte = this.bitPos & 7
    const bytes = this.bytes
    const endByte = this.endBitPos >> 3
    // Read up to 5 bytes safely (supports peeking up to 32 bits)
    const b0 = byteIdx < endByte ? bytes[byteIdx++] : 0
    const b1 = byteIdx < endByte ? bytes[byteIdx++] : 0
    const b2 = byteIdx < endByte ? bytes[byteIdx++] : 0
    const b3 = byteIdx < endByte ? bytes[byteIdx++] : 0
    const b4 = byteIdx < endByte ? bytes[byteIdx] : 0

    if (bitInByte === 0) {
      const v32 = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0
      return numBits === 32 ? v32 : v32 >>> (32 - numBits)
    }
    const hi = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) << bitInByte
    const lo = b4 >>> (8 - bitInByte)
    const v32 = (hi | lo) >>> 0
    return numBits === 32 ? v32 : v32 >>> (32 - numBits)
  }

  read(numBits: number): number {
    const val = this.peek(numBits)
    this.bitPos += numBits
    return val
  }

  skip(numBits: number): void {
    this.bitPos += numBits
  }

  alignByte(): void {
    const rem = this.bitPos & 7
    if (rem !== 0) this.bitPos += 8 - rem
  }

  get bitsRemaining(): number {
    return this.endBitPos - this.bitPos
  }
}

function lg3a(x: number): number {
  return 31 - Math.clz32(((x | 0) + 3) >>> 0)
}

/**
 * Decode one unsigned symbol using ALAC's adaptive Golomb-Rice code.
 * Matches `dyn_get_32bit` in Apple's reference `ag_dec.c`.
 */
function dynGet(reader: BitReader, m: number, k: number, maxBits: number): number {
  const prefix = reader.peek(MAX_PREFIX)
  // Count leading 1 bits within the top MAX_PREFIX bits
  const inverted = (~(prefix << (32 - MAX_PREFIX))) >>> 0
  let numOnes = Math.clz32(inverted)
  if (numOnes > MAX_PREFIX) numOnes = MAX_PREFIX

  if (numOnes < MAX_PREFIX) {
    reader.skip(numOnes + 1)
    if (k === 1) {
      return numOnes
    }
    const v = reader.peek(k)
    if (v >= 2) {
      reader.skip(k)
      return numOnes * m + v - 1
    }
    reader.skip(k - 1)
    return numOnes * m
  }

  // Escape prefix (9 consecutive 1-bits): read raw maxBits value
  reader.skip(MAX_PREFIX)
  return reader.read(maxBits) >>> 0
}

/**
 * Adaptive Golomb-Rice decompression for one channel block.
 * Matches `dyn_decomp` in Apple's reference `ag_dec.c`.
 */
function dynDecomp(
  reader: BitReader,
  out: Int32Array,
  numSamples: number,
  bps: number,
  pb: number,
  mbInit: number,
  kb: number,
): void {
  let mb = mbInit | 0
  let zmode = 0
  let c = 0

  while (c < numSamples) {
    let k = lg3a(mb >>> QBSHIFT)
    if (k > kb) k = kb
    const m = (1 << k) - 1

    const n = dynGet(reader, m, k, bps)

    // Bias adjustment after a short zero run
    const nd = (n + zmode) >>> 0
    // Zigzag decode: 0 -> 0, 1 -> -1, 2 -> +1, 3 -> -2, 4 -> +2, ...
    const del = (nd >>> 1) ^ -(nd & 1)
    out[c++] = del

    // Update running mean mb
    if (n > N_MAX_MEAN_CLAMP) {
      mb = N_MEAN_CLAMP_VAL
    } else {
      mb = (Math.imul(pb, n + zmode) + mb - (Math.imul(pb, mb) >> QBSHIFT)) | 0
    }
    if (mb < 0) mb = 0

    zmode = 0

    // Zero-run decoding when mean drops below threshold
    if (c < numSamples && ((mb << MMULSHIFT) >>> 0) < QB) {
      let kz = Math.clz32(mb >>> 0) - BITOFF + ((mb + MOFF) >> MDENSHIFT)
      if (kz < 0) kz = 0
      if (kz > kb) kz = kb
      const mz = (1 << kz) - 1

      // Maximum zero-run bits is 16 in ALAC
      const nz = dynGet(reader, mz, kz, 16)
      const runLen = Math.min(nz, numSamples - c)
      for (let j = 0; j < runLen; j++) {
        out[c++] = 0
      }

      if (nz < 0xffff) {
        zmode = 1
      }
      mb = 0
    }
  }
}

function signExtend(val: number, bits: number): number {
  const shift = 32 - bits
  return (val << shift) >> shift
}

/**
 * Adaptive LPC predictor reconstruction for one channel block.
 * Matches `unpc_block` in Apple's reference `dp_dec.c`.
 */
function unpcBlock(
  pc1: Int32Array,
  out: Int32Array,
  num: number,
  coefs: Int16Array,
  numActive: number,
  chanBits: number,
  denShift: number,
): void {
  if (numActive === 0) {
    for (let i = 0; i < num; i++) out[i] = pc1[i]
    return
  }

  // Special case: 1st-order difference coding
  if (numActive === 31) {
    out[0] = pc1[0]
    for (let i = 1; i < num; i++) {
      out[i] = signExtend((out[i - 1] + pc1[i]) | 0, chanBits)
    }
    return
  }

  const denHalf = 1 << (denShift - 1)
  out[0] = pc1[0]

  const warmupEnd = Math.min(numActive + 1, num)
  for (let i = 1; i < warmupEnd; i++) {
    out[i] = signExtend((out[i - 1] + pc1[i]) | 0, chanBits)
  }

  for (let i = numActive + 1; i < num; i++) {
    const top = out[i - numActive - 1]
    let sum1 = 0
    for (let j = 0; j < numActive; j++) {
      sum1 = (sum1 + Math.imul(out[i - 1 - j] - top, coefs[j])) | 0
    }

    const del0 = pc1[i]
    const val = (top + ((sum1 + denHalf) >> denShift) + del0) | 0
    out[i] = signExtend(val, chanBits)

    // Sign-LMS adaptive coefficient update (matches ALAC dp_dec.c / libavcodec alac.c)
    const errorSign = del0 > 0 ? 1 : del0 < 0 ? -1 : 0
    if (errorSign !== 0) {
      let ev = del0
      for (let j = numActive - 1; j >= 0 && ev * errorSign > 0; j--) {
        let val = (top - out[i - 1 - j]) | 0
        const sign = (val > 0 ? 1 : val < 0 ? -1 : 0) * errorSign
        coefs[j] = (coefs[j] - sign) as number
        val = Math.imul(val, sign)
        ev = (ev - Math.imul(val >> denShift, numActive - j)) | 0
      }
    }
  }
}

function mix16ToChannels(
  u: Int32Array,
  v: Int32Array,
  leftOut: Float32Array,
  rightOut: Float32Array,
  outPos: number,
  numSamples: number,
  mixBits: number,
  mixRes: number,
  extraBits: number,
  extraBuf: Int32Array | null,
  bitDepth: number,
  scale: number,
): void {
  for (let i = 0; i < numSamples; i++) {
    let l: number
    let r: number
    if (mixRes !== 0) {
      r = (u[i] - ((Math.imul(v[i], mixRes)) >> mixBits)) | 0
      l = (r + v[i]) | 0
    } else {
      l = u[i]
      r = v[i]
    }
    if (extraBits > 0 && extraBuf) {
      const eOff = i * 2
      l = (l << extraBits) | extraBuf[eOff]
      r = (r << extraBits) | extraBuf[eOff + 1]
    }
    leftOut[outPos + i] = signExtend(l, bitDepth) * scale
    rightOut[outPos + i] = signExtend(r, bitDepth) * scale
  }
}

/**
 * Decode an MP4/M4A file containing an Apple Lossless (ALAC) audio stream into
 * planar Float32Array channels normalized to `[-1, 1]`.
 */
export function decodeMp4Alac(buffer: ArrayBuffer): AlacDecodeResult {
  const view = new DataView(buffer)
  const track = findAlacTrack(view)
  if (!track) {
    throw new Error('ALAC track or magic cookie (alac box) not found in MP4 container.')
  }

  const { config, sampleSizes, sampleCount, stscFirstChunk, stscSamplesPerChunk, chunkOffsets } = track
  const { frameLength, bitDepth, pb, mb, kb, numChannels, sampleRate } = config

  if (numChannels < 1 || numChannels > 2) {
    throw new Error(`Unsupported ALAC channel count: ${numChannels} (only mono and stereo are supported).`)
  }
  if (bitDepth !== 16 && bitDepth !== 20 && bitDepth !== 24 && bitDepth !== 32) {
    throw new Error(`Unsupported ALAC bit depth: ${bitDepth}.`)
  }
  if (frameLength <= 0 || sampleRate <= 0) {
    throw new Error('Invalid ALAC frameLength or sampleRate in configuration.')
  }

  const bytes = new Uint8Array(buffer)
  const maxTotalSamples = sampleCount * frameLength
  const channelData: Float32Array[] = []
  for (let ch = 0; ch < numChannels; ch++) {
    channelData.push(new Float32Array(maxTotalSamples))
  }

  const scale = 1 / Math.pow(2, bitDepth - 1)

  // Reusable scratch buffers
  const predBuf0 = new Int32Array(frameLength)
  const predBuf1 = new Int32Array(frameLength)
  const outBuf0 = new Int32Array(frameLength)
  const outBuf1 = new Int32Array(frameLength)
  const extraBuf = new Int32Array(frameLength * 2)
  const coefs0 = new Int16Array(32)
  const coefs1 = new Int16Array(32)

  let outPos = 0
  let sampleIdx = 0
  let stscIdx = 0

  for (let chunkIdx = 0; chunkIdx < chunkOffsets.length && sampleIdx < sampleCount; chunkIdx++) {
    const oneBasedChunk = chunkIdx + 1
    while (stscIdx + 1 < stscFirstChunk.length && oneBasedChunk >= stscFirstChunk[stscIdx + 1]) {
      stscIdx++
    }
    const samplesInChunk = stscSamplesPerChunk[stscIdx]
    let filePos = chunkOffsets[chunkIdx]

    for (let s = 0; s < samplesInChunk && sampleIdx < sampleCount; s++, sampleIdx++) {
      const packetSize = typeof sampleSizes === 'number' ? sampleSizes : sampleSizes[sampleIdx]
      if (filePos + packetSize > buffer.byteLength) {
        throw new Error(`ALAC packet ${sampleIdx} exceeds container bounds.`)
      }

      const reader = new BitReader(bytes, filePos, packetSize)
      filePos += packetSize

      let frameSamples = 0
      let decodedChannels = 0

      while (true) {
        if (reader.bitsRemaining < 3) break
        const tag = reader.read(3)
        if (tag === ID_END) {
          reader.alignByte()
          break
        }

        if (tag === ID_DSE) {
          reader.skip(4) // element_instance_tag
          const alignFlag = reader.read(1)
          let count = reader.read(8)
          if (count === 255) count += reader.read(8)
          if (alignFlag) reader.alignByte()
          reader.skip(count * 8)
          continue
        }

        if (tag === ID_FIL) {
          let count = reader.read(4)
          if (count === 15) count += reader.read(8) - 1
          reader.skip(count * 8)
          continue
        }

        if (tag !== ID_SCE && tag !== ID_CPE) {
          throw new Error(`Unsupported ALAC element tag ${tag} at packet ${sampleIdx}.`)
        }

        const elemCh = tag === ID_CPE ? 2 : 1
        reader.skip(4) // element_instance_tag
        const unused = reader.read(12)
        if (unused !== 0) {
          throw new Error(`Malformed ALAC frame header (non-zero unused bits) at packet ${sampleIdx}.`)
        }
        const hasSize = reader.read(1)
        const bytesShifted = reader.read(2)
        const isEscape = reader.read(1)
        const numSamples = hasSize ? reader.read(32) : frameLength
        if (numSamples > frameLength) {
          throw new Error(`ALAC packet ${sampleIdx} reports ${numSamples} samples > frameLength ${frameLength}.`)
        }
        frameSamples = numSamples

        const extraBits = bytesShifted * 8
        const chanBits = bitDepth - extraBits + (elemCh === 2 ? 1 : 0)

        if (isEscape) {
          // Raw uncompressed big-endian PCM samples
          if (elemCh === 1) {
            const dst = channelData[decodedChannels]
            for (let i = 0; i < numSamples; i++) {
              const raw = reader.read(bitDepth)
              dst[outPos + i] = signExtend(raw, bitDepth) * scale
            }
          } else {
            const dstL = channelData[decodedChannels]
            const dstR = channelData[decodedChannels + 1]
            for (let i = 0; i < numSamples; i++) {
              const rawL = reader.read(bitDepth)
              const rawR = reader.read(bitDepth)
              dstL[outPos + i] = signExtend(rawL, bitDepth) * scale
              dstR[outPos + i] = signExtend(rawR, bitDepth) * scale
            }
          }
          decodedChannels += elemCh
          continue
        }

        const mixBits = reader.read(8)
        const mixRes = (reader.read(8) << 24) >> 24 // signed int8

        // Channel 0 predictor parameters
        const mode0 = reader.read(4)
        const quant0 = reader.read(4)
        const pbFactor0 = reader.read(3)
        const predOrder0 = reader.read(5)
        for (let i = 0; i < predOrder0; i++) {
          coefs0[i] = (reader.read(16) << 16) >> 16
        }

        // Channel 1 predictor parameters (if CPE)
        let mode1 = 0
        let quant1 = 0
        let pbFactor1 = 0
        let predOrder1 = 0
        if (elemCh === 2) {
          mode1 = reader.read(4)
          quant1 = reader.read(4)
          pbFactor1 = reader.read(3)
          predOrder1 = reader.read(5)
          for (let i = 0; i < predOrder1; i++) {
            coefs1[i] = (reader.read(16) << 16) >> 16
          }
        }

        // Extra LSBs (e.g. lower 8 bits of 24-bit ALAC) stored uncompressed before Rice residuals
        if (extraBits > 0) {
          const totalExtra = numSamples * elemCh
          for (let i = 0; i < totalExtra; i++) {
            extraBuf[i] = reader.read(extraBits)
          }
        }

        // Adaptive Golomb-Rice decode residuals
        const pb0 = (pb * pbFactor0) >> 2
        dynDecomp(reader, predBuf0, numSamples, chanBits, pb0, mb, kb)

        if (elemCh === 2) {
          const pb1 = (pb * pbFactor1) >> 2
          dynDecomp(reader, predBuf1, numSamples, chanBits, pb1, mb, kb)
        }

        // LPC predictor reconstruction
        if (mode0 !== 0) {
          // mode 0 is standard LPC; mode 15 is lossless diff fallback
          unpcBlock(predBuf0, outBuf0, numSamples, coefs0, mode0 === 15 ? 31 : predOrder0, chanBits, quant0)
        } else {
          unpcBlock(predBuf0, outBuf0, numSamples, coefs0, predOrder0, chanBits, quant0)
        }

        if (elemCh === 2) {
          if (mode1 !== 0) {
            unpcBlock(predBuf1, outBuf1, numSamples, coefs1, mode1 === 15 ? 31 : predOrder1, chanBits, quant1)
          } else {
            unpcBlock(predBuf1, outBuf1, numSamples, coefs1, predOrder1, chanBits, quant1)
          }

          mix16ToChannels(
            outBuf0,
            outBuf1,
            channelData[decodedChannels],
            channelData[decodedChannels + 1],
            outPos,
            numSamples,
            mixBits,
            mixRes,
            extraBits,
            extraBits > 0 ? extraBuf : null,
            bitDepth,
            scale,
          )
        } else {
          const dst = channelData[decodedChannels]
          for (let i = 0; i < numSamples; i++) {
            let v = outBuf0[i]
            if (extraBits > 0) v = (v << extraBits) | extraBuf[i]
            dst[outPos + i] = signExtend(v, bitDepth) * scale
          }
        }

        decodedChannels += elemCh
      }

      outPos += frameSamples
    }
  }

  return {
    channels: channelData.map(ch => ch.subarray(0, outPos)),
    sampleRate,
    bitDepth,
    length: outPos,
  }
}
