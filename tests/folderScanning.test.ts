import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeXmlBuffer } from '../src/modules/library/songImport'
import { isMusicXmlText } from '../src/modules/musicxml/musicXmlPlaybackCache'
import {
  pickSongFilesFromFolder,
  rescanSongFilesFromFolder,
  supportsFileSystemAccess,
} from '../src/modules/library/fileSystemAccess'

test('decodeXmlBuffer handles UTF-8, UTF-8 BOM, UTF-16LE BOM, and UTF-16BE BOM', () => {
  const sample = '<?xml version="1.0"?><score-partwise/>'
  assert.equal(decodeXmlBuffer(new TextEncoder().encode(sample).buffer), sample)

  const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(sample)])
  assert.ok(decodeXmlBuffer(utf8Bom.buffer).includes('<score-partwise/>'))

  const utf16le = new Uint8Array(2 + sample.length * 2)
  utf16le[0] = 0xff
  utf16le[1] = 0xfe
  for (let i = 0; i < sample.length; i += 1) {
    const code = sample.charCodeAt(i)
    utf16le[2 + i * 2] = code & 0xff
    utf16le[2 + i * 2 + 1] = code >> 8
  }
  assert.equal(decodeXmlBuffer(utf16le.buffer), sample)

  const utf16be = new Uint8Array(2 + sample.length * 2)
  utf16be[0] = 0xfe
  utf16be[1] = 0xff
  for (let i = 0; i < sample.length; i += 1) {
    const code = sample.charCodeAt(i)
    utf16be[2 + i * 2] = code >> 8
    utf16be[2 + i * 2 + 1] = code & 0xff
  }
  assert.equal(decodeXmlBuffer(utf16be.buffer), sample)
})

test('isMusicXmlText detects namespaced and deep headers beyond 4KB', () => {
  const padding = '<!-- ' + 'x'.repeat(6000) + ' -->'
  assert.equal(isMusicXmlText(`${padding}<score-partwise version="4.0"></score-partwise>`), true)
  assert.equal(isMusicXmlText('<mxl:score-timewise version="4.0"></mxl:score-timewise>'), true)
  assert.equal(isMusicXmlText('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), false)
})

test('fileSystemAccess supports Electron desktop folder bridge and filters unsupported extensions', async () => {
  const prevWindow = (globalThis as { window?: unknown }).window
  const prevDoc = (globalThis as { document?: unknown }).document
  const mockDesktop = {
    pickSongFolder: async () => ({
      name: 'Scores',
      folderPath: '/home/user/Scores',
      files: [
        { name: 'piece.MUSICXML', data: new TextEncoder().encode('<score-partwise/>') },
        { name: 'song.xml', data: new TextEncoder().encode('<score-partwise/>') },
        { name: 'notes.txt', data: new TextEncoder().encode('ignore me') },
      ],
    }),
    rescanSongFolder: async (folderPath: string) => {
      assert.equal(folderPath, '/home/user/Scores')
      return {
        name: 'Scores',
        folderPath,
        files: [{ name: 'new.mxl', data: new Uint8Array([0x50, 0x4b, 0x03, 0x04]) }],
      }
    },
  }
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { pianogameDesktop: mockDesktop },
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: () => ({}) },
  })
  try {
    assert.equal(supportsFileSystemAccess(), true)
    const picked = await pickSongFilesFromFolder()
    assert.ok(picked)
    assert.equal(picked.name, 'Scores')
    assert.deepEqual(picked.files.map(f => f.name), ['piece.MUSICXML', 'song.xml'])
    // rescanSongFilesFromFolder relies on IndexedDB; here just confirm it falls back cleanly when allowPickerFallback=true
    const fallback = await rescanSongFilesFromFolder('Scores', true)
    assert.equal(fallback?.files.length, 2)
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow })
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDoc })
  }
})
