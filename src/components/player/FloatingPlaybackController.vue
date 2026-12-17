<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlayerStore } from '../../stores/playerStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { getTempoPointAtMicroseconds, microsecondsPerQuarterToBpm } from '../../modules/midi/midiTempo'
import {
  clampFloatingPosition,
  computePointerAnchoredFloatingPosition,
  positionToRatio,
  ratioToClampedPosition,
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
let activePointerId: number | null = null
let dragStartClientX = 0
let dragStartClientY = 0
let dragOriginX = 0
let dragOriginY = 0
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

const rootStyle = computed(() => ({
  transform: `translate3d(${pos.value.x}px, ${pos.value.y}px, 0)`,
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

function getFallbackSize() {
  if (settings.floatingControllerCollapsed) {
    return { width: 120, height: 46 }
  }
  if (settings.floatingControllerLayout === 'horizontal') {
    return { width: 540, height: 52 }
  }
  return { width: 164, height: 164 }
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
  if (dragging.value || props.externalDragPoint) return
  const { width, height } = getCurrentSize()
  pos.value = ratioToClampedPosition(
    settings.floatingControllerX,
    settings.floatingControllerY,
    width,
    height,
    window.innerWidth,
    window.innerHeight,
  )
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
  () => [settings.floatingControllerCollapsed, settings.floatingControllerLayout],
  () => {
    nextTick(syncPositionFromRatio)
  },
)

onMounted(() => {
  nextTick(syncPositionFromRatio)
  window.addEventListener('resize', syncPositionFromRatio)
  if (rootRef.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(syncPositionFromRatio)
    resizeObserver.observe(rootRef.value)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', syncPositionFromRatio)
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <aside
    v-if="player.session"
    ref="rootRef"
    class="floating-controller"
    :class="{ collapsed: settings.floatingControllerCollapsed, dragging: dragging || !!externalDragPoint, 'dock-hover': dockHover }"
    :style="rootStyle"
    @pointerdown.stop
    @mousedown.stop
    @touchstart.stop
    @wheel.stop
  >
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
  position: fixed;
  top: 0;
  left: 0;
  z-index: 45;
  border-radius: 12px;
  background: rgba(34, 36, 40, 0.92);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.48);
  backdrop-filter: blur(8px);
  user-select: none;
  touch-action: none;
}

.floating-controller.dragging {
  opacity: 0.94;
}

.floating-controller.dock-hover {
  opacity: 0.72;
  border-color: rgba(56, 189, 248, 0.85);
  box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.35), 0 10px 26px rgba(0, 0, 0, 0.45);
}

.expanded-shell {
  display: flex;
}

.expanded-shell.layout-grid {
  flex-direction: column;
  gap: 6px;
  padding: 6px 8px 8px;
}

.expanded-shell.layout-horizontal {
  flex-direction: row;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  max-width: calc(100vw - 16px);
}

.controller-header {
  display: grid;
  grid-template-columns: 1fr auto auto;
  align-items: center;
  gap: 4px;
}

.drag-handle {
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  cursor: grab;
  touch-action: none;
}

.drag-handle:active {
  cursor: grabbing;
  background: rgba(255, 255, 255, 0.08);
}

.drag-handle--compact {
  width: 28px;
  height: 32px;
}

.drag-handle--vertical {
  width: 20px;
  height: 38px;
  flex: 0 0 20px;
}

.grip-dots {
  display: grid;
  grid-template-columns: repeat(4, 3px);
  grid-auto-rows: 3px;
  gap: 2.5px;
}

.grip-dots--vertical {
  grid-template-columns: repeat(2, 3px);
  grid-auto-rows: 3px;
  gap: 3px;
}

.grip-dots i {
  display: block;
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.55);
}

.collapse-btn {
  width: 24px;
  height: 22px;
  border: 0;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
  color: rgba(255, 255, 255, 0.78);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 0.72rem;
  cursor: pointer;
}

.collapse-btn--tall {
  width: 28px;
  height: 38px;
}

.collapse-btn:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
}

.layout-grid .controller-controls {
  display: grid;
  grid-template-columns: repeat(3, 46px);
  grid-auto-rows: 40px;
  gap: 5px;
  align-items: center;
  justify-items: stretch;
}

.layout-horizontal .controller-controls {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: nowrap;
}

.ctrl-btn {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

.layout-horizontal .ctrl-btn {
  width: 38px;
  height: 38px;
  flex: 0 0 38px;
}

.metric-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: 2px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
  line-height: 1.1;
  text-align: center;
}

.layout-horizontal .metric-cell {
  min-width: 58px;
  height: 38px;
  padding: 2px 8px;
  flex: 0 0 auto;
}

.horizontal-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
}

@media (max-width: 640px) {
  .layout-horizontal .controller-controls {
    flex-wrap: wrap;
  }
}

.metric-primary {
  font-size: 0.88rem;
  font-weight: 700;
  color: #f8fafc;
}

.metric-secondary {
  font-size: 0.62rem;
  color: rgba(226, 232, 240, 0.75);
  margin-top: 2px;
  white-space: nowrap;
}

.collapsed-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 7px;
}

.collapsed-bar .ctrl-btn {
  width: 36px;
  height: 34px;
}

.collapsed-bar .collapse-btn {
  width: 28px;
  height: 34px;
}
</style>
