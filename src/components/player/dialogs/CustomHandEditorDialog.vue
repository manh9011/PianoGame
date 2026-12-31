<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlayerStore } from '../../../stores/playerStore'
import { CUSTOM_NOTE_ROLE_COLORS, type NoteCustomRole } from '../../../modules/game/trackProperties'
import { splitHandsByC4, splitHandsSmart } from '../../../modules/game/customHandSplit'
import { createPianoKeys, WHITE_KEY_COUNT } from '../../../modules/render/pianoGeometry'
import { getKeyboardViewport } from '../../../modules/render/keyboardRange'
import { layoutNotes, normalizeWheelDeltaY, type LaidOutNote } from '../../../modules/render/pianoRollLayout'
import { notePitchClass } from '../../../modules/render/pianoLabels'
import { drawRollHitLine } from '../../../modules/render/hitLineRenderer'
import BaseDialog from '../../ui/BaseDialog.vue'
import BaseButton from '../../ui/BaseButton.vue'
import type { SessionNote } from '../../../modules/game/playSession'

type EditorTool = NoteCustomRole | 'reset'

const props = defineProps<{
  show: boolean
  trackId: number | null
}>()

const emit = defineEmits<{
  close: []
}>()

const { t } = useI18n()
const player = usePlayerStore()

const KEYBOARD_HEIGHT = 48
const TIMELINE_WIDTH = 28
const C4_MIDI = 60

const canvasRef = ref<HTMLCanvasElement | null>(null)
const timelineRef = ref<HTMLCanvasElement | null>(null)
const activeTool = ref<EditorTool>('left')
const viewUs = ref(0)
const zoomPercent = ref(100)
const showAutoSplitMenu = ref(false)
const autoSplitting = ref(false)
const workingOverrides = ref<Record<string, NoteCustomRole>>({})
const hoveredNoteId = ref<string | null>(null)
const isBrushMode = ref(false)
const brushPos = ref<{ x: number; y: number } | null>(null)

const pianoKeys = createPianoKeys()
const verticalGridLines = [
  { x: 0, octave: true },
  ...pianoKeys
    .filter(key => !key.black && (notePitchClass(key.noteId) === 0 || notePitchClass(key.noteId) === 5))
    .map(key => ({ x: key.x, octave: notePitchClass(key.noteId) === 0 })),
].filter((line, index, lines) => line.x >= 0 && line.x <= WHITE_KEY_COUNT && lines.findIndex(item => item.x === line.x) === index)

let resizeObserver: ResizeObserver | null = null
let rafId: number | null = null
let logicalWidth = 0
let logicalHeight = 0
let pixelRatio = 1
let lastLaidOutTargetNotes: Array<{ note: SessionNote; rect: LaidOutNote }> = []
let isScrollingDrag = false
let scrollDragStartY = 0
let scrollDragStartUs = 0
let mouseDownX = 0
let mouseDownY = 0
let mouseDragged = false
let isBrushing = false
let lastBrushX = 0
let lastBrushY = 0
let brushedThisStroke = new Set<string>()
let isTimelineDragging = false

const targetTrack = computed(() => {
  if (props.trackId === null || !player.session) return null
  return player.session.tracks.find(item => item.trackId === props.trackId) ?? null
})

const trackNotes = computed<SessionNote[]>(() => {
  if (props.trackId === null || !player.session) return []
  return player.session.notes.filter(note => note.trackId === props.trackId)
})

const durationUs = computed(() => {
  const sessionDuration = player.session?.loopState.durationUs ?? 0
  if (sessionDuration > 0) return sessionDuration
  let maxEnd = 0
  for (const n of player.session?.notes ?? []) {
    if (n.end > maxEnd) maxEnd = n.end
  }
  return maxEnd
})

const windowUs = computed(() => (3.25 / (zoomPercent.value / 100)) * 1_000_000)

function defaultRoleForNote(note: SessionNote): NoteCustomRole {
  const base = note.defaultHand ?? note.hand
  if (base === 'left' || base === 'right') return base
  return note.noteId < C4_MIDI ? 'left' : 'right'
}

function effectiveRoleForNote(note: SessionNote): NoteCustomRole {
  const override = workingOverrides.value[note.id]
  if (override === 'left' || override === 'right' || override === 'background') return override
  return defaultRoleForNote(note)
}

const roleCounts = computed(() => {
  let left = 0
  let right = 0
  let background = 0
  for (const note of trackNotes.value) {
    const role = effectiveRoleForNote(note)
    if (role === 'left') left += 1
    else if (role === 'right') right += 1
    else background += 1
  }
  return { left, right, background }
})

const isPreviewing = computed(() => props.trackId !== null && player.trackPreviewTrackId === props.trackId && player.trackPreviewRunning)

const toolColor = computed(() => {
  if (activeTool.value === 'left') return CUSTOM_NOTE_ROLE_COLORS.left
  if (activeTool.value === 'right') return CUSTOM_NOTE_ROLE_COLORS.right
  if (activeTool.value === 'background') return CUSTOM_NOTE_ROLE_COLORS.background
  return '#f59e0b'
})

function clampViewUs(next: number): number {
  const max = Math.max(0, durationUs.value)
  return Math.max(0, Math.min(max, next))
}

function initFromSession() {
  showAutoSplitMenu.value = false
  hoveredNoteId.value = null
  const track = targetTrack.value
  const map: Record<string, NoteCustomRole> = {}
  if (track?.customNoteHands) {
    for (const [noteId, role] of Object.entries(track.customNoteHands)) {
      if (role === 'left' || role === 'right' || role === 'background') map[noteId] = role
    }
  } else if (track && (track.role === 'left' || track.role === 'right')) {
    for (const note of trackNotes.value) {
      map[note.id] = track.role
    }
  }
  workingOverrides.value = map
  const notes = trackNotes.value
  viewUs.value = notes.length ? clampViewUs(Math.min(...notes.map(n => n.start))) : 0
}

function applyToolToNote(note: SessionNote) {
  const next = { ...workingOverrides.value }
  if (activeTool.value === 'reset') {
    if (!(note.id in next)) return
    delete next[note.id]
  } else {
    if (next[note.id] === activeTool.value) return
    next[note.id] = activeTool.value
  }
  workingOverrides.value = next
}

function applyToolToNotesBatch(notes: SessionNote[]) {
  if (!notes.length) return
  let changed = false
  const next = { ...workingOverrides.value }
  for (const note of notes) {
    if (activeTool.value === 'reset') {
      if (note.id in next) {
        delete next[note.id]
        changed = true
      }
    } else if (next[note.id] !== activeTool.value) {
      next[note.id] = activeTool.value
      changed = true
    }
  }
  if (changed) workingOverrides.value = next
}

function resetAllOverrides() {
  workingOverrides.value = {}
}

async function runAutoSplit(kind: 'c4' | 'smart') {
  showAutoSplitMenu.value = false
  const notes = trackNotes.value
  if (!notes.length) return
  autoSplitting.value = true
  try {
    await nextTick()
    const input = notes.map(n => ({
      id: n.id,
      noteId: n.noteId,
      start: n.start,
      end: n.end,
      velocity: n.velocity,
    }))
    const controlChanges = player.session?.controlChanges ?? []
    const options = { handSize: 'M' as const }
    const result = kind === 'c4'
      ? splitHandsByC4(input, controlChanges, options)
      : splitHandsSmart(input, controlChanges, options)
    workingOverrides.value = { ...result.assignments }
  } finally {
    autoSplitting.value = false
  }
}

function togglePreview() {
  if (props.trackId === null) return
  void player.toggleTrackPreview(props.trackId)
}

function changeZoom(delta: number) {
  zoomPercent.value = Math.max(50, Math.min(200, zoomPercent.value + delta))
}

function cancel() {
  player.stopTrackPreview()
  emit('close')
}

function applyAndClose() {
  player.stopTrackPreview()
  if (props.trackId !== null) {
    player.setTrackCustomHands(props.trackId, { ...workingOverrides.value })
  }
  emit('close')
}

function noteTop(r: LaidOutNote): number {
  return r.y - r.height
}

function pointInRect(x: number, y: number, r: LaidOutNote): boolean {
  const top = noteTop(r)
  return x >= r.x && x <= r.x + r.width && y >= top && y <= r.y
}

function segmentsIntersect(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
): boolean {
  const cross = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px)
  const d1 = cross(ax, ay, bx, by, cx, cy)
  const d2 = cross(ax, ay, bx, by, dx, dy)
  const d3 = cross(cx, cy, dx, dy, ax, ay)
  const d4 = cross(cx, cy, dx, dy, bx, by)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true
  const onSeg = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    Math.min(px, rx) <= qx && qx <= Math.max(px, rx) && Math.min(py, ry) <= qy && qy <= Math.max(py, ry)
  if (d1 === 0 && onSeg(ax, ay, cx, cy, bx, by)) return true
  if (d2 === 0 && onSeg(ax, ay, dx, dy, bx, by)) return true
  if (d3 === 0 && onSeg(cx, cy, ax, ay, dx, dy)) return true
  if (d4 === 0 && onSeg(cx, cy, bx, by, dx, dy)) return true
  return false
}

function segmentIntersectsRect(x1: number, y1: number, x2: number, y2: number, r: LaidOutNote): boolean {
  if (pointInRect(x1, y1, r) || pointInRect(x2, y2, r)) return true
  const left = r.x
  const right = r.x + r.width
  const top = noteTop(r)
  const bottom = r.y
  return (
    segmentsIntersect(x1, y1, x2, y2, left, top, right, top)
    || segmentsIntersect(x1, y1, x2, y2, right, top, right, bottom)
    || segmentsIntersect(x1, y1, x2, y2, right, bottom, left, bottom)
    || segmentsIntersect(x1, y1, x2, y2, left, bottom, left, top)
  )
}

function hitTestNote(x: number, y: number): SessionNote | null {
  for (let i = lastLaidOutTargetNotes.length - 1; i >= 0; i -= 1) {
    const entry = lastLaidOutTargetNotes[i]
    if (pointInRect(x, y, entry.rect)) return entry.note
  }
  return null
}

function canvasCoords(event: MouseEvent): { x: number; y: number } {
  const canvas = canvasRef.value
  if (!canvas) return { x: 0, y: 0 }
  const rect = canvas.getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}

function handleCanvasMouseDown(event: MouseEvent) {
  if (event.button !== 0) return
  showAutoSplitMenu.value = false
  const { x, y } = canvasCoords(event)
  const rollHeight = Math.max(1, logicalHeight - KEYBOARD_HEIGHT)
  if (y > rollHeight) return

  mouseDownX = x
  mouseDownY = y
  mouseDragged = false

  if (event.ctrlKey || event.metaKey) {
    event.preventDefault()
    isBrushing = true
    lastBrushX = x
    lastBrushY = y
    brushedThisStroke = new Set()
    const touched: SessionNote[] = []
    for (let i = lastLaidOutTargetNotes.length - 1; i >= 0; i -= 1) {
      const entry = lastLaidOutTargetNotes[i]
      if (pointInRect(x, y, entry.rect) && !brushedThisStroke.has(entry.note.id)) {
        brushedThisStroke.add(entry.note.id)
        touched.push(entry.note)
      }
    }
    applyToolToNotesBatch(touched)
    window.addEventListener('mousemove', handleWindowMouseMove)
    window.addEventListener('mouseup', handleWindowMouseUp)
    return
  }

  isScrollingDrag = true
  scrollDragStartY = y
  scrollDragStartUs = viewUs.value
  window.addEventListener('mousemove', handleWindowMouseMove)
  window.addEventListener('mouseup', handleWindowMouseUp)
}

function handleWindowMouseMove(event: MouseEvent) {
  const { x, y } = canvasCoords(event)
  brushPos.value = { x, y }
  isBrushMode.value = event.ctrlKey || event.metaKey || isBrushing

  if (isBrushing) {
    event.preventDefault()
    const touched: SessionNote[] = []
    for (const entry of lastLaidOutTargetNotes) {
      if (brushedThisStroke.has(entry.note.id)) continue
      if (segmentIntersectsRect(lastBrushX, lastBrushY, x, y, entry.rect)) {
        brushedThisStroke.add(entry.note.id)
        touched.push(entry.note)
      }
    }
    lastBrushX = x
    lastBrushY = y
    if (touched.length) applyToolToNotesBatch(touched)
    return
  }

  if (isScrollingDrag) {
    if (!mouseDragged && Math.hypot(x - mouseDownX, y - mouseDownY) > 4) {
      mouseDragged = true
    }
    if (!mouseDragged) return
    event.preventDefault()
    const rollHeight = Math.max(1, logicalHeight - KEYBOARD_HEIGHT)
    const usPerPixel = windowUs.value / rollHeight
    const deltaY = y - scrollDragStartY
    viewUs.value = clampViewUs(scrollDragStartUs + deltaY * usPerPixel)
  }
}

function handleWindowMouseUp(event: MouseEvent) {
  const wasBrushing = isBrushing
  const wasScrolling = isScrollingDrag
  const dragged = mouseDragged
  isBrushing = false
  isScrollingDrag = false
  brushedThisStroke.clear()
  window.removeEventListener('mousemove', handleWindowMouseMove)
  window.removeEventListener('mouseup', handleWindowMouseUp)

  if (!wasBrushing && wasScrolling && !dragged) {
    const { x, y } = canvasCoords(event)
    const note = hitTestNote(x, y)
    if (note) applyToolToNote(note)
  }
}

function handleCanvasMouseMove(event: MouseEvent) {
  const { x, y } = canvasCoords(event)
  brushPos.value = { x, y }
  isBrushMode.value = event.ctrlKey || event.metaKey || isBrushing
  const rollHeight = Math.max(1, logicalHeight - KEYBOARD_HEIGHT)
  if (y <= rollHeight) {
    const hit = hitTestNote(x, y)
    hoveredNoteId.value = hit?.id ?? null
  } else {
    hoveredNoteId.value = null
  }
}

function handleCanvasMouseLeave() {
  hoveredNoteId.value = null
  if (!isBrushing) {
    brushPos.value = null
    isBrushMode.value = false
  }
}

function handleWheel(event: WheelEvent) {
  event.preventDefault()
  const rollHeight = Math.max(1, logicalHeight - KEYBOARD_HEIGHT)
  const deltaY = normalizeWheelDeltaY(event.deltaY, event.deltaMode, rollHeight)
  const usPerPixel = windowUs.value / rollHeight
  // Scrolling down moves backward or forward? Match PianoRoll feel: wheel up advances time into future notes.
  viewUs.value = clampViewUs(viewUs.value - deltaY * usPerPixel * 0.9)
}

function handleTimelinePointer(clientY: number) {
  const el = timelineRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const ratio = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)))
  viewUs.value = clampViewUs(ratio * durationUs.value)
}

function handleTimelineMouseDown(event: MouseEvent) {
  event.preventDefault()
  isTimelineDragging = true
  handleTimelinePointer(event.clientY)
  window.addEventListener('mousemove', handleTimelineMove)
  window.addEventListener('mouseup', handleTimelineUp)
}

function handleTimelineMove(event: MouseEvent) {
  if (!isTimelineDragging) return
  handleTimelinePointer(event.clientY)
}

function handleTimelineUp() {
  isTimelineDragging = false
  window.removeEventListener('mousemove', handleTimelineMove)
  window.removeEventListener('mouseup', handleTimelineUp)
}

function handleKeyChange(event: KeyboardEvent) {
  isBrushMode.value = event.ctrlKey || event.metaKey || isBrushing
}

function resizeCanvases() {
  const canvas = canvasRef.value
  if (!canvas) return
  const rect = canvas.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  pixelRatio = window.devicePixelRatio || 1
  logicalWidth = rect.width
  logicalHeight = rect.height
  const w = Math.max(1, Math.round(rect.width * pixelRatio))
  const h = Math.max(1, Math.round(rect.height * pixelRatio))
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h

  const tl = timelineRef.value
  if (tl) {
    const tlRect = tl.getBoundingClientRect()
    const tw = Math.max(1, Math.round(Math.max(TIMELINE_WIDTH, tlRect.width) * pixelRatio))
    const th = Math.max(1, Math.round(Math.max(1, tlRect.height) * pixelRatio))
    if (tl.width !== tw) tl.width = tw
    if (tl.height !== th) tl.height = th
  }
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + w - radius, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius)
  ctx.lineTo(x + w, y + h - radius)
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h)
  ctx.lineTo(x + radius, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius)
  ctx.lineTo(x, y + radius)
  ctx.quadraticCurveTo(x, y, x + radius, y)
  ctx.closePath()
}

function drawTimeline() {
  const tl = timelineRef.value
  const session = player.session
  if (!tl || !session) return
  const ctx = tl.getContext('2d')
  if (!ctx) return
  const w = tl.width / pixelRatio
  const h = tl.height / pixelRatio
  ctx.save()
  ctx.scale(pixelRatio, pixelRatio)
  ctx.fillStyle = '#181c23'
  ctx.fillRect(0, 0, w, h)

  const dur = Math.max(1, durationUs.value)
  for (const note of trackNotes.value) {
    const role = effectiveRoleForNote(note)
    const yEnd = h - (Math.min(dur, note.end) / dur) * h
    const yStart = h - (Math.max(0, note.start) / dur) * h
    const xFrac = (note.noteId - 21) / 87
    ctx.fillStyle = CUSTOM_NOTE_ROLE_COLORS[role]
    ctx.globalAlpha = 0.72
    ctx.fillRect(2 + xFrac * Math.max(1, w - 6), yEnd, 2, Math.max(1.5, yStart - yEnd))
  }
  ctx.globalAlpha = 1

  const win = windowUs.value
  const bottomY = h - (viewUs.value / dur) * h
  const topY = h - (Math.min(dur, viewUs.value + win) / dur) * h
  const thumbH = Math.max(14, bottomY - topY)
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)'
  ctx.strokeStyle = 'rgba(125, 211, 252, 0.85)'
  ctx.lineWidth = 1.5
  ctx.fillRect(1, Math.min(h - thumbH, Math.max(0, topY)), w - 2, thumbH)
  ctx.strokeRect(1, Math.min(h - thumbH, Math.max(0, topY)), w - 2, thumbH)
  ctx.restore()
}

function drawFrame() {
  const canvas = canvasRef.value
  const session = player.session
  if (!canvas || !session || !props.show) {
    rafId = props.show ? requestAnimationFrame(drawFrame) : null
    return
  }
  if (!logicalWidth || !logicalHeight) resizeCanvases()
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    rafId = requestAnimationFrame(drawFrame)
    return
  }

  const w = logicalWidth
  const h = logicalHeight
  const rollH = Math.max(1, h - KEYBOARD_HEIGHT)
  const viewport = getKeyboardViewport(session.keyboardRange, true)
  const keyW = w / Math.max(1, viewport.whiteKeyCount)
  const mapX = (xUnit: number) => (xUnit - viewport.startWhiteX) * keyW

  ctx.save()
  ctx.scale(pixelRatio, pixelRatio)

  // Background
  ctx.fillStyle = '#1b2028'
  ctx.fillRect(0, 0, w, rollH)

  // C4 divider background tint
  const c4Key = pianoKeys.find(k => k.noteId === C4_MIDI)
  if (c4Key) {
    const c4X = mapX(c4Key.x)
    ctx.fillStyle = 'rgba(114, 159, 207, 0.06)'
    ctx.fillRect(0, 0, Math.max(0, Math.min(w, c4X)), rollH)
    ctx.fillStyle = 'rgba(78, 154, 6, 0.05)'
    ctx.fillRect(Math.max(0, c4X), 0, Math.max(0, w - Math.max(0, c4X)), rollH)
  }

  // Vertical grid lines
  for (const line of verticalGridLines) {
    const x = mapX(line.x)
    if (x < -1 || x > w + 1) continue
    ctx.strokeStyle = line.octave ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.06)'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, rollH)
    ctx.stroke()
  }

  // Highlight C4 split line
  if (c4Key) {
    const c4X = mapX(c4Key.x)
    if (c4X >= 0 && c4X <= w) {
      ctx.save()
      ctx.setLineDash([5, 4])
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.65)'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.moveTo(c4X, 0)
      ctx.lineTo(c4X, rollH)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.fillStyle = 'rgba(251, 191, 36, 0.9)'
      ctx.font = 'bold 11px sans-serif'
      ctx.fillText('C4', c4X + 4, 14)
      ctx.restore()
    }
  }

  // Horizontal measure grid lines
  const win = windowUs.value
  for (const mUs of session.measureGridUs) {
    if (mUs < viewUs.value || mUs > viewUs.value + win) continue
    const y = rollH - ((mUs - viewUs.value) / win) * rollH
    ctx.strokeStyle = 'rgba(255,255,255,0.14)'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.lineTo(w, y)
    ctx.stroke()
  }

  // Dimmed context notes from other tracks
  const showDurationSec = win / 1_000_000
  const otherNotes = session.notes.filter(n => n.trackId !== props.trackId)
  const laidOutOther = layoutNotes(otherNotes, viewUs.value, showDurationSec, w, rollH, viewport)
  ctx.save()
  ctx.globalAlpha = 0.22
  for (const rect of laidOutOther) {
    ctx.fillStyle = '#9ca3af'
    roundedRect(ctx, rect.x, noteTop(rect), rect.width, rect.height, 3)
    ctx.fill()
  }
  ctx.restore()

  // Target track notes
  const tNotes = trackNotes.value
  const laidOutTarget = layoutNotes(tNotes, viewUs.value, showDurationSec, w, rollH, viewport)
  const noteById = new Map<string, SessionNote>()
  for (const n of tNotes) noteById.set(n.id, n)
  lastLaidOutTargetNotes = []

  const overrides = workingOverrides.value
  for (const rect of laidOutTarget) {
    const note = noteById.get(rect.id)
    if (!note) continue
    lastLaidOutTargetNotes.push({ note, rect })
    const role = effectiveRoleForNote(note)
    const isModified = note.id in overrides
    const isHovered = hoveredNoteId.value === note.id
    const baseColor = CUSTOM_NOTE_ROLE_COLORS[role]
    const top = noteTop(rect)
    const noteW = Math.max(2, rect.width - 1)
    const noteH = Math.max(4, rect.height)

    ctx.fillStyle = baseColor
    roundedRect(ctx, rect.x + 0.5, top, noteW, noteH, 4)
    ctx.fill()

    // Subtle sheen
    ctx.fillStyle = 'rgba(255,255,255,0.14)'
    ctx.fillRect(rect.x + 1.5, top + 1, Math.max(1, rect.width - 3), Math.min(3, noteH * 0.25))

    if (isHovered) {
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 2
      roundedRect(ctx, rect.x + 0.5, top, noteW, noteH, 4)
      ctx.stroke()
    } else {
      ctx.strokeStyle = isModified ? 'rgba(255,255,255,0.62)' : 'rgba(0,0,0,0.45)'
      ctx.lineWidth = isModified ? 1.25 : 0.75
      roundedRect(ctx, rect.x + 0.5, top, noteW, noteH, 4)
      ctx.stroke()
    }

    if (isModified && rect.width >= 10 && noteH >= 12) {
      ctx.fillStyle = '#ffffff'
      ctx.beginPath()
      ctx.arc(rect.x + rect.width - 4.5, top + 5, 2, 0, Math.PI * 2)
      ctx.fill()
    }
  }

  // Hit line above mini keyboard
  drawRollHitLine(ctx, w, rollH, true, { active: '#fbbf24', stopped: '#9ca3af' })

  // Compact bottom 88-key strip
  ctx.fillStyle = '#111419'
  ctx.fillRect(0, rollH, w, KEYBOARD_HEIGHT)
  for (const key of pianoKeys) {
    if (key.black) continue
    const x = mapX(key.x)
    const kw = key.width * keyW
    if (x + kw < 0 || x > w) continue
    ctx.fillStyle = key.noteId === C4_MIDI ? '#fef3c7' : '#f1f5f9'
    ctx.fillRect(x, rollH + 1, Math.max(1, kw - 0.6), KEYBOARD_HEIGHT - 2)
    ctx.strokeStyle = 'rgba(0,0,0,0.35)'
    ctx.lineWidth = 0.6
    ctx.strokeRect(x, rollH + 1, kw, KEYBOARD_HEIGHT - 2)
    if (key.noteId === C4_MIDI && kw >= 10) {
      ctx.fillStyle = '#92400e'
      ctx.font = 'bold 9px sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText('C4', x + kw / 2, rollH + KEYBOARD_HEIGHT - 6)
      ctx.textAlign = 'left'
    }
  }
  for (const key of pianoKeys) {
    if (!key.black) continue
    const x = mapX(key.x)
    const kw = key.width * keyW
    if (x + kw < 0 || x > w) continue
    ctx.fillStyle = '#1e242c'
    ctx.fillRect(x, rollH + 1, kw, KEYBOARD_HEIGHT * 0.62)
  }

  // Subtle brush ring when holding Ctrl/Meta
  if (isBrushMode.value && brushPos.value && brushPos.value.y <= rollH) {
    ctx.save()
    ctx.strokeStyle = toolColor.value
    ctx.fillStyle = `${toolColor.value}33`
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.arc(brushPos.value.x, brushPos.value.y, 10, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.restore()
  }

  ctx.restore()
  drawTimeline()
  rafId = requestAnimationFrame(drawFrame)
}

function attachObservers() {
  if (rafId === null) rafId = requestAnimationFrame(drawFrame)
  const canvas = canvasRef.value
  if (canvas && typeof ResizeObserver !== 'undefined') {
    resizeObserver?.disconnect()
    resizeObserver = new ResizeObserver(() => resizeCanvases())
    resizeObserver.observe(canvas)
  }
  window.addEventListener('keydown', handleKeyChange)
  window.addEventListener('keyup', handleKeyChange)
}

function detachObservers() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
  resizeObserver?.disconnect()
  resizeObserver = null
  window.removeEventListener('keydown', handleKeyChange)
  window.removeEventListener('keyup', handleKeyChange)
  window.removeEventListener('mousemove', handleWindowMouseMove)
  window.removeEventListener('mouseup', handleWindowMouseUp)
  window.removeEventListener('mousemove', handleTimelineMove)
  window.removeEventListener('mouseup', handleTimelineUp)
}

watch(() => [props.show, props.trackId], async ([show]) => {
  if (show) {
    initFromSession()
    await nextTick()
    resizeCanvases()
    attachObservers()
  } else {
    player.stopTrackPreview()
    detachObservers()
  }
}, { immediate: true })

onBeforeUnmount(() => {
  player.stopTrackPreview()
  detachObservers()
})
</script>

<template>
  <BaseDialog
    :show="show"
    :title="t('trackSettings.customHandEditorTitle')"
    width="1040px"
    :scrollable="false"
    @close="cancel"
  >
    <div class="custom-hand-dialog">
      <div class="editor-toolbar">
        <div class="tool-group" role="radiogroup" :aria-label="t('trackSettings.custom')">
          <button
            type="button"
            class="tool-btn"
            :class="{ active: activeTool === 'left' }"
            :aria-checked="activeTool === 'left'"
            role="radio"
            @click="activeTool = 'left'"
          >
            <span class="role-dot" :style="{ background: CUSTOM_NOTE_ROLE_COLORS.left }"></span>
            <i class="fas fa-hand-paper flipped"></i>
            <span>{{ t('trackSettings.left') }}</span>
            <span class="tool-count">{{ roleCounts.left }}</span>
          </button>
          <button
            type="button"
            class="tool-btn"
            :class="{ active: activeTool === 'right' }"
            :aria-checked="activeTool === 'right'"
            role="radio"
            @click="activeTool = 'right'"
          >
            <span class="role-dot" :style="{ background: CUSTOM_NOTE_ROLE_COLORS.right }"></span>
            <i class="fas fa-hand-paper"></i>
            <span>{{ t('trackSettings.right') }}</span>
            <span class="tool-count">{{ roleCounts.right }}</span>
          </button>
          <button
            type="button"
            class="tool-btn"
            :class="{ active: activeTool === 'background' }"
            :aria-checked="activeTool === 'background'"
            role="radio"
            @click="activeTool = 'background'"
          >
            <span class="role-dot" :style="{ background: CUSTOM_NOTE_ROLE_COLORS.background }"></span>
            <i class="fas fa-cog"></i>
            <span>{{ t('trackSettings.background') }}</span>
            <span class="tool-count">{{ roleCounts.background }}</span>
          </button>
          <button
            type="button"
            class="tool-btn"
            :class="{ active: activeTool === 'reset' }"
            :aria-checked="activeTool === 'reset'"
            role="radio"
            @click="activeTool = 'reset'"
          >
            <i class="fas fa-undo"></i>
            <span>{{ t('trackSettings.customHandResetNote') }}</span>
          </button>
        </div>

        <div class="toolbar-actions">
          <div class="auto-split-wrap">
            <BaseButton
              variant="secondary"
              size="sm"
              :disabled="autoSplitting"
              @click="showAutoSplitMenu = !showAutoSplitMenu"
            >
              <i class="fas fa-magic"></i>
              <span>{{ autoSplitting ? t('trackSettings.customHandApplying') : t('trackSettings.customHandAutoSplit') }}</span>
              <i class="fas fa-chevron-down caret"></i>
            </BaseButton>
            <div v-if="showAutoSplitMenu" class="auto-split-menu">
              <button type="button" class="split-option" @click="runAutoSplit('c4')">
                <span class="split-option-title">{{ t('trackSettings.customHandSplitC4') }}</span>
                <span class="split-option-desc">{{ t('trackSettings.customHandSplitC4Desc') }}</span>
              </button>
              <button type="button" class="split-option" @click="runAutoSplit('smart')">
                <span class="split-option-title">{{ t('trackSettings.customHandSplitSmart') }}</span>
                <span class="split-option-desc">{{ t('trackSettings.customHandSplitSmartDesc') }}</span>
              </button>
            </div>
          </div>

          <BaseButton variant="secondary" size="sm" @click="resetAllOverrides">
            <i class="fas fa-rotate-left"></i>
            <span>{{ t('trackSettings.customHandResetAll') }}</span>
          </BaseButton>

          <div class="zoom-group">
            <BaseButton variant="secondary" size="sm" @click="changeZoom(-25)">-</BaseButton>
            <span class="zoom-label">{{ zoomPercent }}%</span>
            <BaseButton variant="secondary" size="sm" @click="changeZoom(25)">+</BaseButton>
          </div>

          <BaseButton variant="secondary" size="sm" :title="t('trackSettings.preview')" @click="togglePreview">
            <i :class="isPreviewing ? 'fas fa-stop' : 'fas fa-play'"></i>
          </BaseButton>
        </div>
      </div>

      <div class="editor-stage">
        <canvas
          ref="canvasRef"
          class="editor-canvas"
          :class="{ 'brush-mode': isBrushMode }"
          @mousedown="handleCanvasMouseDown"
          @mousemove="handleCanvasMouseMove"
          @mouseleave="handleCanvasMouseLeave"
          @wheel="handleWheel"
          @contextmenu.prevent
        ></canvas>
        <canvas
          ref="timelineRef"
          class="editor-timeline"
          @mousedown="handleTimelineMouseDown"
        ></canvas>
      </div>
    </div>

    <template #footer>
      <div class="editor-footer">
        <span class="editor-hint">{{ t('trackSettings.customHandHint') }}</span>
        <div class="footer-btns">
          <BaseButton variant="secondary" @click="cancel">{{ t('common.cancel') }}</BaseButton>
          <BaseButton variant="primary" @click="applyAndClose">{{ t('trackSettings.customHandApply') }}</BaseButton>
        </div>
      </div>
    </template>
  </BaseDialog>
</template>

<style scoped>
.custom-hand-dialog {
  display: flex;
  flex-direction: column;
  gap: 10px;
  height: min(68dvh, 580px);
  min-height: 380px;
}

.editor-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.tool-group {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-card);
  color: var(--color-text-primary);
  font-size: 0.85rem;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.tool-btn:hover {
  background: var(--color-bg-card-hover);
}

.tool-btn.active {
  border-color: var(--color-accent-blue);
  background: var(--color-row-selected);
  color: #ffffff;
}

.role-dot {
  width: 10px;
  height: 10px;
  border-radius: 999px;
  flex-shrink: 0;
}

.tool-count {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 0.72rem;
  background: rgba(0, 0, 0, 0.28);
  font-variant-numeric: tabular-nums;
}

.flipped {
  transform: scaleX(-1);
}

.toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.auto-split-wrap {
  position: relative;
}

.caret {
  margin-left: 4px;
  font-size: 0.72rem;
}

.auto-split-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 20;
  min-width: 260px;
  padding: 6px;
  border-radius: 10px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-elevated-2);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.split-option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-primary);
  text-align: left;
  cursor: pointer;
}

.split-option:hover {
  background: var(--color-bg-card-hover);
}

.split-option-title {
  font-size: 0.88rem;
  font-weight: 600;
}

.split-option-desc {
  font-size: 0.76rem;
  color: var(--color-text-secondary);
}

.zoom-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.zoom-label {
  min-width: 40px;
  text-align: center;
  font-size: 0.8rem;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-secondary);
}

.editor-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 28px;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--color-border-default);
}

.editor-canvas {
  width: 100%;
  height: 100%;
  display: block;
  cursor: grab;
  user-select: none;
}

.editor-canvas:active {
  cursor: grabbing;
}

.editor-canvas.brush-mode {
  cursor: crosshair;
}

.editor-timeline {
  width: 28px;
  height: 100%;
  display: block;
  cursor: ns-resize;
  border-left: 1px solid var(--color-border-subtle);
}

.editor-footer {
  width: 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.editor-hint {
  font-size: 0.8rem;
  color: var(--color-text-secondary);
}

.footer-btns {
  display: flex;
  gap: 8px;
}
</style>
