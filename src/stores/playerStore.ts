import { acceptHMRUpdate, defineStore } from 'pinia'
import type { SongMetadata } from '../types/song'
import type { StoredFingeringAssignment } from '../types/profile'
import { base64ToBuffer, loadSongMidiData, loadSongMusicXmlData, loadSongCompressedMusicXmlData } from '../modules/library/songLibrary'
import { parseMidi } from '../modules/midi/midiParser'
import { translateControlChanges, translateNotes } from '../modules/midi/midiNoteTranslator'
import type { MidiBookmarkSource, TranslatedControlChange } from '../modules/midi/midiTypes'
import { buildTempoMap, pulseToMicroseconds } from '../modules/midi/midiTempo'
import { clampTrackVolume, createDefaultTrackProperties, DEFAULT_TRACK_VOLUME, getBackgroundTrackIds, getEffectiveTrackVolume, isTrackExcludedFromFingering, isTrackMuted, isTrackRoleComplete, isTrackVisible, resolveTrackModeForSession, roleToHandAssignment, roleToTrackMode, TRACK_ROLE_COLORS, type NoteCustomRole, type TrackMode, type TrackProperties, type TrackRole } from '../modules/game/trackProperties'
import { PLAY_MODE_CONFIGS, clampLeadInDuration, clampOctaveShift, clampZoomPercent, clampSpeed, createBackgroundScores, createPlaySession, type BackgroundScoreHand, type ConfigureSessionOptions, type FailureReason, type LoopState, type PlaySession, type SessionNote } from '../modules/game/playSession'
import { getKeyboardRange } from '../modules/render/keyboardRange'
import { getKeySignatureAccidentals } from '../modules/render/pianoLabels'
import { MidiPlayerClock } from '../modules/midi/midiPlayerClock'
import { CHORD_START_TOLERANCE_US, collectChordAtStart, collectDueAutoPlayReleases, computeAutoPlayReleaseUs, evaluateChordCompletion, findEarliestPlayableWaitingStart, findHit, findPlayableWaitingNoteDueBy, HIT_WINDOW_US, isPlayableNote, markMisses, resolveNoteStateAfterSeek } from '../modules/game/hitDetection'
import { awardHoldPoints, createScoreState, recordHit, recordMiss, recordMisses, recordPassiveRealTime, recordStray, resetSpeedTrackingAnchor, stopHoldsForInput, summarizeScoreWithinRange, trimScoreAfter, updateSpeedTracking, type ScoreState } from '../modules/game/scoring'
import { summarizeStats, type SongPlayStats } from '../modules/game/songStatistics'
import { assignHands, inferHandByPitch } from '../modules/game/handAssignment'
import { generateAutoPedalEvents, mergeTemporarySustainPedal, type AutoPedalMode } from '../modules/game/autoPedal'
import { buildLoopGrid, nearestLoopGridIndex, moveLoopRange } from '../modules/game/loopGrid'
import { buildKaraokeLines, buildKaraokeLinesFromSyllables, type KaraokeLine } from '../modules/game/karaokeLyrics'
import { decompressMxlBase64, extractTimedLyrics } from '../modules/musicxml/musicXmlLyrics'
import { requestPianoFingering } from '../modules/fingering/fingeringClient'
import type { FingeringAssignment, FingerNumber, HandSizePreset, OverflowVoiceMode } from '../modules/fingering/fingeringTypes'
import { AutoNotePlayer } from '../modules/audio/autoNotePlayer'
import { MetronomePlayer, type MetronomeBeat } from '../modules/audio/metronomePlayer'
import { SimpleSynth } from '../modules/audio/simpleSynth'
import { sharedSoundFontEngine } from '../modules/audio/soundfontEngine'
import { useSettingsStore } from './settingsStore'
import { useProfileStore } from './profileStore'
import { addActivePlaybackCounter, addPlaybackCounter, beginSimulationTick, endSimulationTick, isPlaybackProfilerDetailEnabled, measurePlaybackSpan, recordPlaybackEvent, setPlaybackGauge } from '../modules/perf/playbackProfiler'

function getTimeSignatures(midi: ReturnType<typeof parseMidi>) {
  const signatures = midi.events
    .filter(event => event.type === 'timeSignature' && event.numerator && event.denominator)
    .map(event => ({ pulse: event.pulse, numerator: event.numerator ?? 4, denominator: event.denominator ?? 4 }))
    .sort((a, b) => a.pulse - b.pulse)
  if (!signatures.length || signatures[0].pulse > 0) signatures.unshift({ pulse: 0, numerator: 4, denominator: 4 })
  return signatures
}

function createMeasureGrid(midi: ReturnType<typeof parseMidi>, tempoMap: ReturnType<typeof buildTempoMap>) {
  const pulses = new Set<number>()
  const signatures = getTimeSignatures(midi)
  for (let i = 0; i < signatures.length; i++) {
    const signature = signatures[i]
    const next = signatures[i + 1]
    const pulsesPerMeasure = midi.header.ticksPerQuarter * signature.numerator * (4 / signature.denominator)
    if (pulsesPerMeasure <= 0) continue
    const endPulse = next?.pulse ?? midi.durationPulse + pulsesPerMeasure
    for (let pulse = signature.pulse; pulse <= endPulse; pulse += pulsesPerMeasure) {
      pulses.add(Math.round(pulse))
    }
  }

  return [...pulses]
    .sort((a, b) => a - b)
    .map(pulse => pulseToMicroseconds(pulse, midi.header.ticksPerQuarter, tempoMap))
}

function createMetronomeBeatGrid(midi: ReturnType<typeof parseMidi>, tempoMap: ReturnType<typeof buildTempoMap>): MetronomeBeat[] {
  const beats: MetronomeBeat[] = []
  const signatures = getTimeSignatures(midi)

  for (let i = 0; i < signatures.length; i++) {
    const signature = signatures[i]
    const next = signatures[i + 1]
    const pulsesPerBeat = midi.header.ticksPerQuarter * (4 / signature.denominator)
    const pulsesPerMeasure = pulsesPerBeat * signature.numerator
    if (pulsesPerBeat <= 0 || pulsesPerMeasure <= 0) continue

    const startPulse = Math.max(0, signature.pulse)
    const endPulse = next?.pulse ?? midi.durationPulse + pulsesPerMeasure
    for (let pulse = startPulse; pulse <= endPulse; pulse += pulsesPerBeat) {
      const beatInMeasure = Math.round((pulse - signature.pulse) / pulsesPerBeat) % signature.numerator
      beats.push({
        timeUs: pulseToMicroseconds(Math.round(pulse), midi.header.ticksPerQuarter, tempoMap),
        firstBeat: beatInMeasure === 0,
      })
    }
  }

  return beats
    .sort((a, b) => a.timeUs - b.timeUs)
    .filter((beat, index, all) => index === 0 || beat.timeUs !== all[index - 1].timeUs)
}

const BOOKMARK_COLORS: Record<MidiBookmarkSource, string> = {
  metadata: '#FF7F00',
  keySignature: '#a855f7',
  midiMarker: '#22d3ee',
}

function handForRole(role: TrackRole | undefined) {
  if (role === 'left' || role === 'right') return role
  if (role === 'background') return 'unknown'
  return undefined
}

function applyTrackRoleToNotes(
  session: PlaySession,
  trackId: number,
  role: TrackRole | undefined,
  options: { clearOverrides?: boolean } = {},
): boolean {
  let fingerCleared = false
  if (role === 'custom') {
    const track = session.tracks.find(item => item.trackId === trackId)
    const customMap = track?.customNoteHands ?? {}
    session.notes = session.notes.map(note => {
      if (note.trackId !== trackId) return note
      const custom = customMap[note.id]
      if (custom === 'background') {
        const hadFinger = note.finger != null || note.fingerSource !== undefined || note.fingerCost !== undefined
        if (hadFinger) fingerCleared = true
        if (note.hand === 'unknown' && note.handOverride && !hadFinger) return note
        return {
          ...note,
          hand: 'unknown',
          handOverride: true,
          finger: null,
          fingerSource: undefined,
          fingerCost: undefined,
        }
      }
      if (custom === 'left' || custom === 'right') {
        const clearAutoFinger = note.hand !== custom && note.fingerSource !== 'manual' && note.finger != null
        if (clearAutoFinger) fingerCleared = true
        if (note.hand === custom && note.handOverride && !clearAutoFinger) return note
        return {
          ...note,
          hand: custom,
          handOverride: true,
          ...(clearAutoFinger ? { finger: null, fingerSource: undefined, fingerCost: undefined } : {}),
        }
      }
      const nextHand = note.defaultHand ?? inferHandByPitch(note.noteId)
      const clearAutoFinger = note.hand !== nextHand && note.fingerSource !== 'manual' && note.finger != null
      if (clearAutoFinger) fingerCleared = true
      if (note.hand === nextHand && !note.handOverride && !clearAutoFinger) return note
      return {
        ...note,
        hand: nextHand,
        handOverride: undefined,
        ...(clearAutoFinger ? { finger: null, fingerSource: undefined, fingerCost: undefined } : {}),
      }
    })
    if (fingerCleared) markFingeringChanged(session)
    else markKeyboardVisualChanged(session)
    return fingerCleared
  }

  const hand = handForRole(role)
  if (!hand) return false
  if (role === 'background') {
    session.notes = session.notes.map(note => {
      if (note.trackId !== trackId) return note
      const hadFinger = note.finger != null || note.fingerSource !== undefined || note.fingerCost !== undefined
      if (hadFinger) fingerCleared = true
      if (note.hand === 'unknown' && !note.handOverride && !hadFinger) return note
      return {
        ...note,
        hand: 'unknown',
        handOverride: undefined,
        finger: null,
        fingerSource: undefined,
        fingerCost: undefined,
      }
    })
  } else {
    session.notes = session.notes.map(note => {
      if (note.trackId !== trackId) return note
      if (!options.clearOverrides && note.handOverride) return note
      return {
        ...note,
        hand,
        ...(options.clearOverrides ? { handOverride: undefined } : {}),
      }
    })
  }
  if (fingerCleared) markFingeringChanged(session)
  else markKeyboardVisualChanged(session)
  return fingerCleared
}

function applyFingeringAssignments(session: PlaySession, assignments: FingeringAssignment[], clearUnassignedAuto = false) {
  const byNoteId = new Map(assignments.map(assignment => [assignment.noteId, assignment]))
  const backgroundTrackIds = getBackgroundTrackIds(session.tracks)
  session.notes = session.notes.map(note => {
    if (backgroundTrackIds.has(note.trackId)) {
      if (note.hand !== 'unknown' || note.finger != null || note.fingerSource !== undefined || note.fingerCost !== undefined) {
        return {
          ...note,
          hand: 'unknown',
          finger: null,
          fingerSource: undefined,
          fingerCost: undefined,
        }
      }
      return note
    }
    const assignment = byNoteId.get(note.id)
    if (!assignment) {
      if (clearUnassignedAuto && (note.hand === 'left' || note.hand === 'right') && note.fingerSource !== 'manual') {
        return {
          ...note,
          finger: null,
          fingerSource: undefined,
          fingerCost: undefined,
        }
      }
      return note
    }
    return {
      ...note,
      hand: assignment.hand,
      finger: assignment.finger,
      fingerSource: assignment.source,
      fingerCost: assignment.cost,
    }
  })
  markFingeringChanged(session)
}

function toFingerNumber(value: number | null | undefined): FingerNumber | null {
  return value && value >= 1 && value <= 5 ? value as FingerNumber : null
}

function persistSessionFingering(songId: string | undefined, session: PlaySession, handSize?: HandSizePreset) {
  if (!songId) return
  const backgroundTrackIds = getBackgroundTrackIds(session.tracks)
  const assignments = session.notes
    .filter(note => !backgroundTrackIds.has(note.trackId) && (note.finger || note.handOverride) && (note.hand === 'left' || note.hand === 'right'))
    .map(note => ({
      noteId: note.id,
      hand: note.hand as 'left' | 'right',
      finger: note.finger ?? null,
      source: note.fingerSource ?? 'manual' as const,
      cost: note.fingerCost,
      ...(note.handOverride ? { handOverride: true } : {}),
    }))
  useProfileStore().saveFingering(songId, assignments, handSize)
}

function restoreSavedFingering(songId: string, session: PlaySession) {
  const saved = useProfileStore().fingeringFor(songId)
  if (!saved?.assignments.length) return
  const backgroundTrackIds = getBackgroundTrackIds(session.tracks)
  const byNoteId = new Map(saved.assignments.map(assignment => [assignment.noteId, assignment]))
  session.notes = session.notes.map(note => {
    if (backgroundTrackIds.has(note.trackId)) return note
    const assignment = byNoteId.get(note.id)
    if (!assignment) return note
    const finger = toFingerNumber(assignment.finger)
    const handOverride = Boolean(assignment.handOverride)
    if (!finger && !handOverride) return note
    return {
      ...note,
      hand: assignment.hand,
      ...(handOverride ? { handOverride: true } : {}),
      ...(finger ? {
        finger,
        fingerSource: assignment.source,
        fingerCost: assignment.cost,
      } : {}),
    }
  })
  markFingeringChanged(session)
}

function persistSessionTrackSettings(songId: string | undefined, session: PlaySession) {
  if (!songId) return
  useProfileStore().saveTrackSettings(songId, session.tracks.map(track => ({
    trackId: track.trackId,
    mode: track.mode,
    muted: Boolean(track.muted),
    volume: clampTrackVolume(track.volume),
    color: track.color,
    hitColor: track.hitColor,
    blackColor: track.blackColor,
    handAssignment: track.handAssignment,
    role: track.role,
    ...(track.role === 'custom' && track.customNoteHands ? { customNoteHands: { ...track.customNoteHands } } : {}),
    instrumentProgram: track.instrumentProgram,
  })))
}

function restoreSavedTrackSettings(songId: string, session: PlaySession) {
  const saved = useProfileStore().trackSettingsFor(songId)
  if (!saved?.tracks.length) return
  const byTrackId = new Map(saved.tracks.map(track => [track.trackId, track]))
  session.tracks = session.tracks.map(track => {
    const savedTrack = byTrackId.get(track.trackId)
    if (!savedTrack) return track
    const legacyMuted = savedTrack.muted === undefined && savedTrack.mode === 'notPlayed'
    const role = savedTrack.role ?? track.role
    const mode = legacyMuted ? roleToTrackMode(role, 'listen') : savedTrack.mode
    const muted = legacyMuted ? true : Boolean(savedTrack.muted)
    const volume = clampTrackVolume(savedTrack.volume)
    return {
      ...track,
      mode,
      muted,
      volume,
      color: savedTrack.color,
      hitColor: savedTrack.hitColor ?? track.hitColor,
      blackColor: savedTrack.blackColor ?? track.blackColor,
      handAssignment: savedTrack.handAssignment ?? roleToHandAssignment(role),
      role,
      ...(role === 'custom' && savedTrack.customNoteHands ? { customNoteHands: { ...savedTrack.customNoteHands } } : {}),
      instrumentProgram: savedTrack.instrumentProgram,
    }
  })
  for (const track of session.tracks) applyTrackRoleToNotes(session, track.trackId, track.role)
  session.needsTrackConfiguration = session.tracks.some(track => !isTrackRoleComplete(track))
}

function resolveInputTrackForPlayback(session: PlaySession, hit: SessionNote | null, explicitTrackId?: number): TrackProperties | undefined {
  if (hit) return session.tracks.find(track => track.trackId === hit.trackId)
  if (explicitTrackId != null) return session.tracks.find(track => track.trackId === explicitTrackId)
  if (session.mode !== 'listen') {
    const practicedTracks = session.tracks.filter(track =>
      track.mode === 'youPlay' &&
      (session.handSelection === 'both' || track.role === 'custom' || track.role === session.handSelection || track.handAssignment === session.handSelection)
    )
    if (practicedTracks.length) {
      return practicedTracks.find(track => !isTrackMuted(track)) ?? practicedTracks[0]
    }
  }
  return session.tracks.find(track => !isTrackMuted(track) && isTrackVisible(track))
    ?? session.tracks.find(track => !isTrackMuted(track))
    ?? session.tracks[0]
}

function updateTrack(session: PlaySession | null, trackId: number, updater: (track: TrackProperties) => void) {
  const track = session?.tracks.find(item => item.trackId === trackId)
  if (!session || !track) return false
  updater(track)
  return true
}

function markKeyboardVisualChanged(session: PlaySession) {
  session.keyboardVisualVersion += 1
}

function markFingeringChanged(session: PlaySession) {
  session.fingeringVersion += 1
  markKeyboardVisualChanged(session)
}

const performanceAutoPlayReleases = new Map<number, number>()

function clearActiveNoteMetadata(session: PlaySession) {
  performanceAutoPlayReleases.clear()
  session.activeNotes.clear()
  session.activeNotePlayableIds.clear()
  session.activeNoteHands.clear()
  session.activeNoteTrackIds.clear()
  session.activeNotePressCounts.clear()
  session.autoActiveNotes.clear()
  session.autoActiveNoteHands.clear()
  session.autoActiveNoteTrackIds.clear()
  session.autoActiveNotePressCounts.clear()
  markKeyboardVisualChanged(session)
}


function countWaitingNotes(session: PlaySession) {
  if (!isPlaybackProfilerDetailEnabled()) return 0
  let total = 0
  for (const note of session.notes) if (note.state === 'waiting') total += 1
  return total
}

function playableAutoTestNotes(session: PlaySession, currentUs: number) {
  return session.notes.filter(note =>
    note.state === 'waiting' &&
    note.start <= currentUs &&
    isPlayableNote(note, session.tracks, session.handSelection, session)
  )
}

function resetBackgroundScores(session: PlaySession) {
  session.backgroundScores = createBackgroundScores(session.handSelection, session.modeConfig.scoringEnabled)
}

function activeScoresFor(session: PlaySession): ScoreState[] {
  const scores = [session.score]
  if (session.backgroundScores?.left) scores.push(session.backgroundScores.left)
  if (session.backgroundScores?.right) scores.push(session.backgroundScores.right)
  return scores
}

function scoreForHand(session: PlaySession, hand: BackgroundScoreHand) {
  return session.backgroundScores?.[hand]
}

function backgroundHandForNote(note: SessionNote): BackgroundScoreHand | null {
  return note.hand === 'left' || note.hand === 'right' ? note.hand : null
}

function recordMissForSessionNote(session: PlaySession, note: SessionNote) {
  recordMiss(session.score, note)
  const hand = backgroundHandForNote(note)
  const handScore = hand ? scoreForHand(session, hand) : undefined
  if (handScore) recordMiss(handScore, note)
}

function recordMissesForSessionNotes(session: PlaySession, notes: SessionNote[]) {
  recordMisses(session.score, notes)
  const leftNotes = notes.filter(note => note.hand === 'left')
  const rightNotes = notes.filter(note => note.hand === 'right')
  if (leftNotes.length && session.backgroundScores?.left) recordMisses(session.backgroundScores.left, leftNotes)
  if (rightNotes.length && session.backgroundScores?.right) recordMisses(session.backgroundScores.right, rightNotes)
}

function recordHitForSessionNote(session: PlaySession, note: SessionNote, hitAtUs: number, inputNoteId: number, nowMs: number) {
  recordHit(session.score, note, hitAtUs, inputNoteId, nowMs)
  const hand = backgroundHandForNote(note)
  const handScore = hand ? scoreForHand(session, hand) : undefined
  if (handScore) recordHit(handScore, note, hitAtUs, inputNoteId, nowMs)
}

function inferStrayHand(session: PlaySession, _playableNoteId: number): BackgroundScoreHand | null {
  const currentUs = session.currentUs
  const candidates = session.notes.filter(note =>
    note.state === 'waiting' &&
    isPlayableNote(note, session.tracks, session.handSelection, session) &&
    Math.abs(note.start - currentUs) <= HIT_WINDOW_US
  )
  const hands = new Set<BackgroundScoreHand>()
  for (const note of candidates) {
    const hand = backgroundHandForNote(note)
    if (hand) hands.add(hand)
  }
  return hands.size === 1 ? [...hands][0] : null
}

function recordStrayForTargets(session: PlaySession, atUs: number, playableNoteId?: number) {
  recordStray(session.score, atUs)
  if (playableNoteId === undefined) return
  const hand = inferStrayHand(session, playableNoteId)
  const handScore = hand ? scoreForHand(session, hand) : undefined
  if (handScore) recordStray(handScore, atUs)
}

function summarizeCompletedStats(session: PlaySession) {
  const stats = summarizeStats(session.score, session)
  const batch = [stats]
  if (session.handSelection === 'both' && session.modeConfig.scoringEnabled) {
    if (session.backgroundScores?.left) batch.push(summarizeStats(session.backgroundScores.left, session, { handSelection: 'left' }))
    if (session.backgroundScores?.right) batch.push(summarizeStats(session.backgroundScores.right, session, { handSelection: 'right' }))
  }
  return { stats, batch }
}

function flushMelodyWaitTracking(session: PlaySession, nowMs: number) {
  if (session.mode !== 'noteMemory' || !session.melodyWaitStartedMs) return
  const realUs = Math.max(0, (nowMs - session.melodyWaitStartedMs) * 1000)
  if (!realUs) {
    session.melodyWaitStartedMs = undefined
    return
  }
  for (const score of activeScoresFor(session)) recordPassiveRealTime(score, session.currentUs, realUs)
  session.melodyWaitStartedMs = undefined
}

function resumeMelodyWaitTracking(session: PlaySession, nowMs: number) {
  if (session.mode !== 'noteMemory' || !session.melodyWaitNoteId || session.melodyWaitStartedMs) return
  session.melodyWaitStartedMs = nowMs
}

const BOOKMARK_SEEK_EPSILON_US = 10_000
const FALLBACK_BOOKMARK_US = 1_000_000
const SEEK_PRE_ROLL_US = 3_000_000

export interface LoopAttemptSummary {
  id: string
  loopIndex: number
  score: number
  errorCount: number
  totalNotes: number
  startedAtUs: number
  endedAtUs: number
  completedAt: number
}

export type NoteInputSource = 'midi' | 'pointer' | 'computer' | 'microphone' | 'auto'

export interface NoteInputOptions {
  velocity?: number
  source?: NoteInputSource
  trackId?: number
  inputDeviceId?: string
  inputDeviceName?: string
}

export interface NoteInputEvent {
  noteId: number
  on: boolean
  velocity: number
  source: NoteInputSource
  atMs: number
}

type NoteInputListener = (event: NoteInputEvent) => void

const noteInputListeners = new Set<NoteInputListener>()

function emitNoteInput(event: NoteInputEvent) {
  for (const listener of noteInputListeners) listener(event)
}

export function isLoopRegionConfigured(loop?: LoopState | null) {
  if (!loop) return false
  return (loop.startUs > 0 || loop.endUs > 0) && loop.endUs > loop.startUs
}

function clampLoopRegion(startUs: number, endUs: number, durationUs: number) {
  const start = Math.max(0, Math.min(durationUs, startUs))
  const end = Math.max(0, Math.min(durationUs, endUs))
  return { startUs: start, endUs: end }
}

function getBookmarkSeekPoints(session: PlaySession) {
  const settings = useSettingsStore()
  const durationUs = Math.max(0, session.loopState.durationUs)
  const visibleSessionPoints = session.bookmarks
    .filter(bookmark => {
      if (bookmark.source === 'metadata') return settings.showMetadataBookmarks
      if (bookmark.source === 'keySignature') return settings.showKeySignatureBookmarks
      if (bookmark.source === 'midiMarker') return settings.showMidiMarkers
      return settings.showMyBookmarks
    })
    .map(bookmark => bookmark.timeUs)
  const visibleUserPoints = settings.showMyBookmarks
    ? session.userBookmarks.map(bookmark => bookmark.timeUs)
    : []
  const points = [...visibleSessionPoints, ...visibleUserPoints]
    .filter(timeUs => timeUs >= 0 && timeUs <= durationUs)
    .sort((a, b) => a - b)

  const uniquePoints = points.filter((timeUs, index) => index === 0 || timeUs !== points[index - 1])
  return uniquePoints.length ? uniquePoints : [Math.min(FALLBACK_BOOKMARK_US, durationUs)]
}

function createSessionBookmarks(midi: ReturnType<typeof parseMidi>, tempoMap: ReturnType<typeof buildTempoMap>) {
  return midi.bookmarks.map((bookmark, index) => ({
    id: `${bookmark.source}:${bookmark.pulse}:${index}`,
    timeUs: pulseToMicroseconds(bookmark.pulse, midi.header.ticksPerQuarter, tempoMap),
    source: bookmark.source,
    label: bookmark.label,
    color: BOOKMARK_COLORS[bookmark.source],
  }))
}

function createSessionKeySignatures(midi: ReturnType<typeof parseMidi>, tempoMap: ReturnType<typeof buildTempoMap>) {
  return midi.keySignatures.map((signature, index) => ({
    id: `key:${signature.pulse}:${index}`,
    timeUs: pulseToMicroseconds(signature.pulse, midi.header.ticksPerQuarter, tempoMap),
    label: signature.label,
    key: signature.key,
    scale: signature.scale,
    accidentals: getKeySignatureAccidentals(signature.key, signature.scale),
  }))
}

export const usePlayerStore = defineStore('player', {
  state: () => ({
    song: null as SongMetadata | null,
    loadedProfileId: '' as string,
    session: null as PlaySession | null,
    karaokeLines: [] as KaraokeLine[],
    clock: null as MidiPlayerClock | null,
    stats: null as SongPlayStats | null,
    completedStatsBatch: [] as SongPlayStats[],
    autoPlayer: new AutoNotePlayer(),
    metronome: new MetronomePlayer(),
    inputSynth: new SimpleSynth(),
    currentProgress: 0,
    trackPreviewPlayer: new AutoNotePlayer(),
    trackPreviewClock: null as MidiPlayerClock | null,
    trackPreviewSession: null as PlaySession | null,
    trackPreviewTrackId: null as number | null,
    trackPreviewRunning: false,
    performanceAutoPlay: false,
    performanceAutoPlayUsed: false,
    fingeringGenerating: false,
    fingeringError: null as string | null,
    pendingFingeringSuggestions: {} as Record<string, { hand: 'left' | 'right'; finger: number; cost: number }>,
    playbackManuallyStopped: false,
    playbackRunning: false,
    playbackOutputBlocked: false,
    playbackOutputBlockCount: 0,
    resumeMelodyWaitAfterUnblock: false,
    interactionLocked: false,
    loopAttemptHistory: [] as LoopAttemptSummary[],
    loopAttemptCounter: 0,
    pedalState: { sustain: false, sostenuto: false, soft: false },
    pedalEventIndex: 0,
    originalControlChanges: [] as TranslatedControlChange[],
    temporaryPedalMode: 'original' as AutoPedalMode,
    temporaryPedalVersion: 0,
    loopSnapByBeat: false,
  }),
  getters: {
    loopSnapGrid: state => {
      const session = state.session
      return session ? buildLoopGrid(session.measureGridUs, session.metronomeBeatGrid.map(beat => beat.timeUs), session.loopState.durationUs, state.loopSnapByBeat) : []
    },
    canSeek: state => {
      if (!state.session?.setupComplete || state.session.mode === 'performance') return false
      if (state.session.mode === 'listen') return true
      return !state.stats && !state.session.finished
    },
    loopRegionConfigured: state => isLoopRegionConfigured(state.session?.loopState),
    recentLoopAttempts: state => state.loopAttemptHistory.slice(-5).reverse(),
    bestLoopAttempt: state => state.loopAttemptHistory.reduce<LoopAttemptSummary | null>((best, attempt) => {
      if (!best) return attempt
      if (attempt.score !== best.score) return attempt.score > best.score ? attempt : best
      if (attempt.errorCount !== best.errorCount) return attempt.errorCount < best.errorCount ? attempt : best
      return attempt.loopIndex > best.loopIndex ? attempt : best
    }, null),
  },
  actions: {
    refreshKeyboardRange() {
      const session = this.session
      if (!session) return
      const settings = useSettingsStore()
      session.keyboardRange = getKeyboardRange(settings.keyboardRangeMode, session.notes, settings.customKeyboardRange)
      if (session.setupComplete) {
        const doneThresholdUs = session.mode === 'noteMemory'
          ? session.currentUs - CHORD_START_TOLERANCE_US
          : session.currentUs - HIT_WINDOW_US
        for (const note of session.notes) {
          if (note.state === 'waiting' && note.start < doneThresholdUs) {
            note.state = 'done'
          }
        }
        this.reconcileMelodyWaitState(session)
      }
      markKeyboardVisualChanged(session)
    },
    reconcileMelodyWaitState(session: PlaySession) {
      if (!session.setupComplete || !session.melodyWaitNoteId) return
      const waitNote = session.notes.find(note => note.id === session.melodyWaitNoteId)
      const waitUs = waitNote?.start ?? session.currentUs
      const remainingChord = collectChordAtStart(session.notes, session.tracks, session.handSelection, waitUs, session)
      const allowRolledChords = useSettingsStore().waitModeRolledChords

      if (!remainingChord.length) {
        session.melodyWaitNoteId = undefined
        session.melodyWaitStartedMs = undefined
        session.melodyWaitLatchedNoteIds.clear()
      } else {
        if (!waitNote || !isPlayableNote(waitNote, session.tracks, session.handSelection, session)) {
          session.melodyWaitNoteId = remainingChord[0].id
        }
        const remainingIds = new Set(remainingChord.map(note => note.id))
        for (const latchedId of session.melodyWaitLatchedNoteIds) {
          if (!remainingIds.has(latchedId)) session.melodyWaitLatchedNoteIds.delete(latchedId)
        }
        if (!allowRolledChords || remainingChord.every(note => session.melodyWaitLatchedNoteIds.has(note.id))) {
          session.melodyWaitLatchedNoteIds.clear()
        }
      }

      if (!this.playbackOutputBlocked) {
        this.autoPlayer.pauseForMelodyWait(session, waitUs)
        if (remainingChord.length) {
          this.autoPlayer.sendKeyLightsForNotes(
            allowRolledChords
              ? remainingChord.filter(note => !session.melodyWaitLatchedNoteIds.has(note.id))
              : remainingChord
          )
        }
      }
      markKeyboardVisualChanged(session)
      if (!remainingChord.length && !this.playbackOutputBlocked && !this.interactionLocked && !this.playbackManuallyStopped && !this.clock?.state.running && !session.finished) {
        this.start()
      }
    },
    enterMelodyWait(session: PlaySession, waitNote: SessionNote, nowMs = performance.now()) {
      const waitChord = collectChordAtStart(session.notes, session.tracks, session.handSelection, waitNote.start, session)
      const allowRolledChords = useSettingsStore().waitModeRolledChords
      if (allowRolledChords) {
        const waitChordIds = new Set(waitChord.map(note => note.id))
        for (const latchedId of session.melodyWaitLatchedNoteIds) {
          if (!waitChordIds.has(latchedId)) session.melodyWaitLatchedNoteIds.delete(latchedId)
        }
      } else {
        session.melodyWaitLatchedNoteIds.clear()
      }
      session.melodyWaitNoteId = waitNote.id
      session.melodyWaitStartedMs = nowMs
      markKeyboardVisualChanged(session)
      session.currentUs = waitNote.start
      session.finished = false
      session.paused = true
      this.autoPlayer.pauseForMelodyWait(session, waitNote.start)
      this.autoPlayer.sendKeyLightsForNotes(
        allowRolledChords
          ? waitChord.filter(note => !session.melodyWaitLatchedNoteIds.has(note.id))
          : waitChord
      )
      for (const score of activeScoresFor(session)) resetSpeedTrackingAnchor(score, waitNote.start, nowMs)
      this.clock?.pause()
      this.clock?.seek(waitNote.start)
    },
    syncNoteMemoryAfterSeek(session: PlaySession, shouldResume: boolean) {
      if (session.mode !== 'noteMemory' || !session.setupComplete || this.performanceAutoPlay || this.playbackOutputBlocked || this.interactionLocked || session.finished) {
        return
      }
      const due = findPlayableWaitingNoteDueBy(session.notes, session.tracks, session.handSelection, session.currentUs, session).note
      if (due) {
        this.enterMelodyWait(session, due)
      } else if (shouldResume && !this.playbackManuallyStopped && !this.clock?.state.running) {
        this.start()
      }
    },
    syncWaitModeRolledChords(enabled: boolean) {
      const session = this.session
      if (!session) return
      if (!enabled && session.melodyWaitLatchedNoteIds.size > 0) {
        session.melodyWaitLatchedNoteIds.clear()
        markKeyboardVisualChanged(session)
      }
      if (session.melodyWaitNoteId) {
        this.reconcileMelodyWaitState(session)
      }
    },
    setPedal(type: 'sustain' | 'sostenuto' | 'soft', isPressed: boolean, source: 'song' | 'midi_keyboard' = 'song') {
      this.pedalState[type] = isPressed
      sharedSoundFontEngine.setPedal(this.pedalState.sustain ? 1 : 0, this.pedalState.soft ? 1 : 0)
    },
    syncPedalStateAtCurrentUs() {
      const session = this.session
      this.pedalEventIndex = 0
      this.pedalState.sustain = false
      this.pedalState.sostenuto = false
      this.pedalState.soft = false
      const currentUs = session?.currentUs ?? 0
      if (session?.controlChanges?.length) {
        while (
          this.pedalEventIndex < session.controlChanges.length &&
          session.controlChanges[this.pedalEventIndex].timeUs <= currentUs
        ) {
          const cc = session.controlChanges[this.pedalEventIndex]
          if (cc.controllerNumber === 64) this.pedalState.sustain = cc.value > 0
          else if (cc.controllerNumber === 66) this.pedalState.sostenuto = cc.value > 0
          else if (cc.controllerNumber === 67) this.pedalState.soft = cc.value > 0
          this.pedalEventIndex += 1
        }
      }
      sharedSoundFontEngine.setPedal(this.pedalState.sustain ? 1 : 0, this.pedalState.soft ? 1 : 0)
    },
    applyTemporaryPedal(mode: AutoPedalMode, options: { persist?: boolean } = {}): {
      applied: boolean
      pressCount: number
      reason?: 'no-session' | 'no-left-pinky' | 'no-notes'
    } {
      const session = this.session
      if (!session) return { applied: false, pressCount: 0, reason: 'no-session' }
      const isEphemeralPreview = Boolean(this.song?.id?.startsWith('transcription-preview:'))
      const shouldPersist = options.persist !== false && Boolean(this.song?.id) && !isEphemeralPreview

      if (mode === 'original') {
        session.controlChanges = this.originalControlChanges.map(cc => ({ ...cc }))
        this.temporaryPedalMode = 'original'
        this.temporaryPedalVersion += 1
        this.syncPedalStateAtCurrentUs()
        if (shouldPersist && this.song?.id) {
          useProfileStore().saveAutoPedal(this.song.id, 'original')
        }
        return { applied: true, pressCount: 0 }
      }

      const result = generateAutoPedalEvents(session, mode)
      if (!result.events.length) {
        return {
          applied: false,
          pressCount: 0,
          reason: mode === 'left-pinky' ? 'no-left-pinky' : 'no-notes',
        }
      }

      session.controlChanges = mergeTemporarySustainPedal(this.originalControlChanges, result.events)
      this.temporaryPedalMode = mode
      this.temporaryPedalVersion += 1
      this.syncPedalStateAtCurrentUs()
      if (shouldPersist && this.song?.id) {
        useProfileStore().saveAutoPedal(this.song.id, mode)
      }
      return { applied: true, pressCount: result.pressCount }
    },
    subscribeNoteInput(listener: NoteInputListener) {
      noteInputListeners.add(listener)
      return () => noteInputListeners.delete(listener)
    },
    loadFreePlaySession(speed = 100, leadInDuration = 3, zoomPercent = 100, octaveShift = 0, monitorTrack: Partial<Pick<TrackProperties, 'trackId' | 'instrumentProgram' | 'color'>> = {}) {
      this.clock?.stop()
      this.stopTrackPreview()
      this.autoPlayer.allNotesOff(this.session)
      this.metronome.restart()
      this.song = null
      this.loadedProfileId = ''
      this.karaokeLines = []
      this.originalControlChanges = []
      this.temporaryPedalMode = 'original'
      this.temporaryPedalVersion += 1
      const track = createDefaultTrackProperties([{ trackId: monitorTrack.trackId ?? 0, role: 'background', instrumentProgram: monitorTrack.instrumentProgram ?? 0 }])[0]
      if (monitorTrack.color) track.color = monitorTrack.color
      this.pendingFingeringSuggestions = {}
      this.session = createPlaySession([], [], [track], {
        mode: 'listen',
        handSelection: 'both',
        speed,
        leadInDuration,
        zoomPercent,
        octaveShift,
        durationUs: 0,
      })
      this.session.setupComplete = true
      this.session.currentUs = 0
      this.refreshKeyboardRange()
      this.stats = null
      this.completedStatsBatch = []
      this.currentProgress = 0
      this.performanceAutoPlay = false
      this.performanceAutoPlayUsed = false
      performanceAutoPlayReleases.clear()
      this.playbackManuallyStopped = false
      this.playbackRunning = false
      this.interactionLocked = false
      this.resumeMelodyWaitAfterUnblock = false
      this.unblockPlaybackOutput(true)
      this.resetLoopAttemptHistory()
    },
    async loadSong(song: SongMetadata, speed = 100, leadInDuration = 3, zoomPercent = 100, octaveShift = 0) {
      const data = song.data ?? song.midiData ?? await loadSongMidiData(song.id)
      if (!data) throw new Error('Bài hát không có dữ liệu MIDI')
      const midi = parseMidi(base64ToBuffer(data))
      const { notes: assignedNotes, needsManualAssignment } = assignHands(translateNotes(midi))
      const notes = assignedNotes.map(note => ({ ...note, defaultHand: note.hand }))
      const controlChanges = translateControlChanges(midi)
      const trackIds = [...new Set(notes.map(n => n.trackId))]
      const tracks = createDefaultTrackProperties(trackIds.map(trackId => {
        const info = midi.tracks.find(track => track.trackId === trackId)
        const trackNotes = notes.filter(note => note.trackId === trackId)
        const hands = [...new Set(trackNotes.map(note => note.hand).filter(hand => hand === 'left' || hand === 'right'))]
        const isPercussion = Boolean(info?.isPercussion || info?.channel === 9)
        const role = isPercussion ? 'background' : hands.length === 1 ? hands[0] : hands.length > 1 ? 'background' : undefined
        return {
          trackId,
          instrumentProgram: info?.instrumentProgram,
          role,
          percussion: isPercussion,
        }
      }))
      const tempoMap = buildTempoMap(midi)
      const duration = pulseToMicroseconds(midi.durationPulse, midi.header.ticksPerQuarter, tempoMap)
      const measureGridUs = createMeasureGrid(midi, tempoMap)
      const metronomeBeatGrid = createMetronomeBeatGrid(midi, tempoMap)
      const bookmarks = createSessionBookmarks(midi, tempoMap)
      const keySignatures = createSessionKeySignatures(midi, tempoMap)
      this.song = song
      this.loadedProfileId = useProfileStore().activeProfile.id
      this.originalControlChanges = controlChanges.map(cc => ({ ...cc }))
      this.temporaryPedalMode = 'original'
      this.temporaryPedalVersion += 1
      this.karaokeLines = buildKaraokeLines(midi, duration)
      this.pendingFingeringSuggestions = {}
      this.session = createPlaySession(notes, controlChanges, tracks, { speed, leadInDuration, zoomPercent, octaveShift, tempoMap, measureGridUs, metronomeBeatGrid, bookmarks, keySignatures, needsTrackConfiguration: needsManualAssignment && tracks.some(track => !isTrackRoleComplete(track)), durationUs: duration })
      if (song.musicXmlData || song.compressedMusicXmlData || song.hasMusicXmlSource) {
        void this.loadKaraokeLinesFromMusicXml(song)
      }
      restoreSavedTrackSettings(song.id, this.session)
      for (const track of this.session.tracks) applyTrackRoleToNotes(this.session, track.trackId, track.role)
      resetBackgroundScores(this.session)
      this.refreshKeyboardRange()
      this.stats = null
      this.completedStatsBatch = []
      this.currentProgress = 0
      this.pedalEventIndex = 0
      this.pedalState.sustain = false
      this.pedalState.sostenuto = false
      this.pedalState.soft = false
      sharedSoundFontEngine.setPedal(0, 0)
      this.performanceAutoPlay = false
      this.performanceAutoPlayUsed = false
      performanceAutoPlayReleases.clear()
      this.playbackManuallyStopped = false
      this.playbackRunning = false
      this.interactionLocked = false
      this.resumeMelodyWaitAfterUnblock = false
      this.unblockPlaybackOutput(true)
      this.resetLoopAttemptHistory()
      this.restoreSavedUserBookmarks(song.id)
      this.restoreSavedLoopRegion(song.id)
      restoreSavedFingering(song.id, this.session)
      const savedPedalMode = song.id.startsWith('transcription-preview:') ? 'original' : useProfileStore().autoPedalFor(song.id)
      if (savedPedalMode !== 'original') {
        this.applyTemporaryPedal(savedPedalMode, { persist: false })
      }
      this.clock?.stop()
      this.metronome.restart()
      this.clock = new MidiPlayerClock(duration, () => this.session?.speed ?? 100, state => {
        const session = this.session
        if (!session || !session.setupComplete || this.stats) return
        const tickProfile = beginSimulationTick({ currentUs: state.currentUs, progressRatio: state.progress, notesTotal: session.notes.length })
        try {
          const settings = useSettingsStore()
          this.currentProgress = state.progress
          this.playbackRunning = state.running && !state.finished
          measurePlaybackSpan(tickProfile, 'tick.profilerGauges', () => {
            setPlaybackGauge(tickProfile, 'progressRatio', state.progress)
            setPlaybackGauge(tickProfile, 'waitingNotes', countWaitingNotes(session))
            setPlaybackGauge(tickProfile, 'activeHolds', Object.keys(session.score.activeHolds).length)
            setPlaybackGauge(tickProfile, 'activeInputNotes', session.activeNotes.size)
            setPlaybackGauge(tickProfile, 'activeAutoNotes', session.autoActiveNotes.size)
            setPlaybackGauge(tickProfile, 'scoreOutcomeCount', Object.keys(session.score.noteOutcomes).length)
          })
          if (state.looped) {
            measurePlaybackSpan(tickProfile, 'tick.loopReset', () => {
              this.finalizeLoopAttempt(session)
              this.resetSessionForSeek(state.currentUs)
              this.metronome.reset(state.currentUs)
            })
            addPlaybackCounter(tickProfile, 'loopedThisTick')
          }
          const nowMs = performance.now()
          const activeWaitNote = measurePlaybackSpan(tickProfile, 'tick.activeWaitLookup', () => {
            if (!session.melodyWaitNoteId) return undefined
            let scanned = 0
            for (const note of session.notes) {
              scanned += 1
              if (note.id === session.melodyWaitNoteId) {
                addPlaybackCounter(tickProfile, 'activeWaitScanned', scanned)
                return note
              }
            }
            addPlaybackCounter(tickProfile, 'activeWaitScanned', scanned)
            return undefined
          })
          if (activeWaitNote && this.performanceAutoPlay) {
            measurePlaybackSpan(tickProfile, 'tick.performanceAutoPlay', () => this.runPerformanceAutoPlay(session, Math.max(state.currentUs, activeWaitNote.start), nowMs))
          }
          if (activeWaitNote && activeWaitNote.state === 'waiting') {
            if (isPlayableNote(activeWaitNote, session.tracks, session.handSelection, session)) {
              session.currentUs = activeWaitNote.start
              session.finished = false
              session.paused = true
              if (!this.interactionLocked) resumeMelodyWaitTracking(session, nowMs)
              for (const score of activeScoresFor(session)) resetSpeedTrackingAnchor(score, activeWaitNote.start, nowMs)
              return
            }
            session.melodyWaitNoteId = undefined
            session.melodyWaitStartedMs = undefined
            session.melodyWaitLatchedNoteIds.clear()
            markKeyboardVisualChanged(session)
          }

          session.currentUs = state.currentUs
          session.finished = state.finished

          if (this.performanceAutoPlay) {
            measurePlaybackSpan(tickProfile, 'tick.performanceAutoPlay', () => this.runPerformanceAutoPlay(session, state.currentUs, nowMs))
          }

          if (session.mode === 'noteMemory' && !this.performanceAutoPlay && !this.playbackOutputBlocked) {
            const waitNote = measurePlaybackSpan(tickProfile, 'tick.noteMemoryWaitLookup', () => {
              const result = findPlayableWaitingNoteDueBy(session.notes, session.tracks, session.handSelection, state.currentUs, session)
              addPlaybackCounter(tickProfile, 'noteMemoryWaitScanned', result.scanned)
              if (result.note) addPlaybackCounter(tickProfile, 'noteMemoryWaitFound')
              return result.note
            })
            if (waitNote) {
              this.enterMelodyWait(session, waitNote, nowMs)
              return
            }
          }

          measurePlaybackSpan(tickProfile, 'tick.speedTracking', () => {
            for (const score of activeScoresFor(session)) {
              if (state.running) updateSpeedTracking(score, state.currentUs, nowMs)
              else resetSpeedTrackingAnchor(score, state.currentUs, nowMs)
            }
          })
          if (this.playbackOutputBlocked) {
            measurePlaybackSpan(tickProfile, 'tick.outputBlocked', () => {
              this.autoPlayer.allNotesOff(session)
              this.metronome.reset(state.currentUs)
            })
          } else {
            measurePlaybackSpan(tickProfile, 'tick.autoPlayer', () => this.autoPlayer.tick(session))
            measurePlaybackSpan(tickProfile, 'tick.pedals', () => {
              if (session.controlChanges && session.controlChanges.length && settings.advancedMidiPedal) {
                while (
                  this.pedalEventIndex < session.controlChanges.length && 
                  session.controlChanges[this.pedalEventIndex].timeUs <= state.currentUs
                ) {
                  const cc = session.controlChanges[this.pedalEventIndex]
                  if (cc.controllerNumber === 64) this.setPedal('sustain', cc.value > 0, 'song')
                  else if (cc.controllerNumber === 66) this.setPedal('sostenuto', cc.value > 0, 'song')
                  else if (cc.controllerNumber === 67) this.setPedal('soft', cc.value > 0, 'song')
                  this.pedalEventIndex++
                }
              }
            })
            measurePlaybackSpan(tickProfile, 'tick.metronome', () => this.metronome.tick(session.metronomeBeatGrid, state.currentUs, {
              volume: settings.metronomeVolume,
              doubleSpeed: settings.metronomeDoubleSpeed,
              emphasizeFirstBeat: settings.metronomeEmphasizeFirstBeat,
              playBuiltIn: settings.builtInSynthOutput.enabled && settings.builtInSynthOutput.metronome,
              builtInVolumeScale: settings.builtInSynthOutput.volumeScale / 100,
              onBeat: (vol, accented) => this.autoPlayer.playMetronomeClick(vol, accented),
            }))
          }
          const misses = measurePlaybackSpan(tickProfile, 'tick.markMisses', () => markMisses(session.notes, session.tracks, session.handSelection, state.currentUs, session))
          addPlaybackCounter(tickProfile, 'missesThisTick', misses.length)
          if (session.modeConfig.scoringEnabled) {
            measurePlaybackSpan(tickProfile, 'tick.recordMisses', () => recordMissesForSessionNotes(session, misses))
            measurePlaybackSpan(tickProfile, 'tick.awardHoldPoints', () => {
              for (const score of activeScoresFor(session)) awardHoldPoints(score, state.currentUs, session.mode)
            })
            measurePlaybackSpan(tickProfile, 'tick.loopErrorLimit', () => this.restartLoopIfErrorLimitExceeded(session))
          }
          if (state.finished) {
            addPlaybackCounter(tickProfile, 'finishedThisTick')
            measurePlaybackSpan(tickProfile, 'tick.finishSession', () => this.finishSession())
          }
        } finally {
          endSimulationTick(tickProfile)
        }
      }, { leadInUs: (this.session?.leadInDuration ?? 5.5) * 1_000_000 })
      this.applyLoopBoundsToClock()
    },
    async loadKaraokeLinesFromMusicXml(song: SongMetadata) {
      try {
        let xmlText = song.musicXmlData ?? null
        if (!xmlText && song.compressedMusicXmlData) xmlText = await decompressMxlBase64(song.compressedMusicXmlData)
        if (!xmlText) xmlText = (await loadSongMusicXmlData(song.id)) ?? null
        if (!xmlText) {
          const compressed = await loadSongCompressedMusicXmlData(song.id)
          if (compressed) xmlText = await decompressMxlBase64(compressed)
        }
        if (!xmlText || this.song?.id !== song.id) return
        const session = this.session
        if (!session) return
        const entries = extractTimedLyrics(xmlText)
        if (entries.length === 0) return
        this.karaokeLines = buildKaraokeLinesFromSyllables(entries, session.loopState.durationUs)
      } catch (error) {
        console.warn('[Karaoke] MusicXML lyric extraction failed:', error)
      }
    },
    configureSession(options: ConfigureSessionOptions) {
      const session = this.session
      if (!session) return
      const configureStartMs = performance.now()
      this.clock?.stop()
      this.autoPlayer.allNotesOff(session)
      this.metronome.restart()
      const modeConfig = PLAY_MODE_CONFIGS[options.mode]
      session.mode = options.mode
      session.modeConfig = modeConfig
      session.handSelection = options.handSelection
      session.speed = modeConfig.fixedSpeed ?? clampSpeed(options.speed)
      session.setupComplete = true
      session.paused = true
      session.currentUs = this.clock?.state.currentUs ?? -(session.leadInDuration * 1_000_000)
      session.failed = false
      session.failureReason = undefined
      session.melodyWaitNoteId = undefined
      session.melodyWaitStartedMs = undefined
      session.melodyWaitLatchedNoteIds.clear()
      session.finished = false
      session.score = createScoreState()
      resetBackgroundScores(session)
      clearActiveNoteMetadata(session)
      session.notes = session.notes.map(n => ({ ...n, state: 'waiting' }))
      session.tracks.forEach(track => { track.mode = resolveTrackModeForSession(track, options.mode) })
      this.currentProgress = 0
      this.pedalEventIndex = 0
      this.pedalState.sustain = false
      this.pedalState.sostenuto = false
      this.pedalState.soft = false
      this.refreshKeyboardRange()
      this.stats = null
      this.completedStatsBatch = []
      this.currentProgress = 0
      this.pedalEventIndex = 0
      this.pedalState.sustain = false
      this.pedalState.sostenuto = false
      this.pedalState.soft = false
      sharedSoundFontEngine.setPedal(0, 0)
      this.performanceAutoPlay = false
      this.performanceAutoPlayUsed = false
      performanceAutoPlayReleases.clear()
      this.playbackManuallyStopped = false
      this.playbackRunning = false
      this.interactionLocked = false
      this.resumeMelodyWaitAfterUnblock = false
      this.unblockPlaybackOutput(true)
      this.resetLoopAttemptHistory()
      this.applyLoopBoundsToClock()
      recordPlaybackEvent('configure', { durationMs: performance.now() - configureStartMs, notesTouched: session.notes.length, currentUs: session.currentUs })
    },
    async prepareAudio(outputId?: string) {
      const settings = useSettingsStore()
      await this.autoPlayer.configure(outputId ?? settings.midiOutputId, {
        routing: settings.musicOutputRuntimeConfig,
      })
      if (settings.builtInSynthOutput.enabled) {
        await this.inputSynth.start()
      }
      this.autoPlayer.preloadSessionInstruments(this.session)
    },
    setFreePlayMonitorTrack(trackId: number, instrumentProgram: number, color: string) {
      const session = this.session
      if (!session) return
      const track = session.tracks[0]
      if (!track) return
      track.trackId = trackId
      track.instrumentProgram = instrumentProgram
      track.color = color
      markKeyboardVisualChanged(session)
    },
    start() {
      if (!this.session?.setupComplete || this.interactionLocked) return
      if (this.stats && this.session.mode !== 'listen') return
      if (this.session.finished) {
        this.seekToUs(0)
      }
      this.stopTrackPreview()
      this.playbackManuallyStopped = false
      this.session.paused = false
      this.clock?.start()
      this.playbackRunning = !!this.clock?.state.running
      this.session.paused = !this.clock?.state.running
    },
    togglePause() {
      const session = this.session
      if (!session?.setupComplete || !session.modeConfig.pauseAllowed || this.interactionLocked) return
      if (this.stats && session.mode !== 'listen') return
      if (session.finished && !this.clock?.state.running) {
        this.seekToUs(0)
      }
      this.clock?.toggle()
      session.paused = !this.clock?.state.running
      this.playbackRunning = !!this.clock?.state.running
      if (!session.paused) this.playbackManuallyStopped = false
      if (session.paused) this.autoPlayer.allNotesOff(session)
    },
    stopPlayback() {
      const session = this.session
      if (!session || this.stats || this.interactionLocked) return
      flushMelodyWaitTracking(session, performance.now())
      this.clock?.pause()
      session.paused = true
      this.playbackManuallyStopped = true
      this.playbackRunning = false
      this.resumeMelodyWaitAfterUnblock = false
      this.currentProgress = this.clock?.state.progress ?? this.currentProgress
      session.currentUs = this.clock?.state.currentUs ?? session.currentUs
      this.autoPlayer.allNotesOff(session)
    },
    setInteractionLocked(locked: boolean) {
      const session = this.session
      if (!session || this.interactionLocked === locked) return
      this.interactionLocked = locked
      if (locked) {
        flushMelodyWaitTracking(session, performance.now())
        this.clock?.pause()
        session.paused = true
        this.playbackRunning = false
        this.blockPlaybackOutput()
        return
      }
      this.unblockPlaybackOutput()
      if (session.melodyWaitNoteId && !session.finished) {
        resumeMelodyWaitTracking(session, performance.now())
        this.reconcileMelodyWaitState(session)
      }
    },
    blockPlaybackOutput() {
      this.playbackOutputBlockCount += 1
      this.playbackOutputBlocked = true
      this.autoPlayer.allNotesOff(this.session)
      this.inputSynth.allNotesOff()
      performanceAutoPlayReleases.clear()
      if (this.session) {
        this.session.activeNotes.clear()
        this.session.activeNotePlayableIds.clear()
        this.session.activeNoteHands.clear()
        this.session.activeNoteTrackIds.clear()
        this.session.activeNotePressCounts.clear()
        markKeyboardVisualChanged(this.session)
      }
    },
    unblockPlaybackOutput(force = false) {
      this.playbackOutputBlockCount = force ? 0 : Math.max(0, this.playbackOutputBlockCount - 1)
      this.playbackOutputBlocked = this.playbackOutputBlockCount > 0
      if (force) {
        this.resumeMelodyWaitAfterUnblock = false
      }
      if (!this.playbackOutputBlocked) {
        this.metronome.reset(this.session?.currentUs ?? 0)
        if (this.resumeMelodyWaitAfterUnblock) {
          this.resumeMelodyWaitAfterUnblock = false
          if (this.session && !this.interactionLocked) {
            this.syncNoteMemoryAfterSeek(this.session, true)
          }
        }
      }
    },
    withPlaybackOutputBlocked<T>(action: () => T): T {
      const wasBlocked = this.playbackOutputBlocked
      this.playbackOutputBlocked = true
      this.autoPlayer.allNotesOff(this.session)
      this.inputSynth.allNotesOff()
      try {
        return action()
      } finally {
        this.playbackOutputBlocked = wasBlocked || this.playbackOutputBlockCount > 0
      }
    },
    setSpeed(v: number) {
      const session = this.session
      if (!session || !session.modeConfig.speedChangeAllowed) return
      session.speed = clampSpeed(v)
      this.clock?.setSpeed()
    },
    clearPerformanceAutoPlayReleases(releaseActive = false) {
      if (!releaseActive) {
        performanceAutoPlayReleases.clear()
        return
      }
      for (const inputNoteId of [...performanceAutoPlayReleases.keys()]) {
        performanceAutoPlayReleases.delete(inputNoteId)
        this.noteInput(inputNoteId, false, { source: 'auto' })
      }
    },
    setPerformanceAutoPlay(enabled: boolean) {
      this.performanceAutoPlay = enabled
      if (enabled) this.performanceAutoPlayUsed = true
      else this.clearPerformanceAutoPlayReleases(true)
      if (enabled && this.session) {
        this.runPerformanceAutoPlay(this.session, this.session.currentUs, performance.now())
      }
    },
    runPerformanceAutoPlay(session: PlaySession, currentUs: number, nowMs: number) {
      if (!this.performanceAutoPlay || session.mode === 'listen' || !session.modeConfig.scoringEnabled) return
      for (const inputNoteId of collectDueAutoPlayReleases(performanceAutoPlayReleases, currentUs)) {
        this.noteInput(inputNoteId, false, { source: 'auto' })
      }
      const notes = playableAutoTestNotes(session, currentUs)
      addActivePlaybackCounter('simulation', 'performanceAutoPlayNotes', notes.length)
      if (!notes.length) return
      const chordStart = Math.min(...notes.map(note => note.start))
      const chordNotes = notes.filter(note => Math.abs(note.start - chordStart) <= 2_000)
      for (const note of chordNotes) {
        this.pressNoteForPerformanceAutoPlay(session, note, currentUs)
      }
    },
    pressNoteForPerformanceAutoPlay(session: PlaySession, note: SessionNote, currentUs: number) {
      if (note.state !== 'waiting') return
      const inputNoteId = note.noteId + session.octaveShift * 12
      if (session.activeNotes.has(inputNoteId)) {
        if (!performanceAutoPlayReleases.has(inputNoteId)) return
        performanceAutoPlayReleases.delete(inputNoteId)
        this.noteInput(inputNoteId, false, { source: 'auto' })
      }
      this.noteInput(inputNoteId, true, { source: 'auto' })
      performanceAutoPlayReleases.set(inputNoteId, computeAutoPlayReleaseUs(note, currentUs))
    },
    seekToProgress(ratio: number) {
      const durationUs = this.clock?.seekableDurationUs ?? 0
      const seekableStartUs = -SEEK_PRE_ROLL_US
      this.seekToUs(seekableStartUs + Math.max(0, Math.min(1, ratio)) * (durationUs - seekableStartUs))
    },
    seekToUs(targetUs: number) {
      const session = this.session
      const clock = this.clock
      if (!session || !clock || !this.canSeek) return
      const seekStartMs = performance.now()
      const seekableStartUs = -SEEK_PRE_ROLL_US
      const seekUs = Math.max(seekableStartUs, Math.min(clock.seekableDurationUs, targetUs))
      const wasWaitingForMelody = session.mode === 'noteMemory' && Boolean(session.melodyWaitNoteId)
      this.recordSkippedPlayableNotes(seekUs)
      this.resetSessionForSeek(seekUs)
      this.withPlaybackOutputBlocked(() => clock.seek(seekUs))
      this.metronome.reset(Math.max(0, seekUs))
      session.paused = !clock.state.running
      if (wasWaitingForMelody && !this.playbackManuallyStopped) {
        if (this.playbackOutputBlocked) {
          this.resumeMelodyWaitAfterUnblock = true
        } else {
          this.syncNoteMemoryAfterSeek(session, true)
        }
      } else if (session.mode === 'noteMemory' && !this.playbackOutputBlocked && !this.playbackManuallyStopped) {
        this.syncNoteMemoryAfterSeek(session, false)
      }
      recordPlaybackEvent('seek', { durationMs: performance.now() - seekStartMs, currentUs: seekUs, notesTouched: session.notes.length })
    },
    recordSkippedPlayableNotes(seekUs: number) {
      const session = this.session
      if (!session?.modeConfig.scoringEnabled || session.mode === 'noteMemory') return
      const skippedStartMs = performance.now()
      let touched = 0
      let missed = 0
      const fromUs = Math.max(0, session.currentUs)
      const toUs = Math.max(0, seekUs)
      if (toUs <= fromUs) return
      for (const note of session.notes) {
        touched += 1
        if (
          note.state === 'waiting' &&
          note.start >= fromUs &&
          note.start < toUs &&
          isPlayableNote(note, session.tracks, session.handSelection, session)
        ) {
          note.state = 'missed'
          recordMissForSessionNote(session, note)
          missed += 1
        }
      }
      recordPlaybackEvent('recordSkippedPlayableNotes', { durationMs: performance.now() - skippedStartMs, currentUs: seekUs, notesTouched: touched, missed })
    },
    resetSessionForSeek(seekUs: number) {
      const session = this.session
      if (!session) return
      const resetStartMs = performance.now()
      this.autoPlayer.allNotesOff(session)
      clearActiveNoteMetadata(session)
      session.failed = false
      session.failureReason = undefined
      session.melodyWaitNoteId = undefined
      session.melodyWaitStartedMs = undefined
      session.melodyWaitLatchedNoteIds.clear()
      this.pedalEventIndex = 0
      this.pedalState.sustain = false
      this.pedalState.sostenuto = false
      this.pedalState.soft = false
      
      if (session.controlChanges) {
        while (
          this.pedalEventIndex < session.controlChanges.length && 
          session.controlChanges[this.pedalEventIndex].timeUs <= seekUs
        ) {
          const cc = session.controlChanges[this.pedalEventIndex]
          if (cc.controllerNumber === 64) this.pedalState.sustain = cc.value > 0
          else if (cc.controllerNumber === 66) this.pedalState.sostenuto = cc.value > 0
          else if (cc.controllerNumber === 67) this.pedalState.soft = cc.value > 0
          this.pedalEventIndex++
        }
      }
      sharedSoundFontEngine.setPedal(this.pedalState.sustain ? 1 : 0, this.pedalState.soft ? 1 : 0)

      session.finished = false
      this.stats = null
      this.completedStatsBatch = []
      if (session.modeConfig.scoringEnabled) {
        for (const score of activeScoresFor(session)) trimScoreAfter(score, seekUs)
      }
      session.keyboardVisualVersion += 1
      session.notes = session.notes.map(note => {
        const outcome = session.score.noteOutcomes[note.id]
        const state = resolveNoteStateAfterSeek(note, session.mode, session.tracks, session.handSelection, seekUs, outcome?.status, session)
        return { ...note, state }
      })
      for (const score of activeScoresFor(session)) resetSpeedTrackingAnchor(score, seekUs, performance.now())
      recordPlaybackEvent('resetSessionForSeek', {
        durationMs: performance.now() - resetStartMs,
        currentUs: seekUs,
        notesTouched: session.notes.length,
        scoreOutcomeCount: Object.keys(session.score.noteOutcomes).length,
        errorEventCount: session.score.errorEvents.length,
      })
    },
    setZoomPercent(v: number) { if (this.session) this.session.zoomPercent = clampZoomPercent(v) },
    setOctaveShift(v: number) {
      const session = this.session
      if (!session) return
      const next = clampOctaveShift(v)
      if (session.octaveShift === next) return
      session.octaveShift = next
      if (session.melodyWaitNoteId) {
        this.reconcileMelodyWaitState(session)
      }
      markKeyboardVisualChanged(session)
    },
    restoreSavedUserBookmarks(songId: string) {
      const session = this.session
      if (!session) return
      const saved = useProfileStore().userBookmarksFor(songId)
      session.userBookmarks = (saved?.bookmarks ?? [])
        .filter(bookmark => Number.isFinite(bookmark.timeUs))
        .map(bookmark => ({
          id: bookmark.id,
          timeUs: bookmark.timeUs,
          label: bookmark.label,
        }))
        .sort((a, b) => a.timeUs - b.timeUs)
    },
    persistUserBookmarks() {
      const session = this.session
      if (!session || !this.song) return
      useProfileStore().saveUserBookmarks(this.song.id, session.userBookmarks)
    },
    addUserBookmark(timeUs: number, label?: string) {
      const session = this.session
      if (!session || !Number.isFinite(timeUs)) return
      const id = `user:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`
      const finalLabel = label || `Bookmark ${session.userBookmarks.length + 1}`
      session.userBookmarks.push({ id, timeUs, label: finalLabel })
      session.userBookmarks.sort((a, b) => a.timeUs - b.timeUs)
      this.persistUserBookmarks()
    },
    removeUserBookmark(id: string) {
      const session = this.session
      if (!session) return
      const index = session.userBookmarks.findIndex(b => b.id === id)
      if (index === -1) return
      session.userBookmarks.splice(index, 1)
      this.persistUserBookmarks()
    },
    clearUserBookmarks() {
      const session = this.session
      if (!session || !session.userBookmarks.length) return
      session.userBookmarks.splice(0, session.userBookmarks.length)
      this.persistUserBookmarks()
    },
    updateUserBookmarkLabel(id: string, label: string) {
      const session = this.session
      if (!session) return
      const bookmark = session.userBookmarks.find(b => b.id === id)
      if (!bookmark || bookmark.label === label) return
      bookmark.label = label
      this.persistUserBookmarks()
    },
    seekToUserBookmark(id: string) {
      const session = this.session
      if (!session) return
      const bookmark = session.userBookmarks.find(b => b.id === id)
      if (bookmark) this.seekToUs(bookmark.timeUs)
    },
    seekToPreviousBookmark() {
      const session = this.session
      if (!session || !this.canSeek) return
      const currentUs = Math.max(0, session.currentUs)
      const points = getBookmarkSeekPoints(session)
      const previous = [...points].reverse().find(timeUs => timeUs < currentUs - BOOKMARK_SEEK_EPSILON_US)
      this.seekToUs(previous ?? points[0])
    },
    seekToNextBookmark() {
      const session = this.session
      if (!session || !this.canSeek) return
      const currentUs = Math.max(0, session.currentUs)
      const points = getBookmarkSeekPoints(session)
      const next = points.find(timeUs => timeUs > currentUs + BOOKMARK_SEEK_EPSILON_US)
      this.seekToUs(next ?? points[points.length - 1])
    },
    toggleLoop() {
      this.applyLoopBoundsToClock()
    },
    applyLoopBoundsToClock() {
      const session = this.session
      if (!session) return
      const configured = isLoopRegionConfigured(session.loopState)
      session.loopState.enabled = configured
      this.clock?.setLoopBounds(
        configured ? session.loopState.startUs : null,
        configured ? session.loopState.endUs : null,
        session.loopState.delayBetweenLoops * 1000
      )
    },
    restoreSavedLoopRegion(songId: string) {
      const session = this.session
      if (!session) return
      const saved = useProfileStore().loopRegionFor(songId)
      const durationUs = session.loopState.durationUs
      const restored = saved ? clampLoopRegion(saved.startUs, saved.endUs, durationUs) : { startUs: 0, endUs: 0 }
      const configured = isLoopRegionConfigured({ ...session.loopState, ...restored })
      session.loopState.startUs = configured ? restored.startUs : 0
      session.loopState.endUs = configured ? restored.endUs : 0
      this.applyLoopBoundsToClock()
      this.resetLoopAttemptHistory()
    },
    persistLoopRegion() {
      const session = this.session
      if (!session || !this.song) return
      useProfileStore().saveLoopRegion(this.song.id, session.loopState.startUs, session.loopState.endUs)
    },
    ensureLoopRegion() {
      const session = this.session
      if (!session || session.mode === 'performance' || this.loopRegionConfigured) return
      const grid = buildLoopGrid(session.measureGridUs, [], session.loopState.durationUs)
      if (grid.length >= 2) this.setLoopRegion(0, grid[Math.min(4, grid.length - 1)])
    },
    setLoopRegion(startUs: number, endUs: number) {
      const session = this.session
      if (!session) return
      const durationUs = session.loopState.durationUs
      const { startUs: validStart, endUs: validEnd } = clampLoopRegion(startUs, endUs, durationUs)
      if (validStart >= validEnd) return
      session.loopState.startUs = validStart
      session.loopState.endUs = validEnd
      this.applyLoopBoundsToClock()
      this.resetLoopAttemptHistory()
      this.persistLoopRegion()
    },
    clearLoopRegion() {
      const session = this.session
      if (!session) return
      session.loopState.startUs = 0
      session.loopState.endUs = 0
      this.applyLoopBoundsToClock()
      this.resetLoopAttemptHistory()
      this.persistLoopRegion()
    },
    setLoopDelay(seconds: number) {
      const session = this.session
      if (!session) return
      session.loopState.delayBetweenLoops = Math.max(0, Math.min(8, seconds))
      this.applyLoopBoundsToClock()
    },
    setLoopRestartAfterErrors(errors: number) {
      const session = this.session
      if (!session) return
      session.loopState.restartAfterErrors = Math.max(0, Math.min(30, Math.round(errors)))
    },
    snapToMeasure(timeUs: number): number {
      const session = this.session
      if (!session) return timeUs
      const index = nearestLoopGridIndex(this.loopSnapGrid, timeUs)
      return index < 0 ? timeUs : this.loopSnapGrid[index]
    },
    findNextMeasure(timeUs: number): number {
      const session = this.session
      if (!session) return timeUs
      for (const measure of this.loopSnapGrid) {
        if (measure > timeUs) return measure
      }
      return session.loopState.durationUs
    },
    findPrevMeasure(timeUs: number): number {
      const session = this.session
      if (!session) return timeUs
      const grid = this.loopSnapGrid
      for (let i = grid.length - 1; i >= 0; i--) {
        if (grid[i] < timeUs) return grid[i]
      }
      return 0
    },
    shiftLoopStart(direction: -1 | 1) {
      const session = this.session
      if (!session) return
      const loop = session.loopState
      if (!isLoopRegionConfigured(loop)) return
      let currentUs = loop.startUs
      const snapped = this.snapToMeasure(currentUs)
      const threshold = 1000
      if (Math.abs(snapped - currentUs) > threshold) {
        currentUs = direction === -1 ? this.findPrevMeasure(currentUs) : this.findNextMeasure(currentUs)
      } else {
        currentUs = direction === -1 ? this.findPrevMeasure(snapped - threshold) : this.findNextMeasure(snapped + threshold)
      }
      if (currentUs < 0) currentUs = 0
      if (currentUs >= loop.endUs) return
      this.setLoopRegion(currentUs, loop.endUs)
    },
    shiftLoopEnd(direction: -1 | 1) {
      const session = this.session
      if (!session) return
      const loop = session.loopState
      if (!isLoopRegionConfigured(loop)) return
      const durationUs = loop.durationUs
      let currentUs = loop.endUs
      const snapped = this.snapToMeasure(currentUs)
      const threshold = 1000
      if (Math.abs(snapped - currentUs) > threshold) {
        currentUs = direction === -1 ? this.findPrevMeasure(currentUs) : this.findNextMeasure(currentUs)
      } else {
        currentUs = direction === -1 ? this.findPrevMeasure(snapped - threshold) : this.findNextMeasure(snapped + threshold)
      }
      if (currentUs > durationUs) currentUs = durationUs
      if (currentUs <= loop.startUs) return
      this.setLoopRegion(loop.startUs, currentUs)
    },
    shiftEntireLoop(direction: -1 | 1) {
      const session = this.session
      if (!session) return
      const loop = session.loopState
      if (!isLoopRegionConfigured(loop)) return
      const grid = this.loopSnapGrid
      if (grid.length < 2) return
      const startIndex = nearestLoopGridIndex(grid, loop.startUs)
      if (startIndex < 0) return
      const targetIndex = startIndex + direction
      if (targetIndex < 0 || targetIndex >= grid.length) return
      const range = moveLoopRange(grid, loop.startUs, loop.endUs, grid[targetIndex] - grid[startIndex])
      if (range && (range.startUs !== loop.startUs || range.endUs !== loop.endUs)) this.setLoopRegion(range.startUs, range.endUs)
    },
    resetLoopAttemptHistory() {
      this.loopAttemptHistory = []
      this.loopAttemptCounter = 0
    },
    restartLoopIfErrorLimitExceeded(session: PlaySession) {
      const loop = session.loopState
      if (!isLoopRegionConfigured(loop) || loop.restartAfterErrors <= 0) return
      const currentUs = Math.max(0, session.currentUs)
      if (currentUs < loop.startUs || currentUs >= loop.endUs) return
      const summary = summarizeScoreWithinRange(session.score, loop.startUs, loop.endUs)
      if (summary.errorCount <= loop.restartAfterErrors) return
      this.resetSessionForSeek(loop.startUs)
      this.clock?.seek(loop.startUs)
      this.metronome.reset(loop.startUs)
    },
    countPlayableNotesInLoop(session: PlaySession) {
      const loop = session.loopState
      if (!isLoopRegionConfigured(loop)) return 0
      let total = 0
      for (const note of session.notes) {
        if (note.start >= loop.startUs && note.start < loop.endUs && isPlayableNote(note, session.tracks, session.handSelection, session)) total += 1
      }
      return total
    },
    finalizeLoopAttempt(session: PlaySession) {
      const loop = session.loopState
      if (!session.modeConfig.scoringEnabled || !isLoopRegionConfigured(loop)) return
      const totalNotes = this.countPlayableNotesInLoop(session)
      const summary = summarizeScoreWithinRange(session.score, loop.startUs, loop.endUs)
      this.loopAttemptCounter += 1
      this.loopAttemptHistory.push({
        id: `loop:${this.loopAttemptCounter}`,
        loopIndex: this.loopAttemptCounter,
        score: summary.score,
        errorCount: summary.errorCount,
        totalNotes,
        startedAtUs: loop.startUs,
        endedAtUs: loop.endUs,
        completedAt: Date.now(),
      })
      if (this.loopAttemptHistory.length > 50) this.loopAttemptHistory.splice(0, this.loopAttemptHistory.length - 50)
    },
    setNoteHand(noteId: string, hand: 'left' | 'right') {
      const session = this.session
      if (!session) return
      const targetNote = session.notes.find(note => note.id === noteId)
      if (!targetNote) return
      const targetTrack = session.tracks.find(track => track.trackId === targetNote.trackId)
      if (isTrackExcludedFromFingering(targetTrack)) return
      if (targetNote.hand === hand && targetNote.handOverride) return
      if (targetTrack?.role === 'custom') {
        targetTrack.customNoteHands = {
          ...(targetTrack.customNoteHands ?? {}),
          [noteId]: hand,
        }
      }
      session.notes = session.notes.map(note => {
        if (note.id !== noteId) return note
        const clearAutoFinger = note.fingerSource !== 'manual' && note.finger != null
        return {
          ...note,
          hand,
          handOverride: true,
          ...(clearAutoFinger ? { finger: null, fingerSource: undefined, fingerCost: undefined } : {}),
        }
      })
      if (noteId in this.pendingFingeringSuggestions) {
        const next = { ...this.pendingFingeringSuggestions }
        delete next[noteId]
        this.pendingFingeringSuggestions = next
      }
      markFingeringChanged(session)
      markKeyboardVisualChanged(session)
      if (targetTrack?.role === 'custom') persistSessionTrackSettings(this.song?.id, session)
      persistSessionFingering(this.song?.id, session)
    },
    setNoteFinger(noteId: string, finger: number | null, hand?: 'left' | 'right', source: 'manual' | 'auto' = 'manual') {
      const session = this.session
      if (!session) return
      const targetNote = session.notes.find(note => note.id === noteId)
      if (!targetNote) return
      const targetTrack = session.tracks.find(track => track.trackId === targetNote.trackId)
      if (isTrackExcludedFromFingering(targetTrack)) return
      session.notes = session.notes.map(note => {
        if (note.id !== noteId) return note
        const validFinger = finger && finger >= 1 && finger <= 5 ? finger : null
        const nextHand = hand ?? note.hand
        const handOverride = Boolean(note.handOverride || (hand && hand !== note.hand))
        return {
          ...note,
          hand: nextHand,
          ...(handOverride ? { handOverride: true } : {}),
          finger: validFinger,
          fingerSource: validFinger ? source : undefined,
          fingerCost: validFinger ? note.fingerCost : undefined,
        }
      })
      if (noteId in this.pendingFingeringSuggestions) {
        const next = { ...this.pendingFingeringSuggestions }
        delete next[noteId]
        this.pendingFingeringSuggestions = next
      }
      markFingeringChanged(session)
      markKeyboardVisualChanged(session)
      persistSessionFingering(this.song?.id, session)
    },
    clearAllFingers() {
      const session = this.session
      if (!session) return
      this.pendingFingeringSuggestions = {}
      session.notes = session.notes.map(note => ({
        ...note,
        finger: null,
        fingerSource: undefined,
        fingerCost: undefined,
      }))
      markFingeringChanged(session)
      persistSessionFingering(this.song?.id, session)
    },
    applyImportedFingering(assignments: StoredFingeringAssignment[], handSize?: HandSizePreset) {
      const session = this.session
      if (!session) return
      this.pendingFingeringSuggestions = {}
      const backgroundTrackIds = getBackgroundTrackIds(session.tracks)
      const byNoteId = new Map(assignments.map(assignment => [assignment.noteId, assignment]))
      session.notes = session.notes.map(note => {
        if (backgroundTrackIds.has(note.trackId)) {
          return {
            ...note,
            hand: 'unknown',
            handOverride: undefined,
            finger: null,
            fingerSource: undefined,
            fingerCost: undefined,
          }
        }
        const imported = byNoteId.get(note.id)
        if (!imported) {
          return {
            ...note,
            finger: null,
            fingerSource: undefined,
            fingerCost: undefined,
          }
        }
        const finger = toFingerNumber(imported.finger)
        const handOverride = Boolean(imported.handOverride)
        if (!finger && !handOverride) {
          return {
            ...note,
            finger: null,
            fingerSource: undefined,
            fingerCost: undefined,
          }
        }
        return {
          ...note,
          hand: imported.hand,
          ...(handOverride ? { handOverride: true } : {}),
          finger: finger ?? null,
          fingerSource: finger ? imported.source : undefined,
          fingerCost: undefined,
        }
      })
      markFingeringChanged(session)
      markKeyboardVisualChanged(session)
      persistSessionFingering(this.song?.id, session, handSize)
    },
    async suggestFingers(handSize: HandSizePreset = 'M', overflowVoiceMode?: OverflowVoiceMode): Promise<number> {
      const session = this.session
      if (!session) return 0
      const mode = overflowVoiceMode ?? useSettingsStore().fingeringOverflowVoiceMode
      this.fingeringGenerating = true
      this.fingeringError = null
      try {
        const backgroundTrackIds = getBackgroundTrackIds(session.tracks)
        const useLoopScope = this.loopRegionConfigured && session.loopState.enabled && session.loopState.endUs > session.loopState.startUs
        const loopStart = useLoopScope ? session.loopState.startUs : undefined
        const loopEnd = useLoopScope ? session.loopState.endUs : undefined
        const contextPadUs = 2_000_000
        const result = await requestPianoFingering(session.notes
          .filter(note => !backgroundTrackIds.has(note.trackId) && (note.hand === 'left' || note.hand === 'right'))
          .map(note => ({
            id: note.id,
            start: note.start,
            end: note.end,
            noteId: note.noteId,
            hand: note.hand,
            finger: toFingerNumber(note.finger),
            fingerSource: note.fingerSource,
          })), {
            hand: 'both',
            handSize,
            overflowVoiceMode: mode,
            ...(loopStart !== undefined && loopEnd !== undefined ? {
              startUs: Math.max(0, loopStart - contextPadUs),
              endUs: loopEnd + contextPadUs,
            } : {}),
          })

        const noteById = new Map(session.notes.map(note => [note.id, note]))
        const next: Record<string, { hand: 'left' | 'right'; finger: number; cost: number }> = {}
        for (const a of result.assignments) {
          const target = noteById.get(a.noteId)
          if (!target || target.fingerSource === 'manual') continue
          if (loopStart !== undefined && loopEnd !== undefined) {
            if (target.start < loopStart || target.start > loopEnd) continue
          }
          next[a.noteId] = { hand: a.hand, finger: a.finger, cost: a.cost }
        }
        this.pendingFingeringSuggestions = next
        markFingeringChanged(session)
        return Object.keys(next).length
      } catch (error) {
        this.fingeringError = error instanceof Error ? error.message : String(error)
        return 0
      } finally {
        this.fingeringGenerating = false
      }
    },
    acceptSuggestedFingers(noteId?: string): number {
      const session = this.session
      if (!session) return 0
      const pending = this.pendingFingeringSuggestions
      const ids = noteId ? (pending[noteId] ? [noteId] : []) : Object.keys(pending)
      if (!ids.length) return 0
      const applySet = new Set(ids)
      let applied = 0
      session.notes = session.notes.map(note => {
        if (!applySet.has(note.id) || note.fingerSource === 'manual') return note
        const sug = pending[note.id]
        if (!sug) return note
        applied += 1
        return {
          ...note,
          hand: note.handOverride ? note.hand : sug.hand,
          finger: sug.finger,
          fingerSource: 'auto',
          fingerCost: sug.cost,
        }
      })
      if (noteId) {
        const next = { ...pending }
        delete next[noteId]
        this.pendingFingeringSuggestions = next
      } else {
        this.pendingFingeringSuggestions = {}
      }
      if (applied > 0) {
        markFingeringChanged(session)
        markKeyboardVisualChanged(session)
        persistSessionFingering(this.song?.id, session)
      }
      return applied
    },
    dismissSuggestedFingers(noteId?: string) {
      const session = this.session
      if (noteId) {
        if (!(noteId in this.pendingFingeringSuggestions)) return
        const next = { ...this.pendingFingeringSuggestions }
        delete next[noteId]
        this.pendingFingeringSuggestions = next
      } else {
        if (!Object.keys(this.pendingFingeringSuggestions).length) return
        this.pendingFingeringSuggestions = {}
      }
      if (session) markFingeringChanged(session)
    },
    async autoAssignFingers(handSize: HandSizePreset = 'M', overflowVoiceMode?: OverflowVoiceMode) {
      const session = this.session
      if (!session) return
      this.pendingFingeringSuggestions = {}
      const mode = overflowVoiceMode ?? useSettingsStore().fingeringOverflowVoiceMode
      this.fingeringGenerating = true
      this.fingeringError = null
      try {
        // Background tracks (e.g. a chord/accompaniment track) are not played by the user's hands;
        // feeding them to the solver merges them into the RH/LH chords and yields impossible shapes.
        const backgroundTrackIds = getBackgroundTrackIds(session.tracks)
        const result = await requestPianoFingering(session.notes
          .filter(note => !backgroundTrackIds.has(note.trackId) && (note.hand === 'left' || note.hand === 'right'))
          .map(note => ({
            id: note.id,
            start: note.start,
            end: note.end,
            noteId: note.noteId,
            hand: note.hand,
            finger: toFingerNumber(note.finger),
            fingerSource: note.fingerSource,
          })), { hand: 'both', handSize, overflowVoiceMode: mode })
        applyFingeringAssignments(session, result.assignments, true)
        markKeyboardVisualChanged(session)
        persistSessionFingering(this.song?.id, session, result.handSize)
      } catch (error) {
        this.fingeringError = error instanceof Error ? error.message : String(error)
      } finally {
        this.fingeringGenerating = false
      }
    },
    setTrackMode(trackId: number, mode: TrackMode) {
      const session = this.session
      if (!session || !updateTrack(session, trackId, track => { track.mode = mode })) return
      this.autoPlayer.refreshAutoActiveVisuals(session)
      this.reconcileMelodyWaitState(session)
      markKeyboardVisualChanged(session)
      persistSessionTrackSettings(this.song?.id, session)
    },
    setTrackMuted(trackId: number, muted: boolean) {
      const session = this.session
      if (!session || !updateTrack(session, trackId, track => {
        track.muted = muted
        if (!muted) {
          if (clampTrackVolume(track.volume) <= 0) track.volume = DEFAULT_TRACK_VOLUME
          if (track.mode === 'notPlayed') track.mode = roleToTrackMode(track.role, session.mode)
        }
      })) return
      if (muted) this.autoPlayer.stopNotesForTrack(trackId, session)
      this.autoPlayer.refreshAutoActiveVisuals(session)
      markKeyboardVisualChanged(session)
      persistSessionTrackSettings(this.song?.id, session)
    },
    setTrackVolume(trackId: number, volume: number) {
      const session = this.session
      const clamped = clampTrackVolume(volume)
      if (!session || !updateTrack(session, trackId, track => {
        track.volume = clamped
        if (clamped <= 0) {
          track.muted = true
        } else {
          track.muted = false
          if (track.mode === 'notPlayed') track.mode = roleToTrackMode(track.role, session.mode)
        }
      })) return
      if (clamped <= 0) this.autoPlayer.stopNotesForTrack(trackId, session)
      this.autoPlayer.refreshAutoActiveVisuals(session)
      markKeyboardVisualChanged(session)
      persistSessionTrackSettings(this.song?.id, session)
    },
    setTrackColor(trackId: number, color: string) {
      const session = this.session
      if (!session || !updateTrack(session, trackId, track => { track.color = color })) return
      this.autoPlayer.refreshAutoActiveVisuals(session)
      this.reconcileMelodyWaitState(session)
      markKeyboardVisualChanged(session)
      persistSessionTrackSettings(this.song?.id, session)
    },
    setTrackInstrument(trackId: number, program: number) {
      const session = this.session
      if (!session || !updateTrack(session, trackId, track => { track.instrumentProgram = program })) return
      persistSessionTrackSettings(this.song?.id, session)
    },
    setTrackRole(trackId: number, role: TrackRole) {
      const session = this.session
      if (!session) return
      if (this.song?.id) {
        useProfileStore().assignLegacyScoresToTrackSelection(this.song.id, session.tracks.map(track => ({
          trackId: track.trackId,
          mode: track.mode,
          color: track.color,
          hitColor: track.hitColor,
          blackColor: track.blackColor,
          handAssignment: track.handAssignment,
          role: track.role,
          instrumentProgram: track.instrumentProgram,
        })))
      }
      const track = session.tracks.find(t => t.trackId === trackId)
      if (!track) return
      track.role = role
      track.handAssignment = roleToHandAssignment(role)
      if (role === 'left' || role === 'right') {
        track.color = TRACK_ROLE_COLORS[role]
        track.customNoteHands = undefined
      } else if (role === 'background') {
        track.customNoteHands = undefined
      } else if (role === 'custom') {
        track.customNoteHands ??= {}
      }
      track.mode = resolveTrackModeForSession(track, session.mode)
      const fingerCleared = applyTrackRoleToNotes(session, trackId, role, { clearOverrides: role !== 'custom' })
      if ((role === 'background' || role === 'custom') && (fingerCleared || (this.song?.id && useProfileStore().fingeringFor(this.song.id)))) {
        persistSessionFingering(this.song?.id, session)
      }
      this.autoPlayer.refreshAutoActiveVisuals(session)
      markFingeringChanged(session)
      this.refreshKeyboardRange()
      session.needsTrackConfiguration = session.tracks.some(t => !isTrackRoleComplete(t))
      persistSessionTrackSettings(this.song?.id, session)
    },
    setTrackCustomHands(trackId: number, customNoteHands: Record<string, NoteCustomRole>) {
      const session = this.session
      if (!session) return
      if (this.song?.id) {
        useProfileStore().assignLegacyScoresToTrackSelection(this.song.id, session.tracks.map(track => ({
          trackId: track.trackId,
          mode: track.mode,
          color: track.color,
          hitColor: track.hitColor,
          blackColor: track.blackColor,
          handAssignment: track.handAssignment,
          role: track.role,
          customNoteHands: track.customNoteHands ? { ...track.customNoteHands } : undefined,
          instrumentProgram: track.instrumentProgram,
        })))
      }
      const track = session.tracks.find(t => t.trackId === trackId)
      if (!track) return
      track.role = 'custom'
      track.handAssignment = undefined
      track.customNoteHands = { ...customNoteHands }
      track.mode = resolveTrackModeForSession(track, session.mode)
      const fingerCleared = applyTrackRoleToNotes(session, trackId, 'custom')
      const trackNoteIds = new Set(session.notes.filter(n => n.trackId === trackId).map(n => n.id))
      if (Object.keys(this.pendingFingeringSuggestions).some(id => trackNoteIds.has(id))) {
        const next: Record<string, { hand: 'left' | 'right'; finger: number; cost: number }> = {}
        for (const [id, sug] of Object.entries(this.pendingFingeringSuggestions)) {
          if (!trackNoteIds.has(id)) next[id] = sug
        }
        this.pendingFingeringSuggestions = next
      }
      this.autoPlayer.refreshAutoActiveVisuals(session)
      markFingeringChanged(session)
      this.refreshKeyboardRange()
      session.needsTrackConfiguration = session.tracks.some(t => !isTrackRoleComplete(t))
      persistSessionTrackSettings(this.song?.id, session)
      if (fingerCleared || (this.song?.id && useProfileStore().fingeringFor(this.song.id))) {
        persistSessionFingering(this.song?.id, session)
      }
    },
    previewTrackCustomHands(trackId: number, customNoteHands: Record<string, NoteCustomRole>) {
      const session = this.session
      if (!session) return
      let changed = false
      session.notes = session.notes.map(note => {
        if (note.trackId !== trackId) return note
        const override = customNoteHands[note.id]
        const nextHand = override === 'background'
          ? 'unknown'
          : override === 'left' || override === 'right'
            ? override
            : (note.defaultHand === 'left' || note.defaultHand === 'right'
                ? note.defaultHand
                : (note.noteId < 60 ? 'left' : 'right'))
        const nextOverride = override === 'left' || override === 'right' || override === 'background' ? true : undefined
        if (note.hand === nextHand && note.handOverride === nextOverride) return note
        changed = true
        const clearAutoFinger = note.hand !== nextHand && note.fingerSource !== 'manual' && note.finger != null
        return {
          ...note,
          hand: nextHand,
          ...(nextOverride ? { handOverride: true } : { handOverride: undefined }),
          ...(clearAutoFinger ? { finger: null, fingerSource: undefined, fingerCost: undefined } : {}),
        }
      })
      if (changed) markKeyboardVisualChanged(session)
    },
    restoreTrackCustomHandsPreview(trackId: number) {
      const session = this.session
      if (!session) return
      const track = session.tracks.find(t => t.trackId === trackId)
      if (!track) return
      applyTrackRoleToNotes(session, trackId, track.role, { clearOverrides: track.role !== 'custom' })
      markKeyboardVisualChanged(session)
    },
    setTrackHandAssignment(trackId: number, hand: 'left' | 'right' | undefined) {
      const session = this.session
      if (!session) return
      if (this.song?.id) {
        useProfileStore().assignLegacyScoresToTrackSelection(this.song.id, session.tracks.map(track => ({
          trackId: track.trackId,
          mode: track.mode,
          color: track.color,
          hitColor: track.hitColor,
          blackColor: track.blackColor,
          handAssignment: track.handAssignment,
          role: track.role,
          instrumentProgram: track.instrumentProgram,
        })))
      }
      const track = session.tracks.find(t => t.trackId === trackId)
      if (!track) return
      track.handAssignment = hand
      track.role = hand
      track.mode = resolveTrackModeForSession(track, session.mode)
      applyTrackRoleToNotes(session, trackId, track.role)
      markKeyboardVisualChanged(session)
      this.refreshKeyboardRange()
      session.needsTrackConfiguration = session.tracks.some(t => !isTrackRoleComplete(t))
      persistSessionTrackSettings(this.song?.id, session)
    },
    async startTrackPreview(trackId: number, outputId = '') {
      const session = this.session
      if (!session) return
      const track = session.tracks.find(t => t.trackId === trackId)
      const notes = session.notes.filter(note => note.trackId === trackId).map(note => ({ ...note, state: 'waiting' as const }))
      if (!track || !notes.length) return

      this.stopTrackPreview()
      await this.trackPreviewPlayer.configure(outputId)

      const firstStartUs = Math.min(...notes.map(note => note.start))
      const lastEndUs = Math.max(...notes.map(note => note.end))
      const previewVolume = clampTrackVolume(track.volume)
      const previewTrack = {
        ...track,
        mode: 'playedAutomatically' as TrackMode,
        muted: false,
        volume: previewVolume > 0 ? previewVolume : DEFAULT_TRACK_VOLUME,
      }
      const previewSession = createPlaySession(notes, [], [previewTrack], {
        mode: 'listen',
        handSelection: 'both',
        speed: session.speed,
        leadInDuration: session.leadInDuration,
        zoomPercent: session.zoomPercent,
        octaveShift: session.octaveShift,
        durationUs: lastEndUs,
      })
      previewSession.mode = 'listen'
      previewSession.modeConfig = PLAY_MODE_CONFIGS.listen
      previewSession.setupComplete = true
      previewSession.paused = false
      previewSession.currentUs = firstStartUs

      this.trackPreviewSession = previewSession
      this.trackPreviewTrackId = trackId
      this.trackPreviewClock = new MidiPlayerClock(lastEndUs, () => this.session?.speed ?? 100, state => {
        const preview = this.trackPreviewSession
        if (!preview) return
        preview.currentUs = state.currentUs
        preview.finished = state.finished
        preview.paused = !state.running
        this.trackPreviewRunning = state.running && !state.finished
        this.trackPreviewPlayer.tick(preview)
        if (state.finished) this.stopTrackPreview()
      }, { leadInUs: 0, leadOutUs: 0 })
      this.trackPreviewClock.seek(firstStartUs)
      this.trackPreviewClock.start()
      this.trackPreviewRunning = true
    },
    stopTrackPreview() {
      this.trackPreviewClock?.stop()
      this.trackPreviewPlayer.allNotesOff(this.trackPreviewSession)
      this.trackPreviewClock = null
      this.trackPreviewSession = null
      this.trackPreviewTrackId = null
      this.trackPreviewRunning = false
    },
    async toggleTrackPreview(trackId: number, outputId = '') {
      if (this.trackPreviewTrackId === trackId && this.trackPreviewRunning) {
        this.stopTrackPreview()
        return
      }
      await this.startTrackPreview(trackId, outputId)
    },
    noteInput(noteId: number, on: boolean, options: NoteInputOptions = {}) {
      const session = this.session
      const velocity = Math.max(0, Math.min(127, Math.round(options.velocity ?? 80)))
      const source = options.source ?? 'midi'
      const atMs = performance.now()
      const inputVoiceId = `input:${source}:${noteId}`
      if (!on) {
        performanceAutoPlayReleases.delete(noteId)
        this.autoPlayer.noteOffVoiceExternal(inputVoiceId)
        if (session) {
          const wasActive = session.activeNotes.delete(noteId)
          session.activeNotePlayableIds.delete(noteId)
          session.activeNoteHands.delete(noteId)
          session.activeNoteTrackIds.delete(noteId)
          if (wasActive) {
            markKeyboardVisualChanged(session)
            for (const score of activeScoresFor(session)) stopHoldsForInput(score, noteId)
          }
          this.inputSynth.noteOff(noteId)
        }
        emitNoteInput({ noteId, on, velocity, source, atMs })
        return
      }
      if (this.playbackOutputBlocked || this.interactionLocked) return
      if (!session?.setupComplete) return
      if ((session.finished || this.stats) && session.mode !== 'listen') return
      const inputTrackId = options.trackId ?? resolveInputTrackForPlayback(session, null)?.trackId ?? session.tracks[0]?.trackId

      const effectiveOctaveShift = source === 'pointer' ? 0 : session.octaveShift
      const playableNoteId = noteId - effectiveOctaveShift * 12
      const hit = session.mode === 'listen' ? null : findHit(session.notes, session.tracks, session.handSelection, playableNoteId, session.currentUs, session)
      session.activeNotePressCounts.set(noteId, (session.activeNotePressCounts.get(noteId) ?? 0) + 1)
      session.activeNotes.add(noteId)
      session.activeNotePlayableIds.set(noteId, playableNoteId)

      if (hit) {
        session.activeNoteHands.set(noteId, hit.hand)
        session.activeNoteTrackIds.set(noteId, hit.trackId)
      } else if (session.mode === 'listen' && inputTrackId != null) {
        session.activeNoteTrackIds.set(noteId, inputTrackId)
      }
      markKeyboardVisualChanged(session)
      const activeTrack = resolveInputTrackForPlayback(session, hit, options.trackId)
      const trackVolumeScale = getEffectiveTrackVolume(activeTrack) / 100
      const settings = useSettingsStore()
      const playMonitorAudio = source !== 'microphone' || settings.microphoneInput.monitorAudio
      if (trackVolumeScale > 0 && playMonitorAudio) {
        const isPercussion = hit?.channel === 9
        const trackProgram = activeTrack?.instrumentProgram ?? 0
        const bank = isPercussion ? 128 : 0
        const synthCfg = settings.builtInSynthOutput
        if (synthCfg.enabled && synthCfg.myNotes && (!isPercussion || synthCfg.percussion)) {
          const synthScale = Math.max(0, Math.min(2, trackVolumeScale * (synthCfg.volumeScale / 100)))
          if (synthScale > 0) {
            void this.inputSynth.noteOn(String(noteId), noteId, velocity, trackProgram, synthScale, bank)
          }
        }
        this.autoPlayer.noteOnVoiceExternal(
          inputVoiceId,
          noteId,
          velocity,
          trackProgram,
          hit?.channel ?? 0,
          trackVolumeScale,
          {
            isPercussion,
            skipTargetName: source === 'midi' ? options.inputDeviceName : undefined,
          },
        )
      }
      emitNoteInput({ noteId, on, velocity, source, atMs })
      if (session.mode === 'listen') return

      if (hit) {
        const chordStart = findEarliestPlayableWaitingStart(session.notes, session.tracks, session.handSelection, session)
        const chordNotes = chordStart === null
          ? [hit]
          : collectChordAtStart(session.notes, session.tracks, session.handSelection, chordStart, session)
        const activeInputByPlayableNote = new Map<number, number>()
        for (const activeNoteId of session.activeNotes) {
          const mappedPlayableId = session.activeNotePlayableIds.get(activeNoteId) ?? (activeNoteId - session.octaveShift * 12)
          activeInputByPlayableNote.set(mappedPlayableId, activeNoteId)
        }
        const allowRolledChords = session.mode === 'noteMemory' && useSettingsStore().waitModeRolledChords
        const activePlayableSet = new Set(activeInputByPlayableNote.keys())
        const { complete: chordComplete, newlyLatched } = evaluateChordCompletion(
          chordNotes,
          activePlayableSet,
          session.melodyWaitLatchedNoteIds,
          playableNoteId,
          allowRolledChords,
        )

        if (newlyLatched.length) {
          this.autoPlayer.clearKeyLightsForNotes(newlyLatched)
          markKeyboardVisualChanged(session)
        }

        if (!chordComplete) return

        const nowMs = performance.now()
        for (const chordNote of chordNotes) {
          const activeInputId = activeInputByPlayableNote.get(chordNote.noteId)
          const inputNoteId = activeInputId ?? (chordNote.noteId + effectiveOctaveShift * 12)
          if (activeInputId !== undefined) {
            session.activeNoteHands.set(activeInputId, chordNote.hand)
            session.activeNoteTrackIds.set(activeInputId, chordNote.trackId)
          }
          chordNote.state = 'hit'
          if (session.modeConfig.scoringEnabled) {
            recordHitForSessionNote(session, chordNote, session.currentUs, inputNoteId, nowMs)
            if (activeInputId === undefined) {
              for (const score of activeScoresFor(session)) stopHoldsForInput(score, inputNoteId)
            }
          }
        }
        session.melodyWaitLatchedNoteIds.clear()
        const matchedMelodyWait = chordNotes.some(note => note.id === session.melodyWaitNoteId)
        if (session.mode === 'noteMemory' && (matchedMelodyWait || (!this.clock?.state.running && !this.playbackManuallyStopped))) {
          flushMelodyWaitTracking(session, nowMs)
          session.melodyWaitNoteId = undefined
          session.melodyWaitStartedMs = undefined
          markKeyboardVisualChanged(session)
          this.autoPlayer.clearKeyLightsForNotes(chordNotes)
          this.start()
        }
        return
      }

      if (session.mode === 'noteMemory') {
        recordStrayForTargets(session, session.currentUs, playableNoteId)
        return
      }
      if (session.modeConfig.scoringEnabled) recordStrayForTargets(session, session.currentUs, playableNoteId)
    },
    markFailed(reason: FailureReason, stop: boolean) {
      const session = this.session
      if (!session) return
      session.failed = true
      session.failureReason ??= reason
      if (!stop) return
      this.resumeMelodyWaitAfterUnblock = false
      session.melodyWaitNoteId = undefined
      session.melodyWaitStartedMs = undefined
      session.melodyWaitLatchedNoteIds.clear()
      session.finished = true
      this.clock?.pause()
      this.clearPerformanceAutoPlayReleases(true)
      this.autoPlayer.allNotesOff(session)
      const completed = summarizeCompletedStats(session)
      this.stats = completed.stats
      this.completedStatsBatch = completed.batch
    },
    finishSession() {
      const session = this.session
      if (!session || this.stats) return
      const finishStartMs = performance.now()
      this.resumeMelodyWaitAfterUnblock = false
      session.melodyWaitNoteId = undefined
      session.melodyWaitStartedMs = undefined
      session.melodyWaitLatchedNoteIds.clear()
      session.finished = true
      session.paused = true
      this.clearPerformanceAutoPlayReleases(true)
      this.autoPlayer.allNotesOff(session)
      const completed = summarizeCompletedStats(session)
      this.stats = completed.stats
      this.completedStatsBatch = completed.batch
      recordPlaybackEvent('finishSession', { durationMs: performance.now() - finishStartMs, currentUs: session.currentUs, notesTouched: session.notes.length })
    },
  },
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(usePlayerStore, import.meta.hot))
}
