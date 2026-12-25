export type Hand3dSkinTone = 'fair' | 'natural' | 'warm' | 'deep'
export type Hand3dWristAccessory = 'none' | 'watch' | 'bracelet' | 'beads'
export type Hand3dFingerRing = 'none' | 'gold' | 'gem' | 'dual'
export type Hand3dVisibleHands = 'auto' | 'both' | 'left' | 'right'
export type Hand3dQuality = 'balanced' | 'high'
export type Hand3dSide = 'left' | 'right'

export interface Hand3dQualityProfile {
  quality: Hand3dQuality
  pixelRatioCap: number
  skinTextureSize: number
  handTextureSize: number
  subdivideHands: boolean
  shadowMapSize: number
  anisotropy: number
  antialias: boolean
}

export const HAND3D_QUALITY_PROFILES: Readonly<Record<Hand3dQuality, Hand3dQualityProfile>> = {
  balanced: {
    quality: 'balanced',
    pixelRatioCap: 1.25,
    skinTextureSize: 384,
    handTextureSize: 1024,
    subdivideHands: true,
    shadowMapSize: 1024,
    anisotropy: 4,
    antialias: true,
  },
  high: {
    quality: 'high',
    pixelRatioCap: 1.75,
    skinTextureSize: 512,
    handTextureSize: 1024,
    subdivideHands: true,
    shadowMapSize: 2048,
    anisotropy: 4,
    antialias: true,
  },
}

export interface Hand3dConfig {
  opacity: number
  visibleHands: Hand3dVisibleHands
  skinTone: Hand3dSkinTone
  wristAccessory: Hand3dWristAccessory
  fingerRing: Hand3dFingerRing
  handScale: number
  restFingerCurl: number
  dynamics: number
  cameraTiltDeg: number
  quality: Hand3dQuality
}

export interface HandChoreographyNoteItem {
  midi: number
  finger: number
  vel?: number
  dBeats?: number
}

export interface HandChoreographyEvent {
  t: number
  d: number
  hand: Hand3dSide
  notes: HandChoreographyNoteItem[]
  accent?: number
  staccato?: boolean
  trill?: boolean
  wristLift?: number
  wristRoll?: number
  tuck?: number
  nextThumbMidi?: number
}

export interface HandPedalEvent {
  beat: number
  cc: number
  val: number
}

export const HAND3D_DEFAULTS = {
  show3dHands: false,
  hand3dOpacity: 0.6,
  hand3dVisibleHands: 'auto' as Hand3dVisibleHands,
  hand3dSkinTone: 'fair' as Hand3dSkinTone,
  hand3dWristAccessory: 'beads' as Hand3dWristAccessory,
  hand3dFingerRing: 'gem' as Hand3dFingerRing,
  hand3dScale: 1.0,
  hand3dRestCurl: 0.35,
  hand3dDynamics: 1.15,
  hand3dCameraTilt: 0,
  hand3dApronScale: 100,
  hand3dQuality: 'balanced' as Hand3dQuality,
}

export function clampHand3dOpacity(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : HAND3D_DEFAULTS.hand3dOpacity
  return Math.max(0.15, Math.min(1, Math.round(n * 20) / 20))
}

export function clampHand3dScale(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : HAND3D_DEFAULTS.hand3dScale
  return Math.max(0.78, Math.min(1.22, Math.round(n * 100) / 100))
}

export function clampHand3dRestCurl(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : HAND3D_DEFAULTS.hand3dRestCurl
  return Math.max(0, Math.min(1, Math.round(n * 20) / 20))
}

export function clampHand3dDynamics(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : HAND3D_DEFAULTS.hand3dDynamics
  return Math.max(0.55, Math.min(1.5, Math.round(n * 20) / 20))
}

export function clampHand3dCameraTilt(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : HAND3D_DEFAULTS.hand3dCameraTilt
  return Math.max(0, Math.min(30, Math.round(n)))
}

export function clampHand3dApronScale(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : HAND3D_DEFAULTS.hand3dApronScale
  return Math.max(0, Math.min(120, Math.round(n / 5) * 5))
}

export function normalizeHand3dSkinTone(value: unknown): Hand3dSkinTone {
  return value === 'fair' || value === 'natural' || value === 'warm' || value === 'deep' ? value : 'fair'
}

export function normalizeHand3dWristAccessory(value: unknown): Hand3dWristAccessory {
  return value === 'none' || value === 'watch' || value === 'bracelet' || value === 'beads' ? value : 'beads'
}

export function normalizeHand3dFingerRing(value: unknown): Hand3dFingerRing {
  return value === 'none' || value === 'gold' || value === 'gem' || value === 'dual' ? value : 'gem'
}

export function normalizeHand3dVisibleHands(value: unknown): Hand3dVisibleHands {
  return value === 'both' || value === 'left' || value === 'right' ? value : 'auto'
}

export function normalizeHand3dQuality(value: unknown): Hand3dQuality {
  return value === 'high' ? 'high' : 'balanced'
}
