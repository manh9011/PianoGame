<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { usePlayerStore } from '../../stores/playerStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { getKeyboardRange, getKeyboardViewport } from '../../modules/render/keyboardRange'
import {
  compileSessionChoreography,
  getSustainPedalAtBeat,
  HAND3D_US_PER_BEAT,
  resolveVisibleHands,
  resolveWaitGuideNotes,
  sessionNeedsAutoFingering,
  type CompiledSessionChoreography,
} from '../../modules/hand3d/sessionChoreographyAdapter'
import type { Hand3dConfig } from '../../modules/hand3d/types'
import type { Hand3dEngine } from '../../modules/hand3d/hand3dEngine'
import type { HandSizePreset } from '../../modules/fingering/fingeringTypes'

const props = defineProps<{
  keyboardHeight: number
  apronHeight: number
  keyboardEl?: HTMLElement | null
  fingerDialogOpen?: boolean
}>()

const player = usePlayerStore()
const settings = useSettingsStore()

const shellRef = ref<HTMLElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const alignedStyle = ref<{ left: string; width: string } | null>(null)

const topBleedPx = computed(() => Math.round(Math.max(44, props.keyboardHeight * 0.36)))
const totalHeightPx = computed(() => Math.round(props.keyboardHeight + props.apronHeight + topBleedPx.value))

const keyboardViewport = computed(() => {
  const session = player.session
  const range = session?.keyboardRange ?? getKeyboardRange(
    settings.keyboardRangeMode,
    session?.notes ?? [],
    settings.customKeyboardRange,
  )
  return getKeyboardViewport(range, settings.zoomKeyboardToRange)
})

const hand3dConfig = computed<Hand3dConfig>(() => ({
  opacity: settings.hand3dOpacity,
  visibleHands: settings.hand3dVisibleHands,
  skinTone: settings.hand3dSkinTone,
  wristAccessory: settings.hand3dWristAccessory,
  fingerRing: settings.hand3dFingerRing,
  handScale: settings.hand3dScale,
  restFingerCurl: settings.hand3dRestCurl,
  dynamics: settings.hand3dDynamics,
  cameraTiltDeg: settings.hand3dCameraTilt,
  quality: settings.hand3dQuality,
}))

const trackVisibilityKey = computed(() =>
  player.session?.tracks.map(t => `${t.trackId}:${t.mode}:${t.color}:${t.role ?? ''}`).join('|') ?? '',
)

let engine: Hand3dEngine | null = null
let compiled: CompiledSessionChoreography = {
  events: [],
  pedalEvents: [],
  hasLeftNotes: false,
  hasRightNotes: false,
  unassignedCount: 0,
  totalHandNotes: 0,
}
let rafId: number | null = null
let lastFrameMs = 0
let resizeObserver: ResizeObserver | null = null
let observedKeyboardEl: HTMLElement | null = null
let mounted = false
let initSeq = 0
const autoAssignedSessions = new WeakSet<object>()

function scaleToHandSizePreset(scale: number): HandSizePreset {
  if (scale <= 0.82) return 'XXS'
  if (scale <= 0.91) return 'XS'
  if (scale <= 1.03) return 'S'
  if (scale <= 1.11) return 'M'
  if (scale <= 1.16) return 'L'
  if (scale <= 1.20) return 'XL'
  return 'XXL'
}

function maybeAutoAssignFingers() {
  const session = player.session
  if (!session || props.fingerDialogOpen || player.fingeringGenerating) return
  if (autoAssignedSessions.has(session)) return
  if (!sessionNeedsAutoFingering(session)) {
    autoAssignedSessions.add(session)
    return
  }
  autoAssignedSessions.add(session)
  void player.autoAssignFingers(scaleToHandSizePreset(settings.hand3dScale))
}

function recompileChoreography() {
  const session = player.session
  if (!session) {
    compiled = {
      events: [],
      pedalEvents: [],
      hasLeftNotes: false,
      hasRightNotes: false,
      unassignedCount: 0,
      totalHandNotes: 0,
    }
    engine?.setSongChoreography([], [], 0.5)
    return
  }
  compiled = compileSessionChoreography(session)
  const speedScale = Math.max(0.1, (session.speed || 100) / 100)
  engine?.setSongChoreography(compiled.events, compiled.pedalEvents, 0.5 / speedScale)
}

function syncResize() {
  if (!shellRef.value) return
  const targetEl = props.keyboardEl ?? shellRef.value
  const kbdRect = targetEl.getBoundingClientRect()
  const width = kbdRect.width || targetEl.clientWidth
  const effectiveKeyboardHeight = (props.keyboardEl && kbdRect.height > 1)
    ? kbdRect.height
    : props.keyboardHeight

  if (props.keyboardEl) {
    const parentEl = shellRef.value.offsetParent as HTMLElement | null
    const parentLeft = parentEl ? parentEl.getBoundingClientRect().left : 0
    alignedStyle.value = width > 0
      ? { left: `${kbdRect.left - parentLeft}px`, width: `${width}px` }
      : null
  } else {
    alignedStyle.value = null
  }

  if (!engine || width < 1 || effectiveKeyboardHeight < 1) return
  engine.resize({
    canvasWidth: width,
    keyboardHeight: effectiveKeyboardHeight,
    topBleedPx: topBleedPx.value,
    bottomApronPx: props.apronHeight,
    keyboardViewport: keyboardViewport.value,
  })
}

function attachResizeObserver() {
  if (typeof ResizeObserver === 'undefined') return
  if (!resizeObserver) {
    resizeObserver = new ResizeObserver(() => syncResize())
    if (shellRef.value) resizeObserver.observe(shellRef.value)
  }
  if (observedKeyboardEl !== (props.keyboardEl ?? null)) {
    if (observedKeyboardEl) resizeObserver.unobserve(observedKeyboardEl)
    observedKeyboardEl = props.keyboardEl ?? null
    if (observedKeyboardEl) resizeObserver.observe(observedKeyboardEl)
  }
}

function tick(nowMs: number) {
  if (!mounted) return
  rafId = requestAnimationFrame(tick)
  if (!engine) return

  const dt = lastFrameMs > 0 ? Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000)) : 0.016
  lastFrameMs = nowMs

  const session = player.session
  if (!session) return

  const beat = session.currentUs / HAND3D_US_PER_BEAT
  const speedScale = Math.max(0.1, (session.speed || 100) / 100)
  const secPerBeat = 0.5 / speedScale
  const pedalSustain = getSustainPedalAtBeat(compiled.pedalEvents, beat)
  const { showLeft, showRight } = resolveVisibleHands(
    settings.hand3dVisibleHands,
    compiled.hasLeftNotes,
    compiled.hasRightNotes,
    session.handSelection,
  )
  const waitGuide = resolveWaitGuideNotes(session)
  const isPlaying = Boolean(player.playbackRunning && !session.paused && !session.finished)

  engine.step(dt, {
    beat,
    secPerBeat,
    pedalSustain,
    showLeft,
    showRight,
    isPlaying,
    waitGuideLeft: waitGuide.left,
    waitGuideRight: waitGuide.right,
  })
}

async function initEngine() {
  const seq = ++initSeq
  if (engine) {
    engine.dispose()
    engine = null
  }
  const canvas = canvasRef.value
  if (!canvas || !mounted) return

  const { Hand3dEngine: EngineCtor } = await import('../../modules/hand3d/hand3dEngine')
  if (!mounted || seq !== initSeq || !canvasRef.value) return

  const pixelRatioCap = settings.advancedReduceAnimations ? 1.15 : undefined

  engine = new EngineCtor({
    canvas: canvasRef.value,
    baseUrl: import.meta.env.BASE_URL,
    config: hand3dConfig.value,
    pixelRatioCap,
    onReady: () => {
      syncResize()
      engine?.requestRender()
    },
  })

  recompileChoreography()
  syncResize()
  engine.requestRender()
}

onMounted(() => {
  mounted = true
  maybeAutoAssignFingers()
  void initEngine()

  attachResizeObserver()
  lastFrameMs = performance.now()
  rafId = requestAnimationFrame(tick)
})

onBeforeUnmount(() => {
  mounted = false
  initSeq += 1
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
  resizeObserver?.disconnect()
  resizeObserver = null
  observedKeyboardEl = null
  engine?.dispose()
  engine = null
})

watch(
  () => [
    player.session,
    player.session?.notes,
    player.session?.controlChanges,
    player.session?.fingeringVersion,
    trackVisibilityKey.value,
    props.fingerDialogOpen,
  ],
  () => {
    maybeAutoAssignFingers()
    recompileChoreography()
    engine?.requestRender()
  },
)

watch(
  () => [
    settings.hand3dSkinTone,
    settings.hand3dWristAccessory,
    settings.hand3dFingerRing,
    settings.hand3dScale,
    settings.hand3dRestCurl,
    settings.hand3dDynamics,
    settings.hand3dCameraTilt,
    settings.hand3dVisibleHands,
  ],
  () => {
    engine?.updateConfig(hand3dConfig.value)
  },
)

watch(
  () => settings.hand3dQuality,
  () => {
    void initEngine()
  },
)

watch(
  () => [props.keyboardHeight, props.apronHeight, props.keyboardEl, keyboardViewport.value],
  () => {
    attachResizeObserver()
    syncResize()
  },
  { deep: true },
)

watch(
  () => [player.session?.currentUs, player.session?.melodyWaitNoteId, player.session?.melodyWaitLatchedNoteIds.size],
  () => {
    engine?.requestRender()
  },
)
</script>

<template>
  <div
    ref="shellRef"
    class="hand-3d-overlay"
    :style="{
      height: `${totalHeightPx}px`,
      ...(alignedStyle ?? {}),
    }"
    aria-hidden="true"
  >
    <canvas
      ref="canvasRef"
      class="hand-3d-canvas"
      :style="{ opacity: settings.hand3dOpacity }"
    />
  </div>
</template>

<style scoped>
.hand-3d-overlay {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 15;
  pointer-events: none;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 84%, transparent 100%);
  mask-image: linear-gradient(to bottom, #000 0%, #000 84%, transparent 100%);
}

.hand-3d-canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
</style>
