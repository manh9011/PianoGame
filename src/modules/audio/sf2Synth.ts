/**
 * Multi-program SF2/SF3 Web Audio synthesizer engine ported from vpiano-3d-vue.
 *
 * Preserves full SF2.04 DSP (imod/pmod modulators, VolEnv AHDSR, ModEnv pitch/filter,
 * Dual LFOs, looping modes 1 & 3, MS Basic.sf3 calibrated makeup gain and filter safety)
 * while adding an LRU hydrated-preset cache for multi-instrument GM MIDI playback.
 */

import {
  evaluateFilterModulatorsCents,
  evaluateZoneModulators,
  hzToAbsCents,
  pickDefaultPresetKey,
  resolveGmPreset,
  SF2_GEN,
  type SF2CompiledZone,
  type SF2EvaluatedModDeltas,
  type SF2ModEnv,
  type SF2Preset,
} from './sf2Parser'
import {
  countPresetUniqueSamples,
  formatByteSize,
  hydratePresetSamples,
  loadSoundFontById,
  sampleKeyForZone,
  selectCorePresetSampleKeys,
  type HydratedSampleData,
  type LoadedSoundFontData,
} from './sf2Store'
import { shapeSampleVelocity, type VelocityPoint } from './sampleAudioSettings'

export type SoundFontPresetMode = 'auto-gm' | 'fixed'
export type SF2Phase = 'idle' | 'loading' | 'ready' | 'error'

export interface SF2EngineStatus {
  phase: SF2Phase
  message: string
  fontId?: string
  fontName?: string
  presetName?: string
  presetCount?: number
}

export interface MultiProgramOfflineNote {
  timeSec: number
  midi: number
  durationSec: number
  velocity: number
  program: number
  bank: number
  volumeScale: number
  staccato: boolean
  dynamics: number
  pedalSustain: number
  pedalSoft: number
}

export interface SF2PlayVoiceParams {
  midi: number
  velocity: number
  program?: number
  bank?: number
  durationSec?: number
  staccato?: boolean
  dyn?: number
  sustainAmt?: number
  softAmt?: number
  releaseScale?: number
  detuneCents?: number
  gainScale?: number
}

type SynthBaseAudioContext = BaseAudioContext & {
  createStereoPanner?: () => StereoPannerNode
}

interface ActiveSF2Voice {
  ownerId: string
  voiceId: string
  program: number
  bank: number
  source: AudioBufferSourceNode
  gainNode: GainNode
  toneFilter?: BiquadFilterNode
  lfos?: OscillatorNode[]
  loopReleaseTimer?: ReturnType<typeof setTimeout>
  modEnvRelease?: {
    releaseSec: number
    baseCutoffHz: number
    hasFilter: boolean
    hasPitch: boolean
  }
  sampleModes: number
  midi: number
  peakGain: number
  releaseSec: number
  isSlowResonance: boolean
  naturalEndAt: number | null
  cleanupNodes: AudioNode[]
  held: boolean
  sustained: boolean
  exclusiveClass: number
  startedAt: number
  stoppingAt?: number
  stopping: boolean
  fastStopping?: boolean
}

export interface VoiceStealCandidate {
  held: boolean
  sustained: boolean
  stopping: boolean
  fastStopping?: boolean
  isSlowResonance?: boolean
  startedAt: number
  stoppingAt?: number
}

interface HydratedPresetCache {
  preset: SF2Preset
  buffers: Map<string, AudioBuffer>
  rawPcm: Map<string, HydratedSampleData>
  attenMakeupDb: number
  fullHydrated: boolean
  tier1Promise: Promise<boolean> | null
  fullPromise: Promise<boolean> | null
  lastUsedAt: number
}

export const MAX_ACTIVE_VOICES = 128
export const SLOW_RESONANCE_VOICE_THRESHOLD = 40
export const MAX_DECAYING_RELEASE_SEC = 2.5
const MAX_CACHED_PRESETS = 16

function voiceStealTier(v: VoiceStealCandidate): number {
  if (v.stopping) return v.isSlowResonance ? 0 : 1
  if (!v.held) return v.isSlowResonance ? 2 : 3
  return v.isSlowResonance ? 4 : 5
}

/**
 * Selects voices to fast-stop when active non-draining voices exceed `maxVoices`.
 * Priority: already-released `stopping` tails first (slow-resonance auxiliary layers
 * before primary), pedal-`sustained` notes second, actively `held` notes only as a last resort.
 */
export function selectVoicesToSteal<T extends VoiceStealCandidate>(
  voices: Iterable<T>,
  needed: number,
  maxVoices = MAX_ACTIVE_VOICES,
): T[] {
  const eligible: T[] = []
  for (const v of voices) {
    if (!v.fastStopping) eligible.push(v)
  }
  if (eligible.length + needed <= maxVoices) return []
  const excess = Math.min(eligible.length, eligible.length + needed - maxVoices)
  eligible.sort((a, b) => {
    const tierDiff = voiceStealTier(a) - voiceStealTier(b)
    if (tierDiff !== 0) return tierDiff
    if (a.stopping && b.stopping) {
      return (a.stoppingAt ?? a.startedAt) - (b.stoppingAt ?? b.startedAt)
    }
    return a.startedAt - b.startedAt
  })
  return eligible.slice(0, excess)
}

/**
 * Returns true when a zone's modulation envelope opens immediately and holds flat
 * long enough (e.g. MS_Basic Grand Piano: 2ms attack, 2.2-11.5s hold) that a static
 * k-rate lowpass filter at peak cutoff preserves tone while avoiding per-sample
 * a-rate BiquadFilter coefficient recomputation in Chromium.
 */
export function shouldUseStaticModEnvFilter(modEnv: ComputedZoneModEnv | null): boolean {
  return Boolean(
    modEnv &&
    modEnv.delaySec <= 0.005 &&
    modEnv.attackSec <= 0.025 &&
    modEnv.holdSec >= 1.5 &&
    modEnv.toFilterFcCents > 0,
  )
}

/**
 * Drops redundant slow-attack sympathetic resonance layers (`attackSec >= 0.5`)
 * when active voice count reaches `threshold`, preserving slow pads/strings
 * whose zones are all slow-attack.
 */
export function filterZonesForVoiceLoad(
  zones: readonly SF2CompiledZone[],
  activeNonDrainingCount: number,
  threshold = SLOW_RESONANCE_VOICE_THRESHOLD,
): SF2CompiledZone[] {
  if (activeNonDrainingCount < threshold) return [...zones]
  const primary = zones.filter((z) => z.attackSec < 0.5)
  if (primary.length > 0 && primary.length < zones.length) return primary
  return [...zones]
}

/**
 * Computes effective non-fast release duration, shortening already-inaudible tails,
 * un-swelled sympathetic resonance layers, and excessively long decaying treble releases.
 */
export function computeEffectiveReleaseSec(params: {
  baseReleaseSec: number
  curVal: number
  peakGain: number
  isSlowResonance: boolean
  naturalEndAt: number | null
  now: number
}): number {
  if (params.curVal <= 0.0004) return 0.03
  const decayedDb = clamp(-20 * Math.log10(params.curVal / Math.max(0.0001, params.peakGain)), 0, 96)
  const remainingFrac = Math.max(0.08, (100 - decayedDb) / 100)
  let rel = Math.max(0.03, params.baseReleaseSec * remainingFrac)
  if (params.isSlowResonance && params.curVal < params.peakGain * 0.25) {
    rel = Math.min(rel, 0.25)
  }
  if (params.naturalEndAt !== null) {
    rel = Math.min(rel, Math.max(0.12, Math.min(MAX_DECAYING_RELEASE_SEC, params.naturalEndAt - params.now)))
  }
  return rel
}
const nativeDecoderCtxCache = new Map<number, OfflineAudioContext>()

/**
 * Decodes an SF3 Ogg Vorbis sample at its native `sampleRate` using a tiny
 * cached OfflineAudioContext when `sampleRate !== ctx.sampleRate`, skipping
 * expensive 44.1 -> 48 kHz offline resampling (~40% faster + less RAM).
 */
export function decodeVorbisNative(
  ctx: BaseAudioContext,
  encoded: ArrayBuffer,
  sampleRate?: number,
): Promise<AudioBuffer> {
  const sr = sampleRate ? Math.round(sampleRate) : 0
  if (
    sr >= 8000 &&
    sr <= 96000 &&
    sr !== Math.round(ctx.sampleRate) &&
    typeof OfflineAudioContext !== 'undefined'
  ) {
    let decoderCtx = nativeDecoderCtxCache.get(sr)
    if (!decoderCtx) {
      try {
        decoderCtx = new OfflineAudioContext(1, 1, sr)
        if (nativeDecoderCtxCache.size >= 8) nativeDecoderCtxCache.clear()
        nativeDecoderCtxCache.set(sr, decoderCtx)
      } catch {
        decoderCtx = undefined
      }
    }
    if (decoderCtx) {
      return decoderCtx.decodeAudioData(encoded)
    }
  }
  return ctx.decodeAudioData(encoded)
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

function rangeDist(v: number, lo: number, hi: number): number {
  if (v < lo) return lo - v
  if (v > hi) return v - hi
  return 0
}

/**
 * Selects all matching SF2 zones for `(midi, midiVel)` while preserving stereo
 * L/R pairs and providing graceful nearest-velocity / nearest-key fallbacks.
 */
export function selectMatchingZones(
  zones: readonly SF2CompiledZone[],
  midi: number,
  midiVel: number,
  hasSample?: (zone: SF2CompiledZone) => boolean,
): SF2CompiledZone[] {
  if (zones.length === 0) return []

  const selectFrom = (pool: readonly SF2CompiledZone[]): SF2CompiledZone[] => {
    if (pool.length === 0) return []
    const exact: SF2CompiledZone[] = []
    for (const z of pool) {
      if (midi >= z.keyLo && midi <= z.keyHi && midiVel >= z.velLo && midiVel <= z.velHi) {
        exact.push(z)
      }
    }
    if (exact.length > 0) return exact

    let bestKeyDist = Infinity
    let bestKeyLo = Infinity
    for (const z of pool) {
      const d = rangeDist(midi, z.keyLo, z.keyHi)
      if (d < bestKeyDist || (d === bestKeyDist && z.keyLo < bestKeyLo)) {
        bestKeyDist = d
        bestKeyLo = z.keyLo
      }
    }
    const keyMatches = pool.filter(
      (z) => rangeDist(midi, z.keyLo, z.keyHi) === bestKeyDist && (bestKeyDist === 0 || z.keyLo === bestKeyLo),
    )

    let bestVelDist = Infinity
    for (const z of keyMatches) {
      const d = rangeDist(midiVel, z.velLo, z.velHi)
      if (d < bestVelDist) bestVelDist = d
    }
    return keyMatches.filter((z) => rangeDist(midiVel, z.velLo, z.velHi) === bestVelDist)
  }

  const matched = selectFrom(zones)
  if (!hasSample || (matched.length > 0 && matched.every(hasSample))) {
    return matched
  }
  const available = zones.filter(hasSample)
  return available.length > 0 ? selectFrom(available) : matched
}

/** Computes SF2 pitch playback rate ratio relative to zone root key & tuning. */
export function computeZonePlaybackRate(zone: SF2CompiledZone, midi: number): number {
  const semis = (midi - zone.rootKey) * (zone.scaleTuning / 100) + zone.tuneCents / 100
  return Math.pow(2, semis / 12)
}

function tcDeltaMul(deltaTc: number): number {
  if (!deltaTc) return 1
  return Math.pow(2, clamp(deltaTc, -12000, 12000) / 1200)
}

/** Computes key-scaled hold & decay seconds per SF2 keynumToVolEnv* generators (plus optional modulator deltas). */
export function computeZoneEnvelope(
  zone: SF2CompiledZone,
  midi: number,
  modDeltas?: SF2EvaluatedModDeltas,
): {
  delaySec: number
  attackSec: number
  holdSec: number
  decaySec: number
  sustainLevel: number
  releaseSec: number
} {
  const keyDelta = 60 - midi
  const holdMul = zone.keynumToHoldTc !== 0 ? Math.pow(2, (zone.keynumToHoldTc * keyDelta) / 1200) : 1
  const decayMul = zone.keynumToDecayTc !== 0 ? Math.pow(2, (zone.keynumToDecayTc * keyDelta) / 1200) : 1
  const d = (op: number) => modDeltas?.byDest.get(op) ?? 0
  const sustainModCb = d(SF2_GEN.SUSTAIN_VOL_ENV)
  const sustainLevel = sustainModCb !== 0
    ? clamp(zone.sustainLevel * Math.pow(10, -sustainModCb / 200), 0, 1)
    : clamp(zone.sustainLevel, 0, 1)
  return {
    delaySec: clamp(zone.delaySec * tcDeltaMul(d(SF2_GEN.DELAY_VOL_ENV)), 0, 20),
    attackSec: clamp(zone.attackSec * tcDeltaMul(d(SF2_GEN.ATTACK_VOL_ENV)), 0.002, 10),
    holdSec: clamp(zone.holdSec * holdMul * tcDeltaMul(d(SF2_GEN.HOLD_VOL_ENV)), 0, 30),
    decaySec: clamp(zone.decaySec * decayMul * tcDeltaMul(d(SF2_GEN.DECAY_VOL_ENV)), 0.005, 60),
    sustainLevel,
    releaseSec: clamp(zone.releaseSec * tcDeltaMul(d(SF2_GEN.RELEASE_VOL_ENV)), 0.02, 15),
  }
}

export interface ComputedZoneModEnv {
  toFilterFcCents: number
  toPitchCents: number
  delaySec: number
  attackSec: number
  holdSec: number
  decaySec: number
  sustainLevel: number
  releaseSec: number
}

/** Computes key-scaled and modulated SF2.04 Modulation Envelope parameters. */
export function computeZoneModEnv(
  zone: SF2CompiledZone,
  midi: number,
  modDeltas?: SF2EvaluatedModDeltas,
): ComputedZoneModEnv | null {
  const raw: SF2ModEnv | null = zone.modEnv ?? (zone.modEnvFilter
    ? {
        toFilterFcCents: zone.modEnvFilter.toFilterFcCents,
        toPitchCents: 0,
        delaySec: zone.modEnvFilter.delaySec,
        attackSec: zone.modEnvFilter.attackSec,
        holdSec: zone.modEnvFilter.holdSec,
        decaySec: zone.modEnvFilter.decaySec,
        sustainLevel: zone.modEnvFilter.sustainLevel,
        releaseSec: 0.05,
        keynumToHoldTc: 0,
        keynumToDecayTc: 0,
      }
    : null)
  const d = (op: number) => modDeltas?.byDest.get(op) ?? 0
  const toFilterFcCents = clamp((raw?.toFilterFcCents ?? 0) + d(SF2_GEN.MOD_ENV_TO_FILTER_FC), -12000, 12000)
  const toPitchCents = clamp((raw?.toPitchCents ?? 0) + d(SF2_GEN.MOD_ENV_TO_PITCH), -12000, 12000)
  if (!raw || (Math.abs(toFilterFcCents) < 1 && Math.abs(toPitchCents) < 0.5)) return null

  const keyDelta = 60 - midi
  const holdMul = raw.keynumToHoldTc !== 0 ? Math.pow(2, (raw.keynumToHoldTc * keyDelta) / 1200) : 1
  const decayMul = raw.keynumToDecayTc !== 0 ? Math.pow(2, (raw.keynumToDecayTc * keyDelta) / 1200) : 1
  return {
    toFilterFcCents,
    toPitchCents,
    delaySec: clamp(raw.delaySec * tcDeltaMul(d(SF2_GEN.DELAY_MOD_ENV)), 0, 20),
    attackSec: clamp(raw.attackSec * tcDeltaMul(d(SF2_GEN.ATTACK_MOD_ENV)), 0.002, 10),
    holdSec: clamp(raw.holdSec * holdMul * tcDeltaMul(d(SF2_GEN.HOLD_MOD_ENV)), 0, 30),
    decaySec: clamp(raw.decaySec * decayMul * tcDeltaMul(d(SF2_GEN.DECAY_MOD_ENV)), 0.005, 60),
    sustainLevel: clamp(raw.sustainLevel - d(SF2_GEN.SUSTAIN_MOD_ENV) / 1000, 0, 1),
    releaseSec: clamp(raw.releaseSec * tcDeltaMul(d(SF2_GEN.RELEASE_MOD_ENV)), 0.01, 15),
  }
}

export interface ComputedZoneLfo {
  delayModLfoSec: number
  freqModLfoHz: number
  modLfoToPitchCents: number
  modLfoToFilterFcCents: number
  modLfoToVolumeCb: number
  delayVibLfoSec: number
  freqVibLfoHz: number
  vibLfoToPitchCents: number
}

/** Computes modulated SF2.04 Mod LFO & Vib LFO parameters (returns null when all depths are inactive). */
export function computeZoneLfo(
  zone: SF2CompiledZone,
  modDeltas?: SF2EvaluatedModDeltas,
): ComputedZoneLfo | null {
  const base = zone.lfo
  const d = (op: number) => modDeltas?.byDest.get(op) ?? 0
  const modLfoToPitchCents = clamp((base?.modLfoToPitchCents ?? 0) + d(SF2_GEN.MOD_LFO_TO_PITCH), -12000, 12000)
  const modLfoToFilterFcCents = clamp((base?.modLfoToFilterFcCents ?? 0) + d(SF2_GEN.MOD_LFO_TO_FILTER_FC), -12000, 12000)
  const modLfoToVolumeCb = clamp((base?.modLfoToVolumeCb ?? 0) + d(SF2_GEN.MOD_LFO_TO_VOLUME), -960, 960)
  const vibLfoToPitchCents = clamp((base?.vibLfoToPitchCents ?? 0) + d(SF2_GEN.VIB_LFO_TO_PITCH), -12000, 12000)
  if (
    Math.abs(modLfoToPitchCents) < 0.5 &&
    Math.abs(modLfoToFilterFcCents) < 1 &&
    Math.abs(modLfoToVolumeCb) < 0.5 &&
    Math.abs(vibLfoToPitchCents) < 0.5
  ) {
    return null
  }
  return {
    delayModLfoSec: clamp((base?.delayModLfoSec ?? 0) * tcDeltaMul(d(SF2_GEN.DELAY_MOD_LFO)), 0, 20),
    freqModLfoHz: clamp((base?.freqModLfoHz ?? 8.1758) * tcDeltaMul(d(SF2_GEN.FREQ_MOD_LFO)), 0.001, 110),
    modLfoToPitchCents,
    modLfoToFilterFcCents,
    modLfoToVolumeCb,
    delayVibLfoSec: clamp((base?.delayVibLfoSec ?? 0) * tcDeltaMul(d(SF2_GEN.DELAY_VIB_LFO)), 0, 20),
    freqVibLfoHz: clamp((base?.freqVibLfoHz ?? 8.1758) * tcDeltaMul(d(SF2_GEN.FREQ_VIB_LFO)), 0.001, 110),
    vibLfoToPitchCents,
  }
}

function centsToFilterHz(cents: number): number {
  const clamped = clamp(cents, 1500, 13500)
  return clamp(8.175798915643707 * Math.pow(2, clamped / 1200), 20, 20000)
}

/**
 * Computes preset-level attenuation makeup gain (in dB) so SoundFonts authored
 * with multi-channel orchestral headroom (e.g. MS Basic Grand Piano at 8.4-10.5 dB
 * attenuation) match solo piano loudness without altering internal zone balance.
 */
export function computePresetAttenMakeupDb(preset: Pick<SF2Preset, 'zones'>): number {
  if (!preset.zones.length) return 0
  let minPrimary = Infinity
  let minAny = Infinity
  for (const z of preset.zones) {
    if (z.attenuationDb < minAny) minAny = z.attenuationDb
    if (z.attackSec < 0.25 && z.attenuationDb < minPrimary) minPrimary = z.attenuationDb
  }
  const baseMin = Number.isFinite(minPrimary) ? minPrimary : minAny
  if (!Number.isFinite(baseMin) || baseMin <= 0.5) return 0
  return Math.min(8.5, baseMin * 0.82)
}

export interface ComputedZoneFilter {
  cutoffHz: number
  qDb: number
  gainComp: number
  modEnvPeakHz?: number
  modEnvSustainHz?: number
}

function openModulatorFloorFilter(
  zone: SF2CompiledZone,
  baseFcCents: number,
  v: number,
  softMul: number,
  midi: number,
): ComputedZoneFilter {
  if (zone.attackSec >= 0.5) {
    const cutoffHz = clamp(zone.filterFcHz * (1.2 + v * 1.4) * softMul, 300, 2400)
    return { cutoffHz, qDb: -3.01, gainComp: 1 }
  }
  const openedCents = baseFcCents + (2400 + 4800 * Math.pow(v, 0.85)) + (midi - 36) * 55
  const cutoffHz = clamp(centsToFilterHz(openedCents) * softMul, 400, 20000)
  return { cutoffHz, qDb: -3.01, gainComp: 1 }
}

/**
 * Computes effective lowpass filter cutoff, Web Audio Q (in dB), and SF2 spec
 * passband gain compensation (`-Q/2` dB).
 */
export function computeZoneFilter(
  zone: SF2CompiledZone,
  vel: number,
  softAmt: number,
  midi = 60,
  modDeltas?: SF2EvaluatedModDeltas,
  modEnv?: ComputedZoneModEnv | null,
): ComputedZoneFilter {
  const isSingleVelLayer = zone.velLo <= 1 && zone.velHi >= 126
  const softMul = Math.max(0.35, 1 - softAmt * 0.36)
  const v = clamp(vel, 0, 1)
  const midiVel = clamp(Math.round(v * 127), 1, 127)
  const baseFcCents = hzToAbsCents(zone.filterFcHz)
  const isModulatorFloorZone = zone.filterFcHz < 700 && zone.velHi >= 70

  if (zone.modulators !== undefined || zone.filterModulators !== undefined) {
    const useV3Mods = zone.modulators !== undefined && (zone.modulators.length > 0 || !zone.filterModulators?.length)
    const evaluated = modDeltas ?? (useV3Mods && zone.modulators !== undefined
      ? evaluateZoneModulators(zone.modulators, { midiVel, midiKey: midi, softPedal: softAmt })
      : null)
    const modCents = evaluated
      ? clamp(evaluated.byDest.get(SF2_GEN.INITIAL_FILTER_FC) ?? 0, -12000, 12000)
      : evaluateFilterModulatorsCents(zone.filterModulators ?? [], midiVel, midi)
    const hasCustomVelMod = evaluated
      ? evaluated.hasCustomVelFilterMod
      : (zone.filterModulators ?? []).some(
          (m) => (m.srcOper & 0x80) === 0 && (m.srcOper & 0x7f) === 2,
        )
    const defaultVelModCents = !hasCustomVelMod && isSingleVelLayer
      ? -2400 * Math.pow(1 - v, 1.4)
      : 0
    const effCents = clamp(baseFcCents + modCents + defaultVelModCents, 1500, 13500)
    const me = modEnv !== undefined ? modEnv : computeZoneModEnv(zone, midi, evaluated ?? undefined)
    const meFcCents = me?.toFilterFcCents ?? 0
    const peakCents = effCents + Math.max(0, meFcCents)

    if (isModulatorFloorZone && peakCents < 9000) {
      return openModulatorFloorFilter(zone, baseFcCents, v, softMul, midi)
    }

    const rawHz = centsToFilterHz(effCents)
    const cutoffHz = clamp(rawHz * softMul, 120, 20000)
    const filterQDeltaDb = evaluated ? (evaluated.byDest.get(SF2_GEN.INITIAL_FILTER_Q) ?? 0) / 10 : 0
    const effFilterQDb = clamp(zone.filterQDb + filterQDeltaDb, 0, 96)

    const filterBypassed = (zone.filterFcHz >= 19500 && modCents >= 0) || rawHz >= 19500
    const effectiveResDb = filterBypassed ? 0 : Math.max(0, Math.min(12, effFilterQDb - 3.01))
    const qDb = effectiveResDb > 0.05 ? effectiveResDb : -3.01
    const gainComp = effectiveResDb > 0.05 ? Math.pow(10, -effectiveResDb / 40) : 1

    let modEnvPeakHz: number | undefined
    let modEnvSustainHz: number | undefined
    if (me && Math.abs(meFcCents) >= 1) {
      modEnvPeakHz = clamp(centsToFilterHz(effCents + meFcCents) * softMul, 120, 20000)
      const sustainTargetCents = isModulatorFloorZone && me.decaySec <= 0.05
        ? effCents + meFcCents * Math.max(0.65, me.sustainLevel)
        : effCents + meFcCents * me.sustainLevel
      modEnvSustainHz = clamp(centsToFilterHz(sustainTargetCents) * softMul, 120, 20000)
    }
    return { cutoffHz, qDb, gainComp, modEnvPeakHz, modEnvSustainHz }
  }

  if (isModulatorFloorZone) {
    return openModulatorFloorFilter(zone, baseFcCents, v, softMul, midi)
  }

  if (zone.filterFcHz >= 19500) {
    const velMul = isSingleVelLayer ? Math.pow(2, -2.0 * Math.pow(1 - v, 1.4)) : 1
    const cutoffHz = clamp(zone.filterFcHz * velMul * softMul, 1200, 20000)
    return { cutoffHz, qDb: -3.01, gainComp: 1 }
  }

  const velMul = isSingleVelLayer ? Math.pow(2, -0.8 * Math.pow(1 - v, 1.6)) : 1
  const cutoffHz = clamp(zone.filterFcHz * velMul * softMul, 120, 20000)
  const effectiveResDb = Math.max(0, Math.min(12, zone.filterQDb - 3.01))
  const qDb = effectiveResDb > 0.05 ? effectiveResDb : -3.01
  const gainComp = effectiveResDb > 0.05 ? Math.pow(10, -effectiveResDb / 40) : 1
  return { cutoffHz, qDb, gainComp }
}

export function computeZoneFilterCutoff(zone: SF2CompiledZone, vel: number, softAmt: number, midi = 60): number {
  return computeZoneFilter(zone, vel, softAmt, midi).cutoffHz
}

export class SF2MultiSynth {
  private fontData: LoadedSoundFontData | null = null
  private fontId = ''
  private presetMode: SoundFontPresetMode = 'auto-gm'
  private fixedPresetKey = '0:0'
  private presetCache = new Map<string, HydratedPresetCache>()
  private liveVoices = new Set<ActiveSF2Voice>()
  private loadSeq = 0
  private fontLoadPromise: Promise<boolean> | null = null
  private sustainPedal = 0
  private softPedal = 0
  private status: SF2EngineStatus = {
    phase: 'idle',
    message: 'Idle',
  }
  private readonly listeners = new Set<(status: SF2EngineStatus) => void>()

  get currentStatus(): SF2EngineStatus { return this.status }
  get currentFontId(): string { return this.fontId }
  get currentPresetMode(): SoundFontPresetMode { return this.presetMode }
  get currentFixedPresetKey(): string { return this.fixedPresetKey }
  get loadedFont(): LoadedSoundFontData | null { return this.fontData }
  get isFontLoaded(): boolean { return this.fontData !== null }

  onStatusChange(cb: (status: SF2EngineStatus) => void): () => void {
    this.listeners.add(cb)
    try { cb(this.status) } catch { /* ignore */ }
    return () => { this.listeners.delete(cb) }
  }

  private emitStatus(next: SF2EngineStatus): void {
    this.status = next
    this.listeners.forEach((cb) => {
      try { cb(next) } catch { /* ignore */ }
    })
  }

  resolveTargetPreset(program = 0, bank = 0): SF2Preset | null {
    const presets = this.fontData?.record.compiled.presets
    if (!presets || presets.length === 0) return null
    if (this.presetMode === 'fixed') {
      const key = pickDefaultPresetKey(presets, this.fixedPresetKey)
      return presets.find((p) => p.key === key) ?? presets[0] ?? null
    }
    return resolveGmPreset(presets, program, bank)
  }

  async loadFont(
    ctx: BaseAudioContext | null,
    fontId: string,
    presetMode: SoundFontPresetMode = this.presetMode,
    fixedPresetKey = this.fixedPresetKey,
  ): Promise<boolean> {
    this.presetMode = presetMode
    this.fixedPresetKey = fixedPresetKey

    if (this.fontData && this.fontId === fontId) {
      const targetPreset = this.resolveTargetPreset(0, 0)
      if (targetPreset) {
        const entry = await this.hydratePresetEntry(ctx, targetPreset, false)
        if (entry) {
          this.emitStatus({
            phase: 'ready',
            message: `${targetPreset.name} • ${formatByteSize(this.fontData.record.fileSize)}`,
            fontId: this.fontData.record.id,
            fontName: this.fontData.record.name,
            presetName: targetPreset.name,
            presetCount: this.fontData.record.presets.length,
          })
          return true
        }
      }
      return true
    }

    if (this.fontLoadPromise && this.fontId === fontId) {
      return this.fontLoadPromise
    }

    const seq = ++this.loadSeq
    this.fontId = fontId
    this.emitStatus({
      phase: 'loading',
      message: 'Loading SoundFont...',
      fontId,
    })

    const promise = (async () => {
      try {
        const loaded = await loadSoundFontById(fontId, (msg) => {
          if (seq !== this.loadSeq) return
          this.emitStatus({
            phase: 'loading',
            message: msg,
            fontId,
          })
        })
        if (seq !== this.loadSeq) return false

        this.allNotesOff()
        this.presetCache.clear()
        this.fontData = loaded
        this.fontId = loaded.record.id
        this.fixedPresetKey = pickDefaultPresetKey(loaded.record.compiled.presets, fixedPresetKey)

        const defaultPreset = this.resolveTargetPreset(0, 0)
        if (!defaultPreset) {
          this.emitStatus({
            phase: 'error',
            message: 'SoundFont contains no playable presets',
            fontId: loaded.record.id,
            fontName: loaded.record.name,
          })
          return false
        }

        if (ctx) {
          await this.hydratePresetEntry(ctx, defaultPreset, false)
          if (seq !== this.loadSeq) return false
        }

        this.emitStatus({
          phase: 'ready',
          message: `${defaultPreset.name} • ${formatByteSize(loaded.record.fileSize)}`,
          fontId: loaded.record.id,
          fontName: loaded.record.name,
          presetName: defaultPreset.name,
          presetCount: loaded.record.presets.length,
        })
        return true
      } catch (err) {
        if (seq !== this.loadSeq) return false
        this.emitStatus({
          phase: 'error',
          message: err instanceof Error ? err.message : String(err),
          fontId,
        })
        return false
      } finally {
        if (seq === this.loadSeq) this.fontLoadPromise = null
      }
    })()

    this.fontLoadPromise = promise
    return promise
  }

  private evictCacheIfNeeded(): void {
    if (this.presetCache.size <= MAX_CACHED_PRESETS) return
    const entries = [...this.presetCache.entries()].sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt)
    while (this.presetCache.size > MAX_CACHED_PRESETS && entries.length > 0) {
      const [key] = entries.shift()!
      this.presetCache.delete(key)
    }
  }

  private promoteEntryBuffers(entry: HydratedPresetCache, ctx: BaseAudioContext): void {
    if (entry.rawPcm.size === 0) return
    for (const [key, sample] of entry.rawPcm) {
      if (!entry.buffers.has(key)) {
        const buf = ctx.createBuffer(1, sample.data.length, sample.sampleRate)
        buf.getChannelData(0).set(sample.data)
        entry.buffers.set(key, buf)
      }
    }
    entry.rawPcm.clear()
  }

  private async hydratePresetEntry(
    ctx: BaseAudioContext | null,
    preset: SF2Preset,
    full: boolean,
  ): Promise<HydratedPresetCache | null> {
    if (!this.fontData) return null
    const seq = this.loadSeq
    const key = preset.key
    let entry = this.presetCache.get(key)
    if (entry) {
      entry.lastUsedAt = Date.now()
      if (ctx) this.promoteEntryBuffers(entry, ctx)
      if (entry.fullHydrated && (entry.buffers.size > 0 || !ctx)) return entry
      if (!full && (entry.buffers.size > 0 || entry.rawPcm.size > 0)) return entry
      if (full && entry.fullPromise) {
        await entry.fullPromise
        if (ctx) this.promoteEntryBuffers(entry, ctx)
        return entry
      }
      if (!full && entry.tier1Promise) {
        await entry.tier1Promise
        return entry
      }
    } else {
      entry = {
        preset,
        buffers: new Map(),
        rawPcm: new Map(),
        attenMakeupDb: computePresetAttenMakeupDb(preset),
        fullHydrated: false,
        tier1Promise: null,
        fullPromise: null,
        lastUsedAt: Date.now(),
      }
      this.presetCache.set(key, entry)
      this.evictCacheIfNeeded()
    }

    const activeEntry = entry
    const fontData = this.fontData
    const createBuffer = ctx ? (len: number, sr: number) => ctx.createBuffer(1, len, sr) : undefined
    const decodeVorbis = ctx ? (encoded: ArrayBuffer, sr?: number) => decodeVorbisNative(ctx, encoded, sr) : undefined
    const isCancelled = () => seq !== this.loadSeq || !this.presetCache.has(key)

    const counts = countPresetUniqueSamples(preset)
    const totalDecodable = counts.pcmCount + (decodeVorbis ? counts.vorbisCount : 0)
    const shouldTier = !full && ((counts.vorbisCount > 48 && Boolean(decodeVorbis)) || counts.total > 96)
    const coreKeys = shouldTier ? selectCorePresetSampleKeys(preset) : null
    const useTwoTier = Boolean(coreKeys && coreKeys.size > 0 && coreKeys.size < totalDecodable)

    const tier1 = (async (): Promise<boolean> => {
      const hydrated = await hydratePresetSamples(preset, fontData.smplSource, {
        sm24Source: fontData.sm24Source,
        createBuffer,
        decodeVorbis,
        isCancelled,
        onlySampleKeys: useTwoTier && coreKeys ? coreKeys : undefined,
      })
      if (isCancelled()) return false
      for (const [k, v] of hydrated.buffers) activeEntry.buffers.set(k, v)
      for (const [k, v] of hydrated.rawPcm) activeEntry.rawPcm.set(k, v)
      activeEntry.lastUsedAt = Date.now()
      if (!useTwoTier) {
        activeEntry.fullHydrated = true
        return true
      }
      const bg = (async (): Promise<boolean> => {
        try {
          await hydratePresetSamples(preset, fontData.smplSource, {
            sm24Source: fontData.sm24Source,
            createBuffer,
            decodeVorbis,
            isCancelled,
            skipSampleKeys: coreKeys ?? undefined,
            onSampleDecoded: (sampleKey, buf, raw) => {
              if (isCancelled()) return
              if (buf) activeEntry.buffers.set(sampleKey, buf)
              else if (raw) activeEntry.rawPcm.set(sampleKey, raw)
            },
          })
          if (isCancelled()) return false
          activeEntry.fullHydrated = true
          return true
        } catch {
          return !isCancelled() && (activeEntry.buffers.size > 0 || activeEntry.rawPcm.size > 0)
        }
      })()
      activeEntry.fullPromise = bg
      return true
    })()

    activeEntry.tier1Promise = tier1
    if (!useTwoTier) activeEntry.fullPromise = tier1

    await tier1
    if (full && activeEntry.fullPromise && activeEntry.fullPromise !== tier1) {
      await activeEntry.fullPromise
    }
    if (ctx) this.promoteEntryBuffers(activeEntry, ctx)
    return activeEntry
  }

  async ensurePresetHydrated(
    ctx: BaseAudioContext | null,
    program: number,
    bank = 0,
    full = false,
  ): Promise<HydratedPresetCache | null> {
    if (!this.fontData) {
      const ok = await this.loadFont(ctx, this.fontId, this.presetMode, this.fixedPresetKey)
      if (!ok || !this.fontData) return null
    }
    const preset = this.resolveTargetPreset(program, bank)
    if (!preset) return null
    return this.hydratePresetEntry(ctx, preset, full)
  }

  getCachedPresetFor(program: number, bank = 0): HydratedPresetCache | null {
    const preset = this.resolveTargetPreset(program, bank)
    if (!preset) return null
    const entry = this.presetCache.get(preset.key) ?? null
    if (entry) entry.lastUsedAt = Date.now()
    return entry
  }

  setPedal(sustain: number, soft: number): void {
    const prevSustain = this.sustainPedal
    this.sustainPedal = sustain
    this.softPedal = soft
    if (prevSustain >= 0.25 && sustain < 0.25) {
      for (const voice of this.liveVoices) {
        if (voice.sustained && !voice.stopping) {
          this.stopVoiceWithRelease(voice)
        }
      }
    }
  }

  private disconnectVoiceNodes(voice: ActiveSF2Voice): void {
    for (const node of voice.cleanupNodes) {
      try { node.disconnect() } catch { /* ignore */ }
    }
    voice.cleanupNodes.length = 0
  }

  private stopVoiceWithRelease(voice: ActiveSF2Voice, fastSec?: number): void {
    const isFast = fastSec !== undefined
    if (isFast ? voice.fastStopping : voice.stopping) return
    const now = voice.source.context.currentTime
    voice.stopping = true
    if (isFast) {
      voice.fastStopping = true
    } else {
      voice.stoppingAt = now
    }
    voice.held = false
    voice.sustained = false
    if (voice.loopReleaseTimer !== undefined) {
      clearTimeout(voice.loopReleaseTimer)
      voice.loopReleaseTimer = undefined
    }
    if (voice.sampleModes === 3) {
      try { voice.source.loop = false } catch { /* ignore */ }
    }
    const gain = voice.gainNode.gain
    const curVal = Math.max(0.00005, gain.value)
    const rel = isFast
      ? fastSec
      : computeEffectiveReleaseSec({
          baseReleaseSec: voice.releaseSec,
          curVal,
          peakGain: voice.peakGain,
          isSlowResonance: voice.isSlowResonance,
          naturalEndAt: voice.naturalEndAt,
          now,
        })
    const stopAt = isFast ? now + fastSec + 0.01 : now + Math.max(0.035, rel + 0.08)
    try {
      gain.cancelScheduledValues(now)
      gain.setValueAtTime(curVal, now)
      if (isFast) {
        gain.linearRampToValueAtTime(0, now + fastSec)
      } else {
        gain.setTargetAtTime(0, now, Math.max(0.008, rel / 5))
      }
      if (voice.modEnvRelease) {
        const mRel = isFast ? fastSec : voice.modEnvRelease.releaseSec
        if (voice.modEnvRelease.hasFilter && voice.toneFilter) {
          const curHz = Math.max(120, voice.toneFilter.frequency.value || voice.modEnvRelease.baseCutoffHz)
          voice.toneFilter.frequency.cancelScheduledValues(now)
          voice.toneFilter.frequency.setValueAtTime(curHz, now)
          voice.toneFilter.frequency.exponentialRampToValueAtTime(
            Math.max(120, voice.modEnvRelease.baseCutoffHz),
            now + Math.max(0.01, mRel),
          )
        }
        if (voice.modEnvRelease.hasPitch && voice.source.detune) {
          const curDet = voice.source.detune.value || 0
          voice.source.detune.cancelScheduledValues(now)
          voice.source.detune.setValueAtTime(curDet, now)
          voice.source.detune.linearRampToValueAtTime(0, now + Math.max(0.01, mRel))
        }
      }
      voice.source.stop(stopAt)
      if (voice.lfos) {
        for (const osc of voice.lfos) {
          try { osc.stop(stopAt) } catch { /* ignore */ }
        }
      }
    } catch {
      this.liveVoices.delete(voice)
      this.disconnectVoiceNodes(voice)
    }
  }

  private enforceVoiceBudget(needed: number): void {
    const victims = selectVoicesToSteal(this.liveVoices, needed, MAX_ACTIVE_VOICES)
    for (const victim of victims) {
      this.stopVoiceWithRelease(victim, 0.015)
    }
  }

  releaseVoice(ownerId: string, voiceId: string): void {
    for (const voice of this.liveVoices) {
      if (voice.ownerId !== ownerId || voice.voiceId !== voiceId || !voice.held || voice.stopping) continue
      if (this.sustainPedal >= 0.25) {
        voice.held = false
        voice.sustained = true
      } else {
        this.stopVoiceWithRelease(voice)
      }
    }
  }

  allNotesOff(ownerId?: string): void {
    for (const voice of [...this.liveVoices]) {
      if (ownerId && voice.ownerId !== ownerId) continue
      if (voice.loopReleaseTimer !== undefined) {
        clearTimeout(voice.loopReleaseTimer)
        voice.loopReleaseTimer = undefined
      }
      try {
        const now = voice.source.context.currentTime
        const gain = voice.gainNode.gain
        gain.cancelScheduledValues(now)
        gain.setValueAtTime(gain.value, now)
        gain.linearRampToValueAtTime(0, now + 0.015)
        voice.source.stop(now + 0.02)
        if (voice.lfos) {
          for (const osc of voice.lfos) {
            try { osc.stop(now + 0.02) } catch { /* ignore */ }
          }
        }
      } catch {
        this.disconnectVoiceNodes(voice)
      }
      this.liveVoices.delete(voice)
    }
  }

  playVoice(
    ctx: SynthBaseAudioContext,
    dryBus: GainNode,
    reverbBus: GainNode,
    chorusBus: GainNode | null,
    ownerId: string,
    voiceId: string,
    params: SF2PlayVoiceParams,
  ): boolean {
    const program = params.program ?? 0
    const bank = params.bank ?? 0
    const entry = this.getCachedPresetFor(program, bank)
    if (!entry) return false
    if (entry.rawPcm.size > 0) this.promoteEntryBuffers(entry, ctx)
    if (entry.buffers.size === 0) return false

    const startTime = ctx.currentTime
    const midi = params.midi
    const durationSec = params.durationSec ?? Infinity
    const staccato = params.staccato ?? false
    const dyn = params.dyn ?? 1
    const sustainAmt = params.sustainAmt ?? 0
    const softAmt = params.softAmt ?? 0
    const releaseScale = params.releaseScale ?? 1
    const detuneCents = params.detuneCents ?? 0
    const gainScale = params.gainScale ?? 1

    const effSoft = Math.max(softAmt, this.softPedal)
    const vel = clamp((params.velocity || 0.75) * dyn * (1.0 - Math.min(1, effSoft) * 0.22), 0.08, 1.0)
    const midiVel = clamp(Math.round(vel * 127), 1, 127)
    const matchedZones = selectMatchingZones(
      entry.preset.zones,
      midi,
      midiVel,
      (z) => entry.buffers.has(sampleKeyForZone(z)),
    )
    if (matchedZones.length === 0) return false

    let activeNonDraining = 0
    for (const v of this.liveVoices) {
      if (!v.fastStopping) activeNonDraining += 1
    }
    const zones = filterZonesForVoiceLoad(matchedZones, activeNonDraining)

    // Same-pitch retrigger damping: fade older sustained/stopping copies of the same string
    for (const v of this.liveVoices) {
      if (
        v.ownerId === ownerId &&
        v.program === program &&
        v.bank === bank &&
        v.midi === midi &&
        !v.fastStopping &&
        (v.sustained || v.stopping)
      ) {
        this.stopVoiceWithRelease(v, 0.025)
      }
    }

    this.enforceVoiceBudget(zones.length)

    const held = durationSec === Infinity
    const effSustain = Math.max(sustainAmt, this.sustainPedal)
    const baseDur = held ? 30 : staccato ? Math.min(durationSec * 0.48, 0.16) : Math.max(durationSec * 1.08, 0.18)
    const sustainExtend = effSustain > 0.25 ? (1.4 + effSustain * 1.4) : 0
    const holdUntilRelease = baseDur + sustainExtend * 0.68

    const primaryCount = zones.filter((z) => z.attackSec < 0.25).length
    const layerGainNorm = primaryCount > 4 ? 1 / Math.sqrt(primaryCount / 2) : 1
    const presetMakeupGain = entry.attenMakeupDb > 0 ? Math.pow(10, entry.attenMakeupDb / 20) : 1
    const dynBoost = clamp(gainScale, 0, 1.5)
    if (dynBoost <= 0) return false

    let startedAny = false
    for (const zone of zones) {
      const sampleBuf = entry.buffers.get(sampleKeyForZone(zone))
      if (!sampleBuf) continue

      if (zone.exclusiveClass > 0) {
        for (const v of this.liveVoices) {
          if (v.exclusiveClass === zone.exclusiveClass && !v.stopping) {
            this.stopVoiceWithRelease(v, 0.015)
          }
        }
      }

      const zoneMidi = zone.overridingKeynum !== undefined && zone.overridingKeynum >= 0 ? zone.overridingKeynum : midi
      const zoneMidiVel = zone.overridingVelocity !== undefined && zone.overridingVelocity >= 1 ? zone.overridingVelocity : midiVel
      const zoneVel = zone.overridingVelocity !== undefined && zone.overridingVelocity >= 1 ? zoneMidiVel / 127 : vel

      const modDeltas = zone.modulators !== undefined
        ? evaluateZoneModulators(zone.modulators, {
            midiVel: zoneMidiVel,
            midiKey: zoneMidi,
            sustainPedal: effSustain,
            softPedal: effSoft,
          })
        : undefined
      const md = (op: number) => modDeltas?.byDest.get(op) ?? 0

      const env = computeZoneEnvelope(zone, zoneMidi, modDeltas)
      const modEnv = computeZoneModEnv(zone, zoneMidi, modDeltas)
      const lfo = computeZoneLfo(zone, modDeltas)

      const src = ctx.createBufferSource()
      src.buffer = sampleBuf
      const modTuneCents = md(SF2_GEN.COARSE_TUNE) * 100 + md(SF2_GEN.FINE_TUNE)
      const totalStaticDetune = detuneCents + modTuneCents
      const detuneMul = totalStaticDetune !== 0 ? Math.pow(2, totalStaticDetune / 1200) : 1
      src.playbackRate.value = computeZonePlaybackRate(zone, zoneMidi) * detuneMul

      const isLooped = (zone.sampleModes === 1 || zone.sampleModes === 3) && zone.endLoop > zone.startLoop
      if (isLooped) {
        const loopSr = zone.sampleRate > 0 ? zone.sampleRate : sampleBuf.sampleRate
        const maxSec = sampleBuf.duration
        const lStart = clamp(zone.startLoop / loopSr, 0, Math.max(0, maxSec - 0.00015))
        const lEnd = clamp(zone.endLoop / loopSr, lStart, maxSec)
        if (lEnd > lStart + 0.00015 && lStart < maxSec - 0.00015) {
          src.loop = true
          src.loopStart = lStart
          src.loopEnd = lEnd
        }
      }

      const filterParams = computeZoneFilter(zone, zoneVel, effSoft, zoneMidi, modDeltas, modEnv)
      const scaledRelease = clamp(env.releaseSec * clamp(releaseScale, 0.12, 5.5), 0.03, 12)
      const attenGain = Math.pow(10, -zone.attenuationDb / 20)
      const velGain = modDeltas
        ? Math.pow(10, -modDeltas.attenuationCb / 200)
        : Math.pow(zoneVel, 1.9)
      const peakGain = Math.max(
        0.0005,
        velGain * attenGain * presetMakeupGain * filterParams.gainComp * layerGainNorm * dynBoost * 1.05,
      )
      const decaysToSilence = env.sustainLevel <= 0.0005
      const releasePedalPad = held || decaysToSilence ? 0 : sustainExtend * 0.35
      const effRelease = staccato
        ? Math.min(Math.max(0.05, scaledRelease), 0.14)
        : Math.max(0.05, scaledRelease + releasePedalPad)

      const outNode = ctx.createGain()
      const cleanupNodes: AudioNode[] = [src, outNode]

      const t0 = startTime + env.delaySec
      const tAtk = t0 + env.attackSec
      const tHold = tAtk + env.holdSec
      const sustainDb = decaysToSilence ? 100 : Math.min(100, Math.max(0, -20 * Math.log10(env.sustainLevel)))
      const actualDecaySec = Math.max(0.005, env.decaySec * (sustainDb / 100))
      const tDec = tHold + actualDecaySec
      const silenceFloor = Math.max(0.00003, peakGain * 0.00005)
      const sustainGain = decaysToSilence ? silenceFloor : Math.max(silenceFloor, peakGain * env.sustainLevel)
      const releaseAt = held ? Infinity : Math.max(tAtk + 0.005, startTime + holdUntilRelease)

      const useStaticModFilter = Boolean(
        modEnv &&
        filterParams.modEnvPeakHz !== undefined &&
        shouldUseStaticModEnvFilter(modEnv),
      )
      const hasModEnvFilter = Boolean(
        !useStaticModFilter &&
        modEnv &&
        filterParams.modEnvPeakHz !== undefined &&
        filterParams.modEnvSustainHz !== undefined,
      )
      const hasModEnvPitch = Boolean(modEnv && Math.abs(modEnv.toPitchCents) >= 0.5 && src.detune)
      const hasModLfoFilter = Boolean(lfo && Math.abs(lfo.modLfoToFilterFcCents) >= 1)
      const staticCutoffHz = useStaticModFilter && filterParams.modEnvPeakHz !== undefined
        ? filterParams.modEnvPeakHz
        : filterParams.cutoffHz
      const needsFilter = !(staticCutoffHz >= 19500 && !hasModEnvFilter && !hasModLfoFilter)

      let toneFilter: BiquadFilterNode | undefined
      if (needsFilter) {
        toneFilter = ctx.createBiquadFilter()
        toneFilter.type = 'lowpass'
        toneFilter.Q.value = filterParams.qDb
        if (!hasModEnvFilter) {
          toneFilter.frequency.value = staticCutoffHz
        }
        cleanupNodes.push(toneFilter)
      }

      if (modEnv && (hasModEnvFilter || hasModEnvPitch)) {
        const mt0 = startTime + modEnv.delaySec
        const mtAtk = mt0 + modEnv.attackSec
        const mtHold = mtAtk + modEnv.holdSec
        const mtDec = mtHold + modEnv.decaySec

        const evalModEnvAt = (t: number): number => {
          if (t <= mt0) return 0
          if (t < mtAtk) return (t - mt0) / Math.max(0.0005, modEnv.attackSec)
          if (t <= mtHold) return 1
          if (t < mtDec) return 1 - (1 - modEnv.sustainLevel) * ((t - mtHold) / Math.max(0.0005, modEnv.decaySec))
          return modEnv.sustainLevel
        }

        if (hasModEnvFilter && toneFilter && filterParams.modEnvPeakHz !== undefined && filterParams.modEnvSustainHz !== undefined) {
          const baseHz = filterParams.cutoffHz
          const peakHz = filterParams.modEnvPeakHz
          const susHz = filterParams.modEnvSustainHz
          toneFilter.frequency.setValueAtTime(baseHz, mt0)
          if (held || releaseAt >= mtDec) {
            toneFilter.frequency.exponentialRampToValueAtTime(peakHz, mtAtk)
            if (modEnv.holdSec > 0) toneFilter.frequency.setValueAtTime(peakHz, mtHold)
            toneFilter.frequency.exponentialRampToValueAtTime(susHz, mtDec)
            if (!held) {
              toneFilter.frequency.setValueAtTime(susHz, releaseAt)
              toneFilter.frequency.exponentialRampToValueAtTime(baseHz, releaseAt + modEnv.releaseSec)
            }
          } else {
            if (releaseAt > mtAtk) {
              toneFilter.frequency.exponentialRampToValueAtTime(peakHz, mtAtk)
              if (releaseAt > mtHold && modEnv.holdSec > 0) {
                toneFilter.frequency.setValueAtTime(peakHz, mtHold)
              }
            }
            const relNorm = evalModEnvAt(releaseAt)
            const relHz = clamp(baseHz * Math.pow(peakHz / Math.max(1, baseHz), relNorm), 120, 20000)
            toneFilter.frequency.exponentialRampToValueAtTime(relHz, releaseAt)
            toneFilter.frequency.exponentialRampToValueAtTime(baseHz, releaseAt + modEnv.releaseSec)
          }
        }

        if (hasModEnvPitch && src.detune) {
          const peakCents = modEnv.toPitchCents
          const susCents = peakCents * modEnv.sustainLevel
          src.detune.setValueAtTime(0, startTime)
          if (modEnv.delaySec > 0) src.detune.setValueAtTime(0, mt0)
          if (held || releaseAt >= mtDec) {
            src.detune.linearRampToValueAtTime(peakCents, mtAtk)
            if (modEnv.holdSec > 0) src.detune.linearRampToValueAtTime(peakCents, mtHold)
            src.detune.linearRampToValueAtTime(susCents, mtDec)
            if (!held) {
              src.detune.setValueAtTime(susCents, releaseAt)
              src.detune.linearRampToValueAtTime(0, releaseAt + modEnv.releaseSec)
            }
          } else {
            if (releaseAt > mtAtk) {
              src.detune.linearRampToValueAtTime(peakCents, mtAtk)
              if (releaseAt > mtHold && modEnv.holdSec > 0) {
                src.detune.setValueAtTime(peakCents, mtHold)
              }
            }
            const relCents = peakCents * evalModEnvAt(releaseAt)
            src.detune.linearRampToValueAtTime(relCents, releaseAt)
            src.detune.linearRampToValueAtTime(0, releaseAt + modEnv.releaseSec)
          }
        }
      }

      outNode.gain.setValueAtTime(0.0001, startTime)
      if (env.delaySec > 0) outNode.gain.setValueAtTime(0.0001, t0)
      outNode.gain.linearRampToValueAtTime(peakGain, tAtk)

      let scheduledStopAt: number | null = null
      if (held) {
        if (env.holdSec > 0) outNode.gain.setValueAtTime(peakGain, tHold)
        if (env.sustainLevel < 0.995) {
          outNode.gain.exponentialRampToValueAtTime(sustainGain, tDec)
          if (decaysToSilence) {
            outNode.gain.linearRampToValueAtTime(0, tDec + 0.015)
            scheduledStopAt = tDec + 0.025
          }
        }
      } else if (decaysToSilence && releaseAt >= tDec) {
        if (env.holdSec > 0) outNode.gain.setValueAtTime(peakGain, tHold)
        outNode.gain.exponentialRampToValueAtTime(sustainGain, tDec)
        outNode.gain.linearRampToValueAtTime(0, tDec + 0.015)
        scheduledStopAt = tDec + 0.025
      } else {
        let levelAtRelease = peakGain
        if (releaseAt > tHold) {
          if (env.holdSec > 0) outNode.gain.setValueAtTime(peakGain, tHold)
          if (env.sustainLevel < 0.995) {
            if (releaseAt >= tDec) {
              outNode.gain.exponentialRampToValueAtTime(sustainGain, tDec)
              outNode.gain.setValueAtTime(sustainGain, releaseAt)
              levelAtRelease = sustainGain
            } else {
              const frac = (releaseAt - tHold) / Math.max(0.001, actualDecaySec)
              levelAtRelease = Math.max(
                silenceFloor,
                peakGain * Math.pow(Math.max(0.00005, env.sustainLevel), frac),
              )
              outNode.gain.exponentialRampToValueAtTime(levelAtRelease, releaseAt)
            }
          } else {
            outNode.gain.setValueAtTime(peakGain, releaseAt)
          }
        } else {
          outNode.gain.setValueAtTime(peakGain, releaseAt)
        }

        const decayedDb = clamp(-20 * Math.log10(levelAtRelease / peakGain), 0, 96)
        const remainingFrac = Math.max(0.06, (100 - decayedDb) / 100)
        const actualReleaseSec = Math.max(0.025, effRelease * remainingFrac)
        const releaseFloor = Math.min(levelAtRelease * 0.5, Math.max(0.00004, peakGain * 0.0001))
        outNode.gain.exponentialRampToValueAtTime(releaseFloor, releaseAt + actualReleaseSec)
        outNode.gain.linearRampToValueAtTime(0, releaseAt + actualReleaseSec + 0.012)
        scheduledStopAt = releaseAt + actualReleaseSec + 0.02
      }

      const lfos: OscillatorNode[] = []
      const preOutNode: AudioNode = toneFilter ?? src
      let postFilterNode: AudioNode = preOutNode
      if (lfo && typeof ctx.createOscillator === 'function') {
        const hasVib = Math.abs(lfo.vibLfoToPitchCents) >= 0.5 && Boolean(src.detune)
        if (hasVib && src.detune) {
          const vibOsc = ctx.createOscillator()
          vibOsc.type = 'sine'
          vibOsc.frequency.value = lfo.freqVibLfoHz
          const vibDepth = ctx.createGain()
          vibDepth.gain.value = lfo.vibLfoToPitchCents
          vibOsc.connect(vibDepth)
          vibDepth.connect(src.detune)
          const vibStart = startTime + lfo.delayVibLfoSec
          if (scheduledStopAt === null || vibStart < scheduledStopAt) {
            vibOsc.start(vibStart)
            if (scheduledStopAt !== null) vibOsc.stop(scheduledStopAt)
            lfos.push(vibOsc)
            cleanupNodes.push(vibOsc, vibDepth)
          }
        }

        const hasModPitch = Math.abs(lfo.modLfoToPitchCents) >= 0.5 && Boolean(src.detune)
        const hasModFilter = Boolean(toneFilter && Math.abs(lfo.modLfoToFilterFcCents) >= 1 && toneFilter.detune)
        const hasModVol = Math.abs(lfo.modLfoToVolumeCb) >= 0.5
        if (hasModPitch || hasModFilter || hasModVol) {
          const modOsc = ctx.createOscillator()
          modOsc.type = 'sine'
          modOsc.frequency.value = lfo.freqModLfoHz
          if (hasModPitch && src.detune) {
            const g = ctx.createGain()
            g.gain.value = lfo.modLfoToPitchCents
            modOsc.connect(g)
            g.connect(src.detune)
            cleanupNodes.push(g)
          }
          if (hasModFilter && toneFilter?.detune) {
            const g = ctx.createGain()
            g.gain.value = lfo.modLfoToFilterFcCents
            modOsc.connect(g)
            g.connect(toneFilter.detune)
            cleanupNodes.push(g)
          }
          if (hasModVol) {
            const tremNode = ctx.createGain()
            tremNode.gain.value = 1
            preOutNode.connect(tremNode)
            postFilterNode = tremNode
            const volDb = clamp(lfo.modLfoToVolumeCb / 10, -24, 24)
            const depth = clamp(Math.sign(volDb) * (1 - Math.pow(10, -Math.abs(volDb) / 20)), -0.95, 0.95)
            const g = ctx.createGain()
            g.gain.value = depth
            modOsc.connect(g)
            g.connect(tremNode.gain)
            cleanupNodes.push(tremNode, g)
          }
          const modStart = startTime + lfo.delayModLfoSec
          if (scheduledStopAt === null || modStart < scheduledStopAt) {
            modOsc.start(modStart)
            if (scheduledStopAt !== null) modOsc.stop(scheduledStopAt)
            lfos.push(modOsc)
            cleanupNodes.push(modOsc)
          }
        }
      }

      if (toneFilter) {
        src.connect(toneFilter)
      }
      postFilterNode.connect(outNode)

      const basePan = zone.pan !== null ? zone.pan : clamp((zoneMidi - 62) / 48, -0.42, 0.42)
      const panVal = clamp(basePan + md(SF2_GEN.PAN) / 500, -1, 1)
      const sendTarget: AudioNode = typeof ctx.createStereoPanner === 'function' && Math.abs(panVal) >= 0.01 ? (() => {
        const panner = ctx.createStereoPanner()
        panner.pan.value = panVal
        outNode.connect(panner)
        cleanupNodes.push(panner)
        return panner
      })() : outNode

      sendTarget.connect(dryBus)

      const revDelta = md(SF2_GEN.REVERB_EFFECTS_SEND) / 1000
      const effReverbSend = zone.reverbSend !== null
        ? clamp(zone.reverbSend + revDelta, 0, 1)
        : (revDelta > 0.01 ? clamp(revDelta, 0, 1) : null)
      if (effReverbSend === null) {
        sendTarget.connect(reverbBus)
      } else if (effReverbSend > 0.01) {
        const revGain = ctx.createGain()
        revGain.gain.value = clamp(effReverbSend * 1.4, 0, 1.25)
        sendTarget.connect(revGain)
        revGain.connect(reverbBus)
        cleanupNodes.push(revGain)
      }

      const effChorusSend = clamp((zone.chorusSend ?? 0) + md(SF2_GEN.CHORUS_EFFECTS_SEND) / 1000, 0, 1)
      if (chorusBus && effChorusSend > 0.005) {
        const chorusGain = ctx.createGain()
        chorusGain.gain.value = effChorusSend
        sendTarget.connect(chorusGain)
        chorusGain.connect(chorusBus)
        cleanupNodes.push(chorusGain)
      }

      const voice: ActiveSF2Voice = {
        ownerId,
        voiceId,
        program,
        bank,
        source: src,
        gainNode: outNode,
        toneFilter,
        lfos: lfos.length > 0 ? lfos : undefined,
        modEnvRelease: modEnv && (hasModEnvFilter || hasModEnvPitch)
          ? {
              releaseSec: modEnv.releaseSec,
              baseCutoffHz: filterParams.cutoffHz,
              hasFilter: hasModEnvFilter,
              hasPitch: hasModEnvPitch,
            }
          : undefined,
        sampleModes: zone.sampleModes,
        midi,
        peakGain,
        releaseSec: Math.max(0.05, scaledRelease),
        isSlowResonance: zone.attackSec >= 0.5,
        naturalEndAt: decaysToSilence ? scheduledStopAt : null,
        cleanupNodes,
        held,
        sustained: false,
        exclusiveClass: zone.exclusiveClass,
        startedAt: startTime,
        stopping: false,
      }
      if (!held && zone.sampleModes === 3 && src.loop && Number.isFinite(releaseAt)) {
        const delayMs = Math.max(0, (releaseAt - ctx.currentTime) * 1000)
        if (delayMs < 60000) {
          voice.loopReleaseTimer = setTimeout(() => {
            voice.loopReleaseTimer = undefined
            try { src.loop = false } catch { /* ignore */ }
          }, delayMs)
        }
      }
      this.liveVoices.add(voice)
      src.onended = () => {
        if (voice.loopReleaseTimer !== undefined) {
          clearTimeout(voice.loopReleaseTimer)
          voice.loopReleaseTimer = undefined
        }
        this.liveVoices.delete(voice)
        this.disconnectVoiceNodes(voice)
      }

      src.start(t0)
      if (scheduledStopAt !== null) {
        src.stop(scheduledStopAt)
      }
      startedAny = true
    }

    return startedAny
  }

  /**
   * High-speed deterministic Float32 stereo mixer for multi-program offline video export.
   */
  async renderOfflineMix(
    notes: readonly MultiProgramOfflineNote[],
    outL: Float32Array,
    outR: Float32Array,
    totalDurationSec: number,
    sampleRate: number,
    isCancelled?: () => boolean,
    options?: {
      transpose?: number
      detuneCents?: number
      pedalEnabled?: boolean
      softPedalStrength?: number
      releaseScale?: number
      velocityCurve?: readonly VelocityPoint[]
      velocityCompensation?: number
      outReverbL?: Float32Array
      outReverbR?: Float32Array
      outChorusL?: Float32Array
      outChorusR?: Float32Array
      onProgress?: (fraction: number) => void
    },
  ): Promise<boolean> {
    if (!this.fontData) return false
    const totalSamples = outL.length
    const sampleCache = new Map<string, { data: Float32Array; sr: number }>()

    const getSample = (entry: HydratedPresetCache, zone: SF2CompiledZone): { data: Float32Array; sr: number } | null => {
      const cacheKey = `${entry.preset.key}:${sampleKeyForZone(zone)}`
      let cached = sampleCache.get(cacheKey)
      if (cached) return cached
      const key = sampleKeyForZone(zone)
      const buf = entry.buffers.get(key)
      if (buf) {
        cached = { data: buf.getChannelData(0), sr: buf.sampleRate }
        sampleCache.set(cacheKey, cached)
        return cached
      }
      const raw = entry.rawPcm.get(key)
      if (raw) {
        cached = { data: raw.data, sr: raw.sampleRate }
        sampleCache.set(cacheKey, cached)
        return cached
      }
      return null
    }

    let nextYield = typeof performance !== 'undefined' ? performance.now() + 16 : Date.now() + 16
    const yieldMix = async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      nextYield = typeof performance !== 'undefined' ? performance.now() + 16 : Date.now() + 16
    }

    const outReverbL = options?.outReverbL
    const outReverbR = options?.outReverbR
    const outChorusL = options?.outChorusL
    const outChorusR = options?.outChorusR
    const noteCount = notes.length

    for (let noteIdx = 0; noteIdx < noteCount; noteIdx++) {
      const n = notes[noteIdx]
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
      if (now >= nextYield) {
        options?.onProgress?.(noteIdx / Math.max(1, noteCount))
        await yieldMix()
      }
      if (isCancelled?.()) return false
      if (n.timeSec < 0 || n.timeSec >= totalDurationSec || n.volumeScale <= 0) continue

      const entry = this.getCachedPresetFor(n.program, n.bank)
      if (!entry) continue

      const transpose = options?.transpose ?? 0
      const baseDetuneCents = options?.detuneCents ?? 0
      const pedalEnabled = options?.pedalEnabled ?? true
      const softStrength = options?.softPedalStrength ?? 1
      const releaseScale = clamp(options?.releaseScale ?? 1, 0.12, 5.5)
      const effMidi = n.bank === 128 ? clamp(n.midi, 0, 127) : clamp(n.midi + transpose, 12, 120)
      const effSustain = pedalEnabled ? n.pedalSustain : 0
      const effSoft = pedalEnabled ? clamp(n.pedalSoft * softStrength, 0, 1.5) : 0

      const rawVel = clamp((n.velocity || 0.75) * n.dynamics * (1.0 - Math.min(1, effSoft) * 0.22), 0.04, 1.0)
      const vel = options?.velocityCurve
        ? shapeSampleVelocity(rawVel, {
            velocityCurve: options.velocityCurve as VelocityPoint[],
            velocityCompensation: options.velocityCompensation ?? 1,
          })
        : clamp(rawVel, 0.08, 1.0)
      const midiVel = clamp(Math.round(vel * 127), 1, 127)
      const zones = selectMatchingZones(entry.preset.zones, effMidi, midiVel)
      if (zones.length === 0) continue

      const baseDur = n.staccato ? Math.min(n.durationSec * 0.48, 0.16) : Math.max(n.durationSec * 1.08, 0.18)
      const sustainExtend = effSustain > 0.25 ? (1.4 + effSustain * 1.4) : 0
      const holdUntilRelease = baseDur + sustainExtend * 0.68
      const primaryCount = zones.filter((z) => z.attackSec < 0.25).length
      const layerGainNorm = primaryCount > 4 ? 1 / Math.sqrt(primaryCount / 2) : 1
      const presetMakeupGain = entry.attenMakeupDb > 0 ? Math.pow(10, entry.attenMakeupDb / 20) : 1
      const dynBoost = (n.dynamics > 1 ? Math.min(1.32, 1 + (n.dynamics - 1) * 0.45) : 1) * clamp(n.volumeScale, 0, 1.5)

      for (const zone of zones) {
        const sample = getSample(entry, zone)
        if (!sample || sample.data.length < 2) continue

        const zoneMidi = zone.overridingKeynum !== undefined && zone.overridingKeynum >= 0 ? zone.overridingKeynum : effMidi
        const zoneMidiVel = zone.overridingVelocity !== undefined && zone.overridingVelocity >= 1 ? zone.overridingVelocity : midiVel
        const zoneVel = zone.overridingVelocity !== undefined && zone.overridingVelocity >= 1 ? zoneMidiVel / 127 : vel

        const modDeltas = zone.modulators !== undefined
          ? evaluateZoneModulators(zone.modulators, {
              midiVel: zoneMidiVel,
              midiKey: zoneMidi,
              sustainPedal: effSustain,
              softPedal: effSoft,
            })
          : undefined
        const md = (op: number) => modDeltas?.byDest.get(op) ?? 0

        const env = computeZoneEnvelope(zone, zoneMidi, modDeltas)
        const modEnv = computeZoneModEnv(zone, zoneMidi, modDeltas)
        const lfo = computeZoneLfo(zone, modDeltas)
        const decaysToSilence = env.sustainLevel <= 0.0005
        const scaledRelease = clamp(env.releaseSec * releaseScale, 0.03, 12)
        const effRelease = n.staccato
          ? Math.min(Math.max(0.05, scaledRelease), 0.14)
          : Math.max(0.05, scaledRelease + (decaysToSilence ? 0 : sustainExtend * 0.35))

        const startSec = n.timeSec + env.delaySec
        const holdEndSec = Math.max(env.attackSec + 0.005, holdUntilRelease)
        const totalNoteSec = holdEndSec + effRelease + 0.04

        const startIdx = Math.floor(startSec * sampleRate)
        const endIdx = Math.min(totalSamples, startIdx + Math.ceil(totalNoteSec * sampleRate))
        if (endIdx <= startIdx) continue

        const filterParams = computeZoneFilter(zone, zoneVel, effSoft, zoneMidi, modDeltas, modEnv)
        const totalStaticDetune = baseDetuneCents + md(SF2_GEN.COARSE_TUNE) * 100 + md(SF2_GEN.FINE_TUNE)
        const detuneMul = totalStaticDetune !== 0 ? Math.pow(2, totalStaticDetune / 1200) : 1
        const baseRate = computeZonePlaybackRate(zone, zoneMidi) * detuneMul * (sample.sr / sampleRate)
        const attenGain = Math.pow(10, -zone.attenuationDb / 20)
        const velGain = modDeltas
          ? Math.pow(10, -modDeltas.attenuationCb / 200)
          : Math.pow(zoneVel, 1.9)
        const peakGain = velGain * attenGain * presetMakeupGain * filterParams.gainComp * layerGainNorm * dynBoost * 1.05

        const basePan = zone.pan !== null ? zone.pan : clamp((zoneMidi - 62) / 48, -0.42, 0.42)
        const pan = clamp(basePan + md(SF2_GEN.PAN) / 500, -1, 1)
        const panAng = (pan + 1) * 0.25 * Math.PI
        const gainL = Math.cos(panAng) * peakGain
        const gainR = Math.sin(panAng) * peakGain

        const revDelta = md(SF2_GEN.REVERB_EFFECTS_SEND) / 1000
        const effReverbSend = zone.reverbSend !== null
          ? clamp(zone.reverbSend + revDelta, 0, 1)
          : (revDelta > 0.01 ? clamp(revDelta, 0, 1) : null)
        const revGain = effReverbSend === null
          ? 1.0
          : (effReverbSend > 0.01 ? clamp(effReverbSend * 1.4, 0, 1.25) : 0)
        const effChorusSend = clamp((zone.chorusSend ?? 0) + md(SF2_GEN.CHORUS_EFFECTS_SEND) / 1000, 0, 1)
        const writeReverb = Boolean(outReverbL && outReverbR && revGain > 0)
        const writeChorus = Boolean(outChorusL && outChorusR && effChorusSend > 0.005)

        const attackSamples = Math.max(1, Math.round(env.attackSec * sampleRate))
        const holdEndSamples = attackSamples + Math.round(env.holdSec * sampleRate)
        const sustainDb = decaysToSilence ? 100 : Math.min(100, Math.max(0, -20 * Math.log10(env.sustainLevel)))
        const actualDecaySec = Math.max(0.005, env.decaySec * (sustainDb / 100))
        const decaySamples = Math.max(1, Math.round(actualDecaySec * sampleRate))
        const releaseStartSample = Math.max(attackSamples + 1, Math.round(holdEndSec * sampleRate))
        const releaseSamples = Math.max(1, Math.round(effRelease * sampleRate))
        const releaseDecay = Math.pow(0.0001, 1 / releaseSamples)
        const decayTarget = decaysToSilence ? 0.00005 : Math.max(0.0001, env.sustainLevel)
        const decayFactor = env.sustainLevel < 0.995
          ? Math.pow(decayTarget, 1 / decaySamples)
          : 1

        const baseCutoffHz = filterParams.cutoffHz
        let lpAlpha = Math.min(1, 1 - Math.exp((-2 * Math.PI * baseCutoffHz) / sampleRate))
        let lp = 0

        const hasModEnvFilter = Boolean(modEnv && filterParams.modEnvPeakHz !== undefined && Math.abs(modEnv.toFilterFcCents) >= 1)
        const hasModEnvPitch = Boolean(modEnv && Math.abs(modEnv.toPitchCents) >= 0.5)
        const hasVib = Boolean(lfo && Math.abs(lfo.vibLfoToPitchCents) >= 0.5)
        const hasModLfoPitch = Boolean(lfo && Math.abs(lfo.modLfoToPitchCents) >= 0.5)
        const hasModLfoFilter = Boolean(lfo && Math.abs(lfo.modLfoToFilterFcCents) >= 1)
        const hasModLfoVol = Boolean(lfo && Math.abs(lfo.modLfoToVolumeCb) >= 0.5)
        const hasDynamicMod = hasModEnvFilter || hasModEnvPitch || hasVib || hasModLfoPitch || hasModLfoFilter || hasModLfoVol

        const tremDepth = hasModLfoVol && lfo
          ? (() => {
              const volDb = clamp(lfo.modLfoToVolumeCb / 10, -24, 24)
              return clamp(Math.sign(volDb) * (1 - Math.pow(10, -Math.abs(volDb) / 20)), -0.95, 0.95)
            })()
          : 0
        const meDelaySec = modEnv?.delaySec ?? 0
        const meAtkSec = modEnv?.attackSec ?? 0.002
        const meHoldSec = modEnv?.holdSec ?? 0
        const meDecSec = modEnv?.decaySec ?? 0.01
        const meSus = modEnv?.sustainLevel ?? 0
        const meRelSec = modEnv?.releaseSec ?? 0.05
        const meFcCents = hasModEnvFilter && modEnv ? modEnv.toFilterFcCents : 0
        const mePitchCents = hasModEnvPitch && modEnv ? modEnv.toPitchCents : 0
        const meRelStartSec = releaseStartSample / sampleRate
        const meLevelAtRel = (() => {
          if (!modEnv) return 0
          if (meRelStartSec <= meDelaySec) return 0
          const aEnd = meDelaySec + meAtkSec
          if (meRelStartSec < aEnd) return (meRelStartSec - meDelaySec) / Math.max(0.0005, meAtkSec)
          const hEnd = aEnd + meHoldSec
          if (meRelStartSec <= hEnd) return 1
          const dEnd = hEnd + meDecSec
          if (meRelStartSec < dEnd) return 1 - (1 - meSus) * ((meRelStartSec - hEnd) / Math.max(0.0005, meDecSec))
          return meSus
        })()

        const src = sample.data
        const srcLenMinus1 = src.length - 1
        const loopScale = zone.sampleRate > 0 ? sample.sr / zone.sampleRate : 1
        const isLooped = (zone.sampleModes === 1 || zone.sampleModes === 3) && zone.endLoop > zone.startLoop
        const loopStart = clamp(zone.startLoop * loopScale, 0, srcLenMinus1)
        const loopEnd = clamp(zone.endLoop * loopScale, loopStart + 1, srcLenMinus1)
        const loopLen = loopEnd - loopStart

        let pos = 0
        let curEnv = 1.0
        let inRelease = false
        let releaseEnv = 1.0
        let curRate = baseRate
        let curTrem = 1.0

        for (let s = startIdx, rel = 0; s < endIdx; s++, rel++) {
          if (hasDynamicMod && (rel & 15) === 0) {
            const tSec = rel / sampleRate
            let meVal = 0
            if (modEnv && (hasModEnvFilter || hasModEnvPitch)) {
              if (tSec < meRelStartSec) {
                if (tSec > meDelaySec) {
                  const aEnd = meDelaySec + meAtkSec
                  if (tSec < aEnd) {
                    meVal = (tSec - meDelaySec) / Math.max(0.0005, meAtkSec)
                  } else if (tSec <= aEnd + meHoldSec) {
                    meVal = 1
                  } else if (tSec < aEnd + meHoldSec + meDecSec) {
                    meVal = 1 - (1 - meSus) * ((tSec - aEnd - meHoldSec) / Math.max(0.0005, meDecSec))
                  } else {
                    meVal = meSus
                  }
                }
              } else {
                const relFrac = clamp((tSec - meRelStartSec) / Math.max(0.005, meRelSec), 0, 1)
                meVal = meLevelAtRel * (1 - relFrac)
              }
            }

            const vibSine = hasVib && lfo && tSec >= lfo.delayVibLfoSec
              ? Math.sin(2 * Math.PI * lfo.freqVibLfoHz * (tSec - lfo.delayVibLfoSec))
              : 0
            const modSine = (hasModLfoPitch || hasModLfoFilter || hasModLfoVol) && lfo && tSec >= lfo.delayModLfoSec
              ? Math.sin(2 * Math.PI * lfo.freqModLfoHz * (tSec - lfo.delayModLfoSec))
              : 0

            const pitchCents =
              meVal * mePitchCents +
              (hasVib && lfo ? vibSine * lfo.vibLfoToPitchCents : 0) +
              (hasModLfoPitch && lfo ? modSine * lfo.modLfoToPitchCents : 0)
            curRate = pitchCents !== 0 ? baseRate * Math.pow(2, pitchCents / 1200) : baseRate

            if (hasModEnvFilter || hasModLfoFilter) {
              const fcCents = meVal * meFcCents + (hasModLfoFilter && lfo ? modSine * lfo.modLfoToFilterFcCents : 0)
              const dynHz = clamp(baseCutoffHz * Math.pow(2, fcCents / 1200), 120, 20000)
              lpAlpha = Math.min(1, 1 - Math.exp((-2 * Math.PI * dynHz) / sampleRate))
            }
            if (hasModLfoVol) {
              curTrem = Math.max(0.05, 1 + modSine * tremDepth)
            }
          }

          if (isLooped && (zone.sampleModes === 1 || !inRelease) && pos >= loopEnd) {
            pos = loopStart + ((pos - loopStart) % loopLen)
          }
          const i0 = pos | 0
          if (i0 >= srcLenMinus1) break
          const frac = pos - i0
          const rawVal = src[i0] + (src[i0 + 1] - src[i0]) * frac
          pos += curRate

          lp += (rawVal - lp) * lpAlpha

          let amp: number
          if (rel < attackSamples) {
            amp = rel / attackSamples
            curEnv = amp
          } else if (rel < releaseStartSample) {
            if (rel < holdEndSamples) {
              curEnv = 1.0
            } else if (curEnv > decayTarget) {
              curEnv = Math.max(decayTarget, curEnv * decayFactor)
            }
            if (decaysToSilence && curEnv <= 0.00008) break
            amp = curEnv
          } else {
            if (!inRelease) {
              inRelease = true
              releaseEnv = curEnv
            }
            amp = releaseEnv
            releaseEnv *= releaseDecay
            if (amp < 0.00015) break
          }

          const envAmp = hasModLfoVol ? amp * curTrem : amp
          const sL = lp * envAmp * gainL
          const sR = lp * envAmp * gainR
          outL[s] += sL
          outR[s] += sR
          if (writeReverb && outReverbL && outReverbR) {
            outReverbL[s] += sL * revGain
            outReverbR[s] += sR * revGain
          }
          if (writeChorus && outChorusL && outChorusR) {
            outChorusL[s] += sL * effChorusSend
            outChorusR[s] += sR * effChorusSend
          }
        }
      }
    }

    options?.onProgress?.(1)
    return true
  }
}
