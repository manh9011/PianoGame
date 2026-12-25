<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlayerStore } from '../../stores/playerStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { getTempoPointAtMicroseconds, microsecondsPerQuarterToBpm } from '../../modules/midi/midiTempo'
import {
  clampFloatingPosition,
  computeCornerResizeResult,
  computeMaxScaleForViewport,
  computePointerAnchoredFloatingPosition,
  FLOATING_CONTROLLER_DEFAULT_SCALE,
  positionToRatio,
  ratioToClampedPosition,
  type FloatingResizeCorner,
  type RectLike,
} from '../../modules/render/floatingControllerPosition'
import BaseButton from '../ui/BaseButton.vue'

const props = defineProps<{
  playbackBlocked?: boolean
  dockHover?: boolean
  externalDragPoint?: { x: number; y: number } | null
}>()

const emit = defineEmits<{
  dragStart: []
  dragMove: [payload: { clientX: number; clientY: number; rect: RectLike }]
  dragEnd: [payload: { clientX: number; clientY: number; rect: RectLike; cancelled: boolean }]
}>()

const { t } = useI18n()
const player = usePlayerStore()
const settings = useSettingsStore()

const rootRef = ref<HTMLElement | null>(null)
const pos = ref({ x: 12, y: 200 })
const dragging = ref(false)
const resizing = ref(false)
const liveScale = ref<number | null>(null)
const viewportSize = ref({
  width: typeof window !== 'undefined' ? window.innerWidth : 1280,
  height: typeof window !== 'undefined' ? window.innerHeight : 720,
})
let activePointerId: number | null = null
let dragStartClientX = 0
let dragStartClientY = 0
let dragOriginX = 0
let dragOriginY = 0
let activeResizePointerId: number | null = null
let activeResizeCorner: FloatingResizeCorner | null = null
let resizeStartClientX = 0
let resizeStartClientY = 0
let resizeStartScale = FLOATING_CONTROLLER_DEFAULT_SCALE
let resizeStartRect: RectLike | null = null
let resizeObserver: ResizeObserver | null = null

const currentSpeed = computed(() => player.session?.speed ?? 100)

const baseBPM = computed(() => {
  const session = player.session
  if (!session?.tempoMap.length) return 120
  const currentUs = Math.max(0, session.currentUs)
  const tempoPoint = getTempoPointAtMicroseconds(currentUs, session.tempoMap)
  return microsecondsPerQuarterToBpm(tempoPoint.microsecondsPerQuarter)
})

const currentBPM = computed(() => Math.round(baseBPM.value * (currentSpeed.value / 100)))
const currentZoomPercent = computed(() => settings.zoomPercent)

const playButtonTitle = computed(() => {
  if (player.interactionLocked) return t('play.playLocked')
  if (props.playbackBlocked) return t('sheetMusic.waitingReady')
  return t('play.playPause')
})

const playbackControlsDisabled = computed(() => !!props.playbackBlocked)
const speedControlsDisabled = computed(() => playbackControlsDisabled.value || !player.session?.modeConfig.speedChangeAllowed)
const seekControlsDisabled = computed(() => playbackControlsDisabled.value || !player.canSeek)

const effectiveScale = computed(() => {
  const base = getBaseUnscaledSize()
  const maxScale = computeMaxScaleForViewport(base.width, base.height, viewportSize.value.width, viewportSize.value.height)
  const target = liveScale.value ?? settings.floatingControllerScale
  return Math.min(maxScale, target)
})

const rootStyle = computed(() => ({
  transform: `translate3d(${pos.value.x}px, ${pos.value.y}px, 0)`,
  '--fc-scale': String(effectiveScale.value),
}))

function togglePlayback() {
  if (props.playbackBlocked) return
  if (player.playbackRunning) player.stopPlayback()
  else player.start()
}

function seekToPreviousBookmark() {
  player.seekToPreviousBookmark()
}

function seekToNextBookmark() {
  player.seekToNextBookmark()
}

function increaseSpeed() {
  if (!player.session?.modeConfig.speedChangeAllowed) return
  player.setSpeed(Math.min(400, (player.session?.speed ?? 100) + 10))
}

function decreaseSpeed() {
  if (!player.session?.modeConfig.speedChangeAllowed) return
  player.setSpeed(Math.max(10, (player.session?.speed ?? 100) - 10))
}

function zoomOut() {
  settings.setZoomPercent(Math.max(50, currentZoomPercent.value - 10))
}

function zoomIn() {
  settings.setZoomPercent(Math.min(200, currentZoomPercent.value + 10))
}

function getBaseUnscaledSize() {
  if (settings.floatingControllerCollapsed) {
    return { width: 120, height: 46 }
  }
  if (settings.floatingControllerLayout === 'horizontal') {
    return { width: 540, height: 52 }
  }
  return { width: 164, height: 164 }
}

function getFallbackSize() {
  const base = getBaseUnscaledSize()
  const scale = effectiveScale.value
  return {
    width: Math.round(base.width * scale),
    height: Math.round(base.height * scale),
  }
}

function getCurrentSize() {
  const el = rootRef.value
  const fb = getFallbackSize()
  return {
    width: el?.offsetWidth || fb.width,
    height: el?.offsetHeight || fb.height,
  }
}

function getFloatingRect(): RectLike {
  const { width, height } = getCurrentSize()
  return {
    left: pos.value.x,
    top: pos.value.y,
    right: pos.value.x + width,
    bottom: pos.value.y + height,
    width,
    height,
  }
}

function applyExternalDragPoint(point: { x: number; y: number }) {
  const { width, height } = getCurrentSize()
  const mode = settings.floatingControllerCollapsed ? 'collapsed' : settings.floatingControllerLayout
  pos.value = computePointerAnchoredFloatingPosition(
    point.x,
    point.y,
    width,
    height,
    mode,
    window.innerWidth,
    window.innerHeight,
  )
}

function commitCurrentPosition() {
  const { width, height } = getCurrentSize()
  const ratio = positionToRatio(
    pos.value.x,
    pos.value.y,
    width,
    height,
    window.innerWidth,
    window.innerHeight,
  )
  settings.setFloatingControllerPosition(ratio.xRatio, ratio.yRatio)
}

defineExpose({
  commitCurrentPosition,
  getFloatingRect,
})

function syncPositionFromRatio() {
  if (dragging.value || resizing.value || props.externalDragPoint) return
  const { width, height } = getCurrentSize()
  pos.value = ratioToClampedPosition(
    settings.floatingControllerX,
    settings.floatingControllerY,
    width,
    height,
    viewportSize.value.width,
    viewportSize.value.height,
  )
}

function handleWindowResize() {
  viewportSize.value = { width: window.innerWidth, height: window.innerHeight }
  syncPositionFromRatio()
}

function toggleCollapsed() {
  settings.setFloatingControllerCollapsed(!settings.floatingControllerCollapsed)
}

function toggleLayout() {
  const next = settings.floatingControllerLayout === 'horizontal' ? 'grid' : 'horizontal'
  settings.setFloatingControllerLayout(next)
}

function onDragStart(event: PointerEvent) {
  if (event.button !== 0 && event.pointerType === 'mouse') return
  const handle = event.currentTarget as HTMLElement | null
  if (!handle) return
  event.preventDefault()
  activePointerId = event.pointerId
  dragging.value = true
  dragStartClientX = event.clientX
  dragStartClientY = event.clientY
  dragOriginX = pos.value.x
  dragOriginY = pos.value.y
  handle.setPointerCapture(event.pointerId)
  emit('dragStart')
}

function onDragMove(event: PointerEvent) {
  if (!dragging.value || activePointerId !== event.pointerId) return
  const { width, height } = getCurrentSize()
  const nextX = dragOriginX + (event.clientX - dragStartClientX)
  const nextY = dragOriginY + (event.clientY - dragStartClientY)
  pos.value = clampFloatingPosition(nextX, nextY, width, height, window.innerWidth, window.innerHeight)
  emit('dragMove', { clientX: event.clientX, clientY: event.clientY, rect: getFloatingRect() })
}

function onDragEnd(event: PointerEvent) {
  if (!dragging.value || activePointerId !== event.pointerId) return
  const handle = event.currentTarget as HTMLElement | null
  if (handle?.hasPointerCapture(event.pointerId)) {
    handle.releasePointerCapture(event.pointerId)
  }
  const rect = getFloatingRect()
  const cancelled = event.type === 'pointercancel'
  const shouldCommit = !props.dockHover || cancelled
  dragging.value = false
  activePointerId = null
  if (shouldCommit) {
    commitCurrentPosition()
  }
  emit('dragEnd', { clientX: event.clientX, clientY: event.clientY, rect, cancelled })
}

const resizeCorners: FloatingResizeCorner[] = ['nw', 'ne', 'sw', 'se']

function onResizeStart(corner: FloatingResizeCorner, event: PointerEvent) {
  if (event.button !== 0 && event.pointerType === 'mouse') return
  const handle = event.currentTarget as HTMLElement | null
  if (!handle) return
  event.preventDefault()
  event.stopPropagation()
  activeResizePointerId = event.pointerId
  activeResizeCorner = corner
  resizing.value = true
  resizeStartClientX = event.clientX
  resizeStartClientY = event.clientY
  resizeStartScale = effectiveScale.value
  liveScale.value = resizeStartScale
  resizeStartRect = getFloatingRect()
  handle.setPointerCapture(event.pointerId)
}

function onResizeMove(event: PointerEvent) {
  if (!resizing.value || activeResizePointerId !== event.pointerId || !activeResizeCorner || !resizeStartRect) return
  event.preventDefault()
  const result = computeCornerResizeResult({
    corner: activeResizeCorner,
    startScale: resizeStartScale,
    startRect: resizeStartRect,
    deltaX: event.clientX - resizeStartClientX,
    deltaY: event.clientY - resizeStartClientY,
    viewportWidth: viewportSize.value.width,
    viewportHeight: viewportSize.value.height,
  })
  liveScale.value = result.scale
  pos.value = result.position
}

function onResizeEnd(event: PointerEvent) {
  if (!resizing.value || activeResizePointerId !== event.pointerId) return
  const handle = event.currentTarget as HTMLElement | null
  if (handle?.hasPointerCapture(event.pointerId)) {
    handle.releasePointerCapture(event.pointerId)
  }
  const cancelled = event.type === 'pointercancel'
  const finalScale = liveScale.value ?? effectiveScale.value
  const fallbackRect = resizeStartRect
  resizing.value = false
  activeResizePointerId = null
  activeResizeCorner = null
  resizeStartRect = null
  liveScale.value = null
  if (cancelled) {
    if (fallbackRect) {
      pos.value = { x: fallbackRect.left, y: fallbackRect.top }
    }
    return
  }
  settings.setFloatingControllerScale(finalScale)
  nextTick(() => {
    const { width, height } = getCurrentSize()
    pos.value = clampFloatingPosition(
      pos.value.x,
      pos.value.y,
      width,
      height,
      viewportSize.value.width,
      viewportSize.value.height,
    )
    commitCurrentPosition()
  })
}

function resetScale() {
  liveScale.value = null
  settings.setFloatingControllerScale(FLOATING_CONTROLLER_DEFAULT_SCALE)
  nextTick(() => {
    const { width, height } = getCurrentSize()
    pos.value = clampFloatingPosition(
      pos.value.x,
      pos.value.y,
      width,
      height,
      viewportSize.value.width,
      viewportSize.value.height,
    )
    commitCurrentPosition()
  })
}

watch(
  () => props.externalDragPoint,
  (point) => {
    if (!point) return
    applyExternalDragPoint(point)
    nextTick(() => {
      if (props.externalDragPoint) {
        applyExternalDragPoint(props.externalDragPoint)
      }
    })
  },
  { immediate: true },
)

watch(
  () => [settings.floatingControllerCollapsed, settings.floatingControllerLayout, settings.floatingControllerScale],
  () => {
    nextTick(syncPositionFromRatio)
  },
)

onMounted(() => {
  viewportSize.value = { width: window.innerWidth, height: window.innerHeight }
  nextTick(syncPositionFromRatio)
  window.addEventListener('resize', handleWindowResize)
  if (rootRef.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(syncPositionFromRatio)
    resizeObserver.observe(rootRef.value)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', handleWindowResize)
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <aside
    v-if="player.session"
    ref="rootRef"
    class="floating-controller"
    :class="{ collapsed: settings.floatingControllerCollapsed, dragging: dragging || !!externalDragPoint, resizing, 'dock-hover': dockHover }"
    :style="rootStyle"
    @pointerdown.stop
    @mousedown.stop
    @touchstart.stop
    @wheel.stop
  >
    <template v-if="!settings.floatingControllerCollapsed">
      <div
        v-for="corner in resizeCorners"
        :key="corner"
        class="resize-handle"
        :class="'resize-handle--' + corner"
        role="button"
        tabindex="-1"
        :title="t('play.floatingControllerResize')"
        :aria-label="t('play.floatingControllerResize')"
        @pointerdown.stop="onResizeStart(corner, $event)"
        @pointermove="onResizeMove"
        @pointerup="onResizeEnd"
        @pointercancel="onResizeEnd"
        @dblclick.stop="resetScale"
      >
        <span class="resize-corner-bracket" aria-hidden="true"></span>
      </div>
    </template>
    <div v-if="settings.floatingControllerCollapsed" class="collapsed-bar">
      <div
        class="drag-handle drag-handle--compact"
        role="button"
        tabindex="0"
        :title="t('play.floatingControllerDrag')"
        :aria-label="t('play.floatingControllerDrag')"
        @pointerdown="onDragStart"
        @pointermove="onDragMove"
        @pointerup="onDragEnd"
        @pointercancel="onDragEnd"
      >
        <span class="grip-dots grip-dots--vertical" aria-hidden="true">
          <i v-for="dot in 8" :key="dot"></i>
        </span>
      </div>

      <BaseButton
        variant="icon"
        class="ctrl-btn"
        data-help-anchor="play-pause"
        :disabled="playbackControlsDisabled"
        :title="playButtonTitle"
        :aria-label="player.playbackRunning ? t('play.stop') : t('play.play')"
        @click="togglePlayback"
      >
        <i :class="player.playbackRunning ? 'fas fa-stop' : 'fas fa-play'"></i>
      </BaseButton>

      <button
        type="button"
        class="collapse-btn"
        :title="t('play.floatingControllerExpand')"
        :aria-label="t('play.floatingControllerExpand')"
        @click="toggleCollapsed"
      >
        <i class="fas fa-chevron-up"></i>
      </button>
    </div>

    <div v-else class="expanded-shell" :class="'layout-' + settings.floatingControllerLayout">
      <div v-if="settings.floatingControllerLayout === 'grid'" class="controller-header">
        <div
          class="drag-handle"
          role="button"
          tabindex="0"
          :title="t('play.floatingControllerDrag')"
          :aria-label="t('play.floatingControllerDrag')"
          @pointerdown="onDragStart"
          @pointermove="onDragMove"
          @pointerup="onDragEnd"
          @pointercancel="onDragEnd"
        >
          <span class="grip-dots" aria-hidden="true">
            <i v-for="dot in 8" :key="dot"></i>
          </span>
        </div>
        <button
          type="button"
          class="collapse-btn"
          :title="t('play.floatingControllerHorizontal')"
          :aria-label="t('play.floatingControllerHorizontal')"
          @click="toggleLayout"
        >
          <i class="fas fa-arrows-left-right"></i>
        </button>
        <button
          type="button"
          class="collapse-btn"
          :title="t('play.floatingControllerCollapse')"
          :aria-label="t('play.floatingControllerCollapse')"
          @click="toggleCollapsed"
        >
          <i class="fas fa-chevron-down"></i>
        </button>
      </div>

      <div
        v-else
        class="drag-handle drag-handle--vertical"
        role="button"
        tabindex="0"
        :title="t('play.floatingControllerDrag')"
        :aria-label="t('play.floatingControllerDrag')"
        @pointerdown="onDragStart"
        @pointermove="onDragMove"
        @pointerup="onDragEnd"
        @pointercancel="onDragEnd"
      >
        <span class="grip-dots grip-dots--vertical" aria-hidden="true">
          <i v-for="dot in 8" :key="dot"></i>
        </span>
      </div>

      <div class="controller-controls">
        <BaseButton
          variant="icon"
          class="ctrl-btn"
          data-help-anchor="play-pause"
          :disabled="playbackControlsDisabled"
          :title="playButtonTitle"
          :aria-label="player.playbackRunning ? t('play.stop') : t('play.play')"
          @click="togglePlayback"
        >
          <i :class="player.playbackRunning ? 'fas fa-stop' : 'fas fa-play'"></i>
        </BaseButton>
        <BaseButton
          variant="icon"
          class="ctrl-btn"
          data-help-anchor="previous-bookmark"
          :disabled="seekControlsDisabled"
          :title="t('play.previousBookmark')"
          :aria-label="t('play.previousBookmark')"
          @click="seekToPreviousBookmark"
        >
          <i class="fas fa-step-backward"></i>
        </BaseButton>
        <BaseButton
          variant="icon"
          class="ctrl-btn"
          data-help-anchor="next-bookmark"
          :disabled="seekControlsDisabled"
          :title="t('play.nextBookmark')"
          :aria-label="t('play.nextBookmark')"
          @click="seekToNextBookmark"
        >
          <i class="fas fa-step-forward"></i>
        </BaseButton>

        <BaseButton
          variant="icon"
          class="ctrl-btn"
          data-help-anchor="speed-down"
          :disabled="speedControlsDisabled"
          :title="t('play.speedDown')"
          :aria-label="t('play.speedDown')"
          @click="decreaseSpeed"
        >
          <i class="fas fa-minus"></i>
        </BaseButton>
        <div class="metric-cell">
          <div class="metric-primary">{{ currentSpeed }}%</div>
          <div class="metric-secondary">{{ t('play.bpmLabel', { value: currentBPM }) }}</div>
        </div>
        <BaseButton
          variant="icon"
          class="ctrl-btn"
          data-help-anchor="speed-up"
          :disabled="speedControlsDisabled"
          :title="t('play.speedUp')"
          :aria-label="t('play.speedUp')"
          @click="increaseSpeed"
        >
          <i class="fas fa-plus"></i>
        </BaseButton>

        <BaseButton
          variant="icon"
          class="ctrl-btn"
          data-help-anchor="zoom-out"
          :title="t('play.zoomOut', 'Zoom out')"
          :aria-label="t('play.zoomOut', 'Zoom out')"
          @click="zoomOut"
        >
          <i class="fas fa-search-minus"></i>
        </BaseButton>
        <div class="metric-cell">
          <div class="metric-primary">{{ currentZoomPercent }}%</div>
          <div class="metric-secondary">Zoom</div>
        </div>
        <BaseButton
          variant="icon"
          class="ctrl-btn"
          data-help-anchor="zoom-in"
          :title="t('play.zoomIn', 'Zoom in')"
          :aria-label="t('play.zoomIn', 'Zoom in')"
          @click="zoomIn"
        >
          <i class="fas fa-search-plus"></i>
        </BaseButton>
      </div>

      <div v-if="settings.floatingControllerLayout === 'horizontal'" class="horizontal-actions">
        <button
          type="button"
          class="collapse-btn collapse-btn--tall"
          :title="t('play.floatingControllerGrid')"
          :aria-label="t('play.floatingControllerGrid')"
          @click="toggleLayout"
        >
          <i class="fas fa-th"></i>
        </button>
        <button
          type="button"
          class="collapse-btn collapse-btn--tall"
          :title="t('play.floatingControllerCollapse')"
          :aria-label="t('play.floatingControllerCollapse')"
          @click="toggleCollapsed"
        >
          <i class="fas fa-chevron-down"></i>
        </button>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.floating-controller {
  --fc-scale: 1;
  position: fixed;
  top: 0;
  left: 0;
  z-index: 45;
  border-radius: calc(12px * var(--fc-scale));
  background: var(--color-bg-tooltip);
  border: 1px solid var(--color-border-default);
  box-shadow: var(--shadow-lg);
  backdrop-filter: blur(8px);
  user-select: none;
  touch-action: none;
}

.floating-controller.dragging {
  opacity: 0.94;
}

.floating-controller.resizing {
  opacity: 0.96;
}

.floating-controller.dock-hover {
  opacity: 0.72;
  border-color: var(--color-accent-blue);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-accent-blue) 35%, transparent), var(--shadow-lg);
}

.resize-handle {
  position: absolute;
  width: 16px;
  height: 16px;
  z-index: 3;
  display: flex;
  touch-action: none;
}

.resize-handle--nw { top: -4px; left: -4px; align-items: flex-start; justify-content: flex-start; cursor: nwse-resize; }
.resize-handle--ne { top: -4px; right: -4px; align-items: flex-start; justify-content: flex-end; cursor: nesw-resize; }
.resize-handle--sw { bottom: -4px; left: -4px; align-items: flex-end; justify-content: flex-start; cursor: nesw-resize; }
.resize-handle--se { bottom: -4px; right: -4px; align-items: flex-end; justify-content: flex-end; cursor: nwse-resize; }

.resize-corner-bracket {
  display: block;
  width: calc(10px * var(--fc-scale));
  height: calc(10px * var(--fc-scale));
  min-width: 8px;
  min-height: 8px;
  border-color: var(--color-border-strong);
  border-style: solid;
  border-width: 0;
  transition: border-color 0.15s ease;
}

.resize-handle:hover .resize-corner-bracket,
.floating-controller.resizing .resize-corner-bracket {
  border-color: var(--color-text-primary);
}

.resize-handle--nw .resize-corner-bracket { border-top-width: 2.5px; border-left-width: 2.5px; border-top-left-radius: calc(10px * var(--fc-scale)); }
.resize-handle--ne .resize-corner-bracket { border-top-width: 2.5px; border-right-width: 2.5px; border-top-right-radius: calc(10px * var(--fc-scale)); }
.resize-handle--sw .resize-corner-bracket { border-bottom-width: 2.5px; border-left-width: 2.5px; border-bottom-left-radius: calc(10px * var(--fc-scale)); }
.resize-handle--se .resize-corner-bracket { border-bottom-width: 2.5px; border-right-width: 2.5px; border-bottom-right-radius: calc(10px * var(--fc-scale)); }

.expanded-shell {
  display: flex;
}

.expanded-shell.layout-grid {
  flex-direction: column;
  gap: calc(6px * var(--fc-scale));
  padding: calc(6px * var(--fc-scale)) calc(8px * var(--fc-scale)) calc(8px * var(--fc-scale));
}

.expanded-shell.layout-horizontal {
  flex-direction: row;
  align-items: center;
  gap: calc(6px * var(--fc-scale));
  padding: calc(6px * var(--fc-scale)) calc(8px * var(--fc-scale));
  max-width: calc(100vw - 16px);
}

.controller-header {
  display: grid;
  grid-template-columns: 1fr auto auto;
  align-items: center;
  gap: calc(4px * var(--fc-scale));
}

.drag-handle {
  height: calc(22px * var(--fc-scale));
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: calc(6px * var(--fc-scale));
  cursor: grab;
  touch-action: none;
}

.drag-handle:active {
  cursor: grabbing;
  background: var(--color-row-hover);
}

.drag-handle--compact {
  width: calc(28px * var(--fc-scale));
  height: calc(32px * var(--fc-scale));
}

.drag-handle--vertical {
  width: calc(20px * var(--fc-scale));
  height: calc(38px * var(--fc-scale));
  flex: 0 0 calc(20px * var(--fc-scale));
}

.grip-dots {
  display: grid;
  grid-template-columns: repeat(4, calc(3px * var(--fc-scale)));
  grid-auto-rows: calc(3px * var(--fc-scale));
  gap: calc(2.5px * var(--fc-scale));
}

.grip-dots--vertical {
  grid-template-columns: repeat(2, calc(3px * var(--fc-scale)));
  grid-auto-rows: calc(3px * var(--fc-scale));
  gap: calc(3px * var(--fc-scale));
}

.grip-dots i {
  display: block;
  width: calc(3px * var(--fc-scale));
  height: calc(3px * var(--fc-scale));
  border-radius: 50%;
  background: var(--color-text-secondary);
}

.collapse-btn {
  width: calc(24px * var(--fc-scale));
  height: calc(22px * var(--fc-scale));
  border: 0;
  border-radius: calc(6px * var(--fc-scale));
  background: var(--color-bg-subtle);
  color: var(--color-text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: calc(0.72rem * var(--fc-scale));
  cursor: pointer;
}

.collapse-btn--tall {
  width: calc(28px * var(--fc-scale));
  height: calc(38px * var(--fc-scale));
}

.collapse-btn:hover {
  background: var(--color-row-hover);
  color: var(--color-text-primary);
}

.layout-grid .controller-controls {
  display: grid;
  grid-template-columns: repeat(3, calc(46px * var(--fc-scale)));
  grid-auto-rows: calc(40px * var(--fc-scale));
  gap: calc(5px * var(--fc-scale));
  align-items: center;
  justify-items: stretch;
}

.layout-horizontal .controller-controls {
  display: flex;
  align-items: center;
  gap: calc(5px * var(--fc-scale));
  flex-wrap: nowrap;
}

.floating-controller .ctrl-btn {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  font-size: calc(1.05rem * var(--fc-scale));
  border-radius: calc(6px * var(--fc-scale));
}

.layout-horizontal .ctrl-btn {
  width: calc(38px * var(--fc-scale));
  height: calc(38px * var(--fc-scale));
  flex: 0 0 calc(38px * var(--fc-scale));
}

.metric-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: calc(2px * var(--fc-scale));
  border-radius: calc(6px * var(--fc-scale));
  background: var(--color-bg-subtle);
  line-height: 1.1;
  text-align: center;
}

.layout-horizontal .metric-cell {
  min-width: calc(58px * var(--fc-scale));
  height: calc(38px * var(--fc-scale));
  padding: calc(2px * var(--fc-scale)) calc(8px * var(--fc-scale));
  flex: 0 0 auto;
}

.horizontal-actions {
  display: flex;
  align-items: center;
  gap: calc(4px * var(--fc-scale));
  flex: 0 0 auto;
}

@media (max-width: 640px) {
  .layout-horizontal .controller-controls {
    flex-wrap: wrap;
  }
}

.metric-primary {
  font-size: calc(0.88rem * var(--fc-scale));
  font-weight: 700;
  color: var(--color-text-primary);
}

.metric-secondary {
  font-size: calc(0.62rem * var(--fc-scale));
  color: var(--color-text-secondary);
  margin-top: calc(2px * var(--fc-scale));
  white-space: nowrap;
}

.collapsed-bar {
  display: flex;
  align-items: center;
  gap: calc(6px * var(--fc-scale));
  padding: calc(5px * var(--fc-scale)) calc(7px * var(--fc-scale));
}

.collapsed-bar .ctrl-btn {
  width: calc(36px * var(--fc-scale));
  height: calc(34px * var(--fc-scale));
  font-size: calc(1rem * var(--fc-scale));
}

.collapsed-bar .collapse-btn {
  width: calc(28px * var(--fc-scale));
  height: calc(34px * var(--fc-scale));
}
</style>
