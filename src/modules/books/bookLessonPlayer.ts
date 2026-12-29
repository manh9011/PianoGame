import type { BookLesson } from '../../types/book'
import type { SongMetadata } from '../../types/song'
import type { PlaySession } from '../game/playSession'
import { roleToHandAssignment, roleToTrackMode } from '../game/trackProperties'

export interface ExtractedMusicXmlFingering {
  partIndex: number
  partId: string
  staff: number
  pitch: number
  finger: number
  occurrence: number
}

const STEP_TO_SEMITONE: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...chunk)
  }
  if (typeof btoa === 'function') return btoa(binary)
  const buf = (globalThis as unknown as { Buffer?: { from(data: Uint8Array): { toString(enc: string): string } } }).Buffer
  if (buf) return buf.from(bytes).toString('base64')
  throw new Error('Base64 encoding is not supported in this environment')
}

export function computeDeterministicBookLessonHash(bookId: string, lessonId: string): string {
  const safeBook = bookId.toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  const safeLesson = lessonId.toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  return `book-${safeBook}-${safeLesson}`
}

function pitchBlockToMidi(noteXml: string): number | null {
  const pitchMatch = /<pitch\b[^>]*>([\s\S]*?)<\/pitch>/i.exec(noteXml)
  if (!pitchMatch) return null
  const body = pitchMatch[1]
  const stepMatch = /<step>\s*([A-G])\s*<\/step>/i.exec(body)
  const octaveMatch = /<octave>\s*(-?\d+)\s*<\/octave>/i.exec(body)
  if (!stepMatch || !octaveMatch) return null
  const alterMatch = /<alter>\s*(-?\d+(?:\.\d+)?)\s*<\/alter>/i.exec(body)
  const step = stepMatch[1].toUpperCase()
  const semitone = STEP_TO_SEMITONE[step]
  if (semitone === undefined) return null
  const octave = Number.parseInt(octaveMatch[1], 10)
  const alter = alterMatch ? Math.round(Number.parseFloat(alterMatch[1])) : 0
  return (octave + 1) * 12 + semitone + alter
}

/**
 * Extract `<fingering>` annotations in chronological order per part/staff.
 * Pure regex parser with no DOM dependency so it runs identically in Node tests and browsers.
 */
export function extractMusicXmlFingerings(musicXml: string): ExtractedMusicXmlFingering[] {
  const results: ExtractedMusicXmlFingering[] = []
  const partRegex = /<part\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/part>/gi
  let partMatch: RegExpExecArray | null
  let partIndex = 0

  while ((partMatch = partRegex.exec(musicXml)) !== null) {
    const partId = partMatch[1]
    const partBody = partMatch[2]
    const noteRegex = /<note\b[^>]*>([\s\S]*?)<\/note>/gi
    let noteMatch: RegExpExecArray | null
    const pitchOccurrences = new Map<number, number>()

    while ((noteMatch = noteRegex.exec(partBody)) !== null) {
      const noteXml = noteMatch[1]
      if (/<rest\b/i.test(noteXml)) continue
      // Skip tied continuations (keep fingering on the first note only)
      if (/<tie\b[^>]*type="stop"/i.test(noteXml)) continue
      const pitch = pitchBlockToMidi(noteXml)
      if (pitch === null) continue
      const occurrence = pitchOccurrences.get(pitch) ?? 0
      pitchOccurrences.set(pitch, occurrence + 1)
      const fingerMatch = /<fingering\b[^>]*>\s*([1-5])(?:[^<]*)<\/fingering>/i.exec(noteXml)
      if (!fingerMatch) continue
      const staffMatch = /<staff>\s*(\d+)\s*<\/staff>/i.exec(noteXml)
      const staff = staffMatch ? Number.parseInt(staffMatch[1], 10) : 1
      results.push({
        partIndex,
        partId,
        staff,
        pitch,
        finger: Number.parseInt(fingerMatch[1], 10),
        occurrence,
      })
    }

    partIndex += 1
  }

  return results
}

const songCache = new Map<string, SongMetadata>()

export async function buildBookLessonSong(
  bookId: string,
  lesson: BookLesson,
  musicXml: string,
  midiBuffer?: ArrayBuffer,
): Promise<SongMetadata> {
  const cacheKey = `${bookId}::${lesson.id}`
  if (!midiBuffer) {
    const cached = songCache.get(cacheKey)
    if (cached) return cached
  }

  const buffer = midiBuffer ?? (await (await import('../musicxml/musicXmlPlaybackCache')).createMidiCacheFromMusicXml(musicXml))
  const midiBase64 = arrayBufferToBase64(buffer)
  const hash = computeDeterministicBookLessonHash(bookId, lesson.id)
  const partMatches = musicXml.match(/<part\b/gi) ?? []

  const song: SongMetadata = {
    id: `book:${bookId}:${lesson.id}`,
    title: lesson.title,
    duration: 0,
    trackCount: Math.max(1, partMatches.length),
    noteCount: 0,
    bestScore: 0,
    playCount: 0,
    lastPlayed: 0,
    importedAt: 0,
    recent: false,
    data: midiBase64,
    midiData: midiBase64,
    musicXmlData: musicXml,
    hash,
    playbackHash: hash,
    notationHash: hash,
    sourceType: 'musicxml',
    hasMidiSource: false,
    hasMusicXmlSource: true,
    originalFileName: `${lesson.id}.musicxml`,
  }

  if (!midiBuffer) {
    songCache.set(cacheKey, song)
  }
  return song
}

export function clearBookLessonSongCache(): void {
  songCache.clear()
}

export function applyBookLessonSessionConfig(
  session: PlaySession,
  lesson: BookLesson,
  musicXml: string,
): void {
  const sortedTracks = [...session.tracks].sort((a, b) => a.trackId - b.trackId)

  // 1. Apply explicit trackRoles from lesson manifest if provided
  if (lesson.trackRoles?.length) {
    for (const mapping of lesson.trackRoles) {
      const targetTrack = sortedTracks[mapping.partIndex]
      if (!targetTrack) continue
      const role = lesson.alternateHandsOnRepeat && session.handSelection === 'left' ? 'left' : mapping.role
      targetTrack.role = role
      targetTrack.defaultRole = role
      targetTrack.handAssignment = roleToHandAssignment(role)
      targetTrack.mode = roleToTrackMode(role, session.mode)
      targetTrack.defaultMode = roleToTrackMode(role, 'listen')
      if (role === 'background') {
        targetTrack.color = '#f59e0b'
        targetTrack.defaultColor = '#f59e0b'
      } else if (role === 'right') {
        targetTrack.color = '#4e9a06'
        targetTrack.defaultColor = '#4e9a06'
      } else if (role === 'left') {
        targetTrack.color = '#729fcf'
        targetTrack.defaultColor = '#729fcf'
      }
    }
  }

  if (lesson.alternateHandsOnRepeat && sortedTracks.length === 1) {
    const [body, ending] = musicXml.split(/<repeat\b[^>]*direction="backward"[^>]*>/i)
    const pitched = (xml: string) => [...xml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
      .map(match => match[1]).filter(note => pitchBlockToMidi(note) !== null && !/<tie\b[^>]*type="stop"/i.test(note))
    const first = pitched(body)
    const played = [...first, ...first, ...pitched(ending ?? '')]
    const notes = [...session.notes].sort((a, b) => a.start - b.start || a.noteId - b.noteId)
    const repeats = ending !== undefined || !!lesson.playbackMusicXmlPath || /<sound\b[^>]*\bdacapo="yes"/i.test(musicXml)
    const valid = repeats && first.length > 0 && notes.length === played.length &&
      notes.every((note, index) => note.noteId === pitchBlockToMidi(played[index]))
    session.notes = notes.map((note, index) => {
      const left = session.mode !== 'listen' && (session.handSelection === 'left' ||
        (valid && session.handSelection === 'both' && index >= first.length))
      const pattern = left ? /<fingering\b[^>]*placement="below"[^>]*>\s*([1-5])/i : /<fingering\b[^>]*placement="above"[^>]*>\s*([1-5])/i
      const digit = valid ? pattern.exec(played[index])?.[1] : undefined
      return { ...note, hand: left ? 'left' : 'right', finger: digit ? Number(digit) : null,
        fingerSource: digit ? 'manual' : undefined, fingerCost: undefined }
    })
    session.fingeringVersion += 1
    return
  }

  const tracksById = new Map(session.tracks.map(t => [t.trackId, t]))

  // Sync note hands & clear any fingers on background tracks
  session.notes = session.notes.map(note => {
    const track = tracksById.get(note.trackId)
    if (!track) return note
    if (track.role === 'background') {
      return {
        ...note,
        hand: 'unknown',
        finger: null,
        fingerSource: undefined,
        fingerCost: undefined,
      }
    }
    if (track.role === 'right' || track.role === 'left') {
      return {
        ...note,
        hand: track.role,
      }
    }
    return note
  })

  // 2. Apply textbook <fingering> annotations extracted from MusicXML to non-background notes
  const extracted = extractMusicXmlFingerings(musicXml)
  if (!extracted.length) {
    session.fingeringVersion += 1
    return
  }

  // Build ordered buckets of playable (non-background) notes per track or hand+pitch
  const candidateNotes = session.notes
    .map((note, index) => ({ note, index }))
    .filter(({ note }) => tracksById.get(note.trackId)?.role !== 'background')
    .sort((a, b) => a.note.start - b.note.start || a.note.noteId - b.note.noteId)

  const usedIndices = new Set<number>()
  const updates = new Map<number, number>()

  // Group candidate indices by trackIndex (if matching partIndex exists)
  const trackIndexToTrackId = new Map<number, number>()
  sortedTracks.forEach((tr, idx) => trackIndexToTrackId.set(idx, tr.trackId))

  for (const hint of extracted) {
    const preferredTrackId = trackIndexToTrackId.get(hint.partIndex)
    let matchedIndex: number | undefined

    // Prefer exact track + pitch match when the track is non-background
    if (preferredTrackId !== undefined && tracksById.get(preferredTrackId)?.role !== 'background') {
      let occurrence = 0
      const found = candidateNotes.find(
        c =>
          c.note.trackId === preferredTrackId &&
          c.note.noteId === hint.pitch &&
          occurrence++ === hint.occurrence,
      )
      if (found && !usedIndices.has(found.index)) matchedIndex = found.index
    }

    // Fallback: match by staff->hand + pitch across non-background tracks
    if (matchedIndex === undefined) {
      const expectedHand: 'right' | 'left' = hint.staff === 2 ? 'left' : 'right'
      const found = candidateNotes.find(
        c =>
          !usedIndices.has(c.index) &&
          c.note.noteId === hint.pitch &&
          (c.note.hand === expectedHand || c.note.hand === 'unknown'),
      )
      if (found) matchedIndex = found.index
    }

    // Final fallback: any non-background note with exact pitch
    if (matchedIndex === undefined) {
      const found = candidateNotes.find(
        c => !usedIndices.has(c.index) && c.note.noteId === hint.pitch,
      )
      if (found) matchedIndex = found.index
    }

    if (matchedIndex !== undefined) {
      usedIndices.add(matchedIndex)
      updates.set(matchedIndex, hint.finger)
    }
  }

  if (updates.size > 0) {
    session.notes = session.notes.map((note, index) => {
      const finger = updates.get(index)
      if (finger === undefined) return note
      return {
        ...note,
        finger,
        fingerSource: 'manual',
      }
    })
  }

  session.fingeringVersion += 1
}
