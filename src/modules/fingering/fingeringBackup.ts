import type { StoredFingeringAssignment } from '../../types/profile'
import type { SessionNote } from '../game/playSession'
import { HAND_SIZE_PRESETS, type FingerNumber, type FingeringSource, type HandSizePreset } from './fingeringTypes'

export const FINGERING_BACKUP_FORMAT = 'pianogame-fingering'
export const FINGERING_BACKUP_VERSION = 1
export const FALLBACK_MATCH_TOLERANCE_US = 15_000

export type FingeringBackupErrorCode = 'INVALID_JSON' | 'INVALID_FORMAT' | 'EMPTY_ASSIGNMENTS'

export class FingeringBackupError extends Error {
  code: FingeringBackupErrorCode

  constructor(code: FingeringBackupErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'FingeringBackupError'
    this.code = code
  }
}

export interface FingeringBackupAssignment {
  noteId: string
  pitch: number
  startUs: number
  hand: 'left' | 'right'
  finger: FingerNumber | null
  source: FingeringSource
  handOverride?: boolean
}

export interface FingeringBackupFile {
  format: typeof FINGERING_BACKUP_FORMAT
  version: typeof FINGERING_BACKUP_VERSION
  exportedAt: string
  songTitle: string
  songHash: string
  notationHash?: string
  handSize?: HandSizePreset
  assignments: FingeringBackupAssignment[]
}

export interface FingeringBackupMatchResult {
  matched: StoredFingeringAssignment[]
  exactCount: number
  fallbackCount: number
  unmatchedCount: number
}

function isValidHandSize(value: unknown): value is HandSizePreset {
  return typeof value === 'string' && (HAND_SIZE_PRESETS as readonly string[]).includes(value)
}

function toValidFinger(value: unknown): FingerNumber | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null
  return value >= 1 && value <= 5 ? (value as FingerNumber) : null
}

export function createFingeringBackup(
  song: { title?: string; hash?: string; playbackHash?: string; notationHash?: string },
  notes: SessionNote[],
  handSize?: HandSizePreset,
): FingeringBackupFile {
  const assignments: FingeringBackupAssignment[] = []
  for (const note of notes) {
    const finger = toValidFinger(note.finger)
    const handOverride = Boolean(note.handOverride)
    if (note.hand !== 'left' && note.hand !== 'right') continue
    if (!finger && !handOverride) continue
    assignments.push({
      noteId: note.id,
      pitch: note.noteId,
      startUs: note.start,
      hand: note.hand,
      finger,
      source: note.fingerSource === 'auto' ? 'auto' : 'manual',
      ...(handOverride ? { handOverride: true } : {}),
    })
  }

  return {
    format: FINGERING_BACKUP_FORMAT,
    version: FINGERING_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    songTitle: song.title?.trim() || 'Untitled',
    songHash: song.playbackHash || song.hash || '',
    ...(song.notationHash ? { notationHash: song.notationHash } : {}),
    ...(handSize ? { handSize } : {}),
    assignments,
  }
}

export function serializeFingeringBackup(backup: FingeringBackupFile): string {
  return JSON.stringify(backup, null, 2)
}

export function buildFingeringBackupFileName(songTitle: string): string {
  const sanitized = songTitle
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 80)
    .trim()
  return `${sanitized || 'song'}.fingerings.json`
}

export function parseFingeringBackup(rawText: string): FingeringBackupFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new FingeringBackupError('INVALID_JSON', 'Backup file is not valid JSON.')
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new FingeringBackupError('INVALID_FORMAT', 'Invalid fingering backup structure.')
  }

  const record = parsed as Record<string, unknown>
  if (
    record.format !== FINGERING_BACKUP_FORMAT
    || record.version !== FINGERING_BACKUP_VERSION
    || !Array.isArray(record.assignments)
  ) {
    throw new FingeringBackupError('INVALID_FORMAT', 'Unsupported fingering backup format or version.')
  }

  const assignments: FingeringBackupAssignment[] = []
  for (const item of record.assignments) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const finger = toValidFinger(entry.finger)
    const handOverride = entry.handOverride === true
    const hand = entry.hand === 'left' || entry.hand === 'right' ? entry.hand : null
    const noteId = typeof entry.noteId === 'string' && entry.noteId.length > 0 ? entry.noteId : null
    if (!hand || !noteId) continue
    if (!finger && !handOverride) continue
    assignments.push({
      noteId,
      pitch: typeof entry.pitch === 'number' && Number.isFinite(entry.pitch) ? entry.pitch : -1,
      startUs: typeof entry.startUs === 'number' && Number.isFinite(entry.startUs) ? entry.startUs : -1,
      hand,
      finger,
      source: entry.source === 'auto' ? 'auto' : 'manual',
      ...(handOverride ? { handOverride: true } : {}),
    })
  }

  if (!assignments.length) {
    throw new FingeringBackupError('EMPTY_ASSIGNMENTS', 'Backup file contains no valid finger assignments.')
  }

  return {
    format: FINGERING_BACKUP_FORMAT,
    version: FINGERING_BACKUP_VERSION,
    exportedAt: typeof record.exportedAt === 'string' ? record.exportedAt : '',
    songTitle: typeof record.songTitle === 'string' && record.songTitle.trim() ? record.songTitle.trim() : 'Untitled',
    songHash: typeof record.songHash === 'string' ? record.songHash : '',
    ...(typeof record.notationHash === 'string' && record.notationHash ? { notationHash: record.notationHash } : {}),
    ...(isValidHandSize(record.handSize) ? { handSize: record.handSize } : {}),
    assignments,
  }
}

export function checkBackupSongMatch(
  backup: FingeringBackupFile,
  song: { playbackHash?: string; hash?: string; notationHash?: string },
): 'exact' | 'notation' | 'mismatch' {
  const currentHash = song.playbackHash || song.hash || ''
  if (backup.songHash && currentHash && backup.songHash === currentHash) {
    return 'exact'
  }
  if (backup.notationHash && song.notationHash && backup.notationHash === song.notationHash) {
    return 'notation'
  }
  return 'mismatch'
}

export function matchBackupAssignmentsToNotes(
  backup: FingeringBackupFile,
  notes: SessionNote[],
  toleranceUs = FALLBACK_MATCH_TOLERANCE_US,
): FingeringBackupMatchResult {
  const noteById = new Map<string, SessionNote>()
  const notesByPitch = new Map<number, SessionNote[]>()
  for (const note of notes) {
    noteById.set(note.id, note)
    const list = notesByPitch.get(note.noteId) ?? []
    list.push(note)
    notesByPitch.set(note.noteId, list)
  }

  const usedNoteIds = new Set<string>()
  const matched: StoredFingeringAssignment[] = []
  const unmatchedForFallback: FingeringBackupAssignment[] = []
  let exactCount = 0
  let fallbackCount = 0

  for (const assignment of backup.assignments) {
    const exactNote = noteById.get(assignment.noteId)
    if (exactNote && !usedNoteIds.has(exactNote.id)) {
      usedNoteIds.add(exactNote.id)
      exactCount += 1
      matched.push({
        noteId: exactNote.id,
        hand: assignment.hand,
        finger: assignment.finger ?? null,
        source: assignment.source,
        ...(assignment.handOverride ? { handOverride: true } : {}),
      })
    } else {
      unmatchedForFallback.push(assignment)
    }
  }

  for (const assignment of unmatchedForFallback) {
    if (assignment.pitch < 0 || assignment.startUs < 0) continue
    const candidates = notesByPitch.get(assignment.pitch)
    if (!candidates?.length) continue

    let bestNote: SessionNote | null = null
    let bestDelta = Infinity
    for (const candidate of candidates) {
      if (usedNoteIds.has(candidate.id)) continue
      const delta = Math.abs(candidate.start - assignment.startUs)
      if (delta <= toleranceUs && delta < bestDelta) {
        bestDelta = delta
        bestNote = candidate
      }
    }

    if (bestNote) {
      usedNoteIds.add(bestNote.id)
      fallbackCount += 1
      matched.push({
        noteId: bestNote.id,
        hand: assignment.hand,
        finger: assignment.finger ?? null,
        source: assignment.source,
        ...(assignment.handOverride ? { handOverride: true } : {}),
      })
    }
  }

  return {
    matched,
    exactCount,
    fallbackCount,
    unmatchedCount: backup.assignments.length - matched.length,
  }
}
