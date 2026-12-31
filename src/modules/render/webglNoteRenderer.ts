import * as THREE from 'three'
import type { ThemeFallingNoteStyle } from '../theme/themeTypes'
import { getSurfacePatternCanvas } from './surfacePatterns'
import { Caustics, isCausticsSupported } from './notefall/caustics'
import { CrystalLight } from './notefall/crystalLight'
import { makeCrystalNormal } from './notefall/crystalNormal'
import { makeHammeredNormal } from './notefall/hammeredNormal'
import { LightsPattern } from './notefall/lightsPattern'
import {
  hashNoteSeed,
  resolveNoteShaderProfile,
  resolveShaderNoteTint,
  type NoteBumpKind,
  type NotePatternKind,
} from './notefall/noteLookProfiles'
import { NOTE_FRAGMENT_SHADER, NOTE_VERTEX_SHADER } from './notefall/noteShader'
import { makeScalesMaps, SilkTexture, type RealisticMaps } from './notefall/realistic'

export interface WebGLNoteInstance {
  id: string
  x: number
  rawTopY: number
  width: number
  rawHeight: number
  color: string
  blackKey: boolean
  alpha?: number
}

export interface WebGLNoteRenderRequest {
  logicalWidth: number
  logicalHeight: number
  pixelRatio: number
  unitPx: number
  scrollPx: number
  clipMinYCss: number
  clipMaxYCss: number
  notes: readonly WebGLNoteInstance[]
  theme: Partial<ThemeFallingNoteStyle> | undefined
  glowColor?: string
  overlayImage?: HTMLImageElement | null
  overlayImageKey?: string
  reduceAnimations?: boolean
}

function makeConstantTexture(r: number, g: number, b: number, a = 255): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([r, g, b, a]), 1, 1)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.needsUpdate = true
  return tex
}

function setLightDir(target: THREE.Vector3, azimuthDeg: number, elevationDeg: number): void {
  const az = (azimuthDeg * Math.PI) / 180
  const el = (elevationDeg * Math.PI) / 180
  const cosEl = Math.cos(el)
  target.set(Math.sin(az) * cosEl, Math.cos(az) * cosEl * 0.55 + Math.sin(el) * 0.25, Math.sin(el) + 0.35).normalize()
}

function createUniforms(
  flatNormal: THREE.Texture,
  greyPattern: THREE.Texture,
  whiteTex: THREE.Texture,
  blackTex: THREE.Texture,
  transparentTex: THREE.Texture,
): Record<string, THREE.IUniform> {
  return {
    uMargin: { value: 2 },
    uOpacity: { value: 1 },
    uRadius: { value: 5 },
    uClipMinY: { value: 0 },
    uClipMaxY: { value: 1000 },

    uMaterial: { value: 3 },
    uShape: { value: 0 },
    uUnit: { value: 20 },
    uBevelW: { value: 4 },
    uBevelD: { value: 1.5 },
    uBevelProfile: { value: 0 },
    uBevelSoft: { value: 0.5 },
    uBevelReflect: { value: 1 },
    uRimShade: { value: 0 },
    uRimFade: { value: 1 },
    uKey: { value: new THREE.Vector3(-0.3, 0.4, 0.85).normalize() },
    uFill: { value: new THREE.Vector3(0.3, -0.4, 0.85).normalize() },
    uKeyI: { value: 0.55 },
    uFillI: { value: 0.15 },
    uAmbient: { value: 0.12 },
    uReflect: { value: 1 },
    uTransparency: { value: 0 },
    uSaturation: { value: 1 },
    uSheen: { value: 0.35 },

    uPattern: { value: greyPattern },
    uPatternTile: { value: 500 },
    uContrast: { value: 1.5 },
    uBrightness: { value: 0.25 },
    uLock: { value: 0.85 },
    uDistort: { value: 0.15 },
    uPatternAmount: { value: 1 },
    uDriftX: { value: 0 },

    uNoteTex: { value: whiteTex },
    uNoteTexAmount: { value: 0 },
    uNoteTexTile: { value: 120 },

    uAlbedoMap: { value: whiteTex },
    uGlossMap: { value: whiteTex },
    uEmissiveMap: { value: blackTex },
    uAlbedoGain: { value: 1.6 },
    uSpecular: { value: 0.5 },
    uEmission: { value: 0 },
    uSurfaceContrast: { value: 1 },
    uBumpZEnc: { value: 0 },
    uKnee: { value: 0 },
    uKneeSoft: { value: 0.3 },
    uRibbon: { value: 0 },

    uBump: { value: flatNormal },
    uBumpTile: { value: 200 },
    uBumpDepth: { value: 0 },
    uBumpSoft: { value: 0 },
    uMelt: { value: 0 },
    uScatter: { value: 1 },
    uFacetEdges: { value: 0 },
    uFacetMap: { value: 0 },
    uScroll: { value: 0 },
    uTime: { value: 0 },

    uCloud: { value: 0 },
    uCloudTile: { value: 60 },
    uCloudSoft: { value: 0.6 },
    uCloudClear: { value: 0 },

    uHighlight: { value: 0 },
    uHighlightThr: { value: 0.7 },
    uHighlightSoft: { value: 0.45 },

    uFrost: { value: 0 },
    uFrostGrain: { value: 0 },
    uFrostTile: { value: 1 },
    uFrostVeil: { value: 0 },

    uBandW: { value: 0 },
    uBandBright: { value: 1 },
    uBandBlend: { value: 0 },
    uBandColor: { value: new THREE.Vector3(1, 1, 1) },
    uGapW: { value: 0 },
    uGapDark: { value: 0 },

    uAuroraAmount: { value: 0 },
    uAuroraScale: { value: 110 },
    uAngledInteriorAlpha: { value: 0 },

    u2dRimW: { value: 4 },
    u2dRimTilt: { value: 1.0 },
    u2dGloss: { value: 0.14 },
    u2dGlossPow: { value: 24 },
    u2dExposure: { value: 1.62 },
    u2dWhiten: { value: 0.52 },
    u2dWhitenStart: { value: 0.68 },
    u2dKeySplit: { value: 0.04 },
    u2dFill: { value: new THREE.Vector3(0.4, -0.4, 0.8).normalize() },
    u2dShimmer: { value: 0 },
    u2dShimmerGain: { value: 1.15 },
    u2dShimmerCell: { value: 50 },
    u2dShimmerSpeed: { value: 0.5 },
    u2dOutline: { value: 2 },
    u2dOutW: { value: 1 },
    u2dOutTint: { value: 0.35 },
    u2dOutShade: { value: 0.32 },
    u2dOutGrey: { value: 0.08 },
    u2dOutBright: { value: 0.85 },

    uSurfPat: { value: transparentTex },
    uSurfPatOpacity: { value: 0 },
    uSurfPatTilePx: { value: 64 },

    uOverlayTex: { value: transparentTex },
    uOverlayOpacity: { value: 0 },
    uOverlayAspect: { value: 1 },

    uBorderW: { value: 0 },
    uBorderColor: { value: new THREE.Vector4(1, 1, 1, 0.5) },

    uGlowStrength: { value: 0 },
    uGlowR: { value: 8 },
    uGlowTail: { value: 0.35 },
    uGlowWhiten: { value: 0.25 },
    uUseCustomGlowColor: { value: 0 },
    uGlowColor: { value: new THREE.Vector3(1, 1, 1) },
  }
}

export class WebGLNoteRenderer {
  private canvas: HTMLCanvasElement
  private renderer: THREE.WebGLRenderer
  private available = true
  private canvasW = 0
  private canvasH = 0

  private camera = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1)
  private bodyScene = new THREE.Scene()
  private glowScene = new THREE.Scene()

  private geometry: THREE.InstancedBufferGeometry
  private capacity = 512
  private rectData: Float32Array
  private seedData: Float32Array
  private tintData: Float32Array
  private rectAttr: THREE.InstancedBufferAttribute
  private seedAttr: THREE.InstancedBufferAttribute
  private tintAttr: THREE.InstancedBufferAttribute

  private uniforms: Record<string, THREE.IUniform>
  private bodyMat: THREE.ShaderMaterial
  private glowMat: THREE.ShaderMaterial

  private flatNormal: THREE.DataTexture
  private greyPattern: THREE.DataTexture
  private whiteTex: THREE.DataTexture
  private blackTex: THREE.DataTexture
  private transparentTex: THREE.DataTexture

  private crystalLight: CrystalLight | null = null
  private lightsPattern: LightsPattern | null = null
  private caustics: Caustics | null = null
  private causticsFailed = false
  private crystalNormal: THREE.Texture | null = null
  private castNormal: THREE.Texture | null = null
  private scalesMaps: RealisticMaps | null = null
  private silkTexture: SilkTexture | null = null

  private surfPatKey = ''
  private surfPatTex: THREE.CanvasTexture | null = null
  private surfPatTileSize = 64

  private overlayKey = ''
  private overlayTex: THREE.Texture | null = null
  private overlayAspect = 1

  private lastTickMs = 0
  private animTime = 0
  private driftX = 0

  constructor() {
    this.canvas = document.createElement('canvas')
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      premultipliedAlpha: true,
    })
    if (!this.renderer.capabilities.isWebGL2) {
      this.available = false
      this.renderer.dispose()
      throw new Error('WebGL2 is required for falling-note shaders')
    }
    this.renderer.setPixelRatio(1)
    this.renderer.autoClear = false

    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault()
      this.available = false
    })

    this.flatNormal = makeConstantTexture(128, 128, 255)
    this.greyPattern = makeConstantTexture(90, 90, 90)
    this.whiteTex = makeConstantTexture(255, 255, 255)
    this.blackTex = makeConstantTexture(0, 0, 0)
    this.transparentTex = makeConstantTexture(0, 0, 0, 0)

    this.rectData = new Float32Array(this.capacity * 4)
    this.seedData = new Float32Array(this.capacity * 4)
    this.tintData = new Float32Array(this.capacity * 4)
    this.rectAttr = new THREE.InstancedBufferAttribute(this.rectData, 4)
    this.seedAttr = new THREE.InstancedBufferAttribute(this.seedData, 4)
    this.tintAttr = new THREE.InstancedBufferAttribute(this.tintData, 4)
    this.rectAttr.setUsage(THREE.DynamicDrawUsage)
    this.seedAttr.setUsage(THREE.DynamicDrawUsage)
    this.tintAttr.setUsage(THREE.DynamicDrawUsage)

    this.geometry = new THREE.InstancedBufferGeometry()
    const baseQuad = new THREE.PlaneGeometry(1, 1)
    this.geometry.setAttribute('position', baseQuad.getAttribute('position'))
    this.geometry.setIndex(baseQuad.getIndex())
    this.geometry.setAttribute('iRect', this.rectAttr)
    this.geometry.setAttribute('iSeedSel', this.seedAttr)
    this.geometry.setAttribute('iTintAlpha', this.tintAttr)
    this.geometry.instanceCount = 0

    this.uniforms = createUniforms(
      this.flatNormal,
      this.greyPattern,
      this.whiteTex,
      this.blackTex,
      this.transparentTex,
    )

    const blendCfg = {
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    }

    this.bodyMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: this.uniforms,
      vertexShader: NOTE_VERTEX_SHADER,
      fragmentShader: NOTE_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      ...blendCfg,
    })

    this.glowMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      defines: { GLOW_PASS: 1 },
      uniforms: this.uniforms,
      vertexShader: NOTE_VERTEX_SHADER,
      fragmentShader: NOTE_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      ...blendCfg,
    })

    const glowMesh = new THREE.Mesh(this.geometry, this.glowMat)
    glowMesh.frustumCulled = false
    this.glowScene.add(glowMesh)

    const bodyMesh = new THREE.Mesh(this.geometry, this.bodyMat)
    bodyMesh.frustumCulled = false
    this.bodyScene.add(bodyMesh)
  }

  private ensureCapacity(count: number): void {
    if (count <= this.capacity) return
    while (this.capacity < count) this.capacity *= 2
    this.rectData = new Float32Array(this.capacity * 4)
    this.seedData = new Float32Array(this.capacity * 4)
    this.tintData = new Float32Array(this.capacity * 4)
    this.rectAttr = new THREE.InstancedBufferAttribute(this.rectData, 4)
    this.seedAttr = new THREE.InstancedBufferAttribute(this.seedData, 4)
    this.tintAttr = new THREE.InstancedBufferAttribute(this.tintData, 4)
    this.rectAttr.setUsage(THREE.DynamicDrawUsage)
    this.seedAttr.setUsage(THREE.DynamicDrawUsage)
    this.tintAttr.setUsage(THREE.DynamicDrawUsage)
    this.geometry.setAttribute('iRect', this.rectAttr)
    this.geometry.setAttribute('iSeedSel', this.seedAttr)
    this.geometry.setAttribute('iTintAlpha', this.tintAttr)
  }

  private getPatternTexture(kind: NotePatternKind): { tex: THREE.Texture; resolvedKind: NotePatternKind } {
    if (kind === 'crystal') {
      if (!this.crystalLight) this.crystalLight = new CrystalLight(this.renderer, 512)
      return { tex: this.crystalLight.texture, resolvedKind: 'crystal' }
    }
    if (kind === 'lights') {
      if (!this.lightsPattern) this.lightsPattern = new LightsPattern(this.renderer, 512)
      return { tex: this.lightsPattern.texture, resolvedKind: 'lights' }
    }
    if (kind === 'water') {
      if (!this.caustics && !this.causticsFailed) {
        if (isCausticsSupported(this.renderer)) {
          try {
            this.caustics = new Caustics(this.renderer, 512)
          } catch {
            this.causticsFailed = true
          }
        } else {
          this.causticsFailed = true
        }
      }
      if (this.caustics) return { tex: this.caustics.texture, resolvedKind: 'water' }
      if (!this.lightsPattern) this.lightsPattern = new LightsPattern(this.renderer, 512)
      return { tex: this.lightsPattern.texture, resolvedKind: 'lights' }
    }
    return { tex: this.greyPattern, resolvedKind: 'none' }
  }

  private getBumpTexture(kind: NoteBumpKind): { tex: THREE.Texture; hasFacetMap: boolean } {
    if (kind === 'crystal') {
      if (!this.crystalNormal) {
        this.crystalNormal = makeCrystalNormal(this.renderer, { size: 1024, seed: 3, scale: 9, depth: 0.5 })
      }
      return { tex: this.crystalNormal, hasFacetMap: true }
    }
    if (kind === 'cast') {
      if (!this.castNormal) {
        this.castNormal = makeHammeredNormal(this.renderer, { size: 512, seed: 7, dentScale: 3, dentDepth: 0.3, grain: 1 })
      }
      return { tex: this.castNormal, hasFacetMap: false }
    }
    return { tex: this.flatNormal, hasFacetMap: false }
  }

  private ensureScalesMaps(): RealisticMaps {
    if (!this.scalesMaps) {
      this.scalesMaps = makeScalesMaps(this.renderer, { size: 512, seed: 1 })
    }
    return this.scalesMaps
  }

  private ensureSilkTexture(): SilkTexture {
    if (!this.silkTexture) {
      this.silkTexture = new SilkTexture(this.renderer, 256)
    }
    return this.silkTexture
  }

  private syncSurfacePattern(theme: Partial<ThemeFallingNoteStyle> | undefined): void {
    const kind = theme?.pattern ?? 'none'
    const opacity = theme?.patternOpacity ?? 0
    if (kind === 'none' || opacity <= 0) {
      this.uniforms.uSurfPat.value = this.transparentTex
      this.uniforms.uSurfPatOpacity.value = 0
      return
    }
    const color = theme?.patternColor?.trim() || '#ffffff'
    const key = `${kind}|${color}`
    if (this.surfPatKey !== key) {
      if (this.surfPatTex) {
        this.surfPatTex.dispose()
        this.surfPatTex = null
      }
      this.surfPatKey = key
      const tile = getSurfacePatternCanvas(kind, color)
      if (tile) {
        this.surfPatTileSize = tile.width || 64
        const tex = new THREE.CanvasTexture(tile as HTMLCanvasElement)
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping
        tex.minFilter = THREE.LinearFilter
        tex.magFilter = THREE.LinearFilter
        tex.colorSpace = THREE.NoColorSpace
        tex.needsUpdate = true
        this.surfPatTex = tex
      }
    }
    if (this.surfPatTex) {
      this.uniforms.uSurfPat.value = this.surfPatTex
      this.uniforms.uSurfPatOpacity.value = Math.max(0, Math.min(1, opacity))
      this.uniforms.uSurfPatTilePx.value = this.surfPatTileSize
    } else {
      this.uniforms.uSurfPat.value = this.transparentTex
      this.uniforms.uSurfPatOpacity.value = 0
    }
  }

  private syncOverlayImage(
    img: HTMLImageElement | null | undefined,
    key: string | undefined,
    theme: Partial<ThemeFallingNoteStyle> | undefined,
  ): void {
    const opacity = theme?.overlayImage && theme.overlayImage.kind !== 'none' ? theme.overlayImage.opacity : 0
    if (!img || !key || opacity <= 0 || !img.naturalWidth || !img.naturalHeight) {
      this.uniforms.uOverlayTex.value = this.transparentTex
      this.uniforms.uOverlayOpacity.value = 0
      return
    }
    if (this.overlayKey !== key) {
      if (this.overlayTex) {
        this.overlayTex.dispose()
        this.overlayTex = null
      }
      this.overlayKey = key
      const tex = new THREE.Texture(img)
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping
      tex.minFilter = THREE.LinearFilter
      tex.magFilter = THREE.LinearFilter
      tex.colorSpace = THREE.NoColorSpace
      tex.needsUpdate = true
      this.overlayTex = tex
      this.overlayAspect = img.naturalWidth / Math.max(1, img.naturalHeight)
    }
    if (this.overlayTex) {
      this.uniforms.uOverlayTex.value = this.overlayTex
      this.uniforms.uOverlayOpacity.value = Math.max(0, Math.min(1, opacity))
      this.uniforms.uOverlayAspect.value = this.overlayAspect
    } else {
      this.uniforms.uOverlayTex.value = this.transparentTex
      this.uniforms.uOverlayOpacity.value = 0
    }
  }

  renderNotesToContext(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    req: WebGLNoteRenderRequest,
  ): boolean {
    if (!this.available) return false
    const { logicalWidth, logicalHeight, pixelRatio, notes } = req
    if (logicalWidth <= 0 || logicalHeight <= 0 || notes.length === 0) return true

    try {
      const renderW = Math.max(1, Math.round(logicalWidth * pixelRatio))
      const renderH = Math.max(1, Math.round(logicalHeight * pixelRatio))
      if (renderW > this.canvasW || renderH > this.canvasH) {
        this.canvasW = Math.max(this.canvasW, renderW)
        this.canvasH = Math.max(this.canvasH, renderH)
        this.renderer.setSize(this.canvasW, this.canvasH, false)
      }

      const style = req.theme?.style ?? 'classic'
      const profile = resolveNoteShaderProfile(style, req.theme, req.glowColor, req.unitPx)

      const nowMs = performance.now()
      const elapsedMs = this.lastTickMs > 0 ? nowMs - this.lastTickMs : 16
      const shouldTick = elapsedMs >= 4
      if (shouldTick) {
        this.lastTickMs = nowMs
      }
      const dt = shouldTick && !req.reduceAnimations ? Math.min(Math.max(elapsedMs / 1000, 0), 0.05) : 0
      if (dt > 0) {
        this.animTime = (this.animTime + dt) % 4096
        if (profile.patternDrift > 0) {
          this.driftX = (this.driftX + dt * profile.patternDrift) % (Math.max(1, profile.patternTile) * 64)
        }
      }

      const { tex: patternTex, resolvedKind: activePat } = this.getPatternTexture(profile.pattern)
      if (dt > 0) {
        if (activePat === 'crystal' && this.crystalLight) {
          this.crystalLight.setParams({
            textureSpeed: profile.patternSpeed / 0.75,
            textureDensity: profile.patternDensity,
            textureTransparency: 0,
          })
          this.crystalLight.update(dt)
        } else if (activePat === 'lights' && this.lightsPattern) {
          this.lightsPattern.setParams({
            speed: profile.patternSpeed / 0.5625,
            density: profile.patternDensity / 0.33,
            transparency: 0,
          })
          this.lightsPattern.update(dt)
        } else if (activePat === 'water' && this.caustics) {
          this.caustics.setParams({
            density: profile.patternDensity,
            speed: profile.patternSpeed,
            height: profile.patternSharpness,
            minOpacity: 1,
          })
          this.caustics.update(dt)
        }
        if (profile.useSilk) {
          this.ensureSilkTexture().update(dt * profile.silkSpeed)
        }
      }
      if (activePat === 'water' && this.caustics) {
        this.caustics.flush()
      }

      const u = this.uniforms
      u.uMargin.value = profile.marginPx
      u.uOpacity.value = profile.opacity
      u.uRadius.value = profile.cornerRadiusPx
      u.uClipMinY.value = logicalHeight - req.clipMaxYCss
      u.uClipMaxY.value = logicalHeight - req.clipMinYCss

      u.uMaterial.value = profile.material
      u.uShape.value = profile.shape
      u.uUnit.value = req.unitPx
      u.uBevelW.value = profile.bevelW
      u.uBevelD.value = profile.bevelD
      u.uBevelProfile.value = profile.bevelProfile
      u.uBevelSoft.value = profile.bevelSoft
      u.uBevelReflect.value = profile.bevelReflect
      u.uRimShade.value = profile.rimShade
      u.uRimFade.value = profile.rimFade

      setLightDir(u.uKey.value as THREE.Vector3, profile.lightAzimuth, profile.lightElevation)
      setLightDir(u.uFill.value as THREE.Vector3, profile.lightAzimuth + 180, profile.lightElevation)
      u.uKeyI.value = profile.keyI
      u.uFillI.value = profile.fillI
      u.uAmbient.value = profile.ambient
      u.uReflect.value = profile.reflect
      u.uTransparency.value = profile.transparency
      u.uSaturation.value = profile.saturation
      u.uSheen.value = profile.sheen

      u.uPattern.value = patternTex
      u.uPatternTile.value = profile.patternTile
      u.uContrast.value = profile.patternContrast
      u.uBrightness.value = profile.patternBrightness
      u.uLock.value = profile.patternLock
      u.uDistort.value = profile.patternDistort
      u.uPatternAmount.value = profile.patternAmount
      u.uDriftX.value = this.driftX

      if (profile.useSilk) {
        u.uNoteTex.value = this.ensureSilkTexture().texture
        u.uNoteTexAmount.value = profile.silkAmount
        u.uNoteTexTile.value = profile.silkTile
      } else {
        u.uNoteTex.value = this.whiteTex
        u.uNoteTexAmount.value = 0
      }

      if (profile.material === 2) {
        const maps = this.ensureScalesMaps()
        u.uAlbedoMap.value = maps.albedo
        u.uGlossMap.value = maps.gloss
        u.uEmissiveMap.value = maps.emissive ?? this.blackTex
        u.uBump.value = maps.normal
        u.uBumpZEnc.value = 1
        u.uFacetMap.value = 0
        u.uAlbedoGain.value = profile.albedoGain
        u.uSpecular.value = profile.specular
        u.uEmission.value = profile.emission
        u.uSurfaceContrast.value = profile.surfaceContrast
      } else {
        const bumpInfo = this.getBumpTexture(profile.bump)
        u.uBump.value = bumpInfo.tex
        u.uBumpZEnc.value = 0
        u.uFacetMap.value = bumpInfo.hasFacetMap ? 1 : 0
      }

      u.uKnee.value = profile.patternKnee
      u.uKneeSoft.value = profile.patternKneeSoft
      u.uRibbon.value = profile.patternRibbon

      u.uBumpTile.value = profile.bumpTile
      u.uBumpDepth.value = profile.bumpDepth
      u.uBumpSoft.value = profile.bumpSoft
      u.uMelt.value = profile.bumpMelt
      u.uScatter.value = profile.bumpScatter ? 1 : 0
      u.uFacetEdges.value = profile.facetEdges
      u.uScroll.value = req.scrollPx
      u.uTime.value = this.animTime

      u.uCloud.value = profile.cloud
      u.uCloudTile.value = profile.cloudTile
      u.uCloudSoft.value = profile.cloudSoft
      u.uCloudClear.value = profile.cloudClear

      u.uHighlight.value = profile.highlight
      u.uHighlightThr.value = profile.highlightThr
      u.uHighlightSoft.value = profile.highlightSoft

      u.uFrost.value = profile.frost
      u.uFrostGrain.value = profile.frostGrain
      u.uFrostTile.value = profile.frostTile
      u.uFrostVeil.value = profile.frostVeil

      u.uBandW.value = profile.bandW
      u.uBandBright.value = profile.bandBright
      u.uBandBlend.value = profile.bandBlend
      ;(u.uBandColor.value as THREE.Vector3).set(profile.bandColor[0], profile.bandColor[1], profile.bandColor[2])
      u.uGapW.value = profile.gapW
      u.uGapDark.value = profile.gapDark

      u.uAuroraAmount.value = profile.auroraAmount
      u.uAuroraScale.value = profile.auroraScale
      u.uAngledInteriorAlpha.value = profile.angledInteriorAlpha

      u.u2dRimW.value = profile.s2dRimW
      u.u2dRimTilt.value = (profile.s2dRimTiltDeg * Math.PI) / 180
      u.u2dGloss.value = profile.s2dGloss
      u.u2dGlossPow.value = profile.s2dGlossPow
      u.u2dExposure.value = profile.s2dExposure
      u.u2dWhiten.value = profile.s2dWhiten
      u.u2dWhitenStart.value = profile.s2dWhitenStart
      u.u2dKeySplit.value = profile.s2dKeySplit
      setLightDir(u.u2dFill.value as THREE.Vector3, 140, 48)
      u.u2dShimmer.value = profile.s2dShimmer
      u.u2dShimmerGain.value = profile.s2dShimmerGain
      u.u2dShimmerCell.value = profile.s2dShimmerScale
      u.u2dShimmerSpeed.value = profile.s2dShimmerSpeed
      u.u2dOutline.value = profile.s2dOutline
      u.u2dOutW.value = profile.s2dOutW
      u.u2dOutTint.value = profile.s2dOutTint
      u.u2dOutShade.value = profile.s2dOutShade
      u.u2dOutGrey.value = profile.s2dOutGrey
      u.u2dOutBright.value = profile.s2dOutBright

      u.uBorderW.value = profile.borderW
      ;(u.uBorderColor.value as THREE.Vector4).set(
        profile.borderColor[0],
        profile.borderColor[1],
        profile.borderColor[2],
        profile.borderColor[3],
      )

      u.uGlowStrength.value = profile.glowStrength
      u.uGlowR.value = profile.glowRadiusPx
      u.uGlowTail.value = profile.glowTail
      u.uGlowWhiten.value = profile.glowWhiten
      u.uUseCustomGlowColor.value = profile.useCustomGlowColor ? 1 : 0
      ;(u.uGlowColor.value as THREE.Vector3).set(
        profile.glowColorSrgb[0],
        profile.glowColorSrgb[1],
        profile.glowColorSrgb[2],
      )

      this.syncSurfacePattern(req.theme)
      this.syncOverlayImage(req.overlayImage, req.overlayImageKey, req.theme)

      // Fill instance buffers
      this.ensureCapacity(notes.length)
      let count = 0
      for (let i = 0; i < notes.length; i += 1) {
        const n = notes[i]
        if (n.width <= 0.1 || n.rawHeight <= 0.1) continue
        const cx = n.x + n.width * 0.5
        const cy = logicalHeight - (n.rawTopY + n.rawHeight * 0.5)
        const [sx, sy] = hashNoteSeed(n.id)
        const [tr, tg, tb] = resolveShaderNoteTint(n.color, n.blackKey, req.theme)
        const o = count * 4
        this.rectData[o] = cx
        this.rectData[o + 1] = cy
        this.rectData[o + 2] = n.width
        this.rectData[o + 3] = n.rawHeight
        this.seedData[o] = sx
        this.seedData[o + 1] = sy
        this.seedData[o + 2] = n.blackKey ? 1 : 0
        this.seedData[o + 3] = 0
        this.tintData[o] = tr
        this.tintData[o + 1] = tg
        this.tintData[o + 2] = tb
        this.tintData[o + 3] = n.alpha ?? 1
        count += 1
      }
      if (count === 0) return true

      this.rectAttr.needsUpdate = true
      this.seedAttr.needsUpdate = true
      this.tintAttr.needsUpdate = true
      this.geometry.instanceCount = count

      this.camera.left = 0
      this.camera.right = logicalWidth
      this.camera.top = logicalHeight
      this.camera.bottom = 0
      this.camera.updateProjectionMatrix()

      const r = this.renderer
      r.setRenderTarget(null)
      r.setViewport(0, 0, renderW, renderH)
      r.setScissor(0, 0, renderW, renderH)
      r.setScissorTest(true)
      r.setClearColor(0x000000, 0)
      r.clear(true, false, false)

      if (profile.glowStrength > 0.005) {
        r.render(this.glowScene, this.camera)
      }
      r.render(this.bodyScene, this.camera)

      ctx.drawImage(
        this.canvas,
        0,
        this.canvasH - renderH,
        renderW,
        renderH,
        0,
        0,
        logicalWidth,
        logicalHeight,
      )
      return true
    } catch (err) {
      console.warn('[WebGLNoteRenderer] falling back to 2D:', err)
      return false
    }
  }

  dispose(): void {
    this.available = false
    this.crystalLight?.dispose()
    this.lightsPattern?.dispose()
    this.caustics?.dispose()
    this.crystalNormal?.dispose()
    this.castNormal?.dispose()
    this.scalesMaps?.dispose()
    this.silkTexture?.dispose()
    this.surfPatTex?.dispose()
    this.overlayTex?.dispose()
    this.flatNormal.dispose()
    this.greyPattern.dispose()
    this.whiteTex.dispose()
    this.blackTex.dispose()
    this.transparentTex.dispose()
    this.bodyMat.dispose()
    this.glowMat.dispose()
    this.geometry.dispose()
    this.renderer.dispose()
  }
}

let sharedInstance: WebGLNoteRenderer | null = null
let sharedInitFailed = false

export function getSharedWebGLNoteRenderer(): WebGLNoteRenderer | null {
  if (sharedInitFailed || typeof document === 'undefined') return null
  if (!sharedInstance) {
    try {
      sharedInstance = new WebGLNoteRenderer()
    } catch {
      sharedInitFailed = true
      return null
    }
  }
  return sharedInstance
}
