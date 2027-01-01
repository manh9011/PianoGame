import type { MidiNote, PedalChange } from '../transkun/midiWriter'
import type { DemucsStemName } from './demucsModel'

export interface MelodyNoteEvent {
  startSec: number
  endSec: number
  pitch: number
  amplitude: number
}

export interface StemSelection {
  vocals: boolean
  piano: boolean
  guitar: boolean
  other: boolean
  bass: boolean
  drums: boolean
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sumSq = 0
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i]
    sumSq += v * v
  }
  return Math.sqrt(sumSq / samples.length)
}

function mixStemList(
  stems: Record<DemucsStemName, Float32Array>,
  entries: ReadonlyArray<{ name: DemucsStemName; gain: number }>,
): { audio: Float32Array; rms: number; includedStems: DemucsStemName[] } {
  const len = stems.piano.length
  const audio = new Float32Array(len)
  const includedStems: DemucsStemName[] = []

  for (const { name, gain } of entries) {
    const src = stems[name]
    if (!src || src.length === 0) continue
    includedStems.push(name)
    const n = Math.min(len, src.length)
    for (let i = 0; i < n; i += 1) {
      audio[i] += src[i] * gain
    }
  }

  let peak = 0
  for (let i = 0; i < len; i += 1) {
    const av = Math.abs(audio[i])
    if (av > peak) peak = av
  }
  if (peak > 0.98) {
    const scale = 0.98 / peak
    for (let i = 0; i < len; i += 1) audio[i] *= scale
  }

  return { audio, rms: computeRms(audio), includedStems }
}

export function mixSelectedAccompaniment(
  stems: Record<DemucsStemName, Float32Array>,
  selection: StemSelection,
): { audio: Float32Array; rms: number; includedStems: DemucsStemName[] } {
  const entries: Array<{ name: DemucsStemName; gain: number }> = []
  if (selection.piano) entries.push({ name: 'piano', gain: 1.0 })
  if (selection.guitar) entries.push({ name: 'guitar', gain: 0.95 })
  if (selection.other) entries.push({ name: 'other', gain: 0.9 })
  if (selection.bass) entries.push({ name: 'bass', gain: 0.95 })
  if (selection.drums) entries.push({ name: 'drums', gain: 0.75 })
  return mixStemList(stems, entries)
}

export function mixSelectedStems(
  stems: Record<DemucsStemName, Float32Array>,
  selection: StemSelection,
): { audio: Float32Array; rms: number; includedStems: DemucsStemName[] } {
  const entries: Array<{ name: DemucsStemName; gain: number }> = []
  if (selection.vocals) entries.push({ name: 'vocals', gain: 1.0 })
  if (selection.piano) entries.push({ name: 'piano', gain: 1.0 })
  if (selection.guitar) entries.push({ name: 'guitar', gain: 0.95 })
  if (selection.other) entries.push({ name: 'other', gain: 0.9 })
  if (selection.bass) entries.push({ name: 'bass', gain: 0.95 })
  if (selection.drums) entries.push({ name: 'drums', gain: 0.75 })
  return mixStemList(stems, entries)
}

/**
 * Merges the extracted singing melody line (Basic Pitch) with harmonic accompaniment
 * (Transkun on drum-free stems) into a clean, playable solo-piano note array.
 */
export function mergeCoverNotes(
  vocalNotes: readonly MelodyNoteEvent[],
  accompNotes: readonly MidiNote[],
  accompPedal: readonly PedalChange[],
  sampleRate: number,
): { notes: MidiNote[]; pedal: PedalChange[] } {
  const vocalMidi: MidiNote[] = vocalNotes
    .map(n => {
      const onsetSample = Math.max(0, Math.round(n.startSec * sampleRate))
      const endSample = Math.max(onsetSample + 1, Math.round(n.endSec * sampleRate))
      const velocity = Math.max(76, Math.min(112, Math.round(n.amplitude * 127 * 1.15)))
      return {
        pitch: Math.max(21, Math.min(108, n.pitch)),
        onsetSample,
        durationSample: endSample - onsetSample,
        velocity,
      }
    })
    .filter(n => n.durationSample >= 1)
    .sort((a, b) => (a.onsetSample !== b.onsetSample ? a.onsetSample - b.onsetSample : a.pitch - b.pitch))

  const unisonTolSamples = Math.round(0.06 * sampleRate)
  const clusterTolSamples = Math.round(0.04 * sampleRate)

  // Step 1: Remove unison duplicates and minor-second clashes against the active vocal melody.
  const clashFiltered: MidiNote[] = []
  let vCursor = 0
  for (const a of accompNotes) {
    const aStart = a.onsetSample
    const aEnd = a.onsetSample + a.durationSample

    while (
      vCursor < vocalMidi.length &&
      vocalMidi[vCursor].onsetSample + vocalMidi[vCursor].durationSample + unisonTolSamples < aStart
    ) {
      vCursor += 1
    }

    let drop = false
    for (let j = vCursor; j < vocalMidi.length; j += 1) {
      const v = vocalMidi[j]
      if (v.onsetSample - unisonTolSamples > aEnd) break
      const vStart = v.onsetSample
      const vEnd = v.onsetSample + v.durationSample
      // Unison duplicate with vocal onset
      if (a.pitch === v.pitch && Math.abs(aStart - vStart) <= unisonTolSamples) {
        drop = true
        break
      }
      // Minor-second clash (1 semitone) with simultaneously sounding melody note
      if (Math.abs(a.pitch - v.pitch) === 1 && aStart < vEnd && aEnd > vStart) {
        drop = true
        break
      }
    }
    if (!drop) {
      clashFiltered.push({ ...a })
    }
  }

  // Step 2: Cap simultaneous accompaniment polyphony (cluster within 40ms -> keep bass + strongest, max 6 notes).
  clashFiltered.sort((a, b) => (a.onsetSample !== b.onsetSample ? a.onsetSample - b.onsetSample : a.pitch - b.pitch))
  const cappedAccomp: MidiNote[] = []
  let i = 0
  const maxAccompPolyphony = 6
  while (i < clashFiltered.length) {
    let j = i + 1
    while (j < clashFiltered.length && clashFiltered[j].onsetSample - clashFiltered[i].onsetSample <= clusterTolSamples) {
      j += 1
    }
    if (j - i <= maxAccompPolyphony) {
      for (let k = i; k < j; k += 1) cappedAccomp.push(clashFiltered[k])
    } else {
      const cluster = clashFiltered.slice(i, j)
      // Always keep the lowest bass note, then pick the strongest remaining notes up to maxAccompPolyphony.
      let bass = cluster[0]
      for (const n of cluster) {
        if (n.pitch < bass.pitch) bass = n
      }
      const rest = cluster.filter(n => n !== bass).sort((a, b) => b.velocity - a.velocity)
      cappedAccomp.push(bass, ...rest.slice(0, maxAccompPolyphony - 1))
    }
    i = j
  }

  // Step 3: Merge vocal + filtered accompaniment and resolve same-pitch overlaps cleanly.
  const combined = [...vocalMidi, ...cappedAccomp].sort((a, b) =>
    a.onsetSample !== b.onsetSample ? a.onsetSample - b.onsetSample : a.pitch - b.pitch,
  )

  const lastByPitch = new Map<number, MidiNote>()
  for (const note of combined) {
    const prev = lastByPitch.get(note.pitch)
    if (prev) {
      const prevEnd = prev.onsetSample + prev.durationSample
      if (note.onsetSample < prevEnd) {
        prev.durationSample = Math.max(0, note.onsetSample - prev.onsetSample)
      }
    }
    lastByPitch.set(note.pitch, note)
  }

  const notes = combined
    .filter(n => n.durationSample >= 1)
    .sort((a, b) => (a.onsetSample !== b.onsetSample ? a.onsetSample - b.onsetSample : a.pitch - b.pitch))

  return { notes, pedal: [...accompPedal] }
}
