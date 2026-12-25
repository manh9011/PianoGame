import type { KeyOpacityPreviewMode } from '../../types/settings'
import type { Hand, HandSelection, PlayMode, SessionNote } from '../game/playSession'
import { handMatches } from '../game/hitDetection'
import { HAND_COLORS } from '../game/handAssignment'
import { getNoteRenderLayerPriority, isTrackExcludedFromFingering, TRACK_INVISIBLE_COLOR, type TrackProperties } from '../game/trackProperties'
import { getTempoPointAtMicroseconds, type TempoPoint } from '../midi/midiTempo'
import type { KeyboardRange } from './keyboardRange'
import { notesStartingBetween } from './pianoRollLayout'

export interface UpcomingKeyPreviewItem {
  noteId: number
  alpha: number
  color: string
  finger?: number | null
  hand: Hand
  stepIndex: number
}

export interface ComputeUpcomingKeyPreviewInput {
  notes: SessionNote[]
  tracks: TrackProperties[]
  handSelection: HandSelection
  mode: PlayMode
  currentUs: number
  windowUs: number
  tempoMap: TempoPoint[]
  keyboardRange?: KeyboardRange
  previewMode: KeyOpacityPreviewMode
  opacityLevel: number
  excludeNoteIds?: Set<number>
}

const ARPEGGIO_STEP_OPACITIES = [1.0, 0.76, 0.54, 0.34] as const
const CHORD_ONSET_TOLERANCE_US = 25_000

export function clampKeyOpacityPreviewLevel(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 60
  return Math.max(10, Math.min(100, Math.round(value)))
}

function isInKeyboardRange(noteId: number, range?: KeyboardRange): boolean {
  if (!range) return true
  return noteId >= range.lowNote && noteId <= range.highNote
}

function buildTrackMap(tracks: TrackProperties[]): Map<number, TrackProperties> {
  return new Map(tracks.map(track => [track.trackId, track]))
}

function isPreviewCandidate(
  note: SessionNote,
  trackMap: Map<number, TrackProperties>,
  handSelection: HandSelection,
  mode: PlayMode,
  keyboardRange?: KeyboardRange,
): TrackProperties | null {
  if (!isInKeyboardRange(note.noteId, keyboardRange)) return null
  const track = trackMap.get(note.trackId)
  if (!track || track.color === TRACK_INVISIBLE_COLOR || track.mode === 'playedButHidden') return null
  if (mode !== 'listen') {
    if (track.mode !== 'youPlay' || !handMatches(handSelection, note)) return null
  }
  return track
}

function noteDisplayColor(note: SessionNote, track: TrackProperties): string {
  return track.color || HAND_COLORS[note.hand]
}

export function computeUpcomingKeyPreviews(input: ComputeUpcomingKeyPreviewInput): UpcomingKeyPreviewItem[] {
  const {
    notes,
    tracks,
    handSelection,
    mode,
    currentUs,
    windowUs,
    tempoMap,
    keyboardRange,
    previewMode,
    opacityLevel,
    excludeNoteIds,
  } = input

  if (!notes.length || windowUs <= 0) return []

  const levelRatio = clampKeyOpacityPreviewLevel(opacityLevel) / 100
  const trackMap = buildTrackMap(tracks)

  if (previewMode === 'distance') {
    const lookaheadUs = Math.max(250_000, Math.min(windowUs * 0.75, 2_200_000) * (0.4 + 0.6 * levelRatio))
    const candidates = notesStartingBetween(notes, currentUs + 1, currentUs + lookaheadUs)
    const maxAlpha = 0.35 + 0.6 * levelRatio
    const minAlpha = 0.12
    const seen = new Map<number, UpcomingKeyPreviewItem>()
    const seenPriority = new Map<number, number>()

    for (const note of candidates) {
      if (note.start <= currentUs) continue
      if (excludeNoteIds?.has(note.noteId)) continue
      const track = isPreviewCandidate(note, trackMap, handSelection, mode, keyboardRange)
      if (!track) continue

      const priority = getNoteRenderLayerPriority(track, note.hand)
      const prevPriority = seenPriority.get(note.noteId) ?? -1
      if (seen.has(note.noteId) && priority <= prevPriority) continue

      const proximity = Math.max(0, Math.min(1, 1 - (note.start - currentUs) / lookaheadUs))
      const alpha = minAlpha + (maxAlpha - minAlpha) * Math.pow(proximity, 1.15)
      seenPriority.set(note.noteId, priority)
      seen.set(note.noteId, {
        noteId: note.noteId,
        alpha,
        color: noteDisplayColor(note, track),
        finger: isTrackExcludedFromFingering(track) ? null : note.finger,
        hand: note.hand,
        stepIndex: 0,
      })
    }

    return [...seen.values()].sort((a, b) => b.alpha - a.alpha || a.noteId - b.noteId)
  }

  // 'arpeggio' mode: stepped opacity across sequential onset steps per hand
  const tempoPoint = getTempoPointAtMicroseconds(Math.max(0, currentUs), tempoMap)
  const beatUs = tempoPoint.microsecondsPerQuarter > 0 ? tempoPoint.microsecondsPerQuarter : 500_000
  const arpeggioMaxGapUs = Math.max(180_000, Math.min(750_000, beatUs * 0.85))
  const searchHorizonUs = Math.max(windowUs, arpeggioMaxGapUs * 5, 2_500_000)
  const candidates = notesStartingBetween(notes, currentUs + 1, currentUs + searchHorizonUs)

  interface OnsetStep {
    start: number
    notes: { note: SessionNote; color: string; track: TrackProperties }[]
  }

  const stepsByHand = new Map<Hand, OnsetStep[]>()
  for (const note of candidates) {
    if (note.start <= currentUs) continue
    const track = isPreviewCandidate(note, trackMap, handSelection, mode, keyboardRange)
    if (!track) continue

    const steps = stepsByHand.get(note.hand) ?? []
    if (!steps.length) stepsByHand.set(note.hand, steps)

    const lastStep = steps[steps.length - 1]
    if (lastStep && note.start - lastStep.start <= CHORD_ONSET_TOLERANCE_US) {
      lastStep.notes.push({ note, color: noteDisplayColor(note, track), track })
    } else {
      steps.push({ start: note.start, notes: [{ note, color: noteDisplayColor(note, track), track }] })
    }
  }

  const resultByNoteId = new Map<number, UpcomingKeyPreviewItem>()
  const resultPriorityByNoteId = new Map<number, number>()
  const scale = 0.45 + 0.55 * levelRatio
  const firstStepCutoffUs = Math.max(windowUs, 2_000_000)

  for (const [hand, steps] of stepsByHand) {
    if (!steps.length) continue
    if (steps[0].start - currentUs > firstStepCutoffUs) continue

    const limit = Math.min(steps.length, ARPEGGIO_STEP_OPACITIES.length)
    for (let stepIndex = 0; stepIndex < limit; stepIndex += 1) {
      if (stepIndex > 0 && steps[stepIndex].start - steps[stepIndex - 1].start > arpeggioMaxGapUs) {
        break
      }
      const alpha = Math.max(0.15, Math.min(0.96, ARPEGGIO_STEP_OPACITIES[stepIndex] * scale))
      for (const entry of steps[stepIndex].notes) {
        const noteId = entry.note.noteId
        if (excludeNoteIds?.has(noteId)) continue
        const prev = resultByNoteId.get(noteId)
        const priority = getNoteRenderLayerPriority(entry.track, entry.note.hand)
        const prevPriority = resultPriorityByNoteId.get(noteId) ?? -1
        if (!prev || priority > prevPriority || (priority === prevPriority && alpha > prev.alpha)) {
          resultPriorityByNoteId.set(noteId, priority)
          resultByNoteId.set(noteId, {
            noteId,
            alpha,
            color: entry.color,
            finger: isTrackExcludedFromFingering(entry.track) ? null : entry.note.finger,
            hand,
            stepIndex,
          })
        }
      }
    }
  }

  return [...resultByNoteId.values()].sort((a, b) => a.stepIndex - b.stepIndex || a.noteId - b.noteId)
}
