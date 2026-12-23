/**
 * Shared audio shaping configuration, parametric EQ math, and deterministic
 * stereo reverb impulse-response generator for Salamander & Custom SoundFont (SF2).
 */

export type EqBandType = 'peaking' | 'lowshelf' | 'highshelf' | 'lowpass' | 'highpass';
export type EqPresetName = 'natural' | 'bright' | 'warm' | 'custom';
export type ReverbRoomType = 'standard' | 'studio' | 'chamber' | 'stage' | 'cathedral';

export interface EqBand {
  id: string;
  type: EqBandType;
  /** Center/cutoff frequency in Hz (20..20000). */
  freq: number;
  /** Gain in dB (-12..+12), used by peaking, lowshelf, highshelf. */
  gain: number;
  /** Filter sharpness / Q (0.3..10.0). */
  q: number;
}

export interface VelocityPoint {
  /** Normalized input velocity [0..1]. */
  x: number;
  /** Normalized output velocity [0..1]. */
  y: number;
}

export interface SampleAudioConfig {
  // Audio section
  gainDb: number;            // -24..+12 dB
  pedalEnabled: boolean;     // true
  pedalNoise: number;        // 0..1
  softPedalStrength: number; // 0..2
  transpose: number;         // -12..+12 semitones
  releaseSec: number;        // 0.05..2.50 s
  detuneCents: number;       // -100..+100 cents
  velocityCurve: VelocityPoint[]; // 2..8 sorted control points in [0..1]
  velocityCompensation: number;   // 0..1

  // Equalizer section
  eqEnabled: boolean;
  eqPreset: EqPresetName;
  eqBands: EqBand[];         // 0..8 bands

  // Reverb section
  reverbEnabled: boolean;
  reverbRoomType: ReverbRoomType;
  reverbAmount: number;      // 0..1
  listeningPosition: number; // 0..100
  reverbLengthSec: number;   // 0.3..6.0 s
  roomSize: number;          // 0.1..1.0
  reverbPreDelayMs: number;  // 0..120 ms
  bassDecay: number;         // 0.5..2.5
  trebleDecay: number;       // 0.0..1.0
  reverbLowCutHz: number;    // 20..1000 Hz
  reverbHighCutHz: number;   // 1000..20000 Hz
  reverbSpread: number;      // 0..1
  earlyReflections: number;  // 0..1
}

export const EQ_BAND_TYPES: readonly EqBandType[] = ['peaking', 'lowshelf', 'highshelf', 'lowpass', 'highpass'];
export const REVERB_ROOM_TYPES: readonly ReverbRoomType[] = ['standard', 'studio', 'chamber', 'stage', 'cathedral'];

export const REVERB_ROOM_LABELS: Record<ReverbRoomType, string> = {
  standard: 'Standard',
  studio: 'Studio',
  chamber: 'Chamber',
  stage: 'Stage',
  cathedral: 'Cathedral',
};

export interface ReverbRoomPresetParams {
  listeningPosition: number;
  reverbLengthSec: number;
  roomSize: number;
  reverbPreDelayMs: number;
  bassDecay: number;
  trebleDecay: number;
  reverbLowCutHz: number;
  reverbHighCutHz: number;
  reverbSpread: number;
  earlyReflections: number;
}

export const REVERB_ROOM_PRESETS: Record<ReverbRoomType, ReverbRoomPresetParams> = {
  standard: {
    listeningPosition: 35,
    reverbLengthSec: 2.0,
    roomSize: 0.5,
    reverbPreDelayMs: 0,
    bassDecay: 1.0,
    trebleDecay: 0.0,
    reverbLowCutHz: 20,
    reverbHighCutHz: 20000,
    reverbSpread: 1.0,
    earlyReflections: 1.0,
  },
  studio: {
    listeningPosition: 18,
    reverbLengthSec: 0.85,
    roomSize: 0.25,
    reverbPreDelayMs: 4,
    bassDecay: 0.85,
    trebleDecay: 0.15,
    reverbLowCutHz: 60,
    reverbHighCutHz: 14500,
    reverbSpread: 0.72,
    earlyReflections: 0.82,
  },
  chamber: {
    listeningPosition: 28,
    reverbLengthSec: 1.45,
    roomSize: 0.42,
    reverbPreDelayMs: 10,
    bassDecay: 1.05,
    trebleDecay: 0.2,
    reverbLowCutHz: 40,
    reverbHighCutHz: 16500,
    reverbSpread: 0.86,
    earlyReflections: 1.0,
  },
  stage: {
    listeningPosition: 46,
    reverbLengthSec: 2.5,
    roomSize: 0.68,
    reverbPreDelayMs: 18,
    bassDecay: 1.15,
    trebleDecay: 0.35,
    reverbLowCutHz: 30,
    reverbHighCutHz: 18500,
    reverbSpread: 1.0,
    earlyReflections: 0.9,
  },
  cathedral: {
    listeningPosition: 64,
    reverbLengthSec: 4.5,
    roomSize: 0.94,
    reverbPreDelayMs: 32,
    bassDecay: 1.45,
    trebleDecay: 0.28,
    reverbLowCutHz: 45,
    reverbHighCutHz: 12000,
    reverbSpread: 1.0,
    earlyReflections: 0.75,
  },
};

export const EQ_PRESETS: Record<Exclude<EqPresetName, 'custom'>, readonly EqBand[]> = {
  natural: [],
  bright: [
    { id: 'bright_low', type: 'lowshelf', freq: 130, gain: -1.5, q: 0.7 },
    { id: 'bright_pres', type: 'peaking', freq: 3200, gain: 2.6, q: 1.1 },
    { id: 'bright_air', type: 'highshelf', freq: 9500, gain: 3.4, q: 0.7 },
  ],
  warm: [
    { id: 'warm_low', type: 'lowshelf', freq: 140, gain: 3.0, q: 0.7 },
    { id: 'warm_body', type: 'peaking', freq: 420, gain: 1.3, q: 1.0 },
    { id: 'warm_high', type: 'highshelf', freq: 6500, gain: -2.6, q: 0.7 },
  ],
};

export function cloneEqPreset(preset: Exclude<EqPresetName, 'custom'>): EqBand[] {
  return EQ_PRESETS[preset].map((b) => ({ ...b }));
}

export function createDefaultVelocityCurve(): VelocityPoint[] {
  return [
    { x: 0, y: 0 },
    { x: 0.25, y: 0.25 },
    { x: 0.5, y: 0.5 },
    { x: 0.75, y: 0.75 },
    { x: 1, y: 1 },
  ];
}

export function createDefaultSampleAudioConfig(): SampleAudioConfig {
  return {
    gainDb: 0.0,
    pedalEnabled: true,
    pedalNoise: 0.08,
    softPedalStrength: 1.0,
    transpose: 0,
    releaseSec: 0.45,
    detuneCents: 0,
    velocityCurve: createDefaultVelocityCurve(),
    velocityCompensation: 1.0,
    eqEnabled: true,
    eqPreset: 'natural',
    eqBands: [],
    reverbEnabled: true,
    reverbRoomType: 'standard',
    reverbAmount: 0.5,
    ...REVERB_ROOM_PRESETS.standard,
  };
}

export function cloneSampleAudioConfig(cfg: SampleAudioConfig): SampleAudioConfig {
  return {
    ...cfg,
    velocityCurve: cfg.velocityCurve.map((p) => ({ ...p })),
    eqBands: cfg.eqBands.map((b) => ({ ...b })),
  };
}

function clampNum(v: unknown, min: number, max: number, fallback: number, integer = false): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  const clamped = Math.max(min, Math.min(max, v));
  return integer ? Math.round(clamped) : clamped;
}

export function validateSampleAudioConfig(raw: unknown): SampleAudioConfig {
  const def = createDefaultSampleAudioConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return def;
  const x = raw as Record<string, unknown>;

  const eqPreset: EqPresetName =
    x.eqPreset === 'natural' || x.eqPreset === 'bright' || x.eqPreset === 'warm' || x.eqPreset === 'custom'
      ? x.eqPreset
      : def.eqPreset;

  const reverbRoomType: ReverbRoomType =
    typeof x.reverbRoomType === 'string' && (REVERB_ROOM_TYPES as readonly string[]).includes(x.reverbRoomType)
      ? (x.reverbRoomType as ReverbRoomType)
      : def.reverbRoomType;

  const eqBands: EqBand[] = [];
  if (Array.isArray(x.eqBands)) {
    for (let i = 0; i < Math.min(8, x.eqBands.length); i++) {
      const item = x.eqBands[i];
      if (!item || typeof item !== 'object') continue;
      const b = item as Record<string, unknown>;
      const type: EqBandType =
        typeof b.type === 'string' && (EQ_BAND_TYPES as readonly string[]).includes(b.type)
          ? (b.type as EqBandType)
          : 'peaking';
      const id = typeof b.id === 'string' && b.id.length > 0 && b.id.length <= 40 ? b.id : `b_${i}`;
      eqBands.push({
        id,
        type,
        freq: clampNum(b.freq, 20, 20000, 1000),
        gain: clampNum(b.gain, -12, 12, 0),
        q: clampNum(b.q, 0.3, 10, 1.0),
      });
    }
  }

  const velocityCurve: VelocityPoint[] = [];
  if (Array.isArray(x.velocityCurve) && x.velocityCurve.length >= 2) {
    for (let i = 0; i < Math.min(8, x.velocityCurve.length); i++) {
      const item = x.velocityCurve[i];
      if (!item || typeof item !== 'object') continue;
      const p = item as Record<string, unknown>;
      const px = clampNum(p.x, 0, 1, -1);
      const py = clampNum(p.y, 0, 1, -1);
      if (px >= 0 && py >= 0) velocityCurve.push({ x: px, y: py });
    }
  }
  const normalizedCurve = velocityCurve.length >= 2
    ? normalizeVelocityPoints(velocityCurve)
    : createDefaultVelocityCurve();

  return {
    gainDb: clampNum(x.gainDb, -24, 12, def.gainDb),
    pedalEnabled: typeof x.pedalEnabled === 'boolean' ? x.pedalEnabled : def.pedalEnabled,
    pedalNoise: clampNum(x.pedalNoise, 0, 1, def.pedalNoise),
    softPedalStrength: clampNum(x.softPedalStrength, 0, 2, def.softPedalStrength),
    transpose: clampNum(x.transpose, -12, 12, def.transpose, true),
    releaseSec: clampNum(x.releaseSec, 0.05, 2.5, def.releaseSec),
    detuneCents: clampNum(x.detuneCents, -100, 100, def.detuneCents, true),
    velocityCurve: normalizedCurve,
    velocityCompensation: clampNum(x.velocityCompensation, 0, 1, def.velocityCompensation),
    eqEnabled: typeof x.eqEnabled === 'boolean' ? x.eqEnabled : def.eqEnabled,
    eqPreset,
    eqBands,
    reverbEnabled: typeof x.reverbEnabled === 'boolean' ? x.reverbEnabled : def.reverbEnabled,
    reverbRoomType,
    reverbAmount: clampNum(x.reverbAmount, 0, 1, def.reverbAmount),
    listeningPosition: clampNum(x.listeningPosition, 0, 100, def.listeningPosition, true),
    reverbLengthSec: clampNum(x.reverbLengthSec, 0.3, 6.0, def.reverbLengthSec),
    roomSize: clampNum(x.roomSize, 0.1, 1.0, def.roomSize),
    reverbPreDelayMs: clampNum(x.reverbPreDelayMs, 0, 120, def.reverbPreDelayMs, true),
    bassDecay: clampNum(x.bassDecay, 0.5, 2.5, def.bassDecay),
    trebleDecay: clampNum(x.trebleDecay, 0.0, 1.0, def.trebleDecay),
    reverbLowCutHz: clampNum(x.reverbLowCutHz, 20, 1000, def.reverbLowCutHz, true),
    reverbHighCutHz: clampNum(x.reverbHighCutHz, 1000, 20000, def.reverbHighCutHz, true),
    reverbSpread: clampNum(x.reverbSpread, 0, 1, def.reverbSpread),
    earlyReflections: clampNum(x.earlyReflections, 0, 1, def.earlyReflections),
  };
}

export function normalizeVelocityPoints(points: readonly VelocityPoint[]): VelocityPoint[] {
  const sorted = points
    .map((p) => ({
      x: Math.max(0, Math.min(1, p.x)),
      y: Math.max(0, Math.min(1, p.y)),
    }))
    .sort((a, b) => a.x - b.x);
  if (sorted.length < 2) return createDefaultVelocityCurve();
  sorted[0].x = 0;
  sorted[sorted.length - 1].x = 1;
  // Ensure strictly increasing x for interior points
  for (let i = 1; i < sorted.length - 1; i++) {
    const minX = sorted[i - 1].x + 0.02;
    const maxX = 1 - (sorted.length - 1 - i) * 0.02;
    sorted[i].x = Math.max(minX, Math.min(maxX, sorted[i].x));
  }
  return sorted;
}

/**
 * Evaluates the velocity curve using Fritsch-Carlson monotonic cubic Hermite
 * interpolation so transitions are smooth and never overshoot [0, 1].
 */
export function evaluateVelocityCurve(points: readonly VelocityPoint[], xIn: number): number {
  const x = Math.max(0, Math.min(1, xIn));
  if (points.length < 2) return x;
  const n = points.length;
  if (x <= points[0].x) return Math.max(0, Math.min(1, points[0].y));
  if (x >= points[n - 1].x) return Math.max(0, Math.min(1, points[n - 1].y));

  // Compute segment slopes
  const dx: number[] = new Array(n - 1);
  const delta: number[] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    dx[i] = Math.max(1e-5, points[i + 1].x - points[i].x);
    delta[i] = (points[i + 1].y - points[i].y) / dx[i];
  }

  // Tangents
  const m: number[] = new Array(n);
  m[0] = delta[0];
  m[n - 1] = delta[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (delta[i - 1] * delta[i] <= 0) {
      m[i] = 0;
    } else {
      m[i] = (delta[i - 1] + delta[i]) * 0.5;
    }
  }

  // Fritsch-Carlson monotonicity limiter
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(delta[i]) < 1e-6) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const a = m[i] / delta[i];
      const b = m[i + 1] / delta[i];
      const h = Math.hypot(a, b);
      if (h > 3) {
        const t = 3 / h;
        m[i] = t * a * delta[i];
        m[i + 1] = t * b * delta[i];
      }
    }
  }

  // Locate segment
  let seg = 0;
  for (let i = 0; i < n - 1; i++) {
    if (x >= points[i].x && x <= points[i + 1].x) {
      seg = i;
      break;
    }
  }

  const h = dx[seg];
  const t = (x - points[seg].x) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;

  const y = h00 * points[seg].y + h10 * h * m[seg] + h01 * points[seg + 1].y + h11 * h * m[seg + 1];
  return Math.max(0, Math.min(1, y));
}

/** Applies custom velocity curve and velocity compensation (0..1) to normalized note velocity. */
export function shapeSampleVelocity(rawVel: number, cfg: Pick<SampleAudioConfig, 'velocityCurve' | 'velocityCompensation'>): number {
  const clamped = Math.max(0.01, Math.min(1, rawVel));
  const curved = Math.max(0.02, Math.min(1, evaluateVelocityCurve(cfg.velocityCurve, clamped)));
  const comp = Math.max(0, Math.min(1, cfg.velocityCompensation));
  return Math.max(0.04, Math.min(1, Math.pow(curved, comp)));
}

/** Fingerprint of parameters that require regenerating the reverb impulse response buffer. */
export function getReverbIRSignature(cfg: SampleAudioConfig): string {
  return [
    cfg.reverbRoomType,
    cfg.reverbLengthSec.toFixed(2),
    cfg.roomSize.toFixed(2),
    Math.round(cfg.reverbPreDelayMs),
    cfg.bassDecay.toFixed(2),
    cfg.trebleDecay.toFixed(2),
    cfg.reverbSpread.toFixed(2),
    cfg.earlyReflections.toFixed(2),
  ].join('|');
}

/** Computes dry and wet bus gain multipliers from reverb settings & listening position. */
export function computeReverbBusGains(cfg: SampleAudioConfig): { dryGain: number; wetGain: number } {
  const pos = Math.max(0, Math.min(1, cfg.listeningPosition / 100));
  if (!cfg.reverbEnabled || cfg.reverbAmount <= 0.001) {
    return { dryGain: 0.94, wetGain: 0 };
  }
  // Closer position (0) = drier, more direct piano; farther (100) = softer direct, richer hall wash
  const dryGain = 0.96 - pos * 0.24 * Math.min(1, cfg.reverbAmount * 1.25);
  const wetGain = cfg.reverbAmount * (0.42 + pos * 0.65);
  return { dryGain, wetGain };
}

/** Maps a linear Q factor (0.3..10) to Web Audio BiquadFilterNode.Q (dB for lowpass/highpass, linear for peaking). */
export function toWebAudioBiquadQ(type: EqBandType, q: number): number {
  const clamped = Math.max(0.3, Math.min(10, q));
  if (type === 'lowpass' || type === 'highpass') {
    return Math.max(-10, Math.min(18, 20 * Math.log10(clamped)));
  }
  return clamped;
}

/**
 * Computes the combined EQ magnitude response (in dB) at `freqHz` using RBJ biquad
 * transfer functions matching Web Audio's BiquadFilterNode.
 */
export function evaluateEqResponseDb(
  bands: readonly EqBand[],
  freqHz: number,
  sampleRate = 48000,
): number {
  if (bands.length === 0) return 0;
  const fEval = Math.max(10, Math.min(sampleRate * 0.495, freqHz));
  const phi = (2 * Math.PI * fEval) / sampleRate;
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);
  const cos2P = Math.cos(2 * phi);
  const sin2P = Math.sin(2 * phi);

  let totalDb = 0;
  for (const band of bands) {
    const f0 = Math.max(20, Math.min(sampleRate * 0.49, band.freq));
    const w0 = (2 * Math.PI * f0) / sampleRate;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const q = Math.max(0.3, Math.min(10, band.q));
    const A = Math.pow(10, band.gain / 40);

    let b0 = 1;
    let b1 = 0;
    let b2 = 0;
    let a0 = 1;
    let a1 = 0;
    let a2 = 0;

    if (band.type === 'peaking') {
      const alpha = sinW0 / (2 * q);
      b0 = 1 + alpha * A;
      b1 = -2 * cosW0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosW0;
      a2 = 1 - alpha / A;
    } else if (band.type === 'lowshelf') {
      const beta = Math.SQRT2 * Math.sqrt(A) * sinW0;
      b0 = A * ((A + 1) - (A - 1) * cosW0 + beta);
      b1 = 2 * A * ((A - 1) - (A + 1) * cosW0);
      b2 = A * ((A + 1) - (A - 1) * cosW0 - beta);
      a0 = (A + 1) + (A - 1) * cosW0 + beta;
      a1 = -2 * ((A - 1) + (A + 1) * cosW0);
      a2 = (A + 1) + (A - 1) * cosW0 - beta;
    } else if (band.type === 'highshelf') {
      const beta = Math.SQRT2 * Math.sqrt(A) * sinW0;
      b0 = A * ((A + 1) + (A - 1) * cosW0 + beta);
      b1 = -2 * A * ((A - 1) + (A + 1) * cosW0);
      b2 = A * ((A + 1) + (A - 1) * cosW0 - beta);
      a0 = (A + 1) - (A - 1) * cosW0 + beta;
      a1 = 2 * ((A - 1) - (A + 1) * cosW0);
      a2 = (A + 1) - (A - 1) * cosW0 - beta;
    } else if (band.type === 'lowpass') {
      const alpha = sinW0 / (2 * q);
      b0 = (1 - cosW0) / 2;
      b1 = 1 - cosW0;
      b2 = (1 - cosW0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
    } else if (band.type === 'highpass') {
      const alpha = sinW0 / (2 * q);
      b0 = (1 + cosW0) / 2;
      b1 = -(1 + cosW0);
      b2 = (1 + cosW0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
    }

    const numRe = b0 + b1 * cosP + b2 * cos2P;
    const numIm = -b1 * sinP - b2 * sin2P;
    const denRe = a0 + a1 * cosP + a2 * cos2P;
    const denIm = -a1 * sinP - a2 * sin2P;
    const magSq = (numRe * numRe + numIm * numIm) / Math.max(1e-18, denRe * denRe + denIm * denIm);
    totalDb += 10 * Math.log10(Math.max(1e-12, magSq));
  }
  return totalDb;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ROOM_SEEDS: Record<ReverbRoomType, number> = {
  standard: 0x1a2b3c4d,
  studio: 0x2f3e4d5c,
  chamber: 0x3b4c5d6e,
  stage: 0x4c5d6e7f,
  cathedral: 0x5d6e7f81,
};

/**
 * Generates a deterministic stereo room impulse response into `left` and `right`
 * Float32Arrays incorporating room type, length, size, pre-delay, bass/treble
 * decay, stereo spread, and early reflections.
 */
export function fillRoomImpulseResponse(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  cfg: SampleAudioConfig,
): void {
  const len = Math.min(left.length, right.length);
  left.fill(0);
  right.fill(0);
  if (len <= 0) return;

  const preDelaySamples = Math.min(
    Math.max(0, len - 16),
    Math.round((cfg.reverbPreDelayMs / 1000) * sampleRate),
  );
  const tailLen = Math.max(1, len - preDelaySamples);
  const lengthSec = Math.max(0.25, tailLen / sampleRate);

  // 1. Diffused, wall-damped early reflections (prevents discrete slapback echoes on sharp plucks like Music Box)
  const earlyAmp = Math.max(0, Math.min(1.5, cfg.earlyReflections));
  if (earlyAmp > 0.001) {
    const sizeScale = 0.55 + cfg.roomSize * 0.75; // keeps primary reflections within natural Haas fusion zone
    const baseTapsL = [6.2, 10.8, 15.4, 20.6, 26.1, 31.8, 37.5, 43.2];
    const baseTapsR = [7.4, 12.1, 17.2, 22.3, 28.0, 33.9, 39.8, 45.6];
    const spread = Math.max(0, Math.min(1, cfg.reverbSpread));
    const erRand = mulberry32(ROOM_SEEDS[cfg.reverbRoomType] ^ 0x55aa);
    // Warm wall absorption filter (~4.2 kHz) applied over short diffused 3ms micro-bursts per reflection
    const burstLen = Math.max(8, Math.floor(sampleRate * 0.0032));
    const wallAlpha = 1 - Math.exp((-2 * Math.PI * 4200) / sampleRate);

    for (let i = 0; i < baseTapsL.length; i++) {
      const msL = baseTapsL[i] * sizeScale;
      const msR = (baseTapsL[i] * (1 - spread) + baseTapsR[i] * spread) * sizeScale;
      const idxL = preDelaySamples + Math.floor((msL / 1000) * sampleRate);
      const idxR = preDelaySamples + Math.floor((msR / 1000) * sampleRate);
      const baseGain = earlyAmp * 0.055 * Math.pow(0.82, i) * (i % 2 === 0 ? 1 : -1);

      let lpL = 0;
      let lpR = 0;
      for (let k = 0; k < burstLen; k++) {
        const win = Math.sin((Math.PI * (k + 0.5)) / burstLen);
        const rawL = (erRand() * 2 - 1) * win;
        const rawR = (erRand() * 2 - 1) * win;
        lpL += (rawL - lpL) * wallAlpha;
        lpR += (rawR - lpR) * wallAlpha;
        if (idxL + k < len) left[idxL + k] += lpL * baseGain;
        if (idxR + k < len) right[idxR + k] += lpR * -baseGain * (0.85 + 0.15 * spread);
      }
    }
  }

  // 2. Late diffuse stereo tail with independent bass & treble decay shaping
  const randL = mulberry32(ROOM_SEEDS[cfg.reverbRoomType] ^ 0x1111);
  const randR = mulberry32(ROOM_SEEDS[cfg.reverbRoomType] ^ 0x9999);
  const spread = Math.max(0, Math.min(1, cfg.reverbSpread));
  const midMix = Math.cos(spread * Math.PI * 0.5);
  const sideMix = Math.sin(spread * Math.PI * 0.5);

  // Split low (< 320 Hz) vs mid-high band so bassDecay & trebleDecay work independently
  const xoverAlpha = 1 - Math.exp((-2 * Math.PI * 320) / sampleRate);
  const baseDecayRate = 6.9 / lengthSec; // ~ -60 dB at reverbLengthSec
  const lowDecayRate = baseDecayRate / Math.max(0.4, cfg.bassDecay);
  // Higher trebleDecay (0..1) = brighter/longer high-frequency tail
  const hfBright = Math.max(0, Math.min(1, cfg.trebleDecay));
  const hfStartAlpha = 0.28 + hfBright * 0.58;
  const hfFadeRate = 1.9 - hfBright * 1.45;
  const attackFadeSamples = Math.max(1, Math.round((0.012 + cfg.roomSize * 0.032) * sampleRate));

  let lpLowL = 0;
  let lpLowR = 0;
  let lpHiL = 0;
  let lpHiR = 0;

  for (let i = 0; i < tailLen; i++) {
    const t = i / sampleRate;
    const attack = i < attackFadeSamples ? i / attackFadeSamples : 1;
    const nL = randL() * 2 - 1;
    const nR = randR() * 2 - 1;
    // Blend correlated mono + decorrelated stereo according to spread
    const inL = nL * (midMix + sideMix * 0.72) + nR * (midMix * 0.35);
    const inR = nR * sideMix + nL * (midMix + (1 - sideMix) * 0.72);

    // 1-pole crossover into low & high bands
    lpLowL += (inL - lpLowL) * xoverAlpha;
    lpLowR += (inR - lpLowR) * xoverAlpha;
    const hiInL = inL - lpLowL;
    const hiInR = inR - lpLowR;

    const dampAlpha = Math.min(0.98, 0.08 + hfStartAlpha * Math.exp(-t * hfFadeRate));
    lpHiL += (hiInL - lpHiL) * dampAlpha;
    lpHiR += (hiInR - lpHiR) * dampAlpha;

    const envLow = attack * Math.exp(-t * lowDecayRate);
    const envHi = attack * Math.exp(-t * baseDecayRate * (1.28 - hfBright * 0.42));
    const tailScale = 0.34;
    const outIdx = preDelaySamples + i;
    left[outIdx] += (lpLowL * envLow + lpHiL * envHi) * tailScale;
    right[outIdx] += (lpLowR * envLow + lpHiR * envHi) * tailScale;
  }
}
