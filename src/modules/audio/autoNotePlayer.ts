import type { MidiDeviceInfo } from '../midi/webMidi'
import { isWebMidiSupported, requestMidiAccess, sendControlChange, sendNote, sendProgramChange } from '../midi/webMidi'
import type { Hand, PlaySession, SessionNote } from '../game/playSession'
import { getEffectiveTrackVolume, getNoteRenderLayerPriority, isTrackVisible, type TrackProperties } from '../game/trackProperties'
import type { MusicOutputDeviceConfig } from '../../types/settings'
import { isHiddenMidiOutputDevice } from '../settings/musicDevices'
import { SimpleSynth } from './simpleSynth'
import { handMatches, isNoteInKeyboardRange } from '../game/hitDetection'
import { getInstrumentByProgram } from './gmInstrumentCatalog'
import { addActivePlaybackCounter, isPlaybackProfilerEnabled, setActivePlaybackGauge } from '../perf/playbackProfiler'

type MidiAccess = Awaited<ReturnType<typeof requestMidiAccess>>
interface ActivePitchEntry { id: string; hand: Hand; trackId: number }

export interface ExternalMidiOutputTarget {
  id: string
  config: MusicOutputDeviceConfig
}

export interface MusicOutputRoutingConfig {
  builtInSynth: MusicOutputDeviceConfig
  midiOutputs: ExternalMidiOutputTarget[]
}

interface ActiveMidiTargetState {
  id: string
  name: string
  config: MusicOutputDeviceConfig
  sentPrograms: Map<number, number>
  localControlDisabled: boolean
}

interface SentTargetNote {
  targetId: string
  noteId: number
  channel: number
}

const DEFAULT_SYNTH_MASTER_VOLUME = 0.72
const AUTO_OUTPUT_ECHO_WINDOW_MS = 250
const CROSS_PORT_ECHO_WINDOW_MS = 180
const MELODIC_MIDI_CHANNELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15] as const

export function getMelodicMidiChannel(trackIndex: number): number {
  const safeIndex = Math.max(0, Math.floor(trackIndex))
  return MELODIC_MIDI_CHANNELS[safeIndex % MELODIC_MIDI_CHANNELS.length]
}

function resolveKeyLightChannel(config: MusicOutputDeviceConfig, sourceChannel: number): number | null {
  if (config.keyLights === 'off') return null
  if (typeof config.keyLights === 'number') return config.keyLights
  return config.midiChannel === 'all' ? sourceChannel : config.midiChannel
}

function lowerBoundStart(notes: SessionNote[], startUs: number) {
  let lo = 0
  let hi = notes.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (notes[mid].start < startUs) lo = mid + 1
    else hi = mid
  }
  return lo
}

function notesSortedByStart(notes: SessionNote[]) {
  for (let index = 1; index < notes.length; index += 1) {
    if (notes[index].start < notes[index - 1].start) return false
  }
  return true
}

function maxNoteDurationUs(notes: SessionNote[]) {
  let maxDuration = 0
  for (const note of notes) maxDuration = Math.max(maxDuration, note.end - note.start)
  return maxDuration
}

export class AutoNotePlayer {
  private active = new Map<string, SessionNote>()
  private activeByPitch = new Map<number, ActivePitchEntry[]>()
  private activeKeyLights = new Map<string, { note: SessionNote; pitch: number }>()
  private manualVoices = new Map<string, { noteId: number; channel: number }>()
  private synth = new SimpleSynth()
  private midiAccess: MidiAccess = null
  private midiOutputId = ''
  private usingSynth = false
  private alsoUseSynth = false
  private zeroVolumeKeyLights = false
  private midiVolumeScale = 1
  private sentPrograms = new Map<number, number>()
  private routing: MusicOutputRoutingConfig | null = null
  private midiTargets: ActiveMidiTargetState[] = []
  private targetManualVoices = new Map<string, SentTargetNote[]>()
  private targetActiveNotes = new Map<string, SentTargetNote[]>()
  private recentAutoMidiOn = new Map<number, Array<{ velocity: number; sentAtMs: number; targetName: string }>>()
  private suppressedAutoEchoCount = new Map<number, number>()
  private metronomeTimers = new Set<ReturnType<typeof setTimeout>>()
  private sessionState: {
    session: PlaySession
    notes: SessionNote[]
    nextStartIndex: number
    nextControlChangeIndex: number
    maxDurationUs: number
    sortedByStart: boolean
    key: string
    lastUs: number
  } | null = null

  async configure(
    outputId: string,
    options?: {
      zeroVolumeKeyLights?: boolean
      alsoUseSynth?: boolean
      routing?: MusicOutputRoutingConfig
      midiAccess?: MidiAccess
    },
  ) {
    this.restoreLocalControl()
    for (const voiceId of [...this.manualVoices.keys()]) this.noteOffVoice(voiceId)
    for (const voiceId of [...this.targetManualVoices.keys()]) this.noteOffVoiceExternal(voiceId)
    this.clearKeyLights()
    this.recentAutoMidiOn.clear()
    this.suppressedAutoEchoCount.clear()

    if (options?.routing) {
      const routing = options.routing
      this.routing = {
        builtInSynth: { ...routing.builtInSynth },
        midiOutputs: routing.midiOutputs.map(entry => ({ id: entry.id, config: { ...entry.config } })),
      }
      const needsMidi = this.routing.midiOutputs.some(entry => entry.config.enabled && entry.id.trim())
      this.midiAccess = options.midiAccess !== undefined
        ? options.midiAccess
        : needsMidi && isWebMidiSupported()
          ? await requestMidiAccess()
          : null

      const targets: ActiveMidiTargetState[] = []
      const seenIds = new Set<string>()
      for (const entry of this.routing.midiOutputs) {
        const id = entry.id.trim()
        if (!id || seenIds.has(id) || !entry.config.enabled) continue
        const port = this.midiAccess?.outputs.get(id)
        if (!port) continue
        const portName = port.name || id
        if (isHiddenMidiOutputDevice(portName)) continue
        seenIds.add(id)
        const target: ActiveMidiTargetState = {
          id,
          name: portName,
          config: { ...entry.config },
          sentPrograms: new Map<number, number>(),
          localControlDisabled: false,
        }
        if (target.config.preventLocalNotes) {
          sendControlChange(this.midiAccess, target.id, 122, 0, 0)
          target.localControlDisabled = true
        }
        targets.push(target)
      }
      this.midiTargets = targets
      this.midiOutputId = targets[0]?.id ?? ''
      this.usingSynth = this.routing.builtInSynth.enabled && targets.length === 0
      this.alsoUseSynth = this.routing.builtInSynth.enabled && targets.length > 0
      this.zeroVolumeKeyLights = targets.some(t => t.config.keyLights !== 'off')
      this.sentPrograms.clear()
      this.resetMasterVolume()
      if (this.routing.builtInSynth.enabled) await this.synth.start()
      return
    }

    this.routing = null
    this.midiTargets = []
    this.midiOutputId = outputId.trim()
    this.midiAccess = options?.midiAccess !== undefined
      ? options.midiAccess
      : this.midiOutputId && isWebMidiSupported()
        ? await requestMidiAccess()
        : null
    this.usingSynth = !this.midiOutputId || !this.midiAccess?.outputs.get(this.midiOutputId)
    this.alsoUseSynth = !this.usingSynth && (options?.alsoUseSynth ?? false)
    this.zeroVolumeKeyLights = !this.usingSynth && (options?.zeroVolumeKeyLights ?? false)
    this.sentPrograms.clear()
    this.resetMasterVolume()
    if (this.usingSynth || this.alsoUseSynth) await this.synth.start()
  }

  restoreLocalControl() {
    for (const target of this.midiTargets) {
      if (target.localControlDisabled) {
        sendControlChange(this.midiAccess, target.id, 122, 127, 0)
        target.localControlDisabled = false
      }
    }
  }

  getBuiltInSynthConfig(): MusicOutputDeviceConfig | null {
    return this.routing ? { ...this.routing.builtInSynth } : null
  }

  setMasterVolume(volume: number) {
    const clamped = Math.max(0, Math.min(1.5, volume))
    this.midiVolumeScale = clamped
    this.synth.setMasterVolume(clamped)
  }

  resetMasterVolume() {
    this.midiVolumeScale = 1
    this.synth.setMasterVolume(DEFAULT_SYNTH_MASTER_VOLUME)
  }

  preloadSessionInstruments(session: PlaySession | null | undefined) {
    if (!session || (!this.usingSynth && !this.alsoUseSynth)) return
    const entries: Array<{ program: number; bank?: number }> = []
    const trackBankMap = new Map<number, Set<number>>()
    for (const note of session.notes) {
      let banks = trackBankMap.get(note.trackId)
      if (!banks) {
        banks = new Set<number>()
        trackBankMap.set(note.trackId, banks)
      }
      banks.add(note.channel === 9 ? 128 : 0)
    }
    for (const track of session.tracks) {
      const banks = trackBankMap.get(track.trackId)
      if (!banks || banks.size === 0) {
        entries.push({ program: track.instrumentProgram ?? 0, bank: 0 })
      } else {
        for (const bank of banks) {
          entries.push({ program: track.instrumentProgram ?? 0, bank })
        }
      }
    }
    void this.synth.preloadPrograms(entries)
  }

  isUsingMidiOutput(): boolean {
    return !this.usingSynth && Boolean(this.midiOutputId && this.midiAccess?.outputs.get(this.midiOutputId))
  }

  noteOnVoice(voiceId: string, noteId: number, velocity = 80, instrumentProgram = 0, channel = 0, volumeScale = 1) {
    const safeVolumeScale = Math.max(0, Math.min(1, Number.isFinite(volumeScale) ? volumeScale : 1))
    if (safeVolumeScale <= 0) return
    if (this.manualVoices.has(voiceId)) this.noteOffVoice(voiceId)
    const safeChannel = Math.max(0, Math.min(15, Math.floor(channel)))
    const safeNoteId = Math.max(0, Math.min(127, Math.round(noteId)))
    const instrument = getInstrumentByProgram(instrumentProgram)
    this.manualVoices.set(voiceId, { noteId: safeNoteId, channel: safeChannel })

    const usingMidi = this.isUsingMidiOutput()
    if (!usingMidi || this.alsoUseSynth) {
      void this.synth.start().then(() => {
        if (!this.manualVoices.has(voiceId)) return
        const bank = safeChannel === 9 ? 128 : 0
        void this.synth.noteOn(voiceId, safeNoteId, velocity, instrument.program, safeVolumeScale, bank)
      })
    }
    if (!usingMidi) return
    const combinedScale = this.midiVolumeScale * safeVolumeScale
    if (combinedScale <= 0) return
    if (this.sentPrograms.get(safeChannel) !== instrument.program) {
      sendProgramChange(this.midiAccess, this.midiOutputId, safeChannel, instrument.program)
      this.sentPrograms.set(safeChannel, instrument.program)
    }
    const baseVelocity = velocity || 80
    const scaledVelocity = combinedScale === 1
      ? baseVelocity
      : Math.max(1, Math.min(127, Math.round(baseVelocity * combinedScale)))
    sendNote(this.midiAccess, this.midiOutputId, safeNoteId, scaledVelocity, true, safeChannel)
  }

  noteOffVoice(voiceId: string) {
    const entry = this.manualVoices.get(voiceId)
    if (!entry) return
    this.manualVoices.delete(voiceId)
    const usingMidi = this.isUsingMidiOutput()
    if (!usingMidi || this.alsoUseSynth) {
      this.synth.noteOff(voiceId)
    }
    if (!usingMidi) return
    const stillHeldOnChannel =
      [...this.manualVoices.values()].some(other => other.channel === entry.channel && other.noteId === entry.noteId) ||
      [...this.active.values()].some(other => (other.channel ?? 0) === entry.channel && other.noteId === entry.noteId)
    if (!stillHeldOnChannel) {
      sendNote(this.midiAccess, this.midiOutputId, entry.noteId, 0, false, entry.channel)
    }
  }

  noteOnVoiceExternal(
    voiceId: string,
    noteId: number,
    velocity = 80,
    instrumentProgram = 0,
    channel = 0,
    volumeScale = 1,
    options?: { isPercussion?: boolean; skipTargetName?: string },
  ) {
    const safeVolumeScale = Math.max(0, Math.min(1, Number.isFinite(volumeScale) ? volumeScale : 1))
    if (safeVolumeScale <= 0) return

    if (!this.routing) {
      if (this.isUsingMidiOutput()) {
        this.noteOnVoice(voiceId, noteId, velocity, instrumentProgram, channel, safeVolumeScale)
      }
      return
    }

    if (this.targetManualVoices.has(voiceId)) this.noteOffVoiceExternal(voiceId)
    const safeChannel = Math.max(0, Math.min(15, Math.floor(channel)))
    const safeNoteId = Math.max(0, Math.min(127, Math.round(noteId)))
    const instrument = getInstrumentByProgram(instrumentProgram)
    const sent: SentTargetNote[] = []
    const baseVelocity = velocity || 80

    for (const target of this.midiTargets) {
      if (!target.config.enabled || !target.config.myNotes) continue
      if (options?.isPercussion && !target.config.percussion) continue
      if (options?.skipTargetName && !target.config.preventLocalNotes && target.name === options.skipTargetName) {
        continue
      }
      const targetChannel = target.config.midiChannel === 'all' ? safeChannel : target.config.midiChannel
      const combinedScale = this.midiVolumeScale * safeVolumeScale * (target.config.volumeScale / 100)
      if (combinedScale <= 0) continue
      if ((targetChannel !== 9 || target.config.midiChannel !== 'all') && target.sentPrograms.get(targetChannel) !== instrument.program) {
        sendProgramChange(this.midiAccess, target.id, targetChannel, instrument.program)
        target.sentPrograms.set(targetChannel, instrument.program)
      }
      const scaledVelocity = Math.max(1, Math.min(127, Math.round(baseVelocity * combinedScale)))
      sendNote(this.midiAccess, target.id, safeNoteId, scaledVelocity, true, targetChannel)
      sent.push({ targetId: target.id, noteId: safeNoteId, channel: targetChannel })
    }

    if (sent.length > 0) {
      this.targetManualVoices.set(voiceId, sent)
    }
  }

  noteOffVoiceExternal(voiceId: string) {
    if (!this.routing) {
      this.noteOffVoice(voiceId)
      return
    }
    const entries = this.targetManualVoices.get(voiceId)
    if (!entries) return
    this.targetManualVoices.delete(voiceId)
    for (const entry of entries) {
      if (!this.isTargetNoteStillHeld(entry.targetId, entry.channel, entry.noteId)) {
        sendNote(this.midiAccess, entry.targetId, entry.noteId, 0, false, entry.channel)
      }
    }
  }

  playMetronomeClick(volume: number, accented: boolean) {
    if (!this.routing || volume <= 0) return
    const noteId = accented ? 76 : 77
    for (const target of this.midiTargets) {
      if (!target.config.enabled || !target.config.metronome) continue
      const channel = target.config.midiChannel === 'all' ? 9 : target.config.midiChannel
      const scale = (volume / 100) * (target.config.volumeScale / 100) * this.midiVolumeScale
      if (scale <= 0) continue
      const velocity = Math.max(1, Math.min(127, Math.round(110 * scale)))
      const targetId = target.id
      sendNote(this.midiAccess, targetId, noteId, velocity, true, channel)
      const timer = setTimeout(() => {
        this.metronomeTimers.delete(timer)
        sendNote(this.midiAccess, targetId, noteId, 0, false, channel)
      }, 60)
      this.metronomeTimers.add(timer)
    }
  }

  private isTargetNoteStillHeld(targetId: string, channel: number, noteId: number): boolean {
    for (const entries of this.targetActiveNotes.values()) {
      if (entries.some(e => e.targetId === targetId && e.channel === channel && e.noteId === noteId)) {
        return true
      }
    }
    for (const entries of this.targetManualVoices.values()) {
      if (entries.some(e => e.targetId === targetId && e.channel === channel && e.noteId === noteId)) {
        return true
      }
    }
    return false
  }

  private shouldAutoPlayNote(session: PlaySession, trackLookup: Map<number, TrackProperties>, note: SessionNote): boolean {
    const track = trackLookup.get(note.trackId)
    if (!track || track.mode === 'notPlayed' || track.mode === 'playedButHidden' || getEffectiveTrackVolume(track) <= 0) return false
    if (track.mode === 'youPlay' && !isTrackVisible(track)) return true
    if (session.mode === 'listen') return true
    if (track.mode === 'playedAutomatically') return true
    if (track.mode === 'youPlay' && note.hand === 'unknown') return true
    if (track.mode === 'youPlay' && !isNoteInKeyboardRange(note, session)) return true
    if (track.mode === 'youPlay' && session.handSelection !== 'both' && !handMatches(session.handSelection, note)) return true
    return false
  }

  tick(session: PlaySession) {
    if (!session.setupComplete) return
    const profileEnabled = isPlaybackProfilerEnabled()
    let scannedNotes = 0
    let activatedNotes = 0
    let deactivatedNotes = 0
    this.currentSession = session
    const trackLookup = new Map(session.tracks.map(track => [track.trackId, track]))
    const shouldAutoPlay = (note: SessionNote) => this.shouldAutoPlayNote(session, trackLookup, note)
    // Notes the player must play (youPlay + matching hand) — sent with velocity=0 as LED guides
    const shouldKeyLight = this.zeroVolumeKeyLights
      ? (note: SessionNote) => {
          const track = trackLookup.get(note.trackId)
          if (!track || track.mode !== 'youPlay' || !isTrackVisible(track)) return false
          if (note.hand === 'unknown') return false
          if (!isNoteInKeyboardRange(note, session)) return false
          if (session.mode === 'listen') return false
          // both-hands mode: guide both hands
          if (session.handSelection === 'both') return true
          // single-hand mode: guide only the hand being played
          return handMatches(session.handSelection, note)
        }
      : (_note: SessionNote) => false

    const autoKey = [
      session.mode,
      session.handSelection,
      session.fingeringVersion,
      session.keyboardRange ? `${session.keyboardRange.lowNote}:${session.keyboardRange.highNote}` : '',
      session.tracks.map(track => `${track.trackId}:${track.mode}:${track.role ?? ''}:${isTrackVisible(track) ? 1 : 0}:${getEffectiveTrackVolume(track)}`).join('|'),
    ].join('|')
    let state = this.sessionState
    if (!state || state.session !== session || state.notes !== session.notes || state.key !== autoKey || state.lastUs > session.currentUs) {
      state = {
        session,
        notes: session.notes,
        nextStartIndex: 0,
        nextControlChangeIndex: 0,
        maxDurationUs: maxNoteDurationUs(session.notes),
        sortedByStart: notesSortedByStart(session.notes),
        key: autoKey,
        lastUs: session.currentUs,
      }
      this.sessionState = state
    }

    if (!state.sortedByStart) {
      for (const note of session.notes) {
        scannedNotes += 1
        const wasActive = this.active.has(note.id)
        this.syncNote(session, note, shouldAutoPlay(note) && note.start <= session.currentUs && note.end > session.currentUs)
        const isActive = this.active.has(note.id)
        if (!wasActive && isActive) activatedNotes += 1
        else if (wasActive && !isActive) deactivatedNotes += 1
        this.syncKeyLight(note, shouldKeyLight(note) && note.start <= session.currentUs && note.end > session.currentUs)
      }
      state.lastUs = session.currentUs
      if (profileEnabled) {
        addActivePlaybackCounter('simulation', 'autoPlayerScanned', scannedNotes)
        addActivePlaybackCounter('simulation', 'autoPlayerActivated', activatedNotes)
        addActivePlaybackCounter('simulation', 'autoPlayerDeactivated', deactivatedNotes)
        setActivePlaybackGauge('simulation', 'autoPlayerActiveNotes', this.active.size)
        setActivePlaybackGauge('simulation', 'autoPlayerUsedFallbackFullScan', 1)
        setActivePlaybackGauge('simulation', 'autoPlayerMaxDurationUs', state.maxDurationUs)
      }
      return
    }

    for (const note of [...this.active.values()]) {
      if (note.end <= session.currentUs || !shouldAutoPlay(note)) {
        const wasActive = this.active.has(note.id)
        this.syncNote(session, note, false)
        if (wasActive && !this.active.has(note.id)) deactivatedNotes += 1
      }
    }
    for (const entry of [...this.activeKeyLights.values()]) {
      if (entry.note.end <= session.currentUs || !shouldKeyLight(entry.note)) this.syncKeyLight(entry.note, false)
    }

    const nextStartIndexBefore = state.nextStartIndex
    const fromIndex = Math.min(state.nextStartIndex, lowerBoundStart(session.notes, session.currentUs - state.maxDurationUs))
    let index = fromIndex
    while (index < session.notes.length) {
      const note = session.notes[index]
      if (note.start > session.currentUs) break
      scannedNotes += 1
      if (note.end > session.currentUs) {
        if (shouldAutoPlay(note)) {
          const wasActive = this.active.has(note.id)
          this.syncNote(session, note, true)
          if (!wasActive && this.active.has(note.id)) activatedNotes += 1
        }
        this.syncKeyLight(note, shouldKeyLight(note))
      }
      index += 1
    }
    state.nextStartIndex = Math.max(state.nextStartIndex, index)
    state.lastUs = session.currentUs
    if (profileEnabled) {
      addActivePlaybackCounter('simulation', 'autoPlayerScanned', scannedNotes)
      addActivePlaybackCounter('simulation', 'autoPlayerActivated', activatedNotes)
      addActivePlaybackCounter('simulation', 'autoPlayerDeactivated', deactivatedNotes)
      setActivePlaybackGauge('simulation', 'autoPlayerActiveNotes', this.active.size)
      setActivePlaybackGauge('simulation', 'autoPlayerMaxDurationUs', state.maxDurationUs)
      setActivePlaybackGauge('simulation', 'autoPlayerFromIndex', fromIndex)
      setActivePlaybackGauge('simulation', 'autoPlayerNextStartIndexBefore', nextStartIndexBefore)
      setActivePlaybackGauge('simulation', 'autoPlayerNextStartIndexAfter', state.nextStartIndex)
      setActivePlaybackGauge('simulation', 'autoPlayerUsedFallbackFullScan', 0)
    }
  }

  private _keyLightNoteIds = new Set<number>()
  private lightPitchSentAtMs = new Map<number, number>()

  private recordExternalAutoNoteOn(targetName: string, noteId: number, velocity: number, nowMs = performance.now()) {
    const entries = (this.recentAutoMidiOn.get(noteId) ?? []).filter(entry => nowMs - entry.sentAtMs <= AUTO_OUTPUT_ECHO_WINDOW_MS)
    entries.push({ velocity, sentAtMs: nowMs, targetName })
    this.recentAutoMidiOn.set(noteId, entries)
  }

  /** Nhận diện note-on do đàn echo lại tín hiệu đèn hướng dẫn (velocity=1, mới gửi gần đây)
   * để không tính nhầm thành phím người chơi bấm. */
  isKeyLightEcho(note: number, velocity: number, nowMs = performance.now()): boolean {
    if (velocity > 1) return false
    const sentAtMs = this.lightPitchSentAtMs.get(note)
    return sentAtMs !== undefined && nowMs - sentAtMs < 300 && this._keyLightNoteIds.has(note)
  }

  /** Nhận diện và tiêu thụ cặp note-on/note-off echo từ cổng MIDI output (bao gồm cả đèn hướng dẫn
   * lẫn nốt tự phát của track ẩn) để tránh vòng lặp MIDI làm sáng nhầm phím trên đàn ảo. */
  consumeExternalOutputEcho(
    noteId: number,
    velocity: number,
    on: boolean,
    deviceName?: string,
    nowMs = performance.now(),
  ): boolean {
    if (on) {
      if (this.isKeyLightEcho(noteId, velocity, nowMs)) {
        this.suppressedAutoEchoCount.set(noteId, (this.suppressedAutoEchoCount.get(noteId) ?? 0) + 1)
        return true
      }
      const entries = this.recentAutoMidiOn.get(noteId)
      if (!entries?.length) return false
      const fresh = entries.filter(entry => nowMs - entry.sentAtMs <= AUTO_OUTPUT_ECHO_WINDOW_MS)
      if (!fresh.length) {
        this.recentAutoMidiOn.delete(noteId)
        return false
      }
      let matchIndex = -1
      if (deviceName) {
        matchIndex = fresh.findIndex(entry => entry.velocity === velocity && entry.targetName === deviceName)
      }
      if (matchIndex < 0) {
        matchIndex = fresh.findIndex(entry =>
          entry.velocity === velocity && nowMs - entry.sentAtMs <= CROSS_PORT_ECHO_WINDOW_MS,
        )
      }
      if (matchIndex < 0) {
        this.recentAutoMidiOn.set(noteId, fresh)
        return false
      }
      fresh.splice(matchIndex, 1)
      if (fresh.length) this.recentAutoMidiOn.set(noteId, fresh)
      else this.recentAutoMidiOn.delete(noteId)
      this.suppressedAutoEchoCount.set(noteId, (this.suppressedAutoEchoCount.get(noteId) ?? 0) + 1)
      return true
    }

    const count = this.suppressedAutoEchoCount.get(noteId) ?? 0
    if (count > 0) {
      if (count <= 1) this.suppressedAutoEchoCount.delete(noteId)
      else this.suppressedAutoEchoCount.set(noteId, count - 1)
      return true
    }
    return false
  }

  pauseForMelodyWait(session: PlaySession, waitUs: number) {
    this.currentSession = session
    if (this.active.size > 0) {
      const trackLookup = new Map(session.tracks.map(track => [track.trackId, track]))
      const activeIds = new Set(this.active.keys())
      const currentById = new Map<string, SessionNote>()
      for (const sessionNote of session.notes) {
        if (activeIds.has(sessionNote.id)) currentById.set(sessionNote.id, sessionNote)
      }
      for (const note of [...this.active.values()]) {
        const currentNote = currentById.get(note.id)
        if (!currentNote || currentNote.end <= waitUs || currentNote.start >= waitUs || !this.shouldAutoPlayNote(session, trackLookup, currentNote)) {
          this.syncNote(session, note, false)
        } else if (currentNote !== note) {
          this.active.set(note.id, currentNote)
        }
      }
    }
    this.clearKeyLights()
  }

  stopNotesForTrack(trackId: number, session?: PlaySession | null) {
    if (session) this.currentSession = session
    for (const note of [...this.active.values()]) {
      if (note.trackId !== trackId) continue
      if (session) {
        this.syncNote(session, note, false)
      } else {
        this.active.delete(note.id)
        this.noteOff(note)
      }
    }
  }

  allNotesOff(session?: PlaySession | null) {
    const hadActiveNotes = this.active.size > 0
    for (const timer of this.metronomeTimers) clearTimeout(timer)
    this.metronomeTimers.clear()
    for (const [key, note] of [...this.active.entries()]) {
      this.active.delete(key)
      this.noteOff(note)
    }
    this.active.clear()
    this.activeByPitch.clear()
    this.targetActiveNotes.clear()
    this.recentAutoMidiOn.clear()
    this.suppressedAutoEchoCount.clear()
    for (const voiceId of [...this.manualVoices.keys()]) this.noteOffVoice(voiceId)
    this.manualVoices.clear()
    for (const voiceId of [...this.targetManualVoices.keys()]) this.noteOffVoiceExternal(voiceId)
    this.targetManualVoices.clear()
    this.clearKeyLights()
    if (session) {
      session.autoActiveNotes.clear()
      session.autoActiveNoteHands.clear()
      session.autoActiveNoteTrackIds.clear()
      session.autoActiveNotePressCounts.clear()
      if (hadActiveNotes) session.keyboardVisualVersion += 1
    }
    this.currentSession = null
    this.sessionState = null
    this.synth.allNotesOff()
  }

  private clearKeyLights() {
    const entries = [...this.activeKeyLights.values()]
    this.activeKeyLights.clear()
    this._keyLightNoteIds.clear()
    this.lightPitchSentAtMs.clear()
    for (const entry of entries) this.noteOffKeyLight(entry.note, entry.pitch)
  }

  /** Gửi key light ngay lập tức cho danh sách nốt cho trước.
   * Dùng trong noteMemory mode: khi clock dừng chờ player, tick() không còn được gọi,
   * nên cần chủ động gửi guide light cho chord đang chờ. */
  sendKeyLightsForNotes(notes: SessionNote[]) {
    if (!this.zeroVolumeKeyLights) return
    for (const note of notes) {
      if (this.currentSession && !this.isTrackVisibleInSession(this.currentSession, note.trackId)) continue
      this.syncKeyLight(note, true)
    }
  }

  /** Tắt key light cho danh sách nốt cho trước (gọi khi player đã bấm xong chord). */
  clearKeyLightsForNotes(notes: SessionNote[]) {
    for (const note of notes) this.syncKeyLight(note, false)
  }

  /** Gửi note-off cho toàn bộ 128 phím (trên tất cả 16 channels) tới hardware để tắt mọi đèn LED có thể bị kẹt. */
  clearAllHardwareKeyLights() {
    if (this.routing) {
      if (!this.midiAccess) return
      for (const target of this.midiTargets) {
        if (!target.config.enabled || target.config.keyLights === 'off') continue
        const channels = target.config.keyLights === 'zeroVolume' && target.config.midiChannel === 'all'
          ? Array.from({ length: 16 }, (_, channel) => channel)
          : [resolveKeyLightChannel(target.config, 0)!]
        for (const channel of channels) {
          for (let note = 0; note < 128; note++) {
            sendNote(this.midiAccess, target.id, note, 0, false, channel)
          }
        }
      }
      return
    }
    if (this.usingSynth || !this.midiAccess || !this.midiOutputId) return
    // Gửi note-off cho tất cả 128 notes trên tất cả 16 channels
    for (let channel = 0; channel < 16; channel++) {
      for (let note = 0; note < 128; note++) {
        sendNote(this.midiAccess, this.midiOutputId, note, 0, false, channel)
      }
    }
  }


  private syncNote(session: PlaySession, note: SessionNote, activeNow: boolean) {
    const key = note.id
    if (activeNow && !this.active.has(key)) {
      this.active.set(key, note)
      this.addAutoActiveNote(session, note.id, note.noteId, note.hand, note.trackId)
      this.noteOn(note)
    } else if (!activeNow && this.active.has(key)) {
      this.active.delete(key)
      this.removeAutoActiveNote(session, note.id, note.noteId)
      this.noteOff(note)
    }
  }

  private isTrackVisibleInSession(session: PlaySession, trackId: number): boolean {
    const track = session.tracks.find(item => item.trackId === trackId)
    return isTrackVisible(track)
  }

  private findLatestVisibleEntry(session: PlaySession, entries: ActivePitchEntry[]): ActivePitchEntry | undefined {
    let best: ActivePitchEntry | undefined
    let bestPriority = -1
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]
      const track = session.tracks.find(item => item.trackId === entry.trackId)
      if (!isTrackVisible(track)) continue
      const priority = getNoteRenderLayerPriority(track, entry.hand)
      if (priority >= bestPriority) {
        bestPriority = priority
        best = entry
      }
    }
    return best
  }

  refreshAutoActiveVisuals(session: PlaySession) {
    let changed = false
    for (const noteId of [...session.autoActiveNotes]) {
      if (!this.activeByPitch.has(noteId)) {
        session.autoActiveNotes.delete(noteId)
        session.autoActiveNoteHands.delete(noteId)
        session.autoActiveNoteTrackIds.delete(noteId)
        changed = true
      }
    }
    for (const [noteId, entries] of this.activeByPitch.entries()) {
      const visible = this.findLatestVisibleEntry(session, entries)
      if (!visible) {
        if (session.autoActiveNotes.delete(noteId)) changed = true
        if (session.autoActiveNoteHands.delete(noteId)) changed = true
        if (session.autoActiveNoteTrackIds.delete(noteId)) changed = true
      } else {
        if (!session.autoActiveNotes.has(noteId)) {
          session.autoActiveNotes.add(noteId)
          changed = true
        }
        if (session.autoActiveNoteHands.get(noteId) !== visible.hand) {
          session.autoActiveNoteHands.set(noteId, visible.hand)
          changed = true
        }
        if (session.autoActiveNoteTrackIds.get(noteId) !== visible.trackId) {
          session.autoActiveNoteTrackIds.set(noteId, visible.trackId)
          changed = true
        }
      }
    }
    if (changed) session.keyboardVisualVersion += 1
  }

  private addAutoActiveNote(session: PlaySession, id: string, noteId: number, hand: Hand, trackId: number) {
    const entries = this.activeByPitch.get(noteId) ?? []
    entries.push({ id, hand, trackId })
    this.activeByPitch.set(noteId, entries)
    if (!this.isTrackVisibleInSession(session, trackId)) return
    session.autoActiveNotePressCounts.set(noteId, (session.autoActiveNotePressCounts.get(noteId) ?? 0) + 1)
    const current = this.findLatestVisibleEntry(session, entries)
    if (!current) return
    session.autoActiveNotes.add(noteId)
    session.autoActiveNoteHands.set(noteId, current.hand)
    session.autoActiveNoteTrackIds.set(noteId, current.trackId)
    session.keyboardVisualVersion += 1
  }

  private removeAutoActiveNote(session: PlaySession, id: string, noteId: number) {
    const entries = this.activeByPitch.get(noteId) ?? []
    const entryIndex = entries.findIndex(entry => entry.id === id)
    if (entryIndex >= 0) entries.splice(entryIndex, 1)
    else entries.pop()
    if (!entries.length) {
      this.activeByPitch.delete(noteId)
    } else {
      this.activeByPitch.set(noteId, entries)
    }
    const current = this.findLatestVisibleEntry(session, entries)
    if (!current) {
      const wasActive = session.autoActiveNotes.delete(noteId)
      session.autoActiveNoteHands.delete(noteId)
      session.autoActiveNoteTrackIds.delete(noteId)
      if (wasActive) session.keyboardVisualVersion += 1
      return
    }
    const changed =
      !session.autoActiveNotes.has(noteId) ||
      session.autoActiveNoteHands.get(noteId) !== current.hand ||
      session.autoActiveNoteTrackIds.get(noteId) !== current.trackId
    session.autoActiveNotes.add(noteId)
    session.autoActiveNoteHands.set(noteId, current.hand)
    session.autoActiveNoteTrackIds.set(noteId, current.trackId)
    if (changed) session.keyboardVisualVersion += 1
  }

  private noteOn(note: SessionNote) {
    const sessionTrack = this.currentTrackFor(note)
    const trackScale = getEffectiveTrackVolume(sessionTrack) / 100
    if (trackScale <= 0) return
    const instrument = getInstrumentByProgram(sessionTrack?.instrumentProgram)

    if (this.routing) {
      const isPercussion = note.channel === 9
      const synthCfg = this.routing.builtInSynth
      if (synthCfg.enabled && (isPercussion ? synthCfg.percussion : synthCfg.backgroundInstruments)) {
        const synthScale = Math.max(0, Math.min(2, trackScale * (synthCfg.volumeScale / 100)))
        if (synthScale > 0) {
          const bank = isPercussion ? 128 : 0
          void this.synth.noteOn(note.id, note.noteId, note.velocity, instrument.program, synthScale, bank)
        }
      }
      const baseVelocity = note.velocity || 80
      const sent: SentTargetNote[] = []
      for (const target of this.midiTargets) {
        if (!target.config.enabled) continue
        if (isPercussion ? !target.config.percussion : !target.config.backgroundInstruments) continue
        const targetChannel = target.config.midiChannel === 'all' ? (note.channel ?? 0) : target.config.midiChannel
        const combinedScale = this.midiVolumeScale * trackScale * (target.config.volumeScale / 100)
        if (combinedScale <= 0) continue
        if ((targetChannel !== 9 || target.config.midiChannel !== 'all') && target.sentPrograms.get(targetChannel) !== instrument.program) {
          sendProgramChange(this.midiAccess, target.id, targetChannel, instrument.program)
          target.sentPrograms.set(targetChannel, instrument.program)
        }
        const velocity = Math.max(1, Math.min(127, Math.round(baseVelocity * combinedScale)))
        sendNote(this.midiAccess, target.id, note.noteId, velocity, true, targetChannel)
        this.recordExternalAutoNoteOn(target.name, note.noteId, velocity)
        sent.push({ targetId: target.id, noteId: note.noteId, channel: targetChannel })
      }
      if (sent.length > 0) {
        this.targetActiveNotes.set(note.id, sent)
      }
      return
    }

    if (this.usingSynth || this.alsoUseSynth) {
      const bank = note.channel === 9 ? 128 : 0
      void this.synth.noteOn(note.id, note.noteId, note.velocity, instrument.program, trackScale, bank)
    }
    if (this.usingSynth) return
    const combinedScale = this.midiVolumeScale * trackScale
    if (combinedScale <= 0) return
    const channel = note.channel ?? 0
    if (this.sentPrograms.get(channel) !== instrument.program) {
      sendProgramChange(this.midiAccess, this.midiOutputId, channel, instrument.program)
      this.sentPrograms.set(channel, instrument.program)
    }
    const baseVelocity = note.velocity || 80
    const velocity = combinedScale === 1
      ? baseVelocity
      : Math.max(1, Math.min(127, Math.round(baseVelocity * combinedScale)))
    sendNote(this.midiAccess, this.midiOutputId, note.noteId, velocity, true, channel)
    const targetName = this.midiAccess?.outputs.get(this.midiOutputId)?.name || this.midiOutputId
    this.recordExternalAutoNoteOn(targetName, note.noteId, velocity)
  }

  private noteOff(note: SessionNote) {
    if (this.routing) {
      if (this.routing.builtInSynth.enabled) this.synth.noteOff(note.id)
      const entries = this.targetActiveNotes.get(note.id)
      if (!entries) return
      this.targetActiveNotes.delete(note.id)
      for (const entry of entries) {
        if (!this.isTargetNoteStillHeld(entry.targetId, entry.channel, entry.noteId)) {
          sendNote(this.midiAccess, entry.targetId, entry.noteId, 0, false, entry.channel)
        }
      }
      return
    }
    if (this.usingSynth || this.alsoUseSynth) this.synth.noteOff(note.id)
    if (this.usingSynth) return
    const channel = note.channel ?? 0
    const stillHeldOnChannel =
      [...this.active.values()].some(other => other.id !== note.id && (other.channel ?? 0) === channel && other.noteId === note.noteId) ||
      [...this.manualVoices.values()].some(other => other.channel === channel && other.noteId === note.noteId)
    if (!stillHeldOnChannel) {
      sendNote(this.midiAccess, this.midiOutputId, note.noteId, 0, false, channel)
    }
  }

  private syncKeyLight(note: SessionNote, activeNow: boolean) {
    const key = note.id
    if (activeNow && !this.activeKeyLights.has(key)) {
      // Đèn phải sáng đúng phím vật lý người chơi bấm (tính cả octaveShift)
      const pitch = note.noteId + (this.currentSession?.octaveShift ?? 0) * 12
      this.activeKeyLights.set(key, { note, pitch })
      this._keyLightNoteIds.add(pitch)
      this.lightPitchSentAtMs.set(pitch, performance.now())
      this.noteOnKeyLight(note, pitch)
    } else if (!activeNow && this.activeKeyLights.has(key)) {
      const entry = this.activeKeyLights.get(key)!  // ponytail: giữ note-off đúng pitch đã gửi ngay cả khi currentSession đổi
      this.activeKeyLights.delete(key)
      this.lightPitchSentAtMs.delete(entry.pitch)
      // chỉ xóa khỏi set khi không còn key light nào khác cùng pitch
      if (![...this.activeKeyLights.values()].some(e => e.note.noteId === note.noteId)) {
        this._keyLightNoteIds.delete(entry.pitch)
      }
      this.noteOffKeyLight(note, entry.pitch)
    }
  }

  private noteOnKeyLight(note: SessionNote, pitch: number) {
    if (this.routing) {
      for (const target of this.midiTargets) {
        if (!target.config.enabled) continue
        const channel = resolveKeyLightChannel(target.config, note.channel ?? 0)
        if (channel === null) continue
        sendNote(this.midiAccess, target.id, pitch, 1, true, channel)
      }
      return
    }
    // velocity=0 trong note-on = note-off theo chuẩn MIDI; dùng 1 để phím thực sự sáng
    sendNote(this.midiAccess, this.midiOutputId, pitch, 1, true, note.channel ?? 0)
  }

  private noteOffKeyLight(note: SessionNote, pitch: number) {
    if (this.routing) {
      for (const target of this.midiTargets) {
        if (!target.config.enabled) continue
        const channel = resolveKeyLightChannel(target.config, note.channel ?? 0)
        if (channel === null) continue
        const anotherGuideHeld = [...this.activeKeyLights.values()].some(entry =>
          entry.pitch === pitch && resolveKeyLightChannel(target.config, entry.note.channel ?? 0) === channel,
        )
        if (!anotherGuideHeld && !this.isTargetNoteStillHeld(target.id, channel, pitch)) {
          sendNote(this.midiAccess, target.id, pitch, 0, false, channel)
        }
      }
      return
    }
    const channel = note.channel ?? 0
    const stillHeldOnChannel =
      [...this.active.values()].some(other => (other.channel ?? 0) === channel && other.noteId === pitch) ||
      [...this.manualVoices.values()].some(other => other.channel === channel && other.noteId === pitch)
    if (!stillHeldOnChannel) {
      sendNote(this.midiAccess, this.midiOutputId, pitch, 0, false, channel)
    }
  }

  private currentSession: PlaySession | null = null

  private currentTrackFor(note: SessionNote) {
    return this.currentSession?.tracks.find(track => track.trackId === note.trackId)
  }
}

export type { MidiDeviceInfo }
