import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeMp4Alac, isMp4AlacBuffer } from '../src/modules/transkun/alacDecoder'

// Real ffmpeg-encoded 16-bit mono 16 kHz ALAC (800 samples of 440 Hz sine, LPC + Rice coded).
const TINY_COMPRESSED_ALAC_B64 =
  'AAAAHGZ0eXBNNEEgAAACAE00QSBpc29taXNvMgAAAAhmcmVlAAACQ21kYXQAABAAAAZAAAANDAFp/uv/5gAqAEn/1g/4K//8FVv+Cgno/vTjoGA8HAQGgICAIIIg4XFCMULxYLKCRw8QJABhUTk0nWIjEp6UsARFIsCQEVBWAuMcY4CfAQvTvZsFq27apZJAgxzXJdH0XJarNSJT29+Pp3216a8ccihFc1lEemAJjSxbHxnPFBPdZMxWLVs0slGOtOe/xZos0XaKrZqXkKRNKSRCiNMRpLE4Sl7bcvazVdomA7jNUQ0u79ESKOmg0iHgQ4ifud1uektDye6sAComG3jUtWsTg0xPxV7no+z6LVYB97ZdOPevTbrpzy3MKYqikkzUartl2a62ZwljmjOAmmmRMaImt6RkKW1uu+ajJVqsxTUxOOMsqzScIiRGkI0j4ygvULU9HyC1W5sF74rvx7167dMomgdiyieGz+tW7HqwyY55jHSdUzsJ89Ou/XTjpqcsgANRXHlTGOM9TYEt6d7NgtW3bVLJIEGOa5Lo+i5LVZqRKe3vx9O+2vTXjjkUIrmsoj0wBMaWLY+M54oJ7rJmKxatmlkox1pz3+LNFmi7RVbNS8hSJpSSIURpiNJYnCUvbbl7WartEwHcZqiGl3foiRR00GkQ8CHET9zutz0loeT3VgAVEw28alq1icGmJ+Kvc9H2fRarAPvbLpx716bddOeW5hTFUUkmajVdsuzXWzOEsc0ZwE00yJjRE1vSMhS2t13zUZKtVmKamJxxllWaThESI0hGkfGUF6hano+QWq3NgvfHAAACqm1vb3YAAABsbXZoZAAAAAAAAAAAAAAAAAAAA+gAAAAyAAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAHVdHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAQAAAAAAAAAyAAAAAAAAAAAAAAABAQAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAJGVkdHMAAAAcZWxzdAAAAAAAAAABAAAAMgAAAAAAAQAAAAABTW1kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAAAPoAAAAMgVcQAAAAAAC1oZGxyAAAAAAAAAABzb3VuAAAAAAAAAAAAAAAAU291bmRIYW5kbGVyAAAAAPhtaW5mAAAAEHNtaGQAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAALxzdGJsAAAAWHN0c2QAAAAAAAAAAQAAAEhhbGFjAAAAAAAAAAEAAAAAAAAAAAABABAAAAAAPoAAAAAAACRhbGFjAAAAAAAAEAAAECgKDgEAAAAAIAQAA+gAAAA+gAAAABhzdHRzAAAAAAAAAAEAAAABAAADIAAAABxzdHNjAAAAAAAAAAEAAAABAAAAAQAAAAEAAAAUc3RzegAAAAAAAAI7AAAAAQAAABRzdGNvAAAAAAAAAAEAAAAsAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2Mi42LjEwMA=='

const EXPECTED_HEAD16 = [
  0, 704, 1387, 2029,
  2610, 3114, 3525, 3830,
  4022, 4095, 4045, 3874,
  3589, 3196, 2708, 2140,
]

const EXPECTED_TAIL16 = [
  -1507, -2139, -2708, -3196,
  -3588, -3874, -4045, -4095,
  -4023, -3831, -3525, -3114,
  -2611, -2029, -1388, -705,
]

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const buf = Buffer.from(b64, 'base64')
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0
  for (const p of parts) total += p.length
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

function mp4Box(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, out.length, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(payload, 8)
  return out
}

function u32(v: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, v >>> 0, false)
  return out
}

function buildEscapeAlacMp4(samples: number[], sampleRate = 48000): ArrayBuffer {
  // Build a single ID_SCE escape packet (uncompressed 16-bit big-endian PCM)
  const totalBits = 3 + 4 + 12 + 1 + 2 + 1 + 32 + samples.length * 16 + 3
  const packet = new Uint8Array(Math.ceil(totalBits / 8))
  let bitPos = 0
  const writeBits = (val: number, n: number) => {
    for (let i = n - 1; i >= 0; i--) {
      const bit = (val >>> i) & 1
      if (bit) packet[bitPos >> 3] |= 1 << (7 - (bitPos & 7))
      bitPos++
    }
  }
  writeBits(0, 3) // ID_SCE
  writeBits(0, 4) // element_instance_tag
  writeBits(0, 12) // unused
  writeBits(1, 1) // hasSize = 1
  writeBits(0, 2) // bytesShifted = 0
  writeBits(1, 1) // isEscape = 1
  writeBits(samples.length, 32)
  for (const s of samples) writeBits(s & 0xffff, 16)
  writeBits(7, 3) // ID_END

  const ftyp = mp4Box('ftyp', concatBytes([new TextEncoder().encode('M4A '), u32(0), new TextEncoder().encode('isom')]))
  const mdat = mp4Box('mdat', packet)

  const alacCookie = new Uint8Array(28)
  const cv = new DataView(alacCookie.buffer)
  cv.setUint32(4, Math.max(samples.length, 16), false) // frameLength
  alacCookie[8] = 0 // compatibleVersion
  alacCookie[9] = 16 // bitDepth
  alacCookie[10] = 40 // pb
  alacCookie[11] = 10 // mb
  alacCookie[12] = 14 // kb
  alacCookie[13] = 1 // numChannels
  cv.setUint16(14, 255, false) // maxRun
  cv.setUint32(16, packet.length, false) // maxFrameBytes
  cv.setUint32(20, 0, false) // avgBitRate
  cv.setUint32(24, sampleRate, false) // sampleRate

  const sampleEntryHeader = new Uint8Array(28)
  const sev = new DataView(sampleEntryHeader.buffer)
  sev.setUint16(16, 1, false) // channels
  sev.setUint16(18, 16, false) // sampleSize
  sev.setUint32(24, sampleRate << 16, false)

  const alacEntry = mp4Box('alac', concatBytes([sampleEntryHeader, mp4Box('alac', alacCookie)]))
  const stsd = mp4Box('stsd', concatBytes([u32(0), u32(1), alacEntry]))
  const stsz = mp4Box('stsz', concatBytes([u32(0), u32(0), u32(1), u32(packet.length)]))
  const stsc = mp4Box('stsc', concatBytes([u32(0), u32(1), u32(1), u32(1), u32(1)]))
  const mdatDataOffset = ftyp.length + 8
  const stco = mp4Box('stco', concatBytes([u32(0), u32(1), u32(mdatDataOffset)]))
  const stbl = mp4Box('stbl', concatBytes([stsd, stsz, stsc, stco]))
  const minf = mp4Box('minf', stbl)
  const mdia = mp4Box('mdia', minf)
  const trak = mp4Box('trak', mdia)
  const moov = mp4Box('moov', trak)

  const file = concatBytes([ftyp, mdat, moov])
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength)
}

test('isMp4AlacBuffer detects ALAC MP4 and rejects non-ALAC buffers', () => {
  const alac = base64ToArrayBuffer(TINY_COMPRESSED_ALAC_B64)
  assert.equal(isMp4AlacBuffer(alac), true)

  assert.equal(isMp4AlacBuffer(new ArrayBuffer(0)), false)
  assert.equal(isMp4AlacBuffer(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0]).buffer), false)

  // Minimal non-ALAC (mp4a) ftyp+moov container should return false
  const ftyp = mp4Box('ftyp', concatBytes([new TextEncoder().encode('M4A '), u32(0)]))
  const mp4aEntry = mp4Box('mp4a', new Uint8Array(28))
  const stsd = mp4Box('stsd', concatBytes([u32(0), u32(1), mp4aEntry]))
  const moov = mp4Box('moov', mp4Box('trak', mp4Box('mdia', mp4Box('minf', mp4Box('stbl', stsd)))))
  const aacLike = concatBytes([ftyp, moov])
  assert.equal(
    isMp4AlacBuffer(aacLike.buffer.slice(aacLike.byteOffset, aacLike.byteOffset + aacLike.byteLength)),
    false,
  )
})

test('decodeMp4Alac decodes compressed LPC/Rice 16-bit mono ALAC bit-exactly', () => {
  const ab = base64ToArrayBuffer(TINY_COMPRESSED_ALAC_B64)
  const decoded = decodeMp4Alac(ab)
  assert.equal(decoded.sampleRate, 16000)
  assert.equal(decoded.bitDepth, 16)
  assert.equal(decoded.channels.length, 1)
  assert.equal(decoded.length, 800)

  const ch = decoded.channels[0]
  for (let i = 0; i < EXPECTED_HEAD16.length; i++) {
    assert.equal(Math.round(ch[i] * 32768), EXPECTED_HEAD16[i], `head mismatch at ${i}`)
  }
  for (let i = 0; i < EXPECTED_TAIL16.length; i++) {
    const idx = decoded.length - EXPECTED_TAIL16.length + i
    assert.equal(Math.round(ch[idx] * 32768), EXPECTED_TAIL16[i], `tail mismatch at ${idx}`)
  }
})

test('decodeMp4Alac decodes escape uncompressed PCM ALAC frame bit-exactly', () => {
  const expected = [0, 1234, -5678, 32767, -32768, 42, -1, 16384]
  const ab = buildEscapeAlacMp4(expected, 48000)
  assert.equal(isMp4AlacBuffer(ab), true)

  const decoded = decodeMp4Alac(ab)
  assert.equal(decoded.sampleRate, 48000)
  assert.equal(decoded.bitDepth, 16)
  assert.equal(decoded.channels.length, 1)
  assert.equal(decoded.length, expected.length)

  for (let i = 0; i < expected.length; i++) {
    assert.equal(Math.round(decoded.channels[0][i] * 32768), expected[i], `escape mismatch at ${i}`)
  }
})
