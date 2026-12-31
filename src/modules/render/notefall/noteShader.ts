import { GEM_FACETS_GLSL, ANGLED_FACETS_GLSL } from './gemFacets'
import { REALISTIC_SHADING_GLSL } from './realistic'
import {
  MATERIAL_REFLECTIVE,
  MATERIAL_REALISTIC,
  MATERIAL_SPRITE,
  SHAPE_GEM,
  SHAPE_ANGLED,
} from './noteLookProfiles'

// GLSL ES 3.00 falling-note shader ported from notefall (src/notes/noteShader.ts),
// adapted for PianoGame's 2D CSS-pixel orthographic stage (premultiplied sRGB output).

export const NOTE_VERTEX_SHADER = /* glsl */ `
precision highp float;

in vec4 iRect;      // (centerX, centerY, width, height) in CSS px (y up)
in vec4 iSeedSel;   // (seedX, seedY, blackKey, reserved)
in vec4 iTintAlpha; // (linearR, linearG, linearB, alphaMul)

uniform float uMargin;

out vec2 vLocal;
out vec2 vSize;
out vec2 vSeed;
out float vBlack;
out vec2 vWorld;
out vec2 vCenter;
out vec3 vTint;
out float vAlpha;

void main() {
  vec2 size = iRect.zw;
  vSize = size;
  vSeed = iSeedSel.xy;
  vBlack = iSeedSel.z;
  vTint = iTintAlpha.rgb;
  vAlpha = iTintAlpha.a;
  vLocal = position.xy * (size + 2.0 * uMargin);
  vCenter = iRect.xy;
  vWorld = vCenter + vLocal;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(vWorld, 0.0, 1.0);
}
`

export const NOTE_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

in vec2 vLocal;
in vec2 vSize;
in vec2 vSeed;
in float vBlack;
in vec2 vWorld;
in vec2 vCenter;
in vec3 vTint;
in float vAlpha;

layout(location = 0) out vec4 outColor;

uniform float uOpacity;
uniform float uRadius;
uniform float uClipMinY;
uniform float uClipMaxY;
uniform float uMargin;

uniform int uMaterial;
uniform int uShape;
uniform float uUnit;
uniform float uBevelW, uBevelD, uBevelProfile, uBevelSoft, uBevelReflect, uRimShade, uRimFade;
uniform vec3 uKey, uFill;
uniform float uKeyI, uFillI, uAmbient, uReflect, uTransparency, uSaturation, uSheen;

uniform sampler2D uPattern;
uniform float uPatternTile, uContrast, uBrightness, uLock, uDistort, uPatternAmount;
uniform float uDriftX;
uniform sampler2D uNoteTex;
uniform float uNoteTexAmount, uNoteTexTile;

uniform sampler2D uAlbedoMap, uGlossMap, uEmissiveMap;
uniform float uAlbedoGain, uSpecular, uEmission, uSurfaceContrast;
uniform float uBumpZEnc;
uniform float uKnee, uKneeSoft, uRibbon;

uniform sampler2D uBump;
uniform float uBumpTile, uBumpDepth, uBumpSoft, uMelt, uScatter, uFacetEdges;
uniform float uFacetMap;
uniform float uScroll;
uniform float uTime;

uniform float uCloud, uCloudTile, uCloudSoft, uCloudClear;
uniform float uHighlight, uHighlightThr, uHighlightSoft;
uniform float uFrost, uFrostGrain, uFrostTile, uFrostVeil;
uniform float uBandW, uBandBright, uBandBlend, uGapW, uGapDark;
uniform vec3 uBandColor;

uniform float uAuroraAmount, uAuroraScale;
uniform float uAngledInteriorAlpha;

uniform float u2dRimW, u2dRimTilt, u2dGloss, u2dGlossPow, u2dExposure, u2dWhiten, u2dWhitenStart, u2dKeySplit;
uniform vec3 u2dFill;
uniform float u2dShimmer, u2dShimmerGain, u2dShimmerCell, u2dShimmerSpeed;
uniform int u2dOutline;
uniform float u2dOutW, u2dOutTint, u2dOutShade, u2dOutGrey, u2dOutBright;

// PianoGame overlays (surface pattern, custom image, border, glow)
uniform sampler2D uSurfPat;
uniform float uSurfPatOpacity;
uniform float uSurfPatTilePx;

uniform sampler2D uOverlayTex;
uniform float uOverlayOpacity;
uniform float uOverlayAspect;

uniform float uBorderW;
uniform vec4 uBorderColor;

uniform float uGlowStrength;
uniform float uGlowR;
uniform float uGlowTail;
uniform float uGlowWhiten;
uniform float uUseCustomGlowColor;
uniform vec3 uGlowColor;

float sdRoundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, vec2(0.0))) - r;
}

vec2 sdRoundedBoxDir(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  vec2 s = sign(p + 1e-6);
  if (max(q.x, q.y) > 0.0) {
    vec2 m = max(q, 0.0);
    float l = length(m);
    return l > 1e-6 ? s * m / l : (q.x > q.y ? vec2(s.x, 0.0) : vec2(0.0, s.y));
  }
  return q.x > q.y ? vec2(s.x, 0.0) : vec2(0.0, s.y);
}

vec3 linearToSrgb(vec3 c) {
  c = max(c, 0.0);
  vec3 s = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  return mix(s, c, step(1.0, c));
}

vec3 hueShiftSrgb(vec3 col, float angleRad) {
  const vec3 k = vec3(0.57735027);
  float c = cos(angleRad);
  float s = sin(angleRad);
  return col * c + cross(k, col) * s + k * dot(k, col) * (1.0 - c);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vnoise2(vec2 x) {
  vec2 i = floor(x), f = fract(x), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}

float cloudField(vec2 x, float t) {
  float s = 0.0, a = 0.5, n = 0.0;
  for (int o = 0; o < 3; o++) {
    s += a * vnoise2(x + vec2(0.37, -0.61) * t * (1.0 + float(o) * 0.5));
    n += a;
    x = mat2(1.6, 1.2, -1.2, 1.6) * x;
    a *= 0.45;
  }
  return s / n;
}

${GEM_FACETS_GLSL}
${ANGLED_FACETS_GLSL}
${REALISTIC_SHADING_GLSL}

vec2 songFrame(vec2 c, vec2 o) { return vec2(o.x, c.y + o.y + uScroll); }
float keyHash(vec2 c) { return hash12(vec2(floor(c.x * 0.5 + 0.5) * 0.731, 4.17)); }

vec2 noteMapUv(vec2 c, vec2 o, float seedY, float tile, out mat2 R) {
  R = mat2(1.0);
  vec2 local = o;
  vec2 off = vec2(0.0, seedY * 64.0);
  if (uScatter > 0.0) {
    local = songFrame(c, o);
    float h = keyHash(c);
    float k = floor(fract(h * 3.71) * 4.0);
    vec2 cs = k < 0.5 ? vec2(1.0, 0.0) : k < 1.5 ? vec2(0.0, 1.0) : k < 2.5 ? vec2(-1.0, 0.0) : vec2(0.0, -1.0);
    float fl = fract(h * 11.3) > 0.5 ? -1.0 : 1.0;
    R = mat2(cs.x * fl, cs.y * fl, -cs.y, cs.x);
    off = vec2(fract(h * 7.13), fract(h * 5.17)) * 64.0 * tile;
  }
  return (R * local + off) / max(tile, 1.0);
}

float patternTap(vec2 puv) { return dot(texture(uPattern, fract(puv)).rgb, vec3(0.3333)); }

float patternAt(vec2 c, vec2 o, vec2 s, vec2 bend) {
  vec2 carried = vec2(o.x, c.y + o.y + uScroll);
  vec2 q = mix(c + o, carried + s.x * uPatternTile * vec2(1.0, 0.61), uLock);
  q.x -= uDriftX;
  vec2 b = uDistort * uPatternTile * bend;
  vec2 puv = (q + b) / max(uPatternTile, 1.0);
  float pat = patternTap(puv);
  if (uFrost > 0.0) {
    float acc = pat, rad = 0.06 * uFrost;
    vec2 gq = uScatter > 0.0 ? songFrame(c, o) / max(uFrostTile, 0.5) + keyHash(c) * 71.0 : o / max(uFrostTile, 0.5) + s.x * 7.0;
    vec2 jit = (vec2(vnoise2(gq), vnoise2(gq + 17.3)) - 0.5) * uFrostGrain * rad * 2.0;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 2.39996, rr = rad * sqrt((float(i) + 0.5) / 8.0);
      acc += patternTap(puv + jit + rr * vec2(cos(a), sin(a)));
    }
    pat = mix(pat, acc / 9.0, min(uFrost, 1.0));
  }
  if (uRibbon > 0.0) {
    float e = 2.0 / 512.0;
    float g = clamp(length(vec2(patternTap(puv + vec2(e, 0.0)) - pat, patternTap(puv + vec2(0.0, e)) - pat)) * 6.0, 0.0, 1.0);
    float plateau = smoothstep(0.45, 0.9, pat) * (1.0 - g);
    pat = mix(pat, pat * (1.0 - 0.55 * plateau) + 0.35 * g, uRibbon);
  }
  pat = mix(0.35, pat, uPatternAmount);
  if (uNoteTexAmount > 0.0) {
    vec2 qt = mix(c + o, carried, uLock) + b * (uNoteTexTile / max(uPatternTile, 1.0));
    pat *= mix(1.0, 2.2 * texture(uNoteTex, fract(qt / max(uNoteTexTile, 1.0))).r, uNoteTexAmount);
  }
  return pat;
}

float s2dFbm(vec2 x) {
  float s = 0.0, a = 0.5;
  for (int o = 0; o < 4; o++) { s += a * vnoise2(x); x = mat2(1.7, 1.1, -1.1, 1.7) * x + 3.1; a *= 0.5; }
  return s / 0.9375;
}

float s2dShimmerAt(vec2 p, float t) {
  vec2 q = p / max(u2dShimmerCell, 1.0);
  float swell = s2dFbm(q * 0.35 + vec2(0.11 * t, -0.07 * t));
  vec2 w = vec2(s2dFbm(q * 0.6 + vec2(0.0, 0.2 * t)), s2dFbm(q * 0.6 + vec2(4.7, -0.17 * t)));
  float f = s2dFbm(q + 1.2 * w + vec2(0.13 * t, 0.0));
  float line = pow(1.0 - abs(2.0 * f - 1.0), 6.0);
  return 0.4 + 0.6 * (swell - 0.5) + 0.9 * line;
}

float s2dLight(vec3 N, vec3 L, float I) {
  if (I <= 0.0) return 0.0;
  vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
  return I * (0.8 * max(dot(N, L), 0.0) + u2dGloss * pow(max(dot(N, H), 0.0), u2dGlossPow));
}

float s2dShade(vec3 N) { return max(s2dLight(N, uKey, uKeyI) + s2dLight(N, u2dFill, uFillI), uAmbient); }

vec3 s2dTone(vec3 tint, float s) {
  vec3 c = tint * min(s * u2dExposure, 1.0);
  return c + (1.0 - c) * u2dWhiten * max(s - u2dWhitenStart, 0.0);
}

vec4 shadeSprite(vec2 p, vec2 halfSize, float r, vec3 tint, float d, float aa) {
  vec2 g = sdRoundedBoxDir(p, halfSize, r);
  float cover = clamp(0.5 - d / aa, 0.0, 1.0);
  float oA = 0.0;
  vec3 oCol = vec3(0.0);
  if (u2dOutline > 0) {
    float lo = u2dOutline == 1 ? -0.5 * u2dOutW : 0.0;
    float mid = lo + 0.5 * u2dOutW, hw = 0.5 * u2dOutW;
    float db = abs(d - mid) - hw;
    oA = clamp(0.5 - db / aa, 0.0, 1.0);
    oCol = mix(vec3(u2dOutGrey), tint * u2dOutShade, u2dOutTint) * u2dOutBright;
  }
  vec3 col = vec3(0.0);
  float A = 0.0;
  if (cover > 0.0) {
    float band = min(u2dRimW, min(halfSize.x, halfSize.y));
    float t = clamp(-d / max(band, 1e-4), 0.0, 1.0);
    float tilt = u2dRimTilt * pow(1.0 - t, 1.4);
    vec3 N = vec3(g * sin(tilt), cos(tilt));
    vec3 alb = tint;
    float gain = 1.0;
    if (u2dShimmer > 0.0) {
      vec2 q = vec2(p.x, vWorld.y + uScroll) + vSeed * 40.0;
      gain *= u2dShimmerGain * (1.0 - 0.5 * u2dShimmer + u2dShimmer * s2dShimmerAt(q, uTime * u2dShimmerSpeed));
    }
    col = clamp(s2dTone(alb * gain, s2dShade(N)) + (vBlack > 0.5 ? -u2dKeySplit : u2dKeySplit), 0.0, 1.0);
    A = cover;
  }
  vec3 C = col * A;
  if (u2dOutline == 1) { C = oCol * oA + C * (1.0 - oA); A = oA + A * (1.0 - oA); }
  else if (u2dOutline == 2) { C += oCol * oA * (1.0 - A); A += oA * (1.0 - A); }
  return vec4(clamp(C / max(A, 1e-4), 0.0, 1.0), A);
}

float cloudAt(vec2 c, vec2 o, float sx, float w) {
  vec2 cq = uScatter > 0.0
    ? songFrame(c, o) / max(uCloudTile, 1.0) + keyHash(c) * 170.0
    : (c + o - uLock * c) / max(uCloudTile, 1.0) + sx * 17.0;
  return smoothstep(0.5 - w, 0.5 + w, cloudField(cq, uTime * 0.08));
}

vec2 bumpAt(vec2 c, vec2 o, float sy, float lod) {
  mat2 R;
  vec3 bt = texture(uBump, noteMapUv(c, o, sy, uBumpTile, R), max(lod, 0.0)).rgb;
  if (uBumpZEnc > 0.5) bt.z = bt.z * 2.0 - 1.0;
  return transpose(R) * ((bt.xy * 2.0 - 1.0) / max(bt.z, 0.3));
}

float knee(float v) {
  if (uKnee <= 0.0 || v <= uKnee) return v;
  float x = v - uKnee, s = max(uKneeSoft, 1e-3);
  return uKnee + s * x / (s + x);
}

float envOf(float pat) { return knee((pat - 0.5) * uContrast + 0.5 + uBrightness); }

vec3 shadeBody(vec3 N, vec3 Np, vec3 tint, vec2 buv, vec2 c, vec2 o, vec2 s, out float alpha) {
  float key = max(dot(N, uKey), 0.0) * uKeyI;
  float fill = max(dot(N, uFill), 0.0) * uFillI;
  if (uMaterial == ${MATERIAL_REALISTIC}) {
    float pat = patternAt(c, o, s, realisticEnvBend(Np, 1.0));
    alpha = 1.0 - uTransparency * (1.0 - clamp(pat, 0.0, 1.0));
    RealisticLights L = RealisticLights(uKey, uKeyI, uFill, uFillI, uAmbient);
    RealisticParams P = RealisticParams(uAlbedoGain, uReflect, uSpecular, uEmission, uSheen, uContrast);
    vec3 alb = max(mix(texture(uAlbedoMap, buv, 16.0).rgb, texture(uAlbedoMap, buv).rgb, uSurfaceContrast), 0.0);
    return realisticShade(tint, alb, texture(uGlossMap, buv), N, texture(uEmissiveMap, buv).rgb,
                          vec3(knee(pat + uBrightness)), L, P);
  }
  float pat = patternAt(c, o, s, Np.xy / max(Np.z, 0.25));
  float env = envOf(pat);
  alpha = 1.0 - uTransparency * (1.0 - clamp(pat, 0.0, 1.0));
  vec3 col = tint * (uReflect * env + key + fill + uAmbient);
  float hot = smoothstep(0.6, 1.25, env);
  col += (1.0 - col) * hot * uSheen;
  col *= mix(0.72, 1.0, smoothstep(0.0, 0.45, env));
  return col;
}

void main() {
  if (vSize.x < 0.01 || vSize.y < 0.01) discard;
  vec2 halfSize = vSize * 0.5;
  vec2 p = vLocal;
  float r = max(0.0, min(uRadius, min(halfSize.x, halfSize.y) - 0.01));

  float dOwn = sdRoundedBox(p, halfSize, r);
  float dShape = uShape == ${SHAPE_GEM} ? gemOutlineSdf(p, halfSize, uRadius)
               : uShape == ${SHAPE_ANGLED} ? angledFrameSdf(p, halfSize, uBevelW, uRadius)
               : dOwn;
  float dOuter = uShape == ${SHAPE_GEM} ? dShape : dOwn;
  float aa = max(fwidth(dShape), 0.5);
  vec2 dWorldDx = dFdx(vWorld);
  vec2 dWorldDy = dFdy(vWorld);

  if (vWorld.y < uClipMinY || vWorld.y > uClipMaxY) discard;

#ifdef GLOW_PASS
  if (uGlowStrength <= 0.001) discard;
  float gDist = max(dOuter, 0.0);
  float gR = max(uGlowR, 1.0);
  float halo = uGlowStrength * ((1.0 - uGlowTail) * exp(-(gDist * gDist) / (gR * gR)) + uGlowTail * exp(-gDist / (gR * 1.8)));
  halo *= 1.0 - smoothstep(uMargin * 0.55, uMargin, gDist);
  halo = clamp(halo * uOpacity * vAlpha, 0.0, 1.0);
  if (halo < 0.003) discard;
  vec3 tintSrgb = linearToSrgb(vTint);
  vec3 gCol = uUseCustomGlowColor > 0.5 ? uGlowColor : mix(tintSrgb, vec3(1.0), uGlowWhiten);
  outColor = vec4(gCol * halo, halo);
  return;
#endif

  float alpha = clamp(-dShape / aa + 0.5, 0.0, 1.0);
  bool sprite = uMaterial == ${MATERIAL_SPRITE};
  bool lit = uMaterial == ${MATERIAL_REFLECTIVE} || uMaterial == ${MATERIAL_REALISTIC};
  bool inAngledInterior = (uShape == ${SHAPE_ANGLED}) && (uAngledInteriorAlpha > 0.001) && (dOwn <= 0.0) && (alpha < 0.999);

  if (!sprite && alpha <= 0.001 && !inAngledInterior) discard;

  vec3 tint = linearToSrgb(vTint);
  if (uAuroraAmount > 0.0) {
    float wave = sin((vWorld.y + uScroll) / max(uAuroraScale, 1.0) + vWorld.x / (max(uAuroraScale, 1.0) * 1.8) + uTime * 0.9);
    float shift = wave * 0.95;
    vec3 shifted = clamp(hueShiftSrgb(tint, shift), 0.0, 1.0);
    tint = mix(tint, shifted, uAuroraAmount);
  }

  vec3 col = tint;
  float bodyAlpha = 1.0;

  if (sprite) {
    vec4 sp = shadeSprite(p, halfSize, r, tint, dOwn, aa);
    if (sp.a < 0.003) discard;
    col = sp.rgb;
    alpha = sp.a;
  } else if (lit) {
    vec2 gC = vCenter;
    vec2 gO = p;
    vec2 gS = vSeed;

    float cloudC = 0.0;
    if (uCloud > 0.0 || uCloudClear > 0.0 || uMelt > 0.0) {
      float w = mix(0.04, 0.45, uCloudSoft);
      cloudC = cloudAt(gC, gO, gS.x, w);
    }

    mat2 bR;
    vec2 buv = noteMapUv(gC, gO, gS.y, uBumpTile, bR);
    float melt = uMelt * ((uCloud > 0.0 || uCloudClear > 0.0) ? cloudC : 1.0);
    vec2 bump = bumpAt(gC, gO, gS.y, uBumpSoft + melt * 4.0);

    float facetEdge = 0.0;
    if (uFacetEdges > 0.0 && uFacetMap > 0.5) {
      float gs = exp2(max(uBumpSoft, 0.0)) / max(uBumpTile, 1.0);
      facetEdge = 1.0 - textureGrad(uBump, buv, bR * dWorldDx * gs, bR * dWorldDy * gs).a;
    }

    bump *= uBumpDepth;
    vec2 geo, geoB = vec2(0.0), bmp = bump;
    float wB = 0.0;
    if (uShape == ${SHAPE_GEM}) {
      float id, edge, idB; vec3 nB;
      vec3 n = gemFacets(p, halfSize, uBevelW, uBevelD, uRadius, aa, id, edge, nB, idB, wB);
      geo = n.xy / max(n.z, 0.15);
      geoB = nB.xy / max(nB.z, 0.15);
    } else if (uShape == ${SHAPE_ANGLED}) {
      vec3 n = angledNormal(p, halfSize, uBevelW, uRadius, uBevelD);
      geo = n.xy / max(n.z, 0.15);
      bmp = bump * 0.35;
    } else {
      float bw = min(uBevelW, min(halfSize.x, halfSize.y));
      float rb = clamp(max(r, bw), 0.0, min(halfSize.x, halfSize.y) - 1e-3);
      float t = clamp(-dShape / max(bw, 1e-4), 0.0, 1.0);
      float roundP = (1.0 - t) * (1.0 - t);
      float chamfer = 1.0 - smoothstep(1.0 - max(uBevelSoft, 1e-3), 1.0, t);
      float rim = mix(roundP, chamfer, uBevelProfile);
      geo = sdRoundedBoxDir(p, halfSize, rb) * rim * uBevelD;
      bmp = bump * mix(1.0, 0.35, rim);
    }

    vec2 slope = geo + bmp;
    vec2 bendGeo = uDistort * geo * uBevelReflect;
    float patAA = 1.0 - uRimFade * smoothstep(0.01, 0.05, length(fwidth(bendGeo)));
    vec2 slopeP = slope - geo * (1.0 - uBevelReflect * patAA);

    col = shadeBody(normalize(vec3(slope, 1.0)), normalize(vec3(slopeP, 1.0)), tint, buv, gC, gO, gS, bodyAlpha);
    if (wB > 0.0) {
      float alphaB;
      vec3 colB = shadeBody(normalize(vec3(geoB + bmp, 1.0)), normalize(vec3(geoB * uBevelReflect + bmp, 1.0)), tint, buv, gC, gO, gS, alphaB);
      col = mix(col, colB, wB);
      bodyAlpha = mix(bodyAlpha, alphaB, wB);
    }

    if (uShape != ${SHAPE_GEM} && uShape != ${SHAPE_ANGLED} && uRimShade != 0.0) {
      col *= 1.0 - uRimShade * clamp(length(geo) / max(uBevelD, 1e-3), 0.0, 1.0);
    }
    if (uCloud > 0.0 || uCloudClear > 0.0) {
      col += mix(tint, vec3(1.0), 0.3) * cloudC * uCloud;
      bodyAlpha *= mix(1.0, 0.25 + 0.75 * cloudC, uCloudClear);
    }
    col = max(mix(vec3(dot(col, vec3(0.299, 0.587, 0.114))), col, uSaturation), 0.0);

    if (uFrostVeil > 0.0) {
      float gn = uFrostGrain > 0.0 ? vnoise2(vec2(p.x, vWorld.y + uScroll) / max(uFrostTile, 0.5) + 3.7) - 0.5 : 0.0;
      float hot = smoothstep(0.5, 1.0, dot(col, vec3(0.299, 0.587, 0.114)));
      float v = uFrostVeil * 0.35 * (1.0 + uFrostGrain * 1.6 * gn * (1.0 - hot));
      col = mix(col, mix(tint, vec3(1.0), 0.5) * 0.55, clamp(v, 0.0, 1.0));
    }

    if (uHighlight > 0.0) {
      float l = dot(col, vec3(0.299, 0.587, 0.114));
      float h = smoothstep(uHighlightThr, uHighlightThr + max(uHighlightSoft, 0.02), l);
      col = mix(col, vec3(1.0 + 0.5 * uHighlight), h * h * min(uHighlight, 1.0));
      bodyAlpha = max(bodyAlpha, h * min(uHighlight, 1.0));
    }

    if (facetEdge > 0.0) {
      float lum = dot(col, vec3(0.299, 0.587, 0.114));
      col += mix(tint, vec3(1.0), 0.3) * facetEdge * uFacetEdges * 0.32 * (1.0 - smoothstep(0.35, 0.85, lum));
    }

    if (uBandW > 0.0) {
      float e = -dShape;
      float band = 1.0 - smoothstep(uBandW - aa, uBandW + aa, e);
      float gap = smoothstep(uBandW - aa, uBandW + aa, e) * (1.0 - smoothstep(uBandW + uGapW - aa, uBandW + uGapW + aa, e));
      vec3 bandCol = mix(uBandColor, mix(tint, vec3(1.0), 0.45), uBandBlend);
      col = mix(col, bandCol * uBandBright, band);
      col *= 1.0 - uGapDark * gap;
      bodyAlpha = mix(bodyAlpha, 1.0, band);
    }

    col = clamp(col, 0.0, 1.0);
  }

  float finalA = alpha * bodyAlpha;

  // Hollow angled frame interior tint (outline style)
  if (inAngledInterior) {
    float intCover = clamp(0.5 - dOwn / aa, 0.0, 1.0);
    float intA = uAngledInteriorAlpha * intCover;
    float outA = finalA + intA * (1.0 - finalA);
    col = (col * finalA + tint * intA * (1.0 - finalA)) / max(outA, 1e-4);
    finalA = outA;
  }

  // PianoGame procedural surface pattern overlay (fixed pixel scale, locked to note scroll)
  if (uSurfPatOpacity > 0.001 && dOuter <= 0.5) {
    vec2 spUv = vec2(p.x, vWorld.y + uScroll) / max(uSurfPatTilePx, 1.0);
    vec4 patSample = texture(uSurfPat, fract(spUv));
    float pa = patSample.a * uSurfPatOpacity * clamp(0.5 - dOuter / aa, 0.0, 1.0);
    col = mix(col, patSample.rgb, pa);
  }

  // PianoGame custom overlay image (cover-fit against uncropped vSize)
  if (uOverlayOpacity > 0.001 && dOuter <= 0.5) {
    vec2 uv = vec2(p.x / vSize.x + 0.5, 0.5 + p.y / vSize.y);
    float boxAspect = vSize.x / max(vSize.y, 1.0);
    if (uOverlayAspect > boxAspect) {
      float scale = boxAspect / max(uOverlayAspect, 1e-4);
      uv.x = (uv.x - 0.5) * scale + 0.5;
    } else {
      float scale = uOverlayAspect / max(boxAspect, 1e-4);
      uv.y = (uv.y - 0.5) * scale + 0.5;
    }
    vec4 ov = texture(uOverlayTex, clamp(uv, 0.0, 1.0));
    float oa = ov.a * uOverlayOpacity * clamp(0.5 - dOuter / aa, 0.0, 1.0);
    col = mix(col, ov.rgb, oa);
  }

  // PianoGame custom border stroke
  if (uBorderW > 0.01 && uBorderColor.a > 0.001 && dOuter > -uBorderW - aa && dOuter <= aa) {
    float outerM = clamp(0.5 - dOuter / aa, 0.0, 1.0);
    float innerM = clamp(0.5 + (dOuter + uBorderW) / aa, 0.0, 1.0);
    float ba = outerM * innerM * uBorderColor.a;
    float outA = ba + finalA * (1.0 - ba);
    col = (uBorderColor.rgb * ba + col * finalA * (1.0 - ba)) / max(outA, 1e-4);
    finalA = outA;
  }

  finalA *= uOpacity * vAlpha;
  if (finalA < 0.003) discard;
  outColor = vec4(clamp(col, 0.0, 1.0) * finalA, finalA);
}
`
