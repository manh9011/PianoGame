/**
 * Pure-TypeScript SoundFont 2 (SF2 / SF3) RIFF parser & zone compiler.
 *
 * Reads only RIFF headers, INFO, and pdta via random-access slices so huge
 * (100-500 MB) SoundFonts parse in milliseconds without copying the `smpl` PCM
 * chunk into JS heap memory.
 */

export interface BinarySliceSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export interface SF2Modulator {
  srcOper: number;
  destOper: number;
  amtSrcOper: number;
  amount: number;
  transOper: number;
  /** True when defined at preset level (pmod); preset modulators add rather than replace default/inst modulators. */
  fromPreset?: boolean;
}

/** @deprecated Backward-compatible alias for legacy v2 filter modulator records. */
export interface SF2FilterModulator {
  srcOper: number;
  amtSrcOper: number;
  amount: number;
  transOper: number;
}

export interface SF2ModEnv {
  toFilterFcCents: number;
  toPitchCents: number;
  delaySec: number;
  attackSec: number;
  holdSec: number;
  decaySec: number;
  sustainLevel: number;
  releaseSec: number;
  keynumToHoldTc: number;
  keynumToDecayTc: number;
}

/** @deprecated Backward-compatible subset of SF2ModEnv on legacy v2 cached records. */
export interface SF2ModEnvFilter {
  toFilterFcCents: number;
  delaySec: number;
  attackSec: number;
  holdSec: number;
  decaySec: number;
  sustainLevel: number;
}

export interface SF2ZoneLfo {
  delayModLfoSec: number;
  freqModLfoHz: number;
  modLfoToPitchCents: number;
  modLfoToFilterFcCents: number;
  modLfoToVolumeCb: number;
  delayVibLfoSec: number;
  freqVibLfoHz: number;
  vibLfoToPitchCents: number;
}

export interface SF2CompiledZone {
  sampleIndex: number;
  /** Sample index (SF2 16/24-bit PCM) or byte offset (SF3 Vorbis) relative to smpl chunk start. */
  start: number;
  /** Sample index (SF2 16/24-bit PCM) or byte offset (SF3 Vorbis) relative to smpl chunk start. */
  end: number;
  /** Loop start in samples relative to this zone's audio buffer start (0). */
  startLoop: number;
  /** Loop end in samples relative to this zone's audio buffer start (0). */
  endLoop: number;
  sampleRate: number;
  sampleType: number;
  /** 0 = no loop, 1 = continuous loop, 3 = loop while held then play remainder. */
  sampleModes: number;
  keyLo: number;
  keyHi: number;
  velLo: number;
  velHi: number;
  rootKey: number;
  /** Total tuning offset in cents (coarseTune * 100 + fineTune + pitchCorrection). */
  tuneCents: number;
  /** Cents per MIDI semitone (default 100). */
  scaleTuning: number;
  /** Stereo pan in [-1, 1]; null when neither zone nor sample link specified pan. */
  pan: number | null;
  /** Effective attenuation in dB (FluidSynth/EMU 0.4x scaled initialAttenuation). */
  attenuationDb: number;
  /** Initial lowpass filter cutoff in Hz. */
  filterFcHz: number;
  /** Initial lowpass filter resonance in dB. */
  filterQDb: number;
  /** Volume AHDSR envelope in seconds / linear sustain level (0..1). */
  delaySec: number;
  attackSec: number;
  holdSec: number;
  decaySec: number;
  sustainLevel: number;
  releaseSec: number;
  /** Key-to-envelope timecent slopes relative to MIDI 60. */
  keynumToHoldTc: number;
  keynumToDecayTc: number;
  /** Reverb send [0..1] when specified, or null to use default concert hall mix. */
  reverbSend: number | null;
  /** Chorus send [0..1] (SF2 Gen 15, default 0). */
  chorusSend?: number;
  exclusiveClass: number;
  /** Overriding MIDI key number (SF2 Gen 46, 0..127) or -1 when unset. */
  overridingKeynum?: number;
  /** Overriding MIDI velocity (SF2 Gen 47, 1..127) or -1 when unset. */
  overridingVelocity?: number;
  /** Full SF2.04 imod/pmod modulator list (present on v3+ compiled records). */
  modulators?: SF2Modulator[];
  /** Full SF2.04 modulation envelope (pitch + filter + release + keynum scaling). */
  modEnv?: SF2ModEnv | null;
  /** SF2.04 Modulation LFO & Vibrato LFO parameters (present when active or modulated). */
  lfo?: SF2ZoneLfo | null;
  /** Legacy v2 filter-only modulators (kept populated for backward compatibility). */
  filterModulators?: SF2FilterModulator[];
  /** Legacy v2 filter-only modulation envelope (kept populated for backward compatibility). */
  modEnvFilter?: SF2ModEnvFilter | null;
}

export interface SF2Preset {
  key: string;
  bank: number;
  preset: number;
  name: string;
  zones: SF2CompiledZone[];
}

export interface SF2PresetSummary {
  key: string;
  bank: number;
  preset: number;
  name: string;
  zoneCount: number;
}

export const SF2_PARSER_VERSION = 3;

export interface CompiledSF2 {
  parserVersion?: number;
  name: string;
  version: string;
  smplOffset: number;
  smplLength: number;
  /** Byte offset of optional SF2.04 `sm24` 8-bit LSB chunk within file (-1/undefined if absent). */
  sm24Offset?: number;
  /** Byte length of optional SF2.04 `sm24` chunk (valid only when >= floor(smplLength / 2)). */
  sm24Length?: number;
  has24BitSamples?: boolean;
  pdtaOffset?: number;
  pdtaLength?: number;
  hasCompressedSamples: boolean;
  presets: SF2Preset[];
}

interface RawMod {
  srcOper: number;
  destOper: number;
  amount: number;
  amtSrcOper: number;
  transOper: number;
}

interface RawGen {
  oper: number;
  u16: number;
  s16: number;
  lo: number;
  hi: number;
}

interface RawBag {
  genNdx: number;
  modNdx: number;
}

interface RawPhdr {
  name: string;
  preset: number;
  bank: number;
  bagNdx: number;
}

interface RawInst {
  name: string;
  bagNdx: number;
}

interface RawShdr {
  name: string;
  start: number;
  end: number;
  startLoop: number;
  endLoop: number;
  sampleRate: number;
  originalPitch: number;
  pitchCorrection: number;
  sampleLink: number;
  sampleType: number;
}

// SF2.04 Generator Operator IDs (SoundFont 2.04 Spec Section 8.1.2)
export const SF2_GEN = {
  START_ADDRS_OFFSET: 0,
  END_ADDRS_OFFSET: 1,
  STARTLOOP_ADDRS_OFFSET: 2,
  ENDLOOP_ADDRS_OFFSET: 3,
  START_ADDRS_COARSE_OFFSET: 4,
  MOD_LFO_TO_PITCH: 5,
  VIB_LFO_TO_PITCH: 6,
  MOD_ENV_TO_PITCH: 7,
  INITIAL_FILTER_FC: 8,
  INITIAL_FILTER_Q: 9,
  MOD_LFO_TO_FILTER_FC: 10,
  MOD_ENV_TO_FILTER_FC: 11,
  END_ADDRS_COARSE_OFFSET: 12,
  MOD_LFO_TO_VOLUME: 13,
  CHORUS_EFFECTS_SEND: 15,
  REVERB_EFFECTS_SEND: 16,
  PAN: 17,
  DELAY_MOD_LFO: 21,
  FREQ_MOD_LFO: 22,
  DELAY_VIB_LFO: 23,
  FREQ_VIB_LFO: 24,
  DELAY_MOD_ENV: 25,
  ATTACK_MOD_ENV: 26,
  HOLD_MOD_ENV: 27,
  DECAY_MOD_ENV: 28,
  SUSTAIN_MOD_ENV: 29,
  RELEASE_MOD_ENV: 30,
  KEYNUM_TO_MOD_ENV_HOLD: 31,
  KEYNUM_TO_MOD_ENV_DECAY: 32,
  DELAY_VOL_ENV: 33,
  ATTACK_VOL_ENV: 34,
  HOLD_VOL_ENV: 35,
  DECAY_VOL_ENV: 36,
  SUSTAIN_VOL_ENV: 37,
  RELEASE_VOL_ENV: 38,
  KEYNUM_TO_VOL_ENV_HOLD: 39,
  KEYNUM_TO_VOL_ENV_DECAY: 40,
  INSTRUMENT: 41,
  KEY_RANGE: 43,
  VEL_RANGE: 44,
  STARTLOOP_ADDRS_COARSE_OFFSET: 45,
  KEYNUM: 46,
  VELOCITY: 47,
  INITIAL_ATTENUATION: 48,
  ENDLOOP_ADDRS_COARSE_OFFSET: 50,
  COARSE_TUNE: 51,
  FINE_TUNE: 52,
  SAMPLE_ID: 53,
  SAMPLE_MODES: 54,
  SCALE_TUNING: 56,
  EXCLUSIVE_CLASS: 57,
  OVERRIDING_ROOT_KEY: 58,
} as const;

const SUPPORTED_MOD_DESTS = new Set<number>([
  SF2_GEN.MOD_LFO_TO_PITCH,
  SF2_GEN.VIB_LFO_TO_PITCH,
  SF2_GEN.MOD_ENV_TO_PITCH,
  SF2_GEN.INITIAL_FILTER_FC,
  SF2_GEN.INITIAL_FILTER_Q,
  SF2_GEN.MOD_LFO_TO_FILTER_FC,
  SF2_GEN.MOD_ENV_TO_FILTER_FC,
  SF2_GEN.MOD_LFO_TO_VOLUME,
  SF2_GEN.CHORUS_EFFECTS_SEND,
  SF2_GEN.REVERB_EFFECTS_SEND,
  SF2_GEN.PAN,
  SF2_GEN.DELAY_MOD_LFO,
  SF2_GEN.FREQ_MOD_LFO,
  SF2_GEN.DELAY_VIB_LFO,
  SF2_GEN.FREQ_VIB_LFO,
  SF2_GEN.DELAY_MOD_ENV,
  SF2_GEN.ATTACK_MOD_ENV,
  SF2_GEN.HOLD_MOD_ENV,
  SF2_GEN.DECAY_MOD_ENV,
  SF2_GEN.SUSTAIN_MOD_ENV,
  SF2_GEN.RELEASE_MOD_ENV,
  SF2_GEN.DELAY_VOL_ENV,
  SF2_GEN.ATTACK_VOL_ENV,
  SF2_GEN.HOLD_VOL_ENV,
  SF2_GEN.DECAY_VOL_ENV,
  SF2_GEN.SUSTAIN_VOL_ENV,
  SF2_GEN.RELEASE_VOL_ENV,
  SF2_GEN.INITIAL_ATTENUATION,
  SF2_GEN.COARSE_TUNE,
  SF2_GEN.FINE_TUNE,
]);

// SF2 Spec 8.4.1 default modulator: Note-On Velocity (concave, negative, unipolar) -> Initial Attenuation (+960 cB)
const DEFAULT_VEL_TO_ATTEN_SRC = 0x0502;
const DEFAULT_VEL_TO_ATTEN_AMOUNT = 960;

export const SF2_SAMPLE_TYPE_MONO = 1;
export const SF2_SAMPLE_TYPE_RIGHT = 2;
export const SF2_SAMPLE_TYPE_LEFT = 4;
export const SF2_SAMPLE_TYPE_VORBIS = 0x10;
export const SF2_SAMPLE_TYPE_ROM = 0x8000;

export function createBlobSource(blob: Blob): BinarySliceSource {
  return {
    size: blob.size,
    async read(offset: number, length: number): Promise<Uint8Array> {
      const safeStart = Math.max(0, Math.min(offset, blob.size));
      const safeEnd = Math.max(safeStart, Math.min(safeStart + length, blob.size));
      const buf = await blob.slice(safeStart, safeEnd).arrayBuffer();
      return new Uint8Array(buf);
    },
  };
}

export function createBufferSource(bytes: Uint8Array): BinarySliceSource {
  return {
    size: bytes.byteLength,
    async read(offset: number, length: number): Promise<Uint8Array> {
      const safeStart = Math.max(0, Math.min(offset, bytes.byteLength));
      const safeEnd = Math.max(safeStart, Math.min(safeStart + length, bytes.byteLength));
      return bytes.subarray(safeStart, safeEnd);
    },
  };
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  const end = Math.min(bytes.byteLength, offset + length);
  let out = '';
  for (let i = offset; i < end; i++) {
    const code = bytes[i];
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out.trim();
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  if (offset + 4 > bytes.byteLength) return '';
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

function timecentsToSec(tc: number, floorSec = 0): number {
  if (tc <= -12000) return floorSec;
  const clamped = Math.max(-12000, Math.min(8000, tc));
  return Math.max(floorSec, Math.pow(2, clamped / 1200));
}

function absCentsToHz(cents: number): number {
  const clamped = Math.max(1500, Math.min(13500, cents));
  return Math.min(20000, Math.max(20, 8.175798915643707 * Math.pow(2, clamped / 1200)));
}

/** Converts SF2 LFO frequency in absolute cents (0 cents = 8.176 Hz) to Hz. */
export function lfoAbsCentsToHz(cents: number): number {
  const clamped = Math.max(-16000, Math.min(4500, cents));
  return clamp(8.175798915643707 * Math.pow(2, clamped / 1200), 0.001, 110);
}

export function hzToAbsCents(hz: number): number {
  const safe = Math.max(20, Math.min(20000, hz));
  return 1200 * Math.log2(safe / 8.175798915643707);
}

export interface SF2ModEvalContext {
  midiVel: number;
  midiKey: number;
  /** Sustain pedal CC 64 in [0..1] (default 0). */
  sustainPedal?: number;
  /** Soft pedal CC 67 in [0..1] (default 0). */
  softPedal?: number;
  /** Mod wheel CC 1 in [0..1] (default 0). */
  modWheel?: number;
  /** Brightness CC 74 in [0..1] (default 64/127). */
  brightness?: number;
}

export interface SF2EvaluatedModDeltas {
  /** Summed modulator deltas keyed by SF2 generator operator ID. */
  byDest: Map<number, number>;
  /** Total attenuation in centibels (0.1 dB/cB) from Vel->Attenuation default/override + custom modulators. */
  attenuationCb: number;
  /** True when the zone explicitly defined a velocity-to-filterFc modulator (dest 8, src idx 2). */
  hasCustomVelFilterMod: boolean;
  /** True when an instrument-level modulator overrode SF2 8.4.1 default Vel->Attenuation (960 cB). */
  overrodeDefaultVelAtten: boolean;
}

function sf2ConcaveCurve(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return clamp((-20 / 96) * 2 * Math.log10(1 - v * 0.9999), 0, 1);
}

function evalSf2ModSource(oper: number, ctx: SF2ModEvalContext): number {
  const index = oper & 0x7f;
  const isCc = (oper & 0x80) !== 0;
  if (!isCc && index === 0) return 1; // No controller -> unity multiplier
  let rawNorm: number;
  if (!isCc) {
    if (index === 2) {
      rawNorm = clamp(ctx.midiVel / 127, 0, 1);
    } else if (index === 3) {
      rawNorm = clamp(ctx.midiKey / 127, 0, 1);
    } else if (index === 14) {
      rawNorm = 0.5; // Pitch wheel center
    } else {
      rawNorm = 0; // Poly/Channel pressure -> resting 0
    }
  } else {
    switch (index) {
      case 1: rawNorm = clamp(ctx.modWheel ?? 0, 0, 1); break;
      case 7: rawNorm = 1; break; // Channel volume full
      case 10: rawNorm = 64 / 127; break; // Pan center
      case 11: rawNorm = 1; break; // Expression full
      case 64: rawNorm = clamp(ctx.sustainPedal ?? 0, 0, 1); break; // Sustain pedal
      case 67: rawNorm = clamp(ctx.softPedal ?? 0, 0, 1); break; // Soft pedal (Una Corda)
      case 71: rawNorm = 64 / 127; break; // Sound timbre / resonance center
      case 72: rawNorm = 64 / 127; break; // Release time center
      case 73: rawNorm = 64 / 127; break; // Attack time center
      case 74: rawNorm = clamp(ctx.brightness ?? (64 / 127), 0, 1); break; // Brightness center
      default: rawNorm = 0; break;
    }
  }

  const direction = (oper >> 8) & 1;
  const polarity = (oper >> 9) & 1;
  const type = (oper >> 10) & 0x3f;
  const u = direction ? 1 - rawNorm : rawNorm;

  if (polarity === 0) {
    if (type === 1) return sf2ConcaveCurve(u);
    if (type === 2) return 1 - sf2ConcaveCurve(1 - u);
    if (type === 3) return u >= 0.5 ? 1 : 0;
    return u;
  }

  // Bipolar [-1..+1]
  const bi = u * 2 - 1;
  if (type === 1) return bi >= 0 ? sf2ConcaveCurve(bi) : -sf2ConcaveCurve(-bi);
  if (type === 2) return bi >= 0 ? 1 - sf2ConcaveCurve(1 - bi) : -(1 - sf2ConcaveCurve(1 + bi));
  if (type === 3) return bi >= 0 ? 1 : -1;
  return bi;
}

/**
 * Evaluates all SF2.04 imod/pmod modulators for a zone (including SF2 8.4.1 default
 * Note-On Velocity -> Initial Attenuation 960 cB with exact instrument-level override).
 */
export function evaluateZoneModulators(
  modulators: readonly SF2Modulator[],
  ctx: SF2ModEvalContext,
): SF2EvaluatedModDeltas {
  const byDest = new Map<number, number>();
  let hasCustomVelFilterMod = false;
  let overrodeDefaultVelAtten = false;

  for (const mod of modulators) {
    if (
      !mod.fromPreset &&
      mod.destOper === SF2_GEN.INITIAL_ATTENUATION &&
      mod.srcOper === DEFAULT_VEL_TO_ATTEN_SRC &&
      mod.amtSrcOper === 0 &&
      mod.transOper === 0
    ) {
      overrodeDefaultVelAtten = true;
    }
    if (
      mod.destOper === SF2_GEN.INITIAL_FILTER_FC &&
      (mod.srcOper & 0x80) === 0 &&
      (mod.srcOper & 0x7f) === 2
    ) {
      hasCustomVelFilterMod = true;
    }
    if (mod.amount === 0) continue;
    const src = evalSf2ModSource(mod.srcOper, ctx);
    if (src === 0) continue;
    const amtSrc = evalSf2ModSource(mod.amtSrcOper, ctx);
    if (amtSrc === 0) continue;
    let delta = src * amtSrc * mod.amount;
    if (mod.transOper === 2) delta = Math.abs(delta);
    byDest.set(mod.destOper, (byDest.get(mod.destOper) ?? 0) + delta);
  }

  // Apply SF2 Section 8.4.1 default Vel -> Initial Attenuation (960 cB) unless overridden by an imod
  if (!overrodeDefaultVelAtten) {
    const defDelta = evalSf2ModSource(DEFAULT_VEL_TO_ATTEN_SRC, ctx) * DEFAULT_VEL_TO_ATTEN_AMOUNT;
    byDest.set(SF2_GEN.INITIAL_ATTENUATION, (byDest.get(SF2_GEN.INITIAL_ATTENUATION) ?? 0) + defDelta);
  }

  const attenuationCb = clamp(byDest.get(SF2_GEN.INITIAL_ATTENUATION) ?? 0, -120, 960);
  return { byDest, attenuationCb, hasCustomVelFilterMod, overrodeDefaultVelAtten };
}

/**
 * Evaluates SF2 imod/pmod modulators targeting `initialFilterFc` for `(midiVel, midiKey)`.
 * Returns total cutoff offset in cents.
 */
export function evaluateFilterModulatorsCents(
  modulators: readonly SF2FilterModulator[],
  midiVel: number,
  midiKey: number,
): number {
  const ctx: SF2ModEvalContext = { midiVel, midiKey };
  let totalCents = 0;
  for (const mod of modulators) {
    if (mod.amount === 0) continue;
    const src = evalSf2ModSource(mod.srcOper, ctx);
    if (src === 0) continue;
    const amtSrc = evalSf2ModSource(mod.amtSrcOper, ctx);
    if (amtSrc === 0) continue;
    let delta = src * amtSrc * mod.amount;
    if (mod.transOper === 2) delta = Math.abs(delta);
    totalCents += delta;
  }
  return clamp(totalCents, -12000, 12000);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function collectZoneGens(gens: readonly RawGen[], start: number, end: number): Map<number, RawGen> {
  const map = new Map<number, RawGen>();
  const hi = Math.min(end, gens.length);
  for (let i = Math.max(0, start); i < hi; i++) {
    map.set(gens[i].oper, gens[i]);
  }
  return map;
}

function getSigned(map: Map<number, RawGen>, oper: number, fallback: number): number {
  return map.get(oper)?.s16 ?? fallback;
}

function getUnsigned(map: Map<number, RawGen>, oper: number, fallback: number): number {
  return map.get(oper)?.u16 ?? fallback;
}

function parsePdta(pdtaBytes: Uint8Array): {
  phdrs: RawPhdr[];
  pbags: RawBag[];
  pmods: RawMod[];
  pgens: RawGen[];
  insts: RawInst[];
  ibags: RawBag[];
  imods: RawMod[];
  igens: RawGen[];
  shdrs: RawShdr[];
} {
  const view = new DataView(pdtaBytes.buffer, pdtaBytes.byteOffset, pdtaBytes.byteLength);
  const subchunks = new Map<string, { offset: number; size: number }>();

  let pos = 0;
  while (pos + 8 <= pdtaBytes.byteLength) {
    const id = readFourCC(pdtaBytes, pos);
    const size = view.getUint32(pos + 4, true);
    const dataStart = pos + 8;
    const clampedSize = Math.min(size, Math.max(0, pdtaBytes.byteLength - dataStart));
    subchunks.set(id, { offset: dataStart, size: clampedSize });
    pos = dataStart + size + (size & 1);
  }

  const requireChunk = (id: string, recordSize: number): { offset: number; count: number } => {
    const entry = subchunks.get(id);
    if (!entry || entry.size < recordSize) {
      throw new Error(`Invalid SoundFont: missing or truncated '${id}' chunk`);
    }
    return { offset: entry.offset, count: Math.floor(entry.size / recordSize) };
  };

  const optionalChunk = (id: string, recordSize: number): { offset: number; count: number } => {
    const entry = subchunks.get(id);
    if (!entry || entry.size < recordSize) return { offset: 0, count: 0 };
    return { offset: entry.offset, count: Math.floor(entry.size / recordSize) };
  };

  const phdrChunk = requireChunk('phdr', 38);
  const pbagChunk = requireChunk('pbag', 4);
  const pmodChunk = optionalChunk('pmod', 10);
  const pgenChunk = requireChunk('pgen', 4);
  const instChunk = requireChunk('inst', 22);
  const ibagChunk = requireChunk('ibag', 4);
  const imodChunk = optionalChunk('imod', 10);
  const igenChunk = requireChunk('igen', 4);
  const shdrChunk = requireChunk('shdr', 46);

  const phdrs: RawPhdr[] = [];
  for (let i = 0; i < phdrChunk.count; i++) {
    const o = phdrChunk.offset + i * 38;
    phdrs.push({
      name: readAscii(pdtaBytes, o, 20),
      preset: view.getUint16(o + 20, true),
      bank: view.getUint16(o + 22, true),
      bagNdx: view.getUint16(o + 24, true),
    });
  }

  const readBags = (chunk: { offset: number; count: number }): RawBag[] => {
    const out: RawBag[] = [];
    for (let i = 0; i < chunk.count; i++) {
      const o = chunk.offset + i * 4;
      out.push({
        genNdx: view.getUint16(o, true),
        modNdx: view.getUint16(o + 2, true),
      });
    }
    return out;
  };

  const readGens = (chunk: { offset: number; count: number }): RawGen[] => {
    const out: RawGen[] = [];
    for (let i = 0; i < chunk.count; i++) {
      const o = chunk.offset + i * 4;
      out.push({
        oper: view.getUint16(o, true),
        u16: view.getUint16(o + 2, true),
        s16: view.getInt16(o + 2, true),
        lo: pdtaBytes[o + 2],
        hi: pdtaBytes[o + 3],
      });
    }
    return out;
  };

  const readMods = (chunk: { offset: number; count: number }): RawMod[] => {
    const out: RawMod[] = [];
    for (let i = 0; i < chunk.count; i++) {
      const o = chunk.offset + i * 10;
      out.push({
        srcOper: view.getUint16(o, true),
        destOper: view.getUint16(o + 2, true),
        amount: view.getInt16(o + 4, true),
        amtSrcOper: view.getUint16(o + 6, true),
        transOper: view.getUint16(o + 8, true),
      });
    }
    return out;
  };

  const pbags = readBags(pbagChunk);
  const pmods = readMods(pmodChunk);
  const pgens = readGens(pgenChunk);
  const ibags = readBags(ibagChunk);
  const imods = readMods(imodChunk);
  const igens = readGens(igenChunk);

  const insts: RawInst[] = [];
  for (let i = 0; i < instChunk.count; i++) {
    const o = instChunk.offset + i * 22;
    insts.push({
      name: readAscii(pdtaBytes, o, 20),
      bagNdx: view.getUint16(o + 20, true),
    });
  }

  const shdrs: RawShdr[] = [];
  for (let i = 0; i < shdrChunk.count; i++) {
    const o = shdrChunk.offset + i * 46;
    shdrs.push({
      name: readAscii(pdtaBytes, o, 20),
      start: view.getUint32(o + 20, true),
      end: view.getUint32(o + 24, true),
      startLoop: view.getUint32(o + 28, true),
      endLoop: view.getUint32(o + 32, true),
      sampleRate: view.getUint32(o + 36, true),
      originalPitch: pdtaBytes[o + 40],
      pitchCorrection: view.getInt8(o + 41),
      sampleLink: view.getUint16(o + 42, true),
      sampleType: view.getUint16(o + 44, true),
    });
  }

  return { phdrs, pbags, pmods, pgens, insts, ibags, imods, igens, shdrs };
}

function collectZoneMods(mods: readonly RawMod[], start: number, end: number, fromPreset = false): SF2Modulator[] {
  const out: SF2Modulator[] = [];
  const hi = Math.min(end, mods.length);
  for (let i = Math.max(0, start); i < hi; i++) {
    const m = mods[i];
    if (!SUPPORTED_MOD_DESTS.has(m.destOper)) continue;
    if ((m.srcOper & 0xff) === 0 && (m.amtSrcOper & 0xff) === 0) continue;
    const entry: SF2Modulator = {
      srcOper: m.srcOper,
      destOper: m.destOper,
      amtSrcOper: m.amtSrcOper,
      amount: m.amount,
      transOper: m.transOper,
    };
    if (fromPreset) entry.fromPreset = true;
    out.push(entry);
  }
  return out;
}

/** Merges global + local zone modulators (SF2 Spec 8.2.4: identical src/dest/amtSrc/trans replaces global). */
function mergeZoneMods(
  globalMods: readonly SF2Modulator[] | null,
  localMods: readonly SF2Modulator[],
): SF2Modulator[] {
  if (!globalMods || globalMods.length === 0) return [...localMods];
  if (localMods.length === 0) return [...globalMods];
  const merged = [...globalMods];
  for (const lm of localMods) {
    const idx = merged.findIndex(
      (gm) =>
        gm.srcOper === lm.srcOper &&
        gm.destOper === lm.destOper &&
        gm.amtSrcOper === lm.amtSrcOper &&
        gm.transOper === lm.transOper,
    );
    if (idx >= 0) merged[idx] = lm;
    else merged.push(lm);
  }
  return merged;
}

interface ParsedInstrumentZone {
  sampleIndex: number;
  gens: Map<number, RawGen>;
  mods: SF2Modulator[];
}

function buildInstrumentZones(
  instIndex: number,
  insts: readonly RawInst[],
  ibags: readonly RawBag[],
  imods: readonly RawMod[],
  igens: readonly RawGen[],
): ParsedInstrumentZone[] {
  if (instIndex < 0 || instIndex >= insts.length - 1) return [];
  const bagStart = insts[instIndex].bagNdx;
  const bagEnd = insts[instIndex + 1].bagNdx;
  if (bagEnd <= bagStart || bagStart >= ibags.length) return [];

  let globalGens: Map<number, RawGen> | null = null;
  let globalMods: SF2Modulator[] | null = null;
  const out: ParsedInstrumentZone[] = [];

  for (let b = bagStart; b < bagEnd && b < ibags.length; b++) {
    const genStart = ibags[b].genNdx;
    const genEnd = b + 1 < ibags.length ? ibags[b + 1].genNdx : igens.length;
    const modStart = ibags[b].modNdx;
    const modEnd = b + 1 < ibags.length ? ibags[b + 1].modNdx : imods.length;
    const zoneGens = collectZoneGens(igens, genStart, genEnd);
    const zoneMods = collectZoneMods(imods, modStart, modEnd, false);
    const sampleGen = zoneGens.get(SF2_GEN.SAMPLE_ID);

    if (!sampleGen) {
      if (b === bagStart) {
        globalGens = zoneGens;
        globalMods = zoneMods;
      }
      continue;
    }

    const merged = new Map<number, RawGen>();
    if (globalGens) {
      for (const [k, v] of globalGens) merged.set(k, v);
    }
    for (const [k, v] of zoneGens) merged.set(k, v);
    out.push({
      sampleIndex: sampleGen.u16,
      gens: merged,
      mods: mergeZoneMods(globalMods, zoneMods),
    });
  }

  return out;
}

function compileZone(
  sampleIndex: number,
  shdr: RawShdr,
  instGens: Map<number, RawGen>,
  presetGens: Map<number, RawGen>,
  instMods: readonly SF2Modulator[],
  presetMods: readonly SF2Modulator[],
  smplLength: number,
): SF2CompiledZone | null {
  if ((shdr.sampleType & SF2_SAMPLE_TYPE_ROM) !== 0) return null;

  const isVorbis = (shdr.sampleType & SF2_SAMPLE_TYPE_VORBIS) !== 0;

  // Range generators: intersection of instrument range and preset range
  const iKey = instGens.get(SF2_GEN.KEY_RANGE);
  const pKey = presetGens.get(SF2_GEN.KEY_RANGE);
  const keyLo = Math.max(iKey ? iKey.lo : 0, pKey ? pKey.lo : 0);
  const keyHi = Math.min(iKey ? iKey.hi : 127, pKey ? pKey.hi : 127);
  if (keyLo > keyHi) return null;

  const iVel = instGens.get(SF2_GEN.VEL_RANGE);
  const pVel = presetGens.get(SF2_GEN.VEL_RANGE);
  const velLo = Math.max(iVel ? iVel.lo : 0, pVel ? pVel.lo : 0);
  const velHi = Math.min(iVel ? iVel.hi : 127, pVel ? pVel.hi : 127);
  if (velLo > velHi) return null;

  const startOffset =
    getSigned(instGens, SF2_GEN.START_ADDRS_OFFSET, 0) +
    getSigned(instGens, SF2_GEN.START_ADDRS_COARSE_OFFSET, 0) * 32768;
  const endOffset =
    getSigned(instGens, SF2_GEN.END_ADDRS_OFFSET, 0) +
    getSigned(instGens, SF2_GEN.END_ADDRS_COARSE_OFFSET, 0) * 32768;
  const startLoopOffset =
    getSigned(instGens, SF2_GEN.STARTLOOP_ADDRS_OFFSET, 0) +
    getSigned(instGens, SF2_GEN.STARTLOOP_ADDRS_COARSE_OFFSET, 0) * 32768;
  const endLoopOffset =
    getSigned(instGens, SF2_GEN.ENDLOOP_ADDRS_OFFSET, 0) +
    getSigned(instGens, SF2_GEN.ENDLOOP_ADDRS_COARSE_OFFSET, 0) * 32768;

  const maxIndex = isVorbis ? smplLength : Math.floor(smplLength / 2);
  const start = clamp(shdr.start + (isVorbis ? 0 : startOffset), 0, maxIndex);
  const end = clamp(shdr.end + (isVorbis ? 0 : endOffset), start, maxIndex);
  if (end <= start) return null;

  const sampleLength = end - start;
  let startLoop = 0;
  let endLoop = 0;
  if (isVorbis) {
    // SF3 stores loop points relative to decoded sample start
    startLoop = Math.max(0, shdr.startLoop + startLoopOffset);
    endLoop = Math.max(startLoop, shdr.endLoop + endLoopOffset);
  } else {
    startLoop = clamp(shdr.startLoop + startLoopOffset - start, 0, sampleLength);
    endLoop = clamp(shdr.endLoop + endLoopOffset - start, startLoop, sampleLength);
  }

  const rawModes = getUnsigned(instGens, SF2_GEN.SAMPLE_MODES, 0) & 3;
  const sampleModes = (rawModes === 1 || rawModes === 3) && endLoop > startLoop ? rawModes : 0;

  const overrideRoot = getSigned(instGens, SF2_GEN.OVERRIDING_ROOT_KEY, -1);
  const rootKey = overrideRoot >= 0 && overrideRoot <= 127
    ? overrideRoot
    : shdr.originalPitch <= 127
      ? shdr.originalPitch
      : 60;

  // Instrument-only overriding keynum (46) & overriding velocity (47)
  const rawOverKey = getSigned(instGens, SF2_GEN.KEYNUM, -1);
  const overridingKeynum = rawOverKey >= 0 && rawOverKey <= 127 ? rawOverKey : -1;
  const rawOverVel = getSigned(instGens, SF2_GEN.VELOCITY, -1);
  const overridingVelocity = rawOverVel >= 1 && rawOverVel <= 127 ? rawOverVel : -1;

  const coarseTune = getSigned(instGens, SF2_GEN.COARSE_TUNE, 0) + getSigned(presetGens, SF2_GEN.COARSE_TUNE, 0);
  const fineTune = getSigned(instGens, SF2_GEN.FINE_TUNE, 0) + getSigned(presetGens, SF2_GEN.FINE_TUNE, 0);
  const tuneCents = coarseTune * 100 + fineTune + shdr.pitchCorrection;
  const scaleTuning = clamp(
    getSigned(instGens, SF2_GEN.SCALE_TUNING, 100) + getSigned(presetGens, SF2_GEN.SCALE_TUNING, 0),
    0,
    200,
  );

  // Pan: -500..+500 tenths of percent
  const hasPan = instGens.has(SF2_GEN.PAN) || presetGens.has(SF2_GEN.PAN);
  const rawPan = getSigned(instGens, SF2_GEN.PAN, 0) + getSigned(presetGens, SF2_GEN.PAN, 0);
  let pan: number | null = hasPan ? clamp(rawPan / 500, -1, 1) : null;
  if (pan === null) {
    const baseType = shdr.sampleType & 0x0f;
    if (baseType === SF2_SAMPLE_TYPE_LEFT) pan = -0.5;
    else if (baseType === SF2_SAMPLE_TYPE_RIGHT) pan = 0.5;
  }

  // Initial attenuation: EMU/FluidSynth standard 0.4x cB scaling (10 cB = 1 dB -> * 0.04 dB per cB)
  const rawAttenCb = clamp(
    getSigned(instGens, SF2_GEN.INITIAL_ATTENUATION, 0) + getSigned(presetGens, SF2_GEN.INITIAL_ATTENUATION, 0),
    0,
    1440,
  );
  const attenuationDb = rawAttenCb * 0.04;

  // Lowpass filter
  const filterFcCents =
    getSigned(instGens, SF2_GEN.INITIAL_FILTER_FC, 13500) +
    getSigned(presetGens, SF2_GEN.INITIAL_FILTER_FC, 0);
  const filterFcHz = absCentsToHz(filterFcCents);
  const filterQCb = clamp(
    getSigned(instGens, SF2_GEN.INITIAL_FILTER_Q, 0) + getSigned(presetGens, SF2_GEN.INITIAL_FILTER_Q, 0),
    0,
    960,
  );
  const filterQDb = filterQCb / 10;

  // Volume AHDSR envelope (timecents & centibels)
  const delayTc = getSigned(instGens, SF2_GEN.DELAY_VOL_ENV, -12000) + getSigned(presetGens, SF2_GEN.DELAY_VOL_ENV, 0);
  const attackTc = getSigned(instGens, SF2_GEN.ATTACK_VOL_ENV, -12000) + getSigned(presetGens, SF2_GEN.ATTACK_VOL_ENV, 0);
  const holdTc = getSigned(instGens, SF2_GEN.HOLD_VOL_ENV, -12000) + getSigned(presetGens, SF2_GEN.HOLD_VOL_ENV, 0);
  const decayTc = getSigned(instGens, SF2_GEN.DECAY_VOL_ENV, -12000) + getSigned(presetGens, SF2_GEN.DECAY_VOL_ENV, 0);
  const releaseTc = getSigned(instGens, SF2_GEN.RELEASE_VOL_ENV, -12000) + getSigned(presetGens, SF2_GEN.RELEASE_VOL_ENV, 0);
  const sustainCb = clamp(
    getSigned(instGens, SF2_GEN.SUSTAIN_VOL_ENV, 0) + getSigned(presetGens, SF2_GEN.SUSTAIN_VOL_ENV, 0),
    0,
    1440,
  );

  const keynumToHoldTc =
    getSigned(instGens, SF2_GEN.KEYNUM_TO_VOL_ENV_HOLD, 0) +
    getSigned(presetGens, SF2_GEN.KEYNUM_TO_VOL_ENV_HOLD, 0);
  const keynumToDecayTc =
    getSigned(instGens, SF2_GEN.KEYNUM_TO_VOL_ENV_DECAY, 0) +
    getSigned(presetGens, SF2_GEN.KEYNUM_TO_VOL_ENV_DECAY, 0);

  const hasReverb = instGens.has(SF2_GEN.REVERB_EFFECTS_SEND) || presetGens.has(SF2_GEN.REVERB_EFFECTS_SEND);
  const rawReverb =
    getSigned(instGens, SF2_GEN.REVERB_EFFECTS_SEND, 0) +
    getSigned(presetGens, SF2_GEN.REVERB_EFFECTS_SEND, 0);

  const rawChorus =
    getSigned(instGens, SF2_GEN.CHORUS_EFFECTS_SEND, 0) +
    getSigned(presetGens, SF2_GEN.CHORUS_EFFECTS_SEND, 0);
  const chorusSend = clamp(rawChorus / 1000, 0, 1);

  // Preset modulators add onto instrument modulators (SF2 Spec 8.2.4)
  const modulators: SF2Modulator[] = [...instMods, ...presetMods];
  const filterModulators: SF2FilterModulator[] = modulators
    .filter((m) => m.destOper === SF2_GEN.INITIAL_FILTER_FC)
    .map((m) => ({
      srcOper: m.srcOper,
      amtSrcOper: m.amtSrcOper,
      amount: m.amount,
      transOper: m.transOper,
    }));

  // Full Modulation Envelope (pitch + filter + release + keynum scaling)
  const modEnvToFilterFcCents = clamp(
    getSigned(instGens, SF2_GEN.MOD_ENV_TO_FILTER_FC, 0) + getSigned(presetGens, SF2_GEN.MOD_ENV_TO_FILTER_FC, 0),
    -12000,
    12000,
  );
  const modEnvToPitchCents = clamp(
    getSigned(instGens, SF2_GEN.MOD_ENV_TO_PITCH, 0) + getSigned(presetGens, SF2_GEN.MOD_ENV_TO_PITCH, 0),
    -12000,
    12000,
  );
  const hasModTargetingModEnv = modulators.some(
    (m) => m.destOper === SF2_GEN.MOD_ENV_TO_FILTER_FC || m.destOper === SF2_GEN.MOD_ENV_TO_PITCH,
  );
  let modEnv: SF2ModEnv | null = null;
  let modEnvFilter: SF2ModEnvFilter | null = null;
  if (modEnvToFilterFcCents !== 0 || modEnvToPitchCents !== 0 || hasModTargetingModEnv) {
    const mDelayTc = getSigned(instGens, SF2_GEN.DELAY_MOD_ENV, -12000) + getSigned(presetGens, SF2_GEN.DELAY_MOD_ENV, 0);
    const mAttackTc = getSigned(instGens, SF2_GEN.ATTACK_MOD_ENV, -12000) + getSigned(presetGens, SF2_GEN.ATTACK_MOD_ENV, 0);
    const mHoldTc = getSigned(instGens, SF2_GEN.HOLD_MOD_ENV, -12000) + getSigned(presetGens, SF2_GEN.HOLD_MOD_ENV, 0);
    const mDecayTc = getSigned(instGens, SF2_GEN.DECAY_MOD_ENV, -12000) + getSigned(presetGens, SF2_GEN.DECAY_MOD_ENV, 0);
    const mReleaseTc = getSigned(instGens, SF2_GEN.RELEASE_MOD_ENV, -12000) + getSigned(presetGens, SF2_GEN.RELEASE_MOD_ENV, 0);
    const mSustainRaw = clamp(
      getSigned(instGens, SF2_GEN.SUSTAIN_MOD_ENV, 0) + getSigned(presetGens, SF2_GEN.SUSTAIN_MOD_ENV, 0),
      0,
      1000,
    );
    const mKeyHoldTc =
      getSigned(instGens, SF2_GEN.KEYNUM_TO_MOD_ENV_HOLD, 0) +
      getSigned(presetGens, SF2_GEN.KEYNUM_TO_MOD_ENV_HOLD, 0);
    const mKeyDecayTc =
      getSigned(instGens, SF2_GEN.KEYNUM_TO_MOD_ENV_DECAY, 0) +
      getSigned(presetGens, SF2_GEN.KEYNUM_TO_MOD_ENV_DECAY, 0);
    modEnv = {
      toFilterFcCents: modEnvToFilterFcCents,
      toPitchCents: modEnvToPitchCents,
      delaySec: timecentsToSec(mDelayTc, 0),
      attackSec: timecentsToSec(mAttackTc, 0.002),
      holdSec: timecentsToSec(mHoldTc, 0),
      decaySec: timecentsToSec(mDecayTc, 0.005),
      sustainLevel: clamp(1 - mSustainRaw / 1000, 0, 1),
      releaseSec: timecentsToSec(mReleaseTc, 0.01),
      keynumToHoldTc: mKeyHoldTc,
      keynumToDecayTc: mKeyDecayTc,
    };
    if (modEnvToFilterFcCents !== 0) {
      modEnvFilter = {
        toFilterFcCents: modEnvToFilterFcCents,
        delaySec: modEnv.delaySec,
        attackSec: modEnv.attackSec,
        holdSec: modEnv.holdSec,
        decaySec: modEnv.decaySec,
        sustainLevel: modEnv.sustainLevel,
      };
    }
  }

  // Dual LFOs (Mod LFO + Vib LFO)
  const modLfoToPitchCents = clamp(
    getSigned(instGens, SF2_GEN.MOD_LFO_TO_PITCH, 0) + getSigned(presetGens, SF2_GEN.MOD_LFO_TO_PITCH, 0),
    -12000,
    12000,
  );
  const modLfoToFilterFcCents = clamp(
    getSigned(instGens, SF2_GEN.MOD_LFO_TO_FILTER_FC, 0) + getSigned(presetGens, SF2_GEN.MOD_LFO_TO_FILTER_FC, 0),
    -12000,
    12000,
  );
  const modLfoToVolumeCb = clamp(
    getSigned(instGens, SF2_GEN.MOD_LFO_TO_VOLUME, 0) + getSigned(presetGens, SF2_GEN.MOD_LFO_TO_VOLUME, 0),
    -960,
    960,
  );
  const vibLfoToPitchCents = clamp(
    getSigned(instGens, SF2_GEN.VIB_LFO_TO_PITCH, 0) + getSigned(presetGens, SF2_GEN.VIB_LFO_TO_PITCH, 0),
    -12000,
    12000,
  );
  const hasModTargetingLfo = modulators.some(
    (m) =>
      m.destOper === SF2_GEN.MOD_LFO_TO_PITCH ||
      m.destOper === SF2_GEN.MOD_LFO_TO_FILTER_FC ||
      m.destOper === SF2_GEN.MOD_LFO_TO_VOLUME ||
      m.destOper === SF2_GEN.VIB_LFO_TO_PITCH,
  );
  let lfo: SF2ZoneLfo | null = null;
  if (
    modLfoToPitchCents !== 0 ||
    modLfoToFilterFcCents !== 0 ||
    modLfoToVolumeCb !== 0 ||
    vibLfoToPitchCents !== 0 ||
    hasModTargetingLfo
  ) {
    const delayModLfoTc = getSigned(instGens, SF2_GEN.DELAY_MOD_LFO, -12000) + getSigned(presetGens, SF2_GEN.DELAY_MOD_LFO, 0);
    const freqModLfoCents = getSigned(instGens, SF2_GEN.FREQ_MOD_LFO, 0) + getSigned(presetGens, SF2_GEN.FREQ_MOD_LFO, 0);
    const delayVibLfoTc = getSigned(instGens, SF2_GEN.DELAY_VIB_LFO, -12000) + getSigned(presetGens, SF2_GEN.DELAY_VIB_LFO, 0);
    const freqVibLfoCents = getSigned(instGens, SF2_GEN.FREQ_VIB_LFO, 0) + getSigned(presetGens, SF2_GEN.FREQ_VIB_LFO, 0);
    lfo = {
      delayModLfoSec: timecentsToSec(delayModLfoTc, 0),
      freqModLfoHz: lfoAbsCentsToHz(freqModLfoCents),
      modLfoToPitchCents,
      modLfoToFilterFcCents,
      modLfoToVolumeCb,
      delayVibLfoSec: timecentsToSec(delayVibLfoTc, 0),
      freqVibLfoHz: lfoAbsCentsToHz(freqVibLfoCents),
      vibLfoToPitchCents,
    };
  }

  return {
    sampleIndex,
    start,
    end,
    startLoop,
    endLoop,
    sampleRate: shdr.sampleRate >= 4000 && shdr.sampleRate <= 192000 ? shdr.sampleRate : 44100,
    sampleType: shdr.sampleType,
    sampleModes,
    keyLo,
    keyHi,
    velLo,
    velHi,
    rootKey,
    tuneCents,
    scaleTuning,
    pan,
    attenuationDb,
    filterFcHz,
    filterQDb,
    delaySec: timecentsToSec(delayTc, 0),
    attackSec: timecentsToSec(attackTc, 0.002),
    holdSec: timecentsToSec(holdTc, 0),
    decaySec: timecentsToSec(decayTc, 0.005),
    sustainLevel: sustainCb >= 1000 ? 0 : Math.pow(10, -sustainCb / 200),
    releaseSec: timecentsToSec(releaseTc, 0.02),
    keynumToHoldTc,
    keynumToDecayTc,
    reverbSend: hasReverb ? clamp(rawReverb / 1000, 0, 1) : null,
    chorusSend,
    exclusiveClass: getUnsigned(instGens, SF2_GEN.EXCLUSIVE_CLASS, 0),
    overridingKeynum,
    overridingVelocity,
    modulators,
    modEnv,
    lfo,
    filterModulators,
    modEnvFilter,
  };
}

function parseInfoChunk(infoBytes: Uint8Array): { name: string; version: string } {
  const view = new DataView(infoBytes.buffer, infoBytes.byteOffset, infoBytes.byteLength);
  let name = '';
  let version = '2.01';
  let pos = 0;
  while (pos + 8 <= infoBytes.byteLength) {
    const id = readFourCC(infoBytes, pos);
    const size = view.getUint32(pos + 4, true);
    const dataStart = pos + 8;
    const clamped = Math.min(size, Math.max(0, infoBytes.byteLength - dataStart));
    if (id === 'INAM' && clamped > 0) {
      name = readAscii(infoBytes, dataStart, clamped);
    } else if (id === 'ifil' && clamped >= 4) {
      const major = view.getUint16(dataStart, true);
      const minor = view.getUint16(dataStart + 2, true);
      version = `${major}.${String(minor).padStart(2, '0')}`;
    }
    pos = dataStart + size + (size & 1);
  }
  return { name, version };
}

export async function parseSF2(source: BinarySliceSource, fallbackName = 'Custom SoundFont'): Promise<CompiledSF2> {
  if (source.size < 32) {
    throw new Error('File is too small to be a valid SoundFont (.sf2)');
  }
  const head = await source.read(0, 12);
  if (head.byteLength < 12) {
    throw new Error('Failed to read SoundFont RIFF header');
  }
  const riffId = readFourCC(head, 0);
  const sfbkId = readFourCC(head, 8);
  if (riffId !== 'RIFF' || sfbkId !== 'sfbk') {
    throw new Error('Not a valid SoundFont (.sf2) file (missing RIFF/sfbk header)');
  }

  let fontName = '';
  let fontVersion = '2.01';
  let smplOffset = -1;
  let smplLength = 0;
  let sm24Offset = -1;
  let sm24Length = 0;
  let pdtaOffset = -1;
  let pdtaLength = 0;
  let pdtaBytes: Uint8Array | null = null;

  let pos = 12;
  while (pos + 8 <= source.size) {
    const chunkHead = await source.read(pos, 12);
    if (chunkHead.byteLength < 8) break;
    const chunkView = new DataView(chunkHead.buffer, chunkHead.byteOffset, chunkHead.byteLength);
    const chunkId = readFourCC(chunkHead, 0);
    const chunkSize = chunkView.getUint32(4, true);
    const dataStart = pos + 8;
    const chunkEnd = Math.min(source.size, dataStart + chunkSize);

    if (chunkId === 'LIST' && chunkHead.byteLength >= 12) {
      const listType = readFourCC(chunkHead, 8);
      if (listType === 'INFO') {
        const infoLen = Math.min(chunkSize - 4, 256 * 1024);
        if (infoLen > 0) {
          const infoData = await source.read(dataStart + 4, infoLen);
          const info = parseInfoChunk(infoData);
          fontName = info.name;
          fontVersion = info.version;
        }
      } else if (listType === 'sdta') {
        let subPos = dataStart + 4;
        while (subPos + 8 <= chunkEnd) {
          const subHead = await source.read(subPos, 8);
          if (subHead.byteLength < 8) break;
          const subView = new DataView(subHead.buffer, subHead.byteOffset, subHead.byteLength);
          const subId = readFourCC(subHead, 0);
          const subSize = subView.getUint32(4, true);
          const subDataStart = subPos + 8;
          if (subId === 'smpl') {
            smplOffset = subDataStart;
            smplLength = Math.min(subSize, Math.max(0, source.size - subDataStart));
          } else if (subId === 'sm24') {
            sm24Offset = subDataStart;
            sm24Length = Math.min(subSize, Math.max(0, source.size - subDataStart));
          }
          subPos = subDataStart + subSize + (subSize & 1);
        }
      } else if (listType === 'pdta') {
        const pdtaLen = Math.max(0, chunkEnd - (dataStart + 4));
        if (pdtaLen > 64 * 1024 * 1024) {
          throw new Error('SoundFont pdta metadata chunk is unexpectedly large (> 64 MB)');
        }
        pdtaOffset = dataStart + 4;
        pdtaLength = pdtaLen;
        pdtaBytes = await source.read(pdtaOffset, pdtaLen);
      }
    }

    pos = dataStart + chunkSize + (chunkSize & 1);
  }

  if (smplOffset < 0 || smplLength <= 0) {
    throw new Error('Invalid SoundFont: missing audio sample data (sdta/smpl)');
  }
  if (!pdtaBytes || pdtaBytes.byteLength === 0) {
    throw new Error('Invalid SoundFont: missing preset/instrument metadata (pdta)');
  }

  const cleanFallback = fallbackName.replace(/\.(sf2|sf3)$/i, '').trim() || 'Custom SoundFont';
  const has24BitSamples = sm24Offset >= 0 && sm24Length >= Math.floor(smplLength / 2);

  return compilePdtaBytes(pdtaBytes, {
    name: fontName || cleanFallback,
    version: fontVersion,
    smplOffset,
    smplLength,
    sm24Offset: has24BitSamples ? sm24Offset : undefined,
    sm24Length: has24BitSamples ? sm24Length : undefined,
    has24BitSamples,
    pdtaOffset: pdtaOffset >= 0 ? pdtaOffset : undefined,
    pdtaLength: pdtaLength > 0 ? pdtaLength : undefined,
  });
}

/**
 * Compiles raw `pdta` subchunk bytes into a `CompiledSF2` object.
 * Used both during initial SF2/SF3 import and for transparent in-place upgrades of cached SoundFonts.
 */
export function compilePdtaBytes(
  pdtaBytes: Uint8Array,
  meta: {
    name: string;
    version: string;
    smplOffset: number;
    smplLength: number;
    sm24Offset?: number;
    sm24Length?: number;
    has24BitSamples?: boolean;
    pdtaOffset?: number;
    pdtaLength?: number;
  },
): CompiledSF2 {
  const { phdrs, pbags, pmods, pgens, insts, ibags, imods, igens, shdrs } = parsePdta(pdtaBytes);
  const instZoneCache = new Map<number, ParsedInstrumentZone[]>();
  const getInstZones = (instIdx: number): ParsedInstrumentZone[] => {
    let cached = instZoneCache.get(instIdx);
    if (!cached) {
      cached = buildInstrumentZones(instIdx, insts, ibags, imods, igens);
      instZoneCache.set(instIdx, cached);
    }
    return cached;
  };

  let hasCompressedSamples = false;
  const presets: SF2Preset[] = [];
  const validPresetCount = Math.max(0, phdrs.length - 1); // Last entry is EOP sentinel
  const validShdrCount = Math.max(0, shdrs.length - 1); // Last entry is EOS sentinel

  for (let p = 0; p < validPresetCount; p++) {
    const phdr = phdrs[p];
    if (phdr.name === 'EOP') continue;
    const bagStart = phdr.bagNdx;
    const bagEnd = phdrs[p + 1].bagNdx;
    if (bagEnd <= bagStart || bagStart >= pbags.length) continue;

    let globalPresetGens: Map<number, RawGen> | null = null;
    let globalPresetMods: SF2Modulator[] | null = null;
    const zones: SF2CompiledZone[] = [];

    for (let b = bagStart; b < bagEnd && b < pbags.length; b++) {
      const genStart = pbags[b].genNdx;
      const genEnd = b + 1 < pbags.length ? pbags[b + 1].genNdx : pgens.length;
      const modStart = pbags[b].modNdx;
      const modEnd = b + 1 < pbags.length ? pbags[b + 1].modNdx : pmods.length;
      const zoneGens = collectZoneGens(pgens, genStart, genEnd);
      const zoneMods = collectZoneMods(pmods, modStart, modEnd, true);
      const instGen = zoneGens.get(SF2_GEN.INSTRUMENT);

      if (!instGen) {
        if (b === bagStart) {
          globalPresetGens = zoneGens;
          globalPresetMods = zoneMods;
        }
        continue;
      }

      const mergedPresetGens = new Map<number, RawGen>();
      if (globalPresetGens) {
        for (const [k, v] of globalPresetGens) mergedPresetGens.set(k, v);
      }
      for (const [k, v] of zoneGens) mergedPresetGens.set(k, v);
      const mergedPresetMods = mergeZoneMods(globalPresetMods, zoneMods);

      const instZones = getInstZones(instGen.u16);
      for (const iz of instZones) {
        if (iz.sampleIndex >= validShdrCount) continue;
        const shdr = shdrs[iz.sampleIndex];
        const compiled = compileZone(
          iz.sampleIndex,
          shdr,
          iz.gens,
          mergedPresetGens,
          iz.mods,
          mergedPresetMods,
          meta.smplLength,
        );
        if (compiled) {
          if ((compiled.sampleType & SF2_SAMPLE_TYPE_VORBIS) !== 0) {
            hasCompressedSamples = true;
          }
          zones.push(compiled);
        }
      }
    }

    if (zones.length > 0) {
      presets.push({
        key: `${phdr.bank}:${phdr.preset}`,
        bank: phdr.bank,
        preset: phdr.preset,
        name: phdr.name || `Preset ${phdr.bank}:${phdr.preset}`,
        zones,
      });
    }
  }

  if (presets.length === 0) {
    throw new Error('SoundFont contains no playable presets');
  }

  presets.sort((a, b) => (a.bank - b.bank) || (a.preset - b.preset));

  return {
    parserVersion: SF2_PARSER_VERSION,
    name: meta.name,
    version: meta.version,
    smplOffset: meta.smplOffset,
    smplLength: meta.smplLength,
    sm24Offset: meta.sm24Offset,
    sm24Length: meta.sm24Length,
    has24BitSamples: Boolean(meta.has24BitSamples && !hasCompressedSamples),
    pdtaOffset: meta.pdtaOffset,
    pdtaLength: meta.pdtaLength,
    hasCompressedSamples,
    presets,
  };
}

export function parseSF2FromBlob(blob: Blob, fallbackName?: string): Promise<CompiledSF2> {
  return parseSF2(createBlobSource(blob), fallbackName);
}

export function parseSF2FromBytes(bytes: Uint8Array, fallbackName?: string): Promise<CompiledSF2> {
  return parseSF2(createBufferSource(bytes), fallbackName);
}

export function summarizePresets(compiled: CompiledSF2): SF2PresetSummary[] {
  return compiled.presets.map((p) => ({
    key: p.key,
    bank: p.bank,
    preset: p.preset,
    name: p.name,
    zoneCount: p.zones.length,
  }));
}

/** Picks the requested preset key, or Bank 0 Preset 0 (Acoustic Grand Piano), or first preset. */
export function pickDefaultPresetKey(presets: readonly { key: string; bank: number; preset: number }[], preferredKey?: string): string {
  if (preferredKey && presets.some((p) => p.key === preferredKey)) return preferredKey;
  const piano = presets.find((p) => p.bank === 0 && p.preset === 0);
  if (piano) return piano.key;
  const bank0 = presets.find((p) => p.bank === 0);
  if (bank0) return bank0.key;
  return presets[0]?.key ?? '';
}

/** Resolves a preset for a GM program and bank (falls back to 0:program, 0:0, then first preset). */
export function resolveGmPreset(
  presets: readonly SF2Preset[],
  program: number,
  bank = 0,
): SF2Preset | null {
  if (presets.length === 0) return null;
  const safeProg = Math.max(0, Math.min(127, Math.round(program)));
  const safeBank = Math.max(0, Math.min(128, Math.round(bank)));
  const exact = presets.find((p) => p.bank === safeBank && p.preset === safeProg);
  if (exact) return exact;
  if (safeBank === 128) {
    const firstKit = presets.find((p) => p.bank === 128 && p.preset === 0) ?? presets.find((p) => p.bank === 128);
    if (firstKit) return firstKit;
  }
  const bank0Prog = presets.find((p) => p.bank === 0 && p.preset === safeProg);
  if (bank0Prog) return bank0Prog;
  const grandPiano = presets.find((p) => p.bank === 0 && p.preset === 0);
  if (grandPiano) return grandPiano;
  return presets[0] ?? null;
}
