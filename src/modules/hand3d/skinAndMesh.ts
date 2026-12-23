import * as THREE from 'three'
import { clamp, lerp, smoothstep } from './mathUtils'
import type { Hand3dQualityProfile, Hand3dSkinTone } from './types'

export type SkinPalette = Readonly<{
  base: readonly [number, number, number]
  sub: readonly [number, number, number]
  crease: readonly [number, number, number]
}>

export const SKIN_PALETTES: Readonly<Record<Hand3dSkinTone, SkinPalette>> = {
  fair: { base: [244, 211, 188], sub: [228, 174, 152], crease: [188, 134, 112] },
  natural: { base: [232, 184, 150], sub: [212, 146, 118], crease: [165, 108, 82] },
  warm: { base: [211, 154, 115], sub: [188, 122, 88], crease: [140, 86, 58] },
  deep: { base: [152, 101, 70], sub: [130, 78, 52], crease: [94, 54, 35] },
}

export interface SkinTextureSet {
  map: THREE.CanvasTexture
  bumpMap: THREE.CanvasTexture
  roughnessMap: THREE.CanvasTexture
}

function hash2D(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123
  return s - Math.floor(s)
}

function valueNoise(x: number, y: number): number {
  const ix = Math.floor(x), iy = Math.floor(y)
  const fx = x - ix, fy = y - iy
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy)
  return lerp(lerp(hash2D(ix, iy), hash2D(ix + 1, iy), ux), lerp(hash2D(ix, iy + 1), hash2D(ix + 1, iy + 1), ux), uy)
}

function fbm(x: number, y: number): number {
  let value = 0, amplitude = 0.5, frequency = 1
  for (let i = 0; i < 4; i++) {
    value += amplitude * valueNoise(x * frequency, y * frequency)
    frequency *= 2.02
    amplitude *= 0.5
  }
  return value
}

function createCanvas(size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  return canvas
}

function getContext2D(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas context unavailable')
  return ctx
}

export function createSkinTextures(paletteKey: Hand3dSkinTone, size = 512): SkinTextureSet {
  const palette = SKIN_PALETTES[paletteKey] ?? SKIN_PALETTES.natural
  const diffCanvas = createCanvas(size)
  const bumpCanvas = createCanvas(size)
  const roughCanvas = createCanvas(size)
  const dCtx = getContext2D(diffCanvas)
  const bCtx = getContext2D(bumpCanvas)
  const rCtx = getContext2D(roughCanvas)
  const dImg = dCtx.createImageData(size, size)
  const bImg = bCtx.createImageData(size, size)
  const rImg = rCtx.createImageData(size, size)

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4
      const u = x / size
      const v = y / size
      const macro = fbm(u * 7, v * 7)
      const micro = fbm(u * 42, v * 42)
      const warmFlush = smoothstep((macro - 0.36) * 1.8)
      const coolVein = smoothstep((0.30 - fbm(u * 9 + 4.1, v * 9 - 2.3)) * 3.5)
      const microCell = valueNoise(u * 85, v * 85)
      const porePit = Math.pow(valueNoise(u * 170, v * 170), 3.0)
      let r = lerp(palette.base[0], palette.sub[0], warmFlush * 0.42) - coolVein * 6
      let g = lerp(palette.base[1], palette.sub[1], warmFlush * 0.42) - coolVein * 2
      let b = lerp(palette.base[2], palette.sub[2], warmFlush * 0.42) + coolVein * 4
      const grain = (micro - 0.5) * 4.5 + (microCell - 0.5) * 2.5 - porePit * 2.0
      r += grain; g += grain * 0.95; b += grain * 0.90
      dImg.data[idx] = clamp(Math.round(r), 0, 255)
      dImg.data[idx + 1] = clamp(Math.round(g), 0, 255)
      dImg.data[idx + 2] = clamp(Math.round(b), 0, 255)
      dImg.data[idx + 3] = 255
      const bump = clamp(Math.round((0.52 + (microCell - 0.5) * 0.12 + (micro - 0.5) * 0.08 - porePit * 0.08) * 255), 0, 255)
      bImg.data[idx] = bump; bImg.data[idx + 1] = bump; bImg.data[idx + 2] = bump; bImg.data[idx + 3] = 255
      const rough = clamp(Math.round((0.82 + (microCell - 0.5) * 0.06) * 255), 0, 255)
      rImg.data[idx] = rough; rImg.data[idx + 1] = rough; rImg.data[idx + 2] = rough; rImg.data[idx + 3] = 255
    }
  }
  dCtx.putImageData(dImg, 0, 0)
  bCtx.putImageData(bImg, 0, 0)
  rCtx.putImageData(rImg, 0, 0)

  const map = new THREE.CanvasTexture(diffCanvas)
  map.colorSpace = THREE.SRGBColorSpace
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  const bumpMap = new THREE.CanvasTexture(bumpCanvas)
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping
  const roughnessMap = new THREE.CanvasTexture(roughCanvas)
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping
  return { map, bumpMap, roughnessMap }
}

/**
 * Wavelength-dependent subsurface wrap diffusion on Three.js r188 MeshStandardMaterial.
 * Wraps only the direct diffuse lobe so specular highlights and PBR reflections stay crisp.
 */
export function applySkinDiffusion(material: THREE.MeshStandardMaterial): void {
  material.customProgramCacheKey = () => 'skin-diffusion-r188-v1'
  material.onBeforeCompile = (shader) => {
    const hook = 'reflectedLight.directDiffuse += irradiance * diffuseBRDF * ( 1.0 - F );'
    const chunk = THREE.ShaderChunk.lights_physical_pars_fragment
    if (!chunk.includes(hook)) return
    const wrapped = chunk.replace(hook, `
      float skinIncidence = dot( geometryNormal, directLight.direction );
      vec3 skinWrap = vec3( 0.34, 0.14, 0.09 );
      vec3 skinDiffuseCosine = saturate( ( skinIncidence + skinWrap ) / ( 1.0 + skinWrap ) );
      vec3 skinScattered = directLight.color * skinDiffuseCosine / ( 1.0 + skinWrap );
      reflectedLight.directDiffuse += skinScattered * diffuseBRDF * ( 1.0 - F );
    `)
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_physical_pars_fragment>', wrapped)
  }
}

export function ensureGeometryUVs(geometry: THREE.BufferGeometry): void {
  if (geometry.attributes.uv) return
  geometry.computeBoundingBox()
  const bb = geometry.boundingBox!
  const size = new THREE.Vector3()
  bb.getSize(size)
  const pos = geometry.attributes.position
  const uvs = new Float32Array(pos.count * 2)
  for (let i = 0; i < pos.count; i++) {
    uvs[i * 2] = (pos.getX(i) - bb.min.x) / Math.max(0.0001, size.x)
    uvs[i * 2 + 1] = (pos.getZ(i) - bb.min.z) / Math.max(0.0001, size.z)
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
}

type PositionAttribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute

export function getPositionRepresentatives(position: PositionAttribute): Uint32Array {
  const firstAtPosition = new Map<string, number>()
  const representatives = new Uint32Array(position.count)
  for (let i = 0; i < position.count; i++) {
    const key = `${position.getX(i)}_${position.getY(i)}_${position.getZ(i)}`
    const first = firstAtPosition.get(key)
    representatives[i] = first ?? i
    if (first === undefined) firstAtPosition.set(key, i)
  }
  return representatives
}

export function smoothHandSeams(geometry: THREE.BufferGeometry): void {
  const position = geometry.attributes.position
  if (!position) return

  const representatives = getPositionRepresentatives(position)
  const sharedNormals = new Map<number, THREE.Vector3>()
  for (let i = 0; i < position.count; i++) {
    const representative = representatives[i]
    if (representative !== i && !sharedNormals.has(representative)) {
      sharedNormals.set(representative, new THREE.Vector3())
    }
  }
  if (sharedNormals.size === 0) return

  if (!geometry.attributes.normal) geometry.computeVertexNormals()
  const normal = geometry.attributes.normal
  const index = geometry.index
  const cornerCount = index?.count ?? position.count
  const patchVectors = new Float64Array(position.count * 3)
  const p = new THREE.Vector3()
  const ab = new THREE.Vector3()
  const ac = new THREE.Vector3()
  const face = new THREE.Vector3()
  for (let i = 0; i + 2 < cornerCount; i += 3) {
    const a = index ? index.getX(i) : i
    const b = index ? index.getX(i + 1) : i + 1
    const c = index ? index.getX(i + 2) : i + 2
    p.fromBufferAttribute(position, a)
    ab.fromBufferAttribute(position, b).sub(p)
    ac.fromBufferAttribute(position, c).sub(p)
    face.crossVectors(ab, ac)
    for (const vertex of [a, b, c]) {
      const offset = vertex * 3
      patchVectors[offset] += face.x
      patchVectors[offset + 1] += face.y
      patchVectors[offset + 2] += face.z
    }
  }

  for (let i = 0; i < position.count; i++) {
    const shared = sharedNormals.get(representatives[i])
    if (!shared) continue
    const offset = i * 3
    const patchWeight = Math.hypot(patchVectors[offset], patchVectors[offset + 1], patchVectors[offset + 2])
    shared.addScaledVector(p.fromBufferAttribute(normal, i), patchWeight)
  }
  for (const shared of sharedNormals.values()) shared.normalize()
  for (let i = 0; i < normal.count; i++) {
    const shared = sharedNormals.get(representatives[i])
    if (shared && shared.lengthSq() > 0) normal.setXYZ(i, shared.x, shared.y, shared.z)
  }
  normal.needsUpdate = true
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`
}

export function subdivideSkinnedGeometry(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = geo.attributes.position
  const uv = geo.attributes.uv
  const col = geo.attributes.color
  const si = geo.attributes.skinIndex
  const sw = geo.attributes.skinWeight
  const idx = geo.index
  if (!pos || !idx || !si || !sw) return geo

  const V = pos.count
  const T = idx.count / 3
  const representatives = getPositionRepresentatives(pos)
  const neighbors: Set<number>[] = Array.from({ length: V }, () => new Set<number>())
  const surfaceEdges = new Map<string, { a: number; b: number; opposite: number[] }>()
  const renderEdges = new Map<string, { a: number; b: number; midpoint: number }>()

  function registerRenderEdge(a: number, b: number): void {
    const key = edgeKey(a, b)
    if (!renderEdges.has(key)) renderEdges.set(key, { a: Math.min(a, b), b: Math.max(a, b), midpoint: -1 })
  }

  function registerSurfaceEdge(a: number, b: number, opposite: number): void {
    const key = edgeKey(a, b)
    const edge = surfaceEdges.get(key)
    if (edge) edge.opposite.push(opposite)
    else surfaceEdges.set(key, { a, b, opposite: [opposite] })
    neighbors[a].add(b)
    neighbors[b].add(a)
  }

  const tris = new Uint32Array(idx.count)
  for (let i = 0; i < idx.count; i++) tris[i] = idx.getX(i)

  for (let t = 0; t < T; t++) {
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2]
    registerRenderEdge(a, b)
    registerRenderEdge(b, c)
    registerRenderEdge(c, a)
    const ra = representatives[a], rb = representatives[b], rc = representatives[c]
    if (ra === rb || rb === rc || rc === ra) continue
    registerSurfaceEdge(ra, rb, rc)
    registerSurfaceEdge(rb, rc, ra)
    registerSurfaceEdge(rc, ra, rb)
  }

  const E = renderEdges.size
  const newV = V + E
  const outPos = new Float32Array(newV * 3)
  const outUv = uv ? new Float32Array(newV * 2) : null
  const outCol = col ? new Float32Array(newV * 3) : null
  const outSI = new Uint16Array(newV * 4)
  const outSW = new Float32Array(newV * 4)

  const isBoundary = new Uint8Array(V)
  surfaceEdges.forEach((e) => {
    if (e.opposite.length !== 2) { isBoundary[e.a] = 1; isBoundary[e.b] = 1 }
  })

  for (let i = 0; i < V; i++) {
    const representative = representatives[i]
    const nb = neighbors[representative]
    const n = nb.size
    if (isBoundary[representative] || n < 3) {
      outPos[i * 3] = pos.getX(i)
      outPos[i * 3 + 1] = pos.getY(i)
      outPos[i * 3 + 2] = pos.getZ(i)
    } else {
      const beta = n === 3 ? 0.1875 : (3.0 / (8.0 * n))
      const selfW = 1.0 - n * beta
      let sx = pos.getX(i) * selfW
      let sy = pos.getY(i) * selfW
      let sz = pos.getZ(i) * selfW
      nb.forEach((j) => {
        sx += pos.getX(j) * beta
        sy += pos.getY(j) * beta
        sz += pos.getZ(j) * beta
      })
      outPos[i * 3] = sx; outPos[i * 3 + 1] = sy; outPos[i * 3 + 2] = sz
    }
    if (outUv) { outUv[i * 2] = uv.getX(i); outUv[i * 2 + 1] = uv.getY(i) }
    if (outCol) { outCol[i * 3] = col.getX(i); outCol[i * 3 + 1] = col.getY(i); outCol[i * 3 + 2] = col.getZ(i) }
    outSI[i * 4] = si.getX(i); outSI[i * 4 + 1] = si.getY(i); outSI[i * 4 + 2] = si.getZ(i); outSI[i * 4 + 3] = si.getW(i)
    outSW[i * 4] = sw.getX(i); outSW[i * 4 + 1] = sw.getY(i); outSW[i * 4 + 2] = sw.getZ(i); outSW[i * 4 + 3] = sw.getW(i)
  }

  let nextIdx = V
  const wMap = new Map<number, number>()
  renderEdges.forEach((e) => {
    const m = nextIdx++
    e.midpoint = m
    const a = e.a, b = e.b
    const opposite = surfaceEdges.get(edgeKey(representatives[a], representatives[b]))?.opposite
    if (opposite?.length === 2) {
      const [c, d] = opposite
      outPos[m * 3] = 0.375 * (pos.getX(a) + pos.getX(b)) + 0.125 * (pos.getX(c) + pos.getX(d))
      outPos[m * 3 + 1] = 0.375 * (pos.getY(a) + pos.getY(b)) + 0.125 * (pos.getY(c) + pos.getY(d))
      outPos[m * 3 + 2] = 0.375 * (pos.getZ(a) + pos.getZ(b)) + 0.125 * (pos.getZ(c) + pos.getZ(d))
    } else {
      outPos[m * 3] = 0.5 * (pos.getX(a) + pos.getX(b))
      outPos[m * 3 + 1] = 0.5 * (pos.getY(a) + pos.getY(b))
      outPos[m * 3 + 2] = 0.5 * (pos.getZ(a) + pos.getZ(b))
    }
    if (outUv) {
      outUv[m * 2] = 0.5 * (uv.getX(a) + uv.getX(b))
      outUv[m * 2 + 1] = 0.5 * (uv.getY(a) + uv.getY(b))
    }
    if (outCol) {
      outCol[m * 3] = 0.5 * (col.getX(a) + col.getX(b))
      outCol[m * 3 + 1] = 0.5 * (col.getY(a) + col.getY(b))
      outCol[m * 3 + 2] = 0.5 * (col.getZ(a) + col.getZ(b))
    }

    wMap.clear()
    const addW = (bi: number, bw: number): void => { if (bw > 1e-5) wMap.set(bi, (wMap.get(bi) || 0) + bw * 0.5) }
    addW(si.getX(a), sw.getX(a)); addW(si.getY(a), sw.getY(a)); addW(si.getZ(a), sw.getZ(a)); addW(si.getW(a), sw.getW(a))
    addW(si.getX(b), sw.getX(b)); addW(si.getY(b), sw.getY(b)); addW(si.getZ(b), sw.getZ(b)); addW(si.getW(b), sw.getW(b))
    const sorted = Array.from(wMap.entries()).sort((x, y) => y[1] - x[1] || x[0] - y[0]).slice(0, 4)
    let sumW = 0
    for (let k = 0; k < sorted.length; k++) sumW += sorted[k][1]
    const invSum = sumW > 1e-5 ? 1.0 / sumW : 1.0
    for (let k = 0; k < 4; k++) {
      outSI[m * 4 + k] = k < sorted.length ? sorted[k][0] : 0
      outSW[m * 4 + k] = k < sorted.length ? sorted[k][1] * invSum : 0
    }
  })

  const outIdx = new Uint32Array(T * 12)
  const getMid = (a: number, b: number): number => renderEdges.get(edgeKey(a, b))!.midpoint
  for (let t = 0; t < T; t++) {
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2]
    const ab = getMid(a, b), bc = getMid(b, c), ca = getMid(c, a)
    const o = t * 12
    outIdx[o] = a; outIdx[o + 1] = ab; outIdx[o + 2] = ca
    outIdx[o + 3] = ab; outIdx[o + 4] = b; outIdx[o + 5] = bc
    outIdx[o + 6] = ca; outIdx[o + 7] = bc; outIdx[o + 8] = c
    outIdx[o + 9] = ab; outIdx[o + 10] = bc; outIdx[o + 11] = ca
  }

  const smoothGeo = new THREE.BufferGeometry()
  smoothGeo.setAttribute('position', new THREE.BufferAttribute(outPos, 3))
  if (outUv) smoothGeo.setAttribute('uv', new THREE.BufferAttribute(outUv, 2))
  if (outCol) smoothGeo.setAttribute('color', new THREE.BufferAttribute(outCol, 3))
  smoothGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(outSI, 4))
  smoothGeo.setAttribute('skinWeight', new THREE.BufferAttribute(outSW, 4))
  smoothGeo.setIndex(new THREE.BufferAttribute(outIdx, 1))
  smoothGeo.computeVertexNormals()

  smoothHandSeams(smoothGeo)
  geo.dispose()
  return smoothGeo
}

export interface FingerLandmarkInput {
  isThumb: boolean
  mcpPos: THREE.Vector3
  restVec1: THREE.Vector3
  restVec2: THREE.Vector3
  bones: [THREE.Bone | null, THREE.Bone | null, THREE.Bone | null]
  tipBone: THREE.Bone | null
}

const gaussian = (distance: number, width: number) => Math.exp(-((distance / width) ** 2))

export function detailHandSurface(geometry: THREE.BufferGeometry, meshToPalm: THREE.Matrix4, fingers: FingerLandmarkInput[]): void {
  const joints = fingers.map(({ mcpPos, restVec1, restVec2 }) => {
    const pip = mcpPos.clone().add(restVec1)
    return { mcp: mcpPos, pip, dip: pip.clone().add(restVec2) }
  })
  const palmToMesh = meshToPalm.clone().invert()
  const position = geometry.attributes.position
  const tint = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3)
  const p = new THREE.Vector3()
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i).applyMatrix4(meshToPalm)
    let flush = 0
    let tendon = 0
    let vein = 0
    let knuckle = 0
    for (let f = 0; f < joints.length; f++) {
      const { mcp, pip, dip } = joints[f]
      if (f > 0 && mcp.z < -3) {
        const t = p.z / mcp.z
        const dorsal = THREE.MathUtils.smoothstep(p.y - mcp.y * t, 0.25, 1)
        const weight = dorsal * THREE.MathUtils.smoothstep(t, 0.06, 0.42)
          * (1 - THREE.MathUtils.smoothstep(t, 0.82, 1.04))
        const offset = p.x - mcp.x * (0.34 + 0.66 * t)
        tendon = Math.max(tendon, weight * gaussian(offset, 0.41))
        const branch = offset + 0.42 + 0.27 * Math.sin(p.z * 0.88 + f * 2.1)
        vein = Math.max(vein, weight * gaussian(branch, 0.26))
        knuckle = Math.max(knuckle, dorsal * Math.exp(-((p.x - mcp.x) ** 2 + (p.z - mcp.z) ** 2) / 0.9))
      }
      const joint = Math.min(p.distanceToSquared(pip), p.distanceToSquared(dip))
      flush = Math.max(flush, Math.exp(-joint / 1.6), 0.72 * Math.exp(-p.distanceToSquared(mcp) / 2.6))
    }
    const warmth = Math.min(1, flush + 0.35 * knuckle)
    tint.setXYZ(i, 1 - 0.09 * vein, 1 - 0.18 * warmth - 0.02 * vein, 1 - 0.14 * warmth + 0.035 * vein)
    const lift = 0.066 * tendon + 0.045 * knuckle + 0.014 * vein
    if (lift > 0.0001) {
      p.y += lift
      p.applyMatrix4(palmToMesh)
      position.setXYZ(i, p.x, p.y, p.z)
    }
  }
  geometry.setAttribute('color', tint)
  geometry.computeVertexNormals()
}

export interface ForearmRig {
  wristFit: { cx: number; cy: number; rx: number; ry: number }
  wristPivotPalm: THREE.Vector3
  measuredRingRadii: Record<number, number>
  forearmBone: THREE.Bone
  restQuat: THREE.Quaternion
  forearmRestWorldQuat: THREE.Quaternion
  parentInvWorldQuat: THREE.Quaternion
  repaintSkinBase: (skinTextures: SkinTextureSet) => void
  disposeBakedTextures: () => void
}

type WristRimPoint = { idx: number; pt: THREE.Vector3; ang: number }
type FingerSegment = { a: THREE.Vector3; b: THREE.Vector3; dir: THREE.Vector3; len: number }
type FingerSegmentSet = { isThumb: boolean; dorsalRef: THREE.Vector3; prox: FingerSegment; mid: FingerSegment; dist: FingerSegment; sMax: number }
type UvAccumulator = { su: number; sv: number; sdu: number; sdv: number; cnt: number; minU: number; maxU: number; minV: number; maxV: number }

export interface ExtrudeForearmOptions {
  skinnedMesh: THREE.SkinnedMesh
  wristBone: THREE.Bone | null
  palmGroup: THREE.Group
  sideDir: number
  fingerRigs: FingerLandmarkInput[]
  skinMaterial: THREE.MeshStandardMaterial
  skinTextures: SkinTextureSet
  qualityProfile: Hand3dQualityProfile
}

export function extrudeUnifiedForearmOnSkinnedMesh(opts: ExtrudeForearmOptions): ForearmRig | null {
  const { skinnedMesh, wristBone, palmGroup, sideDir, fingerRigs, skinMaterial, skinTextures, qualityProfile } = opts
  const oldGeo = skinnedMesh.geometry
  const oldSkel = skinnedMesh.skeleton
  if (!oldGeo || !oldSkel || !wristBone) return null

  const wristBoneIdx = oldSkel.bones.indexOf(wristBone)
  if (wristBoneIdx < 0) return null

  const forearmBone = new THREE.Bone()
  forearmBone.name = 'unified-forearm'
  forearmBone.position.copy(wristBone.position)
  forearmBone.quaternion.copy(wristBone.quaternion)
  forearmBone.scale.copy(wristBone.scale)
  if (wristBone.parent) wristBone.parent.add(forearmBone)
  forearmBone.updateMatrixWorld(true)

  const newBones = oldSkel.bones.slice()
  const newInverses = oldSkel.boneInverses.map((m) => m.clone())
  const forearmBoneIdx = newBones.length
  newBones.push(forearmBone)
  newInverses.push(oldSkel.boneInverses[wristBoneIdx].clone())

  skinnedMesh.updateMatrixWorld(true)
  palmGroup.updateMatrixWorld(true)
  const meshToPalm = new THREE.Matrix4().copy(palmGroup.matrixWorld).invert().multiply(skinnedMesh.matrixWorld)
  const palmToMesh = meshToPalm.clone().invert()

  const posAttr = oldGeo.attributes.position
  const uvAttr = oldGeo.attributes.uv
  const siAttr = oldGeo.attributes.skinIndex
  const swAttr = oldGeo.attributes.skinWeight
  const origCount = posAttr.count

  const palmPts: THREE.Vector3[] = new Array(origCount)
  let maxZ = -Infinity
  for (let i = 0; i < origCount; i++) {
    const v = new THREE.Vector3(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i)).applyMatrix4(meshToPalm)
    palmPts[i] = v
    if (v.z > maxZ) maxZ = v.z
  }

  const oldIdxAttr = oldGeo.index
  const origIndices: number[] = []
  if (oldIdxAttr) {
    for (let i = 0; i < oldIdxAttr.count; i++) origIndices.push(oldIdxAttr.getX(i))
  } else {
    for (let i = 0; i < origCount; i++) origIndices.push(i)
  }

  const keptIndices: number[] = []
  const cap = new THREE.Plane()
  const normal = new THREE.Vector3(), edge = new THREE.Vector3()
  let largest = 0
  for (let i = 0; i < origIndices.length; i += 3) {
    const a = palmPts[origIndices[i]], b = palmPts[origIndices[i + 1]], c = palmPts[origIndices[i + 2]]
    if (Math.min(a.z, b.z, c.z) < maxZ - 1.65) continue
    normal.subVectors(b, a).cross(edge.subVectors(c, a))
    const area = normal.length()
    if (area > largest && Math.abs(normal.z) > 0.85 * area) {
      largest = area
      cap.setFromNormalAndCoplanarPoint(normal.normalize(), a)
    }
  }
  const onCap = (v: THREE.Vector3) => largest > 0 && Math.abs(cap.distanceToPoint(v)) < 0.15
  for (let i = 0; i < origIndices.length; i += 3) {
    const a = origIndices[i], b = origIndices[i + 1], c = origIndices[i + 2]
    if (onCap(palmPts[a]) && onCap(palmPts[b]) && onCap(palmPts[c])) continue
    keptIndices.push(a, b, c)
  }

  const canonical = getPositionRepresentatives(posAttr)
  const edgeCounts = new Map<string, number>()
  for (let t = 0; t < keptIndices.length; t += 3) {
    const a = canonical[keptIndices[t]], b = canonical[keptIndices[t + 1]], c = canonical[keptIndices[t + 2]]
    const pairs: readonly [number, number][] = [[a, b], [b, c], [c, a]]
    for (const [u, v] of pairs) {
      const key = u < v ? `${u}_${v}` : `${v}_${u}`
      edgeCounts.set(key, (edgeCounts.get(key) || 0) + 1)
    }
  }
  const rimSet = new Set<number>()
  edgeCounts.forEach((cnt, key) => {
    if (cnt === 1) {
      const parts = key.split('_')
      const u = parseInt(parts[0], 10), v = parseInt(parts[1], 10)
      if (palmPts[u].z > maxZ - 1.65) rimSet.add(u)
      if (palmPts[v].z > maxZ - 1.65) rimSet.add(v)
    }
  })
  if (rimSet.size < 8) {
    for (let i = 0; i < origCount; i++) {
      if (palmPts[i].z > maxZ - 0.85) rimSet.add(i)
    }
  }

  let cx = 0, cy = 0, cz = 0
  const rawRim = Array.from(rimSet)
  for (const idx of rawRim) { cx += palmPts[idx].x; cy += palmPts[idx].y; cz += palmPts[idx].z }
  cx /= Math.max(1, rawRim.length)
  cy /= Math.max(1, rawRim.length)
  cz /= Math.max(1, rawRim.length)

  const wristPivotZ = cz - 3.2
  const wristPivotPalm = new THREE.Vector3(cx, cy, wristPivotZ)
  if (wristBone.parent) {
    const pivotWorld = wristPivotPalm.clone().applyMatrix4(palmGroup.matrixWorld)
    wristBone.parent.updateMatrixWorld(true)
    const pivotParentLocal = wristBone.parent.worldToLocal(pivotWorld)
    forearmBone.position.copy(pivotParentLocal)
    forearmBone.updateMatrixWorld(true)
    wristBone.updateMatrixWorld(true)
    newInverses[forearmBoneIdx] = new THREE.Matrix4()
      .copy(forearmBone.matrixWorld)
      .invert()
      .multiply(wristBone.matrixWorld)
      .multiply(oldSkel.boneInverses[wristBoneIdx])
  }

  const rimSorted = rawRim
    .map((idx) => ({ idx, pt: palmPts[idx], ang: Math.atan2(palmPts[idx].y - cy, palmPts[idx].x - cx) }))
    .sort((a, b) => a.ang - b.ang)

  const rimLoop: WristRimPoint[] = []
  const dupRemap = new Map<number, number>()
  for (let i = 0; i < rimSorted.length; i++) {
    const cur = rimSorted[i]
    if (rimLoop.length > 0 && cur.pt.distanceTo(rimLoop[rimLoop.length - 1].pt) <= 0.14) {
      dupRemap.set(cur.idx, rimLoop[rimLoop.length - 1].idx)
    } else {
      rimLoop.push(cur)
    }
  }
  if (rimLoop.length > 2 && rimLoop[0].pt.distanceTo(rimLoop[rimLoop.length - 1].pt) <= 0.14) {
    const popped = rimLoop.pop()
    if (popped) dupRemap.set(popped.idx, rimLoop[0].idx)
  }
  for (let i = 0; i < keptIndices.length; i++) {
    const id = canonical[keptIndices[i]]
    if (rimSet.has(id) || palmPts[id].z > cz - 1.65) keptIndices[i] = dupRemap.get(id) ?? id
  }

  const N = rimLoop.length
  if (N < 6) return null
  const rimVertList = rimLoop.map((r) => r.idx)

  let wristRx = 0, wristRy = 0
  for (let k = 0; k < N; k++) {
    wristRx = Math.max(wristRx, Math.abs(rimLoop[k].pt.x - cx))
    wristRy = Math.max(wristRy, Math.abs(rimLoop[k].pt.y - cy))
  }
  wristRx = Math.max(2.5, wristRx)
  wristRy = Math.max(1.85, wristRy)

  // Seamless forearm segment (~26 cm behind wrist — long enough so reaching high black keys never cuts off)
  const RINGS = 16
  const ARM_LEN = 26.0
  const totalVerts = origCount + RINGS * N

  const newPos = new Float32Array(totalVerts * 3)
  const newUv = new Float32Array(totalVerts * 2)
  const newSI = new Uint16Array(totalVerts * 4)
  const newSW = new Float32Array(totalVerts * 4)

  for (let i = 0; i < origCount; i++) {
    newPos[i * 3] = posAttr.getX(i)
    newPos[i * 3 + 1] = posAttr.getY(i)
    newPos[i * 3 + 2] = posAttr.getZ(i)
    newUv[i * 2] = uvAttr ? uvAttr.getX(i) : 0.5
    newUv[i * 2 + 1] = uvAttr ? uvAttr.getY(i) : 0.5
    if (palmPts[i].z > wristPivotZ - 1.8) {
      const wArmOrig = smoothstep(clamp((palmPts[i].z - (wristPivotZ - 1.8)) / 4.4, 0, 1))
      if (wArmOrig >= 0.999) {
        newSI[i * 4] = forearmBoneIdx; newSI[i * 4 + 1] = 0; newSI[i * 4 + 2] = 0; newSI[i * 4 + 3] = 0
        newSW[i * 4] = 1.0; newSW[i * 4 + 1] = 0; newSW[i * 4 + 2] = 0; newSW[i * 4 + 3] = 0
      } else {
        const origI = [siAttr.getX(i), siAttr.getY(i), siAttr.getZ(i), siAttr.getW(i)]
        const origW = [swAttr.getX(i), swAttr.getY(i), swAttr.getZ(i), swAttr.getW(i)]
        const pairs = [0, 1, 2, 3].map((k) => ({ idx: origI[k], w: origW[k] })).sort((a, b) => b.w - a.w)
        const keepSum = pairs[0].w + pairs[1].w + pairs[2].w
        const keepScale = keepSum > 1e-5 ? (1.0 - wArmOrig) / keepSum : 0
        newSI[i * 4] = pairs[0].idx; newSW[i * 4] = pairs[0].w * keepScale
        newSI[i * 4 + 1] = pairs[1].idx; newSW[i * 4 + 1] = pairs[1].w * keepScale
        newSI[i * 4 + 2] = pairs[2].idx; newSW[i * 4 + 2] = pairs[2].w * keepScale
        newSI[i * 4 + 3] = forearmBoneIdx; newSW[i * 4 + 3] = wArmOrig
      }
    } else {
      newSI[i * 4] = siAttr.getX(i); newSI[i * 4 + 1] = siAttr.getY(i); newSI[i * 4 + 2] = siAttr.getZ(i); newSI[i * 4 + 3] = siAttr.getW(i)
      newSW[i * 4] = swAttr.getX(i); newSW[i * 4 + 1] = swAttr.getY(i); newSW[i * 4 + 2] = swAttr.getZ(i); newSW[i * 4 + 3] = swAttr.getW(i)
    }
  }

  const smoothRimPts = rimLoop.map((item, k) => {
    const prev = rimLoop[(k - 1 + N) % N].pt
    const next = rimLoop[(k + 1) % N].pt
    return new THREE.Vector3(
      item.pt.x * 0.65 + (prev.x + next.x) * 0.175,
      item.pt.y * 0.65 + (prev.y + next.y) * 0.175,
      item.pt.z * 0.65 + (prev.z + next.z) * 0.175,
    )
  })
  const tmpRimP = new THREE.Vector3()
  for (let k = 0; k < N; k++) {
    const idx = rimLoop[k].idx
    tmpRimP.copy(smoothRimPts[k]).applyMatrix4(palmToMesh)
    newPos[idx * 3] = tmpRimP.x
    newPos[idx * 3 + 1] = tmpRimP.y
    newPos[idx * 3 + 2] = tmpRimP.z
    const wArmRim = smoothstep(clamp((smoothRimPts[k].z - (wristPivotZ - 1.8)) / 4.4, 0, 1))
    newSI[idx * 4] = wristBoneIdx; newSI[idx * 4 + 1] = forearmBoneIdx; newSI[idx * 4 + 2] = 0; newSI[idx * 4 + 3] = 0
    newSW[idx * 4] = 1.0 - wArmRim; newSW[idx * 4 + 1] = wArmRim; newSW[idx * 4 + 2] = 0; newSW[idx * 4 + 3] = 0
  }

  const tmpP = new THREE.Vector3()
  for (let r = 1; r <= RINGS; r++) {
    const tLin = r / RINGS
    const u = Math.pow(tLin, 1.35)
    const muscleBelly = Math.sin(clamp((u - 0.08) / 0.78, 0, 1) * Math.PI) * 0.20
    const radScaleX = 1.0 + smoothstep(u) * 0.36 + muscleBelly
    const radScaleY = 1.0 + smoothstep(u) * 0.42 + muscleBelly * 0.85
    const zShift = u * ARM_LEN
    const straightAxisY = -0.15 * u

    const wArm = smoothstep(clamp((cz + zShift - (wristPivotZ - 1.8)) / 4.4, 0, 1))
    const wWrist = 1.0 - wArm
    const ovalBlend = smoothstep(clamp((u - 0.15) / 0.45, 0, 1))

    for (let k = 0; k < N; k++) {
      const sPt = smoothRimPts[k]
      const vIdx = origCount + (r - 1) * N + k
      const rx = sPt.x - cx
      const ry = sPt.y - cy
      const ang = rimLoop[k].ang

      const ovalX = Math.cos(ang) * wristRx
      const ovalY = Math.sin(ang) * wristRy

      const px = cx + lerp(rx, ovalX, ovalBlend) * radScaleX
      const py = cy + lerp(ry, ovalY, ovalBlend) * radScaleY + straightAxisY
      const pz = lerp(sPt.z, cz, smoothstep(clamp(u / 0.22, 0, 1))) + zShift

      tmpP.set(px, py, pz).applyMatrix4(palmToMesh)
      newPos[vIdx * 3] = tmpP.x
      newPos[vIdx * 3 + 1] = tmpP.y
      newPos[vIdx * 3 + 2] = tmpP.z

      newUv[vIdx * 2] = 0.06 + (k / N) * 0.28
      newUv[vIdx * 2 + 1] = 0.04 + u * 0.34

      newSI[vIdx * 4] = wristBoneIdx; newSI[vIdx * 4 + 1] = forearmBoneIdx; newSI[vIdx * 4 + 2] = 0; newSI[vIdx * 4 + 3] = 0
      newSW[vIdx * 4] = wWrist; newSW[vIdx * 4 + 1] = wArm; newSW[vIdx * 4 + 2] = 0; newSW[vIdx * 4 + 3] = 0
    }
  }

  const a0 = rimLoop[0].idx, b0 = rimLoop[1].idx, c0 = origCount
  const pA0 = palmPts[a0], pB0 = palmPts[b0]
  const pC0 = new THREE.Vector3(newPos[c0 * 3], newPos[c0 * 3 + 1], newPos[c0 * 3 + 2]).applyMatrix4(meshToPalm)
  const testNorm = new THREE.Vector3().crossVectors(pB0.clone().sub(pA0), pC0.clone().sub(pA0))
  const outward = new THREE.Vector3((pA0.x + pB0.x) * 0.5 - cx, (pA0.y + pB0.y) * 0.5 - cy, 0)
  const flipWinding = testNorm.dot(outward) < 0

  const newIndices = keptIndices.slice()
  for (let r = 0; r < RINGS; r++) {
    for (let k = 0; k < N; k++) {
      const kNext = (k + 1) % N
      const i00 = (r === 0) ? rimLoop[k].idx : (origCount + (r - 1) * N + k)
      const i10 = (r === 0) ? rimLoop[kNext].idx : (origCount + (r - 1) * N + kNext)
      const i01 = origCount + r * N + k
      const i11 = origCount + r * N + kNext
      if (!flipWinding) newIndices.push(i00, i10, i01, i10, i11, i01)
      else newIndices.push(i00, i01, i10, i10, i01, i11)
    }
  }

  const junctionSet = new Set<number>()
  for (let i = 0; i < origCount; i++) {
    if (palmPts[i].z > cz - 1.65) junctionSet.add(i)
  }
  for (let k = 0; k < N; k++) {
    junctionSet.add(rimLoop[k].idx)
    junctionSet.add(origCount + k)
    junctionSet.add(origCount + N + k)
    junctionSet.add(origCount + 2 * N + k)
  }
  const jNeighbors = new Map<number, Set<number>>()
  junctionSet.forEach((vi) => jNeighbors.set(vi, new Set<number>()))
  for (let t = 0; t < newIndices.length; t += 3) {
    const a = newIndices[t], b = newIndices[t + 1], c = newIndices[t + 2]
    const aN = jNeighbors.get(a), bN = jNeighbors.get(b), cN = jNeighbors.get(c)
    if (aN) { aN.add(b); aN.add(c) }
    if (bN) { bN.add(a); bN.add(c) }
    if (cN) { cN.add(a); cN.add(b) }
  }
  const tempSmooth = new Float32Array(totalVerts * 3)
  const taubinWeights = [0.34, -0.35, 0.34, -0.35]
  for (const w of taubinWeights) {
    tempSmooth.set(newPos)
    jNeighbors.forEach((nbs, vi) => {
      if (nbs.size < 2) return
      let sx = 0, sy = 0, sz = 0
      nbs.forEach((nb) => {
        sx += tempSmooth[nb * 3]
        sy += tempSmooth[nb * 3 + 1]
        sz += tempSmooth[nb * 3 + 2]
      })
      const inv = 1.0 / nbs.size
      newPos[vi * 3] = tempSmooth[vi * 3] + w * (sx * inv - tempSmooth[vi * 3])
      newPos[vi * 3 + 1] = tempSmooth[vi * 3 + 1] + w * (sy * inv - tempSmooth[vi * 3 + 1])
      newPos[vi * 3 + 2] = tempSmooth[vi * 3 + 2] + w * (sz * inv - tempSmooth[vi * 3 + 2])
    })
  }

  const mergedGeo = new THREE.BufferGeometry()
  mergedGeo.setAttribute('position', new THREE.BufferAttribute(newPos, 3))
  mergedGeo.setAttribute('uv', new THREE.BufferAttribute(newUv, 2))
  mergedGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(newSI, 4))
  mergedGeo.setAttribute('skinWeight', new THREE.BufferAttribute(newSW, 4))
  mergedGeo.setIndex(newIndices)
  mergedGeo.computeVertexNormals()

  let maxWristRx = 2.6, maxWristRy = 1.9
  const measuredRingRadii: Record<number, number> = { 1: 0.94, 3: 0.88 }
  for (let k = 0; k < N; k++) {
    const pt = palmPts[rimVertList[k]]
    maxWristRx = Math.max(maxWristRx, Math.abs(pt.x - cx))
    maxWristRy = Math.max(maxWristRy, Math.abs(pt.y - cy))
  }
  const wristFit = { cx, cy, rx: maxWristRx * 1.08, ry: maxWristRy * 1.08 }

  if (fingerRigs.length === 5) {
    for (const fIdx of [1, 3]) {
      const rig = fingerRigs[fIdx]
      if (!rig?.bones[0] || !rig.bones[1]) continue
      const bone0 = rig.bones[0], bone1 = rig.bones[1]
      const boneIdx = oldSkel.bones.indexOf(bone0)
      const p0 = new THREE.Vector3(), p1 = new THREE.Vector3()
      bone0.getWorldPosition(p0)
      bone1.getWorldPosition(p1)
      const dir = p1.clone().sub(p0)
      const len = Math.max(0.5, dir.length())
      dir.divideScalar(len)

      const dists: number[] = []
      const rel = new THREE.Vector3()
      for (let i = 0; i < origCount; i++) {
        let wSelf = 0
        if (boneIdx >= 0) {
          if (siAttr.getX(i) === boneIdx) wSelf += swAttr.getX(i)
          if (siAttr.getY(i) === boneIdx) wSelf += swAttr.getY(i)
          if (siAttr.getZ(i) === boneIdx) wSelf += swAttr.getZ(i)
          if (siAttr.getW(i) === boneIdx) wSelf += swAttr.getW(i)
        }
        if (boneIdx >= 0 && wSelf < 0.45) continue
        rel.subVectors(palmPts[i], p0)
        const s = rel.dot(dir) / len
        if (s >= 0.60 && s <= 0.76) {
          const perpDist = rel.clone().addScaledVector(dir, -s * len).length()
          if (perpDist > 0.35 && perpDist < 1.15) dists.push(perpDist)
        }
      }
      if (dists.length >= 4) {
        dists.sort((a, b) => a - b)
        measuredRingRadii[fIdx] = clamp(dists[Math.min(dists.length - 1, Math.floor(dists.length * 0.55))], 0.64, 0.94)
      } else {
        measuredRingRadii[fIdx] = fIdx === 3 ? 0.78 : 0.84
      }
    }
  }

  const smoothGeo = qualityProfile.subdivideHands ? subdivideSkinnedGeometry(mergedGeo) : mergedGeo

  // Soft-flesh skin indentation groove under ring finger band
  if (fingerRigs[3]?.bones[0] && fingerRigs[3]?.bones[1]) {
    const b0 = fingerRigs[3].bones[0]!, b1 = fingerRigs[3].bones[1]!
    const bIdx = oldSkel.bones.indexOf(b0)
    const p0 = new THREE.Vector3(), p1 = new THREE.Vector3()
    b0.getWorldPosition(p0)
    b1.getWorldPosition(p1)
    const dirR = p1.clone().sub(p0)
    const lenR = Math.max(0.5, dirR.length())
    dirR.divideScalar(lenR)
    const ringCenter = p0.clone().lerp(p1, 0.68)
    const rTight = measuredRingRadii[3] || 0.76
    const grooveTargetR = rTight - 0.048

    const smPos = smoothGeo.attributes.position
    const smSI = smoothGeo.attributes.skinIndex
    const smSW = smoothGeo.attributes.skinWeight
    const vTmp = new THREE.Vector3(), relV = new THREE.Vector3(), perpV = new THREE.Vector3()
    for (let i = 0; i < smPos.count; i++) {
      let wSelf = 0
      if (bIdx >= 0) {
        if (smSI.getX(i) === bIdx) wSelf += smSW.getX(i)
        if (smSI.getY(i) === bIdx) wSelf += smSW.getY(i)
        if (smSI.getZ(i) === bIdx) wSelf += smSW.getZ(i)
        if (smSI.getW(i) === bIdx) wSelf += smSW.getW(i)
      }
      if (bIdx >= 0 && wSelf < 0.42) continue
      vTmp.fromBufferAttribute(smPos, i).applyMatrix4(meshToPalm)
      relV.subVectors(vTmp, ringCenter)
      const axial = relV.dot(dirR)
      if (Math.abs(axial) > 0.58) continue
      perpV.copy(relV).addScaledVector(dirR, -axial)
      const r = perpV.length()
      if (r < 0.35 || r > 1.25) continue

      const indentW = Math.exp(-(axial * axial) / (2 * 0.145 * 0.145))
      const edgeDist = Math.abs(axial) - 0.31
      const pillowW = Math.exp(-(edgeDist * edgeDist) / (2 * 0.09 * 0.09))
      let newR = r > grooveTargetR ? lerp(r, grooveTargetR, indentW * 0.96) : r
      newR += pillowW * 0.022 * (1 - indentW * 0.7)
      vTmp.copy(ringCenter).addScaledVector(dirR, axial).addScaledVector(perpV, newR / r).applyMatrix4(palmToMesh)
      smPos.setXYZ(i, vTmp.x, vTmp.y, vTmp.z)
    }
    smPos.needsUpdate = true
  }

  detailHandSurface(smoothGeo, meshToPalm, fingerRigs)

  // Smooth vertex normals across the wrist junction band
  {
    const sp = smoothGeo.attributes.position
    const sn = smoothGeo.attributes.normal
    const sIdx = smoothGeo.index
    const bandSet = new Set<number>()
    const tmpV = new THREE.Vector3()
    for (let i = 0; i < sp.count; i++) {
      tmpV.set(sp.getX(i), sp.getY(i), sp.getZ(i)).applyMatrix4(meshToPalm)
      if (tmpV.z > cz - 2.4 && tmpV.z < cz + 3.2) bandSet.add(i)
    }
    if (bandSet.size > 0 && sIdx) {
      const adj = new Map<number, Set<number>>()
      bandSet.forEach((vi) => adj.set(vi, new Set<number>()))
      for (let t = 0; t < sIdx.count; t += 3) {
        const a = sIdx.getX(t), b = sIdx.getX(t + 1), c = sIdx.getX(t + 2)
        adj.get(a)?.add(b); adj.get(a)?.add(c)
        adj.get(b)?.add(a); adj.get(b)?.add(c)
        adj.get(c)?.add(a); adj.get(c)?.add(b)
      }
      const nCopy = new Float32Array(sn.count * 3)
      for (let pass = 0; pass < 4; pass++) {
        for (let i = 0; i < sn.count; i++) {
          nCopy[i * 3] = sn.getX(i); nCopy[i * 3 + 1] = sn.getY(i); nCopy[i * 3 + 2] = sn.getZ(i)
        }
        adj.forEach((nbs, vi) => {
          if (nbs.size === 0) return
          let nx = nCopy[vi * 3], ny = nCopy[vi * 3 + 1], nz = nCopy[vi * 3 + 2]
          nbs.forEach((nb) => { nx += nCopy[nb * 3]; ny += nCopy[nb * 3 + 1]; nz += nCopy[nb * 3 + 2] })
          const len = Math.hypot(nx, ny, nz) || 1
          sn.setXYZ(vi, nx / len, ny / len, nz / len)
        })
      }
      const palmToMeshNormal = new THREE.Matrix3().getNormalMatrix(palmToMesh)
      const cylN = new THREE.Vector3()
      const curN = new THREE.Vector3()
      for (let i = 0; i < sp.count; i++) {
        tmpV.set(sp.getX(i), sp.getY(i), sp.getZ(i)).applyMatrix4(meshToPalm)
        const dz = tmpV.z - cz
        if (dz > -3.4 && dz < 4.2) {
          const w = Math.exp(-(dz * dz) / (2.0 * 1.55 * 1.55)) * 0.94
          cylN.set((tmpV.x - cx) / Math.max(0.5, wristRx * wristRx), (tmpV.y - cy) / Math.max(0.5, wristRy * wristRy), 0)
          if (cylN.lengthSq() > 1e-6) {
            cylN.normalize().applyMatrix3(palmToMeshNormal).normalize()
            curN.set(sn.getX(i), sn.getY(i), sn.getZ(i))
            curN.lerp(cylN, w).normalize()
            sn.setXYZ(i, curN.x, curN.y, curN.z)
          }
        }
      }
      sn.needsUpdate = true
    }
  }

  smoothHandSeams(smoothGeo)

  // Bake per-hand UV skin details (fingernails, lunula, cuticle, knuckle creases, vellus hair, nail gloss)
  let bakedTex: THREE.CanvasTexture | null = null
  let handBumpTex: THREE.CanvasTexture | null = null
  let handGlossTex: THREE.CanvasTexture | null = null
  let bakedHandMat: THREE.MeshStandardMaterial | null = null
  let repaintSkinBase = (_nextTextures: SkinTextureSet) => {}

  if (fingerRigs.length === 5 && smoothGeo.attributes.uv && smoothGeo.index && skinTextures.map.image) {
    const W = qualityProfile.handTextureSize
    const H = W
    const uvScale = W / 2048
    const nailCanvas = createCanvas(W)
    const nCtx = getContext2D(nailCanvas)
    const detailCanvas = createCanvas(W)
    const dCtx = getContext2D(detailCanvas)
    const bumpCanvas = createCanvas(W)
    const bCtx = getContext2D(bumpCanvas)
    const glossCanvas = createCanvas(W)
    const glossCtx = getContext2D(glossCanvas)
    glossCtx.drawImage(skinTextures.roughnessMap.image as CanvasImageSource, 0, 0, W, H)
    bCtx.fillStyle = '#808080'
    bCtx.fillRect(0, 0, W, H)

    let seed = 7919 + (sideDir > 0 ? 113 : 0)
    const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646 }

    for (let m = 0; m < 420; m++) {
      const mx = rnd() * W, my = rnd() * H
      const mr = (24 + rnd() * 76) * uvScale
      const warm = rnd() > 0.45
      const mg = dCtx.createRadialGradient(mx, my, 1, mx, my, mr)
      mg.addColorStop(0, warm ? 'rgba(182, 86, 62, 0.032)' : 'rgba(238, 222, 202, 0.028)')
      mg.addColorStop(1, 'rgba(180, 120, 100, 0)')
      dCtx.fillStyle = mg
      dCtx.beginPath(); dCtx.arc(mx, my, mr, 0, Math.PI * 2); dCtx.fill()
    }

    const tileC = createCanvas(256)
    const tCtx = getContext2D(tileC)
    const imgData = tCtx.createImageData(256, 256)
    for (let i = 0; i < imgData.data.length; i += 4) {
      const v = 120 + Math.round(rnd() * 18)
      imgData.data[i] = v; imgData.data[i + 1] = v; imgData.data[i + 2] = v; imgData.data[i + 3] = 255
    }
    tCtx.putImageData(imgData, 0, 0)
    tCtx.strokeStyle = 'rgba(108, 108, 108, 0.22)'
    tCtx.lineWidth = 0.7
    for (let g = 0; g < 260; g++) {
      const gx = rnd() * 256, gy = rnd() * 256, ang = rnd() * Math.PI, len = 3 + rnd() * 6
      tCtx.beginPath(); tCtx.moveTo(gx, gy); tCtx.lineTo(gx + Math.cos(ang) * len, gy + Math.sin(ang) * len); tCtx.stroke()
    }
    const grainPat = bCtx.createPattern(tileC, 'repeat')
    if (grainPat) { bCtx.fillStyle = grainPat; bCtx.fillRect(0, 0, W, H) }

    const sPos = smoothGeo.attributes.position
    const sNorm = smoothGeo.attributes.normal
    const sUv = smoothGeo.attributes.uv
    const sIdx = smoothGeo.index
    const normalMat = new THREE.Matrix3().getNormalMatrix(meshToPalm)

    const fingerSegs = fingerRigs.map((rig): FingerSegmentSet | null => {
      if (!rig.bones[0] || !rig.bones[1] || !rig.bones[2] || !rig.tipBone) return null
      const pMcp = new THREE.Vector3(), pPip = new THREE.Vector3(), pDip = new THREE.Vector3(), pTip = new THREE.Vector3()
      rig.bones[0].getWorldPosition(pMcp)
      rig.bones[1].getWorldPosition(pPip)
      rig.bones[2].getWorldPosition(pDip)
      rig.tipBone.getWorldPosition(pTip)
      const makeSeg = (a: THREE.Vector3, b: THREE.Vector3): FingerSegment => {
        const d = b.clone().sub(a)
        const len = Math.max(0.5, d.length())
        return { a, b, dir: d.divideScalar(len), len }
      }
      const dorsalRef = new THREE.Vector3(rig.isThumb ? -sideDir * 0.68 : 0, rig.isThumb ? 0.73 : 1.0, 0).normalize()
      return {
        isThumb: rig.isThumb,
        dorsalRef,
        prox: makeSeg(pMcp, pPip),
        mid: makeSeg(pPip, pDip),
        dist: makeSeg(pDip, pTip),
        sMax: 1.0,
      }
    })

    const mPt = new THREE.Vector3(), mRel = new THREE.Vector3(), mProj = new THREE.Vector3()
    for (let i = 0; i < sPos.count; i++) {
      mPt.set(sPos.getX(i), sPos.getY(i), sPos.getZ(i)).applyMatrix4(meshToPalm)
      for (let f = 0; f < 5; f++) {
        const fs = fingerSegs[f]
        if (!fs) continue
        mRel.subVectors(mPt, fs.dist.a)
        const sv = mRel.dot(fs.dist.dir) / fs.dist.len
        if (sv > 0.5 && sv < 1.8) {
          mProj.copy(fs.dist.dir).multiplyScalar(sv * fs.dist.len)
          if (mRel.sub(mProj).length() < 0.95 && sv > fs.sMax) fs.sMax = sv
        }
      }
    }

    const makeAcc = (): UvAccumulator => ({ su: 0, sv: 0, sdu: 0, sdv: 0, cnt: 0, minU: Infinity, maxU: -Infinity, minV: Infinity, maxV: -Infinity })
    const pipAcc = Array.from({ length: 5 }, makeAcc)
    const dipAcc = Array.from({ length: 5 }, makeAcc)
    const hairAcc = Array.from({ length: 5 }, makeAcc)
    const mcpAcc = Array.from({ length: 5 }, makeAcc)

    const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3(), vMid = new THREE.Vector3()
    const nMid = new THREE.Vector3(), rel = new THREE.Vector3(), proj = new THREE.Vector3(), perp = new THREE.Vector3()
    const triOk = (ua: number, va: number, ub: number, vb: number, uc: number, vc: number): boolean =>
      Math.hypot(ua - ub, va - vb) < W * 0.18 && Math.hypot(ub - uc, vb - vc) < W * 0.18

    const addToAcc = (acc: UvAccumulator, uM: number, vM: number, du: number, dv: number): void => {
      acc.su += uM; acc.sv += vM; acc.sdu += du; acc.sdv += dv; acc.cnt++
      if (uM < acc.minU) acc.minU = uM; if (uM > acc.maxU) acc.maxU = uM
      if (vM < acc.minV) acc.minV = vM; if (vM > acc.maxV) acc.maxV = vM
    }

    for (let t = 0; t < sIdx.count; t += 3) {
      const ia = sIdx.getX(t), ib = sIdx.getX(t + 1), ic = sIdx.getX(t + 2)
      vA.set(sPos.getX(ia), sPos.getY(ia), sPos.getZ(ia)).applyMatrix4(meshToPalm)
      vB.set(sPos.getX(ib), sPos.getY(ib), sPos.getZ(ib)).applyMatrix4(meshToPalm)
      vC.set(sPos.getX(ic), sPos.getY(ic), sPos.getZ(ic)).applyMatrix4(meshToPalm)
      vMid.copy(vA).add(vB).add(vC).multiplyScalar(1 / 3)

      nMid.set(
        sNorm.getX(ia) + sNorm.getX(ib) + sNorm.getX(ic),
        sNorm.getY(ia) + sNorm.getY(ib) + sNorm.getY(ic),
        sNorm.getZ(ia) + sNorm.getZ(ib) + sNorm.getZ(ic),
      ).applyMatrix3(normalMat).normalize()

      const ua = sUv.getX(ia) * W, va = (1.0 - sUv.getY(ia)) * H
      const ub = sUv.getX(ib) * W, vb = (1.0 - sUv.getY(ib)) * H
      const uc = sUv.getX(ic) * W, vc = (1.0 - sUv.getY(ic)) * H
      if (!triOk(ua, va, ub, vb, uc, vc)) continue
      const uMid = (ua + ub + uc) / 3, vMidUv = (va + vb + vc) / 3

      for (let f = 0; f < 5; f++) {
        const fs = fingerSegs[f]
        if (!fs) continue
        const dAlign = nMid.dot(fs.dorsalRef)
        if (dAlign < 0.38) continue

        rel.subVectors(vMid, fs.prox.a)
        const sProx = rel.dot(fs.prox.dir) / fs.prox.len
        if (sProx >= -0.15 && sProx <= 1.18) {
          proj.copy(fs.prox.dir).multiplyScalar(sProx * fs.prox.len)
          perp.subVectors(rel, proj)
          if (perp.length() < 1.15 && perp.dot(fs.dorsalRef) > 0.14) {
            const tA = vA.clone().sub(fs.prox.a).dot(fs.prox.dir)
            const tB = vB.clone().sub(fs.prox.a).dot(fs.prox.dir)
            const tC = vC.clone().sub(fs.prox.a).dot(fs.prox.dir)
            let du = (ub - ua) * (tB - tA) + (uc - ua) * (tC - tA)
            let dv = (vb - va) * (tB - tA) + (vc - va) * (tC - tA)
            const dL = Math.hypot(du, dv) || 1
            du /= dL; dv /= dL
            if (Math.abs(sProx) < 0.22) addToAcc(mcpAcc[f], uMid, vMidUv, du, dv)
            if (sProx > 0.24 && sProx < 0.68 && dAlign > 0.50) addToAcc(hairAcc[f], uMid, vMidUv, du, dv)
            if (Math.abs(sProx - 1.0) < 0.16 && dAlign > 0.48) addToAcc(pipAcc[f], uMid, vMidUv, du, dv)
          }
        }

        rel.subVectors(vMid, fs.mid.a)
        const sMid = rel.dot(fs.mid.dir) / fs.mid.len
        if (Math.abs(sMid - 1.0) < 0.18 && dAlign > 0.46) {
          proj.copy(fs.mid.dir).multiplyScalar(sMid * fs.mid.len)
          perp.subVectors(rel, proj)
          if (perp.length() < 1.0 && perp.dot(fs.dorsalRef) > 0.12) {
            const tA = vA.clone().sub(fs.mid.a).dot(fs.mid.dir)
            const tB = vB.clone().sub(fs.mid.a).dot(fs.mid.dir)
            const tC = vC.clone().sub(fs.mid.a).dot(fs.mid.dir)
            let du = (ub - ua) * (tB - tA) + (uc - ua) * (tC - tA)
            let dv = (vb - va) * (tB - tA) + (vc - va) * (tC - tA)
            const dL = Math.hypot(du, dv) || 1
            addToAcc(dipAcc[f], uMid, vMidUv, du / dL, dv / dL)
          }
        }

        rel.subVectors(vMid, fs.dist.a)
        const sCheck = rel.dot(fs.dist.dir) / fs.dist.len
        const sEnd = fs.sMax - 0.03
        const sStart = sEnd - (fs.isThumb ? 0.84 : 0.72)
        const sCenter = (sStart + sEnd) * 0.5
        const sHalf = (sEnd - sStart) * 0.5
        if (sCheck >= sStart - 0.25 && sCheck <= fs.sMax + 0.15 && dAlign >= 0.30) {
          const latAxis = new THREE.Vector3().crossVectors(fs.dist.dir, fs.dorsalRef).normalize()
          const evalVert = (vp: THREE.Vector3) => {
            const r = vp.clone().sub(fs.dist.a)
            return { sv: r.dot(fs.dist.dir) / fs.dist.len, lv: r.dot(latAxis), dv: r.dot(fs.dorsalRef) }
          }
          const eA = evalVert(vA), eB = evalVert(vB), eC = evalVert(vC)
          const halfNailW = fs.isThumb ? 0.60 : 0.44
          if (Math.max(eA.dv, eB.dv, eC.dv) > 0.08 && Math.min(Math.abs(eA.lv), Math.abs(eB.lv), Math.abs(eC.lv)) < halfNailW * 1.45) {
            const minX = Math.max(0, Math.floor(Math.min(ua, ub, uc)) - 1)
            const maxX = Math.min(W - 1, Math.ceil(Math.max(ua, ub, uc)) + 1)
            const minY = Math.max(0, Math.floor(Math.min(va, vb, vc)) - 1)
            const maxY = Math.min(H - 1, Math.ceil(Math.max(va, vb, vc)) + 1)
            const denom = (vb - vc) * (ua - uc) + (uc - ub) * (va - vc)
            const maxTriSpan = Math.max(40, Math.ceil(160 * uvScale))
            if (Math.abs(denom) > 1e-4 && (maxX - minX) < maxTriSpan && (maxY - minY) < maxTriSpan) {
              for (let py = minY; py <= maxY; py++) {
                for (let px = minX; px <= maxX; px++) {
                  const wA = ((vb - vc) * (px - uc) + (uc - ub) * (py - vc)) / denom
                  const wB = ((vc - va) * (px - uc) + (ua - uc) * (py - vc)) / denom
                  const wC = 1.0 - wA - wB
                  if (wA < -0.02 || wB < -0.02 || wC < -0.02) continue
                  const spx = wA * eA.sv + wB * eB.sv + wC * eC.sv
                  const lpx = wA * eA.lv + wB * eB.lv + wC * eC.lv
                  const dpx = wA * eA.dv + wB * eB.dv + wC * eC.dv
                  if (dpx < 0.08) continue
                  const sn = (spx - sCenter) / sHalf
                  const ln = lpx / halfNailW
                  const sdf = Math.pow(Math.abs(sn), 2.5) + Math.pow(Math.abs(ln), 2.5)
                  if (sdf <= 1.15) {
                    if (sdf > 0.94) {
                      const rimA = Math.max(0, 1.0 - Math.abs(sdf - 1.03) / 0.12)
                      dCtx.fillStyle = `rgba(148, 86, 74, ${(rimA * 0.16).toFixed(3)})`
                      dCtx.fillRect(px, py, 1.5, 1.5)
                      bCtx.fillStyle = `rgba(68, 68, 68, ${(rimA * 0.45).toFixed(3)})`
                      bCtx.fillRect(px, py, 1.5, 1.5)
                    } else {
                      const edgeAA = smoothstep(clamp((0.94 - sdf) / 0.16, 0, 1))
                      const tNail = clamp((spx - sStart) / (sEnd - sStart), 0, 1)
                      const tipW = smoothstep(clamp((tNail - 0.80) / 0.16, 0, 1))
                      const lunulaW = smoothstep(clamp((0.24 - tNail) / 0.18, 0, 1)) * Math.max(0, 1 - ln * ln * 1.4)
                      const rCol = Math.round(lerp(lerp(232, 248, lunulaW * 0.55), 252, tipW))
                      const gCol = Math.round(lerp(lerp(168, 224, lunulaW * 0.55), 240, tipW))
                      const bCol = Math.round(lerp(lerp(172, 220, lunulaW * 0.55), 232, tipW))
                      const alpha = lerp(0.52, 0.76, tipW) * edgeAA
                      glossCtx.fillStyle = `rgba(102,102,102,${edgeAA})`
                      glossCtx.fillRect(px, py, 1.5, 1.5)
                      dCtx.fillStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${alpha.toFixed(3)})`
                      dCtx.fillRect(px, py, 1.5, 1.5)
                      bCtx.fillStyle = `rgba(148, 148, 148, ${(0.75 * edgeAA).toFixed(2)})`
                      bCtx.fillRect(px, py, 1.5, 1.5)
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    const drawKnuckleCreases = (acc: UvAccumulator, numLines: number, widthScale: number, strength: number): void => {
      if (acc.cnt < 3) return
      const cu = acc.su / acc.cnt, cv = acc.sv / acc.cnt
      const dLen = Math.hypot(acc.sdu, acc.sdv) || 1
      const du = acc.sdu / dLen, dv = acc.sdv / dLen
      const pu = -dv, pv = du
      const span = Math.max(26 * uvScale, Math.min(76 * uvScale, Math.hypot(acc.maxU - acc.minU, acc.maxV - acc.minV) * widthScale))

      const rg = dCtx.createRadialGradient(cu, cv, 2 * uvScale, cu, cv, span * 0.85)
      rg.addColorStop(0, `rgba(190, 74, 58, ${(0.12 * strength).toFixed(3)})`)
      rg.addColorStop(1, 'rgba(190, 74, 58, 0)')
      dCtx.fillStyle = rg
      dCtx.beginPath(); dCtx.arc(cu, cv, span * 0.85, 0, Math.PI * 2); dCtx.fill()

      for (let i = 0; i < numLines; i++) {
        const frac = (i / (numLines - 1)) * 2 - 1
        const offsetDist = frac * span * 0.34
        const halfLen = span * (0.48 - Math.abs(frac) * 0.14)
        const archBend = -frac * span * 0.14
        const sx = cu + du * offsetDist - pu * halfLen
        const sy = cv + dv * offsetDist - pv * halfLen
        const ex = cu + du * offsetDist + pu * halfLen
        const ey = cv + dv * offsetDist + pv * halfLen
        const cxCtrl = cu + du * (offsetDist + archBend)
        const cyCtrl = cv + dv * (offsetDist + archBend)
        const lineFade = 1.0 - Math.abs(frac) * 0.35

        dCtx.strokeStyle = `rgba(255, 245, 234, ${(0.14 * strength * lineFade).toFixed(3)})`
        dCtx.lineWidth = Math.max(0.75, 1.6 * uvScale)
        dCtx.lineCap = 'round'
        dCtx.beginPath()
        dCtx.moveTo(sx + du * 1.4 * uvScale, sy + dv * 1.4 * uvScale)
        dCtx.quadraticCurveTo(cxCtrl + du * 1.4 * uvScale, cyCtrl + dv * 1.4 * uvScale, ex + du * 1.4 * uvScale, ey + dv * 1.4 * uvScale)
        dCtx.stroke()

        dCtx.strokeStyle = `rgba(116, 58, 42, ${(0.20 * strength * lineFade).toFixed(3)})`
        dCtx.lineWidth = Math.max(0.65, 1.35 * uvScale)
        dCtx.beginPath()
        dCtx.moveTo(sx, sy)
        dCtx.quadraticCurveTo(cxCtrl, cyCtrl, ex, ey)
        dCtx.stroke()

        bCtx.strokeStyle = `rgba(36, 36, 36, ${(0.62 * strength * lineFade).toFixed(3)})`
        bCtx.lineWidth = Math.max(0.85, 1.8 * uvScale)
        bCtx.lineCap = 'round'
        bCtx.beginPath()
        bCtx.moveTo(sx, sy)
        bCtx.quadraticCurveTo(cxCtrl, cyCtrl, ex, ey)
        bCtx.stroke()
      }
    }

    for (let f = 0; f < 5; f++) {
      if (mcpAcc[f].cnt >= 2) {
        const mu = mcpAcc[f].su / mcpAcc[f].cnt, mv = mcpAcc[f].sv / mcpAcc[f].cnt
        const mg = dCtx.createRadialGradient(mu, mv, 4 * uvScale, mu, mv, 44 * uvScale)
        mg.addColorStop(0, 'rgba(186, 72, 58, 0.10)')
        mg.addColorStop(1, 'rgba(186, 72, 58, 0)')
        dCtx.fillStyle = mg
        dCtx.beginPath(); dCtx.arc(mu, mv, 44 * uvScale, 0, Math.PI * 2); dCtx.fill()
      }
      drawKnuckleCreases(pipAcc[f], 5, 0.85, 1.0)
      drawKnuckleCreases(dipAcc[f], 3, 0.72, 0.72)

      const ha = hairAcc[f]
      if (ha.cnt >= 3) {
        const cu = ha.su / ha.cnt, cv = ha.sv / ha.cnt
        const dLen = Math.hypot(ha.sdu, ha.sdv) || 1
        const du = ha.sdu / dLen, dv = ha.sdv / dLen
        const pu = -dv, pv = du
        const patchSpan = Math.max(22 * uvScale, Math.min(58 * uvScale, Math.hypot(ha.maxU - ha.minU, ha.maxV - ha.minV) * 0.55))
        const nHairs = (f === 2 || f === 3) ? 18 : 11
        for (let h = 0; h < nHairs; h++) {
          const along = ((rnd() + rnd()) - 1.0) * patchSpan * 0.52
          const across = ((rnd() + rnd()) - 1.0) * patchSpan * 0.34
          const hx = cu + du * along + pu * across
          const hy = cv + dv * along + pv * across
          const hLen = (7.0 + rnd() * 6.5) * uvScale
          const angOff = (rnd() - 0.5) * 0.28 + (across / patchSpan) * 0.22
          const ca = Math.cos(angOff), sa = Math.sin(angOff)
          const dx = (du * ca - dv * sa) * hLen
          const dy = (du * sa + dv * ca) * hLen
          dCtx.strokeStyle = `rgba(62, 42, 30, ${(0.11 + rnd() * 0.09).toFixed(3)})`
          dCtx.lineWidth = Math.max(0.45, (0.65 + rnd() * 0.3) * uvScale)
          dCtx.lineCap = 'round'
          dCtx.beginPath()
          dCtx.moveTo(hx, hy)
          dCtx.quadraticCurveTo(hx + dx * 0.52 + pu * (rnd() - 0.5) * 1.4 * uvScale, hy + dy * 0.52 + pv * (rnd() - 0.5) * 1.4 * uvScale, hx + dx, hy + dy)
          dCtx.stroke()
        }
      }
    }

    nCtx.drawImage(skinTextures.map.image as CanvasImageSource, 0, 0, W, H)
    nCtx.drawImage(detailCanvas, 0, 0, W, H)

    bakedTex = new THREE.CanvasTexture(nailCanvas)
    bakedTex.colorSpace = THREE.SRGBColorSpace
    bakedTex.wrapS = bakedTex.wrapT = THREE.RepeatWrapping
    bakedTex.anisotropy = qualityProfile.anisotropy

    handBumpTex = new THREE.CanvasTexture(bumpCanvas)
    handBumpTex.wrapS = handBumpTex.wrapT = THREE.RepeatWrapping
    handBumpTex.anisotropy = qualityProfile.anisotropy

    handGlossTex = new THREE.CanvasTexture(glossCanvas)
    handGlossTex.wrapS = handGlossTex.wrapT = THREE.RepeatWrapping

    bakedHandMat = skinMaterial.clone()
    bakedHandMat.vertexColors = true
    bakedHandMat.shadowSide = THREE.BackSide
    applySkinDiffusion(bakedHandMat)
    bakedHandMat.roughnessMap = handGlossTex
    bakedHandMat.map = bakedTex
    bakedHandMat.bumpMap = handBumpTex
    bakedHandMat.bumpScale = 0.033
    bakedHandMat.needsUpdate = true
    skinnedMesh.material = bakedHandMat

    repaintSkinBase = (nextTextures: SkinTextureSet) => {
      if (!nextTextures.map.image || !bakedTex) return
      nCtx.clearRect(0, 0, W, H)
      nCtx.drawImage(nextTextures.map.image as CanvasImageSource, 0, 0, W, H)
      nCtx.drawImage(detailCanvas, 0, 0, W, H)
      bakedTex.needsUpdate = true
    }
  }

  skinnedMesh.geometry = smoothGeo
  oldGeo.dispose()

  const newSkeleton = new THREE.Skeleton(newBones, newInverses)
  skinnedMesh.bind(newSkeleton, skinnedMesh.bindMatrix)

  const forearmRestWorldQuat = new THREE.Quaternion()
  forearmBone.getWorldQuaternion(forearmRestWorldQuat)
  const parentInvWorldQuat = new THREE.Quaternion()
  if (forearmBone.parent) forearmBone.parent.getWorldQuaternion(parentInvWorldQuat)
  parentInvWorldQuat.invert()

  return {
    wristFit,
    wristPivotPalm,
    measuredRingRadii,
    forearmBone,
    restQuat: forearmBone.quaternion.clone(),
    forearmRestWorldQuat,
    parentInvWorldQuat,
    repaintSkinBase,
    disposeBakedTextures() {
      bakedTex?.dispose()
      handBumpTex?.dispose()
      handGlossTex?.dispose()
      bakedHandMat?.dispose()
    },
  }
}
