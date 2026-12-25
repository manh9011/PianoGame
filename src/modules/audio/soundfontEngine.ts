/**
 * Shared singleton Web Audio SF2/SF3 engine with master DSP chain ported from
 * vpiano-3d-vue (stereo chorus, convolver reverb, parametric EQ, warmth shelf,
 * compressor, pedal noise, and live peak analyser).
 */

import { BUILTIN_SOUNDFONT_ID } from './soundfontSource'
import { SF2MultiSynth, type SF2EngineStatus, type SoundFontPresetMode } from './sf2Synth'
import {
  cloneSampleAudioConfig,
  computeReverbBusGains,
  createDefaultSampleAudioConfig,
  fillRoomImpulseResponse,
  getReverbIRSignature,
  shapeSampleVelocity,
  toWebAudioBiquadQ,
  type SampleAudioConfig,
} from './sampleAudioSettings'

interface FallbackVoice {
  ownerId: string
  voiceId: string
  oscillator: OscillatorNode
  gain: GainNode
}

type SynthBaseAudioContext = BaseAudioContext & {
  createStereoPanner?: () => StereoPannerNode
}

export interface SoundFontSelection {
  fontId: string
  presetMode: SoundFontPresetMode
  presetKey: string
}

export function createStereoChorusBus(
  ctx: SynthBaseAudioContext,
  destination: AudioNode,
): { input: GainNode; lfos: OscillatorNode[] } {
  const input = ctx.createGain()
  input.gain.value = 1.0
  const lfos: OscillatorNode[] = []
  if (typeof ctx.createDelay !== 'function' || typeof ctx.createOscillator !== 'function') {
    return { input, lfos }
  }

  const branches = [
    { delaySec: 0.015, lfoHz: 0.42, depthSec: 0.0026, pan: -0.65 },
    { delaySec: 0.022, lfoHz: 0.57, depthSec: 0.0029, pan: 0.65 },
  ]
  const startAt = ctx.currentTime || 0
  for (const b of branches) {
    const delay = ctx.createDelay(0.08)
    delay.delayTime.value = b.delaySec
    const lfo = ctx.createOscillator()
    lfo.type = 'sine'
    lfo.frequency.value = b.lfoHz
    const depth = ctx.createGain()
    depth.gain.value = b.depthSec
    lfo.connect(depth)
    depth.connect(delay.delayTime)
    lfo.start(startAt)
    lfos.push(lfo)

    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 8500
    lp.Q.value = 0.707

    const wet = ctx.createGain()
    wet.gain.value = 0.38

    input.connect(delay)
    delay.connect(lp)
    lp.connect(wet)
    if (ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner()
      panner.pan.value = b.pan
      wet.connect(panner)
      panner.connect(destination)
    } else {
      wet.connect(destination)
    }
  }
  return { input, lfos }
}

export function buildConfiguredRoomIR(ctx: BaseAudioContext, cfg: SampleAudioConfig): AudioBuffer {
  const sr = ctx.sampleRate
  const totalSec = Math.max(0.3, cfg.reverbLengthSec + cfg.reverbPreDelayMs / 1000)
  const len = Math.max(64, Math.floor(sr * totalSec))
  const ir = ctx.createBuffer(2, len, sr)
  fillRoomImpulseResponse(ir.getChannelData(0), ir.getChannelData(1), sr, cfg)
  return ir
}

export function syncEqChainNodes(
  ctx: BaseAudioContext,
  input: AudioNode,
  output: AudioNode,
  cfg: SampleAudioConfig,
): void {
  const activeBands = cfg.eqEnabled ? cfg.eqBands : []
  let prev: AudioNode = input
  for (const band of activeBands) {
    const filter = ctx.createBiquadFilter()
    filter.type = band.type
    filter.frequency.value = band.freq
    filter.gain.value = band.gain
    filter.Q.value = toWebAudioBiquadQ(band.type, band.q)
    prev.connect(filter)
    prev = filter
  }
  prev.connect(output)
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

class SharedSoundFontEngine {
  private ctx: (AudioContext & SynthBaseAudioContext) | null = null
  private masterGain: GainNode | null = null
  private dryBus: GainNode | null = null
  private reverbBus: GainNode | null = null
  private chorusBus: GainNode | null = null
  private chorusLfos: OscillatorNode[] = []
  private reverbLowCut: BiquadFilterNode | null = null
  private reverbHighCut: BiquadFilterNode | null = null
  private convolver: ConvolverNode | null = null
  private reverbWetGain: GainNode | null = null
  private eqInputBus: GainNode | null = null
  private warmthEQ: BiquadFilterNode | null = null
  private eqNodes: BiquadFilterNode[] = []
  private eqNodeKey = ''
  private peakAnalyser: AnalyserNode | null = null
  private peakBuffer: Float32Array<ArrayBuffer> | null = null
  private pedalNoiseBuffer: AudioBuffer | null = null
  private lastPedalDown = false
  private lastPedalNoiseAt = 0
  private lastIrSig = ''
  private irRebuildTimer?: ReturnType<typeof setTimeout>
  private pedalSustain = 0
  private pedalSoft = 0
  private sampleAudio: SampleAudioConfig = createDefaultSampleAudioConfig()
  private selection: SoundFontSelection = {
    fontId: BUILTIN_SOUNDFONT_ID,
    presetMode: 'auto-gm',
    presetKey: '0:0',
  }
  private readonly sf2 = new SF2MultiSynth()
  private readonly ownerVolumes = new Map<string, number>()
  private readonly pendingNoteOns = new Set<string>()
  private readonly cancelled = new Set<string>()
  private readonly fallbackActive = new Map<string, FallbackVoice>()
  private previewTimer?: ReturnType<typeof setTimeout>

  private voiceKey(ownerId: string, voiceId: string): string {
    return `${ownerId}::${voiceId}`
  }

  getSF2Synth(): SF2MultiSynth {
    return this.sf2
  }

  getSelection(): SoundFontSelection {
    return { ...this.selection }
  }

  getSampleAudioConfig(): SampleAudioConfig {
    return cloneSampleAudioConfig(this.sampleAudio)
  }

  getStatus(): SF2EngineStatus {
    return this.sf2.currentStatus
  }

  onStatusChange(cb: (status: SF2EngineStatus) => void): () => void {
    return this.sf2.onStatusChange(cb)
  }

  getOwnerVolume(ownerId: string): number {
    return this.ownerVolumes.get(ownerId) ?? 0.72
  }

  setOwnerVolume(ownerId: string, volume: number): void {
    const safe = Number.isFinite(volume) ? clamp(volume, 0, 1.5) : 0.72
    this.ownerVolumes.set(ownerId, safe)
  }

  private ensureAudioGraph(): boolean {
    if (this.ctx) return true
    if (typeof window === 'undefined') return false
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return false

    this.ctx = new AudioCtx() as AudioContext & SynthBaseAudioContext
    const comp = this.ctx.createDynamicsCompressor()
    comp.threshold.value = -6
    comp.knee.value = 12
    comp.ratio.value = 2.2
    comp.attack.value = 0.004
    comp.release.value = 0.16

    const warmthEQ = this.ctx.createBiquadFilter()
    warmthEQ.type = 'lowshelf'
    warmthEQ.frequency.value = 190
    warmthEQ.gain.value = 2.4
    this.warmthEQ = warmthEQ

    this.masterGain = this.ctx.createGain()
    this.masterGain.gain.value = 0.72 * Math.pow(10, this.sampleAudio.gainDb / 20)

    this.dryBus = this.ctx.createGain()
    this.reverbBus = this.ctx.createGain()
    this.reverbBus.gain.value = 1.0

    this.reverbLowCut = this.ctx.createBiquadFilter()
    this.reverbLowCut.type = 'highpass'
    this.reverbLowCut.Q.value = 0.707
    this.reverbHighCut = this.ctx.createBiquadFilter()
    this.reverbHighCut.type = 'lowpass'
    this.reverbHighCut.Q.value = 0.707

    this.convolver = this.ctx.createConvolver()
    this.reverbWetGain = this.ctx.createGain()
    this.eqInputBus = this.ctx.createGain()
    this.eqInputBus.gain.value = 1.0

    this.dryBus.connect(this.eqInputBus)
    this.reverbBus.connect(this.reverbLowCut)
    this.reverbLowCut.connect(this.reverbHighCut)
    this.reverbHighCut.connect(this.convolver)
    this.convolver.connect(this.reverbWetGain)
    this.reverbWetGain.connect(this.eqInputBus)

    const chorus = createStereoChorusBus(this.ctx, this.eqInputBus)
    this.chorusBus = chorus.input
    this.chorusLfos = chorus.lfos

    this.eqNodeKey = '__init__'
    this.applySampleAudioGraph(true)

    warmthEQ.connect(comp)
    comp.connect(this.masterGain)

    this.peakAnalyser = this.ctx.createAnalyser()
    this.peakAnalyser.fftSize = 1024
    this.peakBuffer = new Float32Array(new ArrayBuffer(this.peakAnalyser.fftSize * 4))
    this.masterGain.connect(this.peakAnalyser)
    this.peakAnalyser.connect(this.ctx.destination)
    return true
  }

  private applyMasterGain(): void {
    if (!this.ctx || !this.masterGain) return
    const linear = Math.pow(10, this.sampleAudio.gainDb / 20)
    this.masterGain.gain.setTargetAtTime(linear, this.ctx.currentTime, 0.015)
  }

  private syncLiveEqChain(): void {
    if (!this.ctx || !this.eqInputBus || !this.warmthEQ) return
    const activeBands = this.sampleAudio.eqEnabled ? this.sampleAudio.eqBands : []
    const key = activeBands.map((b) => `${b.id}:${b.type}`).join('|')
    if (key === this.eqNodeKey && this.eqNodes.length === activeBands.length) {
      const now = this.ctx.currentTime
      for (let i = 0; i < activeBands.length; i++) {
        const band = activeBands[i]
        const node = this.eqNodes[i]
        node.frequency.setTargetAtTime(band.freq, now, 0.012)
        node.gain.setTargetAtTime(band.gain, now, 0.012)
        node.Q.setTargetAtTime(toWebAudioBiquadQ(band.type, band.q), now, 0.012)
      }
      return
    }

    try { this.eqInputBus.disconnect() } catch { /* ignore */ }
    for (const node of this.eqNodes) {
      try { node.disconnect() } catch { /* ignore */ }
    }
    this.eqNodes = []

    let prev: AudioNode = this.eqInputBus
    for (const band of activeBands) {
      const filter = this.ctx.createBiquadFilter()
      filter.type = band.type
      filter.frequency.value = band.freq
      filter.gain.value = band.gain
      filter.Q.value = toWebAudioBiquadQ(band.type, band.q)
      prev.connect(filter)
      this.eqNodes.push(filter)
      prev = filter
    }
    prev.connect(this.warmthEQ)
    this.eqNodeKey = key
  }

  private applySampleAudioGraph(immediateIr: boolean): void {
    if (!this.ctx) return
    const now = this.ctx.currentTime
    const cfg = this.sampleAudio

    this.applyMasterGain()

    const { dryGain, wetGain } = computeReverbBusGains(cfg)
    if (this.dryBus) this.dryBus.gain.setTargetAtTime(dryGain, now, 0.015)
    if (this.reverbWetGain) this.reverbWetGain.gain.setTargetAtTime(wetGain, now, 0.02)
    if (this.reverbLowCut) this.reverbLowCut.frequency.setTargetAtTime(cfg.reverbLowCutHz, now, 0.015)
    if (this.reverbHighCut) this.reverbHighCut.frequency.setTargetAtTime(cfg.reverbHighCutHz, now, 0.015)

    this.syncLiveEqChain()

    const irSig = getReverbIRSignature(cfg)
    if (this.convolver && irSig !== this.lastIrSig) {
      const rebuild = () => {
        this.irRebuildTimer = undefined
        if (!this.ctx || !this.convolver) return
        this.lastIrSig = getReverbIRSignature(this.sampleAudio)
        this.convolver.buffer = buildConfiguredRoomIR(this.ctx, this.sampleAudio)
      }
      if (this.irRebuildTimer !== undefined) clearTimeout(this.irRebuildTimer)
      if (immediateIr) rebuild()
      else this.irRebuildTimer = setTimeout(rebuild, 75)
    }
  }

  async start(): Promise<void> {
    if (!this.ensureAudioGraph() || !this.ctx) return
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume().catch(() => {})
    }
    if (!this.sf2.isFontLoaded && this.sf2.currentStatus.phase !== 'loading') {
      void this.sf2.loadFont(
        this.ctx,
        this.selection.fontId,
        this.selection.presetMode,
        this.selection.presetKey,
      )
    }
  }

  async setSelection(
    fontId: string,
    presetMode: SoundFontPresetMode,
    presetKey: string,
  ): Promise<boolean> {
    const safeFontId = fontId || BUILTIN_SOUNDFONT_ID
    const safeMode: SoundFontPresetMode = presetMode === 'fixed' ? 'fixed' : 'auto-gm'
    const safeKey = presetKey || '0:0'
    this.selection = {
      fontId: safeFontId,
      presetMode: safeMode,
      presetKey: safeKey,
    }
    if (!this.ctx && typeof window !== 'undefined') {
      // Do not force AudioContext creation on passive hydration before user gesture,
      // unless user is actively selecting in UI after ctx exists.
      return false
    }
    return this.sf2.loadFont(this.ctx, safeFontId, safeMode, safeKey)
  }

  setSampleAudioConfig(next: SampleAudioConfig): void {
    const prev = this.sampleAudio
    this.sampleAudio = cloneSampleAudioConfig(next)
    if (!next.pedalEnabled && prev.pedalEnabled) {
      this.sf2.setPedal(0, 0)
      this.lastPedalDown = false
    }
    this.applySampleAudioGraph(false)
  }

  getPeakDbfs(): number {
    if (!this.peakAnalyser || !this.peakBuffer || this.ctx?.state !== 'running') {
      return -Infinity
    }
    this.peakAnalyser.getFloatTimeDomainData(this.peakBuffer)
    let peak = 0
    for (let i = 0; i < this.peakBuffer.length; i++) {
      const a = Math.abs(this.peakBuffer[i])
      if (a > peak) peak = a
    }
    return peak > 1e-6 ? 20 * Math.log10(peak) : -Infinity
  }

  private triggerPedalNoise(down: boolean): void {
    if (!this.ctx || !this.dryBus || !this.reverbBus || this.ctx.state !== 'running') return
    const amount = this.sampleAudio.pedalNoise
    if (!this.sampleAudio.pedalEnabled || amount <= 0.004) return
    const now = this.ctx.currentTime
    if (now - this.lastPedalNoiseAt < 0.085) return
    this.lastPedalNoiseAt = now

    if (!this.pedalNoiseBuffer) {
      const sr = this.ctx.sampleRate
      const len = Math.floor(sr * 0.16)
      const buf = this.ctx.createBuffer(1, len, sr)
      const ch = buf.getChannelData(0)
      let lp = 0
      for (let i = 0; i < len; i++) {
        const t = i / sr
        const n = Math.random() * 2 - 1
        lp += (n - lp) * 0.14
        const thump = Math.sin(2 * Math.PI * (58 - t * 90) * t) * Math.exp(-t * 42)
        const air = lp * Math.exp(-t * 24)
        ch[i] = thump * 0.55 + air * 0.65
      }
      this.pedalNoiseBuffer = buf
    }

    const src = this.ctx.createBufferSource()
    src.buffer = this.pedalNoiseBuffer
    src.playbackRate.value = down ? 0.94 : 1.12
    const filter = this.ctx.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.value = down ? 180 : 250
    filter.Q.value = 0.85
    const gain = this.ctx.createGain()
    const level = amount * (down ? 0.24 : 0.17)
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.linearRampToValueAtTime(level, now + 0.012)
    gain.gain.exponentialRampToValueAtTime(0.0002, now + 0.14)

    src.connect(filter)
    filter.connect(gain)
    gain.connect(this.dryBus)
    gain.connect(this.reverbBus)
    src.onended = () => {
      try { src.disconnect() } catch { /* ignore */ }
      try { filter.disconnect() } catch { /* ignore */ }
      try { gain.disconnect() } catch { /* ignore */ }
    }
    src.start(now)
    src.stop(now + 0.16)
  }

  setPedal(sustain: number, soft: number): void {
    this.pedalSustain = clamp(sustain, 0, 1)
    this.pedalSoft = clamp(soft, 0, 1)
    const enabled = this.sampleAudio.pedalEnabled
    const effSustain = enabled ? this.pedalSustain : 0
    const effSoft = enabled ? clamp(this.pedalSoft * this.sampleAudio.softPedalStrength, 0, 1.5) : 0
    const isDown = effSustain >= 0.25
    if (isDown !== this.lastPedalDown) {
      this.lastPedalDown = isDown
      this.triggerPedalNoise(isDown)
    }
    this.sf2.setPedal(effSustain, effSoft)
  }

  async preloadPrograms(entries: ReadonlyArray<{ program: number; bank?: number }>): Promise<void> {
    if (!this.ctx) return
    if (!this.sf2.isFontLoaded) {
      await this.sf2.loadFont(
        this.ctx,
        this.selection.fontId,
        this.selection.presetMode,
        this.selection.presetKey,
      )
    }
    const unique = new Map<string, { program: number; bank: number }>()
    for (const item of entries) {
      const bank = item.bank ?? 0
      const key = `${bank}:${item.program}`
      if (!unique.has(key)) unique.set(key, { program: item.program, bank })
    }
    await Promise.all([...unique.values()].map(item =>
      this.sf2.ensurePresetHydrated(this.ctx, item.program, item.bank, false).catch(() => null),
    ))
  }

  async noteOn(
    ownerId: string,
    voiceId: string,
    noteId: number,
    velocity = 80,
    program = 0,
    volumeScale = 1,
    bank = 0,
  ): Promise<void> {
    const safeVolumeScale = Math.max(0, Math.min(1, Number.isFinite(volumeScale) ? volumeScale : 1))
    if (safeVolumeScale <= 0) return
    const key = this.voiceKey(ownerId, voiceId)
    this.cancelled.delete(key)
    if (this.ctx && (this.ctx.state === 'suspended' || (this.ctx.state as string) === 'interrupted')) {
      void this.ctx.resume().catch(() => {})
    }
    if (!this.ctx || !this.dryBus || !this.reverbBus) {
      this.pendingNoteOns.add(key)
      try {
        await this.start()
      } finally {
        this.pendingNoteOns.delete(key)
      }
      if (this.cancelled.has(key)) {
        this.cancelled.delete(key)
        return
      }
    }
    if (!this.ctx || !this.dryBus || !this.reverbBus) return

    const ownerVol = this.getOwnerVolume(ownerId)
    const combinedScale = clamp(safeVolumeScale * ownerVol, 0, 1.5)
    if (combinedScale <= 0) return

    const cfg = this.sampleAudio
    const effMidi = bank === 128 ? clamp(noteId, 0, 127) : clamp(noteId + cfg.transpose, 12, 120)
    const rawVel = clamp((velocity || 80) / 127, 0.04, 1.0)
    const shapedVel = shapeSampleVelocity(rawVel, cfg)
    const effSustain = cfg.pedalEnabled ? this.pedalSustain : 0
    const effSoft = cfg.pedalEnabled ? clamp(this.pedalSoft * cfg.softPedalStrength, 0, 1.5) : 0

    let played = this.sf2.playVoice(
      this.ctx,
      this.dryBus,
      this.reverbBus,
      this.chorusBus,
      ownerId,
      voiceId,
      {
        midi: effMidi,
        velocity: shapedVel,
        program,
        bank,
        durationSec: Infinity,
        sustainAmt: effSustain,
        softAmt: effSoft,
        releaseScale: cfg.releaseSec / 0.45,
        detuneCents: cfg.detuneCents,
        gainScale: combinedScale,
      },
    )
    if (played) return

    // Hydrate preset on demand, then play if voice was not already released.
    this.pendingNoteOns.add(key)
    let hydrated
    try {
      hydrated = await this.sf2.ensurePresetHydrated(this.ctx, program, bank, false)
    } finally {
      this.pendingNoteOns.delete(key)
    }
    if (this.cancelled.has(key)) {
      this.cancelled.delete(key)
      return
    }
    if (hydrated) {
      played = this.sf2.playVoice(
        this.ctx,
        this.dryBus,
        this.reverbBus,
        this.chorusBus,
        ownerId,
        voiceId,
        {
          midi: effMidi,
          velocity: shapedVel,
          program,
          bank,
          durationSec: Infinity,
          sustainAmt: effSustain,
          softAmt: effSoft,
          releaseScale: cfg.releaseSec / 0.45,
          detuneCents: cfg.detuneCents,
          gainScale: combinedScale,
        },
      )
      if (played) return
    }

    if (this.sf2.currentStatus.phase === 'error') {
      this.fallbackNoteOn(ownerId, voiceId, effMidi, velocity, combinedScale)
    }
  }

  noteOff(ownerId: string, voiceId: string): void {
    const key = this.voiceKey(ownerId, voiceId)
    if (this.pendingNoteOns.has(key)) {
      this.cancelled.add(key)
    }
    this.sf2.releaseVoice(ownerId, voiceId)
    this.fallbackNoteOff(key)
  }

  allNotesOff(ownerId?: string): void {
    if (ownerId) {
      const prefix = `${ownerId}::`
      for (const key of [...this.cancelled]) {
        if (key.startsWith(prefix)) this.cancelled.delete(key)
      }
      for (const key of [...this.pendingNoteOns]) {
        if (key.startsWith(prefix)) this.pendingNoteOns.delete(key)
      }
      this.sf2.allNotesOff(ownerId)
      for (const [key, voice] of [...this.fallbackActive.entries()]) {
        if (voice.ownerId === ownerId) this.fallbackNoteOff(key)
      }
      return
    }
    this.cancelled.clear()
    this.pendingNoteOns.clear()
    this.sf2.allNotesOff()
    for (const key of [...this.fallbackActive.keys()]) this.fallbackNoteOff(key)
  }

  async playPreviewChord(): Promise<void> {
    await this.start()
    if (!this.ctx || !this.dryBus || !this.reverbBus) return
    if (!this.sf2.isFontLoaded) {
      await this.sf2.loadFont(
        this.ctx,
        this.selection.fontId,
        this.selection.presetMode,
        this.selection.presetKey,
      )
    }
    await this.sf2.ensurePresetHydrated(this.ctx, 0, 0, false)
    if (this.previewTimer !== undefined) {
      clearTimeout(this.previewTimer)
      this.previewTimer = undefined
    }
    const owner = '__preview__'
    this.sf2.allNotesOff(owner)
    const chord = [60, 64, 67, 72]
    chord.forEach((note, idx) => {
      const delay = idx * 45
      window.setTimeout(() => {
        void this.noteOn(owner, `prev-${idx}`, note, 92, 0, 0.9, 0)
      }, delay)
    })
    this.previewTimer = window.setTimeout(() => {
      chord.forEach((_, idx) => this.noteOff(owner, `prev-${idx}`))
      this.previewTimer = undefined
    }, 1100)
  }

  private fallbackNoteOn(ownerId: string, voiceId: string, noteId: number, velocity = 80, volumeScale = 1): void {
    const key = this.voiceKey(ownerId, voiceId)
    if (!this.ctx || !this.eqInputBus || this.fallbackActive.has(key)) return
    const now = this.ctx.currentTime
    const oscillator = this.ctx.createOscillator()
    const gain = this.ctx.createGain()
    oscillator.type = 'triangle'
    oscillator.frequency.value = 440 * 2 ** ((noteId - 69) / 12)
    gain.gain.setValueAtTime(0, now)
    gain.gain.linearRampToValueAtTime(Math.max(0.03, velocity / 127) * 0.18 * volumeScale, now + 0.01)
    oscillator.connect(gain)
    gain.connect(this.eqInputBus)
    oscillator.start(now)
    this.fallbackActive.set(key, { ownerId, voiceId, oscillator, gain })
  }

  private fallbackNoteOff(key: string): void {
    const voice = this.fallbackActive.get(key)
    if (!voice || !this.ctx) return
    const now = this.ctx.currentTime
    voice.gain.gain.cancelScheduledValues(now)
    voice.gain.gain.setValueAtTime(voice.gain.gain.value, now)
    voice.gain.gain.linearRampToValueAtTime(0.0001, now + 0.08)
    voice.oscillator.onended = () => {
      try { voice.oscillator.disconnect() } catch { /* ignore */ }
      try { voice.gain.disconnect() } catch { /* ignore */ }
    }
    voice.oscillator.stop(now + 0.09)
    this.fallbackActive.delete(key)
  }

  dispose(): void {
    if (this.irRebuildTimer !== undefined) {
      clearTimeout(this.irRebuildTimer)
      this.irRebuildTimer = undefined
    }
    this.allNotesOff()
    for (const osc of this.chorusLfos) {
      try { osc.stop() } catch { /* ignore */ }
    }
    this.chorusLfos = []
    this.chorusBus = null
    this.ctx?.close().catch(() => {})
    this.ctx = null
  }
}

export const sharedSoundFontEngine = new SharedSoundFontEngine()
