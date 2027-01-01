import { Midi } from '@tonejs/midi'
import { parseMidi as parseRawMidi } from 'midi-file'
import { detectChordTrackHarmonies, inferHarmoniesFromNotes, isChordTrack } from './sheetHarmony'
import { stripIllegalXmlChars } from './xmlSanitize'
import type { SheetControlEvent, SheetHarmonyEvent, SheetKeySignatureEvent, SheetLyricEvent, SheetNoteEvent, SheetPitchBendEvent, SheetProgramEvent, SheetSourceModel, SheetSourceTrack, SheetTempoEvent, SheetTimeSignatureEvent } from './sheetTypes'

function decodeMidiText(raw: string): string {
  let hasHighByte = false
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    if (code > 0xff) return stripIllegalXmlChars(raw)
    if (code >= 0x80) hasHighByte = true
  }
  if (!hasHighByte) return stripIllegalXmlChars(raw)
  try {
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
    return stripIllegalXmlChars(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return stripIllegalXmlChars(raw)
  }
}

function cleanLyricText(raw: string): string {
  return decodeMidiText(raw)
    .replace(/\r?\n/g, ' ')
    .replace(/^[/\\]+/, '')
    .trim()
}

function extractLyricsFromMidiBuffer(buffer: ArrayBuffer): SheetLyricEvent[] {
  try {
    const raw = parseRawMidi(new Uint8Array(buffer))
    const lyricEvents: SheetLyricEvent[] = []
    const karaokeTextEvents: SheetLyricEvent[] = []

    raw.tracks.forEach((track, trackIndex) => {
      let tick = 0
      for (const event of track) {
        tick += event.deltaTime
        if (event.type === 'lyrics') {
          const text = cleanLyricText(event.text)
          if (text) lyricEvents.push({ tick, text, trackIndex })
        } else if (event.type === 'text') {
          const decoded = decodeMidiText(event.text)
          if (tick === 0 || decoded.trimStart().startsWith('@')) continue
          const text = decoded.replace(/\r?\n/g, ' ').replace(/^[/\\]+/, '').trim()
          if (text) karaokeTextEvents.push({ tick, text, trackIndex })
        }
      }
    })

    let selected: SheetLyricEvent[] = []
    if (lyricEvents.length > 0) {
      selected = lyricEvents
    } else if (karaokeTextEvents.length >= 3) {
      const distinctPositiveTicks = new Set(karaokeTextEvents.filter(e => e.tick > 0).map(e => e.tick))
      if (distinctPositiveTicks.size >= 3) {
        selected = karaokeTextEvents
      }
    }

    if (!selected.length) return []
    const seen = new Set<string>()
    return selected
      .sort((a, b) => a.tick - b.tick || a.trackIndex - b.trackIndex)
      .filter(ev => {
        const key = `${ev.tick}:${ev.text}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
  } catch {
    return []
  }
}

interface ToneControlEvent { ticks?: number; value?: number }
interface TonePitchBendEvent { ticks?: number; value?: number }
interface ToneTrackLike {
  name?: string
  channel?: number
  instrument?: { number?: number; name?: string; family?: string }
  controlChanges?: Record<string, ToneControlEvent[]>
  pitchBends?: TonePitchBendEvent[]
  notes: Array<{ midi: number; ticks: number; durationTicks: number; velocity: number }>
}

function channelOf(track: ToneTrackLike) {
  return Math.max(0, Math.min(15, track.channel ?? 0))
}

export function filterSheetSourceTracks(model: SheetSourceModel, includedTrackIds: number[] | undefined): SheetSourceModel {
  if (!includedTrackIds) return model

  const included = new Set(includedTrackIds)
  let tracks = model.tracks.filter(track => included.has(track.index))
  const hasSustainOnIncluded = tracks.some(track => track.controls.some(control => control.controller === 64))
  if (!hasSustainOnIncluded && tracks.length > 0) {
    const conductorSustainControls = model.tracks
      .filter(track => !included.has(track.index) && track.notes.length === 0)
      .flatMap(track => track.controls.filter(control => control.controller === 64))
    if (conductorSustainControls.length > 0) {
      const first = tracks[0]
      tracks = [
        {
          ...first,
          controls: [...first.controls, ...conductorSustainControls]
            .sort((a, b) => a.tick - b.tick || a.controller - b.controller),
        },
        ...tracks.slice(1),
      ]
    }
  }
  const durationTick = Math.max(0, ...tracks.flatMap(track => track.notes.map(note => note.endTick)))

  return {
    ...model,
    tracks,
    durationTick,
  }
}

export function createSheetSource(buffer: ArrayBuffer): SheetSourceModel {
  const midi = new Midi(buffer.slice(0))
  const ppq = midi.header.ppq || 480
  const tracks: SheetSourceTrack[] = (midi.tracks as ToneTrackLike[]).map((track, trackIndex) => {
    const channel = channelOf(track)
    const controls: SheetControlEvent[] = []
    for (const [controller, events] of Object.entries(track.controlChanges ?? {})) {
      for (const event of events ?? []) {
        controls.push({
          tick: Math.max(0, Math.round(event.ticks ?? 0)),
          controller: Number(controller),
          value: Math.round(Math.max(0, Math.min(1, Number(event.value ?? 0))) * 127),
          channel,
        })
      }
    }

    const program = Math.max(0, Math.min(127, track.instrument?.number ?? 0))
    const programs: SheetProgramEvent[] = [{ tick: 0, program, channel }]
    const pitchBends: SheetPitchBendEvent[] = (track.pitchBends ?? []).map(event => ({
      tick: Math.max(0, Math.round(event.ticks ?? 0)),
      value: Math.max(-1, Math.min(1, Number(event.value ?? 0))),
      channel,
    }))

    const notes: SheetNoteEvent[] = track.notes.map((note, noteIndex) => {
      const startTick = Math.max(0, Math.round(note.ticks))
      const endTick = Math.max(startTick + 1, Math.round(note.ticks + note.durationTicks))
      return {
        sourceTrackIndex: trackIndex,
        sourceNoteIndex: noteIndex,
        channel,
        pitch: note.midi,
        velocity: Math.max(1, Math.min(127, Math.round(note.velocity * 127))),
        startTick,
        endTick,
        notationStartTick: startTick,
        notationEndTick: endTick,
        staff: note.midi < 60 ? 2 : 1,
      }
    })

    return {
      index: trackIndex,
      name: stripIllegalXmlChars(track.name || '').trim() || `Track ${trackIndex + 1}`,
      channel,
      instrument: {
        program,
        name: track.instrument?.name || 'acoustic grand piano',
        family: track.instrument?.family || 'piano',
      },
      notes,
      controls: controls.sort((a, b) => a.tick - b.tick || a.controller - b.controller),
      programs,
      pitchBends: pitchBends.sort((a, b) => a.tick - b.tick),
    }
  })

  const tempos: SheetTempoEvent[] = midi.header.tempos.map(tempo => ({
    tick: Math.max(0, Math.round(tempo.ticks)),
    bpm: tempo.bpm,
    microsecondsPerQuarter: Math.round(60_000_000 / tempo.bpm),
  })).sort((a, b) => a.tick - b.tick)
  if (!tempos.length || tempos[0].tick > 0) tempos.unshift({ tick: 0, bpm: 120, microsecondsPerQuarter: 500000 })

  const timeSignatures: SheetTimeSignatureEvent[] = midi.header.timeSignatures.map(signature => ({
    tick: Math.max(0, Math.round(signature.ticks)),
    numerator: signature.timeSignature[0] || 4,
    denominator: signature.timeSignature[1] || 4,
  })).sort((a, b) => a.tick - b.tick)
  if (!timeSignatures.length || timeSignatures[0].tick > 0) timeSignatures.unshift({ tick: 0, numerator: 4, denominator: 4 })

  const keySignatures: SheetKeySignatureEvent[] = midi.header.keySignatures.map(signature => ({
    tick: Math.max(0, Math.round(signature.ticks)),
    key: signature.key ?? 0,
    scale: signature.scale,
  })).sort((a, b) => a.tick - b.tick)

  const durationTick = Math.max(0, ...tracks.flatMap(track => track.notes.map(note => note.endTick)))
  const nonEmptyTracks = tracks.filter(track => track.notes.length > 0)
  const harmonyByTick = new Map<number, SheetHarmonyEvent>()
  for (const track of nonEmptyTracks) {
    if (!isChordTrack(track, nonEmptyTracks, ppq)) continue
    track.isChordTrack = true
    for (const harmony of detectChordTrackHarmonies(track, keySignatures, ppq)) {
      harmonyByTick.set(harmony.tick, harmony)
    }
  }
  let harmonies = [...harmonyByTick.values()].sort((a, b) => a.tick - b.tick)
  if (harmonies.length === 0) {
    harmonies = inferHarmoniesFromNotes(nonEmptyTracks, timeSignatures, keySignatures, ppq, durationTick)
  }
  const lyrics = extractLyricsFromMidiBuffer(buffer)

  return {
    ppq,
    name: stripIllegalXmlChars(midi.name || '').trim(),
    durationTick,
    tempos,
    timeSignatures,
    keySignatures,
    tracks,
    lyrics,
    harmonies,
  }
}
