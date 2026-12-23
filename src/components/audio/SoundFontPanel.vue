<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useConfirmDialog } from '../../composables/useConfirmDialog'
import { useSettingsStore } from '../../stores/settingsStore'
import { useSoundfontStore } from '../../stores/soundfontStore'
import { useToastStore } from '../../stores/toastStore'
import { formatByteSize } from '../../modules/audio/sf2Store'
import {
  cloneEqPreset,
  createDefaultSampleAudioConfig,
  createDefaultVelocityCurve,
  EQ_BAND_TYPES,
  evaluateEqResponseDb,
  evaluateVelocityCurve,
  normalizeVelocityPoints,
  REVERB_ROOM_PRESETS,
  REVERB_ROOM_TYPES,
  type EqBand,
  type EqBandType,
  type EqPresetName,
  type ReverbRoomType,
} from '../../modules/audio/sampleAudioSettings'
import BaseToggle from '../ui/BaseToggle.vue'
import BaseSlider from '../ui/BaseSlider.vue'
import BaseButton from '../ui/BaseButton.vue'

defineProps<{
  compact?: boolean
}>()

const { t } = useI18n()
const settings = useSettingsStore()
const soundfont = useSoundfontStore()
const toast = useToastStore()
const { confirm } = useConfirmDialog()

const cfg = computed(() => settings.soundFontAudio)
const defaults = createDefaultSampleAudioConfig()
const defaultVelCurve = createDefaultVelocityCurve()
const roomDefaults = computed(() => REVERB_ROOM_PRESETS[cfg.value.reverbRoomType])

const fileInputRef = ref<HTMLInputElement | null>(null)
const dragOver = ref(false)
const presetSearch = ref('')
const audioOpen = ref(true)
const audioMoreOpen = ref(false)
const reverbMoreOpen = ref(false)

// Live peak meter state
const peakDbfs = ref(-Infinity)
const peakHoldDbfs = ref(-Infinity)
let meterTimer: number | undefined
let peakHoldAt = 0

onMounted(() => {
  void soundfont.hydrate()
  void soundfont.ensureBuiltInMetadata()
  meterTimer = window.setInterval(() => {
    const raw = readPeak()
    const now = performance.now()
    if (Number.isFinite(raw)) {
      peakDbfs.value = raw > peakDbfs.value ? raw : Math.max(raw, peakDbfs.value - 2.4)
      if (raw >= peakHoldDbfs.value || now - peakHoldAt > 1400) {
        peakHoldDbfs.value = raw
        peakHoldAt = now
      }
    } else if (Number.isFinite(peakDbfs.value)) {
      const decayed = peakDbfs.value - 3.2
      peakDbfs.value = decayed < -60 ? -Infinity : decayed
      if (now - peakHoldAt > 1400) peakHoldDbfs.value = -Infinity
    }
  }, 50)
})

onBeforeUnmount(() => {
  if (meterTimer !== undefined) clearInterval(meterTimer)
})

import { sharedSoundFontEngine } from '../../modules/audio/soundfontEngine'
function readPeak(): number {
  return sharedSoundFontEngine.getPeakDbfs()
}

const statusText = computed(() => {
  if (soundfont.uploading) return soundfont.uploadMessage || t('soundFont.parsing')
  if (soundfont.builtInMetadataLoading && soundfont.isBuiltInActive) return t('soundFont.loading')
  if (soundfont.status.phase === 'error') return soundfont.status.message
  if (soundfont.status.phase === 'loading') return soundfont.status.message
  if (settings.soundFontPresetMode === 'auto-gm') {
    return `${soundfont.activeFont?.name ?? ''} • ${t('soundFont.autoGmBadge')}`
  }
  const activePreset = soundfont.activePresets.find(p => p.key === settings.soundFontPresetKey)
  return activePreset
    ? `${String(activePreset.bank).padStart(3, '0')}:${String(activePreset.preset).padStart(3, '0')} ${activePreset.name}`
    : (soundfont.activeFont?.name ?? t('soundFont.ready'))
})

const statusTone = computed(() => {
  if (soundfont.uploading || soundfont.builtInMetadataLoading || soundfont.status.phase === 'loading') return 'loading'
  if (soundfont.status.phase === 'error') return 'error'
  return 'ready'
})

const filteredPresets = computed(() => {
  const presets = soundfont.activePresets
  const q = presetSearch.value.trim().toLowerCase()
  if (!q) return presets
  return presets.filter(p =>
    p.name.toLowerCase().includes(q) ||
    `${String(p.bank).padStart(3, '0')}:${String(p.preset).padStart(3, '0')}`.includes(q),
  )
})

function formatPresetOption(bank: number, preset: number, name: string): string {
  return `${String(bank).padStart(3, '0')}:${String(preset).padStart(3, '0')} ${name}`
}

async function handleFileSelected(file: File | undefined) {
  if (!file) return
  if (!/\.(sf2|sf3)$/i.test(file.name)) {
    toast.showError(t('soundFont.invalidFile'))
    return
  }
  try {
    const res = await soundfont.uploadFile(file)
    if (res.warning) toast.show(res.warning, 'info')
    else toast.showSuccess(t('soundFont.uploadSuccess', { name: file.name }))
  } catch (err) {
    toast.showError(t('soundFont.uploadError', { message: err instanceof Error ? err.message : String(err) }))
  } finally {
    if (fileInputRef.value) fileInputRef.value.value = ''
  }
}

function onInputChange(e: Event) {
  const input = e.target as HTMLInputElement
  void handleFileSelected(input.files?.[0])
}

function onDrop(e: DragEvent) {
  dragOver.value = false
  const file = e.dataTransfer?.files?.[0]
  void handleFileSelected(file)
}

async function handleDeleteFont() {
  const active = soundfont.activeFont
  if (!active || active.isBuiltIn) return
  if (settings.advancedConfirmBeforeDestructiveAction) {
    const ok = await confirm({
      message: t('soundFont.deleteConfirm', { name: active.name }),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
  }
  await soundfont.deleteFont(active.id)
  toast.showSuccess(t('soundFont.deleted', { name: active.name }))
}

function isChanged(val: number, defVal: number, eps = 0.004): boolean {
  return Math.abs(val - defVal) > eps
}

const isVelCurveChanged = computed(() => {
  const pts = cfg.value.velocityCurve
  if (pts.length !== defaultVelCurve.length) return true
  return pts.some((p, i) => Math.abs(p.x - defaultVelCurve[i].x) > 0.005 || Math.abs(p.y - defaultVelCurve[i].y) > 0.005)
})

const peakBarPct = computed(() => {
  if (!Number.isFinite(peakDbfs.value)) return 0
  return Math.max(0, Math.min(100, ((peakDbfs.value + 60) / 60) * 100))
})

const peakReadout = computed(() => {
  const v = Number.isFinite(peakHoldDbfs.value) ? peakHoldDbfs.value : peakDbfs.value
  if (!Number.isFinite(v) || v < -59.5) return t('soundFont.peakIdle')
  return t('soundFont.peakValue', { value: v.toFixed(1) })
})

// Rotary Gain Knob (-24..+12 dB mapped to -135..+135 deg)
const gainNorm = computed(() => (cfg.value.gainDb + 24) / 36)
const gainAngleDeg = computed(() => -135 + gainNorm.value * 270)
const gainLabel = computed(() => {
  const v = cfg.value.gainDb
  const fixed = v.toFixed(1)
  return v > 0.04 ? `+${fixed} dB` : `${fixed === '-0.0' ? '0.0' : fixed} dB`
})

function polarXY(cx: number, cy: number, r: number, deg: number): { x: number; y: number } {
  const rad = ((deg - 90) * Math.PI) / 180
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) }
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const s = polarXY(cx, cy, r, startDeg)
  const e = polarXY(cx, cy, r, endDeg)
  const large = Math.abs(endDeg - startDeg) > 180 ? 1 : 0
  const sweep = endDeg >= startDeg ? 1 : 0
  return `M ${s.x.toFixed(2)} ${s.y.toFixed(2)} A ${r} ${r} 0 ${large} ${sweep} ${e.x.toFixed(2)} ${e.y.toFixed(2)}`
}

const gainTrackPath = describeArc(22, 22, 18, -135, 135)
const gainValuePath = computed(() => {
  const zeroDeg = -135 + (24 / 36) * 270
  const curDeg = gainAngleDeg.value
  if (Math.abs(curDeg - zeroDeg) < 1) return ''
  return describeArc(22, 22, 18, Math.min(zeroDeg, curDeg), Math.max(zeroDeg, curDeg))
})
const gainPointer = computed(() => {
  const p1 = polarXY(22, 22, 6, gainAngleDeg.value)
  const p2 = polarXY(22, 22, 15, gainAngleDeg.value)
  return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y }
})

let knobStartY = 0
let knobStartDb = 0

function onKnobPointerDown(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement
  el.setPointerCapture(e.pointerId)
  knobStartY = e.clientY
  knobStartDb = cfg.value.gainDb
}
function onKnobPointerMove(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement
  if (!el.hasPointerCapture(e.pointerId)) return
  const dy = knobStartY - e.clientY
  const next = Math.max(-24, Math.min(12, Math.round((knobStartDb + dy * 0.16) * 10) / 10))
  soundfont.patchAudio({ gainDb: next })
}
function onKnobWheel(e: WheelEvent) {
  e.preventDefault()
  const delta = e.deltaY < 0 ? 0.5 : -0.5
  const next = Math.max(-24, Math.min(12, Math.round((cfg.value.gainDb + delta) * 10) / 10))
  soundfont.patchAudio({ gainDb: next })
}
function resetGain() {
  soundfont.patchAudio({ gainDb: 0 })
}

// EQ Graph geometry & interaction
const EQ_W = 240
const EQ_H = 112
const EQ_MIN_F = 20
const EQ_MAX_F = 20000
const EQ_MIN_DB = -12
const EQ_MAX_DB = 12
const LOG_MIN = Math.log10(EQ_MIN_F)
const LOG_MAX = Math.log10(EQ_MAX_F)

function freqToX(freq: number): number {
  const t = (Math.log10(Math.max(EQ_MIN_F, Math.min(EQ_MAX_F, freq))) - LOG_MIN) / (LOG_MAX - LOG_MIN)
  return t * EQ_W
}
function xToFreq(x: number): number {
  const t = Math.max(0, Math.min(1, x / EQ_W))
  return Math.round(Math.pow(10, LOG_MIN + t * (LOG_MAX - LOG_MIN)))
}
function dbToY(db: number): number {
  const t = (EQ_MAX_DB - Math.max(EQ_MIN_DB, Math.min(EQ_MAX_DB, db))) / (EQ_MAX_DB - EQ_MIN_DB)
  return t * EQ_H
}
function yToDb(y: number): number {
  const t = Math.max(0, Math.min(1, y / EQ_H))
  return Math.round((EQ_MAX_DB - t * (EQ_MAX_DB - EQ_MIN_DB)) * 10) / 10
}

const eqGridFreqs = [50, 100, 200, 500, 1000, 2000, 5000, 10000]
const eqCurvePath = computed(() => {
  const bands = cfg.value.eqEnabled ? cfg.value.eqBands : []
  const steps = 72
  let d = ''
  for (let i = 0; i <= steps; i++) {
    const x = (i / steps) * EQ_W
    const freq = Math.pow(10, LOG_MIN + (i / steps) * (LOG_MAX - LOG_MIN))
    const db = bands.length ? evaluateEqResponseDb(bands, freq) : 0
    const y = dbToY(db)
    d += i === 0 ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`
  }
  return d
})
const eqAreaPath = computed(() => {
  const midY = dbToY(0).toFixed(1)
  return `${eqCurvePath.value} L ${EQ_W} ${midY} L 0 ${midY} Z`
})

const eqSvgRef = ref<SVGSVGElement | null>(null)
const draggingBandId = ref<string | null>(null)
const selectedBandId = ref<string | null>(null)
const contextMenu = ref<{ bandId: string; x: number; y: number } | null>(null)

function selectEqPreset(preset: Exclude<EqPresetName, 'custom'>) {
  contextMenu.value = null
  selectedBandId.value = null
  soundfont.patchAudio({
    eqPreset: preset,
    eqBands: cloneEqPreset(preset),
    eqEnabled: true,
  })
}

function svgCoordsFromEvent(e: PointerEvent | MouseEvent): { x: number; y: number } {
  const svg = eqSvgRef.value
  if (!svg) return { x: EQ_W / 2, y: EQ_H / 2 }
  const rect = svg.getBoundingClientRect()
  return {
    x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * EQ_W,
    y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * EQ_H,
  }
}

function updateBand(bandId: string, patch: Partial<EqBand>) {
  const next = cfg.value.eqBands.map(b => (b.id === bandId ? { ...b, ...patch } : b))
  soundfont.patchAudio({ eqBands: next, eqPreset: 'custom', eqEnabled: true })
}

function removeBand(bandId: string) {
  const next = cfg.value.eqBands.filter(b => b.id !== bandId)
  if (selectedBandId.value === bandId) selectedBandId.value = null
  if (contextMenu.value?.bandId === bandId) contextMenu.value = null
  soundfont.patchAudio({
    eqBands: next,
    eqPreset: next.length === 0 ? 'natural' : 'custom',
  })
}

function onEqCanvasPointerDown(e: PointerEvent) {
  if (e.button !== 0) return
  contextMenu.value = null
  const { x, y } = svgCoordsFromEvent(e)

  let hit: EqBand | null = null
  let bestDist = 13
  for (const b of cfg.value.eqBands) {
    const bx = freqToX(b.freq)
    const by = dbToY(b.type === 'lowpass' || b.type === 'highpass' ? 0 : b.gain)
    const d = Math.hypot(x - bx, y - by)
    if (d < bestDist) {
      bestDist = d
      hit = b
    }
  }

  if (hit) {
    draggingBandId.value = hit.id
    selectedBandId.value = hit.id
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    return
  }

  if (cfg.value.eqBands.length >= 8) return
  const id = `eq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`
  const newBand: EqBand = {
    id,
    type: 'peaking',
    freq: xToFreq(x),
    gain: yToDb(y),
    q: 1.2,
  }
  soundfont.patchAudio({
    eqBands: [...cfg.value.eqBands, newBand],
    eqPreset: 'custom',
    eqEnabled: true,
  })
  draggingBandId.value = id
  selectedBandId.value = id
  ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
}

function onEqCanvasPointerMove(e: PointerEvent) {
  if (!draggingBandId.value) return
  const { x, y } = svgCoordsFromEvent(e)
  const band = cfg.value.eqBands.find(b => b.id === draggingBandId.value)
  if (!band) return
  updateBand(band.id, {
    freq: xToFreq(x),
    gain: band.type === 'lowpass' || band.type === 'highpass' ? 0 : yToDb(y),
  })
}

function onEqCanvasPointerUp(e: PointerEvent) {
  if (draggingBandId.value) {
    draggingBandId.value = null
    try { (e.currentTarget as Element).releasePointerCapture(e.pointerId) } catch { /* ignore */ }
  }
}

function onBandWheel(band: EqBand, e: WheelEvent) {
  e.preventDefault()
  const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
  const nextQ = Math.max(0.3, Math.min(10, Math.round(band.q * factor * 100) / 100))
  updateBand(band.id, { q: nextQ })
}

function onBandContextMenu(band: EqBand, e: MouseEvent) {
  e.preventDefault()
  const svg = eqSvgRef.value
  if (!svg) return
  const rect = svg.getBoundingClientRect()
  selectedBandId.value = band.id
  contextMenu.value = {
    bandId: band.id,
    x: Math.max(4, Math.min(rect.width - 122, e.clientX - rect.left)),
    y: Math.max(4, Math.min(rect.height - 96, e.clientY - rect.top)),
  }
}

function formatFreq(hz: number): string {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)}k` : `${Math.round(hz)}`
}

const activeContextBand = computed(() =>
  contextMenu.value ? cfg.value.eqBands.find(b => b.id === contextMenu.value!.bandId) ?? null : null,
)

function bandTypeLabel(type: EqBandType): string {
  return t(`soundFont.eqBandTypes.${type}`)
}

// Velocity curve SVG geometry & interaction
const VEL_W = 240
const VEL_H = 112
const VEL_PAD = 10
const velSvgRef = ref<SVGSVGElement | null>(null)
const draggingVelIdx = ref<number | null>(null)

function velToX(x: number): number {
  return VEL_PAD + Math.max(0, Math.min(1, x)) * (VEL_W - VEL_PAD * 2)
}
function velToY(y: number): number {
  return VEL_H - VEL_PAD - Math.max(0, Math.min(1, y)) * (VEL_H - VEL_PAD * 2)
}
function svgToVel(e: PointerEvent | MouseEvent): { x: number; y: number } {
  const svg = velSvgRef.value
  if (!svg) return { x: 0.5, y: 0.5 }
  const rect = svg.getBoundingClientRect()
  const sx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * VEL_W
  const sy = ((e.clientY - rect.top) / Math.max(1, rect.height)) * VEL_H
  return {
    x: Math.max(0, Math.min(1, (sx - VEL_PAD) / (VEL_W - VEL_PAD * 2))),
    y: Math.max(0, Math.min(1, (VEL_H - VEL_PAD - sy) / (VEL_H - VEL_PAD * 2))),
  }
}

const velCurvePath = computed(() => {
  const pts = cfg.value.velocityCurve
  const steps = 64
  let d = ''
  for (let i = 0; i <= steps; i++) {
    const u = i / steps
    const x = velToX(u)
    const y = velToY(evaluateVelocityCurve(pts, u))
    d += i === 0 ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`
  }
  return d
})

const velHatchBars = computed(() => {
  const pts = cfg.value.velocityCurve
  const count = 64
  const bars: { x: number; yTop: number; yBot: number }[] = []
  const yBot = velToY(0)
  for (let i = 1; i < count; i++) {
    const u = i / count
    bars.push({ x: velToX(u), yTop: velToY(evaluateVelocityCurve(pts, u)), yBot })
  }
  return bars
})

function onVelPointerDown(e: PointerEvent) {
  if (e.button !== 0) return
  const svg = velSvgRef.value
  if (!svg) return
  const rect = svg.getBoundingClientRect()
  const sx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * VEL_W
  const sy = ((e.clientY - rect.top) / Math.max(1, rect.height)) * VEL_H

  let hitIdx = -1
  let bestDist = 14
  cfg.value.velocityCurve.forEach((p, idx) => {
    const d = Math.hypot(sx - velToX(p.x), sy - velToY(p.y))
    if (d < bestDist) {
      bestDist = d
      hitIdx = idx
    }
  })

  if (hitIdx >= 0) {
    draggingVelIdx.value = hitIdx
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    return
  }

  if (cfg.value.velocityCurve.length >= 8) return
  const pos = svgToVel(e)
  if (pos.x <= 0.03 || pos.x >= 0.97) return
  const next = normalizeVelocityPoints([...cfg.value.velocityCurve, pos])
  const addedIdx = next.findIndex(p => Math.abs(p.x - pos.x) < 0.025 && Math.abs(p.y - pos.y) < 0.025)
  soundfont.patchAudio({ velocityCurve: next })
  if (addedIdx > 0 && addedIdx < next.length - 1) {
    draggingVelIdx.value = addedIdx
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
  }
}

function onVelPointerMove(e: PointerEvent) {
  const idx = draggingVelIdx.value
  if (idx === null) return
  const pts = cfg.value.velocityCurve.map(p => ({ ...p }))
  if (idx < 0 || idx >= pts.length) return
  const pos = svgToVel(e)
  if (idx === 0) {
    pts[0] = { x: 0, y: Math.round(pos.y * 100) / 100 }
  } else if (idx === pts.length - 1) {
    pts[idx] = { x: 1, y: Math.round(pos.y * 100) / 100 }
  } else {
    const minX = pts[idx - 1].x + 0.03
    const maxX = pts[idx + 1].x - 0.03
    pts[idx] = {
      x: Math.round(Math.max(minX, Math.min(maxX, pos.x)) * 100) / 100,
      y: Math.round(pos.y * 100) / 100,
    }
  }
  soundfont.patchAudio({ velocityCurve: pts })
}

function onVelPointerUp(e: PointerEvent) {
  if (draggingVelIdx.value !== null) {
    draggingVelIdx.value = null
    try { (e.currentTarget as Element).releasePointerCapture(e.pointerId) } catch { /* ignore */ }
  }
}

function onVelPointContextMenu(idx: number, e: MouseEvent) {
  e.preventDefault()
  if (idx <= 0 || idx >= cfg.value.velocityCurve.length - 1 || cfg.value.velocityCurve.length <= 2) return
  soundfont.patchAudio({ velocityCurve: cfg.value.velocityCurve.filter((_, i) => i !== idx) })
}

function resetVelocityCurve() {
  soundfont.patchAudio({ velocityCurve: createDefaultVelocityCurve() })
}

function onRoomTypeChange(e: Event) {
  const next = (e.target as HTMLSelectElement).value as ReverbRoomType
  if (!REVERB_ROOM_PRESETS[next]) return
  soundfont.patchAudio({
    reverbRoomType: next,
    ...REVERB_ROOM_PRESETS[next],
  })
}
</script>

<template>
  <div class="sf-panel" :class="{ compact }" @click="contextMenu = null">
    <!-- SOUNDFONT LIBRARY & PRESET MANAGER -->
    <div class="sf-card">
      <div class="sf-status-row">
        <div class="sf-status" :class="statusTone">
          <i
            class="fa-solid"
            :class="statusTone === 'loading' ? 'fa-spinner fa-spin' : statusTone === 'error' ? 'fa-triangle-exclamation' : 'fa-circle-check'"
            aria-hidden="true"
          />
          <span class="sf-status-text">{{ statusText }}</span>
        </div>
        <BaseButton size="sm" @click="soundfont.previewSound()">
          <i class="fa-solid fa-play" aria-hidden="true" />
          {{ t('soundFont.preview') }}
        </BaseButton>
      </div>

      <label
        class="sf-dropzone"
        :class="{ 'drag-over': dragOver, disabled: soundfont.uploading }"
        @dragover.prevent="dragOver = true"
        @dragleave="dragOver = false"
        @drop.prevent="onDrop"
      >
        <i class="fa-solid fa-upload" aria-hidden="true" />
        <span>{{ t('soundFont.uploadLabel') }}</span>
        <input
          ref="fileInputRef"
          type="file"
          accept=".sf2,.SF2,.sf3,.SF3"
          class="sf-hidden-input"
          :disabled="soundfont.uploading"
          @change="onInputChange"
        />
      </label>

      <div class="sf-row-inline">
        <select
          class="sf-select"
          :aria-label="t('soundFont.selectFont')"
          :value="soundfont.activeFont?.id"
          @change="soundfont.selectFont(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="font in soundfont.allFonts" :key="font.id" :value="font.id">
            {{ font.name }} ({{ formatByteSize(font.fileSize) }}<template v-if="font.presets.length > 1"> • {{ font.presets.length }}p</template>)
          </option>
        </select>
        <BaseButton
          variant="icon"
          :disabled="soundfont.isBuiltInActive"
          :title="t('soundFont.deleteFont')"
          :aria-label="t('soundFont.deleteFont')"
          @click="handleDeleteFont"
        >
          <i class="fa-solid fa-trash" aria-hidden="true" />
        </BaseButton>
      </div>

      <div class="sf-mode-grid" role="group" :aria-label="t('soundFont.presetMode')">
        <button
          type="button"
          class="sf-mode-btn"
          :class="{ active: settings.soundFontPresetMode === 'auto-gm' }"
          @click="soundfont.setPresetMode('auto-gm')"
        >
          {{ t('soundFont.presetModeAuto') }}
        </button>
        <button
          type="button"
          class="sf-mode-btn"
          :class="{ active: settings.soundFontPresetMode === 'fixed' }"
          @click="soundfont.setPresetMode('fixed')"
        >
          {{ t('soundFont.presetModeFixed') }}
        </button>
      </div>

      <div v-if="soundfont.activePresets.length > 0" class="sf-preset-box">
        <input
          v-if="soundfont.activePresets.length > 24"
          v-model="presetSearch"
          type="text"
          class="sf-search"
          :placeholder="t('soundFont.searchPresets')"
        />
        <div class="sf-row-inline">
          <BaseButton variant="icon" :title="t('soundFont.prevPreset')" :aria-label="t('soundFont.prevPreset')" @click="soundfont.stepPreset(-1)">
            <i class="fa-solid fa-chevron-left" aria-hidden="true" />
          </BaseButton>
          <select
            class="sf-select"
            :aria-label="t('soundFont.selectPreset')"
            :value="settings.soundFontPresetKey"
            @change="soundfont.selectPreset(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="p in filteredPresets" :key="p.key" :value="p.key">
              {{ formatPresetOption(p.bank, p.preset, p.name) }}
            </option>
          </select>
          <BaseButton variant="icon" :title="t('soundFont.nextPreset')" :aria-label="t('soundFont.nextPreset')" @click="soundfont.stepPreset(1)">
            <i class="fa-solid fa-chevron-right" aria-hidden="true" />
          </BaseButton>
        </div>
      </div>

      <p class="sf-hint">{{ t('soundFont.cacheNote') }}</p>
    </div>

    <!-- AUDIO SECTION -->
    <div class="sf-section">
      <div class="sf-head-row">
        <button type="button" class="sf-collapse-title" :aria-expanded="audioOpen" @click="audioOpen = !audioOpen">
          <i class="fa-solid fa-volume-high sf-accent-icon" aria-hidden="true" />
          <span>{{ t('soundFont.audio') }}</span>
          <i class="fa-solid fa-chevron-down sf-chev" :class="{ collapsed: !audioOpen }" aria-hidden="true" />
        </button>
        <button type="button" class="sf-reset-btn" @click="soundfont.resetAudio()">
          <i class="fa-solid fa-rotate-left" aria-hidden="true" />
          <span>{{ t('soundFont.reset') }}</span>
        </button>
      </div>

      <template v-if="audioOpen">
        <div class="sf-gain-row">
          <div
            class="sf-knob"
            role="slider"
            tabindex="0"
            :aria-label="t('soundFont.gain')"
            :aria-valuemin="-24"
            :aria-valuemax="12"
            :aria-valuenow="cfg.gainDb"
            @pointerdown="onKnobPointerDown"
            @pointermove="onKnobPointerMove"
            @wheel="onKnobWheel"
            @dblclick="resetGain"
          >
            <svg viewBox="0 0 44 44" width="44" height="44" aria-hidden="true">
              <circle cx="22" cy="22" r="15" class="sf-knob-face" />
              <path :d="gainTrackPath" fill="none" class="sf-knob-track" stroke-width="2.4" stroke-linecap="round" />
              <path v-if="gainValuePath" :d="gainValuePath" fill="none" class="sf-knob-val" stroke-width="2.6" stroke-linecap="round" />
              <line :x1="gainPointer.x1" :y1="gainPointer.y1" :x2="gainPointer.x2" :y2="gainPointer.y2" class="sf-knob-ptr" stroke-width="2.2" stroke-linecap="round" />
            </svg>
          </div>
          <div class="sf-gain-meta">
            <div class="sf-row-between">
              <span class="sf-label">{{ t('soundFont.gain') }}</span>
              <div class="sf-val-group">
                <button v-if="isChanged(cfg.gainDb, defaults.gainDb, 0.04)" type="button" class="sf-item-reset" :aria-label="t('soundFont.reset')" @click="resetGain">
                  <i class="fa-solid fa-rotate-left" aria-hidden="true" />
                </button>
                <span class="sf-pill" :class="{ edited: isChanged(cfg.gainDb, defaults.gainDb, 0.04) }">{{ gainLabel }}</span>
              </div>
            </div>
            <div class="sf-meter-track" aria-hidden="true">
              <div class="sf-meter-fill" :style="{ width: peakBarPct + '%' }"></div>
            </div>
            <div class="sf-peak-text">{{ peakReadout }}</div>
          </div>
        </div>

        <div class="sf-row-between">
          <span class="sf-label">{{ t('soundFont.pedalEnabled') }}</span>
          <BaseToggle :model-value="cfg.pedalEnabled" @update:model-value="(v) => soundfont.patchAudio({ pedalEnabled: v })" />
        </div>

        <div class="sf-slider-block" :class="{ muted: !cfg.pedalEnabled }">
          <div class="sf-row-between">
            <span class="sf-label">{{ t('soundFont.pedalNoise') }}</span>
            <div class="sf-val-group">
              <button v-if="isChanged(cfg.pedalNoise, defaults.pedalNoise)" type="button" class="sf-item-reset" @click="soundfont.patchAudio({ pedalNoise: defaults.pedalNoise })">
                <i class="fa-solid fa-rotate-left" aria-hidden="true" />
              </button>
              <span class="sf-pill" :class="{ edited: isChanged(cfg.pedalNoise, defaults.pedalNoise) }">{{ cfg.pedalNoise.toFixed(2) }}</span>
            </div>
          </div>
          <BaseSlider class="compact" :min="0" :max="1" :step="0.01" :model-value="cfg.pedalNoise" @update:model-value="(v) => soundfont.patchAudio({ pedalNoise: v })" />
        </div>

        <div class="sf-slider-block" :class="{ muted: !cfg.pedalEnabled }">
          <div class="sf-row-between">
            <span class="sf-label">{{ t('soundFont.softPedalStrength') }}</span>
            <div class="sf-val-group">
              <button v-if="isChanged(cfg.softPedalStrength, defaults.softPedalStrength)" type="button" class="sf-item-reset" @click="soundfont.patchAudio({ softPedalStrength: defaults.softPedalStrength })">
                <i class="fa-solid fa-rotate-left" aria-hidden="true" />
              </button>
              <span class="sf-pill" :class="{ edited: isChanged(cfg.softPedalStrength, defaults.softPedalStrength) }">{{ cfg.softPedalStrength.toFixed(2) }}</span>
            </div>
          </div>
          <BaseSlider class="compact" :min="0" :max="2" :step="0.01" :model-value="cfg.softPedalStrength" @update:model-value="(v) => soundfont.patchAudio({ softPedalStrength: v })" />
        </div>

        <div class="sf-slider-block">
          <div class="sf-row-between">
            <span class="sf-label">{{ t('soundFont.transpose') }}</span>
            <div class="sf-val-group">
              <button v-if="cfg.transpose !== defaults.transpose" type="button" class="sf-item-reset" @click="soundfont.patchAudio({ transpose: defaults.transpose })">
                <i class="fa-solid fa-rotate-left" aria-hidden="true" />
              </button>
              <span class="sf-pill" :class="{ edited: cfg.transpose !== defaults.transpose }">{{ cfg.transpose > 0 ? '+' + cfg.transpose : cfg.transpose }}</span>
            </div>
          </div>
          <BaseSlider class="compact" :min="-12" :max="12" :step="1" :model-value="cfg.transpose" @update:model-value="(v) => soundfont.patchAudio({ transpose: v })" />
        </div>

        <div class="sf-slider-block">
          <div class="sf-row-between">
            <span class="sf-label">{{ t('soundFont.release') }}</span>
            <div class="sf-val-group">
              <button v-if="isChanged(cfg.releaseSec, defaults.releaseSec)" type="button" class="sf-item-reset" @click="soundfont.patchAudio({ releaseSec: defaults.releaseSec })">
                <i class="fa-solid fa-rotate-left" aria-hidden="true" />
              </button>
              <span class="sf-pill" :class="{ edited: isChanged(cfg.releaseSec, defaults.releaseSec) }">{{ cfg.releaseSec.toFixed(2) }}</span>
            </div>
          </div>
          <BaseSlider class="compact" :min="0.05" :max="2.5" :step="0.01" :model-value="cfg.releaseSec" @update:model-value="(v) => soundfont.patchAudio({ releaseSec: v })" />
        </div>

        <button type="button" class="sf-more-toggle" :aria-expanded="audioMoreOpen" @click="audioMoreOpen = !audioMoreOpen">
          <i class="fa-solid" :class="audioMoreOpen ? 'fa-chevron-down' : 'fa-chevron-right'" aria-hidden="true" />
          <span>{{ audioMoreOpen ? t('soundFont.fewerSettings') : t('soundFont.moreSettings') }}</span>
        </button>

        <div v-if="audioMoreOpen" class="sf-more-body">
          <div class="sf-slider-block">
            <div class="sf-row-between">
              <span class="sf-label">{{ t('soundFont.detune') }}</span>
              <div class="sf-val-group">
                <button v-if="cfg.detuneCents !== defaults.detuneCents" type="button" class="sf-item-reset" @click="soundfont.patchAudio({ detuneCents: defaults.detuneCents })">
                  <i class="fa-solid fa-rotate-left" aria-hidden="true" />
                </button>
                <span class="sf-pill" :class="{ edited: cfg.detuneCents !== defaults.detuneCents }">{{ cfg.detuneCents > 0 ? '+' + cfg.detuneCents : cfg.detuneCents }}</span>
              </div>
            </div>
            <BaseSlider class="compact" :min="-100" :max="100" :step="1" :model-value="cfg.detuneCents" @update:model-value="(v) => soundfont.patchAudio({ detuneCents: v })" />
          </div>

          <div class="sf-vel-block">
            <div class="sf-row-between">
              <span class="sf-label">{{ t('soundFont.velocityCurve') }}</span>
              <button v-if="isVelCurveChanged" type="button" class="sf-item-reset" @click="resetVelocityCurve">
                <i class="fa-solid fa-rotate-left" aria-hidden="true" />
              </button>
            </div>
            <div class="sf-graph-wrap">
              <svg
                ref="velSvgRef"
                :viewBox="`0 0 ${VEL_W} ${VEL_H}`"
                class="sf-graph-svg"
                @pointerdown="onVelPointerDown"
                @pointermove="onVelPointerMove"
                @pointerup="onVelPointerUp"
                @pointercancel="onVelPointerUp"
                @dblclick="resetVelocityCurve"
              >
                <line v-for="(bar, idx) in velHatchBars" :key="idx" :x1="bar.x" :y1="bar.yTop" :x2="bar.x" :y2="bar.yBot" class="sf-vel-hatch" stroke-width="1.2" />
                <path :d="velCurvePath" fill="none" class="sf-vel-curve" stroke-width="2" stroke-linecap="round" />
                <circle
                  v-for="(pt, idx) in cfg.velocityCurve"
                  :key="idx"
                  :cx="velToX(pt.x)"
                  :cy="velToY(pt.y)"
                  :r="draggingVelIdx === idx ? 6.2 : 5.2"
                  class="sf-node"
                  @contextmenu.stop="onVelPointContextMenu(idx, $event)"
                />
              </svg>
            </div>
          </div>

          <div class="sf-slider-block">
            <div class="sf-row-between">
              <span class="sf-label">{{ t('soundFont.velocityCompensation') }}</span>
              <div class="sf-val-group">
                <button v-if="isChanged(cfg.velocityCompensation, defaults.velocityCompensation)" type="button" class="sf-item-reset" @click="soundfont.patchAudio({ velocityCompensation: defaults.velocityCompensation })">
                  <i class="fa-solid fa-rotate-left" aria-hidden="true" />
                </button>
                <span class="sf-pill" :class="{ edited: isChanged(cfg.velocityCompensation, defaults.velocityCompensation) }">{{ cfg.velocityCompensation.toFixed(2) }}</span>
              </div>
            </div>
            <BaseSlider class="compact" :min="0" :max="1" :step="0.01" :model-value="cfg.velocityCompensation" @update:model-value="(v) => soundfont.patchAudio({ velocityCompensation: v })" />
          </div>
        </div>
      </template>
    </div>

    <!-- EQUALIZER SECTION -->
    <div class="sf-section">
      <div class="sf-row-between">
        <span class="sf-section-title">
          <i class="fa-solid fa-sliders sf-accent-icon" aria-hidden="true" />
          <span>{{ t('soundFont.equalizer') }}</span>
        </span>
        <BaseToggle :model-value="cfg.eqEnabled" @update:model-value="(v) => soundfont.patchAudio({ eqEnabled: v })" />
      </div>

      <template v-if="cfg.eqEnabled">
        <div class="sf-preset-grid">
          <button
            v-for="preset in (['natural', 'bright', 'warm'] as const)"
            :key="preset"
            type="button"
            class="sf-mode-btn"
            :class="{ active: cfg.eqPreset === preset }"
            @click="selectEqPreset(preset)"
          >
            {{ t(`soundFont.eqPresets.${preset}`) }}
          </button>
        </div>

        <div class="sf-graph-wrap">
          <svg
            ref="eqSvgRef"
            :viewBox="`0 0 ${EQ_W} ${EQ_H}`"
            class="sf-graph-svg eq"
            @pointerdown="onEqCanvasPointerDown"
            @pointermove="onEqCanvasPointerMove"
            @pointerup="onEqCanvasPointerUp"
            @pointercancel="onEqCanvasPointerUp"
          >
            <line v-for="f in eqGridFreqs" :key="f" :x1="freqToX(f)" y1="0" :x2="freqToX(f)" :y2="EQ_H" class="sf-eq-grid" stroke-width="1" />
            <line x1="0" :y1="dbToY(0)" :x2="EQ_W" :y2="dbToY(0)" class="sf-eq-zero" stroke-width="1" />
            <text x="4" y="11" class="sf-eq-lbl">+12</text>
            <text x="4" :y="EQ_H - 4" class="sf-eq-lbl">-12</text>
            <path :d="eqAreaPath" class="sf-eq-area" />
            <path :d="eqCurvePath" fill="none" class="sf-eq-curve" stroke-width="1.8" />
            <g v-for="(band, idx) in cfg.eqBands" :key="band.id">
              <circle
                :cx="freqToX(band.freq)"
                :cy="dbToY(band.type === 'lowpass' || band.type === 'highpass' ? 0 : band.gain)"
                :r="selectedBandId === band.id ? 6.5 : 5.2"
                class="sf-node"
                :class="{ selected: selectedBandId === band.id }"
                @wheel.stop="onBandWheel(band, $event)"
                @contextmenu.stop="onBandContextMenu(band, $event)"
              />
              <text
                :x="freqToX(band.freq)"
                :y="dbToY(band.type === 'lowpass' || band.type === 'highpass' ? 0 : band.gain) + 2.8"
                text-anchor="middle"
                class="sf-node-txt"
                pointer-events="none"
              >{{ idx + 1 }}</text>
            </g>
          </svg>
          <div class="sf-eq-axis">
            <span>100</span>
            <span>1k</span>
            <span>10k</span>
          </div>

          <div
            v-if="contextMenu && activeContextBand"
            class="sf-ctx-menu"
            :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }"
            @click.stop
          >
            <div class="sf-ctx-head">
              {{ formatFreq(activeContextBand.freq) }} Hz · {{ activeContextBand.gain.toFixed(1) }} dB · Q {{ activeContextBand.q.toFixed(1) }}
            </div>
            <button
              v-for="bt in EQ_BAND_TYPES"
              :key="bt"
              type="button"
              class="sf-ctx-item"
              :class="{ active: activeContextBand.type === bt }"
              @click="updateBand(activeContextBand.id, { type: bt }); contextMenu = null"
            >{{ bandTypeLabel(bt) }}</button>
            <button type="button" class="sf-ctx-item" @click="updateBand(activeContextBand.id, { gain: 0 }); contextMenu = null">
              {{ t('soundFont.resetZeroDb') }}
            </button>
            <button type="button" class="sf-ctx-item danger" @click="removeBand(activeContextBand.id)">
              {{ t('soundFont.deleteBand') }}
            </button>
          </div>
        </div>
        <p class="sf-hint">{{ t('soundFont.eqHint') }}</p>
      </template>
    </div>

    <!-- REVERB SECTION -->
    <div class="sf-section">
      <div class="sf-row-between">
        <span class="sf-section-title">
          <i class="fa-solid fa-wave-square sf-accent-icon" aria-hidden="true" />
          <span>{{ t('soundFont.reverb') }}</span>
        </span>
        <BaseToggle :model-value="cfg.reverbEnabled" @update:model-value="(v) => soundfont.patchAudio({ reverbEnabled: v })" />
      </div>

      <template v-if="cfg.reverbEnabled">
        <div class="sf-row-between">
          <span class="sf-label">{{ t('soundFont.roomType') }}</span>
          <select class="sf-select sf-select-sm" :value="cfg.reverbRoomType" @change="onRoomTypeChange">
            <option v-for="rt in REVERB_ROOM_TYPES" :key="rt" :value="rt">{{ t(`soundFont.rooms.${rt}`) }}</option>
          </select>
        </div>

        <div class="sf-slider-block">
          <div class="sf-row-between">
            <span class="sf-label">{{ t('soundFont.reverbAmount') }}</span>
            <div class="sf-val-group">
              <button v-if="isChanged(cfg.reverbAmount, defaults.reverbAmount)" type="button" class="sf-item-reset" @click="soundfont.patchAudio({ reverbAmount: defaults.reverbAmount })">
                <i class="fa-solid fa-rotate-left" aria-hidden="true" />
              </button>
              <span class="sf-pill" :class="{ edited: isChanged(cfg.reverbAmount, defaults.reverbAmount) }">{{ cfg.reverbAmount.toFixed(2) }}</span>
            </div>
          </div>
          <BaseSlider class="compact" :min="0" :max="1" :step="0.01" :model-value="cfg.reverbAmount" @update:model-value="(v) => soundfont.patchAudio({ reverbAmount: v })" />
        </div>

        <div class="sf-slider-block">
          <div class="sf-row-between">
            <span class="sf-label">{{ t('soundFont.listeningPosition') }}</span>
            <div class="sf-val-group">
              <button v-if="isChanged(cfg.listeningPosition, roomDefaults.listeningPosition, 0.5)" type="button" class="sf-item-reset" @click="soundfont.patchAudio({ listeningPosition: roomDefaults.listeningPosition })">
                <i class="fa-solid fa-rotate-left" aria-hidden="true" />
              </button>
              <span class="sf-pill" :class="{ edited: isChanged(cfg.listeningPosition, roomDefaults.listeningPosition, 0.5) }">{{ Math.round(cfg.listeningPosition) }}</span>
            </div>
          </div>
          <BaseSlider class="compact" :min="0" :max="100" :step="1" :model-value="cfg.listeningPosition" @update:model-value="(v) => soundfont.patchAudio({ listeningPosition: v })" />
        </div>

        <div class="sf-slider-block">
          <div class="sf-row-between">
            <span class="sf-label">{{ t('soundFont.reverbLength') }}</span>
            <div class="sf-val-group">
              <button v-if="isChanged(cfg.reverbLengthSec, roomDefaults.reverbLengthSec, 0.02)" type="button" class="sf-item-reset" @click="soundfont.patchAudio({ reverbLengthSec: roomDefaults.reverbLengthSec })">
                <i class="fa-solid fa-rotate-left" aria-hidden="true" />
              </button>
              <span class="sf-pill" :class="{ edited: isChanged(cfg.reverbLengthSec, roomDefaults.reverbLengthSec, 0.02) }">{{ cfg.reverbLengthSec.toFixed(2) }}</span>
            </div>
          </div>
          <BaseSlider class="compact" :min="0.3" :max="6" :step="0.05" :model-value="cfg.reverbLengthSec" @update:model-value="(v) => soundfont.patchAudio({ reverbLengthSec: v })" />
        </div>

        <button type="button" class="sf-more-toggle" :aria-expanded="reverbMoreOpen" @click="reverbMoreOpen = !reverbMoreOpen">
          <i class="fa-solid" :class="reverbMoreOpen ? 'fa-chevron-down' : 'fa-chevron-right'" aria-hidden="true" />
          <span>{{ reverbMoreOpen ? t('soundFont.fewerSettings') : t('soundFont.moreSettings') }}</span>
        </button>

        <div v-if="reverbMoreOpen" class="sf-more-body">
          <div class="sf-slider-block">
            <div class="sf-row-between">
              <span class="sf-label">{{ t('soundFont.roomSize') }}</span>
              <span class="sf-pill">{{ cfg.roomSize.toFixed(2) }}</span>
            </div>
            <BaseSlider class="compact" :min="0.1" :max="1" :step="0.01" :model-value="cfg.roomSize" @update:model-value="(v) => soundfont.patchAudio({ roomSize: v })" />
          </div>
          <div class="sf-slider-block">
            <div class="sf-row-between">
              <span class="sf-label">{{ t('soundFont.preDelay') }}</span>
              <span class="sf-pill">{{ Math.round(cfg.reverbPreDelayMs) }}</span>
            </div>
            <BaseSlider class="compact" :min="0" :max="120" :step="1" :model-value="cfg.reverbPreDelayMs" @update:model-value="(v) => soundfont.patchAudio({ reverbPreDelayMs: v })" />
          </div>
          <div class="sf-slider-block">
            <div class="sf-row-between">
              <span class="sf-label">{{ t('soundFont.bassDecay') }}</span>
              <span class="sf-pill">{{ cfg.bassDecay.toFixed(2) }}</span>
            </div>
            <BaseSlider class="compact" :min="0.5" :max="2.5" :step="0.01" :model-value="cfg.bassDecay" @update:model-value="(v) => soundfont.patchAudio({ bassDecay: v })" />
          </div>
          <div class="sf-slider-block">
            <div class="sf-row-between">
              <span class="sf-label">{{ t('soundFont.trebleDecay') }}</span>
              <span class="sf-pill">{{ cfg.trebleDecay.toFixed(2) }}</span>
            </div>
            <BaseSlider class="compact" :min="0" :max="1" :step="0.01" :model-value="cfg.trebleDecay" @update:model-value="(v) => soundfont.patchAudio({ trebleDecay: v })" />
          </div>
          <div class="sf-slider-block">
            <div class="sf-row-between">
              <span class="sf-label">{{ t('soundFont.lowCut') }}</span>
              <span class="sf-pill">{{ Math.round(cfg.reverbLowCutHz) }}</span>
            </div>
            <BaseSlider class="compact" :min="20" :max="1000" :step="5" :model-value="cfg.reverbLowCutHz" @update:model-value="(v) => soundfont.patchAudio({ reverbLowCutHz: v })" />
          </div>
          <div class="sf-slider-block">
            <div class="sf-row-between">
              <span class="sf-label">{{ t('soundFont.highCut') }}</span>
              <span class="sf-pill">{{ Math.round(cfg.reverbHighCutHz) }}</span>
            </div>
            <BaseSlider class="compact" :min="1000" :max="20000" :step="100" :model-value="cfg.reverbHighCutHz" @update:model-value="(v) => soundfont.patchAudio({ reverbHighCutHz: v })" />
          </div>
          <div class="sf-slider-block">
            <div class="sf-row-between">
              <span class="sf-label">{{ t('soundFont.spread') }}</span>
              <span class="sf-pill">{{ cfg.reverbSpread.toFixed(2) }}</span>
            </div>
            <BaseSlider class="compact" :min="0" :max="1" :step="0.01" :model-value="cfg.reverbSpread" @update:model-value="(v) => soundfont.patchAudio({ reverbSpread: v })" />
          </div>
          <div class="sf-slider-block">
            <div class="sf-row-between">
              <span class="sf-label">{{ t('soundFont.earlyReflections') }}</span>
              <span class="sf-pill">{{ cfg.earlyReflections.toFixed(2) }}</span>
            </div>
            <BaseSlider class="compact" :min="0" :max="1" :step="0.01" :model-value="cfg.earlyReflections" @update:model-value="(v) => soundfont.patchAudio({ earlyReflections: v })" />
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.sf-panel {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  color: var(--color-text-primary);
  font-size: 0.85rem;
}

.sf-card,
.sf-section {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding: 0.75rem;
  border-radius: 10px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-default);
}

.sf-panel.compact .sf-card,
.sf-panel.compact .sf-section {
  padding: 0.6rem;
}

.sf-status-row,
.sf-head-row,
.sf-row-between,
.sf-row-inline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.sf-row-inline {
  justify-content: flex-start;
}

.sf-status {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  min-width: 0;
  font-size: 0.8rem;
  font-weight: 500;
}

.sf-status.ready { color: #34d399; }
.sf-status.loading { color: #f59e0b; }
.sf-status.error { color: #f87171; }

.sf-status-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sf-dropzone {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  padding: 0.65rem 0.75rem;
  border-radius: 8px;
  border: 1px dashed var(--color-border-strong, var(--color-border-default));
  background: var(--color-bg-elevated);
  color: var(--color-text-primary);
  font-size: 0.8rem;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.sf-dropzone:hover,
.sf-dropzone.drag-over {
  border-color: var(--color-accent, #f59e0b);
  background: color-mix(in srgb, var(--color-accent, #f59e0b) 12%, var(--color-bg-elevated));
}

.sf-dropzone.disabled {
  opacity: 0.6;
  cursor: wait;
}

.sf-hidden-input {
  display: none;
}

.sf-select,
.sf-search {
  flex: 1;
  min-width: 0;
  padding: 0.42rem 0.6rem;
  border-radius: 6px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-elevated);
  color: var(--color-text-primary);
  font-size: 0.8rem;
}

.sf-select-sm {
  flex: 0 0 auto;
  min-width: 140px;
}

.sf-preset-box {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.sf-mode-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.4rem;
}

.sf-preset-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 0.35rem;
}

.sf-mode-btn {
  padding: 0.38rem 0.5rem;
  border-radius: 6px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-elevated);
  color: var(--color-text-secondary);
  font-size: 0.78rem;
  font-weight: 500;
  cursor: pointer;
}

.sf-mode-btn:hover {
  color: var(--color-text-primary);
}

.sf-mode-btn.active {
  border-color: var(--color-accent, #f59e0b);
  background: color-mix(in srgb, var(--color-accent, #f59e0b) 18%, var(--color-bg-elevated));
  color: var(--color-text-primary);
}

.sf-collapse-title,
.sf-section-title {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--color-text-primary);
  background: none;
  border: 0;
  padding: 0;
}

.sf-collapse-title {
  cursor: pointer;
}

.sf-accent-icon {
  color: var(--color-accent, #f59e0b);
}

.sf-chev {
  font-size: 0.72rem;
  color: var(--color-text-muted);
  transition: transform 0.16s ease;
}

.sf-chev.collapsed {
  transform: rotate(-90deg);
}

.sf-reset-btn,
.sf-item-reset {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.2rem 0.45rem;
  border-radius: 5px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-elevated);
  color: var(--color-text-secondary);
  font-size: 0.72rem;
  cursor: pointer;
}

.sf-item-reset {
  padding: 0.14rem 0.3rem;
}

.sf-gain-row {
  display: flex;
  align-items: center;
  gap: 0.65rem;
}

.sf-knob {
  flex: none;
  width: 44px;
  height: 44px;
  cursor: ns-resize;
  touch-action: none;
}

.sf-knob-face {
  fill: var(--color-bg-elevated);
  stroke: var(--color-border-default);
  stroke-width: 1.2;
}

.sf-knob-track { stroke: var(--color-border-default); }
.sf-knob-val { stroke: var(--color-accent, #f59e0b); }
.sf-knob-ptr { stroke: var(--color-text-primary); }

.sf-gain-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.28rem;
}

.sf-meter-track {
  width: 100%;
  height: 5px;
  border-radius: 99px;
  background: var(--color-border-default);
  overflow: hidden;
}

.sf-meter-fill {
  height: 100%;
  border-radius: 99px;
  background: linear-gradient(90deg, #34d399 0%, #fbbf24 74%, #f43f5e 100%);
  transition: width 0.05s linear;
}

.sf-peak-text {
  font-size: 0.72rem;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.sf-label {
  font-size: 0.8rem;
  color: var(--color-text-secondary);
}

.sf-val-group {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
}

.sf-pill {
  min-width: 44px;
  text-align: right;
  font-size: 0.74rem;
  font-variant-numeric: tabular-nums;
  padding: 0.14rem 0.42rem;
  border-radius: 5px;
  background: var(--color-bg-elevated);
  border: 1px solid var(--color-border-default);
  color: var(--color-text-primary);
}

.sf-pill.edited {
  border-color: var(--color-accent, #f59e0b);
}

.sf-slider-block {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.sf-slider-block.muted {
  opacity: 0.48;
}

.sf-more-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  align-self: flex-start;
  background: none;
  border: 0;
  padding: 0.15rem 0;
  font-size: 0.78rem;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.sf-more-toggle:hover {
  color: var(--color-text-primary);
}

.sf-more-body,
.sf-vel-block {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.sf-graph-wrap {
  position: relative;
  border-radius: 8px;
  background: var(--color-bg-elevated);
  border: 1px solid var(--color-border-default);
  padding: 4px 4px 2px;
}

.sf-graph-svg {
  display: block;
  width: 100%;
  height: auto;
  cursor: pointer;
  touch-action: none;
}

.sf-graph-svg.eq {
  cursor: crosshair;
}

.sf-eq-grid { stroke: var(--color-border-subtle, var(--color-border-default)); }
.sf-eq-zero { stroke: var(--color-border-default); }
.sf-eq-lbl { fill: var(--color-text-muted); font-size: 8.5px; font-family: monospace; }
.sf-eq-area { fill: color-mix(in srgb, var(--color-accent, #f59e0b) 20%, transparent); }
.sf-eq-curve { stroke: var(--color-accent, #f59e0b); }
.sf-vel-hatch { stroke: var(--color-border-default); }
.sf-vel-curve { stroke: var(--color-text-primary); }
.sf-node { fill: var(--color-text-primary); stroke: var(--color-bg-primary); stroke-width: 1.5; cursor: grab; }
.sf-node.selected { fill: var(--color-accent, #f59e0b); }
.sf-node-txt { fill: var(--color-bg-primary); font-size: 7.2px; font-weight: 700; }

.sf-eq-axis {
  display: flex;
  justify-content: space-between;
  padding: 2px 18px 2px 34px;
  font-size: 0.65rem;
  font-family: monospace;
  color: var(--color-text-muted);
}

.sf-ctx-menu {
  position: absolute;
  z-index: 20;
  width: 120px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px;
  border-radius: 8px;
  background: var(--color-bg-elevated);
  border: 1px solid var(--color-border-default);
  box-shadow: var(--shadow-lg);
}

.sf-ctx-head {
  font-size: 0.65rem;
  color: var(--color-text-muted);
  padding: 2px 4px 4px;
  border-bottom: 1px solid var(--color-border-default);
}

.sf-ctx-item {
  text-align: left;
  font-size: 0.72rem;
  padding: 3px 6px;
  border-radius: 4px;
  background: transparent;
  border: 0;
  color: var(--color-text-primary);
  cursor: pointer;
}

.sf-ctx-item:hover { background: var(--color-bg-subtle); }
.sf-ctx-item.active { color: var(--color-accent, #f59e0b); }
.sf-ctx-item.danger { color: #f87171; }

.sf-hint {
  margin: 0;
  font-size: 0.72rem;
  line-height: 1.35;
  color: var(--color-text-muted);
}
</style>
