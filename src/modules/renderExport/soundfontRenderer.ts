import { DEFAULT_INSTRUMENT_PROGRAM } from '../audio/gmInstrumentCatalog'
import { computeReverbBusGains } from '../audio/sampleAudioSettings'
import {
  buildConfiguredRoomIR,
  createStereoChorusBus,
  sharedSoundFontEngine,
  syncEqChainNodes,
} from '../audio/soundfontEngine'
import { SF2MultiSynth, type MultiProgramOfflineNote } from '../audio/sf2Synth'
import { getEffectiveTrackVolume } from '../game/trackProperties'
import type { RenderExportRequest } from './exportTypes'
import {
  type OfflineAudioRenderResult,
  createAudioBufferLike,
  renderEndUs,
  renderStartUs,
  visibleTracks,
} from './offlineAudioRenderer'

type OfflineAudioContextConstructor = typeof OfflineAudioContext

export interface RenderOfflineAudioOptions {
  onProgress?: (progress: number) => void
}

export async function renderOfflineAudio(
  request: RenderExportRequest,
  options: RenderOfflineAudioOptions = {},
): Promise<OfflineAudioRenderResult> {
  const OfflineContext = globalThis.OfflineAudioContext
    ?? (globalThis as typeof globalThis & { webkitOfflineAudioContext?: OfflineAudioContextConstructor }).webkitOfflineAudioContext
  if (!OfflineContext) throw new Error('OfflineAudioContext is not available.')

  const startUs = renderStartUs(request)
  const endUs = renderEndUs(request)
  const durationSec = Math.max(0.1, (endUs - startUs) / 1_000_000)
  const sampleRate = 48_000
  const totalSamples = Math.max(1, Math.ceil(durationSec * sampleRate))
  const offlineCtx = new OfflineContext(2, totalSamples, sampleRate)

  const selection = sharedSoundFontEngine.getSelection()
  const cfg = sharedSoundFontEngine.getSampleAudioConfig()

  const tracks = new Map(visibleTracks(request).map(track => [track.trackId, track]))
  const sortedNotes = request.scene.notes
    .filter(note => tracks.has(note.trackId) && note.endUs >= startUs && note.startUs <= endUs)
    .sort((a, b) => a.startUs - b.startUs || a.noteId - b.noteId)

  const sf2 = new SF2MultiSynth()
  const loaded = await sf2.loadFont(null, selection.fontId, selection.presetMode, selection.presetKey)
  if (!loaded) {
    throw new Error('Failed to load SoundFont for offline audio rendering.')
  }

  const requiredPresets = new Map<string, { program: number; bank: number }>()
  for (const note of sortedNotes) {
    const track = tracks.get(note.trackId)
    if (!track) continue
    const program = track.instrumentProgram ?? DEFAULT_INSTRUMENT_PROGRAM
    const bank = 0
    const key = `${bank}:${program}`
    if (!requiredPresets.has(key)) requiredPresets.set(key, { program, bank })
  }

  const presetList = [...requiredPresets.values()]
  let hydratedCount = 0
  await Promise.all(presetList.map(async (item) => {
    await sf2.ensurePresetHydrated(offlineCtx, item.program, item.bank, true)
    hydratedCount += 1
    options.onProgress?.(0.15 * (hydratedCount / Math.max(1, presetList.length)))
  }))

  const offlineNotes: MultiProgramOfflineNote[] = []
  for (const note of sortedNotes) {
    const track = tracks.get(note.trackId)
    if (!track) continue
    const trackScale = getEffectiveTrackVolume(track) / 100
    if (trackScale <= 0) continue

    const noteStartSec = Math.max(0, (note.startUs - startUs) / 1_000_000)
    const noteEndSec = Math.min(durationSec, (note.endUs - startUs) / 1_000_000)
    if (noteStartSec >= durationSec || noteEndSec <= 0) continue

    offlineNotes.push({
      timeSec: noteStartSec,
      midi: note.noteId,
      durationSec: Math.max(0.03, noteEndSec - noteStartSec),
      velocity: Math.max(0.04, Math.min(1, (note.velocity || 80) / 127)),
      program: track.instrumentProgram ?? DEFAULT_INSTRUMENT_PROGRAM,
      bank: 0,
      volumeScale: trackScale,
      staccato: false,
      dynamics: 1.0,
      pedalSustain: 0,
      pedalSoft: 0,
    })
  }

  const mixBuf = offlineCtx.createBuffer(2, totalSamples, sampleRate)
  const revMixBuf = offlineCtx.createBuffer(2, totalSamples, sampleRate)
  const chorusMixBuf = offlineCtx.createBuffer(2, totalSamples, sampleRate)
  const chL = chorusMixBuf.getChannelData(0)
  const chR = chorusMixBuf.getChannelData(1)

  await sf2.renderOfflineMix(
    offlineNotes,
    mixBuf.getChannelData(0),
    mixBuf.getChannelData(1),
    durationSec,
    sampleRate,
    undefined,
    {
      transpose: cfg.transpose,
      detuneCents: cfg.detuneCents,
      pedalEnabled: cfg.pedalEnabled,
      softPedalStrength: cfg.softPedalStrength,
      releaseScale: cfg.releaseSec / 0.45,
      velocityCurve: cfg.velocityCurve,
      velocityCompensation: cfg.velocityCompensation,
      outReverbL: revMixBuf.getChannelData(0),
      outReverbR: revMixBuf.getChannelData(1),
      outChorusL: chL,
      outChorusR: chR,
      onProgress: (fraction) => {
        options.onProgress?.(0.15 + fraction * 0.75)
      },
    },
  )

  const comp = offlineCtx.createDynamicsCompressor()
  comp.threshold.value = -6
  comp.knee.value = 12
  comp.ratio.value = 2.2
  comp.attack.value = 0.004
  comp.release.value = 0.16

  const warmthEQ = offlineCtx.createBiquadFilter()
  warmthEQ.type = 'lowshelf'
  warmthEQ.frequency.value = 190
  warmthEQ.gain.value = 2.4

  const { dryGain, wetGain } = computeReverbBusGains(cfg)
  const outputGain = Math.max(0, Math.min(2, request.outputVolume / 100))

  const masterGain = offlineCtx.createGain()
  masterGain.gain.value = 0.72 * Math.pow(10, cfg.gainDb / 20) * outputGain
  const dryBus = offlineCtx.createGain()
  dryBus.gain.value = dryGain
  const reverbBus = offlineCtx.createGain()
  reverbBus.gain.value = 1.0

  const reverbLowCut = offlineCtx.createBiquadFilter()
  reverbLowCut.type = 'highpass'
  reverbLowCut.frequency.value = cfg.reverbLowCutHz
  reverbLowCut.Q.value = 0.707
  const reverbHighCut = offlineCtx.createBiquadFilter()
  reverbHighCut.type = 'lowpass'
  reverbHighCut.frequency.value = cfg.reverbHighCutHz
  reverbHighCut.Q.value = 0.707

  const convolver = offlineCtx.createConvolver()
  convolver.buffer = buildConfiguredRoomIR(offlineCtx, cfg)
  const reverbWetGain = offlineCtx.createGain()
  reverbWetGain.gain.value = wetGain

  const eqInputBus = offlineCtx.createGain()
  eqInputBus.gain.value = 1.0

  dryBus.connect(eqInputBus)
  reverbBus.connect(reverbLowCut)
  reverbLowCut.connect(reverbHighCut)
  reverbHighCut.connect(convolver)
  convolver.connect(reverbWetGain)
  reverbWetGain.connect(eqInputBus)

  syncEqChainNodes(offlineCtx, eqInputBus, warmthEQ, cfg)
  warmthEQ.connect(comp)
  comp.connect(masterGain)
  masterGain.connect(offlineCtx.destination)

  const mixSrc = offlineCtx.createBufferSource()
  mixSrc.buffer = mixBuf
  mixSrc.connect(dryBus)
  mixSrc.start(0)

  const revSrc = offlineCtx.createBufferSource()
  revSrc.buffer = revMixBuf
  revSrc.connect(reverbBus)
  revSrc.start(0)

  let hasChorusSignal = false
  for (let i = 0; i < chL.length; i += 64) {
    if (chL[i] !== 0 || chR[i] !== 0) {
      hasChorusSignal = true
      break
    }
  }
  if (hasChorusSignal) {
    const offlineChorus = createStereoChorusBus(offlineCtx, eqInputBus)
    const chorusSrc = offlineCtx.createBufferSource()
    chorusSrc.buffer = chorusMixBuf
    chorusSrc.connect(offlineChorus.input)
    chorusSrc.start(0)
  }

  const rendered = await offlineCtx.startRendering()
  options.onProgress?.(1)
  return {
    audioBuffer: createAudioBufferLike([
      rendered.getChannelData(0),
      rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : rendered.getChannelData(0),
    ]),
    sampleRate,
  }
}
