import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import { useConfirmStore } from '../src/stores/confirmStore'
import { useSettingsStore } from '../src/stores/settingsStore'
import { useLibraryStore } from '../src/stores/libraryStore'
import { Midi } from '@tonejs/midi'
import {
  isScoreSaved,
  loadSavedScores,
  removeSavedScore,
  saveScoreItem,
  scoreUniqueKey,
} from '../src/modules/scoreLibrary/savedScores'
import { createCompressedMusicXml } from '../src/modules/musicxml/musicXmlCompression'
import { pickSongFilesFromFolder } from '../src/modules/library/fileSystemAccess'
import { getSupportedSongFileKind } from '../src/modules/library/songImport'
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

test('pickSongFilesFromFolder recursively collects supported music formats and skips other files', async () => {
  const previousWindow = (globalThis as unknown as { window?: unknown }).window
  const previousWarn = console.warn
  const rootFiles = [
    new File(['midi'], 'root.MID'),
    new File(['xml'], 'part.XML'),
    new File(['musicxml'], 'leaf.MusicXML'),
    new File(['mxl'], 'archive.MxL'),
  ]
  const ignoredFile = { kind: 'file' as const, name: 'skip.txt', getFile: async () => { throw new Error('unsupported file must not be read') } }
  const directory = (name: string, entries: unknown[]) => ({
    kind: 'directory' as const,
    name,
    async *values() { yield* entries }
  })
  const fileEntry = (file: File) => ({ kind: 'file' as const, name: file.name, getFile: async () => file })
  try {
    console.warn = (...args: unknown[]) => {
      if (!String(args[0]).startsWith('[FS Access] Cannot save directory handle')) previousWarn(...args)
    }
    ;(globalThis as unknown as { window: unknown }).window = {
      showDirectoryPicker: async () => directory('Piano', [
        ...rootFiles.slice(0, 2).map(fileEntry),
        directory('Nested', [fileEntry(rootFiles[2]), directory('Deep', [fileEntry(rootFiles[3]), ignoredFile])]),
        ignoredFile,
      ]),
    }
    const result = await pickSongFilesFromFolder()
    assert.equal(result?.name, 'Piano')
    assert.deepEqual(result?.files.map(file => file.name), rootFiles.map(file => file.name))
    assert.deepEqual(result?.files.map(file => getSupportedSongFileKind(file.name)), ['midi', 'musicxml', 'musicxml', 'musicxml'])
  } finally {
    console.warn = previousWarn
    ;(globalThis as unknown as { window?: unknown }).window = previousWindow
  }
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

test('importing a newer compressed MusicXML replaces stale uncompressed notation', async () => {
  const settingsStorage = installMockLocalStorage({
    'piano-game.settings': JSON.stringify({ advancedConverterMusicXmlToMidi: 'verovio' }),
  })
  setActivePinia(createPinia())
  const library = useLibraryStore()
  const previousWindow = (globalThis as unknown as { window?: unknown }).window
  const previousDocument = (globalThis as unknown as { document?: unknown }).document
  const createMidiData = (pitch: number) => {
    const midi = new Midi()
    midi.addTrack().addNote({ midi: pitch, time: 0, duration: 0.5 })
    return Buffer.from(midi.toArray()).toString('base64')
  }
  const makeXml = (step: string) => `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes><note><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note></measure></part></score-partwise>`
  const firstXml = makeXml('C')
  const latestXml = makeXml('D')
  const firstMidi = createMidiData(60)
  const latestMidi = createMidiData(62)
  const latestMxl = await createCompressedMusicXml(latestXml)
  const latestMxlBase64 = Buffer.from(latestMxl).toString('base64')

  try {
    ;(globalThis as unknown as { window: unknown }).window = {
      verovio: {
        module: { calledRun: true },
        toolkit: class {
          private midi = ''
          loadData(xml: string) {
            assert.equal(xml, firstXml)
            this.midi = firstMidi
          }
          loadZipDataBase64(data: string) {
            assert.equal(data, latestMxlBase64)
            this.midi = latestMidi
          }
          renderToMIDI() { return this.midi }
        },
      },
    }
    ;(globalThis as unknown as { document: unknown }).document = {
      querySelector: () => ({}),
    }
    const firstFile = new File([firstXml], 'Shared.musicxml')
    const song = await library.importFile(firstFile, 'Scores', false)
    const replacement = await library.importFile(new File([latestMxl], 'Shared.mxl'), 'Scores', false)

    assert.equal(replacement.id, song.id)
    assert.notEqual(replacement.playbackHash, song.playbackHash)
    assert.equal(replacement.musicXmlData, undefined)
    assert.equal(replacement.compressedMusicXmlData, latestMxlBase64)
    assert.equal(replacement.hasMusicXmlSource, true)
  } finally {
    settingsStorage.clear()
    ;(globalThis as unknown as { window?: unknown }).window = previousWindow
    ;(globalThis as unknown as { document?: unknown }).document = previousDocument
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
