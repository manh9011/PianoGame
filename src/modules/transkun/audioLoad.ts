import { decodeMp4Alac, isMp4AlacBuffer } from './alacDecoder'

/**
 * Decode a user-supplied WAV/MP3 (or anything the browser's decoder supports) into mono
 * float32 PCM at the target sample rate (44100 Hz for Transkun). Uses the Web Audio API's
 * native decoder + resampler (decodeAudioData resamples to the context's own sample rate),
 * then downmixes multichannel audio to mono by averaging channels — matching the reference
 * pipeline's Framing.ReconstructMono.
 *
 * Falls back to the built-in pure-TS Apple Lossless (ALAC-in-MP4) decoder when native
 * decoding fails on an ALAC `.m4a` file (Chromium does not ship an ALAC decoder).
 */
async function decodeAndResampleAudio(file: File, targetSampleRate: number): Promise<AudioBuffer> {
  const arrayBuffer = await file.arrayBuffer()

  // Some browsers only resample correctly when decodeAudioData runs against a context
  // already at the target rate; fall back to default AudioContext if a codec/container fails.
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext
  let audioBuffer: AudioBuffer | null = null
  let lastError: unknown = null

  for (const options of [{ sampleRate: targetSampleRate }, undefined]) {
    const ctx: AudioContext = options ? new AudioCtx(options) : new AudioCtx()
    try {
      audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0))
      break
    } catch (err) {
      lastError = err
    } finally {
      await ctx.close().catch(() => {})
    }
  }

  if (!audioBuffer && isMp4AlacBuffer(arrayBuffer)) {
    try {
      const decoded = decodeMp4Alac(arrayBuffer)
      if (decoded.length === 0) {
        throw new Error('ALAC stream contains zero audio samples.')
      }
      const offline = new OfflineAudioContext(
        decoded.channels.length,
        decoded.length,
        decoded.sampleRate,
      )
      const buf = offline.createBuffer(decoded.channels.length, decoded.length, decoded.sampleRate)
      for (let ch = 0; ch < decoded.channels.length; ch++) {
        buf.copyToChannel(new Float32Array(decoded.channels[ch]), ch)
      }
      audioBuffer = buf
    } catch (err) {
      const detail = err instanceof Error ? ` (${err.message})` : ''
      throw new Error(
        `Could not decode ALAC audio file "${file.name}". Please convert it to WAV, FLAC, or MP3 and try again.${detail}`,
      )
    }
  }

  if (!audioBuffer) {
    const detail = lastError instanceof Error ? ` (${lastError.message})` : ''
    throw new Error(
      `Could not decode audio file "${file.name}". Supported formats include WAV, MP3, FLAC, OGG, Opus, M4A (AAC/ALAC), and WebM.${detail}`
    )
  }

  // Belt-and-suspenders: if the browser still handed back a different sample rate,
  // resample explicitly via OfflineAudioContext before extracting channels.
  if (audioBuffer.sampleRate !== targetSampleRate) {
    const offlineLength = Math.ceil(audioBuffer.duration * targetSampleRate)
    const offlineCtx = new OfflineAudioContext(
      audioBuffer.numberOfChannels,
      offlineLength,
      targetSampleRate
    )
    const src = offlineCtx.createBufferSource()
    src.buffer = audioBuffer
    src.connect(offlineCtx.destination)
    src.start()
    audioBuffer = await offlineCtx.startRendering()
  }

  return audioBuffer
}

export async function loadAudioMono(file: File, targetSampleRate: number): Promise<Float32Array> {
  const audioBuffer = await decodeAndResampleAudio(file, targetSampleRate)
  const { numberOfChannels, length } = audioBuffer
  const mono = new Float32Array(length)
  for (let ch = 0; ch < numberOfChannels; ch++) {
    const data = audioBuffer.getChannelData(ch)
    for (let i = 0; i < length; i++) mono[i] += data[i]
  }
  if (numberOfChannels > 1) {
    for (let i = 0; i < length; i++) mono[i] /= numberOfChannels
  }
  return mono
}

export async function loadAudioStereo(
  file: File,
  targetSampleRate: number,
): Promise<{ left: Float32Array; right: Float32Array }> {
  const audioBuffer = await decodeAndResampleAudio(file, targetSampleRate)
  const { numberOfChannels, length } = audioBuffer
  const left = new Float32Array(audioBuffer.getChannelData(0))
  const right =
    numberOfChannels >= 2
      ? new Float32Array(audioBuffer.getChannelData(1))
      : new Float32Array(left)
  return { left, right }
}
