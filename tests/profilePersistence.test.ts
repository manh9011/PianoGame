import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import {
  createDefaultProfile,
  createOrRestoreProfile,
  normalizeProfile,
  normalizeProfileNameKey,
  partitionProfiles,
  softDeleteProfile,
} from '../src/modules/settings/profileStorage'
import { createEmptyBookProgressState, recordLessonScore } from '../src/modules/books/bookProgress'
import { useProfileStore } from '../src/stores/profileStore'
import { useLibraryStore } from '../src/stores/libraryStore'
import type { UserProfile } from '../src/types/profile'
import type { SongMetadata } from '../src/types/song'

function makeRichProfile(name: string, id = 'p-rich'): UserProfile {
  const base = createDefaultProfile(name)
  const bookProgress = createEmptyBookProgressState()
  bookProgress.byDifficulty.easy.lessons['p3.1-tenues-main-droite'] = recordLessonScore(undefined, 'right', 9.2, 1000, 'right').entry
  const scoreEntry = {
    songId: 'song-1',
    mode: 'practice' as const,
    handSelection: 'right' as const,
    trackSelectionKey: 'default',
    score: 9,
    grade: 'A',
    accuracy: 96,
    perfect: false,
    averageSpeed: 100,
    playedAt: 1234,
    failed: false,
  }
  return normalizeProfile({
    ...base,
    id,
    recentSongIds: ['song-1'],
    scoresByMode: { practice: [scoreEntry] },
    bookProgressByBookId: { 'methode-rose-deliateur': bookProgress },
    fingeringsBySongId: {
      'song-1': { assignments: [{ noteId: 'n1', hand: 'right', finger: 1, source: 'manual' }], updatedAt: 1234 },
    },
    loopRegionsBySongId: { 'song-1': { startUs: 1000, endUs: 5000, updatedAt: 1234 } },
    trackSettingsBySongId: {
      'song-1': {
        tracks: [{ trackId: 0, mode: 'youPlay', color: '#4e9a06', instrumentProgram: 0 }],
        updatedAt: 1234,
      },
    },
    userBookmarksBySongId: { 'song-1': { bookmarks: [{ id: 'b1', timeUs: 2000, label: 'Chorus' }], updatedAt: 1234 } },
    songThemesBySongId: {
      'song-1': { useSongTheme: true, themeId: null, wallpaperOverride: { kind: 'asset', assetId: 'wp-1' } as never, updatedAt: 1234 },
    },
  })
}

test('normalizeProfile preserves valid deletedAt and omits invalid values', () => {
  const archived = normalizeProfile({ ...createDefaultProfile('An'), deletedAt: 1700000000000 })
  assert.equal(archived.deletedAt, 1700000000000)

  const active = normalizeProfile({ ...createDefaultProfile('Bình'), deletedAt: 0 })
  assert.equal('deletedAt' in active, false)

  const invalid = normalizeProfile({ ...createDefaultProfile('Chi'), deletedAt: Number.NaN })
  assert.equal('deletedAt' in invalid, false)
})

test('softDeleteProfile keeps data archived, prevents deleting last profile, and partitionProfiles separates on reload', () => {
  const main = createDefaultProfile('Mặc định')
  const alice = makeRichProfile('Alice', 'alice-1')

  // Cannot delete when only 1 active profile exists
  const refused = softDeleteProfile([main], [], main.id, 5000)
  assert.equal(refused.deleted, null)
  assert.equal(refused.active.length, 1)

  // Soft-delete Alice
  const del = softDeleteProfile([main, alice], [], alice.id, 5000)
  assert.ok(del.deleted)
  assert.equal(del.deleted!.deletedAt, 5000)
  assert.deepEqual(del.active.map(p => p.id), [main.id])
  assert.deepEqual(del.archived.map(p => p.id), [alice.id])
  assert.equal(del.archived[0].scoresByMode.practice?.[0].score, 9)
  assert.equal(del.archived[0].bookProgressByBookId?.['methode-rose-deliateur']?.byDifficulty.easy.lessons['p3.1-tenues-main-droite']?.bestScore, 9.2)

  // Simulated reload from IndexedDB
  const reloaded = [...del.active, ...del.archived].map(item => normalizeProfile(JSON.parse(JSON.stringify(item))))
  const part = partitionProfiles(reloaded)
  assert.equal(part.createdDefault, false)
  assert.deepEqual(part.active.map(p => p.id), [main.id])
  assert.deepEqual(part.archived.map(p => p.id), [alice.id])

  // If every record is somehow archived, partitionProfiles creates a default active profile
  const allArchived = partitionProfiles([del.archived[0]])
  assert.equal(allArchived.createdDefault, true)
  assert.equal(allArchived.active.length, 1)
  assert.equal(allArchived.archived.length, 1)
})

test('createOrRestoreProfile re-links archived profile by normalized name (case, whitespace, Unicode NFC/NFD)', () => {
  const main = createDefaultProfile('Mặc định')
  const viet = makeRichProfile('Nguyễn Văn Á'.normalize('NFC'), 'viet-1')
  const del = softDeleteProfile([main, viet], [], viet.id, 9000)

  const inputName = '  nguyễn   văn á  '.normalize('NFD')
  assert.equal(normalizeProfileNameKey(inputName), normalizeProfileNameKey(viet.name))

  const restored = createOrRestoreProfile(del.active, del.archived, inputName, 10000)
  assert.equal(restored.restored, true)
  assert.equal(restored.existed, false)
  assert.equal(restored.archived.length, 0)
  assert.equal(restored.profile?.id, 'viet-1')
  assert.equal('deletedAt' in (restored.profile ?? {}), false)
  assert.equal(restored.profile?.scoresByMode.practice?.[0].songId, 'song-1')
  assert.equal(restored.profile?.bookProgressByBookId?.['methode-rose-deliateur']?.byDifficulty.easy.lessons['p3.1-tenues-main-droite']?.bestScore, 9.2)
  assert.equal(restored.profile?.fingeringsBySongId['song-1']?.assignments[0].finger, 1)
  assert.equal(restored.profile?.loopRegionsBySongId['song-1']?.endUs, 5000)
  assert.equal(restored.profile?.userBookmarksBySongId['song-1']?.bookmarks[0].label, 'Chorus')
})

test('createOrRestoreProfile restores the most recently deleted duplicate and avoids duplicating active profiles', () => {
  const main = createDefaultProfile('Mặc định')
  const older = { ...makeRichProfile('Minh', 'minh-old'), deletedAt: 2000 }
  const newer = { ...makeRichProfile('Minh', 'minh-new'), deletedAt: 5000 }

  const restored = createOrRestoreProfile([main], [older, newer], 'minh', 8000)
  assert.equal(restored.restored, true)
  assert.equal(restored.profile?.id, 'minh-new')
  assert.deepEqual(restored.archived.map(p => p.id), ['minh-old'])

  // Attempting to create an already-active profile selects it without duplicating
  const dup = createOrRestoreProfile(restored.active, restored.archived, '  MINH ', 9000)
  assert.equal(dup.existed, true)
  assert.equal(dup.restored, false)
  assert.equal(dup.profile?.id, 'minh-new')
  assert.equal(dup.active.length, 2)
})

test('profileStore soft-delete never touches imported songs and migrates song IDs on archived profiles', () => {
  setActivePinia(createPinia())
  const profiles = useProfileStore()
  const library = useLibraryStore()

  // Prevent persistQueue from trying to open IndexedDB in Node
  profiles.persist = () => {}

  const song: SongMetadata = {
    id: 'song-1',
    title: 'Test Song',
    artist: 'Tester',
    duration: 60,
    fileName: 'test.mid',
    sourceType: 'midi',
    importedAt: 1,
    playCount: 0,
    lastPlayed: 0,
    hash: 'h1',
  }
  library.songs = [song]

  const rich = makeRichProfile('Huy', 'huy-1')
  profiles.profiles = [createDefaultProfile('Mặc định'), rich]
  profiles.activeProfileId = 'huy-1'

  profiles.deleteProfile('huy-1')
  assert.equal(profiles.profiles.length, 1)
  assert.equal(profiles.archivedProfiles.length, 1)
  assert.equal(profiles.archivedProfiles[0].id, 'huy-1')
  assert.ok(profiles.archivedProfiles[0].deletedAt)
  assert.equal(profiles.activeProfileId, profiles.profiles[0].id)
  // Imported songs must remain completely untouched
  assert.equal(library.songs.length, 1)
  assert.equal(library.songs[0].id, 'song-1')

  // Selecting an archived profile directly is ignored
  profiles.selectProfile('huy-1')
  assert.equal(profiles.activeProfileId, profiles.profiles[0].id)

  // Migrating song IDs updates archived profiles too
  profiles.migrateSongIds(new Map([['song-1', 'song-new']]))
  assert.equal(profiles.archivedProfiles[0].recentSongIds[0], 'song-new')
  assert.equal(profiles.archivedProfiles[0].scoresByMode.practice?.[0].songId, 'song-new')
  assert.ok(profiles.archivedProfiles[0].fingeringsBySongId['song-new'])

  // Re-creating the same name restores the archived profile with migrated song IDs intact
  const res = profiles.createProfile('huy')
  assert.equal(res?.restored, true)
  assert.equal(res?.profile.id, 'huy-1')
  assert.equal(profiles.activeProfileId, 'huy-1')
  assert.equal(profiles.archivedProfiles.length, 0)
  assert.equal(profiles.activeProfile.scoresByMode.practice?.[0].songId, 'song-new')
  assert.equal(profiles.activeProfile.bookProgressByBookId?.['methode-rose-deliateur']?.byDifficulty.easy.lessons['p3.1-tenues-main-droite']?.bestScore, 9.2)
})
