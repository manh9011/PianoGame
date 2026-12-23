import { createPianoKeys, WHITE_KEY_COUNT } from '../render/pianoGeometry'
import { clamp, findFirstWithinX, lerp, smoothstep } from './mathUtils'

export const WHITE_KEY_PITCH = 2.4
export const WHITE_KEY_LEN = 15.0
export const BLACK_KEY_WIDTH = 0.67 * WHITE_KEY_PITCH
export const BLACK_KEY_LEN = 9.5
export const BLACK_KEY_H = 1.32
export const FINGERTIP_PAD_RADIUS = 0.3
export const THUMB_PAD_RADIUS = 0.42
export const CENTER_WHITE_X = WHITE_KEY_COUNT / 2

export interface Hand3dKey {
  midi: number
  isBlack: boolean
  x: number
  zStrike: number
  yTop: number
  pressAmt: number
  targetPress: number
}

export interface KeyboardSurface3d {
  blackKeys: readonly Hand3dKey[]
  blackKeyHalfWidth: number
  whiteKeyLength: number
}

export interface KeyboardLayout3d {
  keysMap: Map<number, Hand3dKey>
  blackKeys: Hand3dKey[]
  c4Key: Hand3dKey | undefined
  surface: KeyboardSurface3d
}

/**
 * Build the 3D virtual keyboard directly from PianoGame's 2D pianoGeometry
 * so every white and black key X center aligns pixel-for-pixel with PianoKeyboard.vue.
 */
export function createKeyboardLayout3d(): KeyboardLayout3d {
  const keys2d = createPianoKeys()
  const keysMap = new Map<number, Hand3dKey>()
  const blackKeys: Hand3dKey[] = []

  for (const key2d of keys2d) {
    const centerWhiteUnits = key2d.x + key2d.width * 0.5
    const x = (centerWhiteUnits - CENTER_WHITE_X) * WHITE_KEY_PITCH
    const key3d: Hand3dKey = {
      midi: key2d.noteId,
      isBlack: key2d.black,
      x,
      zStrike: key2d.black ? 0.45 : 4.5,
      yTop: key2d.black ? BLACK_KEY_H + 0.15 : 0,
      pressAmt: 0,
      targetPress: 0,
    }
    keysMap.set(key2d.noteId, key3d)
    if (key2d.black) blackKeys.push(key3d)
  }

  blackKeys.sort((a, b) => a.x - b.x)

  return {
    keysMap,
    blackKeys,
    c4Key: keysMap.get(60),
    surface: {
      blackKeys,
      blackKeyHalfWidth: BLACK_KEY_WIDTH * 0.5,
      whiteKeyLength: WHITE_KEY_LEN,
    },
  }
}

export function getKeyLiveSurfaceY(key: Pick<Hand3dKey, 'isBlack' | 'pressAmt' | 'yTop'>): number {
  const drop = key.isBlack ? 1.12 : 1.45
  return key.yTop - key.pressAmt * drop
}

export function getKeyboardSurfaceYAt(surface: KeyboardSurface3d, x: number, z: number): number {
  if (z < -surface.whiteKeyLength / 2 || z > surface.whiteKeyLength / 2 + 1.0) return 0.0
  if (z <= 2.35) {
    const key = findFirstWithinX(surface.blackKeys, x, surface.blackKeyHalfWidth * 0.62)
    if (key) return getKeyLiveSurfaceY(key)
  }
  return 0.0
}

const WHITE_STEM_OFFSET: Readonly<Record<number, number>> = {
  0: -0.24,
  2: 0,
  4: 0.24,
  5: -0.28,
  7: -0.08,
  9: 0.08,
  11: 0.28,
}

export function computeNaturalStrikeXZ(
  key: Pick<Hand3dKey, 'isBlack' | 'midi' | 'x' | 'zStrike'>,
  fingerIndex: number,
  wristZ: number,
  idealReachZ: number,
  handSize: number,
  output: { x: number; z: number } = { x: 0, z: 0 },
): { x: number; z: number } {
  if (key.isBlack) {
    const naturalZ = wristZ - idealReachZ * handSize
    output.x = key.x
    output.z = clamp(lerp(key.zStrike, naturalZ, 0.55), -3.8, fingerIndex === 0 ? 0.65 : 1.35)
    return output
  }

  const baseWhiteZ = fingerIndex === 0 ? 5.65 : fingerIndex === 4 ? 4.65 : 4.45
  const naturalZ = wristZ - idealReachZ * handSize
  const blend = fingerIndex === 0 ? 0.35 : fingerIndex === 4 ? 0.72 : 0.85
  const minWhiteZ = fingerIndex === 0 ? 1.8 : fingerIndex === 4 ? 2.65 : -3.2
  const z = clamp(lerp(baseWhiteZ, naturalZ, blend), minWhiteZ, 6.0)
  let x = key.x
  if (z < 2.2) x += (WHITE_STEM_OFFSET[key.midi % 12] || 0) * smoothstep((2.2 - z) / 1.4)
  output.x = x
  output.z = z
  return output
}
