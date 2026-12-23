import { clamp, lerp, smoothstep } from './mathUtils'

export interface Vec3Like {
  x: number
  y: number
  z: number
}

export interface FingerJointChain {
  isThumb: boolean
  names: readonly [string, string, string, string]
  fallbackReachZ: number
  fallbackRestX: number
}

export const FINGER_JOINT_CHAINS = [
  { isThumb: true, names: ['thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip'], fallbackReachZ: 9.2, fallbackRestX: -4.4 },
  { isThumb: false, names: ['index-finger-phalanx-proximal', 'index-finger-phalanx-intermediate', 'index-finger-phalanx-distal', 'index-finger-tip'], fallbackReachZ: 14.3, fallbackRestX: -2.6 },
  { isThumb: false, names: ['middle-finger-phalanx-proximal', 'middle-finger-phalanx-intermediate', 'middle-finger-phalanx-distal', 'middle-finger-tip'], fallbackReachZ: 15.1, fallbackRestX: -0.4 },
  { isThumb: false, names: ['ring-finger-phalanx-proximal', 'ring-finger-phalanx-intermediate', 'ring-finger-phalanx-distal', 'ring-finger-tip'], fallbackReachZ: 14.4, fallbackRestX: 1.8 },
  { isThumb: false, names: ['pinky-finger-phalanx-proximal', 'pinky-finger-phalanx-intermediate', 'pinky-finger-phalanx-distal', 'pinky-finger-tip'], fallbackReachZ: 12.6, fallbackRestX: 4.0 },
] as const satisfies readonly FingerJointChain[]

export interface FingerIKParams {
  dir: number
  idx: number
  mcpPos: Vec3Like
  l1: number
  l2: number
  l3: number
  restYaw: number
  localTarget: Vec3Like
  pressAmt: number
  lateralTipOffset?: number
  restCurl?: number
}

export interface FingerIKSolution {
  yaw: number
  a1: number
  a2: number
  a3: number
}

export function getAnatomicalFingerYawLimits(
  dir: number,
  idx: number,
): { minYawD: number; maxYawD: number } {
  let radial = 0.25
  let ulnar = 0.25
  if (idx === 1) {
    radial = 0.33
    ulnar = 0.21
  } else if (idx === 3) {
    radial = 0.21
    ulnar = 0.28
  } else if (idx === 4) {
    radial = 0.19
    ulnar = 0.88
  }
  return dir > 0
    ? { minYawD: -ulnar, maxYawD: radial }
    : { minYawD: -radial, maxYawD: ulnar }
}

export function solveStandardFingerIK(params: FingerIKParams): FingerIKSolution {
  const {
    dir,
    idx,
    mcpPos,
    l1,
    l2,
    l3,
    restYaw,
    localTarget,
    pressAmt,
    lateralTipOffset = 0,
    restCurl = 0.45,
  } = params

  const dx = localTarget.x - mcpPos.x
  const dy = localTarget.y - mcpPos.y
  const dz = Math.min(-0.4, localTarget.z - mcpPos.z)

  const rTarget = Math.max(0.4, Math.hypot(dx, dz))
  const yawComp = lateralTipOffset !== 0
    ? Math.asin(clamp(lateralTipOffset / Math.max(Math.abs(lateralTipOffset) + 0.1, rTarget), -0.35, 0.35))
    : 0
  const rawYaw = Math.atan2(-dx, -dz) + yawComp
  const { minYawD, maxYawD } = getAnatomicalFingerYawLimits(dir, idx)
  const yaw = restYaw + clamp(rawYaw - restYaw, minYawD, maxYawD)

  const cosY = Math.cos(yaw)
  const sinY = Math.sin(yaw)
  const rHoriz = Math.max(1.2, -dx * sinY - dz * cosY)
  const yVert = dy

  const curlAmt = clamp(restCurl, 0, 1)
  const openness = 1 - curlAmt
  const effectiveRelax = openness * lerp(1.0, 0.78, pressAmt)
  const idleOnlyRelax = (1 - pressAmt) * openness
  const targetDipRatio = lerp(0.58, 0.48, effectiveRelax)
  const maxA3 = lerp(-0.52, -0.18, effectiveRelax)
  const minA3 = lerp(-1.72, -1.05, effectiveRelax)

  const minReach = Math.abs(l1 - l2) + 0.15
  const maxReach = (l1 + l2) - 0.08
  const minPipRel = lerp(-1.52, -0.78, idleOnlyRelax)
  const maxPipRel = lerp(-0.18, -0.10, idleOnlyRelax)

  const evalA3 = (candA3: number): { a1: number; pipRel: number; a2: number; err: number } => {
    let rDip = rHoriz - l3 * Math.cos(candA3)
    let yDip = yVert - l3 * Math.sin(candA3)

    let distDip = Math.sqrt(rDip * rDip + yDip * yDip)
    if (distDip > maxReach) {
      const s = maxReach / distDip
      rDip *= s
      yDip *= s
      distDip = maxReach
    } else if (distDip < minReach) {
      const s = minReach / Math.max(0.01, distDip)
      rDip *= s
      yDip *= s
      distDip = minReach
    }

    const alpha = Math.atan2(yDip, Math.max(0.15, rDip))
    const cosBeta = clamp((l1 * l1 + distDip * distDip - l2 * l2) / (2 * l1 * distDip), -1, 1)
    const beta = Math.acos(cosBeta)

    const candA1 = clamp(alpha + beta, -0.88, 0.24)
    const cosGamma = clamp((l1 * l1 + l2 * l2 - distDip * distDip) / (2 * l1 * l2), -1, 1)
    const candPip = clamp(-(Math.PI - Math.acos(cosGamma)), minPipRel, maxPipRel)
    const candA2 = candA1 + candPip
    return { a1: candA1, pipRel: candPip, a2: candA2, err: (candA3 - candA2) - targetDipRatio * candPip }
  }

  let lo = minA3
  let hi = maxA3
  for (let iter = 0; iter < 8; iter++) {
    const mid = 0.5 * (lo + hi)
    if (evalA3(mid).err > 0) hi = mid
    else lo = mid
  }
  const a3 = 0.5 * (lo + hi)
  const solved = evalA3(a3)
  const a1 = solved.a1
  const a2 = solved.a2

  const minDipRel = lerp(-1.12, -0.46, idleOnlyRelax)
  const maxDipRel = lerp(-0.18, -0.08, idleOnlyRelax)
  const dipRel = clamp(a3 - a2, minDipRel, maxDipRel)

  return { yaw, a1, a2, a3: a2 + dipRel }
}

export interface ThumbPoseParams {
  dir: number
  mcpPos: Vec3Like
  l1: number
  l2: number
  l3: number
  restYaw: number
  restYaw2: number
  restYaw3: number
  restA1: number
  restA2: number
  restA3: number
  localTarget: Vec3Like
  pressAmt: number
  tuckAmt: number
  retractAmt: number
  whiteAlign: number
  straightYawLocal: number
}

export interface ThumbPoseSolution {
  yaw: number
  a1: number
  a2: number
  a3: number
}

export interface ThumbJointYawParams {
  dir: number
  curYaw: number
  restYaw: number
  restYaw2: number
  pitchedYaw3: number
  pressDepth: number
  tuckAmt: number
  retractAmt: number
  whiteAlign: number
  straightYawLocal: number
}

export interface ThumbJointYawDeltas {
  baseYawDelta: number
  yawDelta1: number
  yawDelta2: number
}

export const WHITE_KEY_THUMB_INWARD_BIAS = 0.0

export function computeVecYawXZ(x: number, z: number): number {
  return Math.atan2(-x, Math.max(0.05, -z))
}

export function computeWhiteThumbAlignTarget(
  hasKey: boolean,
  isBlack: boolean,
  active: boolean,
  pressDepth: number,
  hoverLift: number,
  thumbTuck: number,
): number {
  if (!hasKey || isBlack || (thumbTuck > 0.25 && !active)) return 0
  if (active) return 1
  if (pressDepth > 0.02) return clamp(pressDepth, 0.35, 1)
  if (hoverLift < 1.35) return clamp((1.35 - hoverLift) / 0.85, 0.35, 0.92)
  return 0
}

export function computeThumbOppositionRoll(dir: number, retractAmt: number): number {
  return -dir * 0.24 * clamp(retractAmt, 0, 1)
}

export function computeThumbInward1(
  dir: number,
  tuckAmt: number,
  retractAmt: number,
  whiteAlign: number,
  stretch = 0,
): number {
  const stretchRelax = 1 - clamp(stretch, 0, 1) * 0.88
  return -dir * clamp((0.22 + whiteAlign * 0.10) * stretchRelax + tuckAmt * 0.14 + retractAmt * 0.04, 0.02, 0.48)
}

export function solveThumbPose(params: ThumbPoseParams): ThumbPoseSolution {
  const {
    dir,
    mcpPos,
    l1,
    l2,
    l3,
    restYaw,
    restYaw2,
    restA1,
    restA2,
    localTarget,
    pressAmt,
    tuckAmt,
    retractAmt,
    whiteAlign,
    straightYawLocal,
  } = params

  const rAmt = clamp(retractAmt || 0, 0, 1)
  const wAlign = clamp(whiteAlign || 0, 0, 1)
  const retractLift = pressAmt > 0.2 ? 0 : rAmt * 0.07

  const rawDx = localTarget.x - mcpPos.x
  const rawDy = localTarget.y - mcpPos.y
  const rawDz = Math.min(-0.8, localTarget.z - mcpPos.z)
  const rawHoriz = Math.max(2.0, Math.hypot(rawDx, rawDz))
  const targetElev = Math.atan2(rawDy, rawHoriz)

  const whiteDistalYaw = straightYawLocal - dir * WHITE_KEY_THUMB_INWARD_BIAS
  const legacyA3Est = clamp(targetElev - 0.10 - pressAmt * 0.06, -0.78, -0.10)
  const whiteA3Est = clamp(-0.24 - pressAmt * 0.06, -0.48, -0.14)
  let a3 = lerp(legacyA3Est, whiteA3Est, wAlign * 0.85)

  const straightLeverElev = clamp(targetElev, -0.58, 0.04)
  const legA1 = clamp(lerp(restA1, straightLeverElev + 0.05, 0.72), restA1 - 0.58, 0.06)
  const legA2 = clamp(lerp(restA2, straightLeverElev - 0.02, 0.82), restA2 - 0.62, 0.06)
  const activeTuck = tuckAmt * (1 - clamp(pressAmt * 1.4, 0, 1))
  const ikBlend = lerp(0.55, 0.96, pressAmt) * (1 - clamp(activeTuck * 0.65, 0, 0.65))

  let dx = rawDx
  let dz = rawDz
  let a1 = restA1
  let a2 = restA2

  for (let pass = 0; pass < 2; pass++) {
    const l3Horiz = l3 * Math.cos(clamp(a3, -0.62, 0.20))
    const ipLocalX = lerp(localTarget.x, localTarget.x + l3Horiz * Math.sin(whiteDistalYaw), wAlign)
    const ipLocalZ = lerp(localTarget.z, localTarget.z + l3Horiz * Math.cos(whiteDistalYaw), wAlign)
    dx = ipLocalX - mcpPos.x
    dz = Math.min(-0.8, ipLocalZ - mcpPos.z)
    const rIp = Math.max(1.2, Math.hypot(dx, dz))
    const yIp = rawDy - l3 * Math.sin(a3)

    const alphaIp = Math.atan2(yIp, Math.max(0.25, rIp))
    const a1Ik = clamp(alphaIp + 0.05, restA1 - 0.62, 0.04)
    const mcpRelIk = clamp((alphaIp - a1Ik) * 1.35 - 0.03, -0.18, -0.02)
    const a2Ik = clamp(a1Ik + mcpRelIk, restA2 - 0.66, 0.06)

    a1 = clamp(lerp(legA1, a1Ik, ikBlend) - activeTuck * 0.06 + retractLift * 0.4, restA1 - 0.62, 0.06)
    a2 = clamp(lerp(legA2, a2Ik, ikBlend) - activeTuck * 0.08 + retractLift, a1 - 0.20, a1 + 0.02)

    if (pass === 0) {
      const baseA3 = clamp(a2 - (0.03 + pressAmt * 0.03), -0.58, -0.10)
      const whiteA3 = clamp(a2 - (0.02 + pressAmt * 0.02), -0.56, -0.10)
      a3 = lerp(baseA3, whiteA3, wAlign * 0.85)
    }
  }

  const rayYaw = Math.atan2(-dx, -dz)
  const thumbStretch = clamp((rayYaw - restYaw) * dir / 0.50, 0, 1)
  const thumbInward1 = computeThumbInward1(dir, activeTuck, rAmt, wAlign, thumbStretch)
  const seg2NetOffset = (restYaw2 - restYaw) + thumbInward1
  const l1Horiz = Math.max(0.2, l1 * Math.cos(a1))
  const l2Horiz = Math.max(0.2, l2 * Math.cos(a2))
  const chordLen = Math.hypot(
    l1Horiz + l2Horiz * Math.cos(seg2NetOffset),
    l2Horiz * Math.sin(seg2NetOffset),
  )
  const chordLead = Math.atan2(
    l2Horiz * Math.sin(seg2NetOffset),
    l1Horiz + l2Horiz * Math.cos(seg2NetOffset),
  )
  const rIpFinal = Math.hypot(dx, dz)
  const exactXYaw = Math.asin(clamp(-dx / Math.max(1.0, chordLen), -0.92, 0.92))
  const rawYaw = rIpFinal < chordLen ? exactXYaw : rayYaw

  const outwardLimit = lerp(0.55, 0.78, wAlign)
  const inwardLimit = 0.58
  const minMeta = dir > 0 ? -inwardLimit : -outwardLimit
  const maxMeta = dir > 0 ? outwardLimit : inwardLimit
  const tuckPull = dir * (activeTuck * 0.20 + rAmt * 0.05)
  const metaYawDelta = clamp((rawYaw - restYaw - chordLead) - tuckPull, minMeta, maxMeta)
  const yaw = restYaw + metaYawDelta

  return { yaw, a1, a2, a3 }
}

export function computeThumbJointYawDeltas(params: ThumbJointYawParams): ThumbJointYawDeltas {
  const {
    dir,
    curYaw,
    restYaw,
    restYaw2,
    pitchedYaw3,
    pressDepth,
    tuckAmt,
    retractAmt,
    whiteAlign,
    straightYawLocal,
  } = params

  const wAlign = clamp(whiteAlign || 0, 0, 1)
  const baseYawDelta = curYaw - restYaw
  const thumbStretch = clamp(baseYawDelta * dir / 0.50, 0, 1)
  const activeTuck = tuckAmt * (1 - clamp(pressDepth * 1.4, 0, 1))
  const thumbInward1 = computeThumbInward1(dir, activeTuck, retractAmt, wAlign, thumbStretch)
  const legacyInward2 = -dir * clamp(
    0.42 * (1 - thumbStretch * 0.80) + pressDepth * 0.08 + activeTuck * 0.22 + retractAmt * 0.02,
    0.05,
    0.72,
  )
  const legacyYaw3 = pitchedYaw3 + baseYawDelta + legacyInward2

  const localYaw2 = restYaw2 + baseYawDelta + thumbInward1
  const idealWhiteYaw3 = straightYawLocal - dir * WHITE_KEY_THUMB_INWARD_BIAS
  const clampedWhiteCanonYaw3 = clamp(
    idealWhiteYaw3 * dir,
    localYaw2 * dir - 1.02,
    localYaw2 * dir - 0.05,
  )
  const stretchWhiteRelax = 1 - clamp((thumbStretch - 0.50) / 0.55, 0, 0.85)
  const targetYaw3 = lerp(legacyYaw3, clampedWhiteCanonYaw3 * dir, wAlign * stretchWhiteRelax)

  return {
    baseYawDelta,
    yawDelta1: baseYawDelta + thumbInward1,
    yawDelta2: targetYaw3 - pitchedYaw3,
  }
}

export interface HandTargetContext {
  wristX: number
  wristY: number
  wristZ: number
  handSize: number
  direction: number
  indexRestX: number
  fingerIndex: number
  restX: number
  idealReachZ: number
  thumbRetract: number
  hoverLift: number
  dodgeX: number
  dodgeY: number
  dodgeZ: number
  activeTargetX: readonly (number | null)[]
  phraseFloat?: number
}

export interface RestHandTarget {
  x: number
  y: number
  z: number
  clearX: number
  clearY: number
  extraLift: number
}

export function calculateRestHandTarget(
  context: HandTargetContext,
  surfaceYAt: (x: number, z: number) => number,
  padRadius: number,
): RestHandTarget {
  const {
    wristX, wristY, wristZ, handSize, direction, indexRestX, fingerIndex, restX,
    idealReachZ, thumbRetract, hoverLift, dodgeX, dodgeY, dodgeZ, activeTargetX,
  } = context
  const floatAmt = clamp(context.phraseFloat ?? 0, 0, 1)
  const gatherScale = floatAmt > 0.001 ? (1 - 0.14 * floatAmt) : 1
  let naturalX = wristX + restX * gatherScale * handSize
  let naturalZ = wristZ - idealReachZ * handSize
  let floatDroopY = 0
  if (floatAmt > 0.001) {
    if (fingerIndex === 0) {
      naturalX += direction * 0.56 * handSize * floatAmt
      naturalZ += 1.05 * handSize * floatAmt
      floatDroopY = -2.15 * handSize * floatAmt
    } else {
      const cascadeY = [-0.72, -0.24, 0.42, 1.05][fingerIndex - 1]
      const cascadeZ = [-0.30, 0.14, 0.58, 1.15][fingerIndex - 1]
      const pinkyInward = fingerIndex === 4 ? -direction * 0.62 * handSize * floatAmt : 0
      naturalX += pinkyInward
      naturalZ += (1.05 + cascadeZ) * handSize * floatAmt
      floatDroopY = (-3.25 + cascadeY) * handSize * floatAmt
    }
  }
  let extraLift = 0
  if (fingerIndex === 0 && thumbRetract > 0) {
    naturalX += (indexRestX - naturalX) * thumbRetract * 0.48
    naturalZ += thumbRetract * 0.95 * handSize
    extraLift = thumbRetract * 0.42 * handSize
  }

  let clearX = 0
  let clearY = 0
  for (let adjacent = 0; adjacent < 5 && fingerIndex > 0; adjacent++) {
    const activeX = activeTargetX[adjacent]
    if (adjacent === fingerIndex || activeX == null) continue
    const expectedSign = (fingerIndex > adjacent ? 1 : -1) * direction
    const minimumGap = (Math.abs(fingerIndex - adjacent) === 1 ? 2.45 : 3.2) * handSize
    const signedGap = (naturalX - activeX) * expectedSign
    if (signedGap < minimumGap) {
      clearX += expectedSign * clamp((minimumGap - signedGap) * 0.65, 0, 1.45 * handSize)
      clearY = Math.max(clearY, 0.75 * handSize)
    } else if (Math.abs(fingerIndex - adjacent) === 1) {
      clearX += expectedSign * 0.35 * handSize
      clearY = Math.max(clearY, 0.45 * handSize)
    }
  }
  naturalX += clearX
  const minSafeClearance = floatAmt > 0.001 ? (0.85 - 0.25 * floatAmt) : 0.85
  const naturalY = Math.max(
    surfaceYAt(naturalX, naturalZ) + padRadius + minSafeClearance,
    wristY - 2.25 * handSize + hoverLift * 0.4 + extraLift + clearY + floatDroopY,
  )
  return {
    x: naturalX + dodgeX,
    y: naturalY + dodgeY,
    z: naturalZ + dodgeZ,
    clearX,
    clearY,
    extraLift,
  }
}

export interface InteractiveHand {
  loaded: boolean
  isResting: boolean
  fingerStates: Array<{
    active: boolean
    dodgeX: number
    dodgeY: number
    dodgeZ: number
    worldTip: Vec3Like
  }>
  wristTargetPos: Vec3Like
  wristTargetRot: { x?: number; y?: number; z: number }
  thumbRetractTarget: number
  forearmCrossPitchTarget?: number
  forearmCrossYawTarget?: number
}

export function resolveTwoHandInteraction(
  leftHand: InteractiveHand,
  rightHand: InteractiveHand,
  showBothHands: boolean,
  handSize: number,
): void {
  for (let i = 0; i < 5; i++) {
    leftHand.fingerStates[i].dodgeX *= 0.72
    leftHand.fingerStates[i].dodgeY *= 0.72
    leftHand.fingerStates[i].dodgeZ *= 0.72
    rightHand.fingerStates[i].dodgeX *= 0.72
    rightHand.fingerStates[i].dodgeY *= 0.72
    rightHand.fingerStates[i].dodgeZ *= 0.72
  }

  if (!showBothHands) {
    rightHand.thumbRetractTarget = 0
    leftHand.thumbRetractTarget = 0
    leftHand.forearmCrossPitchTarget = 0
    leftHand.forearmCrossYawTarget = 0
    rightHand.forearmCrossPitchTarget = 0
    rightHand.forearmCrossYawTarget = 0
    return
  }

  const hs = handSize
  const gapX = rightHand.wristTargetPos.x - leftHand.wristTargetPos.x
  const bothActive = !leftHand.isResting && !rightHand.isResting
  const allowCrossing = bothActive || gapX < 0
  const crossBlend = allowCrossing ? smoothstep((7.0 * hs - gapX) / (7.5 * hs)) : 0
  const isCrossing = crossBlend > 0.5
  const retractStart = 17.5 * hs
  const retractFull = 11.5 * hs
  const proxGap = crossBlend > 0.01 ? lerp(gapX, Math.abs(gapX) + 5.5 * hs, crossBlend) : gapX
  const baseProx = smoothstep((retractStart - proxGap) / Math.max(0.5, retractStart - retractFull)) * (1 - crossBlend * 0.85)
  const leftThumbActive = leftHand.fingerStates[0].active
  const rightThumbActive = rightHand.fingerStates[0].active
  let proxLeft = 0
  let proxRight = 0

  if (baseProx > 0.01) {
    if (leftThumbActive && !rightThumbActive) proxRight = baseProx
    else if (rightThumbActive && !leftThumbActive) proxLeft = baseProx
    else if (!leftThumbActive && !rightThumbActive) {
      proxLeft = baseProx * 0.85
      proxRight = baseProx * 0.85
    }
  }

  if (leftHand.loaded && rightHand.loaded && crossBlend < 0.25) {
    const minFingerDistX = 2.65 * hs
    const minFingerDistZ = 4.2 * hs
    const minFingerDistY = 2.5 * hs
    for (let iLeft = 0; iLeft < 5; iLeft++) {
      const leftFinger = leftHand.fingerStates[iLeft]
      const leftTip = leftFinger.worldTip
      for (let iRight = 0; iRight < 5; iRight++) {
        const rightFinger = rightHand.fingerStates[iRight]
        const rightTip = rightFinger.worldTip
        const dx = rightTip.x - leftTip.x
        const absDx = Math.abs(dx)
        const dz = Math.abs(rightTip.z - leftTip.z)
        const dy = Math.abs(rightTip.y - leftTip.y)

        if (absDx >= minFingerDistX || dz >= minFingerDistZ || dy >= minFingerDistY) continue
        const penetration = minFingerDistX - absDx
        if (iLeft === 0 || iRight === 0) continue
        const sepSign = dx >= 0 ? 1 : -1

        if (!leftFinger.active && rightFinger.active) {
          leftFinger.dodgeX = sepSign > 0
            ? Math.min(leftFinger.dodgeX, -(penetration + 1.2 * hs))
            : Math.max(leftFinger.dodgeX, penetration + 1.2 * hs)
          leftFinger.dodgeY = Math.max(leftFinger.dodgeY, 1.8 * hs)
          leftFinger.dodgeZ = Math.max(leftFinger.dodgeZ, 2.0 * hs)
        } else if (leftFinger.active && !rightFinger.active) {
          rightFinger.dodgeX = sepSign > 0
            ? Math.max(rightFinger.dodgeX, penetration + 1.2 * hs)
            : Math.min(rightFinger.dodgeX, -(penetration + 1.2 * hs))
          rightFinger.dodgeY = Math.max(rightFinger.dodgeY, 1.8 * hs)
          rightFinger.dodgeZ = Math.max(rightFinger.dodgeZ, 2.0 * hs)
        } else if (!leftFinger.active && !rightFinger.active) {
          leftFinger.dodgeX = sepSign > 0
            ? Math.min(leftFinger.dodgeX, -(penetration * 0.6 + 0.8 * hs))
            : Math.max(leftFinger.dodgeX, penetration * 0.6 + 0.8 * hs)
          rightFinger.dodgeX = sepSign > 0
            ? Math.max(rightFinger.dodgeX, penetration * 0.6 + 0.8 * hs)
            : Math.min(rightFinger.dodgeX, -(penetration * 0.6 + 0.8 * hs))
          leftFinger.dodgeY = Math.max(leftFinger.dodgeY, 1.4 * hs)
          rightFinger.dodgeY = Math.max(rightFinger.dodgeY, 1.4 * hs)
        } else if (isCrossing) {
          leftHand.wristTargetPos.y += clamp(penetration * 0.35, 0, 1.6 * hs)
          rightHand.wristTargetPos.z += clamp(penetration * 0.35, 0, 1.4 * hs)
        } else {
          rightHand.wristTargetPos.y += clamp(penetration * 0.35, 0, 1.6 * hs)
          leftHand.wristTargetPos.z += clamp(penetration * 0.35, 0, 1.4 * hs)
        }
      }
    }
  }

  leftHand.thumbRetractTarget = proxLeft
  rightHand.thumbRetractTarget = proxRight

  let leftAnyActive = false
  let rightAnyActive = false
  for (let i = 0; i < 5; i++) {
    if (leftHand.fingerStates[i].active) leftAnyActive = true
    if (rightHand.fingerStates[i].active) rightAnyActive = true
  }

  if (crossBlend > 0.01) {
    if (!leftAnyActive) {
      leftHand.wristTargetPos.y += crossBlend * 2.4 * hs
      leftHand.wristTargetPos.z -= crossBlend * 0.8 * hs
    } else if (leftHand.wristTargetPos.z > 12.8 * hs) {
      leftHand.wristTargetPos.z = Math.max(12.4 * hs, leftHand.wristTargetPos.z - crossBlend * 1.1 * hs)
    }
    leftHand.wristTargetRot.z += crossBlend * 0.04
    if (leftHand.wristTargetRot.x != null) leftHand.wristTargetRot.x -= 0.16 * crossBlend
    if (rightHand.wristTargetRot.x != null) rightHand.wristTargetRot.x += 0.08 * crossBlend
    leftHand.forearmCrossPitchTarget = -0.26 * crossBlend
    rightHand.forearmCrossPitchTarget = 0.10 * crossBlend
    rightHand.wristTargetPos.y = Math.max(rightHand.wristTargetPos.y - crossBlend * 0.55 * hs, 3.35 * hs)
    if (crossBlend >= 0.99) return
  }

  leftHand.forearmCrossPitchTarget = 0
  rightHand.forearmCrossPitchTarget = 0

  const minSafeGap = 13.0 * hs
  if (gapX >= minSafeGap) return
  const overlap = minSafeGap - gapX
  if (leftHand.isResting && !rightHand.isResting) {
    leftHand.wristTargetPos.x -= overlap + 1.8 * hs
    leftHand.wristTargetPos.z += 1.8 * hs
    leftHand.wristTargetPos.y = Math.max(leftHand.wristTargetPos.y, 6.0 * hs)
  } else if (rightHand.isResting && !leftHand.isResting) {
    rightHand.wristTargetPos.x += overlap + 1.8 * hs
    rightHand.wristTargetPos.z += 1.8 * hs
    rightHand.wristTargetPos.y = Math.max(rightHand.wristTargetPos.y, 6.0 * hs)
  } else if (!leftAnyActive && rightAnyActive) {
    const flyLift = clamp(overlap / (6.0 * hs), 0, 1) * (1 - crossBlend)
    leftHand.wristTargetPos.y += flyLift * 2.2 * hs
  } else if (!rightAnyActive && leftAnyActive) {
    const flyLift = clamp(overlap / (6.0 * hs), 0, 1) * (1 - crossBlend)
    rightHand.wristTargetPos.y += flyLift * 2.2 * hs
  } else {
    const pushScale = 1 - crossBlend
    const push = overlap * 0.54 * pushScale
    leftHand.wristTargetPos.x -= push
    rightHand.wristTargetPos.x += push
    const stagger = clamp(overlap / (4.0 * hs), 0, 1) * pushScale
    rightHand.wristTargetPos.y += stagger * 1.35 * hs
    leftHand.wristTargetPos.z += stagger * 1.15 * hs
    leftHand.wristTargetRot.z -= stagger * 0.08
    rightHand.wristTargetRot.z += stagger * 0.08
  }
}
