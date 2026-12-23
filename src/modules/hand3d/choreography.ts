import * as THREE from 'three'
import { clamp, lerp, smoothstep } from './mathUtils'
import { computeNaturalStrikeXZ, FINGERTIP_PAD_RADIUS, THUMB_PAD_RADIUS, type Hand3dKey } from './pianoLayout3d'
import { getAnatomicalFingerYawLimits } from './kinematics'
import {
  computeDynamicImpactMotion,
  computeDynamicPrepMotion,
  computeEventVelocity,
  computeInPhraseFeel,
  computePhraseRestMotion,
  type DynamicImpactMotion,
  type DynamicPrepMotion,
  type InPhraseFeel,
  type PhraseRestMotion,
} from './expression'
import type { Hand3dSide, HandChoreographyEvent, HandChoreographyNoteItem, HandPedalEvent } from './types'

export interface ChoreographyFingerRig {
  restX: number
  idealReachZ: number
  mcpPos?: { x: number; y: number; z: number }
  l1?: number
  l2?: number
  l3?: number
  restYaw?: number
  lateralTipOffset?: number
}

export interface ChoreographyFingerState {
  targetMidi: number | null
  pressDepth: number
  hoverLift: number
  active: boolean
}

export interface ChoreographyHand {
  fingerStates: ChoreographyFingerState[]
  fingerRigs: ChoreographyFingerRig[]
  thumbTuckTargetWorld: THREE.Vector3 | null
  wristRot: THREE.Euler
  wristPos: THREE.Vector3
  wristTargetPos: THREE.Vector3
  wristTargetRot: THREE.Euler
  isResting: boolean
  thumbTuckTarget: number
  phraseFloat: number
  preEntryBlend: number
}

export interface ChoreographyRuntimeState {
  handSize: number
  dynamics: number
  showBothHands: boolean
  pedalSustain: number
  pedalEarlyRelease: boolean
  restFingerCurl: number
}

export interface HandChoreographyContext {
  state: ChoreographyRuntimeState
  keysMap: ReadonlyMap<number, Hand3dKey>
  c4Key: Hand3dKey | undefined
  accumulateTargetPress(key: Hand3dKey, value: number): void
  pedalYield?(event: HandChoreographyEvent): PedalYield | undefined
}

export interface PedalYield {
  midi: number
  down: number | null
  release: number
  up: number
}

interface HandEventPartition {
  left: HandChoreographyEvent[]
  right: HandChoreographyEvent[]
  leftMaxDur: number
  rightMaxDur: number
}

function lowerBoundEventTime(events: readonly HandChoreographyEvent[], targetBeat: number): number {
  let lo = 0
  let hi = events.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (events[mid].t < targetBeat) lo = mid + 1
    else hi = mid
  }
  return lo
}

function upperBoundEventTime(events: readonly HandChoreographyEvent[], targetBeat: number): number {
  let lo = 0
  let hi = events.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (events[mid].t <= targetBeat) lo = mid + 1
    else hi = mid
  }
  return lo
}

function partitionHandEvents(events: readonly HandChoreographyEvent[]): HandEventPartition {
  const left: HandChoreographyEvent[] = []
  const right: HandChoreographyEvent[] = []
  let leftMaxDur = 0
  let rightMaxDur = 0
  let leftSorted = true
  let rightSorted = true
  for (const event of events) {
    if (event.hand === 'left') {
      if (left.length > 0 && event.t < left[left.length - 1].t) leftSorted = false
      if (event.d > leftMaxDur) leftMaxDur = event.d
      left.push(event)
    } else {
      if (right.length > 0 && event.t < right[right.length - 1].t) rightSorted = false
      if (event.d > rightMaxDur) rightMaxDur = event.d
      right.push(event)
    }
  }
  if (!leftSorted) left.sort((a, b) => a.t - b.t)
  if (!rightSorted) right.sort((a, b) => a.t - b.t)
  return { left, right, leftMaxDur, rightMaxDur }
}

type ActiveChoreographyEvent = {
  ev: HandChoreographyEvent
  elapsed: number
  contactDur: number
  isStaccato: boolean
}

type ActiveNoteTarget = {
  x: number
  y: number
  z: number
  fIdx: number
  isBlack: boolean
  key: Hand3dKey
  pressAmt: number
}

type ChoreographyScratch = {
  activeEvents: ActiveChoreographyEvent[]
  activeEventCount: number
  activeNoteTargets: ActiveNoteTarget[]
  activeNoteTargetCount: number
  lastReleaseBeat: number | null
  lastReleasedEvent: HandChoreographyEvent | null
  lastReleaseX: number | null
  lastReleaseZ: number | null
  lastReleaseWasPedal: boolean
  lastBeat: number
}

const DEFAULT_FINGER_LEN = [8.50, 8.50, 9.06, 8.51, 6.99] as const
const DEFAULT_IDEAL_REACH_Z = [9.09, 14.23, 14.85, 13.66, 11.51] as const
const DEFAULT_MCP_RIGHT_X = [-2.6218, -2.2149, 0.0, 2.0312, 3.9282] as const
const DEFAULT_MCP_Y = [-2.2168, -0.7691, 0.0, -0.2039, -0.7691] as const
const DEFAULT_MCP_Z = [-3.8709, -9.327, -9.5941, -8.8408, -7.6979] as const
const DEFAULT_REST_YAW_RIGHT = [0.505, 0.057, 0.120, 0.248, 0.243] as const
const COMFORT_FWD_REACH = [5.10, 4.75, 5.15, 4.75, 3.90] as const

export function computePedalReleaseDuration(params: {
  noteDurBeats: number
  secPerBeat: number
  pedalSustain: number
  leapDistCm: number
  handSize: number
  isStaccato: boolean
}): number {
  const { noteDurBeats, secPerBeat, pedalSustain, leapDistCm, handSize, isStaccato } = params
  if (isStaccato) return Math.min(noteDurBeats, Math.max(0.08, noteDurBeats * 0.42))
  const defaultContact = Math.min(noteDurBeats, Math.max(0.08, noteDurBeats * 0.94))
  if (pedalSustain < 0.35 || leapDistCm <= 3.5 * handSize || noteDurBeats <= 0.22) {
    return defaultContact
  }
  const safeSecPerBeat = Math.max(0.05, secPerBeat)
  const minStrikeBeats = Math.min(noteDurBeats * 0.48, Math.max(0.14, 0.11 / safeSecPerBeat))
  const travelSec = clamp(0.15 + leapDistCm * 0.011, 0.16, 0.62)
  const travelBeats = travelSec / safeSecPerBeat
  return clamp(noteDurBeats - travelBeats, minStrikeBeats, defaultContact)
}

export function planPedalYields(
  events: readonly HandChoreographyEvent[],
  keys: ReadonlyMap<number, Hand3dKey>,
  handSize: number,
  secPerBeat: number,
  pedalEvents: readonly HandPedalEvent[] = [],
  pedalBeatOffset = 0,
): Map<HandChoreographyEvent, PedalYield> {
  const ordered = [...events].sort((a, b) => a.t - b.t)
  const plan = new Map<HandChoreographyEvent, PedalYield>()
  const beatsPerSec = 1 / Math.max(0.05, secPerBeat)
  const sustain = pedalEvents.filter(pedal => pedal.cc === 64)
  function sustainCovers(release: number, up: number): boolean {
    const start = release + pedalBeatOffset
    let held = false
    for (const pedal of sustain) {
      if (pedal.beat >= up + pedalBeatOffset) break
      if (pedal.beat <= start) held = pedal.val >= 0.5
      else if (pedal.val < 0.5) return false
    }
    return held
  }
  let pedalUp = -Infinity
  let maxEventDur = 0
  for (const ev of ordered) {
    if (ev.d > maxEventDur) maxEventDur = ev.d
  }

  for (let hi = 0; hi < ordered.length; hi++) {
    const held = ordered[hi]
    if (held.staccato || held.trill || held.notes.length !== 1) continue
    const note = held.notes[0]
    const key = keys.get(note.midi)
    if (!key) continue
    const up = held.t + (note.dBeats ?? held.d)
    const naturalRelease = held.t + (up - held.t) * 0.94
    const firstCapture = Math.max(held.t + 0.12 * beatsPerSec, pedalUp)
    if (firstCapture >= naturalRelease) continue

    let intruder: HandChoreographyEvent | undefined
    const searchStart = upperBoundEventTime(ordered, firstCapture)
    for (let j = searchStart; j < ordered.length; j++) {
      const ev = ordered[j]
      if (ev.t >= naturalRelease) break
      if (ev.hand === held.hand) continue
      if (ev.notes.some(n => {
        const other = keys.get(n.midi)
        return other !== undefined && Math.abs(other.x - key.x) <= 2.6 * handSize
      })) {
        intruder = ev
        break
      }
    }
    if (!intruder) continue
    const release = intruder.t - 0.12 * beatsPerSec
    if (release < firstCapture) continue

    let conflict = false
    const conflictStart = lowerBoundEventTime(ordered, held.t)
    for (let j = conflictStart; j < ordered.length; j++) {
      const ev = ordered[j]
      if (ev.t > release) break
      if (ev === held) continue
      if (ev.notes.some(n => n.midi === note.midi || (ev.hand === held.hand && n.finger === note.finger))) {
        conflict = true
        break
      }
    }
    if (conflict) continue

    if (sustainCovers(release, up)) {
      plan.set(held, { midi: note.midi, down: null, release, up })
      pedalUp = up
      continue
    }
    const latestCapture = release - 0.05 * beatsPerSec
    let down = firstCapture
    const overlapStart = lowerBoundEventTime(ordered, Math.max(0, firstCapture - maxEventDur - 0.5))
    for (let j = overlapStart; j < ordered.length; j++) {
      const ev = ordered[j]
      if (ev.t > down || down > latestCapture) break
      if (ev === held) continue
      for (const n of ev.notes) {
        const end = ev.t + (n.dBeats ?? ev.d)
        if (end >= down) down = end + 0.001 * beatsPerSec
      }
    }
    if (down > latestCapture) continue
    plan.set(held, { midi: note.midi, down, release, up })
    pedalUp = up
  }
  return plan
}

export interface HandChoreographer {
  evaluate(
    handObj: ChoreographyHand,
    side: Hand3dSide,
    events: readonly HandChoreographyEvent[],
    beat: number,
    secPerBeat: number,
    waitGuideNotes?: readonly HandChoreographyNoteItem[] | null,
  ): void
  reset(handObj: ChoreographyHand): void
}

export function createHandChoreographer(ctx: HandChoreographyContext): HandChoreographer {
  const handEventsCache = new WeakMap<readonly HandChoreographyEvent[], HandEventPartition>()
  const choreographyScratch = new WeakMap<ChoreographyHand, ChoreographyScratch>()
  const strikeXZOut = { x: 0, z: 0 }
  const mcpWorldOut = { x: 0, y: 0, z: 0 }
  const prepMotionOut: DynamicPrepMotion = {
    prepWindowBeats: 0,
    prepLiftCm: 0,
    prepPitchRad: 0,
    allowWindupRelease: false,
    force: 0.7,
    mark: 'mf',
  }
  const impactMotionOut: DynamicImpactMotion = {
    attackSec: 0.042,
    wristDropY: 0,
    impactPitchRad: 0,
    hoverLiftCm: 1.15,
    reboundScale: 1.0,
    force: 0.7,
    mark: 'mf',
  }
  const phraseRestOut: PhraseRestMotion = {
    posX: 0,
    posZ: 17.5,
    liftYCm: 0,
    pitchRad: 0,
    rollRad: 0,
    floatAmount: 0,
    preEntryBlend: 1,
  }
  const inPhraseFeelOut: InPhraseFeel = {
    wristBreathYCm: 0,
    pitchDeltaRad: 0,
    rollDeltaRad: 0,
  }
  const prevAnchorOut = { x: 0, y: 4.0, z: 16.5, valid: false }
  const nextAnchorOut = { x: 0, y: 4.0, z: 16.5, valid: false }
  const invLocalOut = { x: 0, y: 0, z: 0 }
  const wristSolveOut = { wx: 0, wy: 0, wz: 0 }
  const targetKx = new Array<number>(5)
  const targetKy = new Array<number>(5)
  const targetKz = new Array<number>(5)
  const targetLen = new Array<number>(5)
  const targetRestYaw = new Array<number>(5)
  const targetLatOff = new Array<number>(5)

  function getChoreographyScratch(handObj: ChoreographyHand): ChoreographyScratch {
    let scratch = choreographyScratch.get(handObj)
    if (!scratch) {
      scratch = {
        activeEvents: [],
        activeEventCount: 0,
        activeNoteTargets: [],
        activeNoteTargetCount: 0,
        lastReleaseBeat: null,
        lastReleasedEvent: null,
        lastReleaseX: null,
        lastReleaseZ: null,
        lastReleaseWasPedal: false,
        lastBeat: -Infinity,
      }
      choreographyScratch.set(handObj, scratch)
    }
    scratch.activeEventCount = 0
    scratch.activeNoteTargetCount = 0
    return scratch
  }

  function getHandPartition(events: readonly HandChoreographyEvent[]): HandEventPartition {
    let partition = handEventsCache.get(events)
    if (!partition) {
      partition = partitionHandEvents(events)
      handEventsCache.set(events, partition)
    }
    return partition
  }

  function resolveFingerMetrics(
    rig: ChoreographyFingerRig, fIdx: number, dirSign: number, handSize: number,
  ): { mx: number; my: number; mz: number; worldLen: number; restYaw: number } {
    const scaleHint = Math.max(0.45, rig.idealReachZ / DEFAULT_IDEAL_REACH_Z[fIdx])
    const hasBones = rig.mcpPos != null && rig.l1 != null && rig.l2 != null && rig.l3 != null
    const mx = (hasBones ? rig.mcpPos!.x : DEFAULT_MCP_RIGHT_X[fIdx] * dirSign * scaleHint) * handSize
    const my = (hasBones ? rig.mcpPos!.y : DEFAULT_MCP_Y[fIdx] * scaleHint) * handSize
    const mz = (hasBones ? rig.mcpPos!.z : DEFAULT_MCP_Z[fIdx] * scaleHint) * handSize
    const rawLen = hasBones ? (rig.l1! + rig.l2! + rig.l3!) : DEFAULT_FINGER_LEN[fIdx] * scaleHint
    const restYaw = rig.restYaw != null ? rig.restYaw : DEFAULT_REST_YAW_RIGHT[fIdx] * dirSign
    return { mx, my, mz, worldLen: Math.max(2.0, rawLen * handSize), restYaw }
  }

  function rotateKnuckleYXZ(
    mx: number, my: number, mz: number,
    pitch: number, yaw: number, roll: number,
    out: { x: number; y: number; z: number },
  ): void {
    const cr = Math.cos(roll), sr = Math.sin(roll)
    const cp = Math.cos(pitch), sp = Math.sin(pitch)
    const cy = Math.cos(yaw), sy = Math.sin(yaw)
    const x1 = mx * cr - my * sr
    const y1 = mx * sr + my * cr
    const y2 = y1 * cp - mz * sp
    const z2 = y1 * sp + mz * cp
    out.x = x1 * cy + z2 * sy
    out.y = y2
    out.z = -x1 * sy + z2 * cy
  }

  function invRotateYXZ(
    vx: number, vy: number, vz: number,
    pitch: number, yaw: number, roll: number,
    out: { x: number; y: number; z: number },
  ): void {
    const cy = Math.cos(yaw), sy = Math.sin(yaw)
    const cp = Math.cos(pitch), sp = Math.sin(pitch)
    const cr = Math.cos(roll), sr = Math.sin(roll)
    const x1 = vx * cy - vz * sy
    const z1 = vx * sy + vz * cy
    const y2 = vy * cp + z1 * sp
    const z2 = -vy * sp + z1 * cp
    out.x = x1 * cr + y2 * sr
    out.y = -x1 * sr + y2 * cr
    out.z = z2
  }

  function computeForearmYaw(wx: number, wz: number, side: Hand3dSide, chordSpanX: number, thumbTuck: number): number {
    const dirSide = side === 'right' ? 1 : -1
    const torsoLeanX = clamp(wx * 0.16, -8.0, 8.0)
    const shoulderX = dirSide * 21.5 + torsoLeanX
    const dxShoulder = wx - shoulderX
    const dzShoulder = Math.max(24.0, 54.0 - wz)
    const crossDepth = Math.max(0, -dirSide * wx)
    const crossBlend = smoothstep(crossDepth / 28.0)
    let yaw = Math.atan2(-dxShoulder, dzShoulder) * lerp(0.36, 0.44, crossBlend)
    if (thumbTuck > 0.05) yaw -= dirSide * thumbTuck * 0.16
    const wideBlend = chordSpanX > 10 * ctx.state.handSize
      ? clamp((chordSpanX - 10 * ctx.state.handSize) / (6.5 * ctx.state.handSize), 0, 1)
      : 0
    const maxYaw = lerp(lerp(0.24, 0.34, crossBlend), lerp(0.12, 0.16, crossBlend), wideBlend)
    return clamp(yaw, -maxYaw, maxYaw)
  }

  function solveOptimalWristPlacement(
    handObj: ChoreographyHand,
    side: Hand3dSide,
    targets: readonly ActiveNoteTarget[],
    targetCount: number,
    curWX: number,
    curWY: number,
    curWZ: number,
    pitch: number,
    yaw: number,
    roll: number,
    hasBlack: boolean,
    maxStaticKeyY: number,
    desiredWY: number,
    nextBiasWX: number | null,
    nextBiasWeight: number,
    impactDropCm = 0,
    extraLiftCm = 0,
  ): { wx: number; wy: number; wz: number } {
    const dirSign = side === 'right' ? 1 : -1
    const hs = ctx.state.handSize

    let hasThumb = false, hasPinky = false, blackOuter = false
    let minTgtX = Infinity, maxTgtX = -Infinity
    let minThumbY = Infinity
    for (let t = 0; t < targetCount; t++) {
      const tgt = targets[t]
      const fIdx = tgt.fIdx
      const m = resolveFingerMetrics(handObj.fingerRigs[fIdx], fIdx, dirSign, hs)
      rotateKnuckleYXZ(m.mx, m.my, m.mz, pitch, yaw, roll, mcpWorldOut)
      targetKx[t] = mcpWorldOut.x
      targetKy[t] = mcpWorldOut.y
      targetKz[t] = mcpWorldOut.z
      targetLen[t] = m.worldLen
      targetRestYaw[t] = m.restYaw
      targetLatOff[t] = (handObj.fingerRigs[fIdx].lateralTipOffset ?? 0) * hs
      if (tgt.x < minTgtX) minTgtX = tgt.x
      if (tgt.x > maxTgtX) maxTgtX = tgt.x
      if (fIdx === 0) {
        hasThumb = true
        if (tgt.y < minThumbY) minThumbY = tgt.y
        if (tgt.isBlack) blackOuter = true
      } else if (fIdx === 4) {
        hasPinky = true
        if (tgt.isBlack) blackOuter = true
      }
    }

    const spanX = targetCount > 1 ? (maxTgtX - minTgtX) : 0
    const thumbSolo = targetCount === 1 && targets[0].fIdx === 0
    const wideOctave = targetCount > 1 && hasThumb && hasPinky && spanX > 11 * hs

    const curlOpen = 1 - clamp(ctx.state.restFingerCurl, 0, 1)
    const angledReach = Math.abs(yaw) > 0.22
    const flatBackShift = thumbSolo ? 0 : curlOpen * (hasBlack ? 0.95 : 1.65)
    const minWz = ((hasBlack
      ? (thumbSolo || blackOuter ? 9.4 : 11.2)
      : (wideOctave ? (angledReach ? 13.2 : 14.2) : (hasPinky ? 14.2 : 13.4))) + flatBackShift) * hs
    const maxWz = 20.6 * hs

    const impactDipAllowance = Math.min(1.05 * hs, Math.max(0, impactDropCm) * 0.44 * hs)
    const flatPalmDrop = thumbSolo ? 0 : (hasThumb ? curlOpen * 0.45 : curlOpen * 0.90) * hs
    const palmFloorY = (hasBlack ? Math.max(maxStaticKeyY, 0.95) + 1.85 * hs : maxStaticKeyY + 1.95 * hs) - impactDipAllowance * 0.65
    let minSafePalmY = Math.max(
      palmFloorY,
      (hasBlack ? Math.max(maxStaticKeyY, 0.95) + 2.75 * hs : maxStaticKeyY + 2.85 * hs) - flatPalmDrop - impactDipAllowance,
    )
    if (thumbSolo) {
      minSafePalmY = Math.max(minSafePalmY, targets[0].y + (hasBlack ? 3.85 : 4.15) * hs - impactDipAllowance * 0.65)
    } else if (hasThumb && !hasPinky) {
      minSafePalmY = Math.max(minSafePalmY, minThumbY + (hasBlack ? 3.65 : 3.95) * hs - impactDipAllowance * 0.65)
    } else if (hasPinky) {
      minSafePalmY = Math.max(
        palmFloorY,
        (hasBlack ? Math.max(maxStaticKeyY, 0.95) + 2.55 * hs : maxStaticKeyY + 2.55 * hs) - flatPalmDrop * 0.55 - impactDipAllowance,
      )
    }
    if (wideOctave) {
      minSafePalmY = (hasBlack ? Math.max(maxStaticKeyY, 0.95) + 2.25 * hs : maxStaticKeyY + 2.20 * hs) - impactDipAllowance * 0.7
    }
    const maxSafePalmY = (hasBlack ? Math.max(maxStaticKeyY, 0.95) + 5.4 : maxStaticKeyY + 5.2) * hs + Math.max(0, extraLiftCm)

    let wxLo = -Infinity, wxHi = Infinity
    let wzLo = minWz, wzHi = maxWz
    let sumIdealWZ = 0

    for (let t = 0; t < targetCount; t++) {
      const tgt = targets[t]
      const fIdx = tgt.fIdx
      const rig = handObj.fingerRigs[fIdx]
      const rFwd = COMFORT_FWD_REACH[fIdx] * (fIdx === 0 ? 1.0 : lerp(1.0, 1.22, curlOpen)) * hs
      const restYaw = targetRestYaw[t]

      const latOff = targetLatOff[t]
      const yawCompEst = (fIdx > 0 && latOff !== 0)
        ? Math.asin(clamp(latOff / Math.max(Math.abs(latOff) + 0.1, rFwd), -0.35, 0.35))
        : 0
      let minYawD: number, maxYawD: number
      if (fIdx === 0) {
        minYawD = dirSign > 0 ? -0.44 : -0.18
        maxYawD = dirSign > 0 ? 0.18 : 0.44
      } else {
        const lim = getAnatomicalFingerYawLimits(dirSign, fIdx)
        minYawD = lim.minYawD * 0.85
        maxYawD = lim.maxYawD * 0.85
      }

      const worldThetaMin = clamp(restYaw - yawCompEst + yaw + minYawD, -1.25, 1.25)
      const worldThetaMax = clamp(restYaw - yawCompEst + yaw + maxYawD, -1.25, 1.25)
      const naturalRestYaw = fIdx === 0 ? (restYaw - dirSign * 0.18) : (restYaw - yawCompEst)
      const worldThetaRest = clamp(naturalRestYaw + yaw, -1.0, 1.0)

      const fWxMin = tgt.x - targetKx[t] + rFwd * Math.sin(worldThetaMin)
      const fWxMax = tgt.x - targetKx[t] + rFwd * Math.sin(worldThetaMax)
      if (fWxMin > wxLo) wxLo = fWxMin
      if (fWxMax < wxHi) wxHi = fWxMax

      computeNaturalStrikeXZ(tgt.key, fIdx, curWZ, rig.idealReachZ, hs, strikeXZOut)
      const fIdealWZ = strikeXZOut.z - targetKz[t] + rFwd * Math.cos(worldThetaRest)
      sumIdealWZ += fIdealWZ
      const zSlack = (tgt.isBlack ? 1.45 : (fIdx === 0 ? 1.65 : 2.15)) * hs
      const fWzMin = Math.max(minWz, fIdealWZ - zSlack)
      const fWzMax = Math.min(maxWz, fIdealWZ + zSlack)
      if (fWzMin > wzLo) wzLo = fWzMin
      if (fWzMax < wzHi) wzHi = fWzMax
    }

    let wx: number
    if (wxLo <= wxHi) {
      wx = clamp(curWX, wxLo, wxHi)
      if (nextBiasWX != null && nextBiasWeight > 0.01 && wxHi - wxLo > 0.15) {
        const safeBias = clamp(nextBiasWX, wxLo, wxHi)
        wx = lerp(wx, safeBias, nextBiasWeight)
      }
    } else {
      wx = (wxLo + wxHi) * 0.5
    }

    let wz: number
    if (wzLo <= wzHi) wz = clamp(curWZ, wzLo, wzHi)
    else wz = clamp(sumIdealWZ / targetCount, minWz, maxWz)

    const clampedDesiredY = clamp(desiredWY, minSafePalmY, maxSafePalmY)
    const wyDelta = Math.abs(clampedDesiredY - curWY)
    const wyBlend = (targetCount >= 2 || wyDelta > 0.55 || impactDropCm > 0.6 || extraLiftCm > 0.6) ? 0.78 : 0.42
    let wy = clamp(lerp(curWY, clampedDesiredY, wyBlend), minSafePalmY, maxSafePalmY)

    const comfortFraction = wideOctave ? 0.95 : (targetCount > 1 ? 0.88 : 0.85)
    const minDzReq = (fIdx: number, isBlk: boolean): number => (isBlk ? (fIdx === 0 ? 2.0 : 2.6) : (fIdx === 0 ? 2.6 : 3.4)) * hs

    for (let iter = 0; iter < 8; iter++) {
      let pushX = 0, pushY = 0, pushZ = 0, totalW = 0
      for (let t = 0; t < targetCount; t++) {
        const tgt = targets[t]
        const fIdx = tgt.fIdx
        const rig = handObj.fingerRigs[fIdx]
        const padR = (fIdx === 0 ? THUMB_PAD_RADIUS : FINGERTIP_PAD_RADIUS) * hs
        const strikeReachZ = fIdx === 0
          ? rig.idealReachZ
          : rig.idealReachZ * lerp(1.26, 1.00, clamp(ctx.state.restFingerCurl, 0, 1))
        computeNaturalStrikeXZ(tgt.key, fIdx, wz, strikeReachZ, hs, strikeXZOut)
        const tx = strikeXZOut.x
        const tz = strikeXZOut.z
        const ty = tgt.y + padR

        const dx = tx - (wx + targetKx[t])
        const dy = ty - (wy + targetKy[t])
        const dz = tz - (wz + targetKz[t])
        const dist = Math.hypot(dx, dy, dz)
        const maxLen = targetLen[t]
        const comfortR = (fIdx === 0 ? (wideOctave ? 0.94 : (thumbSolo ? 0.90 : 0.88)) : comfortFraction) * maxLen
        const zSens = tgt.isBlack ? 0.65 : (fIdx === 0 ? 0.65 : 0.22)

        if (dist > comfortR && dist > 1e-4) {
          const over = dist - comfortR
          const w = 1.2 + Math.max(0, dist / maxLen - 0.78) * 8.0
          pushX += (dx / dist) * over * w
          pushY += (dy / dist) * over * w
          pushZ += (dz / dist) * over * w * zSens
          totalW += w
        }

        if (fIdx === 0) {
          const horiz = Math.hypot(dx, dz)
          const minThumbHoriz = (targetCount === 1 ? 0.66 : 0.56) * maxLen
          if (horiz < minThumbHoriz && horiz > 1e-4) {
            const need = minThumbHoriz - horiz
            const wMin = targetCount === 1 ? 1.1 : 0.5
            pushX -= (dx / horiz) * need * wMin
            pushZ -= (dz / horiz) * need * wMin
            totalW += wMin
          }
        }

        const minFwd = minDzReq(fIdx, tgt.isBlack)
        if (dz > -minFwd) {
          const wZ = fIdx === 4 ? 1.5 : 1.1
          pushZ += (dz + minFwd) * wZ
          totalW += wZ * 0.5
        }

        invRotateYXZ(dx, dy, dz, pitch, yaw, roll, invLocalOut)
        const ldx = invLocalOut.x
        const ldz = Math.min(-0.4, invLocalOut.z)
        const rLocal = Math.max(0.4, Math.hypot(ldx, ldz))
        const latOff = targetLatOff[t]
        const yawComp = (fIdx > 0 && latOff !== 0)
          ? Math.asin(clamp(latOff / Math.max(Math.abs(latOff) + 0.1, rLocal), -0.35, 0.35))
          : 0
        const localRawYaw = Math.atan2(-ldx, -ldz) + yawComp
        const localYawDelta = localRawYaw - targetRestYaw[t]
        let limMin: number, limMax: number
        if (fIdx === 0) {
          limMin = dirSign > 0 ? -0.52 : -0.74
          limMax = dirSign > 0 ? 0.74 : 0.52
        } else {
          const lim = getAnatomicalFingerYawLimits(dirSign, fIdx)
          limMin = lim.minYawD * 0.94
          limMax = lim.maxYawD * 0.94
        }
        if (localYawDelta < limMin || localYawDelta > limMax) {
          const clampedRawYaw = targetRestYaw[t] + clamp(localYawDelta, limMin, limMax)
          const allowedAz = clamp(clampedRawYaw - yawComp, -1.25, 1.25)
          const allowedLdx = -(-ldz) * Math.tan(allowedAz)
          const lErrX = ldx - allowedLdx
          const wCone = fIdx === 4 ? 2.8 : 2.0
          pushX += lErrX * Math.cos(yaw) * wCone
          pushZ += -lErrX * Math.sin(yaw) * wCone * 0.4
          totalW += wCone
        }
      }

      if (totalW <= 1e-4) break
      const gain = 0.85 / totalW
      wx += pushX * gain
      wy = clamp(wy + pushY * gain, minSafePalmY, maxSafePalmY)
      wz = clamp(wz + pushZ * gain, minWz, maxWz)
    }

    wristSolveOut.wx = wx
    wristSolveOut.wy = wy
    wristSolveOut.wz = wz
    return wristSolveOut
  }

  function evaluateWaitGuidePose(
    handObj: ChoreographyHand,
    side: Hand3dSide,
    waitNotes: readonly HandChoreographyNoteItem[],
  ): void {
    const dirSign = side === 'right' ? 1 : -1
    const hs = ctx.state.handSize
    const scratch = getChoreographyScratch(handObj)
    const targets = scratch.activeNoteTargets
    let targetCount = 0
    let minNoteX = Infinity, maxNoteX = -Infinity
    let maxStaticKeyY = -Infinity, hasBlack = false, hasThumb = false, hasPinky = false
    let sumY = 0

    for (const n of waitNotes) {
      const k = ctx.keysMap.get(n.midi)
      if (!k) continue
      const fIdx = clamp(Math.round(n.finger) - 1, 0, 4)
      const rig = handObj.fingerRigs[fIdx]
      const st = handObj.fingerStates[fIdx]
      st.active = true
      st.targetMidi = n.midi
      st.pressDepth = 0.88
      st.hoverLift = 0
      ctx.accumulateTargetPress(k, 0.88)

      const ySurf = k.yTop - 0.88 * (k.isBlack ? 1.12 : 1.45)
      const strikeReachZ = fIdx === 0
        ? rig.idealReachZ
        : rig.idealReachZ * lerp(1.26, 1.00, clamp(ctx.state.restFingerCurl, 0, 1))
      computeNaturalStrikeXZ(k, fIdx, handObj.wristPos.z, strikeReachZ, hs, strikeXZOut)
      const fingerPalmDrop = fIdx === 0 ? 0 : (1 - clamp(ctx.state.restFingerCurl, 0, 1)) * 0.95
      sumY += ySurf + ((k.isBlack ? 3.45 : (fIdx === 0 ? 4.05 : 3.55)) - fingerPalmDrop) * hs
      if (k.x < minNoteX) minNoteX = k.x
      if (k.x > maxNoteX) maxNoteX = k.x
      if (k.yTop > maxStaticKeyY) maxStaticKeyY = k.yTop
      if (k.isBlack) hasBlack = true
      if (fIdx === 0) hasThumb = true
      if (fIdx === 4) hasPinky = true

      const tgt = targets[targetCount] || (targets[targetCount] = { x: k.x, y: ySurf, z: strikeXZOut.z, fIdx, isBlack: k.isBlack, key: k, pressAmt: 0.88 })
      tgt.x = k.x
      tgt.y = ySurf
      tgt.z = strikeXZOut.z
      tgt.fIdx = fIdx
      tgt.isBlack = k.isBlack
      tgt.key = k
      tgt.pressAmt = 0.88
      targetCount++
    }

    if (targetCount === 0) return

    handObj.isResting = false
    const chordSpan = targetCount > 1 ? (maxNoteX - minNoteX) : 0
    const roll = (targetCount > 1 && (hasThumb || hasBlack) && hasPinky && chordSpan > 11 * hs) ? (-dirSign * 0.06) : 0
    const pitch = 0.06
    let yaw = computeForearmYaw(handObj.wristPos.x, handObj.wristPos.z, side, chordSpan, 0)
    let solved = solveOptimalWristPlacement(
      handObj, side, targets, targetCount,
      handObj.wristPos.x, handObj.wristPos.y, handObj.wristPos.z,
      pitch, yaw, roll, hasBlack, maxStaticKeyY, sumY / targetCount, null, 0,
    )
    yaw = computeForearmYaw(solved.wx, solved.wz, side, chordSpan, 0)
    solved = solveOptimalWristPlacement(
      handObj, side, targets, targetCount,
      solved.wx, solved.wy, solved.wz,
      pitch, yaw, roll, hasBlack, maxStaticKeyY, sumY / targetCount, null, 0,
    )
    handObj.wristTargetPos.set(solved.wx, solved.wy, solved.wz)
    handObj.wristTargetRot.set(pitch, yaw, roll)
    handObj.thumbTuckTarget = 0
    handObj.phraseFloat = 0
    handObj.preEntryBlend = 1
  }

  function evaluate(
    handObj: ChoreographyHand,
    side: Hand3dSide,
    events: readonly HandChoreographyEvent[],
    beat: number,
    secPerBeat: number,
    waitGuideNotes?: readonly HandChoreographyNoteItem[] | null,
  ): void {
    for (let i = 0; i < 5; i++) {
      handObj.fingerStates[i].active = false
      handObj.fingerStates[i].pressDepth = 0
      handObj.fingerStates[i].hoverLift = 1.5
      handObj.fingerStates[i].targetMidi = null
    }
    handObj.thumbTuckTargetWorld = null

    if (waitGuideNotes && waitGuideNotes.length > 0) {
      evaluateWaitGuidePose(handObj, side, waitGuideNotes)
      return
    }

    const dirSign = side === 'right' ? 1 : -1
    const hs = ctx.state.handSize
    const partition = getHandPartition(events)
    const sideEvents = partition[side]
    const sideMaxDur = side === 'left' ? partition.leftMaxDur : partition.rightMaxDur
    if (sideEvents.length === 0) {
      handObj.isResting = true
      const restOpen = 1 - clamp(ctx.state.restFingerCurl, 0, 1)
      const homeX = (ctx.c4Key ? ctx.c4Key.x : 0) + (side === 'right' ? 11.5 : -15.5)
      handObj.wristTargetPos.set(homeX, (4.35 - restOpen * 0.65) * hs, 17.5 * hs)
      handObj.wristTargetRot.set(0.08, computeForearmYaw(homeX, 17.5 * hs, side, 0, 0), 0)
      handObj.thumbTuckTarget = 0
      handObj.phraseFloat = 0
      handObj.preEntryBlend = 1
      return
    }

    const scratch = getChoreographyScratch(handObj)
    const prevEvalBeat = scratch.lastBeat
    const dBeatSinceLast = Number.isFinite(prevEvalBeat) ? (beat - prevEvalBeat) : Infinity
    if (dBeatSinceLast < -0.05 || dBeatSinceLast > 2.5) {
      scratch.lastReleaseBeat = null
      scratch.lastReleasedEvent = null
      scratch.lastReleaseX = null
      scratch.lastReleaseZ = null
      scratch.lastReleaseWasPedal = false
    }
    scratch.lastBeat = beat

    const activeEvents = scratch.activeEvents
    let activeEventCount = 0
    let nextEvent: HandChoreographyEvent | null = null
    let prevEvent: HandChoreographyEvent | null = null
    let minDeltaNext = Infinity
    let minDeltaPrev = Infinity
    let phraseVelSum = 0
    let phraseVelWeight = 0

    // O(log N) binary-search window instead of full-song linear scan per frame
    const lookbackBeats = Math.max(2.5, sideMaxDur + 0.05)
    const winStart = lowerBoundEventTime(sideEvents, beat - lookbackBeats)
    const winEndBeat = beat + 1.5

    for (let idx = winStart; idx < sideEvents.length; idx++) {
      const ev = sideEvents[idx]
      if (ev.t > winEndBeat) break

      const isStaccato = !!ev.staccato
      const contactDur = isStaccato ? ev.d * 0.34 : ev.d * 0.94
      const elapsed = beat - ev.t

      const relBeats = ev.t - beat
      if (relBeats >= -2.5 && relBeats <= 1.5) {
        const w = 1 - Math.abs(relBeats) / 3.0
        phraseVelSum += computeEventVelocity(ev) * w
        phraseVelWeight += w
      }

      if (elapsed >= 0 && elapsed <= ev.d) {
        const activeEvent = activeEvents[activeEventCount] || (activeEvents[activeEventCount] = { ev, elapsed: 0, contactDur: 0, isStaccato: false })
        activeEvent.ev = ev
        activeEvent.elapsed = elapsed
        activeEvent.contactDur = contactDur
        activeEvent.isStaccato = isStaccato
        activeEventCount++
      }

      if (ev.t > beat) {
        const distAhead = ev.t - beat
        if (distAhead < minDeltaNext) {
          minDeltaNext = distAhead
          nextEvent = ev
        }
      }

      const evEnd = ev.t + ev.d
      if (evEnd <= beat + 1e-4) {
        const distBehind = Math.max(0, beat - evEnd)
        if (distBehind < minDeltaPrev) {
          minDeltaPrev = distBehind
          prevEvent = ev
        }
      }
    }

    if (!nextEvent) {
      const nextIdx = upperBoundEventTime(sideEvents, beat)
      if (nextIdx < sideEvents.length) {
        nextEvent = sideEvents[nextIdx]
        minDeltaNext = nextEvent.t - beat
      }
    }

    if (!prevEvent && winStart > 0) {
      // Check most recent events just before winStart for the latest finished event
      const floorIdx = Math.max(0, winStart - 24)
      for (let idx = winStart - 1; idx >= floorIdx; idx--) {
        const ev = sideEvents[idx]
        const evEnd = ev.t + ev.d
        if (evEnd <= beat + 1e-4) {
          const distBehind = Math.max(0, beat - evEnd)
          if (distBehind < minDeltaPrev) {
            minDeltaPrev = distBehind
            prevEvent = ev
          }
        }
      }
    }

    const phraseVel = phraseVelWeight > 0 ? phraseVelSum / phraseVelWeight : 0.60
    const pedalSustain = ctx.state.pedalEarlyRelease === false ? 0 : ctx.state.pedalSustain
    const prevRestElapsedBeats = prevEvent ? minDeltaPrev : null

    let nextAvgX: number | null = null
    if (nextEvent && nextEvent.notes.length > 0) {
      let sx = 0, sc = 0
      for (let i = 0; i < nextEvent.notes.length; i++) {
        const kn = ctx.keysMap.get(nextEvent.notes[i].midi)
        if (kn) { sx += kn.x; sc++ }
      }
      if (sc > 0) nextAvgX = sx / sc
    }

    let activeGroupSumX = 0, activeGroupCount = 0
    for (let i = 0; i < activeEventCount; i++) {
      const ae = activeEvents[i]
      if (!ae) continue
      for (let j = 0; j < ae.ev.notes.length; j++) {
        const ka = ctx.keysMap.get(ae.ev.notes[j].midi)
        if (ka) { activeGroupSumX += ka.x; activeGroupCount++ }
      }
    }
    const activeGroupAvgX = activeGroupCount > 0 ? activeGroupSumX / activeGroupCount : handObj.wristPos.x
    const groupLeapDistCm = nextAvgX !== null ? Math.abs(nextAvgX - activeGroupAvgX) : 0
    const safeSecPerBeat = Math.max(0.05, secPerBeat)
    const groupTravelBeats = clamp(0.15 + groupLeapDistCm * 0.011, 0.16, 0.62) / safeSecPerBeat

    const computeChordWeight = (ev: HandChoreographyEvent | null): number => {
      if (!ev || ev.notes.length < 2) return 0
      let minM = 127, maxM = 0
      for (let i = 0; i < ev.notes.length; i++) {
        const m = ev.notes[i].midi
        if (m < minM) minM = m
        if (m > maxM) maxM = m
      }
      const span = maxM - minM
      const isOctaveOrWide = span >= 10
      if (isOctaveOrWide && ev.notes.length >= 3) return 1.15
      if (isOctaveOrWide || ev.notes.length >= 3) return 1.0
      return 0.55 + 0.35 * clamp((span - 3) / 7, 0, 1)
    }

    let activeGapBeats: number | undefined
    if (nextEvent && activeEventCount > 0) {
      let latestStart = -Infinity
      for (let i = 0; i < activeEventCount; i++) {
        const ae = activeEvents[i]
        if (ae && ae.ev.t > latestStart) latestStart = ae.ev.t
      }
      if (latestStart > -Infinity) {
        const gap = nextEvent.t - latestStart
        if (gap > 0.05 && gap < 4.0) activeGapBeats = gap
      }
    }

    const nextChordWeight = computeChordWeight(nextEvent)
    const prepMotion = computeDynamicPrepMotion({
      nextEvent,
      nextChordWeight,
      phraseVel,
      minDeltaNextBeats: minDeltaNext,
      availableGapBeats: activeGapBeats,
      secPerBeat: safeSecPerBeat,
      handSize: hs,
      userDynamics: ctx.state.dynamics,
      out: prepMotionOut,
    })
    const chordPrepWindow = prepMotion.prepWindowBeats
    const chordPrepLift = nextEvent?.trill ? 0 : prepMotion.prepLiftCm
    const chordPrepPitch = nextEvent?.trill ? 0 : prepMotion.prepPitchRad

    let sumY = 0, count = 0
    let wristLiftExtra = 0, wristDropY = 0, chordImpactPitch = 0, wristRollTarget = 0, thumbTuck = 0
    let anyInContact = false
    let pedalEarlyReleasing = false
    let pedalReleaseEvent: HandChoreographyEvent | null = null
    let pedalReleaseElapsedBeats = Infinity
    let feelElapsedBeats = 0
    let feelContactDurBeats = 0
    let feelAnyStaccato = false
    let feelAnyTrill = false
    const activeNoteTargets = scratch.activeNoteTargets
    let activeNoteTargetCount = 0

    for (let activeEventIndex = 0; activeEventIndex < activeEventCount; activeEventIndex++) {
      const activeEvent = activeEvents[activeEventIndex]
      if (!activeEvent) continue
      const { ev, elapsed, isStaccato } = activeEvent

      let evAvgX = handObj.wristPos.x
      if (ev.notes.length > 0) {
        let sx = 0, sc = 0
        for (let i = 0; i < ev.notes.length; i++) {
          const ke = ctx.keysMap.get(ev.notes[i].midi)
          if (ke) { sx += ke.x; sc++ }
        }
        if (sc > 0) evAvgX = sx / sc
      }
      const evLeapDistCm = nextAvgX !== null ? Math.abs(nextAvgX - evAvgX) : 0
      const leapDistCm = activeEventCount > 1 ? groupLeapDistCm : evLeapDistCm
      const evRemaining = Math.max(0, ev.d - elapsed)
      const nextOverlapsWithinSpan = nextEvent !== null
        && minDeltaNext < evRemaining - 0.05
        && evLeapDistCm <= 19.5 * hs
      const inGlideWindow = nextEvent !== null && minDeltaNext <= groupTravelBeats + 0.02
      const evEffectivePedal = (nextOverlapsWithinSpan || !inGlideWindow) ? 0 : pedalSustain
      const contactDur = computePedalReleaseDuration({
        noteDurBeats: ev.d,
        secPerBeat: safeSecPerBeat,
        pedalSustain: evEffectivePedal,
        leapDistCm,
        handSize: hs,
        isStaccato,
      })
      const isAlreadyReleased = (scratch.lastReleasedEvent === ev)
      const yieldPlan = ctx.state.showBothHands && ctx.state.pedalEarlyRelease !== false
        ? ctx.pedalYield?.(ev) : undefined
      const yieldedForOtherHand = yieldPlan !== undefined && beat >= yieldPlan.release
      const effectiveContactDur = yieldPlan ? yieldPlan.release - ev.t : contactDur
      const isPedalBufferActive = isAlreadyReleased || yieldedForOtherHand
        || (!yieldPlan && !isStaccato && evEffectivePedal >= 0.35 && contactDur < ev.d * 0.90 && elapsed > contactDur)
      if (isPedalBufferActive) {
        pedalEarlyReleasing = true
        if (scratch.lastReleasedEvent !== ev || scratch.lastReleaseBeat === null) {
          const theoreticalReleaseBeat = ev.t + effectiveContactDur
          const actualReleaseBeat = (dBeatSinceLast >= 0 && dBeatSinceLast <= 0.15)
            ? Math.max(theoreticalReleaseBeat, prevEvalBeat)
            : theoreticalReleaseBeat
          scratch.lastReleasedEvent = ev
          scratch.lastReleaseBeat = actualReleaseBeat
          scratch.lastReleaseX = handObj.wristPos.x
          scratch.lastReleaseZ = handObj.wristPos.z
          scratch.lastReleaseWasPedal = true
        }
        const releaseElapsed = Math.max(0, beat - (scratch.lastReleaseBeat ?? (ev.t + effectiveContactDur)))
        if (releaseElapsed < pedalReleaseElapsedBeats) {
          pedalReleaseElapsedBeats = releaseElapsed
          pedalReleaseEvent = ev
        }
      }

      const inContact = !isAlreadyReleased && elapsed <= effectiveContactDur
      if (inContact && contactDur > feelContactDurBeats) {
        feelContactDurBeats = contactDur
        feelElapsedBeats = elapsed
      }
      if (isStaccato) feelAnyStaccato = true
      if (ev.trill) feelAnyTrill = true
      const progress = clamp(elapsed / Math.max(0.01, ev.d), 0, 1)
      const evChordWeight = computeChordWeight(ev)
      const impactMotion = computeDynamicImpactMotion({
        ev,
        chordWeight: evChordWeight,
        phraseVel,
        elapsedBeats: elapsed,
        contactDurBeats: contactDur,
        secPerBeat: safeSecPerBeat,
        isStaccato,
        userDynamics: ctx.state.dynamics,
        out: impactMotionOut,
      })

      if (inContact) {
        wristDropY = Math.max(wristDropY, impactMotion.wristDropY)
        chordImpactPitch = Math.max(chordImpactPitch, impactMotion.impactPitchRad)
      } else if (isStaccato) {
        const reboundPhase = clamp((elapsed - contactDur) / Math.max(0.01, ev.d - contactDur), 0, 1)
        wristLiftExtra = Math.max(wristLiftExtra, Math.min(2.4, (ev.wristLift || 2.2) * 0.72) * impactMotion.reboundScale * Math.sin(reboundPhase * Math.PI))
      }

      if (!isStaccato && ev.wristLift) {
        wristLiftExtra = Math.max(wristLiftExtra, Math.min(2.0, ev.wristLift * 0.55) * impactMotion.reboundScale * Math.sin(progress * Math.PI))
      }
      if (ev.wristRoll) wristRollTarget += clamp(ev.wristRoll, -0.14, 0.14)

      if (ev.tuck) {
        const tuckWave = ev.tuck * smoothstep(progress * 1.45)
        thumbTuck = Math.max(thumbTuck, tuckWave)
        if (ev.nextThumbMidi) {
          const tk = ctx.keysMap.get(ev.nextThumbMidi)
          if (tk) handObj.thumbTuckTargetWorld = new THREE.Vector3(tk.x, tk.yTop + FINGERTIP_PAD_RADIUS * hs + 0.55, tk.zStrike + 1.2)
        }
      }

      for (const n of ev.notes) {
        if (yieldedForOtherHand) continue
        const k = ctx.keysMap.get(n.midi)
        if (!k) continue
        const fIdx = clamp(Math.round(n.finger) - 1, 0, 4)
        const rig = handObj.fingerRigs[fIdx]
        const st = handObj.fingerStates[fIdx]

        const noteDur = n.dBeats ? n.dBeats : ev.d
        const noteRemaining = Math.max(0, noteDur - elapsed)
        const noteNextOverlapsWithinSpan = nextEvent !== null
          && minDeltaNext < noteRemaining - 0.05
          && evLeapDistCm <= 19.5 * hs
        const noteEffectivePedal = (yieldPlan || noteNextOverlapsWithinSpan || !inGlideWindow) ? 0 : pedalSustain
        const noteContactDur = computePedalReleaseDuration({
          noteDurBeats: noteDur,
          secPerBeat: safeSecPerBeat,
          pedalSustain: noteEffectivePedal,
          leapDistCm,
          handSize: hs,
          isStaccato,
        })
        const noteInContact = !isAlreadyReleased && elapsed <= noteContactDur
        const attackBeats = Math.max(0.012, impactMotion.attackSec / safeSecPerBeat)
        const notePressAmt = noteInContact
          ? smoothstep(elapsed / Math.min(attackBeats, noteContactDur))
          : 0

        if (!st.active || noteInContact) {
          st.active = noteInContact
          st.targetMidi = n.midi
          st.pressDepth = Math.max(st.pressDepth, notePressAmt)
          st.hoverLift = noteInContact ? 0 : impactMotion.hoverLiftCm
        }

        if (noteInContact && notePressAmt > 0.05) {
          anyInContact = true
          ctx.accumulateTargetPress(k, notePressAmt * 0.95)
        }

        const isChordWindupRelease = !yieldPlan && !isStaccato
          && prepMotion.allowWindupRelease
          && minDeltaNext < chordPrepWindow * 0.92
          && !noteNextOverlapsWithinSpan
          && elapsed > Math.max(0.08 / safeSecPerBeat, noteDur * 0.45)
        if (isAlreadyReleased || (!noteInContact && !isStaccato && noteEffectivePedal >= 0.35 && noteContactDur < noteDur * 0.90) || isChordWindupRelease) {
          if (isChordWindupRelease) {
            st.active = false
            st.pressDepth = 0
            st.hoverLift = Math.max(st.hoverLift, 1.8 + chordPrepLift * 0.55)
            if (scratch.lastReleasedEvent !== ev || scratch.lastReleaseBeat === null) {
              scratch.lastReleasedEvent = ev
              scratch.lastReleaseBeat = beat
              scratch.lastReleaseX = handObj.wristPos.x
              scratch.lastReleaseZ = handObj.wristPos.z
              scratch.lastReleaseWasPedal = false
            }
          }
          continue
        }

        const ySurf = k.yTop - notePressAmt * (k.isBlack ? 1.12 : 1.45)
        const strikeReachZ = fIdx === 0
          ? rig.idealReachZ
          : rig.idealReachZ * lerp(1.26, 1.00, clamp(ctx.state.restFingerCurl, 0, 1))
        computeNaturalStrikeXZ(k, fIdx, handObj.wristPos.z, strikeReachZ, hs, strikeXZOut)
        const fingerPalmDrop = fIdx === 0 ? 0 : (1 - clamp(ctx.state.restFingerCurl, 0, 1)) * 0.95
        sumY += ySurf + ((k.isBlack ? 3.45 : (fIdx === 0 ? 4.05 : 3.55)) - fingerPalmDrop) * hs
        count++

        const target = activeNoteTargets[activeNoteTargetCount] || (activeNoteTargets[activeNoteTargetCount] = { x: k.x, y: ySurf, z: strikeXZOut.z, fIdx, isBlack: k.isBlack, key: k, pressAmt: notePressAmt })
        target.x = k.x; target.y = ySurf; target.z = strikeXZOut.z; target.fIdx = fIdx; target.isBlack = k.isBlack; target.key = k; target.pressAmt = notePressAmt
        activeNoteTargetCount++
      }
    }

    if (handObj.fingerStates[0].active) {
      thumbTuck = 0
      handObj.thumbTuckTargetWorld = null
    }

    let nextBiasWX: number | null = null
    let nextBiasWeight = 0

    const antWindow = Math.max(
      pedalEarlyReleasing ? Math.max(0.75, Math.min(1.8, minDeltaNext + 0.15)) : 0.48,
      chordPrepWindow,
    )
    const fingerPreTargetWindow = (count === 0 && !chordPrepLift)
      ? Math.min(antWindow, Math.max(0.32, 0.28 / safeSecPerBeat))
      : (pedalEarlyReleasing ? Math.min(antWindow, 0.48) : antWindow)

    if (nextEvent && minDeltaNext < antWindow) {
      const antWeight = smoothstep(1 - minDeltaNext / antWindow)
      if (!nextEvent.trill && ((nextEvent.accent && nextEvent.accent >= 1.25) || nextEvent.staccato)) {
        const prepLift = Math.min(1.4, (nextEvent.accent || 1.2) * 0.95) * ctx.state.dynamics * Math.sin(antWeight * Math.PI)
        wristLiftExtra = Math.max(wristLiftExtra, prepLift)
      }
      if (chordPrepLift > 0) wristLiftExtra = Math.max(wristLiftExtra, chordPrepLift)
      if (minDeltaNext < fingerPreTargetWindow) {
        const fAntWeight = smoothstep(1 - minDeltaNext / Math.max(0.05, fingerPreTargetWindow))
        for (const n of nextEvent.notes) {
          const fIdx = clamp(Math.round(n.finger) - 1, 0, 4)
          const st = handObj.fingerStates[fIdx]
          if (!st.active) {
            st.targetMidi = n.midi
            const dynStartHover = lerp(0.85, 2.35, clamp((prepMotion.force - 0.16) / 1.32, 0, 1))
            const dynEndHover = lerp(0.35, 0.85, clamp((prepMotion.force - 0.16) / 1.32, 0, 1))
            st.hoverLift = nextEvent.trill ? lerp(0.55, 0.2, fAntWeight) : chordPrepLift > 0.25
              ? lerp(dynStartHover + chordPrepLift * 0.72, dynEndHover, fAntWeight)
              : lerp(dynStartHover, dynEndHover, fAntWeight)
          }
        }
      }
      if (count > 0 && nextEvent.notes.length > 0) {
        let bx = 0, bc = 0
        const yawNow = handObj.wristRot.y || 0
        for (const n of nextEvent.notes) {
          const kNext = ctx.keysMap.get(n.midi)
          if (!kNext) continue
          const fNext = clamp(Math.round(n.finger) - 1, 0, 4)
          const m = resolveFingerMetrics(handObj.fingerRigs[fNext], fNext, dirSign, hs)
          rotateKnuckleYXZ(m.mx, m.my, m.mz, 0.11, yawNow, 0, mcpWorldOut)
          const rFwd = COMFORT_FWD_REACH[fNext] * hs
          bx += kNext.x - mcpWorldOut.x + rFwd * Math.sin(clamp(m.restYaw + yawNow, -1.0, 1.0))
          bc++
        }
        if (bc > 0) {
          nextBiasWX = bx / bc
          nextBiasWeight = antWeight * (anyInContact ? 0.14 : 0.35)
        }
      }
    }

    handObj.isResting = (count === 0)

    let chordSpanX = 0
    if (count > 0) {
      let maxStaticKeyY = -Infinity
      let hasBlack = false, hasThumb = false, hasPinky = false
      let minNoteX = Infinity, maxNoteX = -Infinity

      for (let t = 0; t < activeNoteTargetCount; t++) {
        const tgt = activeNoteTargets[t]
        if (tgt.x < minNoteX) minNoteX = tgt.x
        if (tgt.x > maxNoteX) maxNoteX = tgt.x
        if (tgt.key.yTop > maxStaticKeyY) maxStaticKeyY = tgt.key.yTop
        if (tgt.isBlack) hasBlack = true
        if (tgt.fIdx === 0) hasThumb = true
        if (tgt.fIdx === 4) hasPinky = true
      }

      chordSpanX = activeNoteTargetCount > 1 ? (maxNoteX - minNoteX) : 0
      if (activeNoteTargetCount > 1 && (hasThumb || hasBlack) && hasPinky && chordSpanX > 11 * hs) {
        wristRollTarget -= dirSign * 0.06
      }

      const inPhraseFeel = computeInPhraseFeel({
        side,
        beat,
        elapsedBeats: feelElapsedBeats,
        contactDurBeats: feelContactDurBeats,
        secPerBeat: safeSecPerBeat,
        handSize: hs,
        userDynamics: ctx.state.dynamics,
        phraseVel,
        isStaccato: feelAnyStaccato,
        isTrill: feelAnyTrill,
        melodicDeltaXCm: nextAvgX !== null ? (nextAvgX - activeGroupAvgX) : 0,
        out: inPhraseFeelOut,
      })

      const effectiveLift = (anyInContact ? wristLiftExtra * 0.55 : wristLiftExtra) + inPhraseFeel.wristBreathYCm
      const desiredWY = (sumY / count) - wristDropY * 0.85 + effectiveLift + (thumbTuck > 0.05 ? thumbTuck * 0.65 * hs : 0)
      const wristPitchTarget = clamp(
        0.03 + wristDropY * 0.055 + chordImpactPitch - effectiveLift * 0.035 + inPhraseFeel.pitchDeltaRad,
        -0.22,
        0.28,
      )
      wristRollTarget = clamp(wristRollTarget + inPhraseFeel.rollDeltaRad, -0.22, 0.22)

      let wristYawTarget = computeForearmYaw(handObj.wristPos.x, handObj.wristPos.z, side, chordSpanX, thumbTuck)
      let solved = solveOptimalWristPlacement(
        handObj, side, activeNoteTargets, activeNoteTargetCount,
        handObj.wristPos.x, handObj.wristPos.y, handObj.wristPos.z,
        wristPitchTarget, wristYawTarget, wristRollTarget,
        hasBlack, maxStaticKeyY, desiredWY, nextBiasWX, nextBiasWeight,
        wristDropY, effectiveLift,
      )
      wristYawTarget = computeForearmYaw(solved.wx, solved.wz, side, chordSpanX, thumbTuck)
      solved = solveOptimalWristPlacement(
        handObj, side, activeNoteTargets, activeNoteTargetCount,
        solved.wx, solved.wy, solved.wz,
        wristPitchTarget, wristYawTarget, wristRollTarget,
        hasBlack, maxStaticKeyY, desiredWY, nextBiasWX, nextBiasWeight,
        wristDropY, effectiveLift,
      )

      handObj.wristTargetPos.set(solved.wx, solved.wy, solved.wz)
      handObj.wristTargetRot.set(wristPitchTarget, wristYawTarget, wristRollTarget)
      handObj.thumbTuckTarget = thumbTuck
      handObj.phraseFloat = 0
      handObj.preEntryBlend = 1
      if (anyInContact) {
        scratch.lastReleaseBeat = null
        scratch.lastReleasedEvent = null
        scratch.lastReleaseX = null
        scratch.lastReleaseZ = null
        scratch.lastReleaseWasPedal = false
      }
      return
    }

    const computeEventRestAnchor = (
      ev: HandChoreographyEvent | null,
      out: { x: number; y: number; z: number; valid: boolean },
    ): void => {
      out.valid = false
      if (!ev || ev.notes.length === 0) return
      let ax = 0, ay = 0, az = 0, ac = 0
      const yawNow = handObj.wristRot.y || 0
      const restOpen = 1 - clamp(ctx.state.restFingerCurl, 0, 1)
      for (let i = 0; i < ev.notes.length; i++) {
        const n = ev.notes[i]
        const kEv = ctx.keysMap.get(n.midi)
        if (!kEv) continue
        const fIdxEv = clamp(Math.round(n.finger) - 1, 0, 4)
        const rigEv = handObj.fingerRigs[fIdxEv]
        const m = resolveFingerMetrics(rigEv, fIdxEv, dirSign, hs)
        rotateKnuckleYXZ(m.mx, m.my, m.mz, 0.12, yawNow, 0, mcpWorldOut)
        const rFwd = COMFORT_FWD_REACH[fIdxEv] * hs
        const theta = clamp(m.restYaw + yawNow, -1.0, 1.0)
        computeNaturalStrikeXZ(kEv, fIdxEv, handObj.wristPos.z, rigEv.idealReachZ, hs, strikeXZOut)
        ax += kEv.x - mcpWorldOut.x + rFwd * Math.sin(theta)
        ay += kEv.yTop + (3.85 - restOpen * 0.65) * hs
        az += strikeXZOut.z - mcpWorldOut.z + rFwd * Math.cos(theta) + (minDeltaNext > 1.5 ? 0.6 : 0.2)
        ac++
      }
      if (ac > 0) {
        out.x = ax / ac
        out.y = ay / ac
        out.z = az / ac
        out.valid = true
      }
    }

    const restOpen = 1 - clamp(ctx.state.restFingerCurl, 0, 1)
    const homeX = (ctx.c4Key ? ctx.c4Key.x : 0) + (side === 'right' ? 11.5 : -15.5)
    const homeY = (4.15 - restOpen * 0.65) * hs
    const homeZ = 17.5 * hs

    const effectivePrevEvent = (pedalEarlyReleasing && pedalReleaseEvent) ? pedalReleaseEvent : prevEvent
    const latchedReleaseMatches = scratch.lastReleaseBeat !== null
      && scratch.lastReleasedEvent !== null
      && effectivePrevEvent === scratch.lastReleasedEvent
      && beat >= scratch.lastReleaseBeat
    const effectiveRestElapsedBeats = latchedReleaseMatches
      ? Math.max(0, beat - scratch.lastReleaseBeat!)
      : ((pedalEarlyReleasing && pedalReleaseEvent && Number.isFinite(pedalReleaseElapsedBeats))
        ? pedalReleaseElapsedBeats
        : prevRestElapsedBeats)
    const effectiveIsPedalEarlyRelease = pedalEarlyReleasing || (latchedReleaseMatches && scratch.lastReleaseWasPedal)

    computeEventRestAnchor(effectivePrevEvent, prevAnchorOut)
    computeEventRestAnchor(nextEvent, nextAnchorOut)

    const isTrailingEnd = nextEvent === null
    const destX = nextAnchorOut.valid ? nextAnchorOut.x : homeX
    const destY = nextAnchorOut.valid ? nextAnchorOut.y : homeY
    const destZ = nextAnchorOut.valid ? nextAnchorOut.z : homeZ
    const departureX = (latchedReleaseMatches && scratch.lastReleaseX !== null)
      ? scratch.lastReleaseX
      : (prevAnchorOut.valid ? prevAnchorOut.x : null)
    const departureZ = (latchedReleaseMatches && scratch.lastReleaseZ !== null)
      ? scratch.lastReleaseZ
      : (prevAnchorOut.valid ? prevAnchorOut.z : null)

    const restMotion = computePhraseRestMotion({
      side,
      beat,
      secPerBeat: safeSecPerBeat,
      handSize: hs,
      userDynamics: ctx.state.dynamics,
      restElapsedBeats: effectiveRestElapsedBeats,
      minDeltaNextBeats: isTrailingEnd ? Infinity : minDeltaNext,
      isPedalEarlyRelease: effectiveIsPedalEarlyRelease,
      prevPosX: departureX,
      prevPosZ: departureZ,
      nextPosX: destX,
      nextPosZ: destZ,
      prevVel: computeEventVelocity(effectivePrevEvent),
      prevWasStaccato: !!effectivePrevEvent?.staccato,
      nextVel: computeEventVelocity(nextEvent),
      phraseVel,
      isTrailingEnd,
      out: phraseRestOut,
    })

    const baseRestY = prevAnchorOut.valid && nextAnchorOut.valid
      ? lerp(prevAnchorOut.y, destY, clamp(restMotion.preEntryBlend * 0.65 + 0.35, 0, 1))
      : destY
    const totalLiftY = Math.max(restMotion.liftYCm, chordPrepLift)
    handObj.wristTargetPos.set(
      restMotion.posX,
      clamp(baseRestY + totalLiftY, 3.1 * hs, 21.5 * hs),
      clamp(restMotion.posZ, 11.2 * hs, 22.0 * hs),
    )
    wristRollTarget = restMotion.rollRad

    const restPitch = clamp(
      0.05 + restMotion.pitchRad + chordPrepPitch * (0.45 + 0.55 * restMotion.preEntryBlend),
      -0.44,
      0.16,
    )
    const restYaw = computeForearmYaw(handObj.wristTargetPos.x, handObj.wristTargetPos.z, side, chordSpanX, thumbTuck)
    handObj.wristTargetRot.set(restPitch, restYaw, wristRollTarget)
    handObj.thumbTuckTarget = thumbTuck
    handObj.phraseFloat = restMotion.floatAmount
    handObj.preEntryBlend = restMotion.preEntryBlend
  }

  function reset(handObj: ChoreographyHand): void {
    const scratch = choreographyScratch.get(handObj)
    if (!scratch) return
    scratch.lastReleaseBeat = null
    scratch.lastReleasedEvent = null
    scratch.lastReleaseX = null
    scratch.lastReleaseZ = null
    scratch.lastReleaseWasPedal = false
    scratch.lastBeat = -Infinity
  }

  return { evaluate, reset }
}
