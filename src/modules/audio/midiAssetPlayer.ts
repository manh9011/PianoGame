import { parseMidi } from '../midi/midiParser'
import { pairMidiNotes } from '../midi/midiNotePairs'
import { isWebMidiSupported, requestMidiAccess, sendNote, sendProgramChange } from '../midi/webMidi'
import type { MusicOutputDeviceConfig } from '../../types/settings'
import { isHiddenMidiOutputDevice, scaleVelocity } from '../settings/musicDevices'
import type { MusicOutputRoutingConfig } from './autoNotePlayer'
import { getInstrumentByProgram } from './gmInstrumentCatalog'
import { SimpleSynth } from './simpleSynth'

export interface MidiAssetPlayback {
  durationMs: number
}

export interface MidiAssetPlayOptions {
  url: string
  midiOutputId?: string
  routing?: MusicOutputRoutingConfig
  midiAccess?: MidiAccess | null
  synth?: SimpleSynth
}

type MidiAccess = Awaited<ReturnType<typeof requestMidiAccess>>

interface ActiveMidiNote {
  access: MidiAccess
  outputId: string
  noteId: number
  channel: number
}

interface ResolvedMidiTarget {
  id: string
  config: MusicOutputDeviceConfig
}

const LEGACY_MIDI_OUTPUT_CONFIG: MusicOutputDeviceConfig = {
  enabled: true,
  myNotes: true,
  backgroundInstruments: true,
  percussion: true,
  metronome: false,
  keyLights: 'off',
  preventLocalNotes: false,
  volumeScale: 100,
  midiChannel: 'all',
}

export class MidiAssetPlayer {
  private synth = new SimpleSynth()
  private activeSynth: SimpleSynth | null = null
  private timers: ReturnType<typeof setTimeout>[] = []
  private activeSynthVoices = new Set<string>()
  private activeMidiNotes: ActiveMidiNote[] = []
  private runId = 0
  private stopped = true

  async play(optionsOrUrl: MidiAssetPlayOptions | string): Promise<MidiAssetPlayback> {
    const options = typeof optionsOrUrl === 'string' ? { url: optionsOrUrl } : optionsOrUrl
    this.stop()
    const runId = ++this.runId
    this.stopped = false

    const response = await fetch(options.url)
    if (!response.ok) throw new Error(`Không tải được MIDI asset: ${response.status}`)

    const midi = parseMidi(await response.arrayBuffer())
    const notes = pairMidiNotes(midi)
    const durationMs = notes.reduce((max, note) => Math.max(max, note.endUs / 1000), 0)
    if (this.isStale(runId) || !notes.length) return { durationMs }

    const routing = options.routing
    let builtInVolumeScale = 1
    let useBuiltInSynth = true
    let candidateMidiOutputs: ResolvedMidiTarget[] = []

    if (routing) {
      const builtInCfg = routing.builtInSynth
      builtInVolumeScale = builtInCfg.enabled ? Math.max(0, Math.min(2, builtInCfg.volumeScale / 100)) : 0
      useBuiltInSynth = builtInCfg.enabled && builtInVolumeScale > 0
      candidateMidiOutputs = routing.midiOutputs
        .filter(entry => entry.config.enabled && entry.id.trim() && entry.config.volumeScale > 0)
        .map(entry => ({ id: entry.id.trim(), config: { ...entry.config } }))
    } else {
      const legacyOutputId = options.midiOutputId?.trim()
      if (legacyOutputId) {
        candidateMidiOutputs = [{ id: legacyOutputId, config: { ...LEGACY_MIDI_OUTPUT_CONFIG } }]
      }
    }

    const synth = options.synth ?? this.synth
    if (useBuiltInSynth) {
      this.activeSynth = synth
      try {
        await synth.start()
      } catch {
        useBuiltInSynth = false
        this.activeSynth = null
      }
      if (this.isStale(runId)) {
        if (this.activeSynth) {
          this.stopSynthVoices(this.activeSynth)
          this.activeSynth = null
        }
        return { durationMs }
      }
    } else {
      this.activeSynth = null
    }

    const midiAccess = candidateMidiOutputs.length > 0
      ? (options.midiAccess !== undefined
          ? options.midiAccess
          : isWebMidiSupported()
            ? await requestMidiAccess().catch(() => null)
            : null)
      : null
    if (this.isStale(runId)) {
      if (this.activeSynth) {
        this.stopSynthVoices(this.activeSynth)
        this.activeSynth = null
      }
      return { durationMs }
    }

    const midiTargets: ResolvedMidiTarget[] = []
    const seenIds = new Set<string>()
    if (midiAccess) {
      for (const entry of candidateMidiOutputs) {
        if (seenIds.has(entry.id)) continue
        const port = midiAccess.outputs.get(entry.id)
        if (!port) continue
        if (isHiddenMidiOutputDevice(port.name || entry.id)) continue
        seenIds.add(entry.id)
        midiTargets.push(entry)
      }
    }

    const trackInstruments = new Map(midi.tracks.map(track => [track.trackId, getInstrumentByProgram(track.instrumentProgram).program]))
    if (midiTargets.length > 0) {
      for (const target of midiTargets) {
        const channelPrograms = new Map<number, number>()
        midi.tracks.forEach(track => {
          const targetChannel = target.config.midiChannel === 'all' ? track.channel : target.config.midiChannel
          if (targetChannel === 9 && target.config.midiChannel === 'all') return
          if (!channelPrograms.has(targetChannel)) {
            channelPrograms.set(targetChannel, getInstrumentByProgram(track.instrumentProgram).program)
          }
        })
        channelPrograms.forEach((program, channel) => sendProgramChange(midiAccess, target.id, channel, program))
      }
    }

    notes.forEach((note, index) => {
      const voiceId = `asset-${runId}-${index}-${note.id}`
      const startMs = Math.max(0, note.startUs / 1000)
      const endMs = Math.max(startMs, note.endUs / 1000)
      const program = trackInstruments.get(note.trackId) ?? 0
      const bank = note.channel === 9 ? 128 : 0

      this.timers.push(globalThis.setTimeout(() => {
        if (this.isStale(runId)) return
        if (useBuiltInSynth && this.activeSynth) {
          this.activeSynthVoices.add(voiceId)
          void this.activeSynth.noteOn(voiceId, note.noteId, note.velocity, program, builtInVolumeScale, bank)
        }
        for (const target of midiTargets) {
          const targetChannel = target.config.midiChannel === 'all' ? note.channel : target.config.midiChannel
          const velocity = scaleVelocity(note.velocity, target.config.volumeScale)
          if (velocity <= 0) continue
          this.activeMidiNotes.push({ access: midiAccess, outputId: target.id, noteId: note.noteId, channel: targetChannel })
          sendNote(midiAccess, target.id, note.noteId, velocity, true, targetChannel)
        }
      }, startMs))

      this.timers.push(globalThis.setTimeout(() => {
        if (this.isStale(runId)) return
        if (useBuiltInSynth && this.activeSynth) {
          this.activeSynth.noteOff(voiceId)
          this.activeSynthVoices.delete(voiceId)
        }
        for (const target of midiTargets) {
          const targetChannel = target.config.midiChannel === 'all' ? note.channel : target.config.midiChannel
          const removed = this.removeActiveMidiNote(target.id, note.noteId, targetChannel)
          if (removed && !this.hasActiveMidiNote(target.id, note.noteId, targetChannel)) {
            sendNote(midiAccess, target.id, note.noteId, 0, false, targetChannel)
          }
        }
      }, endMs))
    })

    return { durationMs }
  }

  stop() {
    this.runId += 1
    this.stopped = true
    for (const timer of this.timers) globalThis.clearTimeout(timer)
    this.timers = []
    if (this.activeSynth) {
      this.stopSynthVoices(this.activeSynth)
      this.activeSynth = null
    }
    this.stopMidiNotes()
  }

  private stopSynthVoices(synth: SimpleSynth) {
    for (const voiceId of this.activeSynthVoices) synth.noteOff(voiceId)
    this.activeSynthVoices.clear()
  }

  private stopMidiNotes() {
    for (const note of this.activeMidiNotes) sendNote(note.access, note.outputId, note.noteId, 0, false, note.channel)
    this.activeMidiNotes = []
  }

  private removeActiveMidiNote(outputId: string, noteId: number, channel: number): boolean {
    const index = this.activeMidiNotes.findIndex(note => note.outputId === outputId && note.noteId === noteId && note.channel === channel)
    if (index < 0) return false
    this.activeMidiNotes.splice(index, 1)
    return true
  }

  private hasActiveMidiNote(outputId: string, noteId: number, channel: number): boolean {
    return this.activeMidiNotes.some(note => note.outputId === outputId && note.noteId === noteId && note.channel === channel)
  }

  private isStale(runId: number) {
    return this.stopped || runId !== this.runId
  }
}
