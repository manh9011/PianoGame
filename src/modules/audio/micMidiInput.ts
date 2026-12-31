/**
 * Browser Web Audio microphone input wrapper feeding `PianoPitchTracker`.
 * Uses the same proven raw-mic + ScriptProcessorNode pattern as resona-studio's micFollowerClient.ts
 * for reliable low-latency cross-browser/Electron/Tauri compatibility.
 */

import { PianoPitchTracker, type MicTrackerOptions } from './micPianoDetector'

export interface AudioInputDeviceInfo {
  id: string
  name: string
}

export type MicrophoneFailure = 'micUnsupported' | 'micDenied' | 'micFailed'

export interface BindMicrophoneInputOptions extends MicTrackerOptions {
  audioDeviceId?: string
  onNote: (note: number, velocity: number, on: boolean) => void
  onLevel?: (rms: number, activeNotes: number[]) => void
}

export interface MicrophoneInputHandle {
  stop: () => void
  updateConfig: (patch: Partial<MicTrackerOptions>) => void
  error: MicrophoneFailure | null
}

export function isMicrophoneSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof window !== 'undefined' &&
    Boolean(window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
  )
}

export async function listAudioInputDevices(): Promise<AudioInputDeviceInfo[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return []
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    return devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, idx) => ({
        id: d.deviceId,
        name: d.label?.trim() || `Microphone ${idx + 1}`,
      }))
  } catch {
    return []
  }
}

async function openMicStream(audioDeviceId?: string): Promise<MediaStream> {
  const baseAudio: MediaTrackConstraints = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  }
  const trimmedId = audioDeviceId?.trim() ?? ''
  if (!trimmedId) {
    return navigator.mediaDevices.getUserMedia({ audio: baseAudio })
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { ...baseAudio, deviceId: { exact: trimmedId } },
    })
  } catch {
    return navigator.mediaDevices.getUserMedia({
      audio: { ...baseAudio, deviceId: { ideal: trimmedId } },
    })
  }
}

export async function bindMicrophoneInput(
  options: BindMicrophoneInputOptions,
): Promise<MicrophoneInputHandle> {
  const noopHandle = (error: MicrophoneFailure | null): MicrophoneInputHandle => ({
    stop: () => {},
    updateConfig: () => {},
    error,
  })

  if (!isMicrophoneSupported()) {
    return noopHandle('micUnsupported')
  }

  let stream: MediaStream | null = null
  let ctx: AudioContext | null = null
  let src: MediaStreamAudioSourceNode | null = null
  let processor: ScriptProcessorNode | null = null
  let silentGain: GainNode | null = null
  let active = true
  const tracker = new PianoPitchTracker({
    sensitivity: options.sensitivity,
    a4TuningCents: options.a4TuningCents,
    noteRange: options.noteRange,
    maxPolyphony: options.maxPolyphony,
  })

  const stop = () => {
    if (!active) return
    active = false
    if (processor) {
      processor.onaudioprocess = null
      try {
        processor.disconnect()
      } catch {
        // ignore
      }
      processor = null
    }
    if (src) {
      try {
        src.disconnect()
      } catch {
        // ignore
      }
      src = null
    }
    if (silentGain) {
      try {
        silentGain.disconnect()
      } catch {
        // ignore
      }
      silentGain = null
    }
    if (stream) {
      stream.getTracks().forEach((track) => track.stop())
      stream = null
    }
    if (ctx) {
      void ctx.close().catch(() => {})
      ctx = null
    }
    const releases = tracker.flushRelease()
    for (const evt of releases) {
      options.onNote(evt.note, 0, false)
    }
    options.onLevel?.(0, [])
  }

  try {
    stream = await openMicStream(options.audioDeviceId)
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    ctx = new AudioCtx({ latencyHint: 'interactive' })
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {})
    }

    src = ctx.createMediaStreamSource(stream)
    processor = ctx.createScriptProcessor(1024, 1, 1)
    silentGain = ctx.createGain()
    silentGain.gain.value = 0

    let lastLevelEmit = 0
    processor.onaudioprocess = (ev) => {
      if (!active || !ctx) return
      const input = ev.inputBuffer.getChannelData(0)
      const result = tracker.processBlock(input, ctx.sampleRate)
      for (const evt of result.events) {
        options.onNote(evt.note, evt.velocity, evt.on)
      }
      const now = performance.now()
      if (options.onLevel && (result.events.length > 0 || now - lastLevelEmit >= 65)) {
        lastLevelEmit = now
        options.onLevel(result.rms, result.activeNotes)
      }
    }

    src.connect(processor)
    processor.connect(silentGain)
    silentGain.connect(ctx.destination)

    return {
      stop,
      updateConfig: (patch) => tracker.updateOptions(patch),
      error: null,
    }
  } catch (err) {
    stop()
    const denied =
      err instanceof DOMException &&
      (err.name === 'NotAllowedError' || err.name === 'SecurityError' || err.name === 'PermissionDeniedError')
    return noopHandle(denied ? 'micDenied' : 'micFailed')
  }
}
