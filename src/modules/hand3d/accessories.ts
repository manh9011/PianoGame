import * as THREE from 'three'
import { clamp } from './mathUtils'
import { applySkinDiffusion, type SkinTextureSet } from './skinAndMesh'
import type { Hand3dSide } from './types'

export interface HandMaterialPalette {
  skinMaterial: THREE.MeshStandardMaterial
  goldMat: THREE.MeshStandardMaterial
  silverMat: THREE.MeshStandardMaterial
  leatherMat: THREE.MeshStandardMaterial
  watchDialMat: THREE.MeshPhysicalMaterial
  watchGlassMat: THREE.MeshPhysicalMaterial
  gemMat: THREE.MeshPhysicalMaterial
  beadMat: THREE.MeshPhysicalMaterial
  dispose(): void
}

export function createHandMaterials(skinTextures: SkinTextureSet): HandMaterialPalette {
  const skinMaterial = new THREE.MeshStandardMaterial({
    color: new THREE.Color().setRGB(0.61, 0.44, 0.40),
    map: skinTextures.map,
    bumpMap: skinTextures.bumpMap,
    bumpScale: 0.012,
    roughnessMap: skinTextures.roughnessMap,
    roughness: 0.62,
    metalness: 0,
    envMapIntensity: 0.42 * 1.05,
  })
  skinMaterial.shadowSide = THREE.BackSide
  applySkinDiffusion(skinMaterial)

  const goldMat = new THREE.MeshStandardMaterial({
    color: '#b88928',
    roughness: 0.28,
    metalness: 0.88,
    envMapIntensity: 0.58 * 1.05,
  })
  const silverMat = new THREE.MeshStandardMaterial({
    color: '#9ca3af',
    roughness: 0.26,
    metalness: 0.88,
    envMapIntensity: 0.55 * 1.05,
  })
  const leatherMat = new THREE.MeshStandardMaterial({
    color: '#2b1b12',
    roughness: 0.62,
    metalness: 0.05,
  })
  const watchDialMat = new THREE.MeshPhysicalMaterial({
    color: '#081020',
    roughness: 0.16,
    metalness: 0.25,
    clearcoat: 0.65,
    clearcoatRoughness: 0.12,
    envMapIntensity: 0.65 * 1.05,
  })
  const watchGlassMat = new THREE.MeshPhysicalMaterial({
    color: '#e8f4ff',
    transparent: true,
    opacity: 0.24,
    roughness: 0.02,
    metalness: 0.12,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    reflectivity: 1.0,
    envMapIntensity: 2.4 * 1.05,
    depthWrite: false,
  })
  const gemMat = new THREE.MeshPhysicalMaterial({
    color: '#6e96c4',
    roughness: 0.08,
    metalness: 0.72,
    clearcoat: 1.0,
    reflectivity: 1.0,
    envMapIntensity: 2.1,
  })
  const beadMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x211f1c),
    roughness: 0.19,
    metalness: 0.0,
    clearcoat: 0.35,
    clearcoatRoughness: 0.28,
    envMapIntensity: 0.22 * 1.05,
  })

  return {
    skinMaterial,
    goldMat,
    silverMat,
    leatherMat,
    watchDialMat,
    watchGlassMat,
    gemMat,
    beadMat,
    dispose() {
      skinMaterial.dispose()
      goldMat.dispose()
      silverMat.dispose()
      leatherMat.dispose()
      watchDialMat.dispose()
      watchGlassMat.dispose()
      gemMat.dispose()
      beadMat.dispose()
    },
  }
}

export interface WristAccessoryGroups {
  watch: THREE.Group
  bracelet: THREE.Group
  beads: THREE.Group
}

export function buildWristAccessories(
  side: Hand3dSide,
  armGroup: THREE.Group,
  mats: HandMaterialPalette,
): WristAccessoryGroups {
  // 1. Classic Watch (left wrist, exact vpiano-3d-vue geometry)
  const watchGroup = new THREE.Group()
  if (side === 'left') {
    const strapGeo = new THREE.TorusGeometry(2.48, 0.22, 14, 36)
    strapGeo.scale(1.18, 0.81, 2.6)
    const strap = new THREE.Mesh(strapGeo, mats.leatherMat)
    strap.position.set(0, -0.30, 2.75)
    watchGroup.add(strap)

    const bezel = new THREE.Mesh(new THREE.CylinderGeometry(1.52, 1.58, 0.44, 28), mats.goldMat)
    bezel.position.set(0, 1.72, 2.75)
    watchGroup.add(bezel)

    const dial = new THREE.Mesh(new THREE.CylinderGeometry(1.30, 1.30, 0.47, 28), mats.watchDialMat)
    dial.position.set(0, 1.73, 2.75)
    watchGroup.add(dial)

    for (let hi = 0; hi < 12; hi++) {
      const ha = (hi / 12) * Math.PI * 2
      const isQuarter = hi % 3 === 0
      const tick = new THREE.Mesh(new THREE.BoxGeometry(isQuarter ? 0.08 : 0.05, 0.03, isQuarter ? 0.24 : 0.14), mats.goldMat)
      tick.position.set(Math.sin(ha) * 1.08, 1.98, 2.75 + Math.cos(ha) * 1.08)
      tick.rotation.y = ha
      watchGroup.add(tick)
    }

    const addHand = (length: number, width: number, level: number, angle: number, metal: THREE.Material) => {
      const geometry = new THREE.BoxGeometry(width, 0.025, length)
      geometry.translate(0, 0, -length / 2)
      const hand = new THREE.Mesh(geometry, metal)
      hand.position.set(0, level, 2.75)
      hand.rotation.y = -angle
      watchGroup.add(hand)
    }
    addHand(0.78, 0.10, 2.01, (10 + 10 / 60) * Math.PI / 6, mats.goldMat)
    addHand(1.02, 0.07, 2.04, 10 * Math.PI / 30, mats.silverMat)
    const centerPin = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.10, 12), mats.goldMat)
    centerPin.position.set(0, 2.02, 2.75)
    watchGroup.add(centerPin)

    const glassGeo = new THREE.SphereGeometry(1.36, 28, 14, 0, Math.PI * 2, 0, Math.PI * 0.30)
    glassGeo.scale(1.0, 0.24, 1.0)
    const watchGlass = new THREE.Mesh(glassGeo, mats.watchGlassMat)
    watchGlass.position.set(0, 1.84, 2.75)
    watchGlass.renderOrder = 3
    watchGroup.add(watchGlass)

    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.30, 12), mats.goldMat)
    crown.rotation.z = Math.PI / 2
    crown.position.set(1.62, 1.72, 2.75)
    watchGroup.add(crown)
  }
  armGroup.add(watchGroup)

  // 2. Sleek Gold Bangle
  const braceletGroup = new THREE.Group()
  const bangleGeo = new THREE.TorusGeometry(2.54, 0.16, 14, 36)
  bangleGeo.scale(1.18, 0.82, 1.0)
  const bangle = new THREE.Mesh(bangleGeo, mats.goldMat)
  bangle.position.set(0, -0.30, 2.65)
  braceletGroup.add(bangle)
  armGroup.add(braceletGroup)

  // 3. Fitted Onyx + Gold Beaded Bracelet on Leather Cord
  const beadsGroup = new THREE.Group()
  const beadCount = 24
  const beadGeo = new THREE.SphereGeometry(0.337, 18, 14)
  const goldBeadCount = Math.ceil(beadCount / 6)
  const onyxBeadCount = beadCount - goldBeadCount
  const goldBeads = new THREE.InstancedMesh(beadGeo, mats.goldMat, goldBeadCount)
  const onyxBeads = new THREE.InstancedMesh(beadGeo, mats.beadMat, onyxBeadCount)
  const beadMat4 = new THREE.Matrix4()
  let gi = 0, oi = 0
  for (let i = 0; i < beadCount; i++) {
    const ang = (i / beadCount) * Math.PI * 2
    beadMat4.makeTranslation(Math.cos(ang) * 3.04, -0.30 + Math.sin(ang) * 2.12, 2.65)
    if (i % 6 === 0) goldBeads.setMatrixAt(gi++, beadMat4)
    else onyxBeads.setMatrixAt(oi++, beadMat4)
  }
  goldBeads.instanceMatrix.needsUpdate = true
  onyxBeads.instanceMatrix.needsUpdate = true
  const cord = new THREE.Mesh(new THREE.TorusGeometry(1, 0.028, 6, 72), mats.leatherMat)
  cord.scale.set(3.04, 2.12, 2.5)
  cord.position.set(0, -0.30, 2.65)
  beadsGroup.add(goldBeads, onyxBeads, cord)
  armGroup.add(beadsGroup)

  const enableAccessoryShadows = (group: THREE.Group) => {
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.material !== mats.watchGlassMat) {
        obj.castShadow = true
        obj.receiveShadow = true
      }
    })
  }
  enableAccessoryShadows(watchGroup)
  enableAccessoryShadows(braceletGroup)
  enableAccessoryShadows(beadsGroup)

  return { watch: watchGroup, bracelet: braceletGroup, beads: beadsGroup }
}

function createJewelryBandGeo(innerR: number, thickness: number, width: number): THREE.LatheGeometry {
  const hw = width * 0.5
  const pts = [
    new THREE.Vector2(innerR, -hw + 0.02),
    new THREE.Vector2(innerR, hw - 0.02),
    new THREE.Vector2(innerR + 0.025, hw),
    new THREE.Vector2(innerR + thickness * 0.55, hw * 0.96),
    new THREE.Vector2(innerR + thickness * 0.88, hw * 0.62),
    new THREE.Vector2(innerR + thickness, 0.0),
    new THREE.Vector2(innerR + thickness * 0.88, -hw * 0.62),
    new THREE.Vector2(innerR + thickness * 0.55, -hw * 0.96),
    new THREE.Vector2(innerR + 0.025, -hw),
    new THREE.Vector2(innerR, -hw + 0.02),
  ]
  const geo = new THREE.LatheGeometry(pts, 36)
  geo.rotateX(Math.PI / 2)
  geo.computeVertexNormals()
  return geo
}

export interface FingerRingGroups {
  ringFinger: THREE.Group
  indexFinger: THREE.Group
  goldBand: THREE.Mesh
  silverBand: THREE.Mesh
  gemMount: THREE.Group
}

export function buildFingerRings(palmGroup: THREE.Group, mats: HandMaterialPalette): FingerRingGroups {
  const rGroup = new THREE.Group()
  const goldBand = new THREE.Mesh(createJewelryBandGeo(0.61, 0.095, 0.34), mats.goldMat)
  rGroup.add(goldBand)

  const silverBand = new THREE.Mesh(createJewelryBandGeo(0.61, 0.088, 0.30), mats.silverMat)
  rGroup.add(silverBand)

  const gemMount = new THREE.Group()
  const bezel = new THREE.Mesh(new THREE.CylinderGeometry(0.205, 0.13, 0.13, 16), mats.silverMat)
  bezel.position.set(0, 0.735, 0)
  gemMount.add(bezel)

  const cut = new THREE.CylinderGeometry(0.115, 0.19, 0.1, 12, 1).toNonIndexed()
  cut.computeVertexNormals()
  const gem = new THREE.Mesh(cut, mats.gemMat)
  gem.position.set(0, 0.852, 0)
  gemMount.add(gem)

  const prongGeometry = new THREE.SphereGeometry(0.036, 8, 6)
  for (let j = 0; j < 4; j++) {
    const angle = Math.PI * (0.25 + 0.5 * j)
    const prong = new THREE.Mesh(prongGeometry, mats.silverMat)
    prong.position.set(0.17 * Math.cos(angle), 0.827, 0.17 * Math.sin(angle))
    prong.scale.y = 1.55
    gemMount.add(prong)
  }
  rGroup.add(gemMount)
  palmGroup.add(rGroup)

  const idxGroup = new THREE.Group()
  const idxBand = new THREE.Mesh(createJewelryBandGeo(0.65, 0.085, 0.28), mats.silverMat)
  idxGroup.add(idxBand)
  palmGroup.add(idxGroup)

  for (const grp of [rGroup, idxGroup]) {
    grp.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true
        obj.receiveShadow = true
      }
    })
  }

  return {
    ringFinger: rGroup,
    indexFinger: idxGroup,
    goldBand,
    silverBand,
    gemMount,
  }
}

export function autoFitAccessories(
  wristAccGroups: WristAccessoryGroups,
  ringGroups: FingerRingGroups,
  wristFit: { cx: number; cy: number; rx: number; ry: number } | null,
  ringRadii: Record<number, number> | null,
): void {
  if (wristFit) {
    const { cx, cy, rx, ry } = wristFit
    const targetRx = rx + 0.08
    const targetRy = ry + 0.08
    const scaleX = targetRx / 2.92
    const scaleY = targetRy / 2.02

    const wg = wristAccGroups.watch
    if (wg.children.length > 0) {
      wg.position.set(cx, cy + 0.30, 0)
      const strap = wg.children[0]
      if (strap) strap.scale.set(scaleX, scaleY, 1.0)
      const dorsalTopY = targetRy + 0.14
      for (let c = 1; c < wg.children.length; c++) {
        const ch = wg.children[c]
        if (ch.userData.baseOffsetY === undefined) ch.userData.baseOffsetY = ch.position.y - 1.72
        ch.position.y = dorsalTopY + ch.userData.baseOffsetY
      }
    }

    wristAccGroups.bracelet.position.set(cx, cy + 0.30, 0)
    wristAccGroups.bracelet.scale.set(scaleX * 1.04, scaleY * 1.04, 1.0)

    wristAccGroups.beads.position.set(cx, cy + 0.30, 0)
    wristAccGroups.beads.scale.set(scaleX * 1.02, scaleY * 1.02, 1.0)
  }

  if (ringRadii) {
    if (ringRadii[3]) {
      const s3 = clamp(ringRadii[3] / 0.60, 0.86, 1.32)
      ringGroups.ringFinger.scale.set(s3, s3, s3 * 0.76)
    }
    if (ringRadii[1]) {
      const s1 = clamp((ringRadii[1] + 0.03) / 0.64, 0.90, 1.42)
      ringGroups.indexFinger.scale.set(s1 * 1.03, s1 * 1.06, s1 * 0.76)
    }
  }
}

/**
 * Bake realistic studio radiance cards into a PMREM cubemap for Three.js r188
 * so gold, silver, sapphire watch glass, onyx beads, and skin specular reflections look lifelike.
 */
export function bakeStudioReflections(
  pmrem: THREE.PMREMGenerator,
  keyColor: THREE.Color = new THREE.Color('#ffc99d'),
): THREE.WebGLRenderTarget {
  const room = new THREE.Scene()
  room.background = new THREE.Color().setRGB(0.009, 0.011, 0.017)
  const plane = new THREE.PlaneGeometry(1, 1)
  const materials: THREE.ShaderMaterial[] = []

  const daylight = new THREE.Color().setRGB(0.72, 0.84, 1)
  const bounce = keyColor.clone().lerp(daylight, 0.54)

  function card(
    azimuth: number,
    elevation: number,
    width: number,
    height: number,
    tint: THREE.Color,
    intensity: number,
    softness: number,
    panes = 1,
  ) {
    const material = new THREE.ShaderMaterial({
      uniforms: {
        radiance: { value: tint.clone().multiplyScalar(intensity) },
        softness: { value: softness },
        panes: { value: panes },
      },
      vertexShader: `
        varying vec2 vCard;
        void main() {
          vCard = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        varying vec2 vCard;
        uniform vec3 radiance;
        uniform float softness, panes;
        void main() {
          vec2 edge = abs(vCard * 2.0 - 1.0);
          float diffusion = 1.0 - smoothstep(1.0 - softness, 1.0, max(edge.x, edge.y));
          float seam = abs(fract(vCard.x * panes) - 0.5);
          float grille = 1.0 - 0.96 * smoothstep(0.44, 0.49, seam);
          vec3 light = radiance * diffusion * grille * (0.34 + 0.66 * vCard.y);
          gl_FragColor = vec4(light + vec3(0.009, 0.011, 0.017), 1.0);
          #include <colorspace_fragment>
        }`,
    })
    materials.push(material)
    const mesh = new THREE.Mesh(plane, material)
    const az = THREE.MathUtils.degToRad(azimuth)
    const el = THREE.MathUtils.degToRad(elevation)
    mesh.position.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).multiplyScalar(45)
    mesh.scale.set(width, height, 1)
    mesh.lookAt(0, 0, 0)
    room.add(mesh)
  }

  // Exact vpiano-3d-vue studio-reflections.ts radiance cards + default dome slot 5_1 (225deg, 52deg)
  card(0, 79, 84, 48, bounce, 0.68, 0.97)
  card(-88, 10, 34, 58, daylight, 2.35, 0.16, 4)
  card(103, 13, 20, 54, keyColor, 1.15, 0.58, 2)
  card(175, 28, 85, 8, bounce, 1.55, 0.55)
  card(5, 41, 72, 7, daylight, 2.4, 0.42)
  card(180, -54, 94, 72, keyColor, 0.14, 1)
  card(225, 52, 36, 17, keyColor, 5.0, 0.45)

  try {
    return pmrem.fromScene(room)
  } finally {
    plane.dispose()
    for (const material of materials) material.dispose()
  }
}
