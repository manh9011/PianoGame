import type { Matrix4 } from 'three'

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export function smoothstep(t: number): number {
  const c = clamp(t, 0, 1)
  return c * c * (3 - 2 * c)
}

export interface XPositioned {
  x: number
}

/** Return first sorted key whose horizontal distance is strictly below tolerance. */
export function findFirstWithinX<T extends XPositioned>(
  sortedKeys: readonly T[],
  x: number,
  tolerance: number,
): T | undefined {
  let low = 0
  let high = sortedKeys.length
  const minX = x - tolerance

  while (low < high) {
    const mid = (low + high) >>> 1
    if (sortedKeys[mid].x <= minX) low = mid + 1
    else high = mid
  }

  const candidate = sortedKeys[low]
  return candidate !== undefined && Math.abs(x - candidate.x) < tolerance ? candidate : undefined
}

export function updateWorldInverse(worldMatrix: Matrix4, inverse: Matrix4): Matrix4 {
  return inverse.copy(worldMatrix).invert()
}
