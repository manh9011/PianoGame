import { isTrackVisible, type TrackProperties } from './trackProperties'
import type { HandSelection, PlayMode, PlaySession, SessionNote } from './playSession'
import { addActivePlaybackCounter, isPlaybackProfilerEnabled, setActivePlaybackGauge } from '../perf/playbackProfiler'
export const HIT_WINDOW_US = 330000
export const CHORD_START_TOLERANCE_US = 2000

const trackLookupCache = new WeakMap<TrackProperties[], Map<number, TrackProperties>>()
const noteOrderCache = new WeakMap<SessionNote[], boolean>()
const earliestWaitingCursorCache = new WeakMap<PlaySession, { notes: SessionNote[]; cursor: number; key: string }>()
const dueWaitingCursorCache = new WeakMap<PlaySession, { notes: SessionNote[]; cursor: number; lastUs: number; key: string }>()
const missCursorCache = new WeakMap<PlaySession, { notes: SessionNote[]; cursor: number; lastUs: number; key: string }>()

function trackById(tracks: TrackProperties[]) {
  const cached = trackLookupCache.get(tracks)
  if (cached) return cached
  const lookup = new Map(tracks.map(track => [track.trackId, track]))
  trackLookupCache.set(tracks, lookup)
  return lookup
}

function notesSortedByStart(notes: SessionNote[]) {
  const cached = noteOrderCache.get(notes)
  if (cached !== undefined) return cached
  for (let index = 1; index < notes.length; index += 1) {
    if (notes[index].start < notes[index - 1].start) {
      noteOrderCache.set(notes, false)
      return false
    }
  }
  noteOrderCache.set(notes, true)
  return true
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

function playableKey(tracks: TrackProperties[], handSelection: HandSelection, session?: PlaySession) {
  const range = session?.keyboardRange
  return [
    handSelection,
    session?.fingeringVersion ?? 0,
    range ? `${range.lowNote}:${range.highNote}` : '',
    tracks.map(track => `${track.trackId}:${track.mode}:${track.role ?? ''}:${isTrackVisible(track) ? 1 : 0}`).join('|'),
  ].join('|')
}

export function handMatches(selection: HandSelection, note: SessionNote) {
  if (note.hand === 'unknown') return false
  return selection === 'both' || note.hand === selection
}

export function isNoteInKeyboardRange(note: SessionNote, session: PlaySession): boolean {
  if (!session.keyboardRange) return true
  return note.noteId >= session.keyboardRange.lowNote && note.noteId <= session.keyboardRange.highNote
}

export function isPlayableNote(note: SessionNote, tracks: TrackProperties[], handSelection: HandSelection, session?: PlaySession) {
  const track = trackById(tracks).get(note.trackId)
  if (!track || track.mode !== 'youPlay' || !isTrackVisible(track) || !handMatches(handSelection, note)) return false
  if (session && !isNoteInKeyboardRange(note, session)) return false
  return true
}

export function resolveNoteStateAfterSeek(
  note: SessionNote,
  mode: PlayMode,
  tracks: TrackProperties[],
  handSelection: HandSelection,
  seekUs: number,
  outcomeStatus: 'hit' | 'missed' | undefined,
  session?: PlaySession,
): SessionNote['state'] {
  let state: SessionNote['state'] = outcomeStatus ?? 'waiting'
  // In Wait Mode (noteMemory), notes starting before seekUs must be marked 'done' so a small forward wheel scroll (< HIT_WINDOW_US) is not snapped back to the previous note.
  const doneThresholdUs = mode === 'noteMemory' ? seekUs : seekUs - HIT_WINDOW_US
  if (!outcomeStatus && isPlayableNote(note, tracks, handSelection, session) && note.start < doneThresholdUs) {
    state = 'done'
  }
  if (note.start >= seekUs) {
    state = 'waiting'
  }
  return state
}

export function playableWaitingNotes(notes: SessionNote[], tracks: TrackProperties[], handSelection: HandSelection, session?: PlaySession) {
  return notes.filter(note => isPlayableNote(note, tracks, handSelection, session) && note.state === 'waiting')
}

export function findEarliestPlayableWaitingStart(notes: SessionNote[], tracks: TrackProperties[], handSelection: HandSelection, session?: PlaySession) {
  if (!notesSortedByStart(notes)) {
    let earliest = Infinity
    for (const note of notes) {
      if (!isPlayableNote(note, tracks, handSelection, session) || note.state !== 'waiting') continue
      if (note.start < earliest) earliest = note.start
    }
    return Number.isFinite(earliest) ? earliest : null
  }

  if (!session) {
    for (const note of notes) {
      if (note.state === 'waiting' && isPlayableNote(note, tracks, handSelection, session)) return note.start
    }
    return null
  }

  const key = playableKey(tracks, handSelection, session)
  const cached = earliestWaitingCursorCache.get(session)
  const shouldReset = !cached || cached.notes !== notes || cached.key !== key
  const state = shouldReset ? { notes, cursor: 0, key } : cached
  if (shouldReset) earliestWaitingCursorCache.set(session, state)

  while (state.cursor < notes.length) {
    const note = notes[state.cursor]
    if (note.state === 'waiting' && isPlayableNote(note, tracks, handSelection, session)) return note.start
    state.cursor += 1
  }
  return null
}

export function findPlayableWaitingNoteDueBy(notes: SessionNote[], tracks: TrackProperties[], handSelection: HandSelection, currentUs: number, session?: PlaySession) {
  let scanned = 0
  if (!session || !notesSortedByStart(notes)) {
    for (const note of notes) {
      scanned += 1
      if (isPlayableNote(note, tracks, handSelection, session) && note.state === 'waiting' && note.start <= currentUs) {
        return { note, scanned }
      }
    }
    return { note: undefined, scanned }
  }

  const key = playableKey(tracks, handSelection, session)
  const cached = dueWaitingCursorCache.get(session)
  const structuralReset = !cached || cached.notes !== notes || cached.key !== key
  const rewindReset = !structuralReset && cached.lastUs > currentUs
  const shouldReset = structuralReset || rewindReset
  const resetCursor = rewindReset ? lowerBoundStart(notes, currentUs - CHORD_START_TOLERANCE_US) : 0
  if (rewindReset) addActivePlaybackCounter('simulation', 'noteMemoryDueCursorRewind')
  const state = shouldReset ? { notes, cursor: resetCursor, lastUs: currentUs, key } : cached
  if (shouldReset) dueWaitingCursorCache.set(session, state)

  while (state.cursor < notes.length) {
    const note = notes[state.cursor]
    scanned += 1
    if (note.start > currentUs) break
    if (note.state === 'waiting' && isPlayableNote(note, tracks, handSelection, session)) {
      state.lastUs = currentUs
      return { note, scanned }
    }
    state.cursor += 1
  }

  state.lastUs = currentUs
  return { note: undefined, scanned }
}

export function collectChordAtStart(notes: SessionNote[], tracks: TrackProperties[], handSelection: HandSelection, startUs: number, session?: PlaySession) {
  if (!notesSortedByStart(notes)) {
    return playableWaitingNotes(notes, tracks, handSelection, session)
      .filter(note => Math.abs(note.start - startUs) <= CHORD_START_TOLERANCE_US)
  }

  const fromIndex = lowerBoundStart(notes, startUs - CHORD_START_TOLERANCE_US)
  const chord: SessionNote[] = []
  for (let index = fromIndex; index < notes.length; index += 1) {
    const note = notes[index]
    if (note.start > startUs + CHORD_START_TOLERANCE_US) break
    if (note.state === 'waiting' && isPlayableNote(note, tracks, handSelection, session)) chord.push(note)
  }
  return chord
}

export function evaluateChordCompletion(
  chordNotes: SessionNote[],
  activePlayableNoteIds: ReadonlySet<number>,
  latchedNoteIds: Set<string>,
  hitNoteId: number,
  allowRolledChords: boolean,
): { complete: boolean; newlyLatched: SessionNote[] } {
  if (!allowRolledChords) {
    latchedNoteIds.clear()
    return {
      complete: chordNotes.every(chordNote => activePlayableNoteIds.has(chordNote.noteId)),
      newlyLatched: [],
    }
  }

  const newlyLatched: SessionNote[] = []
  for (const chordNote of chordNotes) {
    if ((chordNote.noteId === hitNoteId || activePlayableNoteIds.has(chordNote.noteId)) && !latchedNoteIds.has(chordNote.id)) {
      latchedNoteIds.add(chordNote.id)
      newlyLatched.push(chordNote)
    }
  }

  return {
    complete: chordNotes.every(chordNote => activePlayableNoteIds.has(chordNote.noteId) || latchedNoteIds.has(chordNote.id)),
    newlyLatched,
  }
}

export function findHit(notes: SessionNote[], tracks: TrackProperties[], handSelection: HandSelection, noteId: number, currentUs: number, session?: PlaySession): SessionNote | null {
  let best: SessionNote | null = null
  let bestDistance = Infinity
  const earliestStart = findEarliestPlayableWaitingStart(notes, tracks, handSelection, session)
  if (earliestStart === null) return null

  for (const note of collectChordAtStart(notes, tracks, handSelection, earliestStart, session)) {
    if (note.noteId !== noteId) continue
    const distance = Math.abs(note.start - currentUs)
    if (distance <= HIT_WINDOW_US && distance < bestDistance) { best = note; bestDistance = distance }
  }
  return best
}

export function markMisses(notes: SessionNote[], tracks: TrackProperties[], handSelection: HandSelection, currentUs: number, session?: PlaySession) {
  const missed: SessionNote[] = []
  const profileEnabled = isPlaybackProfilerEnabled()
  let scannedNotes = 0

  if (!session || !notesSortedByStart(notes)) {
    for (const note of notes) {
      scannedNotes += 1
      if (isPlayableNote(note, tracks, handSelection, session) && note.state === 'waiting' && currentUs > note.start + HIT_WINDOW_US) {
        note.state = 'missed'
        missed.push(note)
      }
    }
    if (profileEnabled) {
      addActivePlaybackCounter('simulation', 'markMissesScanned', scannedNotes)
      addActivePlaybackCounter('simulation', 'markMissesMissed', missed.length)
      setActivePlaybackGauge('simulation', 'markMissesUsedSortedPath', 0)
    }
    return missed
  }

  const key = playableKey(tracks, handSelection, session)
  const cached = missCursorCache.get(session)
  const shouldReset = !cached || cached.notes !== notes || cached.lastUs > currentUs || cached.key !== key
  const state = shouldReset ? { notes, cursor: 0, lastUs: currentUs, key } : cached
  if (shouldReset) missCursorCache.set(session, state)

  while (state.cursor < notes.length) {
    const note = notes[state.cursor]
    scannedNotes += 1
    if (currentUs <= note.start + HIT_WINDOW_US) break
    if (note.state === 'waiting' && isPlayableNote(note, tracks, handSelection, session)) {
      note.state = 'missed'
      missed.push(note)
    }
    state.cursor += 1
  }
  state.lastUs = currentUs
  if (profileEnabled) {
    addActivePlaybackCounter('simulation', 'markMissesScanned', scannedNotes)
    addActivePlaybackCounter('simulation', 'markMissesMissed', missed.length)
    setActivePlaybackGauge('simulation', 'markMissesUsedSortedPath', 1)
    setActivePlaybackGauge('simulation', 'markMissesCursorReset', shouldReset ? 1 : 0)
  }
  return missed
}

export function computeAutoPlayReleaseUs(
  note: Pick<SessionNote, 'start' | 'end'>,
  currentUs: number,
  minHoldUs = 80_000,
): number {
  return Math.max(note.end, Math.max(currentUs, note.start) + minHoldUs)
}

export function collectDueAutoPlayReleases(
  releases: Map<number, number>,
  currentUs: number,
): number[] {
  const due: number[] = []
  for (const [inputNoteId, releaseUs] of releases) {
    if (releaseUs <= currentUs) {
      due.push(inputNoteId)
      releases.delete(inputNoteId)
    }
  }
  return due
}
