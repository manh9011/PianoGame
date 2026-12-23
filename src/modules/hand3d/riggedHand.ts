import * as THREE from 'three'
import { clamp, lerp, smoothstep, updateWorldInverse } from './mathUtils'
import {
  computeNaturalStrikeXZ,
  FINGERTIP_PAD_RADIUS,
  getKeyboardSurfaceYAt,
  THUMB_PAD_RADIUS,
  type Hand3dKey,
  type KeyboardSurface3d,
} from './pianoLayout3d'
import {
  calculateRestHandTarget,
  computeThumbJointYawDeltas,
  computeThumbOppositionRoll,
  computeVecYawXZ,
  computeWhiteThumbAlignTarget,
  FINGER_JOINT_CHAINS,
  solveStandardFingerIK,
  solveThumbPose,
} from './kinematics'
import {
  ensureGeometryUVs,
  extrudeUnifiedForearmOnSkinnedMesh,
  type ForearmRig,
  type SkinTextureSet,
} from './skinAndMesh'
import {
  autoFitAccessories,
  buildFingerRings,
  buildWristAccessories,
  type FingerRingGroups,
  type HandMaterialPalette,
  type WristAccessoryGroups,
} from './accessories'
import type { Hand3dFingerRing, Hand3dQualityProfile, Hand3dSide, Hand3dWristAccessory } from './types'

export interface RiggedFingerRig {
  isThumb: boolean
  maxYawDelta: number
  idealReachZ: number
  restX: number
  mcpPos: THREE.Vector3
  restVec1: THREE.Vector3
  restVec2: THREE.Vector3
  restVec3: THREE.Vector3
  l1: number
  l2: number
  l3: number
  l2Eff: number
  l3Eff: number
  lateralTipOffset: number
  bones: [THREE.Bone | null, THREE.Bone | null, THREE.Bone | null]
  tipBone: THREE.Bone | null
  restWorldQuats: THREE.Quaternion[]
  palmToParentMats: THREE.Matrix4[]
  palmToParentQuats: THREE.Quaternion[]
  restYaw: number
  restYaw2: number
  restYaw3: number
  restFlexAxis: THREE.Vector3
  restA1: number
  restA2: number
  restA3: number
}

export interface RiggedFingerState {
  targetMidi: number | null
  pressDepth: number
  hoverLift: number
  active: boolean
  dodgeX: number
  dodgeY: number
  dodgeZ: number
  curYaw: number
  curA1: number
  curA2: number
  curA3: number
  worldTip: THREE.Vector3
}

const _qYaw = new THREE.Quaternion()
const _qPitch = new THREE.Quaternion()
const _qDelta0 = new THREE.Quaternion()
const _qDelta1 = new THREE.Quaternion()
const _qDelta2 = new THREE.Quaternion()
const _qNew0 = new THREE.Quaternion()
const _qNew1 = new THREE.Quaternion()
const _qNew2 = new THREE.Quaternion()
const _qInv0 = new THREE.Quaternion()
const _qInv1 = new THREE.Quaternion()
const _upAxis = new THREE.Vector3(0, 1, 0)
const _pivotTmp = new THREE.Vector3()
const _pivotRotTmp = new THREE.Vector3()
const _p1 = new THREE.Vector3()
const _p2 = new THREE.Vector3()
const _pT = new THREE.Vector3()
const _ringPos = new THREE.Vector3()
const _ringZ = new THREE.Vector3()
const _ringX = new THREE.Vector3()
const _ringY = new THREE.Vector3()
const _ringMat = new THREE.Matrix4()
const _thumbStraightForward = new THREE.Vector3()
const _thumbPitchedVec3 = new THREE.Vector3()
const _thumbRollAxis = new THREE.Vector3()
const _qThumbRoll = new THREE.Quaternion()
const _forearmRelEuler = new THREE.Euler(0, 0, 0, 'YXZ')

export class RiggedHand {
  readonly side: Hand3dSide
  readonly dir: number
  readonly root: THREE.Group
  readonly scaleGroup: THREE.Group
  readonly palmGroup: THREE.Group
  readonly modelHolder: THREE.Group
  readonly armGroup: THREE.Group
  readonly wristAccGroups: WristAccessoryGroups
  readonly ringGroups: FingerRingGroups

  handSize = 1.0
  loaded = false
  isFlatHierarchy = false
  isResting = true
  phraseFloat = 0
  preEntryBlend = 1
  wristPos: THREE.Vector3
  wristTargetPos: THREE.Vector3
  wristRot: THREE.Euler
  wristTargetRot: THREE.Euler
  wristBone: THREE.Bone | null = null
  skinnedMesh: THREE.SkinnedMesh | null = null
  forearmRig: ForearmRig | null = null
  fingerRigs: RiggedFingerRig[]
  fingerStates: RiggedFingerState[]
  thumbTuck = 0
  thumbTuckTarget = 0
  thumbTuckTargetWorld: THREE.Vector3 | null = null
  thumbRetract = 0
  thumbRetractTarget = 0
  forearmCrossPitch = 0
  forearmCrossPitchTarget = 0
  forearmCrossYaw = 0
  forearmCrossYawTarget = 0
  thumbWhiteAlign = 0
  thumbStraightYawLocal = 0

  private readonly localTarget = new THREE.Vector3()
  private readonly palmWorldInverse = new THREE.Matrix4()
  private readonly tipWorldCheck = new THREE.Vector3()
  private readonly targetWorlds = Array.from({ length: 5 }, () => new THREE.Vector3())
  private readonly strikeScratch = { x: 0, z: 0 }
  private readonly mats: HandMaterialPalette

  constructor(side: Hand3dSide, scene: THREE.Scene, mats: HandMaterialPalette, c4X: number) {
    this.side = side
    this.dir = side === 'right' ? 1 : -1
    this.mats = mats

    this.root = new THREE.Group()
    scene.add(this.root)

    this.scaleGroup = new THREE.Group()
    this.root.add(this.scaleGroup)

    this.palmGroup = new THREE.Group()
    this.palmGroup.rotation.order = 'YXZ'
    this.scaleGroup.add(this.palmGroup)

    this.modelHolder = new THREE.Group()
    this.palmGroup.add(this.modelHolder)

    this.armGroup = new THREE.Group()
    this.armGroup.rotation.order = 'YXZ'
    this.scaleGroup.add(this.armGroup)

    this.wristAccGroups = buildWristAccessories(side, this.armGroup, mats)
    this.ringGroups = buildFingerRings(this.palmGroup, mats)

    const initX = c4X + (side === 'right' ? 8.5 : -13.5)
    this.wristPos = new THREE.Vector3(initX, 5.2, 17.4)
    this.wristTargetPos = this.wristPos.clone()
    this.wristRot = new THREE.Euler(0.12, 0, 0, 'YXZ')
    this.wristTargetRot = new THREE.Euler(0.12, 0, 0, 'YXZ')

    this.fingerRigs = FINGER_JOINT_CHAINS.map((cfg) => ({
      isThumb: cfg.isThumb,
      maxYawDelta: cfg.isThumb ? 0.24 : 0.22,
      idealReachZ: cfg.fallbackReachZ,
      restX: this.dir * cfg.fallbackRestX,
      mcpPos: new THREE.Vector3(this.dir * cfg.fallbackRestX, 0, -8),
      restVec1: new THREE.Vector3(0, 0, -4.0),
      restVec2: new THREE.Vector3(0, 0, -2.6),
      restVec3: new THREE.Vector3(0, 0, -2.0),
      l1: 4.0, l2: 2.6, l3: 2.0, l2Eff: 2.6, l3Eff: 2.0, lateralTipOffset: 0,
      bones: [null, null, null],
      tipBone: null,
      restWorldQuats: [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()],
      palmToParentMats: [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()],
      palmToParentQuats: [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()],
      restYaw: 0,
      restYaw2: 0,
      restYaw3: 0,
      restFlexAxis: new THREE.Vector3(1, 0, 0),
      restA1: 0, restA2: 0, restA3: 0,
    }))

    this.fingerStates = FINGER_JOINT_CHAINS.map(() => ({
      targetMidi: null,
      pressDepth: 0,
      hoverLift: 1.5,
      active: false,
      dodgeX: 0,
      dodgeY: 0,
      dodgeZ: 0,
      curYaw: 0,
      curA1: -0.05,
      curA2: -0.65,
      curA3: -1.05,
      worldTip: new THREE.Vector3(),
    }))
  }

  setWristAccessory(acc: Hand3dWristAccessory): void {
    this.wristAccGroups.watch.visible = acc === 'watch'
    this.wristAccGroups.bracelet.visible = acc === 'bracelet'
    this.wristAccGroups.beads.visible = acc === 'beads'
  }

  setFingerRing(ring: Hand3dFingerRing): void {
    const { ringFinger, indexFinger, goldBand, silverBand, gemMount } = this.ringGroups
    if (ring === 'none') {
      ringFinger.visible = false
      indexFinger.visible = false
    } else if (ring === 'gold') {
      ringFinger.visible = true
      goldBand.visible = true
      silverBand.visible = false
      gemMount.visible = false
      indexFinger.visible = false
    } else if (ring === 'gem') {
      ringFinger.visible = true
      goldBand.visible = false
      silverBand.visible = true
      gemMount.visible = true
      indexFinger.visible = false
    } else {
      ringFinger.visible = true
      goldBand.visible = true
      silverBand.visible = false
      gemMount.visible = false
      indexFinger.visible = true
    }
  }

  setHandSize(scale: number): void {
    this.handSize = scale
    this.scaleGroup.scale.setScalar(scale)
  }

  setVisible(visible: boolean): void {
    this.root.visible = visible
  }

  repaintSkin(skinTextures: SkinTextureSet): void {
    this.forearmRig?.repaintSkinBase(skinTextures)
  }

  attachGLTF(gltfScene: THREE.Group, skinTextures: SkinTextureSet, qualityProfile: Hand3dQualityProfile): void {
    this.forearmRig?.disposeBakedTextures()
    this.forearmRig = null
    while (this.modelHolder.children.length > 0) this.modelHolder.remove(this.modelHolder.children[0])

    const savedPos = this.root.position.clone()
    const savedRot = this.palmGroup.rotation.clone()
    const savedScale = this.scaleGroup.scale.clone()

    this.root.position.set(0, 0, 0)
    this.palmGroup.rotation.set(0, 0, 0)
    this.scaleGroup.scale.set(1, 1, 1)
    this.modelHolder.position.set(0, 0, 0)
    this.modelHolder.rotation.set(0, 0, 0)
    this.modelHolder.scale.set(1, 1, 1)

    this.modelHolder.add(gltfScene)

    const boneMap = new Map<string, THREE.Object3D>()
    gltfScene.traverse((obj: THREE.Object3D) => {
      if (obj.name) boneMap.set(obj.name.toLowerCase(), obj)
      if (obj instanceof THREE.Mesh) {
        ensureGeometryUVs(obj.geometry)
        obj.material = this.mats.skinMaterial
        obj.frustumCulled = false
        obj.castShadow = true
        obj.receiveShadow = true
        if (obj instanceof THREE.SkinnedMesh) this.skinnedMesh = obj
      }
    })

    const findBone = (exactName: string): THREE.Bone | null => {
      const low = exactName.toLowerCase()
      const exact = boneMap.get(low)
      if (exact instanceof THREE.Bone) return exact
      for (const [name, object] of boneMap) {
        if (name.includes(low) && object instanceof THREE.Bone) return object
      }
      return null
    }

    this.root.updateMatrixWorld(true)

    const wrist = findBone('wrist')
    const indexMcp = findBone('index-finger-phalanx-proximal')
    const middleMcp = findBone('middle-finger-phalanx-proximal')
    const middleTip = findBone('middle-finger-tip')
    const pinkyMcp = findBone('pinky-finger-phalanx-proximal')

    if (wrist && indexMcp && middleMcp && middleTip && pinkyMcp) {
      this.wristBone = wrist

      const pWrist = new THREE.Vector3(), pIndex = new THREE.Vector3(), pMiddle = new THREE.Vector3(), pMidTip = new THREE.Vector3(), pPinky = new THREE.Vector3()
      wrist.getWorldPosition(pWrist)
      indexMcp.getWorldPosition(pIndex)
      middleMcp.getWorldPosition(pMiddle)
      middleTip.getWorldPosition(pMidTip)
      pinkyMcp.getWorldPosition(pPinky)

      const rawLen = Math.max(0.001, pWrist.distanceTo(pMidTip))
      const autoScale = 18.6 / rawLen

      const zAxis = pWrist.clone().sub(pMiddle).normalize()
      const rawRight = this.side === 'right'
        ? pPinky.clone().sub(pIndex).normalize()
        : pIndex.clone().sub(pPinky).normalize()
      const yAxis = new THREE.Vector3().crossVectors(zAxis, rawRight).normalize()
      const xAxis = new THREE.Vector3().crossVectors(yAxis, zAxis).normalize()

      const basisMat = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis)
      const alignQuat = new THREE.Quaternion().setFromRotationMatrix(basisMat).invert()

      this.modelHolder.quaternion.copy(alignQuat)
      this.modelHolder.scale.setScalar(autoScale)
      this.root.updateMatrixWorld(true)

      wrist.getWorldPosition(pWrist)
      this.modelHolder.position.sub(pWrist)
      this.root.updateMatrixWorld(true)

      this.isFlatHierarchy = false

      FINGER_JOINT_CHAINS.forEach((cfg, fIdx) => {
        const rig = this.fingerRigs[fIdx]
        const b0 = findBone(cfg.names[0])
        const b1 = findBone(cfg.names[1])
        const b2 = findBone(cfg.names[2])
        const bTip = findBone(cfg.names[3])
        rig.bones = [b0, b1, b2]
        rig.tipBone = bTip

        if (b0 && b1 && b2 && bTip) {
          if (b1.parent === b0.parent || b2.parent === b0.parent) this.isFlatHierarchy = true

          const w0 = new THREE.Vector3(), w1 = new THREE.Vector3(), w2 = new THREE.Vector3(), wT = new THREE.Vector3()
          b0.getWorldPosition(w0); b1.getWorldPosition(w1); b2.getWorldPosition(w2); bTip.getWorldPosition(wT)

          rig.mcpPos.copy(w0)
          rig.restVec1.copy(w1).sub(w0)
          rig.restVec2.copy(w2).sub(w1)
          rig.restVec3.copy(wT).sub(w2)

          rig.l1 = Math.max(1.0, rig.restVec1.length())
          rig.l2 = Math.max(0.8, rig.restVec2.length())
          rig.l3 = Math.max(0.8, rig.restVec3.length())

          rig.restX = wT.x
          rig.idealReachZ = Math.max(7.5, -wT.z * (cfg.isThumb ? 0.92 : 0.80))

          rig.restYaw = computeVecYawXZ(rig.restVec1.x, rig.restVec1.z)
          rig.restYaw2 = computeVecYawXZ(rig.restVec2.x, rig.restVec2.z)
          rig.restYaw3 = computeVecYawXZ(rig.restVec3.x, rig.restVec3.z)
          rig.restFlexAxis.set(Math.cos(rig.restYaw), 0, -Math.sin(rig.restYaw)).normalize()

          const sinRY = Math.sin(rig.restYaw), cosRY = Math.cos(rig.restYaw)
          const r1 = -rig.restVec1.x * sinRY - rig.restVec1.z * cosRY
          const r2 = -rig.restVec2.x * sinRY - rig.restVec2.z * cosRY
          const r3 = -rig.restVec3.x * sinRY - rig.restVec3.z * cosRY
          rig.l2Eff = Math.max(0.8, Math.hypot(r2, rig.restVec2.y))
          rig.l3Eff = Math.max(0.8, Math.hypot(r3, rig.restVec3.y))
          rig.lateralTipOffset = cfg.isThumb
            ? 0
            : (rig.restVec2.dot(rig.restFlexAxis) + rig.restVec3.dot(rig.restFlexAxis))
          rig.restA1 = Math.atan2(rig.restVec1.y, Math.max(0.05, r1))
          rig.restA2 = Math.atan2(rig.restVec2.y, Math.max(0.05, r2))
          rig.restA3 = Math.atan2(rig.restVec3.y, Math.max(0.05, r3))

          const st = this.fingerStates[fIdx]
          st.curYaw = rig.restYaw; st.curA1 = rig.restA1; st.curA2 = rig.restA2; st.curA3 = rig.restA3

          ;[b0, b1, b2, bTip].forEach((b, j) => {
            b.getWorldQuaternion(rig.restWorldQuats[j])
            const pMat = b.parent ? b.parent.matrixWorld.clone().invert() : new THREE.Matrix4()
            rig.palmToParentMats[j].copy(pMat)
            const pQuat = new THREE.Quaternion()
            if (b.parent) b.parent.getWorldQuaternion(pQuat)
            rig.palmToParentQuats[j].copy(pQuat.invert())
          })
        }
      })

      this.forearmRig = this.skinnedMesh
        ? extrudeUnifiedForearmOnSkinnedMesh({
            skinnedMesh: this.skinnedMesh,
            wristBone: wrist,
            palmGroup: this.palmGroup,
            sideDir: this.dir,
            fingerRigs: this.fingerRigs,
            skinMaterial: this.mats.skinMaterial,
            skinTextures,
            qualityProfile,
          })
        : null

      if (this.forearmRig) {
        autoFitAccessories(this.wristAccGroups, this.ringGroups, this.forearmRig.wristFit, this.forearmRig.measuredRingRadii)
      }
    }

    this.root.position.copy(savedPos)
    this.palmGroup.rotation.copy(savedRot)
    this.scaleGroup.scale.copy(savedScale)
    this.setHandSize(this.handSize)
    this.loaded = true
  }

  private solveFingerIK(idx: number, targetWorld: THREE.Vector3, pressAmt: number, tuckAmt: number, retractAmt: number, restFingerCurl: number) {
    const rig = this.fingerRigs[idx]
    const localTarget = this.localTarget.copy(targetWorld).applyMatrix4(this.palmWorldInverse)
    if (rig.isThumb) {
      return solveThumbPose({
        dir: this.dir,
        mcpPos: rig.mcpPos,
        l1: rig.l1,
        l2: rig.l2,
        l3: rig.l3,
        restYaw: rig.restYaw,
        restYaw2: rig.restYaw2,
        restYaw3: rig.restYaw3,
        restA1: rig.restA1,
        restA2: rig.restA2,
        restA3: rig.restA3,
        localTarget,
        pressAmt,
        tuckAmt,
        retractAmt,
        whiteAlign: this.thumbWhiteAlign,
        straightYawLocal: this.thumbStraightYawLocal,
      })
    }

    const effectiveRestCurl = (pressAmt <= 0.01 && this.phraseFloat > 0.02)
      ? lerp(restFingerCurl, 0.34, this.phraseFloat * 0.65)
      : restFingerCurl
    return solveStandardFingerIK({
      dir: this.dir,
      idx,
      mcpPos: rig.mcpPos,
      l1: rig.l1,
      l2: rig.l2Eff,
      l3: rig.l3Eff,
      restYaw: rig.restYaw,
      localTarget,
      pressAmt,
      lateralTipOffset: rig.lateralTipOffset,
      restCurl: effectiveRestCurl,
    })
  }

  /** Returns max pose delta so the engine knows when hands have converged and can sleep on pause. */
  update(
    dt: number,
    keysMap: ReadonlyMap<number, Hand3dKey>,
    keyboardSurface: KeyboardSurface3d,
    restFingerCurl: number,
    pedalEarlyRelease: boolean,
  ): number {
    const dxWrist = Math.abs(this.wristTargetPos.x - this.wristPos.x)
    const dyWrist = this.wristTargetPos.y - this.wristPos.y
    const dzWrist = Math.abs(this.wristTargetPos.z - this.wristPos.z)
    let maxDelta = Math.max(dxWrist, Math.abs(dyWrist), dzWrist)

    const isActivelySweeping = dxWrist > 1.35 || dyWrist > 0.55 || dyWrist < -0.35 || this.preEntryBlend > 0.22
    const poisedCalm = (this.isResting && !isActivelySweeping)
      ? clamp(this.phraseFloat * (1 - this.preEntryBlend), 0, 1)
      : 0
    const smoothIdle = 1 - Math.exp(-dt * lerp(13.5, 10.5, poisedCalm))
    const smoothFast = 1 - Math.exp(-dt * 36)
    const smoothStrike = 1 - Math.exp(-dt * 60)

    const useCalmGlide = this.isResting && pedalEarlyRelease && !isActivelySweeping
    const baseWristXZRate = useCalmGlide ? 18 : (pedalEarlyRelease ? 32 : 44)
    const baseWristRotRate = useCalmGlide ? 19 : (pedalEarlyRelease ? 28 : 36)
    const smoothWristXZ = 1 - Math.exp(-dt * lerp(baseWristXZRate, 16.5, poisedCalm))
    const smoothWrist = 1 - Math.exp(-dt * lerp(baseWristRotRate, 17.5, poisedCalm))
    const wristYRate = (!this.isResting && dyWrist < -0.22)
      ? 64
      : (dyWrist < -0.30
        ? 52
        : (dyWrist > 0.35
          ? 44
          : lerp(useCalmGlide ? 20 : (pedalEarlyRelease ? 30 : 38), 16.5, poisedCalm)))
    const smoothWristY = 1 - Math.exp(-dt * wristYRate)

    this.wristPos.x = lerp(this.wristPos.x, this.wristTargetPos.x, smoothWristXZ)
    this.wristPos.y = lerp(this.wristPos.y, this.wristTargetPos.y, smoothWristY)
    this.wristPos.z = lerp(this.wristPos.z, this.wristTargetPos.z, smoothWristXZ)
    this.root.position.copy(this.wristPos)

    // Subtle overhead perspective depth cue under the OrthographicCamera:
    // strictly 1.000x when any finger is pressing a key (zero horizontal key drift),
    // smoothly enlarges toward the viewer as the hand lifts up into climax wind-ups / leaps.
    let maxPressDepth = 0
    for (let k = 0; k < 5; k++) {
      if (this.fingerStates[k].pressDepth > maxPressDepth) maxPressDepth = this.fingerStates[k].pressDepth
    }
    const keybedWristY = 4.25 * this.handSize
    const elevationAboveKeys = Math.max(0, this.wristPos.y - keybedWristY)
    const airborneFactor = 1 - smoothstep(maxPressDepth / 0.35)
    const depthScaleBoost = 1 + clamp(elevationAboveKeys / 58, 0, 0.165) * airborneFactor
    this.scaleGroup.scale.setScalar(this.handSize * depthScaleBoost)

    this.wristRot.x = lerp(this.wristRot.x, this.wristTargetRot.x, smoothWrist)
    this.wristRot.y = lerp(this.wristRot.y, this.wristTargetRot.y, smoothWrist)
    this.wristRot.z = lerp(this.wristRot.z, this.wristTargetRot.z, smoothWrist)
    this.palmGroup.rotation.copy(this.wristRot)

    const torsoLeanX = clamp(this.wristPos.x * 0.14, -7.0, 7.0)
    const shoulderX = this.dir * 29 + torsoLeanX
    const exactShoulderYaw = Math.atan2(-(this.wristPos.x - shoulderX), Math.max(24.0, 54.0 - this.wristPos.z))
    const desiredArmYaw = clamp(exactShoulderYaw * 0.70, -0.62, 0.62)
    const targetRelYaw = clamp(desiredArmYaw - this.wristRot.y, -0.34, 0.34)
    const smoothArm = 1 - Math.exp(-dt * 16)
    this.forearmCrossYaw = lerp(this.forearmCrossYaw, targetRelYaw, smoothArm)
    this.forearmCrossPitch = lerp(this.forearmCrossPitch, this.forearmCrossPitchTarget, smoothArm)
    const relPitch = clamp(-(this.wristRot.x - 0.14) * 0.62, -0.16, 0.34) + this.forearmCrossPitch

    this.armGroup.rotation.set(this.wristRot.x + relPitch, this.wristRot.y + this.forearmCrossYaw, this.wristRot.z)
    if (this.forearmRig) {
      _pivotTmp.copy(this.forearmRig.wristPivotPalm).applyEuler(this.wristRot)
      _pivotRotTmp.copy(this.forearmRig.wristPivotPalm).applyEuler(this.armGroup.rotation)
      this.armGroup.position.copy(_pivotTmp).sub(_pivotRotTmp)

      _forearmRelEuler.set(relPitch, this.forearmCrossYaw, 0, 'YXZ')
      _qDelta0.setFromEuler(_forearmRelEuler)
      _qNew0.copy(_qDelta0).multiply(this.forearmRig.forearmRestWorldQuat)
      this.forearmRig.forearmBone.quaternion.copy(this.forearmRig.parentInvWorldQuat).multiply(_qNew0)
    }

    this.thumbTuck = lerp(this.thumbTuck, this.thumbTuckTarget, smoothWrist)
    const thumbHasTarget = this.fingerStates[0].targetMidi !== null
    const retractTarget = thumbHasTarget ? 0 : this.thumbRetractTarget
    const retractRate = thumbHasTarget ? 16 : retractTarget > this.thumbRetract ? 11 : 5
    this.thumbRetract = lerp(this.thumbRetract, retractTarget, 1 - Math.exp(-dt * retractRate))

    if (!this.loaded) return maxDelta

    const padRadiusFinger = FINGERTIP_PAD_RADIUS * this.handSize
    const padRadiusThumb = THUMB_PAD_RADIUS * this.handSize
    this.root.updateMatrixWorld(true)
    updateWorldInverse(this.palmGroup.matrixWorld, this.palmWorldInverse)
    _thumbStraightForward.set(0, 0, -1).transformDirection(this.palmWorldInverse)
    this.thumbStraightYawLocal = computeVecYawXZ(_thumbStraightForward.x, _thumbStraightForward.z)

    const thumbSt = this.fingerStates[0]
    const thumbKey = (thumbSt.targetMidi !== null && keysMap.has(thumbSt.targetMidi)) ? keysMap.get(thumbSt.targetMidi) : null
    const thumbWhiteAlignTarget = computeWhiteThumbAlignTarget(
      !!thumbKey,
      !!thumbKey?.isBlack,
      thumbSt.active,
      thumbSt.pressDepth,
      thumbSt.hoverLift,
      this.thumbTuck,
    )
    this.thumbWhiteAlign = lerp(
      this.thumbWhiteAlign,
      thumbWhiteAlignTarget,
      (thumbSt.active || thumbWhiteAlignTarget > this.thumbWhiteAlign) ? smoothStrike : smoothFast,
    )

    const activeTargetX: (number | null)[] = [null, null, null, null, null]
    for (let a = 0; a < 5; a++) {
      const stA = this.fingerStates[a]
      if (stA.active && stA.targetMidi !== null) {
        const kA = keysMap.get(stA.targetMidi)
        if (!kA) continue
        const reachZA = a === 0
          ? this.fingerRigs[a].idealReachZ
          : this.fingerRigs[a].idealReachZ * lerp(1.26, 1.00, restFingerCurl)
        const sXZ = computeNaturalStrikeXZ(kA, a, this.wristPos.z, reachZA, this.handSize, this.strikeScratch)
        activeTargetX[a] = sXZ.x
      }
    }

    for (let i = 0; i < 5; i++) {
      const st = this.fingerStates[i]
      const rig = this.fingerRigs[i]
      const b0 = rig.bones[0], b1 = rig.bones[1], b2 = rig.bones[2], bTip = rig.tipBone
      if (!b0 || !b1 || !b2 || !bTip) continue

      const targetWorld = this.targetWorlds[i]
      let sympPress = 0
      if (i === 0 && this.thumbTuck > 0.12 && !st.active && this.thumbTuckTargetWorld) {
        const restThumb = targetWorld.set(
          this.wristPos.x + rig.restX * this.handSize,
          padRadiusThumb + 0.9,
          this.wristPos.z - rig.idealReachZ * this.handSize,
        )
        restThumb.lerp(this.thumbTuckTargetWorld, smoothstep(this.thumbTuck))
        const floorY = getKeyboardSurfaceYAt(keyboardSurface, targetWorld.x, targetWorld.z) + padRadiusThumb + 0.35
        targetWorld.y = Math.max(targetWorld.y, floorY)
      } else if (st.targetMidi !== null && keysMap.has(st.targetMidi)) {
        const k = keysMap.get(st.targetMidi)!
        const keyTravel = k.isBlack ? 1.12 : 1.45
        const padR = i === 0 ? padRadiusThumb : padRadiusFinger
        const desiredSurfY = k.yTop - st.pressDepth * keyTravel
        const yTarget = desiredSurfY + padR + (1 - st.pressDepth) * st.hoverLift
        const strikeReachZ = i === 0
          ? rig.idealReachZ
          : rig.idealReachZ * lerp(1.26, 1.00, restFingerCurl)
        const strikeXZ = computeNaturalStrikeXZ(k, i, this.wristPos.z, strikeReachZ, this.handSize, this.strikeScratch)
        const thumbInwardPadOffset = (i === 0 && !k.isBlack) ? this.dir * 0.42 * this.handSize : 0
        targetWorld.set(strikeXZ.x + thumbInwardPadOffset, yTarget, strikeXZ.z)
      } else {
        const restTarget = calculateRestHandTarget(
          {
            wristX: this.wristPos.x,
            wristY: this.wristPos.y,
            wristZ: this.wristPos.z,
            handSize: this.handSize,
            direction: this.dir,
            indexRestX: this.wristPos.x + this.fingerRigs[1].restX * this.handSize,
            fingerIndex: i,
            restX: i === 0 ? rig.restX * lerp(0.78, 0.68, restFingerCurl) : rig.restX,
            idealReachZ: i === 0
              ? rig.idealReachZ * lerp(1.06, 0.99, restFingerCurl)
              : rig.idealReachZ * lerp(1.19, 1.02, restFingerCurl),
            thumbRetract: this.thumbRetract,
            hoverLift: i === 0 ? st.hoverLift : st.hoverLift + lerp(0.85, 0.0, restFingerCurl),
            dodgeX: st.dodgeX,
            dodgeY: st.dodgeY,
            dodgeZ: st.dodgeZ,
            activeTargetX,
            phraseFloat: this.phraseFloat,
          },
          (x, z) => getKeyboardSurfaceYAt(keyboardSurface, x, z),
          i === 0 ? padRadiusThumb : padRadiusFinger,
        )
        let sympPull = 0
        for (let a = 0; a < 5; a++) {
          if (a === i) continue
          const depthA = this.fingerStates[a].pressDepth
          if (depthA <= 0.02) continue
          const distF = Math.abs(a - i)
          let weight = 0
          if (i === 0 || a === 0) weight = distF === 1 ? 0.12 : 0
          else if (distF === 1) weight = (i === 3 || a === 3) ? 0.46 : 0.30
          else if (distF === 2) weight = 0.14
          const contrib = depthA * weight
          if (contrib > sympPull) sympPull = contrib
        }
        const padR = i === 0 ? padRadiusThumb : padRadiusFinger
        const safeFloorY = getKeyboardSurfaceYAt(keyboardSurface, restTarget.x, restTarget.z) + padR + 0.38
        const sympY = Math.max(safeFloorY, restTarget.y - sympPull * 1.15 * this.handSize)
        sympPress = sympPull * 0.32
        targetWorld.set(restTarget.x, sympY, restTarget.z)
      }

      const ik = this.solveFingerIK(i, targetWorld, Math.max(st.pressDepth, sympPress), i === 0 ? this.thumbTuck : 0, i === 0 && !st.active ? this.thumbRetract : 0, restFingerCurl)
      const sJoint = st.active ? smoothStrike : (st.targetMidi !== null ? smoothFast : smoothIdle)

      maxDelta = Math.max(
        maxDelta,
        Math.abs(ik.yaw - st.curYaw),
        Math.abs(ik.a1 - st.curA1),
        Math.abs(ik.a2 - st.curA2),
        Math.abs(ik.a3 - st.curA3),
      )

      st.curYaw = lerp(st.curYaw, ik.yaw, sJoint)
      st.curA1 = lerp(st.curA1, ik.a1, sJoint)
      st.curA2 = lerp(st.curA2, ik.a2, sJoint)
      st.curA3 = lerp(st.curA3, ik.a3, sJoint)
    }

    for (let pass = 0; pass < 3; pass++) {
      for (let j = 1; j <= 3; j++) {
        const stA = this.fingerStates[j]
        const stB = this.fingerStates[j + 1]
        const minYawSep = (stA.active && stB.active) ? 0.02 : 0.095
        const signedSep = (stA.curYaw - stB.curYaw) * this.dir
        if (signedSep < minYawSep) {
          const fix = minYawSep - signedSep
          if (stA.active && !stB.active) stB.curYaw -= this.dir * fix
          else if (!stA.active && stB.active) stA.curYaw += this.dir * fix
          else {
            stA.curYaw += this.dir * fix * 0.5
            stB.curYaw -= this.dir * fix * 0.5
          }
        }
      }
    }

    for (let i = 0; i < 5; i++) {
      const st = this.fingerStates[i]
      const rig = this.fingerRigs[i]
      const b0 = rig.bones[0], b1 = rig.bones[1], b2 = rig.bones[2], bTip = rig.tipBone
      if (!b0 || !b1 || !b2 || !bTip) continue

      const computeFingerFK = () => {
        const retract = i === 0 && !st.active ? this.thumbRetract : 0
        const opposition = computeThumbOppositionRoll(this.dir, retract)
        let yawDelta0 = st.curYaw - rig.restYaw
        let yawDelta1 = yawDelta0
        let yawDelta2 = yawDelta0
        if (i === 0) {
          _qPitch.setFromAxisAngle(rig.restFlexAxis, st.curA3 - rig.restA3)
          _thumbPitchedVec3.copy(rig.restVec3).applyQuaternion(_qPitch)
          const thumbYawDeltas = computeThumbJointYawDeltas({
            dir: this.dir,
            curYaw: st.curYaw,
            restYaw: rig.restYaw,
            restYaw2: rig.restYaw2,
            pitchedYaw3: computeVecYawXZ(_thumbPitchedVec3.x, _thumbPitchedVec3.z),
            pressDepth: st.pressDepth,
            tuckAmt: this.thumbTuck,
            retractAmt: retract,
            whiteAlign: this.thumbWhiteAlign,
            straightYawLocal: this.thumbStraightYawLocal,
          })
          yawDelta0 = thumbYawDeltas.baseYawDelta
          yawDelta1 = thumbYawDeltas.yawDelta1
          yawDelta2 = thumbYawDeltas.yawDelta2
        }

        _qYaw.setFromAxisAngle(_upAxis, yawDelta0)
        _qPitch.setFromAxisAngle(rig.restFlexAxis, st.curA1 - rig.restA1)
        _qDelta0.copy(_qYaw).multiply(_qPitch)
        if (opposition) _qDelta0.multiply(_qThumbRoll.setFromAxisAngle(_thumbRollAxis.copy(rig.restVec1).normalize(), opposition))
        _qNew0.copy(_qDelta0).multiply(rig.restWorldQuats[0])

        _qYaw.setFromAxisAngle(_upAxis, yawDelta1)
        _qPitch.setFromAxisAngle(rig.restFlexAxis, st.curA2 - rig.restA2)
        _qDelta1.copy(_qYaw).multiply(_qPitch)
        if (opposition) _qDelta1.multiply(_qThumbRoll.setFromAxisAngle(_thumbRollAxis.copy(rig.restVec2).normalize(), opposition * 0.8))
        _qNew1.copy(_qDelta1).multiply(rig.restWorldQuats[1])

        _qYaw.setFromAxisAngle(_upAxis, yawDelta2)
        _qPitch.setFromAxisAngle(rig.restFlexAxis, st.curA3 - rig.restA3)
        _qDelta2.copy(_qYaw).multiply(_qPitch)
        if (opposition) _qDelta2.multiply(_qThumbRoll.setFromAxisAngle(_thumbRollAxis.copy(rig.restVec3).normalize(), opposition * 0.6))
        _qNew2.copy(_qDelta2).multiply(rig.restWorldQuats[2])

        _p1.copy(rig.restVec1).applyQuaternion(_qDelta0).add(rig.mcpPos)
        _p2.copy(rig.restVec2).applyQuaternion(_qDelta1).add(_p1)
        _pT.copy(rig.restVec3).applyQuaternion(_qDelta2).add(_p2)
      }

      computeFingerFK()

      this.tipWorldCheck.copy(_pT).applyMatrix4(this.palmGroup.matrixWorld)
      const activeKeyObj = (st.targetMidi !== null && keysMap.has(st.targetMidi)) ? keysMap.get(st.targetMidi) : null
      const keyFloorY = (activeKeyObj && st.active)
        ? (activeKeyObj.yTop - (activeKeyObj.isBlack ? 1.12 : 1.45))
        : getKeyboardSurfaceYAt(keyboardSurface, this.tipWorldCheck.x, this.tipWorldCheck.z)
      const minWorldY = keyFloorY + (i === 0 ? padRadiusThumb : padRadiusFinger) + (st.active ? 0.0 : 0.35)

      if (this.tipWorldCheck.y < minWorldY - 0.015) {
        const deficit = minWorldY - this.tipWorldCheck.y
        const effLen = Math.max(2.5, (rig.l1 + rig.l2 + rig.l3) * this.handSize)
        const liftRad = Math.asin(clamp(deficit / effLen, 0, 0.92))
        st.curA1 += liftRad
        st.curA2 += liftRad
        st.curA3 += liftRad
        computeFingerFK()
      }

      if (this.isFlatHierarchy) {
        b0.position.copy(rig.mcpPos).applyMatrix4(rig.palmToParentMats[0])
        b0.quaternion.copy(rig.palmToParentQuats[0]).multiply(_qNew0)
        b1.position.copy(_p1).applyMatrix4(rig.palmToParentMats[1])
        b1.quaternion.copy(rig.palmToParentQuats[1]).multiply(_qNew1)
        b2.position.copy(_p2).applyMatrix4(rig.palmToParentMats[2])
        b2.quaternion.copy(rig.palmToParentQuats[2]).multiply(_qNew2)
        bTip.position.copy(_pT).applyMatrix4(rig.palmToParentMats[3])
        bTip.quaternion.copy(rig.palmToParentQuats[3]).multiply(_qNew2)
      } else {
        b0.quaternion.copy(rig.palmToParentQuats[0]).multiply(_qNew0)
        _qInv0.copy(_qNew0).invert()
        b1.quaternion.copy(_qInv0).multiply(_qNew1)
        _qInv1.copy(_qNew1).invert()
        b2.quaternion.copy(_qInv1).multiply(_qNew2)
      }

      if (i === 3 && this.ringGroups.ringFinger.visible) {
        _ringPos.copy(rig.mcpPos).lerp(_p1, 0.68)
        _ringZ.copy(_p1).sub(rig.mcpPos).normalize()
        _ringX.crossVectors(_upAxis, _ringZ).normalize()
        _ringY.crossVectors(_ringZ, _ringX).normalize()
        _ringMat.makeBasis(_ringX, _ringY, _ringZ)
        _ringPos.addScaledVector(_ringY, 0.015)
        this.ringGroups.ringFinger.position.copy(_ringPos)
        this.ringGroups.ringFinger.quaternion.setFromRotationMatrix(_ringMat)
      }
      if (i === 1 && this.ringGroups.indexFinger.visible) {
        _ringPos.copy(rig.mcpPos).lerp(_p1, 0.68)
        _ringZ.copy(_p1).sub(rig.mcpPos).normalize()
        _ringX.crossVectors(_upAxis, _ringZ).normalize()
        _ringY.crossVectors(_ringZ, _ringX).normalize()
        _ringMat.makeBasis(_ringX, _ringY, _ringZ)
        _ringPos.addScaledVector(_ringY, 0.015)
        this.ringGroups.indexFinger.position.copy(_ringPos)
        this.ringGroups.indexFinger.quaternion.setFromRotationMatrix(_ringMat)
      }

      bTip.getWorldPosition(st.worldTip)
    }

    return maxDelta
  }

  dispose(): void {
    this.forearmRig?.disposeBakedTextures()
    this.forearmRig = null
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose()
      }
    })
    this.root.parent?.remove(this.root)
  }
}
