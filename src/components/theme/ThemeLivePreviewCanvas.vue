<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import PlayStageBackground from '../player/PlayStageBackground.vue'
import { AmbientParticlesRenderer } from '../../modules/render/ambientParticlesRenderer'
import { drawRollHitLine, ROLL_HIT_LINE_HEIGHT } from '../../modules/render/hitLineRenderer'
import { paintFallingNoteDirect } from '../../modules/render/fallingNoteSprites'
import { shouldUseWebGLNoteStyle } from '../../modules/render/notefall/noteLookProfiles'
import { getSharedWebGLNoteRenderer, type WebGLNoteInstance } from '../../modules/render/webglNoteRenderer'
import { drawImpactParticlesStatelessWithSprites, type ImpactLayoutNote } from '../../modules/render/impactParticlesRenderer'
import { drawPatternOverlay } from '../../modules/render/surfacePatterns'
import { applyNoteLabelEffect } from '../../modules/render/pianoLabels'
import { resolveSheetColors } from '../../modules/theme/themeEngine'
import { getCachedThemeImage, unsubscribeThemeImage } from '../../modules/theme/themeImageCache'
import type { PianoGameThemeMod } from '../../modules/theme/themeTypes'

const props = defineProps<{
  theme: PianoGameThemeMod
}>()

const { t } = useI18n()
const canvasRef = ref<HTMLCanvasElement | null>(null)
const kbdCanvasRef = ref<HTMLCanvasElement | null>(null)
const ambient = new AmbientParticlesRenderer()
let rafId: number | null = null
let lastMs = 0
let noteOverlayKey = ''
let kbOverlayKey = ''
const imgTick = ref(0)
function bumpImgTick() {
  imgTick.value += 1
}

const resolvedSheet = computed(() => resolveSheetColors(props.theme.sheet))

const demoNotes = [
  { id: 'd1', lane: 0.14, width: 0.058, offsetMs: 0, durMs: 900, color: '#38bdf8', label: 'C4', black: false },
  { id: 'd2', lane: 0.25, width: 0.044, offsetMs: 420, durMs: 800, color: '#60a5fa', label: 'E4', black: true },
  { id: 'd3', lane: 0.36, width: 0.058, offsetMs: 840, durMs: 900, color: '#34d399', label: 'G4', black: false },
  { id: 'd4', lane: 0.52, width: 0.058, offsetMs: 1200, durMs: 900, color: '#4ade80', label: 'C5', black: false },
  { id: 'd5', lane: 0.64, width: 0.044, offsetMs: 1620, durMs: 850, color: '#f472b6', label: 'E5', black: true },
  { id: 'd6', lane: 0.78, width: 0.058, offsetMs: 2050, durMs: 900, color: '#fbbf24', label: 'G5', black: false },
]

const whiteKeyCount = 14
const blackKeyPositions = [0.68, 1.68, 3.68, 4.68, 5.68, 7.68, 8.68, 10.68, 11.68, 12.68]
const CYCLE_MS = 2800

function getResolvedOverlay(
  kind: 'note' | 'kb',
  src: PianoGameThemeMod['notes']['overlayImage'] | undefined,
): { img: HTMLImageElement | null; key: string } {
  void imgTick.value
  const prev = kind === 'note' ? noteOverlayKey : kbOverlayKey
  if (src && src.kind !== 'none' && src.opacity > 0) {
    const resolved = getCachedThemeImage(src, bumpImgTick)
    if (prev && prev !== resolved.key) unsubscribeThemeImage(prev, bumpImgTick)
    if (kind === 'note') noteOverlayKey = resolved.key
    else kbOverlayKey = resolved.key
    return { img: resolved.img, key: resolved.img ? resolved.key : '' }
  }
  if (prev) {
    unsubscribeThemeImage(prev, bumpImgTick)
    if (kind === 'note') noteOverlayKey = ''
    else kbOverlayKey = ''
  }
  return { img: null, key: '' }
}

function drawMiniKeyboard() {
  const canvas = kbdCanvasRef.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) return
  const rect = canvas.getBoundingClientRect()
  const w = Math.max(1, rect.width)
  const h = Math.max(1, rect.height)
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
  }

  const kb = props.theme.keyboard
  const ov = getResolvedOverlay('kb', kb.overlayImage)

  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)

  const kw = w / whiteKeyCount
  // White key base
  for (let i = 0; i < whiteKeyCount; i += 1) {
    const x = i * kw
    const grad = ctx.createLinearGradient(x, 0, x + kw, 0)
    grad.addColorStop(0, kb.whiteKeyBottomColor || '#d7d8d2')
    grad.addColorStop(0.14, kb.whiteKeyTopColor || '#f7f7f3')
    grad.addColorStop(0.86, kb.whiteKeyTopColor || '#f7f7f3')
    grad.addColorStop(1, kb.whiteKeyBottomColor || '#d7d8d2')
    ctx.fillStyle = grad
    ctx.fillRect(x, 0, kw, h)
  }

  // Pattern / image overlay across white keys
  if (kb.pattern !== 'none' && kb.patternOpacity > 0) {
    drawPatternOverlay(ctx, kb.pattern, kb.patternColor || '#64748b', kb.patternOpacity, 0, 0, w, h)
  }
  if (ov.img && kb.overlayImage.opacity > 0) {
    const ir = ov.img.naturalWidth / Math.max(1, ov.img.naturalHeight)
    const br = w / Math.max(1, h)
    let dw = w
    let dh = h
    let dx = 0
    let dy = 0
    if (ir > br) {
      dw = h * ir
      dx = (w - dw) / 2
    } else {
      dh = w / ir
      dy = (h - dh) / 2
    }
    ctx.save()
    ctx.globalAlpha = Math.max(0, Math.min(1, kb.overlayImage.opacity))
    ctx.drawImage(ov.img, dx, dy, dw, dh)
    ctx.restore()
  }

  // White key dividers & sample labels
  ctx.strokeStyle = kb.whiteKeyBorderColor || '#000000'
  ctx.lineWidth = 1
  for (let i = 0; i < whiteKeyCount; i += 1) {
    const x = i * kw
    ctx.strokeRect(x + 0.5, 0.5, kw - 1, h - 1)
  }

  // Black keys
  const bw = kw * 0.62
  const bh = h * 0.62
  for (const pos of blackKeyPositions) {
    const bx = pos * kw
    const grad = ctx.createLinearGradient(bx, 0, bx, bh)
    const topCol = kb.useCustomBlackKeyColors ? (kb.blackKeyTopColor || '#303030') : '#323232'
    const botCol = kb.useCustomBlackKeyColors ? (kb.blackKeyBottomColor || '#050505') : '#060606'
    grad.addColorStop(0, topCol)
    grad.addColorStop(1, botCol)
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.roundRect(bx, 0, bw, bh, [0, 0, 2, 2])
    ctx.fill()
    if (kb.useCustomBlackKeyColors) {
      ctx.strokeStyle = 'rgba(255,255,255,0.22)'
      ctx.lineWidth = 0.8
      ctx.stroke()
    }
  }
  if (kb.opacity < 1) {
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalCompositeOperation = 'destination-in'
    ctx.globalAlpha = kb.opacity
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.restore()
  }
  ctx.fillStyle = kb.whiteLabelColor || '#111111'
  ctx.font = '700 8px sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText('C4', kw / 2, h - 6)
  ctx.fillText('C5', 7.5 * kw, h - 6)
  ctx.restore()
}

function drawPreview(nowMs: number) {
  rafId = requestAnimationFrame(drawPreview)
  drawMiniKeyboard()

  const canvas = canvasRef.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) return

  const rect = canvas.getBoundingClientRect()
  const w = Math.max(1, rect.width)
  const h = Math.max(1, rect.height)
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
  }

  const dtMs = lastMs > 0 ? Math.min(50, nowMs - lastMs) : 16
  lastMs = nowMs
  const stage = props.theme.stage
  const noteTheme = props.theme.notes
  const noteOv = getResolvedOverlay('note', noteTheme.overlayImage)
  const cyclePos = nowMs % CYCLE_MS

  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)

  // Grid
  ctx.lineWidth = 1
  for (let i = 1; i < 14; i += 1) {
    const x = (i / 14) * w
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, h)
    ctx.strokeStyle = i === 7 ? (stage.gridOctaveColor || 'rgba(255,255,255,0.18)') : (stage.gridNoteColor || 'rgba(255,255,255,0.06)')
    ctx.stroke()
  }
  ctx.strokeStyle = stage.gridMeasureColor || 'rgba(255,255,255,0.12)'
  for (let row = 1; row <= 2; row += 1) {
    const y = (row / 3) * h
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.lineTo(w, y)
    ctx.stroke()
  }

  ambient.stepAndDraw(ctx, stage.ambientParticles, w, h, dtMs, false)

  const impactNotes: ImpactLayoutNote[] = []
  const nowUs = cyclePos * 1000
  const windowMs = 2200
  const webglNotes: WebGLNoteInstance[] = []
  const labelDraws: Array<{ label: string; x: number; nw: number; bottomY: number }> = []
  const fallbackDraws: Array<{ color: string; black: boolean; x: number; topY: number; nw: number; nh: number }> = []

  for (const n of demoNotes) {
    const startMs = n.offsetMs
    const endMs = startMs + n.durMs
    const x = n.lane * w
    const nw = n.width * w

    for (const shift of [-CYCLE_MS, 0, CYCLE_MS]) {
      const s = startMs + shift
      const e = endMs + shift
      const bottomY = h - ROLL_HIT_LINE_HEIGHT - ((s - cyclePos) / windowMs) * h
      const topY = h - ROLL_HIT_LINE_HEIGHT - ((e - cyclePos) / windowMs) * h
      if (bottomY < -20 || topY > h + 20) continue
      const nh = Math.max(10, bottomY - topY)
      const uncroppedTopY = bottomY - nh

      webglNotes.push({
        id: `${n.id}:${shift}`,
        x,
        rawTopY: uncroppedTopY,
        width: nw,
        rawHeight: nh,
        color: n.color,
        blackKey: n.black,
      })
      fallbackDraws.push({ color: n.color, black: n.black, x, topY: uncroppedTopY, nw, nh })

      if (bottomY > 18 && bottomY < h - 8) {
        labelDraws.push({ label: n.label, x, nw, bottomY })
      }

      if (cyclePos >= s && cyclePos <= e + 900) {
        impactNotes.push({
          id: `${n.id}:${shift}`,
          noteId: 60,
          trackId: 0,
          x,
          width: nw,
          start: s * 1000,
          end: e * 1000,
        })
      }
    }
  }

  const webgl = shouldUseWebGLNoteStyle(noteTheme?.style)
    ? getSharedWebGLNoteRenderer()
    : null
  let renderedWithWebGL = false
  if (webgl && webglNotes.length > 0) {
    renderedWithWebGL = webgl.renderNotesToContext(ctx, {
      logicalWidth: w,
      logicalHeight: h,
      pixelRatio: dpr,
      unitPx: w / whiteKeyCount,
      scrollPx: (cyclePos / windowMs) * h,
      clipMinYCss: 0,
      clipMaxYCss: Math.max(0, h - ROLL_HIT_LINE_HEIGHT),
      notes: webglNotes,
      theme: noteTheme,
      glowColor: stage.noteGlowColor,
      overlayImage: noteOv.img,
      overlayImageKey: noteOv.key,
      reduceAnimations: false,
    })
  }
  if (!renderedWithWebGL) {
    for (const d of fallbackDraws) {
      paintFallingNoteDirect(
        ctx,
        {
          color: d.color,
          blackKey: d.black,
          theme: noteTheme,
          glowColor: stage.noteGlowColor,
          overlayImage: noteOv.img,
          overlayImageKey: noteOv.key,
        },
        d.x,
        d.topY,
        d.nw,
        d.nh,
      )
    }
  }

  for (const lbl of labelDraws) {
    ctx.save()
    ctx.font = `600 10px ${stage.noteLabelFontFamily || 'sans-serif'}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    ctx.lineWidth = 2.5
    ctx.strokeStyle = stage.noteLabelStroke || 'rgba(0,0,0,0.82)'
    ctx.fillStyle = stage.noteLabelColor || '#ffffff'
    applyNoteLabelEffect(ctx, stage)
    ctx.strokeText(lbl.label, lbl.x + lbl.nw / 2, lbl.bottomY - 3)
    ctx.fillText(lbl.label, lbl.x + lbl.nw / 2, lbl.bottomY - 3)
    ctx.restore()
  }

  drawRollHitLine(ctx, w, h, false, {
    active: stage.hitLineActiveColor,
    stopped: stage.hitLineStoppedColor,
  })
  drawImpactParticlesStatelessWithSprites(ctx, impactNotes, nowUs, h, 0, false, stage.impactColors)

  ctx.restore()
}

onMounted(() => {
  lastMs = performance.now()
  rafId = requestAnimationFrame(drawPreview)
})

onBeforeUnmount(() => {
  if (rafId !== null) cancelAnimationFrame(rafId)
  rafId = null
  if (noteOverlayKey) unsubscribeThemeImage(noteOverlayKey, bumpImgTick)
  if (kbOverlayKey) unsubscribeThemeImage(kbOverlayKey, bumpImgTick)
})
</script>

<template>
  <div class="theme-live-preview">
    <div class="preview-chrome">
      <PlayStageBackground class="preview-wallpaper" :wallpaper="theme.wallpaper" :roll-background="theme.stage.rollBackground" />
      <div class="preview-bar">
        <span class="preview-bar-dot" />
        <span class="preview-bar-title">{{ theme.name }}</span>
        <span class="preview-bar-btn">{{ t('themeStudio.previewLive') }}</span>
      </div>

      <!-- Mini Sheet Music Preview -->
      <div
        class="preview-sheet"
        aria-hidden="true"
      >
        <svg viewBox="0 0 360 54" preserveAspectRatio="none" class="preview-sheet-svg">
          <rect width="360" height="54" :fill="resolvedSheet.backgroundColor" :opacity="resolvedSheet.backgroundOpacity" />
          <!-- Measure highlight -->
          <rect x="135" y="2" width="110" height="50" :fill="resolvedSheet.measureHighlightColor" />
          <line x1="135" y1="2" x2="135" y2="52" :stroke="resolvedSheet.activeNoteColor" stroke-width="1" stroke-opacity="0.45" />
          <line x1="245" y1="2" x2="245" y2="52" :stroke="resolvedSheet.activeNoteColor" stroke-width="1" stroke-opacity="0.45" />
          <!-- 5 staff lines -->
          <g :stroke="resolvedSheet.inkColor" stroke-width="0.9" stroke-opacity="0.78">
            <line x1="8" y1="12" x2="352" y2="12" />
            <line x1="8" y1="19" x2="352" y2="19" />
            <line x1="8" y1="26" x2="352" y2="26" />
            <line x1="8" y1="33" x2="352" y2="33" />
            <line x1="8" y1="40" x2="352" y2="40" />
            <line x1="48" y1="12" x2="48" y2="40" stroke-width="1.2" />
            <line x1="135" y1="12" x2="135" y2="40" stroke-width="1.2" />
            <line x1="245" y1="12" x2="245" y2="40" stroke-width="1.2" />
            <line x1="350" y1="12" x2="350" y2="40" stroke-width="1.8" />
          </g>
          <!-- Stylized clef & notes -->
          <text x="18" y="36" :fill="resolvedSheet.inkColor" font-size="34" font-family="serif">𝄞</text>
          <g :fill="resolvedSheet.inkColor" :stroke="resolvedSheet.inkColor" stroke-width="1.2">
            <ellipse cx="70" cy="33" rx="4.2" ry="3.1" transform="rotate(-18 70 33)" />
            <line x1="73.5" y1="32" x2="73.5" y2="13" />
            <ellipse cx="98" cy="26" rx="4.2" ry="3.1" transform="rotate(-18 98 26)" />
            <line x1="101.5" y1="25" x2="101.5" y2="7" />
            <ellipse cx="272" cy="29.5" rx="4.2" ry="3.1" transform="rotate(-18 272 29.5)" />
            <line x1="275.5" y1="28.5" x2="275.5" y2="10" />
            <ellipse cx="305" cy="22.5" rx="4.2" ry="3.1" transform="rotate(-18 305 22.5)" />
            <line x1="308.5" y1="21.5" x2="308.5" y2="6" />
          </g>
          <!-- Active playing notes -->
          <g :fill="resolvedSheet.activeNoteColor" :stroke="resolvedSheet.activeNoteColor" stroke-width="1.25">
            <ellipse cx="164" cy="26" rx="4.4" ry="3.2" transform="rotate(-18 164 26)" />
            <line x1="167.8" y1="25" x2="167.8" y2="8" />
            <ellipse cx="204" cy="19" rx="4.4" ry="3.2" transform="rotate(-18 204 19)" />
            <line x1="207.8" y1="18" x2="207.8" y2="4" />
            <line x1="167.8" y1="8" x2="207.8" y2="4" stroke-width="2.4" />
          </g>
        </svg>
      </div>

      <div class="preview-stage">
        <canvas ref="canvasRef" class="preview-canvas" />
      </div>

      <div class="preview-keyboard" aria-hidden="true">
        <canvas ref="kbdCanvasRef" class="preview-kbd-canvas" />
      </div>

      <div class="preview-ui-sample">
        <span class="sample-card">{{ t('settings.labels') }}</span>
        <span class="sample-primary">{{ t('home.playSong') }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.theme-live-preview {
  width: 100%;
}

.preview-chrome {
  position: relative;
  isolation: isolate;
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid var(--color-border-default);
  background: transparent;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.28);
}

.preview-chrome > .preview-wallpaper {
  position: absolute;
  inset: 0;
  z-index: -1;
}

.preview-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: var(--color-bg-header);
  color: var(--color-text-primary);
  border-bottom: 1px solid var(--color-border-default);
  font-size: 0.8rem;
  font-weight: 600;
}

.preview-bar-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--color-accent-amber);
}

.preview-bar-title {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preview-bar-btn {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 0.68rem;
  background: var(--color-btn-secondary-bg);
  color: var(--color-text-primary);
}

.preview-sheet {
  width: 100%;
  height: 54px;
  border-bottom: 1px solid rgba(0, 0, 0, 0.2);
}

.preview-sheet-svg {
  display: block;
  width: 100%;
  height: 100%;
}

.preview-stage {
  position: relative;
  width: 100%;
  height: 196px;
  overflow: hidden;
}

.preview-canvas {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
  display: block;
}

.preview-keyboard {
  position: relative;
  height: 56px;
  background: transparent;
  border-top: 1px solid #000;
}

.preview-kbd-canvas {
  width: 100%;
  height: 100%;
  display: block;
}

.preview-ui-sample {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  background: var(--color-bg-primary);
  border-top: 1px solid var(--color-border-default);
}

.sample-card {
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 0.74rem;
  background: var(--color-bg-card);
  color: var(--color-text-secondary);
  border: 1px solid var(--color-border-default);
}

.sample-primary {
  padding: 5px 12px;
  border-radius: 6px;
  font-size: 0.74rem;
  font-weight: 600;
  background: var(--color-btn-primary-bg);
  color: var(--color-btn-primary-text, #ffffff);
}
</style>
