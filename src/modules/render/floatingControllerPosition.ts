export interface FloatingPosition {
  x: number
  y: number
}

export interface FloatingRatio {
  xRatio: number
  yRatio: number
}

export interface RectLike {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export const FLOATING_CONTROLLER_MARGIN_PX = 8
export const FLOATING_DOCK_PADDING_PX = 18
export const FLOATING_UNDOCK_DRAG_THRESHOLD_PX = 14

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

export function isOverDockTarget(
  pointerX: number,
  pointerY: number,
  floatingRect: RectLike | null,
  dockRect: RectLike | null,
  padding = FLOATING_DOCK_PADDING_PX,
): boolean {
  if (!dockRect || dockRect.width <= 0 || dockRect.height <= 0) return false
  const pointerInside =
    pointerX >= dockRect.left - padding &&
    pointerX <= dockRect.right + padding &&
    pointerY >= dockRect.top - padding &&
    pointerY <= dockRect.bottom + padding
  if (pointerInside) return true
  if (!floatingRect || floatingRect.width <= 0 || floatingRect.height <= 0) return false
  const centerX = floatingRect.left + floatingRect.width / 2
  return (
    centerX >= dockRect.left &&
    centerX <= dockRect.right &&
    floatingRect.top <= dockRect.bottom + padding &&
    floatingRect.bottom >= dockRect.top - padding
  )
}

export function shouldUndockFromTopBar(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  topBarBottom: number,
  threshold = FLOATING_UNDOCK_DRAG_THRESHOLD_PX,
): boolean {
  if (Math.hypot(currentX - startX, currentY - startY) >= threshold) return true
  return Number.isFinite(topBarBottom) && currentY > topBarBottom + 4
}

export function computePointerAnchoredFloatingPosition(
  pointerX: number,
  pointerY: number,
  width: number,
  height: number,
  mode: 'grid' | 'horizontal' | 'collapsed',
  viewportWidth: number,
  viewportHeight: number,
): FloatingPosition {
  const rawX = mode === 'grid' ? pointerX - width / 2 : pointerX - 14
  const rawY = mode === 'grid' ? pointerY - 16 : pointerY - height / 2
  return clampFloatingPosition(rawX, rawY, width, height, viewportWidth, viewportHeight)
}
