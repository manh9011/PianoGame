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

/** Count all attacks chronologically per pitch, retaining printed order for callers. */
export function extractMusicXmlFingerings(
  musicXml: string,
  sessionPitchAttacks?: (partIndex: number, pitch: number) => number,
): ExtractedMusicXmlFingering[] {
  const results: ExtractedMusicXmlFingering[] = []
  const parts = musicXml.matchAll(/<part\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/part>/gi)
  for (const [partIndex, [, partId, body]] of [...parts].entries()) {
    const polyphonic = /<backup\b/i.test(body)
    // ponytail: unfold flat repeats only; jumps and alternate endings need a playback map.
    const followRepeats = sessionPitchAttacks && /<repeat\b/i.test(body) && !/<ending\b|\b(?:dacapo|dalsegno)=/i.test(body)
    const repeats: { first: number; last: number; times: number }[] = []
    let first = 1
    const tokens = polyphonic || followRepeats
      ? /<measure\b[^>]*>|<repeat\b[^>]*>|<(note|backup|forward)\b[^>]*>[\s\S]*?<\/\1>/gi
      : /<(note)\b[^>]*>[\s\S]*?<\/note>/gi
    type Attack = { bar: number; start: number; hint?: ExtractedMusicXmlFingering }
    const byPitch = new Map<number, Attack[]>()
    let bar = 0, cursor = 0, previous = 0
    for (const [xml, tag] of body.matchAll(tokens)) {
      if (!tag && xml.startsWith('<repeat')) {
        if (!followRepeats) continue
        if (xml.includes('direction="forward"')) first = bar
        if (xml.includes('direction="backward"')) {
          const times = Number(/\btimes="(\d+)"/.exec(xml)?.[1] ?? 2)
          if (times > 1 && times <= 16) repeats.push({ first, last: bar, times })
          first = bar + 1
        }
        continue
      }
      if (!tag) {
        bar++
        cursor = previous = 0
        continue
      }
      const duration = polyphonic ? Number(/<duration>\s*(\d+(?:\.\d+)?)/i.exec(xml)?.[1] ?? 0) : 1
      if (tag.toLowerCase() !== 'note') {
        cursor += tag.toLowerCase() === 'backup' ? -duration : duration
        continue
      }
      if (!polyphonic || !/<chord\b/i.test(xml)) {
        previous = cursor
        if (!polyphonic || !/<grace\b/i.test(xml)) cursor += duration
      }
      if (/<rest\b|<tie\b[^>]*type="stop"/i.test(xml)) continue
      const pitch = pitchBlockToMidi(xml)
      if (pitch === null) continue
      const list = byPitch.get(pitch) ?? []
      const attack: Attack = { bar, start: previous }
      list.push(attack)
      byPitch.set(pitch, list)
      const finger = /<fingering\b[^>]*>\s*([1-5])/i.exec(xml)?.[1]
      if (!finger) continue
      const staff = Number(/<staff>\s*(\d+)\s*<\/staff>/i.exec(xml)?.[1] ?? 1)
      attack.hint = { partIndex, partId, staff, pitch, finger: Number(finger), occurrence: list.length - 1 }
      results.push(attack.hint)
    }
    if (!polyphonic && !repeats.length) continue
    for (const [pitch, list] of byPitch) {
      if (!list.some(a => a.hint)) continue
      list.sort((a,b) => a.bar - b.bar || a.start - b.start)
      if (repeats.length) {
        const played: Attack[] = []
        let index = 0
        for (const { first, last, times } of repeats) {
          while (index < list.length && list[index].bar < first) played.push(list[index++])
          const from = index
          while (index < list.length && list[index].bar <= last) index++
          for (let pass = 0; pass < times; pass++) {
            for (let i = from; i < index; i++) played.push(list[i])
          }
        }
        while (index < list.length) played.push(list[index++])
        if (played.length > list.length && played.length === sessionPitchAttacks?.(partIndex, pitch)) {
          played.forEach(({ hint }, occurrence) => {
            if (!hint) return
            hint.occurrence = -1
            results.push({ ...hint, occurrence })
          })
          continue
        }
      }
      const distinct = new Set(list.map(a => `${a.bar}:${a.start}`)).size
      // Some MIDI converters merge simultaneous unisons. Only collapse when the track confirms it.
      const merge = distinct < list.length && sessionPitchAttacks?.(partIndex, pitch) === distinct
      let occurrence = -1, marked = false
      for (const [i, attack] of list.entries()) {
        const prev = list[i - 1]
        if (!merge || !prev || prev.bar !== attack.bar || prev.start !== attack.start) {
          occurrence++
          marked = false
        }
        if (!attack.hint) continue
        attack.hint.occurrence = marked ? -1 : occurrence
        marked = true
      }
    }
  }
  return results.filter(h => h.occurrence >= 0)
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
    const repeatedMatch = repeats && first.length > 0 && notes.length === played.length &&
      notes.every((note, index) => note.noteId === pitchBlockToMidi(played[index]))
    const singlePassMatch = !repeatedMatch && first.length > 0 && notes.length === first.length &&
      notes.every((note, index) => note.noteId === pitchBlockToMidi(first[index]))
    const sourceNotes = repeatedMatch ? played : singlePassMatch ? first : undefined
    session.notes = notes.map((note, index) => {
      const left = session.mode !== 'listen' && (session.handSelection === 'left' ||
        (repeatedMatch && session.handSelection === 'both' && index >= first.length))
      const pattern = left ? /<fingering\b[^>]*placement="below"[^>]*>\s*([1-5])/i : /<fingering\b[^>]*placement="above"[^>]*>\s*([1-5])/i
      const digit = sourceNotes ? pattern.exec(sourceNotes[index])?.[1] : undefined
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
  const extracted = extractMusicXmlFingerings(musicXml, (partIndex, pitch) => {
    const trackId = sortedTracks[partIndex]?.trackId
    return session.notes.filter(n => n.trackId === trackId && n.noteId === pitch).length
  })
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
