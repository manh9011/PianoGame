import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { KeyboardViewport } from '../render/keyboardRange'
import { CENTER_WHITE_X, createKeyboardLayout3d, WHITE_KEY_LEN, WHITE_KEY_PITCH, type Hand3dKey } from './pianoLayout3d'
import { createSkinTextures, type SkinTextureSet } from './skinAndMesh'
import { bakeStudioReflections, createHandMaterials, type HandMaterialPalette } from './accessories'
import { createHandChoreographer, planPedalYields, type ChoreographyRuntimeState, type HandChoreographer, type PedalYield } from './choreography'
import { resolveTwoHandInteraction } from './kinematics'
import { RiggedHand } from './riggedHand'
import {
  HAND3D_QUALITY_PROFILES,
  type Hand3dConfig,
  type Hand3dFingerRing,
  type Hand3dQualityProfile,
  type Hand3dSkinTone,
  type Hand3dWristAccessory,
  type HandChoreographyEvent,
  type HandChoreographyNoteItem,
  type HandPedalEvent,
} from './types'

export interface Hand3dViewportMetrics {
  canvasWidth: number
  keyboardHeight: number
  topBleedPx: number
  bottomApronPx: number
  keyboardViewport: KeyboardViewport
}

export interface Hand3dFrameInput {
  beat: number
  secPerBeat: number
  pedalSustain: number
  showLeft: boolean
  showRight: boolean
  isPlaying: boolean
  waitGuideLeft?: readonly HandChoreographyNoteItem[] | null
  waitGuideRight?: readonly HandChoreographyNoteItem[] | null
}

export interface Hand3dEngineOptions {
  canvas: HTMLCanvasElement
  baseUrl: string
  config: Hand3dConfig
  pixelRatioCap?: number
  onReady?: () => void
  onError?: (error: Error) => void
}

export class Hand3dEngine {
  private readonly canvas: HTMLCanvasElement
  private readonly baseUrl: string
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene: THREE.Scene
  private readonly camera: THREE.OrthographicCamera
  private readonly pmremGenerator: THREE.PMREMGenerator
  private readonly envRT: THREE.WebGLRenderTarget
  private readonly layout = createKeyboardLayout3d()
  private readonly mats: HandMaterialPalette
  private readonly shadowCatcher: THREE.Mesh
  private readonly leftHand: RiggedHand
  private readonly rightHand: RiggedHand
  private readonly choreographer: HandChoreographer
  private readonly activeKeys = new Set<Hand3dKey>()
  private readonly movingKeys = new Set<Hand3dKey>()
  private readonly runtimeState: ChoreographyRuntimeState
  private readonly qualityProfile: Hand3dQualityProfile

  private skinTextures: SkinTextureSet
  private config: Hand3dConfig
  private events: readonly HandChoreographyEvent[] = []
  private pedalYields = new Map<HandChoreographyEvent, PedalYield>()
  private lastViewport: Hand3dViewportMetrics | null = null
  private lastBeat = Number.NaN
  private pixelRatioCap: number
  private disposed = false
  private loadedCount = 0
  private readyNotified = false
  private needsRender = true
  private onReady?: () => void
  private onError?: (error: Error) => void
  private contextLost = false

  private readonly handleContextLost = (event: Event) => {
    event.preventDefault()
    this.contextLost = true
  }

  private readonly handleContextRestored = () => {
    this.contextLost = false
    this.needsRender = true
  }

  constructor(options: Hand3dEngineOptions) {
    this.canvas = options.canvas
    this.baseUrl = options.baseUrl.endsWith('/') ? options.baseUrl : `${options.baseUrl}/`
    this.config = { ...options.config }
    this.qualityProfile = HAND3D_QUALITY_PROFILES[this.config.quality] ?? HAND3D_QUALITY_PROFILES.balanced
    this.pixelRatioCap = options.pixelRatioCap !== undefined
      ? Math.min(options.pixelRatioCap, this.qualityProfile.pixelRatioCap)
      : this.qualityProfile.pixelRatioCap
    this.onReady = options.onReady
    this.onError = options.onError

    this.scene = new THREE.Scene()
    this.camera = new THREE.OrthographicCamera(-60, 60, 15, -15, 0.5, 400)

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      alpha: true,
      premultipliedAlpha: true,
      antialias: this.qualityProfile.antialias,
      powerPreference: 'high-performance',
    })
    this.renderer.setClearColor(0x000000, 0)
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 0.91
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.pixelRatioCap))

    this.canvas.addEventListener('webglcontextlost', this.handleContextLost)
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored)

    // Exact vpiano-3d-vue Studio lighting preset (3800K warm studio key, dome slot 5_1, env=1.05, fill=0.48, rim=0.85)
    const studioKeyColor = new THREE.Color('#ffc99d')
    const envIntensity = 1.05

    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer)
    this.envRT = bakeStudioReflections(this.pmremGenerator, studioKeyColor)
    this.scene.environment = this.envRT.texture

    // HemisphereLight irradiance in Three r188 matches r128 directly (no PI multiplier)
    const hemiSky = studioKeyColor.clone().lerp(new THREE.Color('#ebf4ff'), 0.7)
    const hemiGround = new THREE.Color().setRGB(0.31, 0.21, 0.18)
    const hemiLight = new THREE.HemisphereLight(hemiSky, hemiGround, 0.16 * envIntensity)
    this.scene.add(hemiLight)

    // Primary studio dome key light (slot 5_1: az=225deg front-left, el=52deg) with crisp hand & keybed shadows
    const keyLight = new THREE.DirectionalLight(studioKeyColor, 1.45 * Math.PI)
    keyLight.position.set(-111, 201, 115)
    keyLight.target.position.set(0, 0, 4)
    keyLight.castShadow = true
    keyLight.shadow.mapSize.width = this.qualityProfile.shadowMapSize
    keyLight.shadow.mapSize.height = this.qualityProfile.shadowMapSize
    keyLight.shadow.camera.near = 110
    keyLight.shadow.camera.far = 360
    keyLight.shadow.camera.left = -78
    keyLight.shadow.camera.right = 78
    keyLight.shadow.camera.top = 54
    keyLight.shadow.camera.bottom = -54
    keyLight.shadow.bias = -0.00024
    keyLight.shadow.normalBias = 0.07
    keyLight.shadow.radius = 2.4
    this.scene.add(keyLight)
    this.scene.add(keyLight.target)

    // Transparent shadow-only keybed plane so lifting the hand visibly separates its cast shadow on the 2D keys
    const shadowCatcherGeo = new THREE.PlaneGeometry(52 * WHITE_KEY_PITCH + 10, WHITE_KEY_LEN)
    const shadowCatcherMat = new THREE.ShadowMaterial({
      color: 0x000000,
      opacity: 0.32,
      transparent: true,
      depthWrite: false,
    })
    this.shadowCatcher = new THREE.Mesh(shadowCatcherGeo, shadowCatcherMat)
    this.shadowCatcher.rotation.x = -Math.PI / 2
    this.shadowCatcher.position.set(0, -0.04, 0)
    this.shadowCatcher.receiveShadow = true
    this.shadowCatcher.castShadow = false
    this.shadowCatcher.renderOrder = -1
    this.scene.add(this.shadowCatcher)

    const fillLight = new THREE.DirectionalLight(new THREE.Color().setRGB(0.67, 0.8, 1), 0.48 * 0.45 * envIntensity * Math.PI)
    fillLight.position.set(48, 18, 15)
    this.scene.add(fillLight)

    const rimColor = studioKeyColor.clone().lerp(new THREE.Color('#fffdfa'), 0.32)
    const rimLight = new THREE.DirectionalLight(rimColor, 0.85 * 0.36 * envIntensity * Math.PI)
    rimLight.position.set(22, 18, -46)
    this.scene.add(rimLight)

    this.skinTextures = createSkinTextures(this.config.skinTone, this.qualityProfile.skinTextureSize)
    this.mats = createHandMaterials(this.skinTextures)

    const c4X = this.layout.c4Key?.x ?? 0
    this.leftHand = new RiggedHand('left', this.scene, this.mats, c4X)
    this.rightHand = new RiggedHand('right', this.scene, this.mats, c4X)

    this.runtimeState = {
      handSize: this.config.handScale,
      dynamics: this.config.dynamics,
      showBothHands: true,
      pedalSustain: 0,
      pedalEarlyRelease: false,
      restFingerCurl: this.config.restFingerCurl,
    }

    this.choreographer = createHandChoreographer({
      state: this.runtimeState,
      keysMap: this.layout.keysMap,
      c4Key: this.layout.c4Key,
      accumulateTargetPress: (key, value) => {
        if (value > key.targetPress) {
          key.targetPress = value
          this.activeKeys.add(key)
          this.movingKeys.add(key)
        }
      },
      pedalYield: (ev) => this.pedalYields.get(ev),
    })

    this.applyAppearanceConfig(this.config, true)
    this.loadHandModels()
  }

  private loadHandModels(): void {
    const loader = new GLTFLoader()
    const loadOne = (side: 'left' | 'right', hand: RiggedHand) => {
      const url = `${this.baseUrl}models/hands/${side}.glb`
      loader.load(
        url,
        (gltf) => {
          if (this.disposed) return
          hand.attachGLTF(gltf.scene, this.skinTextures, this.qualityProfile)
          hand.setHandSize(this.config.handScale)
          hand.setWristAccessory(this.config.wristAccessory)
          hand.setFingerRing(this.config.fingerRing)
          this.loadedCount += 1
          this.needsRender = true
          if (this.loadedCount >= 2 && !this.readyNotified) {
            this.readyNotified = true
            this.onReady?.()
          }
        },
        undefined,
        (err) => {
          if (this.disposed) return
          const error = err instanceof Error ? err : new Error(`Failed to load ${url}`)
          console.error('[Hand3dEngine]', error)
          this.onError?.(error)
        },
      )
    }
    loadOne('left', this.leftHand)
    loadOne('right', this.rightHand)
  }

  setSongChoreography(
    events: readonly HandChoreographyEvent[],
    pedalEvents: readonly HandPedalEvent[],
    avgSecPerBeat: number,
  ): void {
    this.events = events
    this.pedalYields = planPedalYields(
      events,
      this.layout.keysMap,
      this.config.handScale,
      Math.max(0.12, avgSecPerBeat),
      pedalEvents,
    )
    this.choreographer.reset(this.leftHand)
    this.choreographer.reset(this.rightHand)
    this.needsRender = true
  }

  updateConfig(next: Hand3dConfig): void {
    const skinChanged = next.skinTone !== this.config.skinTone
    const tiltChanged = next.cameraTiltDeg !== this.config.cameraTiltDeg
    this.config = { ...next }
    this.applyAppearanceConfig(next, false)
    if (skinChanged) this.updateSkinTone(next.skinTone)
    if (tiltChanged && this.lastViewport) this.resize(this.lastViewport)
    this.needsRender = true
  }

  private applyAppearanceConfig(cfg: Hand3dConfig, initial: boolean): void {
    this.runtimeState.handSize = cfg.handScale
    this.runtimeState.dynamics = cfg.dynamics
    this.runtimeState.restFingerCurl = cfg.restFingerCurl
    this.leftHand.setHandSize(cfg.handScale)
    this.rightHand.setHandSize(cfg.handScale)
    this.leftHand.setWristAccessory(cfg.wristAccessory)
    this.rightHand.setWristAccessory(cfg.wristAccessory)
    this.leftHand.setFingerRing(cfg.fingerRing)
    this.rightHand.setFingerRing(cfg.fingerRing)
    if (!initial) this.needsRender = true
  }

  private updateSkinTone(tone: Hand3dSkinTone): void {
    const next = createSkinTextures(tone, this.qualityProfile.skinTextureSize)
    this.skinTextures.map.dispose()
    this.skinTextures.bumpMap.dispose()
    this.skinTextures.roughnessMap.dispose()
    this.skinTextures = next
    this.mats.skinMaterial.map = next.map
    this.mats.skinMaterial.bumpMap = next.bumpMap
    this.mats.skinMaterial.roughnessMap = next.roughnessMap
    this.mats.skinMaterial.needsUpdate = true
    this.leftHand.repaintSkin(next)
    this.rightHand.repaintSkin(next)
    this.needsRender = true
  }

  setAccessory(acc: Hand3dWristAccessory): void {
    this.config.wristAccessory = acc
    this.leftHand.setWristAccessory(acc)
    this.rightHand.setWristAccessory(acc)
    this.needsRender = true
  }

  setRing(ring: Hand3dFingerRing): void {
    this.config.fingerRing = ring
    this.leftHand.setFingerRing(ring)
    this.rightHand.setFingerRing(ring)
    this.needsRender = true
  }

  /**
   * Align the OrthographicCamera pixel-for-pixel with PianoKeyboard's 2D layout.
   * X axis is strictly orthographic across all 88 keys (zero parallax error at any tilt or zoom);
   * Y/Z maps hit-line (z = -7.5cm) to yPx = topBleedPx and white-key front edge (z = +7.5cm) to topBleedPx + keyboardHeight.
   */
  resize(metrics: Hand3dViewportMetrics): void {
    if (this.disposed) return
    const { canvasWidth, keyboardHeight, topBleedPx, bottomApronPx, keyboardViewport } = metrics
    if (canvasWidth < 1 || keyboardHeight < 1) return

    this.lastViewport = {
      canvasWidth,
      keyboardHeight,
      topBleedPx,
      bottomApronPx,
      keyboardViewport: { ...keyboardViewport },
    }

    const totalHeight = Math.max(1, Math.round(topBleedPx + keyboardHeight + bottomApronPx))
    const width = Math.max(1, Math.round(canvasWidth))

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.pixelRatioCap))
    this.renderer.setSize(width, totalHeight, false)

    const worldLeft = (keyboardViewport.startWhiteX - CENTER_WHITE_X) * WHITE_KEY_PITCH
    const worldRight = (keyboardViewport.startWhiteX + keyboardViewport.whiteKeyCount - CENTER_WHITE_X) * WHITE_KEY_PITCH
    const camCenterX = (worldLeft + worldRight) * 0.5
    const halfW = (worldRight - worldLeft) * 0.5

    const tiltRad = (this.config.cameraTiltDeg * Math.PI) / 180
    const cosT = Math.cos(tiltRad)
    const sinT = Math.sin(tiltRad)

    const halfKeyCamY = (WHITE_KEY_LEN * 0.5) * cosT
    const camUnitsPerPxY = (WHITE_KEY_LEN * cosT) / keyboardHeight

    this.camera.left = -halfW
    this.camera.right = halfW
    this.camera.top = halfKeyCamY + topBleedPx * camUnitsPerPxY
    this.camera.bottom = -halfKeyCamY - bottomApronPx * camUnitsPerPxY
    this.camera.near = 0.5
    this.camera.far = 360

    const dist = 120
    this.camera.position.set(camCenterX, dist * cosT, dist * sinT)
    this.camera.up.set(0, sinT, -cosT)
    this.camera.lookAt(camCenterX, 0, 0)
    this.camera.updateProjectionMatrix()
    this.needsRender = true
  }

  requestRender(): void {
    this.needsRender = true
  }

  step(dt: number, frame: Hand3dFrameInput): void {
    if (this.disposed || this.contextLost) return

    const clampedDt = Math.min(Math.max(dt, 0.001), 0.05)
    const jumped = Number.isFinite(this.lastBeat) && Math.abs(frame.beat - this.lastBeat) > 1.5
    this.lastBeat = frame.beat

    for (const key of this.activeKeys) {
      key.targetPress = 0
      this.movingKeys.add(key)
    }
    this.activeKeys.clear()

    this.runtimeState.pedalSustain = frame.pedalSustain
    this.runtimeState.showBothHands = frame.showLeft && frame.showRight

    this.leftHand.setVisible(frame.showLeft)
    this.rightHand.setVisible(frame.showRight)

    if (frame.showLeft) {
      this.choreographer.evaluate(
        this.leftHand,
        'left',
        this.events,
        frame.beat,
        frame.secPerBeat,
        frame.waitGuideLeft,
      )
    }
    if (frame.showRight) {
      this.choreographer.evaluate(
        this.rightHand,
        'right',
        this.events,
        frame.beat,
        frame.secPerBeat,
        frame.waitGuideRight,
      )
    }

    resolveTwoHandInteraction(
      this.leftHand,
      this.rightHand,
      frame.showLeft && frame.showRight,
      this.config.handScale,
    )

    if (jumped) {
      if (frame.showLeft) {
        this.leftHand.wristPos.copy(this.leftHand.wristTargetPos)
        this.leftHand.wristRot.copy(this.leftHand.wristTargetRot)
      }
      if (frame.showRight) {
        this.rightHand.wristPos.copy(this.rightHand.wristTargetPos)
        this.rightHand.wristRot.copy(this.rightHand.wristTargetRot)
      }
      this.needsRender = true
    }

    const pressSmooth = 1 - Math.exp(-clampedDt * 28)
    let keyDelta = 0
    for (const key of this.movingKeys) {
      const diff = Math.abs(key.targetPress - key.pressAmt)
      if (diff > 1e-4) {
        key.pressAmt += (key.targetPress - key.pressAmt) * pressSmooth
        if (diff > keyDelta) keyDelta = diff
      } else {
        key.pressAmt = key.targetPress
        if (key.targetPress === 0) this.movingKeys.delete(key)
      }
    }

    const substeps = jumped ? 4 : 1
    let leftDelta = 0
    let rightDelta = 0
    for (let s = 0; s < substeps; s++) {
      const stepDt = jumped ? 0.032 : clampedDt
      leftDelta = frame.showLeft
        ? this.leftHand.update(stepDt, this.layout.keysMap, this.layout.surface, this.config.restFingerCurl, this.runtimeState.pedalEarlyRelease)
        : 0
      rightDelta = frame.showRight
        ? this.rightHand.update(stepDt, this.layout.keysMap, this.layout.surface, this.config.restFingerCurl, this.runtimeState.pedalEarlyRelease)
        : 0
    }

    const maxMotion = Math.max(leftDelta, rightDelta, keyDelta)
    if (frame.isPlaying || maxMotion > 0.0025 || this.needsRender) {
      this.renderer.render(this.scene, this.camera)
      this.needsRender = false
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost)
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored)
    this.leftHand.dispose()
    this.rightHand.dispose()
    this.shadowCatcher.geometry.dispose()
    ;(this.shadowCatcher.material as THREE.Material).dispose()
    this.mats.dispose()
    this.skinTextures.map.dispose()
    this.skinTextures.bumpMap.dispose()
    this.skinTextures.roughnessMap.dispose()
    this.envRT.dispose()
    this.pmremGenerator.dispose()
    this.renderer.dispose()
  }
}
