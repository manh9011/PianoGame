import { arrangePianoCover } from '../stemCover/pianoArranger'
import type { MelodyNoteEvent } from '../stemCover/stemCoverMerger'
import type { MidiNote, PedalChange } from '../transkun/midiWriter'
import {
  YOURMT3_INSTRUMENT_GROUPS,
  type YourMt3InstrumentGroup,
  type YourMt3Note,
} from './yourmt3Decoder'

export const YOURMT3_COVER_STYLES = [
  'faithful',
  'balladArpeggio',
  'brokenChord',
  'blockChords',
  'alberti',
  'waltz',
] as const

export type YourMt3CoverStyle = (typeof YOURMT3_COVER_STYLES)[number]

export type YourMt3InstrumentSelection = Record<YourMt3InstrumentGroup, boolean>

export const DEFAULT_YOURMT3_SELECTION: YourMt3InstrumentSelection = {
  vocals: true,
  piano: true,
  guitar: true,
  bass: true,
  ensemble: true,
  drums: false,
}

export interface YourMt3ReduceOptions {
  style: YourMt3CoverStyle
  selection: YourMt3InstrumentSelection
  sampleRate?: number
  bpm?: number
  beatsPerBar?: number
  beatUnit?: number
  key?: string
}

export interface YourMt3ReduceResult {
  notes: MidiNote[]
  pedal: PedalChange[]
  bpm?: number
  resolvedStyle: YourMt3CoverStyle
  chordCount: number
  chordSummary: string
  includedGroups: YourMt3InstrumentGroup[]
  leadNoteCount: number
  accompNoteCount: number
}

interface CandidateNote {
  onsetSec: number
  offsetSec: number
  pitch: number
  velocity: number
  priority: number
  isLead: boolean
  group: YourMt3InstrumentGroup
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function foldToPianoRange(pitch: number, group: YourMt3InstrumentGroup, isDrum: boolean): number {
  if (isDrum || group === 'drums') {
    return clamp(pitch, 36, 48)
  }
  let p = Math.round(pitch)
  if (group === 'bass') {
    while (p < 28) p += 12
    while (p > 64) p -= 12
  } else if (group === 'vocals') {
    while (p < 48) p += 12
    while (p > 96) p -= 12
  } else {
    while (p < 28) p += 12
    while (p > 96) p -= 12
  }
  return clamp(p, 21, 108)
}

function roleMetrics(n: YourMt3Note, useSynthLeadAsLead: boolean): { velocity: number; priority: number; isLead: boolean } {
  if (n.group === 'vocals') return { velocity: 102, priority: 6, isLead: true }
  if (useSynthLeadAsLead && n.program >= 80 && n.program <= 87) return { velocity: 96, priority: 5, isLead: true }
  if (n.group === 'piano') return { velocity: 86, priority: 4, isLead: false }
  if (n.group === 'bass') return { velocity: 84, priority: 4, isLead: false }
  if (n.group === 'guitar') return { velocity: 76, priority: 3, isLead: false }
  if (n.group === 'ensemble') return { velocity: 68, priority: 2, isLead: false }
  return { velocity: 60, priority: 1, isLead: false }
}

/**
 * Reduces YourMT3+ multi-instrument transcription notes into a playable solo-piano
 * note list suitable for PianoGame's shared `postProcessTranscription` pipeline.
 */
export function reduceYourMt3ToPianoCover(
  rawNotes: readonly YourMt3Note[],
  options: YourMt3ReduceOptions,
): YourMt3ReduceResult {
  const sampleRate = options.sampleRate ?? 44100
  const includedGroups = YOURMT3_INSTRUMENT_GROUPS.filter(g => options.selection[g])
  const selected = rawNotes.filter(n => options.selection[n.group])

  if (selected.length === 0) {
    return {
      notes: [],
      pedal: [],
      bpm: options.bpm && options.bpm > 0 ? options.bpm : undefined,
      resolvedStyle: options.style,
      chordCount: 0,
      chordSummary: '',
      includedGroups,
      leadNoteCount: 0,
      accompNoteCount: 0,
    }
  }

  const hasVocals = selected.some(n => n.group === 'vocals')
  const useSynthLeadAsLead = !hasVocals && selected.some(n => n.program >= 80 && n.program <= 87)

  // Pattern-based arrangement mode (optional): hand off melody + harmony to pianoArranger.
  if (options.style !== 'faithful') {
    const vocalNotes: MelodyNoteEvent[] = []
    const accompNotes: MidiNote[] = []

    for (const n of selected) {
      if (n.isDrum || n.group === 'drums') continue
      const dur = n.offset - n.onset
      if (dur < 0.03) continue
      const role = roleMetrics(n, useSynthLeadAsLead)
      const pitch = foldToPianoRange(n.pitch, n.group, false)
      if (role.isLead) {
        vocalNotes.push({
          startSec: n.onset,
          endSec: n.offset,
          pitch,
          amplitude: 0.85,
        })
      } else {
        const onsetSample = Math.max(0, Math.round(n.onset * sampleRate))
        const endSample = Math.max(onsetSample + 1, Math.round(n.offset * sampleRate))
        accompNotes.push({
          pitch,
          onsetSample,
          durationSample: endSample - onsetSample,
          velocity: role.velocity,
        })
      }
    }

    const arranged = arrangePianoCover(
      { vocalNotes, accompNotes, accompPedal: [], sampleRate },
      {
        style: options.style,
        bpm: options.bpm,
        beatsPerBar: options.beatsPerBar,
        beatUnit: options.beatUnit,
        key: options.key,
      },
    )

    return {
      notes: arranged.notes,
      pedal: arranged.pedal,
      bpm: arranged.bpm,
      resolvedStyle: options.style,
      chordCount: arranged.chordCount,
      chordSummary: arranged.chordSummary,
      includedGroups,
      leadNoteCount: vocalNotes.length,
      accompNoteCount: accompNotes.length,
    }
  }

  // Faithful multi-instrument piano reduction (default).
  const candidates: CandidateNote[] = []
  for (const n of selected) {
    const rawDur = n.offset - n.onset
    const isDrum = n.isDrum || n.group === 'drums'
    const minDur = isDrum ? 0.01 : n.group === 'piano' ? 0.025 : 0.035
    if (rawDur < minDur) continue

    const role = roleMetrics(n, useSynthLeadAsLead)
    const dur = isDrum ? 0.06 : Math.min(rawDur, n.group === 'ensemble' ? 3.5 : 6.0)
    const pitch = foldToPianoRange(n.pitch, n.group, isDrum)

    candidates.push({
      onsetSec: Math.max(0, n.onset),
      offsetSec: Math.max(0, n.onset) + dur,
      pitch,
      velocity: role.velocity,
      priority: role.priority,
      isLead: role.isLead,
      group: n.group,
    })
  }

  candidates.sort((a, b) => a.onsetSec - b.onsetSec || b.priority - a.priority || a.pitch - b.pitch)

  // Slight top-voice brightness for highest simultaneous piano note in 40ms clusters.
  for (let i = 0; i < candidates.length; ) {
    let j = i + 1
    while (j < candidates.length && candidates[j].onsetSec - candidates[i].onsetSec <= 0.04) j += 1
    let topPiano: CandidateNote | null = null
    for (let k = i; k < j; k += 1) {
      if (candidates[k].group === 'piano' && (!topPiano || candidates[k].pitch > topPiano.pitch)) {
        topPiano = candidates[k]
      }
    }
    if (topPiano) topPiano.velocity = clamp(topPiano.velocity + 5, 1, 127)
    i = j
  }

  // Trim overly long sustained ensemble (Strings/Pad) notes when a new bass onset arrives > 0.35s later.
  const bassOnsets = candidates.filter(c => c.group === 'bass').map(c => c.onsetSec)
  if (bassOnsets.length > 0) {
    let bIdx = 0
    for (const c of candidates) {
      if (c.group !== 'ensemble' || c.offsetSec - c.onsetSec <= 2.5) continue
      while (bIdx < bassOnsets.length && bassOnsets[bIdx] <= c.onsetSec + 0.35) bIdx += 1
      if (bIdx < bassOnsets.length && bassOnsets[bIdx] < c.offsetSec) {
        c.offsetSec = Math.max(c.onsetSec + 0.25, bassOnsets[bIdx] - 0.02)
      }
    }
  }

  const leadNotes = candidates.filter(c => c.isLead)
  const nonLeadNotes = candidates.filter(c => !c.isLead)

  // Protect lead melody: drop minor-second clashes against simultaneously active lead notes
  // and deduplicate unison accompaniment onsets within 55ms.
  const filteredNonLead: CandidateNote[] = []
  let lCursor = 0
  for (const a of nonLeadNotes) {
    while (lCursor < leadNotes.length && leadNotes[lCursor].offsetSec + 0.055 < a.onsetSec) {
      lCursor += 1
    }
    let drop = false
    for (let k = lCursor; k < leadNotes.length; k += 1) {
      const v = leadNotes[k]
      if (v.onsetSec - 0.055 > a.offsetSec) break
      if (a.pitch === v.pitch && Math.abs(a.onsetSec - v.onsetSec) <= 0.055) {
        // Keep higher-priority lead, extend its sustain briefly if accompaniment sustains longer (up to 2s).
        const maxEnd = Math.min(v.onsetSec + 2.0, Math.max(v.offsetSec, a.offsetSec))
        if (maxEnd > v.offsetSec) v.offsetSec = maxEnd
        drop = true
        break
      }
      if (Math.abs(a.pitch - v.pitch) === 1 && a.onsetSec < v.offsetSec && a.offsetSec > v.onsetSec) {
        drop = true
        break
      }
    }
    if (!drop) filteredNonLead.push(a)
  }

  // Deduplicate unison non-lead onsets within 55ms (keep higher priority + longer sustain up to 2s).
  filteredNonLead.sort((a, b) => a.onsetSec - b.onsetSec || b.priority - a.priority || a.pitch - b.pitch)
  const dedupedNonLead: CandidateNote[] = []
  const lastByPitch = new Map<number, CandidateNote>()
  for (const c of filteredNonLead) {
    const prev = lastByPitch.get(c.pitch)
    if (prev && Math.abs(c.onsetSec - prev.onsetSec) <= 0.055) {
      const maxEnd = Math.min(prev.onsetSec + 2.0, Math.max(prev.offsetSec, c.offsetSec))
      if (c.priority > prev.priority) {
        prev.priority = c.priority
        prev.velocity = Math.max(prev.velocity, c.velocity)
        prev.group = c.group
      }
      prev.offsetSec = maxEnd
      continue
    }
    dedupedNonLead.push(c)
    lastByPitch.set(c.pitch, c)
  }

  // Merge lead + deduped accompaniment and apply polyphony cap (max 7 notes per 40ms onset cluster).
  const merged = [...leadNotes, ...dedupedNonLead].sort(
    (a, b) => a.onsetSec - b.onsetSec || b.priority - a.priority || a.pitch - b.pitch,
  )
  const capped: CandidateNote[] = []
  const MAX_SIMULTANEOUS = 7
  for (let i = 0; i < merged.length; ) {
    let j = i + 1
    while (j < merged.length && merged[j].onsetSec - merged[i].onsetSec <= 0.04) j += 1
    const cluster = merged.slice(i, j)
    if (cluster.length <= MAX_SIMULTANEOUS) {
      capped.push(...cluster)
    } else {
      const picked = new Set<CandidateNote>()
      for (const c of cluster) {
        if (c.isLead) picked.add(c)
      }
      // Always keep lowest bass note.
      let lowest = cluster[0]
      for (const c of cluster) {
        if (c.pitch < lowest.pitch) lowest = c
      }
      picked.add(lowest)

      const remaining = cluster
        .filter(c => !picked.has(c))
        .sort((a, b) => b.priority - a.priority || b.velocity - a.velocity || a.pitch - b.pitch)

      const seenPc = new Set<number>()
      for (const c of picked) seenPc.add(((c.pitch % 12) + 12) % 12)

      // Pass 1: prefer distinct pitch classes.
      for (const c of remaining) {
        if (picked.size >= MAX_SIMULTANEOUS) break
        const pc = ((c.pitch % 12) + 12) % 12
        if (!seenPc.has(pc)) {
          picked.add(c)
          seenPc.add(pc)
        }
      }
      // Pass 2: fill any remaining slots by priority.
      for (const c of remaining) {
        if (picked.size >= MAX_SIMULTANEOUS) break
        picked.add(c)
      }
      capped.push(...picked)
    }
    i = j
  }

  // Convert to MidiNote[] and trim same-pitch overlaps leaving a 10ms re-articulation gap.
  const gapSamples = Math.round(0.01 * sampleRate)
  const midiNotes: MidiNote[] = capped
    .map(c => {
      const onsetSample = Math.max(0, Math.round(c.onsetSec * sampleRate))
      const endSample = Math.max(onsetSample + 1, Math.round(c.offsetSec * sampleRate))
      return {
        pitch: c.pitch,
        onsetSample,
        durationSample: endSample - onsetSample,
        velocity: clamp(Math.round(c.velocity), 1, 127),
      }
    })
    .sort((a, b) => (a.onsetSample !== b.onsetSample ? a.onsetSample - b.onsetSample : a.pitch - b.pitch))

  const prevByPitch = new Map<number, MidiNote>()
  for (const note of midiNotes) {
    const prev = prevByPitch.get(note.pitch)
    if (prev) {
      const prevEnd = prev.onsetSample + prev.durationSample
      if (note.onsetSample < prevEnd) {
        prev.durationSample = Math.max(1, note.onsetSample - prev.onsetSample - gapSamples)
      }
    }
    prevByPitch.set(note.pitch, note)
  }

  const finalNotes = midiNotes
    .filter(n => n.durationSample >= 1)
    .sort((a, b) => (a.onsetSample !== b.onsetSample ? a.onsetSample - b.onsetSample : a.pitch - b.pitch))

  const leadNoteCount = capped.filter(c => c.isLead).length
  const accompNoteCount = capped.length - leadNoteCount

  return {
    notes: finalNotes,
    pedal: [],
    bpm: options.bpm && options.bpm > 0 ? options.bpm : undefined,
    resolvedStyle: 'faithful',
    chordCount: 0,
    chordSummary: '',
    includedGroups,
    leadNoteCount,
    accompNoteCount,
  }
}
