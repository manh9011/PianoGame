import { clamp, lerp, smoothstep } from './mathUtils'
import type { Hand3dSide, HandChoreographyEvent } from './types'

export type MusicalDynamicMark = 'pp' | 'p' | 'mp' | 'mf' | 'f' | 'ff' | 'fff'

export interface DynamicPrepMotion {
  prepWindowBeats: number
  prepLiftCm: number
  prepPitchRad: number
  allowWindupRelease: boolean
  force: number
  mark: MusicalDynamicMark
}

export interface DynamicImpactMotion {
  attackSec: number
  wristDropY: number
  impactPitchRad: number
  hoverLiftCm: number
  reboundScale: number
  force: number
  mark: MusicalDynamicMark
}

export function computeEventVelocity(ev: HandChoreographyEvent | null): number {
  if (!ev || ev.notes.length === 0) return 0.55
  let hasExplicitVel = false
  let sum = 0
  let max = 0
  for (let i = 0; i < ev.notes.length; i++) {
    const v = ev.notes[i].vel
    if (typeof v === 'number' && Number.isFinite(v)) {
      hasExplicitVel = true
      const cv = clamp(v, 0.05, 1)
      sum += cv
      if (cv > max) max = cv
    }
  }
  if (hasExplicitVel) {
    const avg = sum / ev.notes.length
    return clamp(max * 0.65 + avg * 0.35, 0.08, 1)
  }
  const accent = typeof ev.accent === 'number' ? ev.accent : 0.9
  return clamp((accent - 0.32) / 1.32, 0.25, 0.95)
}

export function classifyDynamicMark(vel: number): MusicalDynamicMark {
  if (vel < 0.34) return 'pp'
  if (vel < 0.47) return 'p'
  if (vel < 0.59) return 'mp'
  if (vel < 0.70) return 'mf'
  if (vel < 0.81) return 'f'
  if (vel < 0.91) return 'ff'
  return 'fff'
}

export function computeDynamicForce(eventVel: number, phraseVel: number): number {
  const ev = clamp(eventVel, 0.08, 1)
  const ph = clamp(phraseVel, 0.08, 1)
  const baseVel = ev * 0.78 + ph * 0.22
  const surge = Math.max(0, ev - ph) * 0.35
  const eff = clamp(baseVel + surge, 0.08, 1.05)

  const lowMid = smoothstep((eff - 0.14) / 0.52)
  const climax = smoothstep((eff - 0.60) / 0.34)
  return clamp(0.15 + lowMid * 0.58 + climax * 0.82, 0.15, 1.55)
}

export function computeDynamicPrepMotion(params: {
  nextEvent: HandChoreographyEvent | null
  nextChordWeight: number
  phraseVel: number
  minDeltaNextBeats: number
  availableGapBeats?: number
  secPerBeat: number
  handSize: number
  userDynamics: number
  out?: DynamicPrepMotion
}): DynamicPrepMotion {
  const {
    nextEvent,
    nextChordWeight,
    phraseVel,
    minDeltaNextBeats,
    availableGapBeats,
    secPerBeat,
    handSize,
    userDynamics,
  } = params
  const result = params.out ?? {
    prepWindowBeats: 0,
    prepLiftCm: 0,
    prepPitchRad: 0,
    allowWindupRelease: false,
    force: 0.7,
    mark: 'mf',
  }

  if (!nextEvent) {
    result.prepWindowBeats = 0
    result.prepLiftCm = 0
    result.prepPitchRad = 0
    result.allowWindupRelease = false
    result.force = computeDynamicForce(phraseVel, phraseVel)
    result.mark = classifyDynamicMark(phraseVel)
    return result
  }

  const nextVel = computeEventVelocity(nextEvent)
  const force = computeDynamicForce(nextVel, phraseVel)
  const mark = classifyDynamicMark(nextVel)
  const safeSecPerBeat = Math.max(0.05, secPerBeat)
  const userDyn = clamp(userDynamics, 0.55, 1.5)

  const forceT = clamp((force - 0.15) / 1.35, 0, 1)
  const climaxSingleFactor = smoothstep((force - 0.80) / 0.58)
  const effectiveWeight = Math.max(
    nextChordWeight * lerp(0.08, 1.78, Math.pow(forceT, 1.9)),
    climaxSingleFactor * 1.02,
  )

  if (effectiveWeight <= 0.04) {
    result.prepWindowBeats = 0
    result.prepLiftCm = 0
    result.prepPitchRad = 0
    result.allowWindupRelease = false
    result.force = force
    result.mark = mark
    return result
  }

  const baseSec = 0.24 + effectiveWeight * 0.16 + climaxSingleFactor * 0.06
  const rawPrepWindowBeats = clamp(baseSec / safeSecPerBeat, 0.36, 1.25)
  const gapCapBeats = (typeof availableGapBeats === 'number' && availableGapBeats > 0.08)
    ? Math.max(0.16, availableGapBeats * 0.74)
    : rawPrepWindowBeats
  const prepWindowBeats = Math.min(rawPrepWindowBeats, gapCapBeats)

  let prepLiftCm = 0
  let prepPitchRad = 0
  if (minDeltaNextBeats < prepWindowBeats) {
    const prepPhase = clamp(1 - minDeltaNextBeats / Math.max(0.05, prepWindowBeats), 0, 1)
    const peak = 0.55
    const liftCurve = prepPhase < peak
      ? Math.sin((prepPhase / peak) * (Math.PI * 0.5))
      : Math.cos(((prepPhase - peak) / (1 - peak)) * (Math.PI * 0.5))

    const rawLift = effectiveWeight * 5.6 * handSize * userDyn * liftCurve
    prepLiftCm = Math.min(10.2 * handSize, rawLift)
    prepPitchRad = -Math.min(0.26, 0.165 * effectiveWeight * userDyn * liftCurve)
  }

  const allowWindupRelease = (nextChordWeight >= 0.50 && force >= 0.88) || force >= 1.12

  result.prepWindowBeats = prepWindowBeats
  result.prepLiftCm = prepLiftCm
  result.prepPitchRad = prepPitchRad
  result.allowWindupRelease = allowWindupRelease
  result.force = force
  result.mark = mark
  return result
}

export function computeDynamicImpactMotion(params: {
  ev: HandChoreographyEvent
  chordWeight: number
  phraseVel: number
  elapsedBeats: number
  contactDurBeats: number
  secPerBeat: number
  isStaccato: boolean
  userDynamics: number
  out?: DynamicImpactMotion
}): DynamicImpactMotion {
  const {
    ev,
    chordWeight,
    phraseVel,
    elapsedBeats,
    contactDurBeats,
    secPerBeat,
    isStaccato,
    userDynamics,
  } = params
  const result = params.out ?? {
    attackSec: 0.042,
    wristDropY: 0,
    impactPitchRad: 0,
    hoverLiftCm: 1.15,
    reboundScale: 1.0,
    force: 0.7,
    mark: 'mf',
  }

  const evVel = computeEventVelocity(ev)
  const force = computeDynamicForce(evVel, phraseVel)
  const mark = classifyDynamicMark(evVel)
  const userDyn = clamp(userDynamics, 0.55, 1.5)
  const dynGain = force * userDyn
  const safeSecPerBeat = Math.max(0.05, secPerBeat)

  const forceNorm = clamp((force - 0.16) / 1.32, 0, 1)
  const attackSec = lerp(0.068, 0.022, forceNorm)

  let wristDropY = 0
  let impactPitchRad = 0
  const elapsedSec = elapsedBeats * safeSecPerBeat
  if (chordWeight > 0 || force >= 0.85) {
    const impactWave = smoothstep(elapsedSec / Math.max(0.018, attackSec * 1.05))
      * Math.exp(-Math.max(0, elapsedSec - 0.036) * 4.4)
    const weightBase = chordWeight > 0 ? (1.15 + 1.05 * chordWeight) : 0.95
    wristDropY = Math.min(3.8, weightBase * dynGain * impactWave)
    impactPitchRad = Math.min(0.20, (chordWeight > 0 ? 0.105 * chordWeight : 0.068) * dynGain * impactWave)
  } else {
    const dropWave = Math.sin(clamp(elapsedBeats / Math.max(0.08, contactDurBeats), 0, 1) * Math.PI)
    wristDropY = (isStaccato ? 0.68 : 0.45) * dynGain * dropWave
    impactPitchRad = 0.026 * dynGain * dropWave
  }

  const hoverLiftCm = isStaccato
    ? lerp(1.25, 3.2, forceNorm) * userDyn
    : lerp(0.65, 2.15, forceNorm) * userDyn

  const reboundScale = lerp(0.45, 1.45, forceNorm) * userDyn

  result.attackSec = attackSec
  result.wristDropY = wristDropY
  result.impactPitchRad = impactPitchRad
  result.hoverLiftCm = hoverLiftCm
  result.reboundScale = reboundScale
  result.force = force
  result.mark = mark
  return result
}

export interface PhraseRestMotion {
  posX: number
  posZ: number
  liftYCm: number
  pitchRad: number
  rollRad: number
  floatAmount: number
  preEntryBlend: number
}

export interface InPhraseFeel {
  wristBreathYCm: number
  pitchDeltaRad: number
  rollDeltaRad: number
}

export interface PhraseRestParams {
  side: Hand3dSide
  beat: number
  secPerBeat: number
  handSize: number
  userDynamics: number
  restElapsedBeats: number | null
  minDeltaNextBeats: number
  isPedalEarlyRelease: boolean
  prevPosX: number | null
  prevPosZ: number | null
  nextPosX: number
  nextPosZ: number
  prevVel: number
  prevWasStaccato: boolean
  nextVel: number
  phraseVel: number
  isTrailingEnd: boolean
  out?: PhraseRestMotion
}

export interface InPhraseFeelParams {
  side: Hand3dSide
  beat: number
  elapsedBeats: number
  contactDurBeats: number
  secPerBeat: number
  handSize: number
  userDynamics: number
  phraseVel: number
  isStaccato: boolean
  isTrill: boolean
  melodicDeltaXCm: number
  out?: InPhraseFeel
}

function easeOutPower(t: number, power: number): number {
  const c = clamp(t, 0, 1)
  return 1 - Math.pow(1 - c, power)
}

function easeInPower(t: number, power: number): number {
  const c = clamp(t, 0, 1)
  return Math.pow(c, power)
}

export function computePhraseRestMotion(params: PhraseRestParams): PhraseRestMotion {
  const {
    side,
    beat,
    secPerBeat,
    handSize,
    userDynamics,
    restElapsedBeats,
    minDeltaNextBeats,
    isPedalEarlyRelease,
    prevPosX,
    prevPosZ,
    nextPosX,
    nextPosZ,
    prevVel,
    prevWasStaccato,
    nextVel,
    phraseVel,
    isTrailingEnd,
  } = params

  const out = params.out ?? {
    posX: nextPosX,
    posZ: nextPosZ,
    liftYCm: 0,
    pitchRad: 0,
    rollRad: 0,
    floatAmount: 0,
    preEntryBlend: 1,
  }

  const dirSign = side === 'right' ? 1 : -1
  const safeSecPerBeat = Math.max(0.05, secPerBeat)
  const hs = Math.max(0.6, handSize)
  const exprGain = clamp(0.80 + (userDynamics - 1.0) * 0.45, 0.62, 1.35)

  const hasPrev = restElapsedBeats !== null && Number.isFinite(restElapsedBeats) && restElapsedBeats >= 0
  const startX = (hasPrev && prevPosX !== null) ? prevPosX : nextPosX
  const startZ = (hasPrev && prevPosZ !== null) ? prevPosZ : nextPosZ
  const dx = nextPosX - startX
  const leapDistCm = Math.abs(dx)

  const elapsedSec = hasPrev ? Math.max(0, restElapsedBeats! * safeSecPerBeat) : 0
  const remainingSec = Number.isFinite(minDeltaNextBeats)
    ? Math.max(0, minDeltaNextBeats * safeSecPerBeat)
    : Infinity
  const totalGapSec = hasPrev
    ? (Number.isFinite(remainingSec) ? elapsedSec + remainingSec : Infinity)
    : remainingSec

  const handPhase = side === 'right' ? 0.0 : 0.62
  const breathPrimary = Math.sin(beat * Math.PI * 0.5 + handPhase)
  const breathSecondary = Math.sin(beat * Math.PI * 0.25 + handPhase * 1.4 + 0.8)
  const breathCos = Math.cos(beat * Math.PI * 0.5 + handPhase)
  const breathWave = breathPrimary * 0.74 + breathSecondary * 0.26

  if (!hasPrev) {
    const preWindowSec = 0.28
    const preT = Number.isFinite(remainingSec) ? clamp(1 - remainingSec / preWindowSec, 0, 1) : 0
    const preEntryBlend = easeInPower(preT, 2.1)
    const waitPresence = Number.isFinite(remainingSec)
      ? smoothstep((remainingSec - 0.22) / 0.55)
      : 1
    const floatAmount = waitPresence * (1 - preEntryBlend) * 0.84
    const feelScale = (0.72 + clamp(phraseVel, 0.2, 1) * 0.44) * exprGain

    const swayX = breathCos * 0.85 * hs * floatAmount * feelScale
    const swayZ = (1.65 + 0.52 * breathPrimary) * hs * floatAmount
    const liftY = (6.8 + 1.35 * breathWave * feelScale) * hs * floatAmount
    const pitch = (-0.28 - 0.050 * breathWave) * floatAmount * feelScale
    const roll = (dirSign * 0.08 + 0.072 * breathCos) * floatAmount * feelScale

    out.posX = nextPosX + swayX
    out.posZ = nextPosZ + swayZ
    out.liftYCm = Math.max(0, liftY)
    out.pitchRad = clamp(pitch, -0.44, 0.08)
    out.rollRad = clamp(roll, -0.24, 0.24)
    out.floatAmount = clamp(floatAmount, 0, 1)
    out.preEntryBlend = preEntryBlend
    return out
  }

  if (isTrailingEnd || !Number.isFinite(remainingSec)) {
    const endIntensity = (0.78 + clamp(prevVel, 0.2, 1) * 0.46) * exprGain
    const riseIn = easeOutPower(elapsedSec / 0.28, 2.6)
    const crestDecay = Math.exp(-Math.max(0, elapsedSec - 0.32) * 0.36)
    const lingerBreath = smoothstep((elapsedSec - 0.26) / 0.45)
    const settleFactor = lerp(0.76, 1.0, crestDecay)

    const driftT = easeOutPower((elapsedSec - 0.45) / 2.2, 2.0) * 0.24
    const swayX = breathCos * 0.85 * hs * lingerBreath
    const liftY = riseIn * (
      (6.4 + 3.2 * settleFactor) * endIntensity + 1.15 * breathWave * lingerBreath
    ) * hs
    const pitch = -riseIn * (
      (0.25 + 0.16 * settleFactor) * endIntensity + 0.048 * breathWave * lingerBreath
    )
    const roll = riseIn * (
      dirSign * (0.11 + 0.06 * crestDecay) * endIntensity + 0.068 * breathCos * lingerBreath
    )
    const pullbackZ = riseIn * (2.35 + 1.05 * crestDecay + 0.48 * breathPrimary * lingerBreath) * hs

    out.posX = lerp(startX, nextPosX, driftT) + swayX
    out.posZ = lerp(startZ, nextPosZ, driftT) + pullbackZ
    out.liftYCm = clamp(liftY, 0, 12.8 * hs)
    out.pitchRad = clamp(pitch, -0.44, 0.06)
    out.rollRad = clamp(roll, -0.24, 0.24)
    out.floatAmount = clamp(riseIn * (0.84 + 0.16 * crestDecay), 0, 1)
    out.preEntryBlend = 0
    return out
  }

  const leapBonusSec = clamp((leapDistCm - 5 * hs) / (24 * hs), 0, 1) * 0.22
  const effectiveGapSec = totalGapSec + leapBonusSec
  if (effectiveGapSec < 0.24 && !isPedalEarlyRelease) {
    out.posX = nextPosX
    out.posZ = nextPosZ
    out.liftYCm = 0
    out.pitchRad = 0
    out.rollRad = 0
    out.floatAmount = 0
    out.preEntryBlend = 1
    return out
  }

  const artistryPresence = smoothstep((effectiveGapSec - 0.22) / 0.32)
  const longRestFactor = smoothstep((totalGapSec - 0.48) / 0.52)
  const u = clamp(elapsedSec / Math.max(0.06, totalGapSec), 0, 1)

  const prevIntensity = clamp(prevVel * 0.65 + phraseVel * 0.35, 0.24, 1.0)
  const nextIntensity = clamp(nextVel * 0.65 + phraseVel * 0.35, 0.24, 1.0)
  const staccatoScale = prevWasStaccato ? 0.82 : 1.0
  const phraseScale = (0.76 + prevIntensity * 0.48) * exprGain * staccatoScale
  const leapNorm = clamp((leapDistCm - 4 * hs) / (26 * hs), 0, 1)

  let xProgress: number
  if (isPedalEarlyRelease && totalGapSec < 1.15) {
    xProgress = easeOutPower(u, 2.45)
  } else if (longRestFactor > 0.05) {
    const liftHeadStartSec = 0.06 * longRestFactor
    const sweepDurSec = clamp(0.28 + leapDistCm * 0.013, 0.28, 0.62)
    const maxSweepSec = Math.max(0.18, totalGapSec - 0.22)
    const effectiveSweepSec = Math.min(sweepDurSec, maxSweepSec)
    const longSweep = easeOutPower((elapsedSec - liftHeadStartSec) / effectiveSweepSec, 2.35)
    const medSweep = easeOutPower(u, 1.85)
    xProgress = lerp(medSweep, longSweep, longRestFactor)
  } else {
    xProgress = easeOutPower(u, 1.75)
  }

  const preWindowSec = clamp(totalGapSec * 0.24, 0.16, 0.29)
  const preT = clamp(1 - remainingSec / preWindowSec, 0, 1)
  const preEntryBlend = easeInPower(preT, 2.25)

  const riseSec = clamp(0.18 + leapNorm * 0.08, 0.16, 0.27)
  let releaseArc: number
  if (longRestFactor > 0.10) {
    const riseUp = easeOutPower(elapsedSec / riseSec, 2.7)
    const crestOvershoot = Math.exp(-Math.max(0, elapsedSec - riseSec) * 2.4)
    const poisedHeight = riseUp * lerp(0.86, 1.0, crestOvershoot) * (1 - preEntryBlend)
    const medPeakU = 0.34
    const medArc = u < medPeakU
      ? easeOutPower(u / medPeakU, 2.1)
      : (1 - easeInPower((u - medPeakU) / (1 - medPeakU), 2.0))
    releaseArc = lerp(Math.max(0, medArc), poisedHeight, longRestFactor)
  } else {
    const peakU = 0.35
    const arc = u < peakU
      ? easeOutPower(u / peakU, 2.2)
      : (1 - easeInPower((u - peakU) / (1 - peakU), 2.1))
    releaseArc = Math.max(0, arc)
  }

  const breathEnvelope = longRestFactor
    * smoothstep((elapsedSec - 0.18) / 0.28)
    * (1 - preEntryBlend)
  const breathAmp = (0.72 + 0.44 * prevIntensity) * exprGain

  const baseLiftCm = (5.2 + 4.4 * longRestFactor + 2.8 * leapNorm) * phraseScale
  const breathYCm = breathWave * 1.38 * breathAmp * breathEnvelope
  const liftYCm = clamp((baseLiftCm * releaseArc + breathYCm) * artistryPresence * hs, 0, 13.2 * hs)

  const medPitchCurve = (u < 0.30
    ? easeOutPower(u / 0.30, 2.2)
    : (1 - easeInPower((u - 0.30) / 0.70, 2.0))) * (1 - preEntryBlend * 0.85)
  const longPitchCurve = easeOutPower(elapsedSec / Math.max(0.14, riseSec * 0.85), 2.6)
    * lerp(0.82, 1.0, Math.exp(-Math.max(0, elapsedSec - riseSec * 0.9) * 2.1))
    * (1 - preEntryBlend)
  const pitchEnvelope = lerp(Math.max(0, medPitchCurve), longPitchCurve, longRestFactor)
  const baseSwanPitch = (0.24 + 0.175 * longRestFactor + 0.085 * leapNorm) * phraseScale
  const breathPitch = -0.055 * breathWave * breathAmp * breathEnvelope
  const preSoften = 1 - preEntryBlend * lerp(0.95, 0.82, nextIntensity)
  const pitchRad = clamp(
    (-baseSwanPitch * pitchEnvelope * preSoften + breathPitch) * artistryPresence,
    -0.44,
    0.08,
  )

  const pullbackZ = (1.55 + 1.95 * longRestFactor + 1.05 * leapNorm) * releaseArc * artistryPresence * hs
    + breathPrimary * 0.65 * breathEnvelope * hs

  const releaseFlourish = dirSign * (0.105 + 0.075 * longRestFactor) * phraseScale
    * easeOutPower(elapsedSec / Math.max(0.14, riseSec * 0.78), 2.4)
    * Math.exp(-Math.max(0, elapsedSec - riseSec * 0.8) * 2.2)
    * (1 - preEntryBlend)
  const travelDir = Math.abs(dx) > 1.0 ? Math.sign(dx) : 0
  const travelBank = -travelDir * leapNorm * 0.115 * Math.sin(clamp(xProgress, 0, 1) * Math.PI) * (1 - preEntryBlend * 0.8)
  const breathRoll = breathCos * 0.098 * breathAmp * breathEnvelope
  const rollRad = clamp((releaseFlourish + travelBank + breathRoll) * artistryPresence, -0.24, 0.24)

  const arrivedFactor = smoothstep((xProgress - 0.65) / 0.35)
  const swayX = breathCos * 0.92 * breathAmp * breathEnvelope * arrivedFactor * hs

  const floatAmount = clamp(
    artistryPresence * (releaseArc * (0.78 + 0.22 * longRestFactor) + breathEnvelope * 0.28) * (1 - preEntryBlend * 0.92),
    0,
    1,
  )

  out.posX = lerp(startX, nextPosX, xProgress) + swayX
  out.posZ = lerp(startZ, nextPosZ, xProgress) + pullbackZ
  out.liftYCm = liftYCm
  out.pitchRad = pitchRad
  out.rollRad = rollRad
  out.floatAmount = floatAmount
  out.preEntryBlend = preEntryBlend
  return out
}

export function computeInPhraseFeel(params: InPhraseFeelParams): InPhraseFeel {
  const {
    side,
    beat,
    elapsedBeats,
    contactDurBeats,
    secPerBeat,
    handSize,
    userDynamics,
    phraseVel,
    isStaccato,
    isTrill,
    melodicDeltaXCm,
  } = params

  const out = params.out ?? {
    wristBreathYCm: 0,
    pitchDeltaRad: 0,
    rollDeltaRad: 0,
  }

  if (isStaccato || isTrill || contactDurBeats < 0.55) {
    out.wristBreathYCm = 0
    out.pitchDeltaRad = 0
    out.rollDeltaRad = 0
    return out
  }

  const safeSecPerBeat = Math.max(0.05, secPerBeat)
  const contactSec = contactDurBeats * safeSecPerBeat
  const elapsedSec = Math.max(0, elapsedBeats * safeSecPerBeat)
  const hs = Math.max(0.6, handSize)
  const exprGain = clamp(0.80 + (userDynamics - 1.0) * 0.45, 0.62, 1.35)

  const sustainFactor = smoothstep((contactSec - 0.30) / 0.52)
  if (sustainFactor <= 0.001) {
    out.wristBreathYCm = 0
    out.pitchDeltaRad = 0
    out.rollDeltaRad = 0
    return out
  }

  const holdPhase = clamp((elapsedSec - 0.08) / Math.max(0.18, contactSec - 0.08), 0, 1)
  const breathArc = easeOutPower(Math.min(1, holdPhase * 1.45), 2.0) * Math.sin(holdPhase * Math.PI)
  const handPhase = side === 'right' ? 0.0 : 0.62
  const pulse = Math.sin(beat * Math.PI * 0.5 + handPhase)
  const velScale = (0.70 + clamp(phraseVel, 0.2, 1.0) * 0.46) * exprGain

  const wristBreathYCm = (0.95 * breathArc + 0.28 * pulse * breathArc) * sustainFactor * velScale * hs
  const pitchDeltaRad = -(0.062 * breathArc + 0.018 * pulse * breathArc) * sustainFactor * velScale

  const contourRoll = clamp(-melodicDeltaXCm / (20 * hs), -1, 1) * 0.072 * smoothstep((holdPhase - 0.20) / 0.55)
  const pulseRoll = Math.cos(beat * Math.PI * 0.5 + handPhase) * 0.034 * breathArc
  const rollDeltaRad = clamp((contourRoll + pulseRoll) * sustainFactor * velScale, -0.11, 0.11)

  out.wristBreathYCm = clamp(wristBreathYCm, 0, 1.45 * hs)
  out.pitchDeltaRad = clamp(pitchDeltaRad, -0.10, 0.04)
  out.rollDeltaRad = rollDeltaRad
  return out
}
