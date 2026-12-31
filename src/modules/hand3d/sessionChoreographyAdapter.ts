import type { PlaySession, SessionNote } from '../game/playSession'
import { collectChordAtStart } from '../game/hitDetection'
import { isTrackExcludedFromFingering, isTrackVisible, type TrackProperties } from '../game/trackProperties'
import type {
  Hand3dSide,
  Hand3dVisibleHands,
  HandChoreographyEvent,
  HandChoreographyNoteItem,
  HandPedalEvent,
} from './types'

export const HAND3D_US_PER_BEAT = 500_000
const CHORD_GROUP_US = 32_000

export interface CompiledSessionChoreography {
  events: HandChoreographyEvent[]
  pedalEvents: HandPedalEvent[]
  hasLeftNotes: boolean
  hasRightNotes: boolean
  unassignedCount: number
  totalHandNotes: number
}

function clampMidi(midi: number): number {
  return Math.max(21, Math.min(108, Math.round(midi)))
}

function estimateFallbackFingers(notes: SessionNote[], side: Hand3dSide): number[] {
  const sorted = notes
    .map((note, idx) => ({ note, idx }))
    .sort((a, b) => a.note.noteId - b.note.noteId)
  const out = new Array<number>(notes.length).fill(3)
  const count = sorted.length
  if (count === 1) {
    const midi = sorted[0].note.noteId
    if (side === 'right') {
      out[sorted[0].idx] = midi < 60 ? 1 : midi < 65 ? 2 : midi < 70 ? 3 : midi < 76 ? 4 : 5
    } else {
      out[sorted[0].idx] = midi > 60 ? 1 : midi > 55 ? 2 : midi > 50 ? 3 : midi > 44 ? 4 : 5
    }
    return out
  }

  // Interval-aware finger assignment so close dyads/triads don't stretch thumb+pinky needlessly
  if (count === 2) {
    const span = sorted[1].note.noteId - sorted[0].note.noteId
    const pairRight = span <= 2 ? [1, 2] : span <= 4 ? [1, 3] : span <= 6 ? [1, 4] : [1, 5]
    for (let i = 0; i < 2; i++) {
      out[sorted[i].idx] = side === 'right' ? pairRight[i] : (6 - pairRight[i])
    }
    return out
  }

  const templates: Record<number, number[]> = {
    3: [1, 3, 5],
    4: [1, 2, 3, 5],
    5: [1, 2, 3, 4, 5],
  }
  const tpl = templates[Math.min(5, count)] ?? [1, 2, 3, 4, 5]
  for (let i = 0; i < count; i++) {
    const tIdx = Math.min(tpl.length - 1, Math.round((i / Math.max(1, count - 1)) * (tpl.length - 1)))
    const fingerRight = tpl[tIdx]
    const finger = side === 'right' ? fingerRight : (6 - fingerRight)
    out[sorted[i].idx] = finger
  }
  return out
}

function buildPlayableHandTrackMap(tracks: readonly TrackProperties[]): Map<number, boolean> {
  const map = new Map<number, boolean>()
  for (const track of tracks) {
    map.set(track.trackId, isTrackVisible(track) && !isTrackExcludedFromFingering(track))
  }
  return map
}

function isHandNotePlayableOnKey(midi: number): boolean {
  return midi >= 21 && midi <= 108
}

export function compileSessionChoreography(session: PlaySession): CompiledSessionChoreography {
  const playableTracks = buildPlayableHandTrackMap(session.tracks)
  const handSelection = session.handSelection

  const byHand: Record<Hand3dSide, SessionNote[]> = { left: [], right: [] }
  let unassignedCount = 0
  let totalHandNotes = 0

  for (const note of session.notes) {
    if (note.hand !== 'left' && note.hand !== 'right') continue
    if (handSelection !== 'both' && note.hand !== handSelection) continue
    if (playableTracks.get(note.trackId) === false) continue
    // Visual piano keys & falling notes always render at note.noteId (octaveShift only remaps MIDI input)
    if (!isHandNotePlayableOnKey(note.noteId)) continue
    totalHandNotes += 1
    if (!note.finger || note.finger < 1 || note.finger > 5) unassignedCount += 1
    byHand[note.hand].push(note)
  }

  const events: HandChoreographyEvent[] = []

  for (const side of ['left', 'right'] as const) {
    const notes = byHand[side]
    if (!notes.length) continue
    notes.sort((a, b) => a.start - b.start || a.noteId - b.noteId)

    // Track fingers still holding earlier notes so rolled chords don't steal an already-pressed finger
    const heldFingerEndUs = [0, 0, 0, 0, 0, 0]

    let i = 0
    while (i < notes.length) {
      const groupStart = notes[i].start
      const group: SessionNote[] = [notes[i]]
      i += 1
      while (i < notes.length && notes[i].start - groupStart <= CHORD_GROUP_US) {
        group.push(notes[i])
        i += 1
      }

      const fallbackFingers = estimateFallbackFingers(group, side)
      const usedFingers = new Set<number>()
      const chordItems: HandChoreographyNoteItem[] = []
      let maxDurUs = 0

      // Sort so notes with explicit fingers reserve their fingers first
      const indexed = group.map((note, idx) => ({ note, fallback: fallbackFingers[idx] }))
      indexed.sort((a, b) => {
        const aHas = a.note.finger ? 0 : 1
        const bHas = b.note.finger ? 0 : 1
        return aHas - bHas || a.note.noteId - b.note.noteId
      })

      for (const { note, fallback } of indexed) {
        const hasExplicit = Boolean(note.finger && note.finger >= 1 && note.finger <= 5)
        let finger = hasExplicit ? Math.round(note.finger!) : fallback
        const isHeldConflict = !hasExplicit && heldFingerEndUs[finger] > groupStart + 35_000
        if (usedFingers.has(finger) || isHeldConflict) {
          // Pick nearest unused (and ideally non-held) finger
          let bestFinger = finger
          let bestScore = 999
          for (let candidate = 1; candidate <= 5; candidate++) {
            if (usedFingers.has(candidate)) continue
            const heldPenalty = heldFingerEndUs[candidate] > groupStart + 35_000 ? 10 : 0
            const score = Math.abs(candidate - finger) + heldPenalty
            if (score < bestScore) {
              bestScore = score
              bestFinger = candidate
            }
          }
          finger = bestFinger
        }
        usedFingers.add(finger)

        const durUs = Math.max(45_000, note.end - groupStart)
        if (groupStart + durUs > heldFingerEndUs[finger]) {
          heldFingerEndUs[finger] = groupStart + durUs
        }
        if (durUs > maxDurUs) maxDurUs = durUs
        const vel = typeof note.velocity === 'number'
          ? Math.max(0.15, Math.min(1, note.velocity > 1 ? note.velocity / 127 : note.velocity))
          : 0.72

        chordItems.push({
          midi: clampMidi(note.noteId),
          finger,
          vel,
          dBeats: durUs / HAND3D_US_PER_BEAT,
        })
      }

      if (!chordItems.length) continue

      const dBeats = Math.max(0.09, maxDurUs / HAND3D_US_PER_BEAT)
      let maxVel = 0
      let sumVel = 0
      for (const item of chordItems) {
        const v = item.vel ?? 0.72
        if (v > maxVel) maxVel = v
        sumVel += v
      }
      const avgVel = chordItems.length > 0 ? sumVel / chordItems.length : 0.72
      const effVel = maxVel * 0.65 + avgVel * 0.35
      // Exact vpiano-3d-vue continuous dynamic accent curve: pp (~0.45) -> mf (~0.95) -> f (~1.25) -> ff (~1.48) -> fff (~1.68)
      const dynAccent = Math.max(0.42, Math.min(1.68, 0.32 + Math.pow(Math.max(0.08, Math.min(1, effVel)), 1.35) * 1.36))
      let spanSemi = 0
      if (chordItems.length >= 2) {
        let loM = 127
        let hiM = 0
        for (const item of chordItems) {
          if (item.midi < loM) loM = item.midi
          if (item.midi > hiM) hiM = item.midi
        }
        spanSemi = hiM - loM
      }
      const wristLift = chordItems.length >= 3 ? 1.3 : (spanSemi >= 10 ? 1.05 : 0)

      // Keep fingers pressed throughout each note's lit duration on PianoKeyboard
      // instead of cutting short notes at ~34% via staccato bounce.
      events.push({
        t: groupStart / HAND3D_US_PER_BEAT,
        d: dBeats,
        hand: side,
        notes: chordItems,
        staccato: false,
        accent: dynAccent,
        wristLift,
        wristRoll: 0,
        tuck: 0,
        nextThumbMidi: undefined,
      })
    }

    // Port vpiano-3d-vue thumb-under tuck & wrist roll cues from final hand event sequence
    const sideEvents = events.filter(ev => ev.hand === side)
    const dir = side === 'right' ? 1 : -1
    let thumbHeldUntil = -Infinity
    for (let idx = 0; idx < sideEvents.length; idx++) {
      const ev = sideEvents[idx]
      const nextEv = sideEvents[idx + 1]
      const thumbStillHeld = ev.t < thumbHeldUntil - 0.02
      if (
        !thumbStillHeld
        && ev.notes.length === 1
        && ev.notes[0].finger >= 3
        && nextEv?.notes.length === 1
        && nextEv.notes[0].finger === 1
        && (nextEv.notes[0].midi - ev.notes[0].midi) * dir > 0
      ) {
        ev.tuck = 0.75
        ev.nextThumbMidi = nextEv.notes[0].midi
        ev.wristLift = Math.max(ev.wristLift || 0, 1.0)
        ev.wristRoll = side === 'right' ? 0.12 : -0.12
      }
      for (const item of ev.notes) {
        if (item.finger === 1) {
          const endBeat = ev.t + (item.dBeats ?? ev.d)
          if (endBeat > thumbHeldUntil) thumbHeldUntil = endBeat
        }
      }
    }
  }

  events.sort((a, b) => a.t - b.t)

  const pedalEvents: HandPedalEvent[] = []
  for (const cc of session.controlChanges) {
    if (cc.controllerNumber !== 64) continue
    pedalEvents.push({
      beat: cc.timeUs / HAND3D_US_PER_BEAT,
      cc: 64,
      val: cc.value >= 64 ? 1 : 0,
    })
  }
  pedalEvents.sort((a, b) => a.beat - b.beat)

  return {
    events,
    pedalEvents,
    hasLeftNotes: byHand.left.length > 0,
    hasRightNotes: byHand.right.length > 0,
    unassignedCount,
    totalHandNotes,
  }
}

export function getSustainPedalAtBeat(pedalEvents: readonly HandPedalEvent[], beat: number): number {
  if (!pedalEvents.length) return 0
  let lo = 0
  let hi = pedalEvents.length - 1
  let idx = -1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    if (pedalEvents[mid].beat <= beat) {
      idx = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return idx >= 0 ? pedalEvents[idx].val : 0
}

export function resolveVisibleHands(
  mode: Hand3dVisibleHands,
  hasLeftNotes: boolean,
  hasRightNotes: boolean,
  handSelection?: 'left' | 'right' | 'both',
): { showLeft: boolean; showRight: boolean } {
  if (handSelection === 'left') return { showLeft: hasLeftNotes, showRight: false }
  if (handSelection === 'right') return { showLeft: false, showRight: hasRightNotes }
  if (mode === 'left') return { showLeft: true, showRight: false }
  if (mode === 'right') return { showLeft: false, showRight: true }
  if (mode === 'both') return { showLeft: true, showRight: true }
  // 'auto': show each hand that has visible notes; if empty song, show both hands resting
  if (!hasLeftNotes && !hasRightNotes) return { showLeft: true, showRight: true }
  return { showLeft: hasLeftNotes, showRight: hasRightNotes }
}

export function resolveWaitGuideNotes(session: PlaySession): {
  left: HandChoreographyNoteItem[] | null
  right: HandChoreographyNoteItem[] | null
} {
  if (session.mode !== 'noteMemory' || !session.melodyWaitNoteId) {
    return { left: null, right: null }
  }
  const waitNote = session.notes.find(n => n.id === session.melodyWaitNoteId)
  if (!waitNote) return { left: null, right: null }

  const chord = collectChordAtStart(session.notes, session.tracks, session.handSelection, waitNote.start, session)
  const pending = chord.filter(note => !session.melodyWaitLatchedNoteIds.has(note.id))
  const effectiveChord = pending.length ? pending : chord
  if (!effectiveChord.length) return { left: null, right: null }

  const playableTracks = buildPlayableHandTrackMap(session.tracks)
  const byHand: Record<Hand3dSide, SessionNote[]> = { left: [], right: [] }
  for (const note of effectiveChord) {
    if (playableTracks.get(note.trackId) === false) continue
    if (note.hand === 'left' || note.hand === 'right') {
      if (isHandNotePlayableOnKey(note.noteId)) byHand[note.hand].push(note)
    }
  }

  const toItems = (side: Hand3dSide): HandChoreographyNoteItem[] | null => {
    const list = byHand[side]
    if (!list.length) return null
    const fallbacks = estimateFallbackFingers(list, side)
    const used = new Set<number>()
    const items: HandChoreographyNoteItem[] = []
    for (let i = 0; i < list.length; i++) {
      const note = list[i]
      let finger = note.finger && note.finger >= 1 && note.finger <= 5 ? Math.round(note.finger) : fallbacks[i]
      if (used.has(finger)) {
        for (let c = 1; c <= 5; c++) {
          if (!used.has(c)) { finger = c; break }
        }
      }
      used.add(finger)
      items.push({
        midi: clampMidi(note.noteId),
        finger,
      })
    }
    return items
  }

  return {
    left: toItems('left'),
    right: toItems('right'),
  }
}

export function sessionNeedsAutoFingering(session: PlaySession): boolean {
  const playableTracks = buildPlayableHandTrackMap(session.tracks)
  let hasHandNotes = false
  let hasAnyAssigned = false
  for (const note of session.notes) {
    if (note.hand !== 'left' && note.hand !== 'right') continue
    if (playableTracks.get(note.trackId) === false) continue
    hasHandNotes = true
    if (note.finger && note.finger >= 1 && note.finger <= 5) {
      hasAnyAssigned = true
      break
    }
  }
  return hasHandNotes && !hasAnyAssigned
}
