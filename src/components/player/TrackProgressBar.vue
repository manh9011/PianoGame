<script setup lang="ts">
import { computed, nextTick, ref, onBeforeUnmount, onMounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlayerStore } from '../../stores/playerStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useThemeStore } from '../../stores/themeStore'
import type { MidiBookmarkSource } from '../../modules/midi/midiTypes'
import { formatKeySignature } from '../../modules/render/pianoLabels'
import { createLoopRange, moveLoopRange, resizeLoopRange, type LoopRange } from '../../modules/game/loopGrid'
import LoopControl from './LoopControl.vue'

const { t } = useI18n()
const props = withDefaults(defineProps<{
  loopSetupActive?: boolean
  fingerModeActive?: boolean
  cropRangeActive?: boolean
  cropStartUs?: number
  cropEndUs?: number
}>(), {
  cropStartUs: 0,
  cropEndUs: 0,
})

const emit = defineEmits<{
  updateCropRange: [startUs: number, endUs: number, durationUs: number]
}>()

const player = usePlayerStore()
const settings = useSettingsStore()
const themeStore = useThemeStore()
const seekBarRef = ref<HTMLElement | null>(null)
const progressCanvasRef = ref<HTMLCanvasElement | null>(null)
const popoverRef = ref<HTMLElement | null>(null)
const hoverPopover = ref({ visible: false, left: 0, timeUs: 0, measure: 1, bookmarkLabel: '', bookmarkColor: '' })
const hoverPopoverLeftPx = ref(0)
const SEEK_PRE_ROLL_US = 3_000_000
const totalUs = computed(() => player.clock?.seekableDurationUs ?? 0)
const seekStartUs = computed(() => player.canSeek ? -SEEK_PRE_ROLL_US : 0)
const seekSpanUs = computed(() => Math.max(1, totalUs.value - seekStartUs.value))
const loopTotalUs = computed(() => player.session?.loopState.durationUs || totalUs.value)
function timeToPercent(timeUs: number) {
  return ((timeUs - seekStartUs.value) / seekSpanUs.value) * 100
}
const measureTicks = computed(() => {
  if (!totalUs.value) return []
  return (player.session?.measureGridUs ?? [])
    .filter(us => us >= 0 && us <= totalUs.value)
    .map(us => ({ us, left: timeToPercent(us) }))
})

function bookmarkVisible(source: MidiBookmarkSource | 'user') {
  if (source === 'user') return settings.showMyBookmarks
  if (source === 'metadata') return settings.showMetadataBookmarks
  if (source === 'keySignature') return settings.showKeySignatureBookmarks
  return settings.showMidiMarkers
}

const bookmarkMarkers = computed(() => {
  const total = totalUs.value
  if (!total) return []
  const midiBookmarks = (player.session?.bookmarks ?? [])
    .filter(bookmark => bookmarkVisible(bookmark.source) && bookmark.timeUs >= 0 && bookmark.timeUs <= total)
    .map(bookmark => {
      let label = bookmark.label
      if (bookmark.source === 'keySignature') {
        label = formatKeySignature(undefined, undefined, t, bookmark.label)
      }
      return { ...bookmark, label, left: timeToPercent(bookmark.timeUs) }
    })
  const userBookmarks = settings.showMyBookmarks
    ? (player.session?.userBookmarks ?? [])
        .filter(bookmark => bookmark.timeUs >= 0 && bookmark.timeUs <= total)
        .map(bookmark => ({
          id: bookmark.id,
          timeUs: bookmark.timeUs,
          source: 'user' as const,
          label: bookmark.label,
          color: '#FFBB32',
          left: timeToPercent(bookmark.timeUs),
        }))
    : []
  return [...midiBookmarks, ...userBookmarks]
})

const loopRegion = computed(() => {
  if (props.cropRangeActive) return null
  const loop = previewRange.value ?? player.session?.loopState
  if (!loop || !player.loopRegionConfigured && !previewRange.value) return null
  return {
    left: timeToPercent(loop.startUs),
    width: ((loop.endUs - loop.startUs) / seekSpanUs.value) * 100,
  }
})
const cropRegion = computed(() => {
  if (!props.cropRangeActive || !totalUs.value) return null
  const startUs = Math.max(0, Math.min(totalUs.value, props.cropStartUs))
  const endUs = Math.max(startUs, Math.min(totalUs.value, props.cropEndUs || totalUs.value))
  return {
    startUs,
    endUs,
    left: timeToPercent(startUs),
    width: ((endUs - startUs) / seekSpanUs.value) * 100,
  }
})
const cropStartLabel = computed(() => formatTime(cropRegion.value?.startUs ?? 0))
const cropEndLabel = computed(() => formatTime(cropRegion.value?.endUs ?? totalUs.value))

const loopRange = computed(() => player.loopRegionConfigured ? player.session?.loopState ?? null : null)
const previewRange = ref<LoopRange | null>(null)
const loopPreview = computed(() => { const r = previewRange.value; return r ? { left: timeToPercent(r.startUs), width: (r.endUs-r.startUs)/seekSpanUs.value*100 } : null })
const displayedLoop = computed(() => previewRange.value ?? loopRange.value)
const loopCenter = computed(() => {
  const r = displayedLoop.value
  return r ? timeToPercent((r.startUs + r.endUs) / 2) : 50
})
const loopRangeLabel = computed(() => {
  const r = displayedLoop.value
  return r ? `${measureAt(r.startUs)}–${measureAt(r.endUs - 1)}` : ''
})
const loopTimeLabel = computed(() => {
  const r = displayedLoop.value
  return r ? `${formatTime(r.startUs)}–${formatTime(r.endUs)}` : undefined
})
let activePointerId: number | null = null
let pointerTarget: HTMLElement | null = null
let loopPlaybackBlocked = false
let isDraggingLoop = false
let isSeekingProgress = false
let draggingCropHandle: 'start' | 'end' | null = null
let loopDragMode: 'create' | 'start' | 'end' | 'move' | null = null
const cropDragging = ref(false)
let dragStartUs = 0
let dragCurrentUs = 0
let moveOffsetUs = 0
let handleOffsetUs = 0
let canvasResizeObserver: ResizeObserver | null = null
const CROP_HANDLE_HIT_PX = 16
let progressDiagnosticLogged = false
let progressDiagnosticCount = 0
const shouldDrawPlayedRegions = computed(() => !props.cropRangeActive && !!player.session && player.playbackManuallyStopped)
const playedRegions = computed(() => {
  const total = totalUs.value
  if (!shouldDrawPlayedRegions.value || !total) return []

  return (player.session?.score.playedSegments ?? [])
    .map((segment, index) => {
      const startUs = Math.max(0, Math.min(total, segment.startUs))
      const endUs = Math.max(0, Math.min(total, segment.endUs))
      return {
        key: `${startUs}:${endUs}:${index}`,
        left: timeToPercent(startUs),
        width: ((endUs - startUs) / seekSpanUs.value) * 100,
      }
    })
    .filter(region => region.width > 0)
})

function mergeSegments(segments: Array<{ startUs: number; endUs: number }>) {
  const sorted = segments
    .filter(segment => segment.endUs > segment.startUs)
    .sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs)
  const merged: Array<{ startUs: number; endUs: number }> = []
  for (const segment of sorted) {
    const previous = merged[merged.length - 1]
    if (previous && segment.startUs <= previous.endUs + 10_000) {
      previous.endUs = Math.max(previous.endUs, segment.endUs)
    } else {
      merged.push({ ...segment })
    }
  }
  return merged
}

const unassignedFingerRegions = computed(() => {
  const total = totalUs.value
  const session = player.session
  if (props.cropRangeActive || !props.fingerModeActive || !session || !total) return []

  const segments = session.notes
    .filter(note => !note.finger || note.hand === 'unknown')
    .map(note => ({
      startUs: Math.max(0, Math.min(total, note.start)),
      endUs: Math.max(0, Math.min(total, note.end)),
    }))

  return mergeSegments(segments).map((segment, index) => ({
    key: `${segment.startUs}:${segment.endUs}:${index}`,
    left: timeToPercent(segment.startUs),
    width: Math.max(0.12, ((segment.endUs - segment.startUs) / seekSpanUs.value) * 100),
  }))
})

function syncCanvasSize(canvas: HTMLCanvasElement) {
  const rect = canvas.getBoundingClientRect()
  const parent = canvas.parentElement
  const dpr = window.devicePixelRatio || 1
  const cssWidth = rect.width || parent?.clientWidth || canvas.clientWidth
  const cssHeight = rect.height || parent?.clientHeight || canvas.clientHeight
  const width = Math.max(1, Math.round(cssWidth * dpr))
  const height = Math.max(1, Math.round(cssHeight * dpr))
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  return { width, height }
}

function drawProgressCanvas() {
  const canvas = progressCanvasRef.value
  if (!canvas) return

  const { width, height } = syncCanvasSize(canvas)
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    if (!progressDiagnosticLogged) {
      progressDiagnosticLogged = true
      console.warn('[PG-DIAG][progress] getContext failed', { width, height, dpr: window.devicePixelRatio, canvasWidth: canvas.width, canvasHeight: canvas.height })
    }
    return
  }
  ctx.clearRect(0, 0, width, height)

  const currentUs = player.session?.currentUs ?? 0
  const progressWidth = Math.max(0, Math.min(1, (currentUs - seekStartUs.value) / seekSpanUs.value)) * width
  progressDiagnosticCount += 1
  if (!progressDiagnosticLogged) {
    progressDiagnosticLogged = true
    console.log('[PG-DIAG][progress] drawing OK', { width, height, currentUs, seekStartUs: seekStartUs.value, seekSpanUs: seekSpanUs.value, progressWidth })
  } else if (progressDiagnosticCount % 180 === 0) {
    console.log('[PG-DIAG][progress] tick', { currentUs, progressWidth, width })
  }
  if (progressWidth <= 0) return

  const styles = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null
  const fillStart = styles?.getPropertyValue('--color-progress-fill-start').trim() || '#20c92c'
  const fillMid = styles?.getPropertyValue('--color-progress-fill-mid').trim() || '#14a823'
  const fillEnd = styles?.getPropertyValue('--color-progress-fill-end').trim() || '#079018'
  const progressGradient = ctx.createLinearGradient(0, 0, 0, height)
  progressGradient.addColorStop(0, fillStart)
  progressGradient.addColorStop(0.4, fillMid)
  progressGradient.addColorStop(1, fillEnd)
  ctx.fillStyle = progressGradient
  ctx.fillRect(0, 0, progressWidth, height)
}

function drawCanvases() {
  drawProgressCanvas()
}

function cropRangeFromValues(startUs: number, endUs: number) {
  const total = totalUs.value
  const start = Math.max(0, Math.min(total, startUs))
  const end = Math.max(start, Math.min(total, endUs))
  if (end <= start) return { startUs: 0, endUs: total }
  return { startUs: start, endUs: end }
}

function clientXToTimeUs(clientX: number) {
  const seekBar = seekBarRef.value
  if (!seekBar) return 0
  const rect = seekBar.getBoundingClientRect()
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
  return seekStartUs.value + ratio * seekSpanUs.value
}

function cropHandleAt(event: MouseEvent) {
  const seekBar = seekBarRef.value
  const crop = cropRegion.value
  if (!seekBar || !crop) return null
  const rect = seekBar.getBoundingClientRect()
  const x = event.clientX - rect.left
  const startX = (crop.left / 100) * rect.width
  const endX = ((crop.left + crop.width) / 100) * rect.width
  if (Math.abs(x - startX) <= CROP_HANDLE_HIT_PX) return 'start' as const
  if (Math.abs(x - endX) <= CROP_HANDLE_HIT_PX) return 'end' as const
  return null
}

function applyCropHandle(clientX: number) {
  if (!draggingCropHandle) return
  const timeUs = clientXToTimeUs(clientX)
  const current = cropRegion.value
  if (!current) return
  const next = draggingCropHandle === 'start'
    ? cropRangeFromValues(timeUs, current.endUs)
    : cropRangeFromValues(current.startUs, timeUs)
  emit('updateCropRange', next.startUs, next.endUs, totalUs.value)
}

function captureBlockedPlayback() {
  if (loopPlaybackBlocked) return
  loopPlaybackBlocked = true
  player.blockPlaybackOutput()
}

function releaseBlockedPlayback(cancelled = false) {
  if (!loopPlaybackBlocked) return
  loopPlaybackBlocked = false
  player.unblockPlaybackOutput(cancelled)
}

function handlePointerDown(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || activePointerId !== null) return
  const target=event.currentTarget as HTMLElement
  if (props.cropRangeActive) { const handle=cropHandleAt(event); if(handle){activePointerId=event.pointerId;pointerTarget=target;target.setPointerCapture(event.pointerId);captureBlockedPlayback();draggingCropHandle=handle;cropDragging.value=true;return} }
  if (!props.loopSetupActive) { if(!player.canSeek)return; activePointerId=event.pointerId;pointerTarget=target;target.setPointerCapture(event.pointerId);captureBlockedPlayback();isSeekingProgress=true;seekFromPointer(event);return }
  const current=Math.max(0,Math.min(loopTotalUs.value,clientXToTimeUs(event.clientX))), loop=player.loopRegionConfigured ? player.session?.loopState ?? null : null, rect=seekBarRef.value?.getBoundingClientRect()
  if(loop&&rect){const sx=(loop.startUs-seekStartUs.value)/seekSpanUs.value*rect.width,ex=(loop.endUs-seekStartUs.value)/seekSpanUs.value*rect.width,x=event.clientX-rect.left;loopDragMode=Math.abs(x-sx)<=22?'start':Math.abs(x-ex)<=22?'end':current>loop.startUs&&current<loop.endUs?'move':'create'}else loopDragMode='create'
  activePointerId=event.pointerId;pointerTarget=target;target.setPointerCapture(event.pointerId);captureBlockedPlayback();isDraggingLoop=true;dragStartUs=dragCurrentUs=current;moveOffsetUs=loop&&loopDragMode==='move'?current-loop.startUs:0;handleOffsetUs=loop&&loopDragMode==='start'?current-loop.startUs:loop&&loopDragMode==='end'?current-loop.endUs:0
  previewRange.value=loopDragMode==='create'||!loop?createLoopRange(player.loopSnapGrid,current,current):{startUs:loop.startUs,endUs:loop.endUs}
}
function handlePointerMove(event: PointerEvent) {
  if(activePointerId!==event.pointerId){if(event.pointerType==='mouse')updateHoverPopover(event);return}
  if(draggingCropHandle)applyCropHandle(event.clientX);else if(isSeekingProgress)seekFromPointer(event);else if(isDraggingLoop){const current=Math.max(0,Math.min(loopTotalUs.value,clientXToTimeUs(event.clientX)));dragCurrentUs=current;const original=player.loopRegionConfigured ? player.session?.loopState ?? null : null
    if(loopDragMode==='move'&&original){const next=moveLoopRange(player.loopSnapGrid,original.startUs,original.endUs,current-moveOffsetUs-original.startUs);if(next)previewRange.value=next}
    else if((loopDragMode==='start'||loopDragMode==='end')&&original){const next=resizeLoopRange(player.loopSnapGrid,original.startUs,original.endUs,loopDragMode,current-handleOffsetUs);if(next)previewRange.value=next}
    else previewRange.value=createLoopRange(player.loopSnapGrid,dragStartUs,current)
  }
}
function handlePointerFinish(event: PointerEvent,cancelled=false){if(activePointerId!==event.pointerId)return;if(!cancelled&&isDraggingLoop&&loopDragMode==='create')previewRange.value=createLoopRange(player.loopSnapGrid,dragStartUs,dragCurrentUs);const next=previewRange.value,original=player.loopRegionConfigured ? player.session?.loopState : null;if(!cancelled&&isDraggingLoop&&next&&(next.startUs!==original?.startUs||next.endUs!==original?.endUs))player.setLoopRegion(next.startUs,next.endUs);const target=pointerTarget;activePointerId=null;pointerTarget=null;isDraggingLoop=false;isSeekingProgress=false;draggingCropHandle=null;loopDragMode=null;cropDragging.value=false;previewRange.value=null;releaseBlockedPlayback(cancelled);if(target?.hasPointerCapture(event.pointerId))target.releasePointerCapture(event.pointerId)}
function handlePointerUp(event:PointerEvent){handlePointerFinish(event)}
function handlePointerCancel(event:PointerEvent){handlePointerFinish(event,true)}
function handleLostPointerCapture(event:PointerEvent){handlePointerFinish(event,true)}

onMounted(() => {
  drawCanvases()
  if (typeof ResizeObserver !== 'undefined' && seekBarRef.value) {
    canvasResizeObserver = new ResizeObserver(() => drawCanvases())
    canvasResizeObserver.observe(seekBarRef.value)
  }
})

watch(
  () => [
    player.currentProgress,
    player.session?.currentUs,
    totalUs.value,
    seekStartUs.value,
    seekSpanUs.value,
    props.cropRangeActive,
    props.cropStartUs,
    props.cropEndUs,
  ],
  () => nextTick(drawCanvases),
  { flush: 'post' },
)
watch(() => themeStore.effectiveTheme, () => requestAnimationFrame(drawCanvases), { flush: 'post' })

onBeforeUnmount(() => { releaseBlockedPlayback(true); activePointerId=null; pointerTarget=null; cropDragging.value=false; canvasResizeObserver?.disconnect() })

function formatTime(microseconds: number): string {
  const sign = microseconds < 0 ? '-' : ''
  const totalSeconds = Math.abs(microseconds) / 1_000_000
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = Math.floor(totalSeconds % 60)
  const fraction = Math.floor((totalSeconds % 1) * 10)

  if (hours > 0) {
    return `${sign}${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}.${fraction}`
  }
  return `${sign}${minutes}:${seconds.toString().padStart(2, '0')}.${fraction}`
}

function measureAt(timeUs: number): number {
  const grid = player.session?.measureGridUs ?? []
  let low = 0
  let high = grid.length

  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (grid[mid] <= timeUs) low = mid + 1
    else high = mid
  }

  return Math.max(1, low)
}

function clampPopoverPosition(anchorX: number) {
  const seekBar = seekBarRef.value
  const popover = popoverRef.value
  if (!seekBar || !popover) return

  const margin = 10
  const rect = seekBar.getBoundingClientRect()
  const popoverWidth = popover.offsetWidth
  const minLeft = margin - rect.left
  const maxLeft = window.innerWidth - margin - rect.left - popoverWidth
  const centeredLeft = anchorX - popoverWidth / 2
  hoverPopoverLeftPx.value = Math.max(minLeft, Math.min(maxLeft, centeredLeft))
}

function updateHoverPopover(event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const hoverX = event.clientX - rect.left
  const ratio = Math.max(0, Math.min(1, hoverX / rect.width))
  const timeUs = seekStartUs.value + ratio * seekSpanUs.value
  let nearestLabel = ''
  let nearestColor = ''
  let nearestDist = 12
  for (const bm of bookmarkMarkers.value) {
    const bmX = (bm.left / 100) * rect.width
    const dist = Math.abs(bmX - hoverX)
    if (dist <= nearestDist) {
      nearestDist = dist
      nearestLabel = bm.label
      nearestColor = bm.color
    }
  }
  hoverPopover.value = {
    visible: true,
    left: ratio * 100,
    timeUs,
    measure: measureAt(timeUs),
    bookmarkLabel: nearestLabel,
    bookmarkColor: nearestColor,
  }
  hoverPopoverLeftPx.value = ratio * rect.width
  nextTick(() => clampPopoverPosition(ratio * rect.width))
}

function hideHoverPopover() {
  hoverPopover.value.visible = false
}

function formatPopoverTime(microseconds: number): string {
  const sign = microseconds < 0 ? '-' : ''
  const totalSeconds = Math.abs(microseconds) / 1_000_000
  if (totalSeconds < 60) return `${sign}${totalSeconds.toFixed(1)}`
  return formatTime(microseconds)
}

const hoverTime = computed(() => formatPopoverTime(hoverPopover.value.timeUs))

const currentTime = computed(() => {
  const currentUs = player.session?.currentUs ?? 0
  return formatTime(currentUs)
})

const totalTime = computed(() => {
  const totalUs = player.clock?.seekableDurationUs ?? 0
  return formatTime(totalUs)
})

function seekFromPointer(event: MouseEvent) {
  if (!player.canSeek || !seekBarRef.value) return
  const rect = seekBarRef.value.getBoundingClientRect()
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
  player.seekToProgress(ratio)
}
</script>

<template>
  <section v-if="player.session" class="track-progress" :class="{ 'track-progress--crop': cropRangeActive, 'track-progress--crop-dragging': cropDragging }">
    <div
      ref="seekBarRef"
      class="seek-bar"
      :class="{ disabled: !player.canSeek && !loopSetupActive, 'loop-mode': loopSetupActive }"
      @pointerdown="handlePointerDown"
      @pointermove="handlePointerMove"
      @pointerup="handlePointerUp"
      @pointercancel="handlePointerCancel"
      @lostpointercapture="handleLostPointerCapture"
      @mouseleave="hideHoverPopover"
    >
      <canvas ref="progressCanvasRef" class="progress-canvas" />
      <div
        v-for="region in unassignedFingerRegions"
        :key="region.key"
        class="unassigned-finger-region"
        :style="{ left: `${region.left}%`, width: `${region.width}%` }"
      />
      <div
        v-for="region in playedRegions"
        :key="region.key"
        class="played-region"
        :style="{ left: `${region.left}%`, width: `${region.width}%` }"
      />
      <div v-for="tick in measureTicks" :key="tick.us" class="measure-tick" :style="{ left: `${tick.left}%` }" />
      <div
        v-if="loopRegion"
        class="loop-region"
        :class="{ 'loop-region--active': loopSetupActive && !cropRangeActive }"
        :style="{ left: `${loopRegion.left}%`, width: `${loopRegion.width}%` }"
      />
      <div
        v-if="cropRegion"
        class="crop-mask crop-mask--before"
        :style="{ width: `${cropRegion.left}%` }"
      />
      <div
        v-if="cropRegion"
        class="crop-mask crop-mask--after"
        :style="{ left: `${cropRegion.left + cropRegion.width}%` }"
      />
      <div
        v-if="cropRegion"
        class="crop-region"
        :style="{ left: `${cropRegion.left}%`, width: `${cropRegion.width}%` }"
      />
      <div
        v-if="cropRegion"
        class="crop-handle crop-handle--start"
        :style="{ left: `${cropRegion.left}%` }"
      />
      <div
        v-if="cropRegion"
        class="crop-handle crop-handle--end"
        :style="{ left: `${cropRegion.left + cropRegion.width}%` }"
      />
      <div v-if="loopPreview" class="loop-preview" :style="{ left: `${loopPreview.left}%`, width: `${loopPreview.width}%` }" />
      <template v-if="loopSetupActive && !cropRangeActive && (previewRange || loopRegion)">
        <button class="loop-handle loop-handle--start" :style="{ left: `${timeToPercent((previewRange ?? loopRange)!.startUs)}%` }" :aria-label="t('dialogs.loopStart')" />
        <button class="loop-handle loop-handle--end" :style="{ left: `${timeToPercent((previewRange ?? loopRange)!.endUs)}%` }" :aria-label="t('dialogs.loopEnd')" />
        <div class="loop-move-hit" :style="{ left: `${timeToPercent((previewRange ?? loopRange)!.startUs)}%`, width: `${((previewRange ?? loopRange)!.endUs-(previewRange ?? loopRange)!.startUs)/seekSpanUs*100}%` }" />
      </template>
      <div
        v-for="bookmark in bookmarkMarkers"
        :key="bookmark.id"
        class="bookmark-marker"
        :class="bookmark.source"
        :style="{ left: `${bookmark.left}%`, '--bookmark-color': bookmark.color }"
        :title="bookmark.label"
      />
      <div
        v-if="hoverPopover.visible"
        ref="popoverRef"
        class="hover-popover"
        :style="{ left: `${hoverPopoverLeftPx}px` }"
      >
        <span>{{ t('progress.time') }} <strong>{{ hoverTime }}</strong></span>
        <span>{{ t('progress.measure') }} <strong>{{ hoverPopover.measure }}</strong></span>
        <span v-if="hoverPopover.bookmarkLabel" class="hover-bookmark">
          <i class="hover-bookmark-dot" :style="{ background: hoverPopover.bookmarkColor }" />
          {{ hoverPopover.bookmarkLabel }}
        </span>
      </div>
      <div class="time-display">
        <span class="time-left">{{ currentTime }}</span>
        <span class="time-right">{{ totalTime }}</span>
      </div>
      <div v-if="cropRegion" class="crop-caption">
        {{ t('record.cropSelection') }}
        <strong>{{ cropStartLabel }}</strong>
        –
        <strong>{{ cropEndLabel }}</strong>
      </div>
    </div>
    <LoopControl v-if="loopSetupActive && !cropRangeActive" :center="loopCenter" :range-label="loopRangeLabel" :time-label="loopTimeLabel" />
  </section>
</template>

<style scoped>
.track-progress {
  position: relative;
  z-index: 2;
  width: 100%;
  margin: 0;
  padding: 0;
  background: var(--color-bg-page);
}
.seek-bar {
  touch-action: none;
  position: relative;
  height: 36px;
  overflow: visible;
  border: none;
  border-radius: 0;
  background: linear-gradient(180deg, var(--color-progress-bg-top) 0%, var(--color-progress-bg-mid) 38%, var(--color-progress-bg-bottom) 100%);
  box-shadow:
    inset 0 1px 0 var(--color-border-default),
    inset 0 -1px 0 rgba(0, 0, 0, 0.35);
  cursor: pointer;
}
.seek-bar::before {
  content: '';
  position: absolute;
  z-index: 3;
  top: 0;
  left: 0;
  right: 0;
  height: 52%;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.18) 0%, rgba(255, 255, 255, 0.05) 100%);
  pointer-events: none;
  clip-path: inset(0 0 0 0);
}
.seek-bar.disabled {
  opacity: 0.65;
  cursor: not-allowed;
}
.progress-canvas {
  position: absolute;
  z-index: 1;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.played-region {
  position: absolute;
  z-index: 4;
  bottom: 0;
  height: 7px;
  background: var(--color-accent-amber);
  box-shadow: 0 0 8px color-mix(in srgb, var(--color-accent-amber) 42%, transparent);
  pointer-events: none;
}
.unassigned-finger-region {
  position: absolute;
  z-index: 4;
  top: 0;
  height: 7px;
  background: #a855f7;
  box-shadow: 0 0 8px rgba(168, 85, 247, 0.48);
  pointer-events: none;
}
.measure-tick {
  position: absolute;
  z-index: 2;
  top: 0;
  bottom: 0;
  width: 2px;
  transform: translateX(-1px);
  background:
    linear-gradient(0deg, var(--color-progress-tick-light) 0%, color-mix(in srgb, var(--color-progress-tick-light) 48%, transparent) 42%, transparent 88%) left top / 1px 100% no-repeat,
    linear-gradient(180deg, var(--color-progress-tick-dark) 0%, color-mix(in srgb, var(--color-progress-tick-dark) 48%, transparent) 46%, transparent 90%) right top / 1px 100% no-repeat;
  pointer-events: none;
}
.bookmark-marker {
  --bookmark-color: #FF7F00;
  position: absolute;
  z-index: 3;
  bottom: 0;
  width: 12px;
  height: 13px;
  transform: translateX(-50%);
  background: var(--bookmark-color);
  clip-path: polygon(50% 0, 0 100%, 100% 100%);
  filter: drop-shadow(0 0 5px color-mix(in srgb, var(--bookmark-color) 72%, transparent));
  pointer-events: none;
}
.bookmark-marker::after {
  content: '';
  position: absolute;
  left: 5px;
  top: 6px;
  width: 3px;
  height: 4px;
  border-radius: 999px;
  background: rgba(255,255,255,0.72);
  opacity: 0.5;
}
.loop-region {
  position: absolute;
  z-index: 1;
  top: 0;
  bottom: 0;
  background: color-mix(in srgb, var(--color-accent-amber) 12%, transparent);
  border-left: 2px solid var(--color-accent-amber);
  border-right: 2px solid var(--color-accent-amber);
  pointer-events: none;
}
.loop-region--active {
  z-index: 5;
  top: 2px;
  bottom: 2px;
  border: 2px solid var(--color-accent-amber);
  border-radius: 5px;
  background: color-mix(in srgb, var(--color-accent-amber) 16%, transparent);
  box-shadow: 0 0 8px color-mix(in srgb, var(--color-accent-amber) 28%, transparent);
}
.loop-preview {
  position: absolute;
  z-index: 6;
  top: 2px;
  bottom: 2px;
  border: 2px dashed var(--color-accent-amber);
  border-radius: 5px;
  background: color-mix(in srgb, var(--color-accent-amber) 24%, transparent);
  pointer-events: none;
}
.seek-bar.loop-mode {
  cursor: crosshair;
}
.track-progress--crop .seek-bar {
  height: 36px;
}
.crop-mask {
  position: absolute;
  z-index: 4;
  top: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.36);
  pointer-events: none;
}
.crop-mask--before {
  left: 0;
}
.crop-mask--after {
  right: 0;
}
.crop-region {
  position: absolute;
  z-index: 3;
  top: 0;
  bottom: 0;
  border-left: 2px solid var(--color-accent-amber);
  border-right: 2px solid var(--color-accent-amber);
  pointer-events: none;
}
.crop-handle {
  position: absolute;
  z-index: 7;
  top: 5px;
  width: 10px;
  height: calc(100% - 10px);
  transform: translateX(-50%);
  border: 1px solid rgba(0, 0, 0, 0.35);
  border-radius: 999px;
  background: #e5e7eb;
  box-shadow: 0 0 8px rgba(0, 0, 0, 0.32);
  cursor: ew-resize;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.16s ease;
}
.track-progress--crop .seek-bar:hover .crop-handle,
.track-progress--crop-dragging .crop-handle {
  opacity: 1;
}
.crop-handle::before,
.crop-handle::after {
  content: '';
  position: absolute;
  top: 7px;
  bottom: 7px;
  width: 1px;
  background: rgba(0, 0, 0, 0.22);
}
.crop-handle::before {
  left: 3px;
}
.crop-handle::after {
  right: 3px;
}
.crop-caption {
  position: absolute;
  z-index: 8;
  top: 2px;
  left: 50%;
  transform: translateX(-50%);
  color: rgba(255, 255, 255, 0.9);
  font-size: 11px;
  font-weight: 600;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.8);
  pointer-events: none;
  white-space: nowrap;
}
.hover-popover {
  position: absolute;
  z-index: 8;
  top: -43px;
  min-width: 150px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 22px;
  padding: 0 12px;
  border: 1px solid var(--color-border-default);
  border-radius: 4px;
  background: var(--color-bg-tooltip);
  box-shadow: var(--shadow-md);
  color: var(--color-text-primary);
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  pointer-events: none;
}
.hover-popover strong {
  color: var(--color-accent-amber);
  font-weight: 700;
}
.hover-bookmark {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding-left: 10px;
  border-left: 1px solid var(--color-border-default);
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hover-bookmark-dot {
  flex-shrink: 0;
  width: 8px;
  height: 8px;
  border-radius: 999px;
}
.time-display {
  position: absolute;
  z-index: 5;
  bottom: 2px;
  left: 0;
  right: 0;
  display: flex;
  justify-content: space-between;
  padding: 0 8px;
  pointer-events: none;
  font-size: 11px;
  font-weight: 700;
  color: var(--color-progress-text);
  text-shadow: var(--color-progress-text-shadow);
}
.time-left {
  text-align: left;
}
.time-right {
  text-align: right;
}
.loop-handle,
.loop-move-hit {
  position: absolute;
  z-index: 7;
  top: 50%;
  transform: translate(-50%, -50%);
  border: 0;
  padding: 0;
  background: transparent;
  touch-action: none;
}
.loop-handle { display: grid; place-items: center; width: 44px; height: 44px; cursor: ew-resize; }
.loop-handle::after {
  content: '';
  width: 0;
  height: 0;
  border-top: 6px solid transparent;
  border-bottom: 6px solid transparent;
  border-right: 8px solid var(--color-accent-amber);
  transform: translateX(9px);
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.85));
  transition: transform 0.12s ease, filter 0.12s ease;
}
.loop-handle--end::after {
  border-right: 0;
  border-left: 8px solid var(--color-accent-amber);
  transform: translateX(-9px);
}
.loop-handle:hover::after,
.loop-handle:active::after {
  filter: drop-shadow(0 0 5px color-mix(in srgb, var(--color-accent-amber) 90%, transparent));
}
.loop-move-hit { top: 0; height: 100%; transform: none; cursor: grab; z-index: 6; }
</style>
