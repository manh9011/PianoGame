import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import { useConfirmStore } from '../src/stores/confirmStore'
import { useSettingsStore } from '../src/stores/settingsStore'
import {
  isScoreSaved,
  loadSavedScores,
  removeSavedScore,
  saveScoreItem,
  scoreUniqueKey,
} from '../src/modules/scoreLibrary/savedScores'
import { pickSongFilesFromFolder } from '../src/modules/library/fileSystemAccess'
import { parseLibrarySort } from '../src/modules/library/songLibrary'
import { SONG_SORT_KEYS } from '../src/types/song'
import type { ScoreLibraryItem } from '../src/types/scoreLibrary'

function installMockLocalStorage(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}))
  ;(globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null
    },
    key(index: number) {
      return [...store.keys()][index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, value)
    },
  }
  return store
}

function makeScore(userId: string, scoreId: string, title: string): ScoreLibraryItem {
  return {
    user_id: userId,
    score_id: scoreId,
    title,
    author: 'Author',
    composer: 'Composer',
    image: '',
    created_date: '2026-01-01T00:00:00Z',
    updated_date: '2026-01-01T00:00:00Z',
    views: 10,
    downloads: 5,
  }
}

test('parseLibrarySort accepts every supported key and direction and rejects invalid values', () => {
  for (const sortKey of SONG_SORT_KEYS) {
    for (const sortDirection of ['asc', 'desc'] as const) {
      const value = { sortKey, sortDirection }
      assert.deepEqual(parseLibrarySort(JSON.parse(JSON.stringify(value))), value)
    }
  }
  assert.equal(parseLibrarySort(null), undefined)
  assert.equal(parseLibrarySort({}), undefined)
  assert.equal(parseLibrarySort({ sortKey: 'missing', sortDirection: 'asc' }), undefined)
  assert.equal(parseLibrarySort({ sortKey: 'title', sortDirection: 'sideways' }), undefined)
  assert.deepEqual(parseLibrarySort({ sortKey: 'importedAt', sortDirection: 'desc', extra: true }), { sortKey: 'importedAt', sortDirection: 'desc' })
})

test('savedScores saves, deduplicates, checks, and removes personal scores', () => {
  installMockLocalStorage()
  assert.deepEqual(loadSavedScores(), [])

  const s1 = makeScore('u1', '101', 'Nocturne')
  const s2 = makeScore('u2', '202', 'Prelude')
  const s1Updated = makeScore('u1', '101', 'Nocturne Op.9')

  saveScoreItem(s1)
  saveScoreItem(s2)
  const afterUpdate = saveScoreItem(s1Updated)

  assert.equal(afterUpdate.length, 2)
  assert.equal(afterUpdate[0].title, 'Nocturne Op.9')
  assert.equal(scoreUniqueKey('u1', '101'), 'u1:101')
  assert.equal(isScoreSaved(loadSavedScores(), 'u1', '101'), true)
  assert.equal(isScoreSaved(loadSavedScores(), 'u9', '999'), false)

  const afterRemove = removeSavedScore('u1', '101')
  assert.equal(afterRemove.length, 1)
  assert.equal(isScoreSaved(loadSavedScores(), 'u1', '101'), false)
  assert.equal(isScoreSaved(loadSavedScores(), 'u2', '202'), true)
})

test('savedScores handles corrupted JSON gracefully', () => {
  installMockLocalStorage({ 'pianogame:saved-scores': '{not-valid-json' })
  assert.deepEqual(loadSavedScores(), [])
})

test('pickSongFilesFromFolder returns null on AbortError (including cross-realm objects) and rethrows other errors', async () => {
  const prevWindow = (globalThis as unknown as { window?: unknown }).window
  try {
    ;(globalThis as unknown as { window: unknown }).window = {
      showDirectoryPicker: async () => {
        throw { name: 'AbortError', message: 'User cancelled' }
      },
    }
    assert.equal(await pickSongFilesFromFolder(), null)

    ;(globalThis as unknown as { window: unknown }).window = {
      showDirectoryPicker: async () => {
        throw new Error('SecurityError')
      },
    }
    await assert.rejects(() => pickSongFilesFromFolder(), /SecurityError/)
  } finally {
    ;(globalThis as unknown as { window?: unknown }).window = prevWindow
  }
})

test('confirmStore.open respects force option even when destructive confirmations are disabled', async () => {
  setActivePinia(createPinia())
  const settings = useSettingsStore()
  const confirmStore = useConfirmStore()
  settings.advancedConfirmBeforeDestructiveAction = false

  // Without force, bypasses dialog and resolves true
  const autoConfirmed = await confirmStore.open({ message: 'Destructive?' })
  assert.equal(autoConfirmed, true)
  assert.equal(confirmStore.visible, false)

  // With force, still opens dialog and waits for explicit confirm/cancel
  const pendingSave = confirmStore.open({
    title: 'Rename song',
    message: 'Save?',
    confirmLabel: 'Save',
    cancelLabel: "Don't save",
    tone: 'primary',
    force: true,
  })
  assert.equal(confirmStore.visible, true)
  confirmStore.confirm()
  assert.equal(await pendingSave, true)
  assert.equal(confirmStore.visible, false)

  const pendingDiscard = confirmStore.open({
    title: 'Rename song',
    message: 'Save?',
    force: true,
  })
  assert.equal(confirmStore.visible, true)
  confirmStore.cancel()
  assert.equal(await pendingDiscard, false)
  assert.equal(confirmStore.visible, false)
})

test('SongList prompts to save modified song title on blur instead of silently discarding', () => {
  const source = readFileSync('src/components/library/SongList.vue', 'utf8')
  assert.match(source, /@blur="handleRenameBlur"/)
  assert.doesNotMatch(source, /@blur="cancelRename"/)
  assert.match(source, /confirm\(\{[\s\S]*renameConfirmMessage[\s\S]*force:\s*true/)
})
