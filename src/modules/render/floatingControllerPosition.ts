export interface FloatingPosition {
  x: number
  y: number
}

export interface FloatingRatio {
  xRatio: number
  yRatio: number
}

export const FLOATING_CONTROLLER_MARGIN_PX = 8

export function clampFloatingRatio(value: number | undefined, fallback = 0): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.max(0, Math.min(1, value))
}

export function clampFloatingPosition(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = FLOATING_CONTROLLER_MARGIN_PX,
): FloatingPosition {
  const safeW = Math.max(0, width)
  const safeH = Math.max(0, height)
  const maxX = Math.max(margin, viewportWidth - safeW - margin)
  const maxY = Math.max(margin, viewportHeight - safeH - margin)
  return {
    x: Math.round(Math.max(margin, Math.min(maxX, x))),
    y: Math.round(Math.max(margin, Math.min(maxY, y))),
  }
}

export function positionToRatio(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = FLOATING_CONTROLLER_MARGIN_PX,
): FloatingRatio {
  const availW = Math.max(1, viewportWidth - Math.max(0, width) - margin * 2)
  const availH = Math.max(1, viewportHeight - Math.max(0, height) - margin * 2)
  return {
    xRatio: clampFloatingRatio((x - margin) / availW, 0),
    yRatio: clampFloatingRatio((y - margin) / availH, 0),
  }
}

export function ratioToClampedPosition(
  xRatio: number,
  yRatio: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = FLOATING_CONTROLLER_MARGIN_PX,
): FloatingPosition {
  const availW = Math.max(0, viewportWidth - Math.max(0, width) - margin * 2)
  const availH = Math.max(0, viewportHeight - Math.max(0, height) - margin * 2)
  const rawX = margin + clampFloatingRatio(xRatio, 0.02) * availW
  const rawY = margin + clampFloatingRatio(yRatio, 0.62) * availH
  return clampFloatingPosition(rawX, rawY, width, height, viewportWidth, viewportHeight, margin)
}
