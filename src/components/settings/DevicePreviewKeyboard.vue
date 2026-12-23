<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { KeyboardRange } from '../../types/settings'
import { createPianoKeys, WHITE_KEY_COUNT, type PianoKey } from '../../modules/render/pianoGeometry'

const props = withDefaults(defineProps<{
  activeNotes?: ReadonlySet<number>
  noteRange?: KeyboardRange | null
  interactive?: boolean
}>(), {
  activeNotes: () => new Set<number>(),
  noteRange: null,
  interactive: true,
})

const emit = defineEmits<{
  noteOn: [noteId: number]
  noteOff: [noteId: number]
}>()

const allKeys = createPianoKeys()
const whiteKeys = computed(() => allKeys.filter(k => !k.black))
const blackKeys = computed(() => allKeys.filter(k => k.black))

const VIEWBOX_WIDTH = WHITE_KEY_COUNT
const VIEWBOX_HEIGHT = 6.2
const WHITE_HEIGHT = 5.95
const BLACK_HEIGHT = 3.75
const FELT_HEIGHT = 0.22
const BLACK_KEY_RAISED_URL = `${import.meta.env.BASE_URL}keys/black-key-raised.png`
const BLACK_KEY_PRESSED_URL = `${import.meta.env.BASE_URL}keys/black-key-pressed.png`

const pointerNotes = new Map<number, number>()
const svgRef = ref<SVGSVGElement | null>(null)

function isInRange(noteId: number): boolean {
  if (!props.noteRange) return true
  return noteId >= props.noteRange.lowNote && noteId <= props.noteRange.highNote
}

function isActive(noteId: number): boolean {
  return props.activeNotes.has(noteId)
}

function isCLabel(key: PianoKey): boolean {
  return key.noteId % 12 === 0
}

function cLabel(key: PianoKey): string {
  return `C${Math.floor(key.noteId / 12) - 1}`
}

function keyFromEvent(event: PointerEvent): number | null {
  const el = document.elementFromPoint(event.clientX, event.clientY)
  const noteAttr = el?.getAttribute('data-note-id')
  if (!noteAttr) return null
  const noteId = Number(noteAttr)
  return Number.isFinite(noteId) ? noteId : null
}

function handlePointerDown(event: PointerEvent) {
  if (!props.interactive) return
  const noteId = keyFromEvent(event)
  if (noteId === null) return
  event.preventDefault()
  svgRef.value?.setPointerCapture?.(event.pointerId)
  pointerNotes.set(event.pointerId, noteId)
  emit('noteOn', noteId)
}

function handlePointerMove(event: PointerEvent) {
  if (!props.interactive) return
  const current = pointerNotes.get(event.pointerId)
  if (current === undefined) return
  const next = keyFromEvent(event)
  if (next === current) return
  emit('noteOff', current)
  if (next === null) {
    pointerNotes.delete(event.pointerId)
    return
  }
  pointerNotes.set(event.pointerId, next)
  emit('noteOn', next)
}

function releasePointer(pointerId: number) {
  const current = pointerNotes.get(pointerId)
  if (current === undefined) return
  pointerNotes.delete(pointerId)
  emit('noteOff', current)
}

function handlePointerUp(event: PointerEvent) {
  releasePointer(event.pointerId)
  if (svgRef.value?.hasPointerCapture?.(event.pointerId)) {
    svgRef.value.releasePointerCapture(event.pointerId)
  }
}

function releaseAll() {
  for (const id of [...pointerNotes.keys()]) releasePointer(id)
}

onBeforeUnmount(releaseAll)
</script>

<template>
  <div class="device-keyboard-wrap">
    <svg
      ref="svgRef"
      class="device-keyboard-svg"
      :viewBox="`0 0 ${VIEWBOX_WIDTH} ${VIEWBOX_HEIGHT}`"
      preserveAspectRatio="none"
      role="group"
      aria-label="88-key piano preview"
      @pointerdown="handlePointerDown"
      @pointermove="handlePointerMove"
      @pointerup="handlePointerUp"
      @pointercancel="handlePointerUp"
      @lostpointercapture="handlePointerUp"
    >
      <defs>
        <linearGradient id="devKbWhiteGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#f6f4ee" />
          <stop offset="72%" stop-color="#fffdf8" />
          <stop offset="100%" stop-color="#e5e0d5" />
        </linearGradient>
        <linearGradient id="devKbWhiteActive" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#7dd3fc" />
          <stop offset="100%" stop-color="#38bdf8" />
        </linearGradient>
        <linearGradient id="devKbBlackActive" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#0ea5e9" />
          <stop offset="100%" stop-color="#0284c7" />
        </linearGradient>
      </defs>

      <!-- Red felt strip -->
      <rect x="0" y="0" :width="VIEWBOX_WIDTH" :height="FELT_HEIGHT" fill="#991b1b" />

      <!-- White keys -->
      <g>
        <g v-for="key in whiteKeys" :key="key.noteId">
          <rect
            :data-note-id="key.noteId"
            :x="key.x"
            :y="FELT_HEIGHT"
            :width="key.width"
            :height="WHITE_HEIGHT"
            :fill="isActive(key.noteId) ? 'url(#devKbWhiteActive)' : 'url(#devKbWhiteGrad)'"
            :opacity="isInRange(key.noteId) ? 1 : 0.34"
            stroke="#1f2937"
            stroke-width="0.045"
            class="kb-key"
          />
          <rect
            v-if="noteRange && isInRange(key.noteId) && !isActive(key.noteId)"
            :x="key.x + 0.04"
            :y="FELT_HEIGHT + WHITE_HEIGHT - 0.16"
            :width="key.width - 0.08"
            height="0.13"
            fill="#22c55e"
            opacity="0.65"
            pointer-events="none"
          />
          <text
            v-if="isCLabel(key)"
            :x="key.x + key.width / 2"
            :y="FELT_HEIGHT + WHITE_HEIGHT - 0.38"
            text-anchor="middle"
            font-size="0.46"
            font-family="system-ui, -apple-system, sans-serif"
            :font-weight="key.noteId === 60 ? '700' : '600'"
            :fill="isActive(key.noteId) ? '#0f172a' : (key.noteId === 60 ? '#27272a' : '#71717a')"
            :opacity="isInRange(key.noteId) ? 1 : 0.55"
            pointer-events="none"
          >
            {{ cLabel(key) }}
          </text>
        </g>
      </g>

      <!-- Black keys -->
      <g>
        <g v-for="key in blackKeys" :key="key.noteId" :class="{ 'black-key-out-of-range': !isInRange(key.noteId) }">
          <image
            :x="key.x"
            :y="FELT_HEIGHT"
            :width="key.width"
            :height="BLACK_HEIGHT"
            preserveAspectRatio="none"
            :href="isActive(key.noteId) ? BLACK_KEY_PRESSED_URL : BLACK_KEY_RAISED_URL"
            pointer-events="none"
          />
          <rect
            :data-note-id="key.noteId"
            :x="key.x"
            :y="FELT_HEIGHT"
            :width="key.width"
            :height="BLACK_HEIGHT"
            rx="0.04"
            :fill="isActive(key.noteId) ? 'url(#devKbBlackActive)' : 'transparent'"
            :fill-opacity="isActive(key.noteId) ? 0.35 : 1"
            stroke="transparent"
            stroke-width="0.035"
            class="kb-key"
          />
        </g>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.device-keyboard-wrap {
  width: 100%;
  overflow: hidden;
  border: 1px solid var(--color-border-default);
  border-radius: 0.48rem;
  background: #0a0a0a;
  box-shadow: var(--shadow-sm);
  user-select: none;
  touch-action: none;
}

.device-keyboard-svg {
  display: block;
  width: 100%;
  height: clamp(92px, 14vw, 132px);
}

.kb-key {
  cursor: pointer;
}

.black-key-out-of-range {
  filter: contrast(0.42) brightness(0.8);
}
</style>
