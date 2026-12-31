import * as THREE from 'three'

/**
 * Procedural, tileable "crystal / cut ice" tangent-space normal map.
 * Ported from notefall (src/notes/looks/crystalNormal.ts).
 */
export type CrystalBumpOpts = {
  /** Texture size in px (square). Default 1024. */
  size?: number
  /** Random seed; any number. Default 3. */
  seed?: number
  /** Large stones per tile edge (lattice period). Default 9. */
  scale?: number
  /** Bump strength 0..1 (facet tilt). Default 0.5. */
  depth?: number
}

export const CRYSTAL_BUMP_DEFAULTS: Required<CrystalBumpOpts> = {
  size: 1024,
  seed: 3,
  scale: 9,
  depth: 0.5,
}

const STRENGTH = 0.62
const EDGE_LO = 0.1
const EDGE_HI = 0.45
const EDGE_IN = 0
const EDGE_OUT = 0.75

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`

const fragmentShader = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform float uCells;
  uniform float uCellsFine;
  uniform float uSeed;
  uniform float uGain;
  uniform vec2 uTexel;
  uniform float uSize;

  const float EDGE_LO = ${EDGE_LO.toFixed(4)}, EDGE_HI = ${EDGE_HI.toFixed(4)};
  const float EDGE_IN = ${EDGE_IN.toFixed(4)}, EDGE_OUT = ${EDGE_OUT.toFixed(4)};
  float gEdge;

  void crease(float gap, vec2 dg) {
    float dl = length(dg);
    if (dl < 1e-5) return;
    float px = max(gap, 0.0) / dl * uSize;
    gEdge = max(gEdge, smoothstep(EDGE_LO, EDGE_HI, dl * uGain) * (1.0 - smoothstep(EDGE_IN, EDGE_OUT, px)));
  }

  vec4 hash4(vec2 c, float salt) {
    vec4 p = vec4(dot(c, vec2(127.1, 311.7)), dot(c, vec2(269.5, 183.3)), dot(c, vec2(419.2, 371.9)), dot(c, vec2(73.7, 251.3)));
    return fract(sin(p + uSeed * 17.31 + salt) * 43758.5453);
  }
  vec4 hash4b(vec2 c, float salt) { return hash4(c + 0.37 * salt, salt + 3.1); }

  vec3 stoneImpl(vec2 d, vec2 cell, float salt, vec3 act, float edges) {
    vec4 r0 = hash4(cell, salt);
    vec4 r1 = hash4b(cell, salt + 1.0);
    vec2 tg = (r1.xy - 0.5) * 0.35;
    d -= (r1.zw - 0.5) * 0.3;
    float top = 0.4 + 0.12 * r0.z;
    vec3 best = vec3(top + dot(tg, d), tg);
    if (edges > 0.0) crease((best.x - act.x) * edges, best.yz - act.yz);
    float rot = r0.w * 6.2831853;
    for (int k = 0; k < 4; k++) {
      float fk = float(k);
      vec4 rk = hash4(cell + vec2(fk * 7.0 + 1.0, 3.0), salt + 5.0);
      float a = rot + (fk + 0.7 * (rk.x - 0.5)) * 1.5707963;
      vec2 dir = vec2(cos(a), sin(a));
      float sl = mix(0.12, 0.6, rk.y);
      float h = top + sl * (mix(-0.05, 0.12, rk.w) - dot(dir, d));
      if (h < best.x) best = vec3(h, -sl * dir);
      if (edges > 0.0) crease((h - act.x) * edges, -sl * dir - act.yz);
    }
    for (int k = 0; k < 5; k++) {
      float fk = float(k);
      vec4 rk = hash4(cell + vec2(fk * 7.0 + 2.0, 17.0), salt + 9.0);
      float a = rot + (fk + 0.5 + 0.7 * (rk.x - 0.5)) * 1.2566371;
      vec2 dir = vec2(cos(a), sin(a));
      float sl = mix(0.6, 1.0, rk.y);
      float h = top + sl * (mix(0.3, 0.45, rk.w) - dot(dir, d));
      if (h < best.x) best = vec3(h, -sl * dir);
      if (edges > 0.0) crease((h - act.x) * edges, -sl * dir - act.yz);
    }
    return best;
  }
  vec3 stone(vec2 d, vec2 cell, float salt) { return stoneImpl(d, cell, salt, vec3(0.0), 0.0); }

  vec3 layer(vec2 uv, float cells, float salt) {
    vec2 p = uv * cells;
    vec2 ip = floor(p - 0.5), fp = p - ip;
    vec3 acc = vec3(-1e9, 0.0, 0.0);
    vec3 st[16];
    vec2 wd = vec2(0.0), wc = vec2(0.0);
    float wsz = 1.0;
    for (int j = -1; j <= 2; j++) {
      for (int i = -1; i <= 2; i++) {
        vec2 o = vec2(float(i), float(j));
        vec2 cell = mod(ip + o, cells);
        vec4 r = hash4(cell, salt + 11.0);
        vec2 d = fp - (o + 0.1 + 0.8 * r.xy);
        float sz = mix(0.85, 1.15, r.z);
        vec3 s = stone(d / sz, cell, salt);
        s.x *= sz;
        st[(j + 1) * 4 + i + 1] = s;
        if (s.x > acc.x) { acc = s; wd = d / sz; wc = cell; wsz = sz; }
      }
    }
    for (int n = 0; n < 16; n++) crease((acc.x - st[n].x) / cells, acc.yz - st[n].yz);
    stoneImpl(wd, wc, salt, vec3(acc.x / wsz, acc.yz), wsz / cells);
    acc.x /= cells;
    return acc;
  }

  vec2 slopeAt(vec2 uv) {
    gEdge = 0.0;
    vec3 big = layer(uv, uCells, 0.0);
    float eBig = gEdge;
    gEdge = 0.0;
    vec3 fine = layer(uv, uCellsFine, 29.0);
    fine.x -= 0.16 / uCells;
    gEdge = fine.x > big.x ? gEdge : eBig;
    crease(abs(fine.x - big.x), fine.yz - big.yz);
    return fine.x > big.x ? fine.yz : big.yz;
  }

  void main() {
    vec2 g = vec2(0.0);
    float e = 0.0;
    g += slopeAt(fract(vUv + uTexel * vec2( 0.125,  0.375))); e += gEdge;
    g += slopeAt(fract(vUv + uTexel * vec2(-0.375,  0.125))); e += gEdge;
    g += slopeAt(fract(vUv + uTexel * vec2(-0.125, -0.375))); e += gEdge;
    g += slopeAt(fract(vUv + uTexel * vec2( 0.375, -0.125))); e += gEdge;
    g *= 0.25;
    vec3 n = normalize(vec3(-g * uGain, 1.0));
    gl_FragColor = vec4(n.xy * 0.5 + 0.5, n.z, 1.0 - 0.25 * e);
  }
`

/** Bake a crystal / cut-ice normal map on the GPU. The returned texture owns a render target; dispose() the texture. */
export function makeCrystalNormal(renderer: THREE.WebGLRenderer, opts: CrystalBumpOpts = {}): THREE.Texture {
  const o = { ...CRYSTAL_BUMP_DEFAULTS, ...opts }
  const size = Math.max(4, Math.round(o.size))
  const cells = Math.max(1, Math.round(o.scale))
  const rt = new THREE.WebGLRenderTarget(size, size, {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    magFilter: THREE.LinearFilter,
    minFilter: THREE.LinearMipmapLinearFilter,
    generateMipmaps: true,
    depthBuffer: false,
    colorSpace: THREE.NoColorSpace,
  })

  const material = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      uCells: { value: cells },
      uCellsFine: { value: Math.max(2, Math.round(cells * 2.2)) },
      uSeed: { value: o.seed % 1000 },
      uGain: { value: Math.max(0, o.depth) * STRENGTH },
      uTexel: { value: new THREE.Vector2(1 / size, 1 / size) },
      uSize: { value: size },
    },
    depthTest: false,
    depthWrite: false,
  })
  const scene = new THREE.Scene()
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  quad.frustumCulled = false
  scene.add(quad)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)

  const prevTarget = renderer.getRenderTarget()
  const prevAutoClear = renderer.autoClear
  const prevScissorTest = renderer.getScissorTest()
  const prevViewport = renderer.getViewport(new THREE.Vector4())
  renderer.autoClear = true
  renderer.setScissorTest(false)
  renderer.setRenderTarget(rt)
  renderer.render(scene, camera)
  renderer.setRenderTarget(prevTarget)
  renderer.setViewport(prevViewport)
  renderer.setScissorTest(prevScissorTest)
  renderer.autoClear = prevAutoClear

  material.dispose()
  quad.geometry.dispose()

  const tex = rt.texture
  tex.name = 'crystalNormal'
  let freed = false
  tex.addEventListener('dispose', () => {
    if (freed) return
    freed = true
    rt.dispose()
  })
  return tex
}
