<script setup lang="ts">
import { ref, computed, onBeforeUnmount, onMounted, nextTick, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import BaseButton from '../components/ui/BaseButton.vue'
import SheetMusicPanel from '../components/player/SheetMusicPanel.vue'
import PianoRoll from '../components/player/PianoRoll.vue'
import PianoKeyboard from '../components/player/PianoKeyboard.vue'
import FreePlayTrackEditorDialog from '../components/player/dialogs/FreePlayTrackEditorDialog.vue'
import { useConfirmDialog } from '../composables/useConfirmDialog'
import { useToastStore } from '../stores/toastStore'
import { useLibraryStore } from '../stores/libraryStore'
import { usePlayerStore } from '../stores/playerStore'
import type { FreePlayTimeSignature, FreePlayTrack } from '../stores/freePlayStore'
import type { SongMetadata } from '../types/song'
import { isTauri } from '@tauri-apps/api/core'

import { loadTranskunBuffers, type TranskunBuffers } from '../modules/transkun/buffers'
import { TranskunModel, TranskunHeadsModel } from '../modules/transkun/onnxModel'
import { TranskunTranscriber, type TranscribeProgress } from '../modules/transkun/transcriber'
import { loadAudioMono } from '../modules/transkun/audioLoad'
import { writeMidi, type MidiNote, type PedalChange } from '../modules/transkun/midiWriter'
import {
  engraveEditedTracks,
  formatTranskunKeyLabel,
  formatTranskunKeyOption,
  parseTranskunTimeSignature,
  postProcessTranscription,
  TRANSKUN_KEY_OPTIONS,
  TRANSKUN_TIME_SIGNATURES,
  type TranskunPostProcessResult,
  type TranskunPostProcessStage,
  type TranskunSplitMode,
  type TranskunTimeSignature,
} from '../modules/transkun/postProcess'
import { buildFreePlaySessionFromMidi } from '../modules/freePlay/freePlayMidiImport'
import { HAND_SIZE_PRESETS, type HandSizePreset } from '../modules/fingering/fingeringTypes'
import { handSizeInfo } from '../modules/fingering/pianoFingering'

const { t } = useI18n()
const router = useRouter()
const { confirm } = useConfirmDialog()
const toastStore = useToastStore()
const libraryStore = useLibraryStore()
const player = usePlayerStore()

const MODEL_BASE = `${import.meta.env.BASE_URL}models/transkun/`
const PREVIEW_ID_PREFIX = 'transcription-preview:'
const SPEED_OPTIONS = [50, 75, 100, 125] as const

type Status = 'idle' | 'models' | 'decode' | 'transcribe' | 'postprocess' | 'done' | 'error'
type PreviewViewMode = 'both' | 'sheet' | 'roll'

const status = ref<Status>('idle')
const file = ref<File | null>(null)
const logLines = ref<string[]>([])
const errorMessage = ref('')
const segDone = ref(0)
const segTotal = ref(0)
const stageLabel = ref('')
const noteCount = ref(0)
const durationSeconds = ref(0)
const elapsedSeconds = ref(0)
const transcribeStartSec = ref<number | null>(null)

// Post-processing options (matching Transkun-PianoGame-Sustain.ipynb defaults)
const enablePostProcess = ref(true)
const handSize = ref<HandSizePreset>('M')
const splitMode = ref<TranskunSplitMode>('overflow')
const selectedTimeSignature = ref<TranskunTimeSignature>('4/4')
const manualBpm = ref(0)
const selectedKey = ref('auto')
const includeBackingInScore = ref(false)
const notationStyle = ref<'readable' | 'original'>('readable')
const restoreOctaves = ref(true)

// Result & raw transcription cache (for instant re-render without re-running ONNX)
const rawTranscription = ref<{ notes: MidiNote[]; pedal: PedalChange[]; fs: number } | null>(null)
const postResult = ref<TranskunPostProcessResult | null>(null)
const rawMidiBytes = ref<Uint8Array | null>(null)
const rawMidiUrl = ref<string | null>(null)
const quantizedMidiUrl = ref<string | null>(null)
const splitMidiUrl = ref<string | null>(null)
const musicXmlUrl = ref<string | null>(null)
const baseFilename = ref('transcription')
const savedSongHash = ref<string | null>(null)
const saving = ref(false)

// Preview & MIDI Editor state
const logPreRef = ref<HTMLElement | null>(null)
const viewMode = ref<PreviewViewMode>('both')
const previewReady = ref(false)
const previewSpeed = ref(100)
const stageContainerRef = ref<HTMLElement | null>(null)
const keyboardHeight = ref(132)
const showMidiEditor = ref(false)
const editorTracks = ref<FreePlayTrack[]>([])
const editorBpm = ref(120)
const editorTimeSignature = ref<FreePlayTimeSignature>('4/4')
const editedTracks = ref<FreePlayTrack[] | null>(null)
const hasMidiEdits = ref(false)

let previewRenderSeq = 0
let stageResizeObserver: ResizeObserver | null = null
let timer: number | null = null
let buffersCache: TranskunBuffers | null = null
let modelCache: TranskunModel | null = null
let headsCache: TranskunHeadsModel | null = null

const stageNames: Record<TranscribeProgress['stage'], string> = {
  mel: 'Mel feature extraction',
  onnx: 'Running transformer model (ONNX)',
  viterbi: 'Semi-CRF decoding (Viterbi)',
  heads: 'Predicting velocity / auxiliary timing',
  merge: 'Merging segments',
}

const postStageNames = computed<Record<TranskunPostProcessStage, string>>(() => ({
  handSplit: t('transcription.stageHandSplit'),
  tempoKey: t('transcription.stageTempoKey'),
  quantize: t('transcription.stageQuantize'),
  engrave: t('transcription.stageEngrave'),
}))

function formatHandSizeLabel(size: HandSizePreset): string {
  return `${size} (${handSizeInfo(size).relaxedThumbPinkySpanCm.toFixed(1)}cm)`
}

function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  const m = Math.floor(safe / 60)
  const s = safe % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x2000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    binary += String.fromCharCode(...sub)
  }
  return btoa(binary)
}

const progressPercent = computed(() => (segTotal.value === 0 ? 0 : Math.round((segDone.value / segTotal.value) * 100)))
const transcribeMetrics = computed(() => {
  if (
    status.value !== 'transcribe'
    || segDone.value <= 0
    || segTotal.value <= 0
    || durationSeconds.value <= 0
    || transcribeStartSec.value === null
  ) {
    return null
  }
  const transcribeElapsed = Math.max(0.1, elapsedSeconds.value - transcribeStartSec.value)
  const progressFrac = Math.min(1, segDone.value / segTotal.value)
  const estimatedTotalSec = transcribeElapsed / progressFrac
  const speedX = durationSeconds.value / estimatedTotalSec
  const remainingSec = Math.max(0, estimatedTotalSec - transcribeElapsed)
  return {
    speedLabel: `${speedX.toFixed(1)}×`,
    remainingLabel: `~${formatClock(Math.ceil(remainingSec))}`,
  }
})
const isBusy = computed(() => status.value === 'models' || status.value === 'decode' || status.value === 'transcribe' || status.value === 'postprocess')
const hasPreviewData = computed(() => Boolean(postResult.value?.quantizedMidi?.length || rawMidiBytes.value?.length))
const hasPreviewMusicXml = computed(() => Boolean(postResult.value?.musicXml))
const effectiveViewMode = computed<PreviewViewMode>(() => {
  if (!hasPreviewMusicXml.value) return 'roll'
  return viewMode.value
})
const previewDurationSec = computed(() => (player.session?.loopState.durationUs ?? 0) / 1_000_000)
const previewCurrentSec = computed(() => Math.max(0, (player.session?.currentUs ?? 0) / 1_000_000))
const previewProgressPermille = computed(() => Math.round(Math.max(0, Math.min(1, player.currentProgress)) * 1000))
const previewPlaying = computed(() => player.playbackRunning)

function formatLogTimestamp(): string {
  const now = new Date()
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  const ss = String(now.getSeconds()).padStart(2, '0')
  return `[${hh}:${mm}:${ss}]`
}

function scrollLogToBottom() {
  void nextTick(() => {
    const el = logPreRef.value
    if (!el) return
    el.scrollTop = el.scrollHeight
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (logPreRef.value) logPreRef.value.scrollTop = logPreRef.value.scrollHeight
      })
    }
  })
}

watch(() => logLines.value.length, () => {
  scrollLogToBottom()
})

function log(line: string) {
  logLines.value.push(`${formatLogTimestamp()} ${line}`)
  scrollLogToBottom()
}

async function copyFullLog() {
  const parts = [
    `PianoGame Transcription Log`,
    `File: ${file.value?.name ?? baseFilename.value}`,
    `Status: ${status.value}`,
    ...(stageLabel.value ? [`Stage: ${stageLabel.value}`] : []),
    `Elapsed: ${elapsedSeconds.value.toFixed(1)}s`,
    '',
    ...logLines.value,
  ]
  if (errorMessage.value) {
    parts.push('', `ERROR: ${errorMessage.value}`)
  }
  const text = parts.join('\n')
  try {
    await navigator.clipboard.writeText(text)
    toastStore.showSuccess(t('transcription.logCopiedToast'))
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    document.body.removeChild(ta)
    toastStore.showSuccess(t('transcription.logCopiedToast'))
  }
}

function revokeUrls() {
  for (const url of [rawMidiUrl.value, quantizedMidiUrl.value, splitMidiUrl.value, musicXmlUrl.value]) {
    if (url) URL.revokeObjectURL(url)
  }
  rawMidiUrl.value = null
  quantizedMidiUrl.value = null
  splitMidiUrl.value = null
  musicXmlUrl.value = null
}

function bytesToUrl(bytes: Uint8Array, mime: string): string {
  return URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime }))
}

function cleanupPreviewPlayer() {
  try {
    player.autoPlayer.allNotesOff(player.session)
  } catch {
    // ignore cleanup error
  }
  if (player.song?.id?.startsWith(PREVIEW_ID_PREFIX)) {
    player.clock?.stop()
    player.playbackRunning = false
    player.session = null
    player.song = null
  }
  previewReady.value = false
}

function updateKeyboardHeight() {
  const el = stageContainerRef.value
  if (!el) return
  const width = el.clientWidth || 0
  if (!width) return
  const whiteKeyW = width / 52
  const maxByHeight = Math.max(96, Math.min(160, (el.clientHeight || 400) * 0.32))
  keyboardHeight.value = Math.round(Math.max(96, Math.min(160, Math.min(maxByHeight, whiteKeyW * 5.2))))
}

function attachStageObserver() {
  stageResizeObserver?.disconnect()
  stageResizeObserver = null
  if (!stageContainerRef.value || typeof ResizeObserver === 'undefined') return
  stageResizeObserver = new ResizeObserver(() => updateKeyboardHeight())
  stageResizeObserver.observe(stageContainerRef.value)
  updateKeyboardHeight()
}

watch(stageContainerRef, () => {
  void nextTick(attachStageObserver)
})

async function loadPreviewIntoPlayer(midiBytes: Uint8Array, musicXml: string) {
  const seq = ++previewRenderSeq
  const midiBase64 = uint8ToBase64(midiBytes)
  const previewId = `${PREVIEW_ID_PREFIX}${seq}`
  const durationUs = Math.max(0, Math.round(durationSeconds.value * 1_000_000))
  const song: SongMetadata = {
    id: previewId,
    title: baseFilename.value,
    duration: durationUs / 1000,
    trackCount: 2,
    noteCount: noteCount.value,
    bestScore: 0,
    playCount: 0,
    lastPlayed: 0,
    importedAt: Date.now(),
    recent: false,
    data: midiBase64,
    midiData: midiBase64,
    musicXmlData: musicXml || undefined,
    hash: previewId,
    playbackHash: previewId,
    notationHash: musicXml ? `${previewId}:xml` : undefined,
    sourceType: musicXml ? 'hybrid' : 'midi',
    hasMidiSource: true,
    hasMusicXmlSource: Boolean(musicXml),
    originalFileName: `${baseFilename.value}${musicXml ? '-quantized.mid' : '.mid'}`,
  }

  player.clock?.stop()
  player.playbackRunning = false
  await player.loadSong(song, previewSpeed.value, 0, 100, 0)
  if (seq !== previewRenderSeq) return
  player.configureSession({ mode: 'listen', handSelection: 'both', speed: previewSpeed.value })
  player.seekToUs(0)
  previewReady.value = true
  void player.prepareAudio().catch(err => {
    console.warn('[Transcription] Audio prepare warning:', err)
  })
  await nextTick()
  updateKeyboardHeight()
}

function togglePreviewPlay() {
  if (!previewReady.value || !player.session) return
  if (player.playbackRunning) {
    player.stopPlayback()
  } else {
    player.start()
  }
}

function restartPreview() {
  if (!previewReady.value || !player.session) return
  player.seekToUs(0)
}

function onSeekSliderInput(e: Event) {
  if (!previewReady.value || !player.session) return
  const value = Number((e.target as HTMLInputElement).value)
  if (!Number.isFinite(value)) return
  player.seekToProgress(Math.max(0, Math.min(1, value / 1000)))
}

function onSpeedChange(e: Event) {
  const speed = Number((e.target as HTMLSelectElement).value)
  if (!Number.isFinite(speed)) return
  previewSpeed.value = speed
  if (player.session) player.setSpeed(speed)
}

function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  file.value = input.files?.[0] ?? null
  resetResult()
}

function onDrop(e: DragEvent) {
  e.preventDefault()
  const f = e.dataTransfer?.files?.[0]
  if (f) {
    file.value = f
    resetResult()
  }
}

function resetResult() {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
  showMidiEditor.value = false
  status.value = 'idle'
  logLines.value = []
  errorMessage.value = ''
  segDone.value = 0
  segTotal.value = 0
  stageLabel.value = ''
  noteCount.value = 0
  elapsedSeconds.value = 0
  transcribeStartSec.value = null
  rawTranscription.value = null
  postResult.value = null
  rawMidiBytes.value = null
  editedTracks.value = null
  hasMidiEdits.value = false
  savedSongHash.value = null
  revokeUrls()
  cleanupPreviewPlayer()
}

async function ensureModels() {
  if (buffersCache && modelCache && headsCache) {
    return { buffers: buffersCache, model: modelCache, heads: headsCache }
  }
  log(`Loading front-end buffers from ${MODEL_BASE} ...`)
  const buffers = await loadTranskunBuffers(MODEL_BASE)
  log(`Loaded params.json, mel filterbank [${buffers.params.rfftBins}×${buffers.params.nMels}], ${buffers.windows.length} analysis windows, ${buffers.symbols.length} tracks.`)

  log('Loading transkun.onnx (transformer + semi-CRF scorer, ~53MB) ...')
  const model = new TranskunModel(`${MODEL_BASE}transkun.onnx`)
  await model.load()
  log('transkun.onnx is ready.')

  log('Loading transkun-heads.onnx (velocity + aux timing, ~3.4MB) ...')
  const heads = new TranskunHeadsModel(`${MODEL_BASE}transkun-heads.onnx`)
  await heads.load()
  log('transkun-heads.onnx is ready.')

  buffersCache = buffers
  modelCache = model
  headsCache = heads
  return { buffers, model, heads }
}

async function runPostProcessFromRaw() {
  const raw = rawTranscription.value
  if (!raw || raw.notes.length === 0) {
    postResult.value = null
    if (quantizedMidiUrl.value) URL.revokeObjectURL(quantizedMidiUrl.value)
    if (splitMidiUrl.value) URL.revokeObjectURL(splitMidiUrl.value)
    if (musicXmlUrl.value) URL.revokeObjectURL(musicXmlUrl.value)
    quantizedMidiUrl.value = null
    splitMidiUrl.value = null
    musicXmlUrl.value = null
    return
  }

  stageLabel.value = postStageNames.value.handSplit
  await new Promise(resolve => setTimeout(resolve, 16))
  const { beatsPerBar, beatUnit } = parseTranskunTimeSignature(selectedTimeSignature.value)
  const pp = postProcessTranscription(
    raw.notes,
    raw.pedal,
    raw.fs,
    {
      title: baseFilename.value,
      handSize: handSize.value,
      splitMode: splitMode.value,
      beatsPerBar,
      beatUnit,
      bpm: Number(manualBpm.value) > 0 ? Number(manualBpm.value) : 0,
      key: selectedKey.value,
      notation: notationStyle.value,
      pedalMode: 'detected',
      includeBackingInScore: includeBackingInScore.value,
      restoreOctaves: restoreOctaves.value,
    },
    stage => {
      stageLabel.value = postStageNames.value[stage]
    },
  )
  postResult.value = pp
  if (quantizedMidiUrl.value) URL.revokeObjectURL(quantizedMidiUrl.value)
  if (splitMidiUrl.value) URL.revokeObjectURL(splitMidiUrl.value)
  if (musicXmlUrl.value) URL.revokeObjectURL(musicXmlUrl.value)
  quantizedMidiUrl.value = bytesToUrl(pp.quantizedMidi, 'audio/midi')
  splitMidiUrl.value = bytesToUrl(pp.splitMidi, 'audio/midi')
  musicXmlUrl.value = pp.musicXml
    ? URL.createObjectURL(new Blob([pp.musicXml], { type: 'application/vnd.recordare.musicxml+xml' }))
    : null
  noteCount.value = raw.notes.length
  const keySummary = pp.summary.keyChanges.map(k => `m.${k.bar} ${formatTranskunKeyLabel(k.name)}`).join(', ')
  log(`Post-processing: BPM=${pp.summary.bpm}, ${pp.summary.beatsPerBar}/${pp.summary.beatUnit ?? 4}, ${pp.summary.barCount} bars, key=[${keySummary}].`)
  log(`Hands: RH=${pp.summary.counts.rh}, LH=${pp.summary.counts.lh}, Backing=${pp.summary.counts.backing}, Score=${pp.summary.counts.scoreNotes}.`)
}

async function runTranscription() {
  if (!file.value) return
  resetResult()

  const startTime = performance.now()
  timer = window.setInterval(() => {
    elapsedSeconds.value = (performance.now() - startTime) / 1000
  }, 100)

  try {
    status.value = 'models'
    const { buffers, model, heads } = await ensureModels()

    status.value = 'decode'
    log(`Decoding audio "${file.value.name}" and resampling to ${buffers.params.fs} Hz, mono ...`)
    const audio = await loadAudioMono(file.value, buffers.params.fs)
    durationSeconds.value = audio.length / buffers.params.fs
    log(`Audio duration: ${durationSeconds.value.toFixed(1)}s (${audio.length.toLocaleString('en-US')} samples).`)

    status.value = 'transcribe'
    transcribeStartSec.value = (performance.now() - startTime) / 1000
    const transcriber = new TranskunTranscriber(buffers, model, heads)
    let lastLoggedProgressKey = ''
    const result = await transcriber.transcribe(audio, p => {
      segDone.value = p.segmentsDone
      segTotal.value = p.segmentsTotal
      stageLabel.value = stageNames[p.stage]
      const progressKey = `${p.stage}:${p.segmentsDone}`
      if (progressKey !== lastLoggedProgressKey) {
        lastLoggedProgressKey = progressKey
        log(`Segment ${p.segmentsDone}/${p.segmentsTotal} — ${stageNames[p.stage]}`)
      }
    })

    const base = file.value.name.replace(/\.[^.]+$/, '') || 'transcription'
    baseFilename.value = base
    noteCount.value = result.notes.length
    log(`Decoding finished: ${result.notes.length} notes, ${Math.round(result.pedal.length / 2)} sustain pedal events.`)

    rawTranscription.value = { notes: result.notes, pedal: result.pedal, fs: buffers.params.fs }
    const rawBytes = writeMidi(result.notes, result.pedal, buffers.params.fs)
    rawMidiBytes.value = rawBytes
    rawMidiUrl.value = bytesToUrl(rawBytes, 'audio/midi')

    if (enablePostProcess.value && result.notes.length > 0) {
      status.value = 'postprocess'
      await runPostProcessFromRaw()
    }

    const activeMidi = postResult.value?.quantizedMidi ?? rawBytes
    const activeXml = postResult.value?.musicXml ?? ''
    if (activeMidi.length > 0) {
      await loadPreviewIntoPlayer(activeMidi, activeXml)
    }

    const totalSec = (performance.now() - startTime) / 1000
    elapsedSeconds.value = totalSec
    status.value = 'done'
    log(`Completed in ${totalSec.toFixed(1)}s.`)
  } catch (err) {
    console.error(err)
    errorMessage.value = err instanceof Error ? err.message : String(err)
    log(`Error: ${errorMessage.value}`)
    status.value = 'error'
  } finally {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }
}

async function applyEditedTracks(tracks: FreePlayTrack[], notify = true) {
  const bpm = Number(manualBpm.value) > 0 ? Number(manualBpm.value) : editorBpm.value
  const { beatsPerBar, beatUnit } = parseTranskunTimeSignature(selectedTimeSignature.value)
  const engraved = engraveEditedTracks(
    tracks.map(track => ({
      name: track.name,
      instrumentProgram: track.instrumentProgram,
      notes: track.notes.map(n => ({
        pitch: n.noteId,
        startUs: n.startUs,
        endUs: n.endUs,
        velocity: n.velocity,
      })),
    })),
    {
      title: baseFilename.value,
      bpm,
      beatsPerBar,
      beatUnit,
      key: selectedKey.value,
      pedalControlsTick: postResult.value?.pedalControlsTick,
      byBarPedal: false,
    },
  )

  const prevSplit = postResult.value?.splitMidi ?? rawMidiBytes.value ?? engraved.quantizedMidi
  const prevRaw = postResult.value?.rawMidi ?? rawMidiBytes.value ?? engraved.quantizedMidi
  postResult.value = {
    quantizedMidi: engraved.quantizedMidi,
    splitMidi: prevSplit,
    rawMidi: prevRaw,
    musicXml: engraved.musicXml,
    pedalControlsTick: engraved.pedalControlsTick,
    summary: engraved.summary,
  }
  if (quantizedMidiUrl.value) URL.revokeObjectURL(quantizedMidiUrl.value)
  if (musicXmlUrl.value) URL.revokeObjectURL(musicXmlUrl.value)
  quantizedMidiUrl.value = bytesToUrl(engraved.quantizedMidi, 'audio/midi')
  musicXmlUrl.value = engraved.musicXml
    ? URL.createObjectURL(new Blob([engraved.musicXml], { type: 'application/vnd.recordare.musicxml+xml' }))
    : null
  noteCount.value = engraved.summary.counts.total
  savedSongHash.value = null
  await loadPreviewIntoPlayer(engraved.quantizedMidi, engraved.musicXml)
  if (notify) {
    toastStore.showSuccess(t('transcription.midiEditedToast'))
  }
}

async function rerenderFromSettings() {
  if (!hasPreviewData.value || isBusy.value) return
  player.stopPlayback()
  status.value = 'postprocess'
  errorMessage.value = ''
  try {
    savedSongHash.value = null
    if (hasMidiEdits.value && editedTracks.value) {
      stageLabel.value = postStageNames.value.engrave
      await applyEditedTracks(editedTracks.value, true)
    } else if (enablePostProcess.value && rawTranscription.value?.notes.length) {
      await runPostProcessFromRaw()
      const activeMidi = postResult.value?.quantizedMidi ?? rawMidiBytes.value
      if (activeMidi) await loadPreviewIntoPlayer(activeMidi, postResult.value?.musicXml ?? '')
    } else if (rawMidiBytes.value) {
      postResult.value = null
      if (quantizedMidiUrl.value) URL.revokeObjectURL(quantizedMidiUrl.value)
      if (musicXmlUrl.value) URL.revokeObjectURL(musicXmlUrl.value)
      quantizedMidiUrl.value = null
      musicXmlUrl.value = null
      await loadPreviewIntoPlayer(rawMidiBytes.value, '')
    }
    status.value = 'done'
  } catch (err) {
    console.error(err)
    errorMessage.value = err instanceof Error ? err.message : String(err)
    log(`Error: ${errorMessage.value}`)
    status.value = 'error'
  }
}

async function resetMidiEdits() {
  if (!rawTranscription.value || isBusy.value) return
  editedTracks.value = null
  hasMidiEdits.value = false
  await rerenderFromSettings()
}

function openMidiEditor() {
  const activeMidi = postResult.value?.quantizedMidi ?? rawMidiBytes.value
  if (!activeMidi || !activeMidi.length) {
    toastStore.showError(t('transcription.noNotesToEdit'))
    return
  }
  player.stopPlayback()
  const midiBuf = activeMidi.buffer.slice(activeMidi.byteOffset, activeMidi.byteOffset + activeMidi.byteLength) as ArrayBuffer
  const imported = buildFreePlaySessionFromMidi(midiBuf)
  const tracks = imported.tracks.map(track => {
    const lower = track.name.toLowerCase()
    if (lower.includes('right')) return { ...track, color: '#8ae234' }
    if (lower.includes('left')) return { ...track, color: '#729fcf' }
    if (lower.includes('back')) return { ...track, color: '#ad7fa8' }
    return track
  })
  editorTracks.value = tracks
  editorBpm.value = postResult.value?.summary.bpm || Math.round(imported.bpm) || 120
  const sig = (selectedTimeSignature.value === '7/4' ? '4/4' : selectedTimeSignature.value) as FreePlayTimeSignature
  editorTimeSignature.value = imported.timeSignature !== 'disabled' ? imported.timeSignature : sig
  showMidiEditor.value = true
}

async function handleMidiEditorSave(tracks: FreePlayTrack[]) {
  editedTracks.value = tracks
  hasMidiEdits.value = true
  status.value = 'postprocess'
  stageLabel.value = postStageNames.value.engrave
  try {
    await applyEditedTracks(tracks, true)
    log(`MIDI edited: ${noteCount.value} notes, BPM=${postResult.value?.summary.bpm ?? editorBpm.value}, key=${formatTranskunKeyLabel(postResult.value?.summary.initialKey ?? 'C')}.`)
    status.value = 'done'
  } catch (err) {
    console.error(err)
    errorMessage.value = err instanceof Error ? err.message : String(err)
    log(`Error: ${errorMessage.value}`)
    status.value = 'error'
  }
}

async function ensureSavedToLibrary(): Promise<string | null> {
  if (savedSongHash.value) return savedSongHash.value
  const midiBytes = postResult.value?.quantizedMidi ?? rawMidiBytes.value
  if (!midiBytes) return null
  saving.value = true
  try {
    const song = await libraryStore.importTranscribedSong({
      title: baseFilename.value,
      midiBytes,
      musicXml: postResult.value?.musicXml || undefined,
      originalFileName: `${baseFilename.value}${postResult.value ? '-quantized.mid' : '.mid'}`,
    })
    savedSongHash.value = song.playbackHash ?? song.hash ?? song.id
    toastStore.showSuccess(t('transcription.savedToast', { title: song.title }))
    return savedSongHash.value
  } catch (err) {
    toastStore.showError(err instanceof Error ? err.message : String(err))
    return null
  } finally {
    saving.value = false
  }
}

async function saveToLibrary() {
  await ensureSavedToLibrary()
}

async function playInPianoGame() {
  const hash = await ensureSavedToLibrary()
  if (hash) {
    router.push(`/mode-select/${hash}`)
  }
}

function showHelp() {
  confirm({
    title: t('transcription.helpTitle'),
    message: t('transcription.helpMessage'),
    confirmLabel: t('common.close'),
  })
}

function onDownloadClick() {
  if (isTauri()) {
    toastStore.showSuccess(t('transcription.downloadTauriToast'))
  }
}

onMounted(() => {
  attachStageObserver()
})

onBeforeUnmount(() => {
  if (timer !== null) clearInterval(timer)
  stageResizeObserver?.disconnect()
  revokeUrls()
  cleanupPreviewPlayer()
})
</script>

<template>
  <div class="transcription-studio">
    <header class="topbar">
      <div class="topbar-left">
        <BaseButton variant="secondary" @click="router.push('/')">
          {{ t('common.back') }}
        </BaseButton>

        <div v-if="hasPreviewData" class="topbar-actions">
          <button
            type="button"
            class="icon-action-btn"
            :class="{ 'has-edits': hasMidiEdits }"
            :disabled="isBusy"
            :title="t('transcription.editMidi')"
            :aria-label="t('transcription.editMidi')"
            @click="openMidiEditor"
          >
            <i class="fas fa-pen-to-square" aria-hidden="true"></i>
            <span>{{ t('transcription.editMidi') }}</span>
          </button>
          <button
            v-if="hasMidiEdits && rawTranscription"
            type="button"
            class="icon-action-btn"
            :disabled="isBusy"
            :title="t('transcription.resetMidiEdits')"
            :aria-label="t('transcription.resetMidiEdits')"
            @click="resetMidiEdits"
          >
            <i class="fas fa-rotate-left" aria-hidden="true"></i>
            <span>{{ t('transcription.resetMidiEdits') }}</span>
          </button>
          <button
            type="button"
            class="icon-action-btn icon-action-primary"
            :disabled="saving || isBusy"
            :title="t('transcription.playNow')"
            :aria-label="t('transcription.playNow')"
            @click="playInPianoGame"
          >
            <i class="fas fa-play" aria-hidden="true"></i>
            <span>{{ t('transcription.playNow') }}</span>
          </button>
          <button
            type="button"
            class="icon-action-btn"
            :class="{ 'is-saved': Boolean(savedSongHash) }"
            :disabled="saving || isBusy || Boolean(savedSongHash)"
            :title="savedSongHash ? t('transcription.savedToLibrary') : t('transcription.saveToLibrary')"
            :aria-label="savedSongHash ? t('transcription.savedToLibrary') : t('transcription.saveToLibrary')"
            @click="saveToLibrary"
          >
            <i :class="savedSongHash ? 'fas fa-check' : 'fas fa-bookmark'" aria-hidden="true"></i>
            <span>{{ savedSongHash ? t('transcription.savedToLibrary') : t('transcription.saveToLibrary') }}</span>
          </button>
        </div>
      </div>

      <h1 class="title">{{ t('home.transcription') }}</h1>

      <div class="topbar-right">
        <div v-if="hasPreviewData" class="topbar-stats">
          <span class="stat-chip" :title="`${noteCount} ${t('transcription.statNotes')}`">
            <i class="fas fa-music" aria-hidden="true"></i>{{ noteCount }}
          </span>
          <template v-if="postResult">
            <span class="stat-chip" :title="`${postResult.summary.bpm} ${t('transcription.statBpm')}`">
              <i class="fas fa-gauge-high" aria-hidden="true"></i>{{ postResult.summary.bpm }}
            </span>
            <span class="stat-chip" :title="`${t('transcription.statKey')}: ${formatTranskunKeyLabel(postResult.summary.initialKey)}`">
              {{ formatTranskunKeyLabel(postResult.summary.initialKey) }}
            </span>
            <span class="stat-chip" :title="`${postResult.summary.barCount} ${t('transcription.statBars')}`">
              <i class="fas fa-bars-staggered" aria-hidden="true"></i>{{ postResult.summary.barCount }}
            </span>
            <span class="stat-chip" :title="`${t('transcription.statHands')}: ${postResult.summary.counts.rh} / ${postResult.summary.counts.lh} / ${postResult.summary.counts.backing}`">
              R {{ postResult.summary.counts.rh }} · L {{ postResult.summary.counts.lh }}<template v-if="postResult.summary.counts.backing > 0"> · B {{ postResult.summary.counts.backing }}</template>
            </span>
          </template>
          <span class="stat-chip" :title="`${t('transcription.statAudioDuration')}: ${durationSeconds.toFixed(1)}s • ${t('transcription.statProcessingTime')}: ${elapsedSeconds.toFixed(1)}s`">
            <i class="fas fa-clock" aria-hidden="true"></i>{{ formatClock(durationSeconds) }}
          </span>
        </div>

        <BaseButton variant="secondary" @click="showHelp">
          {{ t('play.help') }}
        </BaseButton>
      </div>
    </header>

    <div class="studio-layout">
      <!-- LEFT CONTROL PANEL -->
      <aside class="control-sidebar">
        <section class="dropzone" :class="{ 'has-file': file, busy: isBusy }" @dragover.prevent @drop="onDrop">
          <label class="dropzone-label">
            <input type="file" accept=".wav,.mp3,.flac,.ogg,.oga,.opus,.m4a,.aac,.webm,.weba,.aif,.aiff,.mp4,audio/*" @change="onFileChange" :disabled="isBusy" />
            <i class="fas fa-file-audio dropzone-icon" aria-hidden="true"></i>
            <template v-if="!file">
              <strong>{{ t('transcription.dropzoneChoose') }}</strong>
              <span>{{ t('transcription.dropzoneHint') }}</span>
            </template>
            <template v-else>
              <strong class="file-name">{{ file.name }}</strong>
              <span>{{ t('transcription.dropzoneSelected', { size: (file.size / 1024 / 1024).toFixed(2) }) }}</span>
            </template>
          </label>
        </section>

        <div class="primary-actions">
          <BaseButton class="primary-button" variant="primary" :disabled="!file || isBusy" @click="runTranscription">
            <i class="fas fa-wave-square"></i>
            <span v-if="!isBusy">{{ t('transcription.transcribeBtn') }}</span>
            <span v-else>{{ t('transcription.processingBtn') }}</span>
          </BaseButton>
        </div>

        <section class="postprocess-panel">
          <label class="postprocess-toggle">
            <input v-model="enablePostProcess" type="checkbox" :disabled="isBusy" />
            <strong>{{ t('transcription.postProcessEnable') }}</strong>
          </label>

          <div v-if="enablePostProcess" class="options-grid">
            <label class="opt-field">
              <span>{{ t('transcription.handSize') }}</span>
              <select v-model="handSize" :disabled="isBusy">
                <option v-for="s in HAND_SIZE_PRESETS" :key="s" :value="s">{{ formatHandSizeLabel(s) }}</option>
              </select>
            </label>

            <label class="opt-field">
              <span>{{ t('transcription.splitMode') }}</span>
              <select v-model="splitMode" :disabled="isBusy">
                <option value="overflow">{{ t('transcription.splitModeOverflow') }}</option>
                <option value="balanced">{{ t('transcription.splitModeBalanced') }}</option>
                <option value="light">{{ t('transcription.splitModeLight') }}</option>
              </select>
            </label>

            <label class="opt-field">
              <span>{{ t('transcription.timeSignature') }}</span>
              <select v-model="selectedTimeSignature" :disabled="isBusy">
                <option v-for="sig in TRANSKUN_TIME_SIGNATURES" :key="sig" :value="sig">{{ sig }}</option>
              </select>
            </label>

            <label class="opt-field">
              <span>{{ t('transcription.bpmAuto') }}</span>
              <input v-model.number="manualBpm" type="number" min="0" max="300" step="1" :disabled="isBusy" />
            </label>

            <label class="opt-field opt-field-wide">
              <span>{{ t('transcription.keySignature') }}</span>
              <select v-model="selectedKey" :disabled="isBusy">
                <option v-for="k in TRANSKUN_KEY_OPTIONS" :key="k" :value="k">
                  {{ k === 'auto' ? t('transcription.keyAuto') : formatTranskunKeyOption(k) }}
                </option>
              </select>
            </label>

            <label class="opt-field">
              <span>{{ t('transcription.scoreVersion') }}</span>
              <select v-model="includeBackingInScore" :disabled="isBusy">
                <option :value="false">{{ t('transcription.scoreDuo') }}</option>
                <option :value="true">{{ t('transcription.scoreFull') }}</option>
              </select>
            </label>

            <label class="opt-field">
              <span>{{ t('transcription.notationStyle') }}</span>
              <select v-model="notationStyle" :disabled="isBusy">
                <option value="readable">{{ t('transcription.notationReadable') }}</option>
                <option value="original">{{ t('transcription.notationOriginal') }}</option>
              </select>
            </label>

            <label class="opt-check opt-field-wide">
              <input v-model="restoreOctaves" type="checkbox" :disabled="isBusy" />
              <span>{{ t('transcription.restoreOctaves') }}</span>
            </label>
          </div>

          <BaseButton
            v-if="hasPreviewData"
            class="secondary-action-btn"
            variant="secondary"
            :disabled="isBusy"
            @click="rerenderFromSettings"
          >
            <i class="fas fa-rotate-right"></i>
            {{ t('transcription.rerenderBtn') }}
          </BaseButton>
        </section>

        <section v-if="hasPreviewData" class="download-panel">
          <div class="download-grid">
            <a v-if="quantizedMidiUrl" class="download-button primary-dl" :href="quantizedMidiUrl" :download="`${baseFilename}-quantized.mid`" @click="onDownloadClick">
              <i class="fas fa-download" aria-hidden="true"></i> {{ t('transcription.downloadQuantizedMidi') }}
            </a>
            <a v-if="musicXmlUrl" class="download-button" :href="musicXmlUrl" :download="`${baseFilename}.musicxml`" @click="onDownloadClick">
              <i class="fas fa-download" aria-hidden="true"></i> {{ t('transcription.downloadMusicXml') }}
            </a>
            <a v-if="splitMidiUrl" class="download-button" :href="splitMidiUrl" :download="`${baseFilename}-split.mid`" @click="onDownloadClick">
              <i class="fas fa-download" aria-hidden="true"></i> {{ t('transcription.downloadSplitMidi') }}
            </a>
            <a v-if="rawMidiUrl" class="download-button subtle-dl" :href="rawMidiUrl" :download="`${baseFilename}.mid`" @click="onDownloadClick">
              <i class="fas fa-download" aria-hidden="true"></i> {{ t('transcription.downloadRawMidi') }}
            </a>
          </div>
        </section>
      </aside>

      <!-- RIGHT PREVIEW WORKSPACE -->
      <main class="preview-workspace">
        <div v-if="isBusy || status === 'error' || !hasPreviewData || !previewReady" class="preview-empty">
          <div v-if="status === 'idle' && !logLines.length" class="empty-card">
            <i class="fas fa-music" aria-hidden="true"></i>
            <strong>{{ t('transcription.previewEmptyTitle') }}</strong>
            <span>{{ t('transcription.previewEmptyHint') }}</span>
          </div>

          <div v-else class="progress-card">
            <div class="progress-card-header">
              <i
                class="fas"
                :class="status === 'error' ? 'fa-triangle-exclamation status-error-icon' : isBusy ? 'fa-spinner fa-spin' : 'fa-circle-check'"
                aria-hidden="true"
              ></i>
              <strong>{{ status === 'error' ? t('transcription.errorOccurred') : (stageLabel || t('transcription.processingBtn')) }}</strong>
            </div>

            <template v-if="isBusy || segTotal > 0">
              <div class="piano-progress">
                <div class="piano-progress-fill" :style="{ width: progressPercent + '%' }"></div>
              </div>
              <div class="progress-meta">
                <span v-if="segTotal > 0">{{ progressPercent }}% ({{ segDone }}/{{ segTotal }})</span>
                <span>
                  {{ elapsedSeconds.toFixed(1) }}s<template v-if="transcribeMetrics"> · {{ transcribeMetrics.speedLabel }} · {{ transcribeMetrics.remainingLabel }}</template>
                </span>
              </div>
            </template>

            <div v-if="status === 'error'" class="error-block">
              <p>{{ errorMessage }}</p>
            </div>

            <div v-if="logLines.length || errorMessage" class="process-log-box">
              <div class="process-log-header">
                <span>Log ({{ logLines.length }})</span>
                <button type="button" class="copy-log-btn" @click="copyFullLog">
                  <i class="fas fa-copy" aria-hidden="true"></i>
                  {{ t('transcription.copyLog') }}
                </button>
              </div>
              <pre ref="logPreRef" class="process-log">{{ logLines.join('\n') }}</pre>
            </div>
          </div>
        </div>

        <template v-else>
          <div class="preview-toolbar">
            <div class="toolbar-group transport-group">
              <button type="button" class="tb-btn tb-play" :title="previewPlaying ? t('freePlay.stopPlayback') : t('freePlay.startPlayback')" @click="togglePreviewPlay">
                <i :class="previewPlaying ? 'fas fa-pause' : 'fas fa-play'"></i>
              </button>
              <button type="button" class="tb-btn" :title="t('freePlay.rewindToStart')" @click="restartPreview">
                <i class="fas fa-backward-step"></i>
              </button>
              <span class="time-readout">{{ formatClock(previewCurrentSec) }} / {{ formatClock(previewDurationSec) }}</span>
            </div>

            <input
              class="seek-slider"
              type="range"
              min="0"
              max="1000"
              :value="previewProgressPermille"
              @input="onSeekSliderInput"
            />

            <div class="toolbar-group">
              <select class="speed-select" :value="previewSpeed" @change="onSpeedChange">
                <option v-for="sp in SPEED_OPTIONS" :key="sp" :value="sp">{{ sp }}%</option>
              </select>

              <div v-if="hasPreviewMusicXml" class="view-segmented" role="group">
                <button type="button" class="seg-btn" :class="{ active: effectiveViewMode === 'both' }" @click="viewMode = 'both'">
                  {{ t('transcription.viewBoth') }}
                </button>
                <button type="button" class="seg-btn" :class="{ active: effectiveViewMode === 'sheet' }" @click="viewMode = 'sheet'">
                  {{ t('transcription.viewSheet') }}
                </button>
                <button type="button" class="seg-btn" :class="{ active: effectiveViewMode === 'roll' }" @click="viewMode = 'roll'">
                  {{ t('transcription.viewRoll') }}
                </button>
              </div>
            </div>
          </div>

          <div class="preview-body">
            <div
              v-if="effectiveViewMode !== 'roll' && hasPreviewMusicXml"
              class="sheet-section"
              :class="{ 'sheet-only': effectiveViewMode === 'sheet' }"
            >
              <SheetMusicPanel :expanded="effectiveViewMode === 'sheet'" :hide-expand="true" />
            </div>

            <div
              v-if="effectiveViewMode !== 'sheet'"
              ref="stageContainerRef"
              class="roll-stage"
            >
              <div class="roll-wrapper">
                <PianoRoll />
              </div>
              <div class="keyboard-wrapper" :style="{ '--keyboard-height': `${keyboardHeight}px` }">
                <PianoKeyboard />
              </div>
            </div>
          </div>
        </template>
      </main>
    </div>

    <FreePlayTrackEditorDialog
      :show="showMidiEditor"
      :external-tracks="editorTracks"
      :external-bpm="editorBpm"
      :external-time-signature="editorTimeSignature"
      :external-active-track-id="editorTracks[0]?.id ?? null"
      :save-label="t('transcription.saveAndRerender')"
      @save-external="handleMidiEditorSave"
      @close="showMidiEditor = false"
    />
  </div>
</template>

<style scoped>
.transcription-studio {
  display: flex;
  flex-direction: column;
  height: var(--app-viewport-height, 100dvh);
  background: var(--color-bg-primary);
  overflow: hidden;
}

.topbar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  padding: 8px 16px;
  background: var(--color-bg-header);
  border-bottom: 1px solid var(--color-border-subtle);
  flex-shrink: 0;
  z-index: 10;
}

.topbar-left,
.topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.topbar-left {
  justify-self: start;
}

.topbar-right {
  justify-self: end;
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: 4px;
  flex-wrap: nowrap;
}

.icon-action-btn {
  height: 32px;
  padding: 0 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 8px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-card);
  color: var(--color-text-primary);
  font-size: 0.8rem;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  position: relative;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.icon-action-btn:hover:not(:disabled) {
  background: var(--color-bg-card-hover);
  border-color: var(--color-accent-blue, #38bdf8);
}

.icon-action-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.icon-action-btn.icon-action-primary {
  background: var(--color-btn-primary-bg);
  border-color: var(--color-btn-primary-bg);
  color: var(--color-btn-primary-text);
}

.icon-action-btn.icon-action-primary:hover:not(:disabled) {
  background: var(--color-btn-primary-hover);
  border-color: var(--color-btn-primary-hover);
  color: var(--color-btn-primary-text);
}

.icon-action-btn.has-edits::after {
  content: '';
  position: absolute;
  top: 4px;
  right: 4px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #f59e0b;
}

.icon-action-btn.is-saved {
  border-color: rgba(16, 185, 129, 0.6);
  color: #10b981;
}

.topbar-stats {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
  overflow: hidden;
}

.stat-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--color-bg-primary);
  border: 1px solid var(--color-border-subtle);
  color: var(--color-text-secondary);
  font-size: 0.74rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.stat-chip i {
  font-size: 0.68rem;
  color: var(--color-accent-blue, #38bdf8);
}

.title {
  margin: 0;
  justify-self: center;
  font-size: 1.05rem;
  color: var(--color-text-primary);
  white-space: nowrap;
}

.studio-layout {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 350px minmax(0, 1fr);
  overflow: hidden;
}

/* LEFT SIDEBAR */
.control-sidebar {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  background: var(--color-bg-secondary);
  border-right: 1px solid var(--color-border-subtle);
  overflow-y: auto;
  min-height: 0;
}

.dropzone {
  border: 2px dashed var(--color-border-subtle);
  border-radius: 10px;
  padding: 18px 12px;
  text-align: center;
  transition: border-color 0.2s ease, background 0.2s ease;
  background: var(--color-bg-primary);
}

.dropzone:hover,
.dropzone.has-file {
  border-color: var(--color-accent-blue, #38bdf8);
  background: var(--color-bg-card-hover, rgba(255, 255, 255, 0.04));
}

.dropzone.busy {
  opacity: 0.6;
  pointer-events: none;
}

.dropzone-label {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.dropzone-label input {
  display: none;
}

.dropzone-icon {
  font-size: 1.4rem;
  color: var(--color-accent-blue, #38bdf8);
  margin-bottom: 2px;
}

.dropzone-label strong {
  font-size: 0.9rem;
  color: var(--color-text-primary);
}

.file-name {
  word-break: break-all;
}

.dropzone-label span {
  font-size: 0.78rem;
  color: var(--color-text-secondary);
}

.primary-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.primary-button {
  width: 100%;
  padding: 11px 14px;
  font-size: 0.95rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}

.secondary-action-btn {
  width: 100%;
  padding: 8px 12px;
  font-size: 0.88rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.reset-edits-link {
  align-self: center;
  background: none;
  border: none;
  color: var(--color-text-secondary);
  font-size: 0.78rem;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.reset-edits-link:hover {
  color: var(--color-text-primary);
}

.progress-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.piano-progress {
  height: 7px;
  border-radius: 4px;
  background: var(--color-bg-primary);
  overflow: hidden;
  border: 1px solid var(--color-border-subtle);
}

.piano-progress-fill {
  height: 100%;
  background: var(--color-accent-blue, #38bdf8);
  transition: width 0.2s ease;
}

.stage-label {
  font-size: 0.78rem;
  color: var(--color-text-secondary);
  margin: 0;
}

.log-details {
  font-size: 0.76rem;
  color: var(--color-text-secondary);
}

.log-details summary {
  cursor: pointer;
  user-select: none;
}

.log {
  margin: 6px 0 0;
  background: var(--color-bg-primary);
  border: 1px solid var(--color-border-subtle);
  border-radius: 8px;
  padding: 8px 10px;
  font-family: monospace;
  font-size: 0.74rem;
  line-height: 1.5;
  color: var(--color-text-secondary);
  max-height: 140px;
  overflow-y: auto;
  white-space: pre-wrap;
}

.error-block {
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.3);
  border-radius: 8px;
  padding: 10px 12px;
  color: #ef4444;
  font-size: 0.82rem;
}

.error-block strong {
  display: block;
  margin-bottom: 4px;
}

.error-block p {
  margin: 0;
}

.postprocess-panel {
  background: var(--color-bg-primary);
  border: 1px solid var(--color-border-subtle);
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.postprocess-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  color: var(--color-text-primary);
  font-size: 0.88rem;
}

.postprocess-toggle input {
  width: 15px;
  height: 15px;
}

.options-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.opt-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 0.74rem;
  color: var(--color-text-secondary);
  min-width: 0;
}

.opt-field-wide {
  grid-column: 1 / -1;
}

.opt-field select,
.opt-field input {
  width: 100%;
  box-sizing: border-box;
  padding: 5px 7px;
  border-radius: 6px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-input);
  color: var(--color-text-primary);
  font-size: 0.82rem;
}

.opt-check {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 0.78rem;
  color: var(--color-text-primary);
  cursor: pointer;
}

.download-panel {
  padding-top: 4px;
}

.download-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.download-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  text-align: center;
  background: var(--color-bg-card);
  border: 1px solid var(--color-border-default);
  color: var(--color-text-primary);
  border-radius: 7px;
  padding: 7px 8px;
  font-size: 0.76rem;
  font-weight: 600;
  text-decoration: none;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.download-button:hover {
  background: var(--color-bg-card-hover);
  border-color: var(--color-accent-blue, #38bdf8);
}

.download-button.primary-dl {
  background: rgba(16, 185, 129, 0.22);
  border-color: rgba(16, 185, 129, 0.55);
}

.download-button.subtle-dl {
  opacity: 0.85;
}

/* RIGHT PREVIEW WORKSPACE */
.preview-workspace {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--color-bg-primary);
  overflow: hidden;
}

.preview-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.empty-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  color: var(--color-text-secondary);
  text-align: center;
  max-width: 360px;
}

.empty-card i {
  font-size: 2.2rem;
  color: var(--color-accent-blue, #38bdf8);
  opacity: 0.85;
}

.empty-card strong {
  color: var(--color-text-primary);
  font-size: 1rem;
}

.empty-card span {
  font-size: 0.86rem;
}

.progress-card {
  width: 100%;
  max-width: 680px;
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border-subtle);
  border-radius: 14px;
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.progress-card-header {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 0.98rem;
  color: var(--color-text-primary);
}

.progress-card-header i {
  font-size: 1.1rem;
  color: var(--color-accent-blue, #38bdf8);
}

.status-error-icon {
  color: #ef4444 !important;
}

.progress-meta {
  display: flex;
  justify-content: space-between;
  font-size: 0.78rem;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.process-log-box {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--color-border-subtle);
  border-radius: 8px;
  background: var(--color-bg-primary);
  overflow: hidden;
}

.process-log-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 6px 10px;
  font-size: 0.75rem;
  color: var(--color-text-secondary);
  border-bottom: 1px solid var(--color-border-subtle);
}

.copy-log-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 6px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-card);
  color: var(--color-text-primary);
  font-size: 0.74rem;
  cursor: pointer;
}

.copy-log-btn:hover {
  background: var(--color-bg-card-hover);
  border-color: var(--color-accent-blue, #38bdf8);
}

.process-log {
  margin: 0;
  padding: 10px 12px;
  box-sizing: border-box;
  font-family: monospace;
  font-size: 0.76rem;
  line-height: 1.5;
  color: var(--color-text-secondary);
  height: calc(10 * 1.5em + 20px);
  min-height: calc(10 * 1.5em + 20px);
  overflow-y: auto;
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
}

.preview-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 12px;
  background: var(--color-bg-header);
  border-bottom: 1px solid var(--color-border-subtle);
  flex-shrink: 0;
  flex-wrap: wrap;
}

.toolbar-group {
  display: flex;
  align-items: center;
  gap: 6px;
}

.tb-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-card);
  color: var(--color-text-primary);
  font-size: 0.8rem;
  cursor: pointer;
}

.tb-btn:hover:not(:disabled) {
  background: var(--color-bg-card-hover);
  border-color: var(--color-accent-blue, #38bdf8);
}

.tb-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.tb-play {
  min-width: 34px;
  justify-content: center;
}

.tb-edit {
  font-weight: 600;
}

.time-readout {
  font-size: 0.78rem;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.seek-slider {
  flex: 1 1 140px;
  min-width: 100px;
  accent-color: var(--color-accent-blue, #38bdf8);
  cursor: pointer;
}

.speed-select {
  height: 30px;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-input);
  color: var(--color-text-primary);
  font-size: 0.8rem;
}

.view-segmented {
  display: inline-flex;
  border: 1px solid var(--color-border-default);
  border-radius: 6px;
  overflow: hidden;
}

.seg-btn {
  height: 28px;
  padding: 0 9px;
  border: none;
  border-right: 1px solid var(--color-border-default);
  background: var(--color-bg-card);
  color: var(--color-text-secondary);
  font-size: 0.76rem;
  cursor: pointer;
}

.seg-btn:last-child {
  border-right: none;
}

.seg-btn.active {
  background: var(--color-accent-blue, #38bdf8);
  color: #0b1120;
  font-weight: 600;
}

.edited-pill {
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(245, 158, 11, 0.2);
  border: 1px solid rgba(245, 158, 11, 0.5);
  color: #f59e0b;
  font-size: 0.7rem;
  font-weight: 600;
}

.preview-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.sheet-section {
  flex-shrink: 0;
  position: relative;
  z-index: 20;
  border-bottom: 1px solid var(--color-border-subtle);
  overflow: visible;
}

.sheet-section.sheet-only {
  flex: 1;
  max-height: none;
  border-bottom: none;
  display: flex;
  flex-direction: column;
}

.sheet-section.sheet-only :deep(.sheet-panel) {
  flex: 1;
  height: 100%;
}

.roll-stage {
  flex: 1;
  min-height: 0;
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.roll-wrapper {
  flex: 1;
  min-height: 0;
  position: relative;
  overflow: hidden;
}

.keyboard-wrapper {
  flex-shrink: 0;
  height: var(--keyboard-height, 132px);
}

@media (max-width: 1180px) {
  .topbar {
    display: flex;
    justify-content: space-between;
  }

  .title {
    display: none;
  }
}

@media (max-width: 960px) {
  .topbar {
    display: flex;
    flex-wrap: wrap;
  }

  .topbar-stats {
    flex-wrap: wrap;
  }

  .studio-layout {
    grid-template-columns: 1fr;
    grid-template-rows: auto minmax(380px, 1fr);
    overflow-y: auto;
  }

  .control-sidebar {
    border-right: none;
    border-bottom: 1px solid var(--color-border-subtle);
    overflow-y: visible;
  }

  .preview-workspace {
    min-height: 420px;
  }
}
</style>
